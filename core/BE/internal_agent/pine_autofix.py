"""Tier 3 Pine Script v6 Auto-Fix powered by structured LLM output + headless validation."""

from __future__ import annotations

import json
from typing import Any, Callable

from pydantic import BaseModel, Field

from BE.internal_agent.context_store import AgentContextStore


class PineFixResult(BaseModel):
    fixedSource: str = Field(min_length=1)
    explanation: str = Field(default="")
    changedLines: list[int] = Field(default_factory=list)


_AUTOFIX_SYSTEM_PROMPT = (
    "You are an expert Pine Script v6 compiler repair assistant for ZoneTrading. "
    "Given broken Pine Script v6 source code and its exact compiler/runtime diagnostics, "
    "return a valid Pine Script v6 fix that preserves the user's trading logic. "
    "Respond strictly matching the PineFixResult JSON schema."
)


def _default_structured_runner(
    resolved_llm: Any,
    messages: list[dict[str, Any]],
    schema_model: type[BaseModel],
    *,
    max_retries: int = 2,
) -> tuple[Any, int]:
    from BE.llm.structured import (  # type: ignore[import-not-found]
        generate_structured_with_schema_retries,
    )

    return generate_structured_with_schema_retries(
        resolved_llm,
        messages,
        schema_model,
        max_retries=max_retries,
    )


def _default_validator(
    source: str, *, bars: dict[str, Any] | None = None
) -> dict[str, Any]:
    return AgentContextStore().validate_pine(source, bars=bars)


def _extract_error_diagnostics(validation: dict[str, Any]) -> list[dict[str, Any]]:
    diagnostics = validation.get("diagnostics")
    if isinstance(diagnostics, dict):
        errors = diagnostics.get("errors")
        if isinstance(errors, list):
            return [
                item if isinstance(item, dict) else {"message": str(item)}
                for item in errors
            ]
    if isinstance(diagnostics, list):
        return [
            item if isinstance(item, dict) else {"message": str(item)}
            for item in diagnostics
        ]
    return []


def autofix_pine(
    source: str,
    diagnostics: list[dict[str, Any]],
    *,
    resolved_llm: Any,
    max_retries: int = 2,
    validator: Callable[[str], dict[str, Any]] | None = None,
    structured_runner: Callable[..., tuple[PineFixResult, int]] | None = None,
    bars: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Repair broken Pine Script v6 code and verify it with headless ``dist/cli.mjs``.

    Loops up to ``max_retries + 1`` attempts: if the LLM's fixed script still fails
    headless validation, the new compiler/runtime errors are fed back into the next
    repair attempt.
    """
    runner = structured_runner or _default_structured_runner
    validate_fn = validator or (lambda src: _default_validator(src, bars=bars))

    current_source = str(source or "")
    current_diagnostics = list(diagnostics or [])
    total_attempts = max(1, int(max_retries) + 1)

    last_result: PineFixResult | None = None
    last_validation: dict[str, Any] = {
        "ok": False,
        "diagnostics": {"errors": current_diagnostics, "warnings": []},
    }
    schema_attempts_total = 0

    for attempt in range(1, total_attempts + 1):
        user_payload = {
            "attempt": attempt,
            "source": current_source,
            "diagnostics": current_diagnostics,
        }
        messages = [
            {"role": "system", "content": _AUTOFIX_SYSTEM_PROMPT},
            {
                "role": "user",
                "content": (
                    "Fix the following Pine Script v6 code so it compiles and validates "
                    "cleanly with zero errors:\n"
                    + json.dumps(user_payload, ensure_ascii=False, indent=2)
                ),
            },
        ]

        fix_model, schema_attempts = runner(
            resolved_llm,
            messages,
            PineFixResult,
            max_retries=max_retries,
        )
        schema_attempts_total += int(schema_attempts or 1)
        if not isinstance(fix_model, PineFixResult):
            fix_model = PineFixResult.model_validate(fix_model)
        last_result = fix_model

        validation = validate_fn(fix_model.fixedSource)
        last_validation = validation
        if bool(validation.get("ok")):
            return {
                "ok": True,
                "fixedSource": fix_model.fixedSource,
                "explanation": fix_model.explanation,
                "changedLines": list(fix_model.changedLines),
                "attempts": attempt,
                "schemaAttempts": schema_attempts_total,
                "validation": validation,
            }

        current_source = fix_model.fixedSource
        new_errors = _extract_error_diagnostics(validation)
        if new_errors:
            current_diagnostics = new_errors

    return {
        "ok": False,
        "fixedSource": last_result.fixedSource if last_result else current_source,
        "explanation": last_result.explanation if last_result else "",
        "changedLines": list(last_result.changedLines) if last_result else [],
        "attempts": total_attempts,
        "schemaAttempts": schema_attempts_total,
        "validation": last_validation,
    }
