"""Unified LLM client protocol and concrete HTTP adapters.

Adapters use stdlib urllib.request (via an injectable transport callable) and
never log or echo API keys in error messages.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import json
from typing import Any, Callable, Iterator, Literal, Protocol, runtime_checkable
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from BE.llm.errors import LLMProviderError

try:
    from BE.chart_assistant_transport import provider_urlopen as _default_urlopen
except Exception:  # pragma: no cover - fallback if transport helper unavailable
    _default_urlopen = urlopen


HttpTransport = Callable[[Request, float], Any]


@dataclass(frozen=True)
class ToolCall:
    id: str
    name: str
    arguments: dict[str, Any]


@dataclass(frozen=True)
class LLMUsage:
    prompt_tokens: int = 0
    completion_tokens: int = 0
    total_tokens: int = 0


@dataclass(frozen=True)
class LLMResponse:
    content: str
    tool_calls: list[ToolCall] = field(default_factory=list)
    usage: LLMUsage = field(default_factory=LLMUsage)
    raw_model: str = ""


@dataclass(frozen=True)
class LLMStreamEvent:
    kind: Literal["delta", "done"]
    delta: str = ""
    response: LLMResponse | None = None


@runtime_checkable
class LLMClient(Protocol):
    def chat(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None = None,
        response_schema: dict[str, Any] | None = None,
        temperature: float = 0.2,
        max_tokens: int = 2048,
    ) -> LLMResponse: ...

    def chat_stream(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None = None,
        temperature: float = 0.2,
        max_tokens: int = 2048,
    ) -> Iterator[LLMStreamEvent]: ...


def _redact_secret(text: str, secret: str) -> str:
    if not text:
        return ""
    if secret and secret in text:
        return text.replace(secret, "[REDACTED]")
    return text


def _safe_error_detail(raw_body: bytes, secret: str) -> str:
    text = raw_body.decode("utf-8", errors="replace").strip()
    if not text:
        return ""
    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            err = parsed.get("error")
            if isinstance(err, dict) and err.get("message"):
                text = str(err["message"])
            elif isinstance(err, str):
                text = err
            elif parsed.get("message"):
                text = str(parsed["message"])
    except (ValueError, TypeError):
        pass
    text = _redact_secret(text, secret)
    return text[:400]


def _parse_json_arguments(raw: Any) -> dict[str, Any]:
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str):
        stripped = raw.strip()
        if not stripped:
            return {}
        try:
            parsed = json.loads(stripped)
            if isinstance(parsed, dict):
                return parsed
            return {"value": parsed}
        except ValueError:
            return {}
    return {}


def _normalize_tool_definition(tool: dict[str, Any]) -> dict[str, Any]:
    """Normalize either OpenAI-wrapped or flat tool spec into {name, description, parameters}."""
    if tool.get("type") == "function" and isinstance(tool.get("function"), dict):
        fn = tool["function"]
    else:
        fn = tool
    return {
        "name": str(fn.get("name", "")),
        "description": str(fn.get("description", "")),
        "parameters": fn.get("parameters")
        or fn.get("input_schema")
        or {"type": "object", "properties": {}},
    }


def _send_json_request(
    *,
    url: str,
    headers: dict[str, str],
    payload: dict[str, Any],
    timeout: float,
    transport: HttpTransport,
    provider: str,
    secret: str,
) -> dict[str, Any]:
    body = json.dumps(payload).encode("utf-8")
    req = Request(url, data=body, headers=headers, method="POST")
    try:
        with transport(req, timeout) as resp:
            raw = resp.read()
    except HTTPError as exc:
        err_body = b""
        try:
            err_body = exc.read()
        except Exception:
            pass
        detail = _safe_error_detail(err_body, secret)
        msg = f"{provider} HTTP {exc.code}" + (f": {detail}" if detail else "")
        raise LLMProviderError(msg, provider=provider, status_code=exc.code) from None
    except (URLError, TimeoutError, OSError) as exc:
        reason = _redact_secret(str(getattr(exc, "reason", exc)), secret)
        raise LLMProviderError(
            f"{provider} request failed: {reason}", provider=provider
        ) from None

    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise LLMProviderError(
            f"{provider} returned invalid JSON: {exc}", provider=provider
        ) from None

    if not isinstance(data, dict):
        raise LLMProviderError(
            f"{provider} returned unexpected non-object JSON payload", provider=provider
        )
    return data


def _open_stream_request(
    *,
    url: str,
    headers: dict[str, str],
    payload: dict[str, Any],
    timeout: float,
    transport: HttpTransport,
    provider: str,
    secret: str,
) -> Any:
    body = json.dumps(payload).encode("utf-8")
    req = Request(url, data=body, headers=headers, method="POST")
    try:
        return transport(req, timeout)
    except HTTPError as exc:
        err_body = b""
        try:
            err_body = exc.read()
        except Exception:
            pass
        detail = _safe_error_detail(err_body, secret)
        msg = f"{provider} HTTP {exc.code}" + (f": {detail}" if detail else "")
        raise LLMProviderError(msg, provider=provider, status_code=exc.code) from None
    except (URLError, TimeoutError, OSError) as exc:
        reason = _redact_secret(str(getattr(exc, "reason", exc)), secret)
        raise LLMProviderError(
            f"{provider} stream request failed: {reason}", provider=provider
        ) from None


def _iter_sse_data(resp: Any) -> Iterator[str]:
    for raw_line in resp:
        if isinstance(raw_line, bytes):
            line = raw_line.decode("utf-8", errors="replace")
        else:
            line = str(raw_line)
        line = line.strip()
        if not line or line.startswith(":"):
            continue
        if line.startswith("data:"):
            yield line[5:].strip()


def _sanitize_gemini_schema(schema: Any) -> Any:
    """Strip JSON Schema keys rejected by Gemini REST API (e.g. $schema, additionalProperties)."""
    if isinstance(schema, list):
        return [_sanitize_gemini_schema(item) for item in schema]
    if not isinstance(schema, dict):
        return schema
    disallowed = {"$schema", "additionalProperties", "title", "default", "$defs", "definitions"}
    cleaned: dict[str, Any] = {}
    for key, value in schema.items():
        if key in disallowed:
            continue
        cleaned[key] = _sanitize_gemini_schema(value)
    return cleaned


class OpenAICompatibleClient:
    """Adapter for OpenAI, Groq, OpenRouter, Ollama, and other OpenAI-compatible endpoints."""

    def __init__(
        self,
        *,
        provider: str,
        model: str,
        api_key: str = "",
        base_url: str = "https://api.openai.com/v1",
        timeout: float = 60.0,
        transport: HttpTransport | None = None,
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        self.provider = provider
        self.model = model
        self._api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self._transport: HttpTransport = transport or _default_urlopen
        self._extra_headers = dict(extra_headers or {})

    def _headers(self, *, stream: bool = False) -> dict[str, str]:
        headers = {
            "Content-Type": "application/json",
            "Accept": "text/event-stream" if stream else "application/json",
        }
        if self._api_key:
            headers["Authorization"] = f"Bearer {self._api_key}"
        headers.update(self._extra_headers)
        return headers

    def _build_payload(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None,
        response_schema: dict[str, Any] | None,
        temperature: float,
        max_tokens: int,
        stream: bool,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        if stream:
            payload["stream"] = True
        if tools:
            payload["tools"] = [
                {"type": "function", "function": _normalize_tool_definition(t)}
                for t in tools
            ]
        if response_schema is not None:
            schema_name = str(response_schema.get("title") or "structured_response")
            payload["response_format"] = {
                "type": "json_schema",
                "json_schema": {
                    "name": schema_name,
                    "schema": response_schema,
                    "strict": False,
                },
            }
        return payload

    def chat(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None = None,
        response_schema: dict[str, Any] | None = None,
        temperature: float = 0.2,
        max_tokens: int = 2048,
    ) -> LLMResponse:
        url = f"{self.base_url}/chat/completions"
        payload = self._build_payload(
            messages,
            tools=tools,
            response_schema=response_schema,
            temperature=temperature,
            max_tokens=max_tokens,
            stream=False,
        )
        data = _send_json_request(
            url=url,
            headers=self._headers(stream=False),
            payload=payload,
            timeout=self.timeout,
            transport=self._transport,
            provider=self.provider,
            secret=self._api_key,
        )
        choices = data.get("choices")
        if not isinstance(choices, list) or not choices:
            raise LLMProviderError(
                f"{self.provider} response contained no choices", provider=self.provider
            )
        message = choices[0].get("message") or {}
        raw_content = message.get("content")
        if isinstance(raw_content, list):
            content = "".join(
                str(part.get("text", ""))
                for part in raw_content
                if isinstance(part, dict)
            )
        else:
            content = "" if raw_content is None else str(raw_content)

        tool_calls: list[ToolCall] = []
        for idx, tc in enumerate(message.get("tool_calls") or []):
            if not isinstance(tc, dict):
                continue
            fn = tc.get("function") or {}
            tool_calls.append(
                ToolCall(
                    id=str(tc.get("id") or f"call_{idx}"),
                    name=str(fn.get("name") or ""),
                    arguments=_parse_json_arguments(fn.get("arguments")),
                )
            )

        usage_raw = data.get("usage") or {}
        prompt_tokens = int(usage_raw.get("prompt_tokens") or 0)
        completion_tokens = int(usage_raw.get("completion_tokens") or 0)
        total_tokens = int(
            usage_raw.get("total_tokens") or (prompt_tokens + completion_tokens)
        )
        return LLMResponse(
            content=content,
            tool_calls=tool_calls,
            usage=LLMUsage(
                prompt_tokens=prompt_tokens,
                completion_tokens=completion_tokens,
                total_tokens=total_tokens,
            ),
            raw_model=str(data.get("model") or self.model),
        )

    def chat_stream(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None = None,
        temperature: float = 0.2,
        max_tokens: int = 2048,
    ) -> Iterator[LLMStreamEvent]:
        url = f"{self.base_url}/chat/completions"
        payload = self._build_payload(
            messages,
            tools=tools,
            response_schema=None,
            temperature=temperature,
            max_tokens=max_tokens,
            stream=True,
        )
        resp = _open_stream_request(
            url=url,
            headers=self._headers(stream=True),
            payload=payload,
            timeout=self.timeout,
            transport=self._transport,
            provider=self.provider,
            secret=self._api_key,
        )
        content_parts: list[str] = []
        tool_accum: dict[int, dict[str, Any]] = {}
        usage = LLMUsage()
        raw_model = self.model

        with resp:
            for data_str in _iter_sse_data(resp):
                if data_str == "[DONE]":
                    break
                try:
                    chunk = json.loads(data_str)
                except ValueError:
                    continue
                if not isinstance(chunk, dict):
                    continue
                if chunk.get("model"):
                    raw_model = str(chunk["model"])
                if isinstance(chunk.get("usage"), dict):
                    u = chunk["usage"]
                    pt = int(u.get("prompt_tokens") or 0)
                    ct = int(u.get("completion_tokens") or 0)
                    tt = int(u.get("total_tokens") or (pt + ct))
                    usage = LLMUsage(
                        prompt_tokens=pt, completion_tokens=ct, total_tokens=tt
                    )
                choices = chunk.get("choices") or []
                if not choices:
                    continue
                delta = choices[0].get("delta") or {}
                text_delta = delta.get("content")
                if isinstance(text_delta, str) and text_delta:
                    content_parts.append(text_delta)
                    yield LLMStreamEvent(kind="delta", delta=text_delta)

                for tc_delta in delta.get("tool_calls") or []:
                    if not isinstance(tc_delta, dict):
                        continue
                    idx = int(tc_delta.get("index", 0))
                    entry = tool_accum.setdefault(
                        idx, {"id": f"call_{idx}", "name": "", "arguments": []}
                    )
                    if tc_delta.get("id"):
                        entry["id"] = str(tc_delta["id"])
                    fn = tc_delta.get("function") or {}
                    if fn.get("name"):
                        entry["name"] = str(fn["name"])
                    if fn.get("arguments"):
                        entry["arguments"].append(str(fn["arguments"]))

        tool_calls = [
            ToolCall(
                id=entry["id"],
                name=entry["name"],
                arguments=_parse_json_arguments("".join(entry["arguments"])),
            )
            for _, entry in sorted(tool_accum.items())
        ]
        yield LLMStreamEvent(
            kind="done",
            response=LLMResponse(
                content="".join(content_parts),
                tool_calls=tool_calls,
                usage=usage,
                raw_model=raw_model,
            ),
        )


class GeminiClient:
    """Adapter for the Google Generative Language REST API."""

    def __init__(
        self,
        *,
        model: str,
        api_key: str,
        base_url: str = "https://generativelanguage.googleapis.com/v1beta",
        timeout: float = 60.0,
        transport: HttpTransport | None = None,
    ) -> None:
        self.provider = "gemini"
        self.model = model
        self._api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self._transport: HttpTransport = transport or _default_urlopen

    def _headers(self, *, stream: bool = False) -> dict[str, str]:
        return {
            "Content-Type": "application/json",
            "Accept": "text/event-stream" if stream else "application/json",
            "x-goog-api-key": self._api_key,
        }

    def _convert_messages(
        self, messages: list[dict[str, Any]]
    ) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
        system_texts: list[str] = []
        contents: list[dict[str, Any]] = []

        for msg in messages:
            role = str(msg.get("role", "user"))
            content = msg.get("content", "")
            text = "" if content is None else str(content)

            if role == "system":
                if text:
                    system_texts.append(text)
                continue

            if role == "tool":
                name = str(msg.get("name") or msg.get("tool_call_id") or "tool")
                parsed_resp: Any
                try:
                    loaded = json.loads(text) if text else {}
                    parsed_resp = (
                        loaded if isinstance(loaded, dict) else {"result": loaded}
                    )
                except ValueError:
                    parsed_resp = {"result": text}
                contents.append(
                    {
                        "role": "user",
                        "parts": [
                            {
                                "functionResponse": {
                                    "name": name,
                                    "response": parsed_resp,
                                }
                            }
                        ],
                    }
                )
                continue

            gemini_role = "model" if role == "assistant" else "user"
            parts: list[dict[str, Any]] = []
            if text:
                parts.append({"text": text})
            for tc in msg.get("tool_calls") or []:
                if not isinstance(tc, dict):
                    continue
                fn = tc.get("function") if isinstance(tc.get("function"), dict) else tc
                parts.append(
                    {
                        "functionCall": {
                            "name": str(fn.get("name") or ""),
                            "args": _parse_json_arguments(
                                fn.get("arguments") or fn.get("args")
                            ),
                        }
                    }
                )
            if not parts:
                parts.append({"text": ""})
            contents.append({"role": gemini_role, "parts": parts})

        system_instruction = (
            {"parts": [{"text": "\n\n".join(system_texts)}]} if system_texts else None
        )
        return system_instruction, contents

    def _build_payload(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None,
        response_schema: dict[str, Any] | None,
        temperature: float,
        max_tokens: int,
    ) -> dict[str, Any]:
        system_instruction, contents = self._convert_messages(messages)
        gen_config: dict[str, Any] = {
            "temperature": temperature,
            "maxOutputTokens": max_tokens,
        }
        if response_schema is not None:
            gen_config["responseMimeType"] = "application/json"
            gen_config["responseSchema"] = _sanitize_gemini_schema(response_schema)

        payload: dict[str, Any] = {
            "contents": contents,
            "generationConfig": gen_config,
        }
        if system_instruction is not None:
            payload["systemInstruction"] = system_instruction
        if tools:
            declarations = []
            for t in tools:
                norm = _normalize_tool_definition(t)
                declarations.append(
                    {
                        "name": norm["name"],
                        "description": norm["description"],
                        "parameters": _sanitize_gemini_schema(norm["parameters"]),
                    }
                )
            payload["tools"] = [{"functionDeclarations": declarations}]
        return payload

    def _parse_parts(
        self, data: dict[str, Any], call_index_start: int = 0
    ) -> tuple[str, list[ToolCall], LLMUsage]:
        candidates = data.get("candidates") or []
        texts: list[str] = []
        tool_calls: list[ToolCall] = []
        if candidates and isinstance(candidates[0], dict):
            content_obj = candidates[0].get("content") or {}
            for part in content_obj.get("parts") or []:
                if not isinstance(part, dict):
                    continue
                if isinstance(part.get("text"), str):
                    texts.append(part["text"])
                fc = part.get("functionCall")
                if isinstance(fc, dict):
                    idx = call_index_start + len(tool_calls)
                    tool_calls.append(
                        ToolCall(
                            id=f"gemini_call_{idx}",
                            name=str(fc.get("name") or ""),
                            arguments=_parse_json_arguments(fc.get("args")),
                        )
                    )
        meta = data.get("usageMetadata") or {}
        pt = int(meta.get("promptTokenCount") or 0)
        ct = int(meta.get("candidatesTokenCount") or 0)
        tt = int(meta.get("totalTokenCount") or (pt + ct))
        return "".join(texts), tool_calls, LLMUsage(pt, ct, tt)

    def chat(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None = None,
        response_schema: dict[str, Any] | None = None,
        temperature: float = 0.2,
        max_tokens: int = 2048,
    ) -> LLMResponse:
        url = f"{self.base_url}/models/{self.model}:generateContent"
        payload = self._build_payload(
            messages,
            tools=tools,
            response_schema=response_schema,
            temperature=temperature,
            max_tokens=max_tokens,
        )
        data = _send_json_request(
            url=url,
            headers=self._headers(stream=False),
            payload=payload,
            timeout=self.timeout,
            transport=self._transport,
            provider=self.provider,
            secret=self._api_key,
        )
        if not data.get("candidates"):
            raise LLMProviderError(
                "gemini response contained no candidates", provider=self.provider
            )
        content, tool_calls, usage = self._parse_parts(data)
        return LLMResponse(
            content=content,
            tool_calls=tool_calls,
            usage=usage,
            raw_model=str(data.get("modelVersion") or self.model),
        )

    def chat_stream(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None = None,
        temperature: float = 0.2,
        max_tokens: int = 2048,
    ) -> Iterator[LLMStreamEvent]:
        url = f"{self.base_url}/models/{self.model}:streamGenerateContent?alt=sse"
        payload = self._build_payload(
            messages,
            tools=tools,
            response_schema=None,
            temperature=temperature,
            max_tokens=max_tokens,
        )
        resp = _open_stream_request(
            url=url,
            headers=self._headers(stream=True),
            payload=payload,
            timeout=self.timeout,
            transport=self._transport,
            provider=self.provider,
            secret=self._api_key,
        )
        content_parts: list[str] = []
        tool_calls: list[ToolCall] = []
        usage = LLMUsage()
        raw_model = self.model

        with resp:
            for data_str in _iter_sse_data(resp):
                if data_str == "[DONE]":
                    break
                try:
                    chunk = json.loads(data_str)
                except ValueError:
                    continue
                if not isinstance(chunk, dict):
                    continue
                if chunk.get("modelVersion"):
                    raw_model = str(chunk["modelVersion"])
                text, chunk_calls, chunk_usage = self._parse_parts(
                    chunk, call_index_start=len(tool_calls)
                )
                if text:
                    content_parts.append(text)
                    yield LLMStreamEvent(kind="delta", delta=text)
                if chunk_calls:
                    tool_calls.extend(chunk_calls)
                if chunk_usage.total_tokens > 0 or chunk_usage.prompt_tokens > 0:
                    usage = chunk_usage

        yield LLMStreamEvent(
            kind="done",
            response=LLMResponse(
                content="".join(content_parts),
                tool_calls=tool_calls,
                usage=usage,
                raw_model=raw_model,
            ),
        )


class AnthropicClient:
    """Adapter for the Anthropic /v1/messages API."""

    def __init__(
        self,
        *,
        model: str,
        api_key: str,
        base_url: str = "https://api.anthropic.com",
        anthropic_version: str = "2023-06-01",
        timeout: float = 60.0,
        transport: HttpTransport | None = None,
    ) -> None:
        self.provider = "anthropic"
        self.model = model
        self._api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.anthropic_version = anthropic_version
        self.timeout = timeout
        self._transport: HttpTransport = transport or _default_urlopen

    def _headers(self, *, stream: bool = False) -> dict[str, str]:
        return {
            "Content-Type": "application/json",
            "Accept": "text/event-stream" if stream else "application/json",
            "x-api-key": self._api_key,
            "anthropic-version": self.anthropic_version,
        }

    def _convert_messages(
        self,
        messages: list[dict[str, Any]],
        response_schema: dict[str, Any] | None,
    ) -> tuple[str, list[dict[str, Any]]]:
        system_parts: list[str] = []
        converted: list[dict[str, Any]] = []

        for msg in messages:
            role = str(msg.get("role", "user"))
            content = msg.get("content", "")
            text = "" if content is None else str(content)

            if role == "system":
                if text:
                    system_parts.append(text)
                continue

            if role == "tool":
                tool_block = {
                    "type": "tool_result",
                    "tool_use_id": str(msg.get("tool_call_id") or ""),
                    "content": text,
                }
                if (
                    converted
                    and converted[-1]["role"] == "user"
                    and isinstance(converted[-1]["content"], list)
                ):
                    converted[-1]["content"].append(tool_block)
                else:
                    converted.append({"role": "user", "content": [tool_block]})
                continue

            if role == "assistant":
                blocks: list[dict[str, Any]] = []
                if text:
                    blocks.append({"type": "text", "text": text})
                for idx, tc in enumerate(msg.get("tool_calls") or []):
                    if not isinstance(tc, dict):
                        continue
                    fn = (
                        tc.get("function")
                        if isinstance(tc.get("function"), dict)
                        else tc
                    )
                    blocks.append(
                        {
                            "type": "tool_use",
                            "id": str(tc.get("id") or f"toolu_{idx}"),
                            "name": str(fn.get("name") or ""),
                            "input": _parse_json_arguments(
                                fn.get("arguments") or fn.get("input")
                            ),
                        }
                    )
                converted.append(
                    {
                        "role": "assistant",
                        "content": blocks if blocks else text,
                    }
                )
                continue

            converted.append({"role": "user", "content": text})

        if response_schema is not None:
            system_parts.append(
                "Return ONLY a valid JSON object strictly conforming to this JSON Schema:\n"
                + json.dumps(response_schema)
            )
        return "\n\n".join(system_parts), converted

    def _build_payload(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None,
        response_schema: dict[str, Any] | None,
        temperature: float,
        max_tokens: int,
        stream: bool,
    ) -> dict[str, Any]:
        system_prompt, converted = self._convert_messages(messages, response_schema)
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": converted,
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        if system_prompt:
            payload["system"] = system_prompt
        if stream:
            payload["stream"] = True
        if tools:
            anthropic_tools = []
            for t in tools:
                norm = _normalize_tool_definition(t)
                anthropic_tools.append(
                    {
                        "name": norm["name"],
                        "description": norm["description"],
                        "input_schema": norm["parameters"],
                    }
                )
            payload["tools"] = anthropic_tools
        return payload

    def chat(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None = None,
        response_schema: dict[str, Any] | None = None,
        temperature: float = 0.2,
        max_tokens: int = 2048,
    ) -> LLMResponse:
        url = f"{self.base_url}/v1/messages"
        payload = self._build_payload(
            messages,
            tools=tools,
            response_schema=response_schema,
            temperature=temperature,
            max_tokens=max_tokens,
            stream=False,
        )
        data = _send_json_request(
            url=url,
            headers=self._headers(stream=False),
            payload=payload,
            timeout=self.timeout,
            transport=self._transport,
            provider=self.provider,
            secret=self._api_key,
        )
        blocks = data.get("content")
        if not isinstance(blocks, list):
            raise LLMProviderError(
                "anthropic response contained no content blocks",
                provider=self.provider,
            )

        texts: list[str] = []
        tool_calls: list[ToolCall] = []
        for idx, block in enumerate(blocks):
            if not isinstance(block, dict):
                continue
            btype = block.get("type")
            if btype == "text" and isinstance(block.get("text"), str):
                texts.append(block["text"])
            elif btype == "tool_use":
                tool_calls.append(
                    ToolCall(
                        id=str(block.get("id") or f"toolu_{idx}"),
                        name=str(block.get("name") or ""),
                        arguments=_parse_json_arguments(block.get("input")),
                    )
                )

        usage_raw = data.get("usage") or {}
        pt = int(usage_raw.get("input_tokens") or 0)
        ct = int(usage_raw.get("output_tokens") or 0)
        return LLMResponse(
            content="".join(texts),
            tool_calls=tool_calls,
            usage=LLMUsage(prompt_tokens=pt, completion_tokens=ct, total_tokens=pt + ct),
            raw_model=str(data.get("model") or self.model),
        )

    def chat_stream(
        self,
        messages: list[dict[str, Any]],
        *,
        tools: list[dict[str, Any]] | None = None,
        temperature: float = 0.2,
        max_tokens: int = 2048,
    ) -> Iterator[LLMStreamEvent]:
        url = f"{self.base_url}/v1/messages"
        payload = self._build_payload(
            messages,
            tools=tools,
            response_schema=None,
            temperature=temperature,
            max_tokens=max_tokens,
            stream=True,
        )
        resp = _open_stream_request(
            url=url,
            headers=self._headers(stream=True),
            payload=payload,
            timeout=self.timeout,
            transport=self._transport,
            provider=self.provider,
            secret=self._api_key,
        )
        content_parts: list[str] = []
        tool_blocks: dict[int, dict[str, Any]] = {}
        prompt_tokens = 0
        completion_tokens = 0
        raw_model = self.model

        with resp:
            for data_str in _iter_sse_data(resp):
                if data_str == "[DONE]":
                    break
                try:
                    event = json.loads(data_str)
                except ValueError:
                    continue
                if not isinstance(event, dict):
                    continue
                etype = event.get("type")
                if etype == "message_start":
                    msg_obj = event.get("message") or {}
                    if msg_obj.get("model"):
                        raw_model = str(msg_obj["model"])
                    u = msg_obj.get("usage") or {}
                    prompt_tokens = int(u.get("input_tokens") or prompt_tokens)
                elif etype == "content_block_start":
                    idx = int(event.get("index", 0))
                    block = event.get("content_block") or {}
                    if block.get("type") == "tool_use":
                        tool_blocks[idx] = {
                            "id": str(block.get("id") or f"toolu_{idx}"),
                            "name": str(block.get("name") or ""),
                            "input_parts": [],
                            "input_obj": block.get("input")
                            if isinstance(block.get("input"), dict)
                            else None,
                        }
                elif etype == "content_block_delta":
                    idx = int(event.get("index", 0))
                    delta = event.get("delta") or {}
                    dtype = delta.get("type")
                    if dtype == "text_delta":
                        text = delta.get("text")
                        if isinstance(text, str) and text:
                            content_parts.append(text)
                            yield LLMStreamEvent(kind="delta", delta=text)
                    elif dtype == "input_json_delta" and idx in tool_blocks:
                        partial = delta.get("partial_json")
                        if isinstance(partial, str):
                            tool_blocks[idx]["input_parts"].append(partial)
                elif etype == "message_delta":
                    u = event.get("usage") or {}
                    if "output_tokens" in u:
                        completion_tokens = int(u.get("output_tokens") or 0)
                elif etype == "message_stop":
                    break

        tool_calls: list[ToolCall] = []
        for _, tb in sorted(tool_blocks.items()):
            raw_json = "".join(tb["input_parts"])
            if raw_json:
                args = _parse_json_arguments(raw_json)
            else:
                args = tb["input_obj"] or {}
            tool_calls.append(ToolCall(id=tb["id"], name=tb["name"], arguments=args))

        yield LLMStreamEvent(
            kind="done",
            response=LLMResponse(
                content="".join(content_parts),
                tool_calls=tool_calls,
                usage=LLMUsage(
                    prompt_tokens=prompt_tokens,
                    completion_tokens=completion_tokens,
                    total_tokens=prompt_tokens + completion_tokens,
                ),
                raw_model=raw_model,
            ),
        )
