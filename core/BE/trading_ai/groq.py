"""Bounded Groq SSE transport, reusing Core's verified HTTPS connector."""

import json
import random
import re
from time import monotonic
from urllib.error import HTTPError, URLError
from urllib.request import Request

from fastapi import HTTPException
from BE.chart_assistant_errors import provider_error, provider_timeout
from BE.chart_assistant_transport import provider_urlopen

STREAM_SOCKET_TIMEOUT_SECONDS = 60
STREAM_TOTAL_TIMEOUT_SECONDS = 70


def generation_options(config, profile="conversation"):
    """Sampling/reasoning fields, sent only to model families documented to accept them."""
    analysis = profile == "analysis"
    options = {"temperature": config.analysis_temperature if analysis else 0.5}
    model = config.model
    if model.startswith("openai/gpt-oss-"):
        options.update(
            {
                "include_reasoning": False,
                "reasoning_effort": config.reasoning_effort if analysis else "low",
            }
        )
    elif re.search(r"qwen3|qwq|deepseek-r1", model, re.I):
        # These families otherwise stream raw <think> reasoning inside content;
        # reasoning_format=hidden keeps it out of the SSE deltas entirely.
        options["reasoning_format"] = "hidden"
    return options


def stream_tokens(config, messages, cancelled, profile="conversation"):
    payload = {
        "model": config.model,
        "messages": messages,
        "stream": True,
        "max_completion_tokens": config.output_tokens,
        "response_format": {"type": "json_object"},
        **generation_options(config, profile),
    }
    request = Request(
        config.base_url + "/chat/completions",
        data=json.dumps(payload, ensure_ascii=False).encode(),
        headers={
            "Authorization": "Bearer " + config.key,
            "Content-Type": "application/json",
            "Accept": "text/event-stream",
            # Identify the app rather than urllib's library-default signature,
            # which Groq's Cloudflare edge can reject with HTTP 403 / error 1010.
            "User-Agent": "ZoneTrading/1.0",
        },
        method="POST",
    )
    started = monotonic()
    sent = False
    for attempt in range(config.retries + 1):
        if cancelled.is_set():
            return
        try:
            with provider_urlopen(
                request, timeout=STREAM_SOCKET_TIMEOUT_SECONDS
            ) as response:
                total = 0
                while not cancelled.is_set():
                    if monotonic() - started > STREAM_TOTAL_TIMEOUT_SECONDS:
                        raise provider_timeout()
                    line = response.readline(65_537)
                    if len(line) > 65_536:
                        raise HTTPException(
                            502,
                            {
                                "code": "trading_ai_invalid_response",
                                "message": "AI stream frame is too large",
                            },
                        )
                    total += len(line)
                    if total > 1_000_000:
                        raise HTTPException(
                            502,
                            {
                                "code": "trading_ai_invalid_response",
                                "message": "AI response is too large",
                            },
                        )
                    if not line:
                        break
                    if not line.startswith(b"data:"):
                        continue
                    data = line[5:].strip()
                    if data == b"[DONE]":
                        return
                    value = json.loads(data)
                    if value.get("error"):
                        raise HTTPException(
                            502,
                            {
                                "code": "trading_ai_invalid_response",
                                "message": "AI provider ended the stream with an error",
                            },
                        )
                    choices = value.get("choices") or []
                    text = (
                        choices[0].get("delta", {}).get("content") if choices else None
                    )
                    # Never forward reasoning fields or hidden provider metadata.
                    if isinstance(text, str) and text:
                        sent = True
                        yield text
            return
        except HTTPError as error:
            safe = provider_error(error)
            detail = safe.detail if isinstance(safe.detail, dict) else {}
            delay = detail.get(
                "retryAfterSeconds", 2**attempt + random.uniform(0.1, 0.5)
            )
            transient = detail.get("code") in {
                "provider_rate_limit",
                "provider_unavailable",
            }
            if (
                not sent
                and transient
                and attempt < config.retries
                and delay <= 5
                and monotonic() - started + delay < 65
            ):
                if cancelled.wait(delay):
                    return
                continue
            raise safe from None
        except TimeoutError:
            raise provider_timeout() from None
        except URLError as error:
            if isinstance(error.reason, TimeoutError):
                raise provider_timeout() from None
            raise HTTPException(
                503,
                {
                    "code": "provider_unavailable",
                    "message": "The AI provider could not be reached. Check the server connection and try again.",
                },
            ) from None
        except (ValueError, KeyError, TypeError, IndexError):
            raise HTTPException(
                502,
                {
                    "code": "trading_ai_invalid_response",
                    "message": "AI provider returned an invalid stream",
                },
            ) from None


def public_sources(sources):
    return [
        {key: card[key] for key in ("id", "title", "school", "url")} for card in sources
    ]
