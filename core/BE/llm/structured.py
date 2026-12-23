"""Structured JSON generation with Pydantic schema validation and self-repair retries."""

from __future__ import annotations

import json
import re
from typing import Any, TypeVar

from pydantic import BaseModel, ValidationError

from BE.llm.configured_llm import ResolvedLLM
from BE.llm.errors import LLMSchemaValidationError

T = TypeVar("T", bound=BaseModel)

_FENCE_RE = re.compile(r"```(?:json)?\s*([\s\S]*?)\s*```", re.IGNORECASE)


def strip_markdown_fences(text: str) -> str:
    """Strip surrounding markdown code fences (```json ... ```) if present."""
    stripped = (text or "").strip()
    if not stripped:
        return ""
    match = _FENCE_RE.search(stripped)
    if match:
        return match.group(1).strip()
    return stripped


def _format_validation_errors(exc: Exception) -> list[dict[str, Any]]:
    if isinstance(exc, ValidationError):
        formatted: list[dict[str, Any]] = []
        for err in exc.errors():
            formatted.append(
                {
                    "loc": [str(part) for part in err.get("loc", ())],
                    "msg": str(err.get("msg", "")),
                    "type": str(err.get("type", "")),
                }
            )
        return formatted
    return [{"loc": [], "msg": str(exc), "type": type(exc).__name__}]


def generate_structured_with_schema_retries(
    resolved: ResolvedLLM,
    messages: list[dict[str, Any]],
    schema_model: type[T],
    *,
    max_retries: int = 2,
    temperature: float = 0.1,
    max_tokens: int = 2048,
) -> tuple[T, int]:
    """Generate and validate a Pydantic model, retrying with exact validation feedback.

    Returns (validated_model, attempts_used). Raises LLMSchemaValidationError if all
    attempts fail — never returns fabricated fallback data.
    """
    if max_retries < 0:
        raise ValueError("max_retries must be >= 0")

    schema = schema_model.model_json_schema()
    conversation: list[dict[str, Any]] = [dict(m) for m in messages]
    total_attempts = max_retries + 1
    last_errors: list[dict[str, Any]] = []
    last_raw = ""

    for attempt in range(1, total_attempts + 1):
        response = resolved.client.chat(
            conversation,
            response_schema=schema,
            temperature=temperature,
            max_tokens=max_tokens,
        )
        last_raw = response.content or ""
        cleaned = strip_markdown_fences(last_raw)

        try:
            # Validate JSON syntax explicitly so JSONDecodeError is captured cleanly,
            # then validate against the Pydantic schema.
            json.loads(cleaned)
            validated = schema_model.model_validate_json(cleaned)
            return validated, attempt
        except (json.JSONDecodeError, ValidationError) as exc:
            last_errors = _format_validation_errors(exc)
            if attempt < total_attempts:
                feedback = (
                    "Your previous output failed JSON schema validation with the following errors:\n"
                    f"{json.dumps(last_errors, indent=2)}\n\n"
                    "Return ONLY a valid JSON object that strictly satisfies this schema:\n"
                    f"{json.dumps(schema)}"
                )
                conversation.append({"role": "assistant", "content": last_raw})
                conversation.append({"role": "user", "content": feedback})

    raise LLMSchemaValidationError(
        f"Structured output failed {schema_model.__name__} validation after {total_attempts} attempt(s).",
        errors=last_errors,
        raw_output=last_raw,
        attempts=total_attempts,
    )
