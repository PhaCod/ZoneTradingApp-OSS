"""2-step StrategySpec IR & Pine Script v6 compiler with headless validation + auto-fix."""

from __future__ import annotations

import json
from typing import Any, Callable

from pydantic import BaseModel, Field

from BE.internal_agent.context_store import AgentContextStore
from BE.internal_agent.pine_autofix import (
    _extract_error_diagnostics,
    autofix_pine,
)


class StrategySpec(BaseModel):
    """Structured strategy intermediate representation locked after user interview."""

    name: str = Field(default="ZoneTrading Strategy", min_length=1, max_length=120)
    symbols: list[str] = Field(min_length=1)
    timeframe: str = Field(min_length=1, max_length=16)
    sessionFilter: str | None = Field(default=None, max_length=120)
    indicators: list[str] = Field(default_factory=list)
    entryLongRules: list[str] = Field(default_factory=list)
    entryShortRules: list[str] = Field(default_factory=list)
    exitRules: list[str] = Field(min_length=1)
    riskPerTradePct: float = Field(default=1.0, gt=0.0, le=100.0)
    pyramiding: int = Field(default=0, ge=0, le=20)
    notes: str = Field(default="", max_length=2000)


class PineCompileResult(BaseModel):
    source: str = Field(min_length=1)
    explanation: str = Field(default="")


_SPEC_EXTRACT_SYSTEM_PROMPT = (
    "You are ZoneTrading's strategy specification compiler. "
    "Convert the confirmed user requirements into a strict StrategySpec JSON object. "
    "Do not invent unstated rules; preserve exact symbols, timeframe, indicators, "
    "entry/exit rules, riskPerTradePct, and pyramiding."
)

_PINE_COMPILE_SYSTEM_PROMPT = (
    "You are an expert Pine Script v6 strategy engineer for ZoneTrading. "
    "Compile the confirmed StrategySpec JSON into clean, executable Pine Script v6 "
    "(starting with //@version=6 and strategy(..., overlay=true, pyramiding=...)). "
    "Respond strictly matching the PineCompileResult JSON schema."
)


def _default_structured_runner(
    resolved_llm: Any,
    messages: list[dict[str, Any]],
    schema_model: type[BaseModel],
    *,
    max_retries: int = 2,
) -> tuple[Any, int]:
    from BE.llm.structured import generate_structured_with_schema_retries

    return generate_structured_with_schema_retries(
        resolved_llm,
        messages,
        schema_model,
        max_retries=max_retries,
    )


def extract_strategy_spec(
    resolved_llm: Any,
    conversation_messages: list[dict[str, Any]],
    *,
    max_retries: int = 2,
    structured_runner: Callable[..., tuple[Any, int]] | None = None,
) -> tuple[StrategySpec, int]:
    """Extract and validate a Pydantic ``StrategySpec`` with schema self-repair retries."""
    runner = structured_runner or _default_structured_runner
    messages = [
        {"role": "system", "content": _SPEC_EXTRACT_SYSTEM_PROMPT},
        *[dict(m) for m in conversation_messages],
    ]
    model, attempts = runner(
        resolved_llm,
        messages,
        StrategySpec,
        max_retries=max_retries,
    )
    if not isinstance(model, StrategySpec):
        model = StrategySpec.model_validate(model)
    return model, int(attempts or 1)


def compile_strategy_spec_to_pine(
    spec: StrategySpec | dict[str, Any],
    *,
    resolved_llm: Any,
    validator: Callable[[str], dict[str, Any]] | None = None,
    structured_runner: Callable[..., tuple[Any, int]] | None = None,
    max_autofix_retries: int = 2,
    bars: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """2-step compiler: confirmed ``StrategySpec`` -> Pine v6 -> ``validate_pine`` -> ``autofix_pine``."""
    spec_model = spec if isinstance(spec, StrategySpec) else StrategySpec.model_validate(spec)
    runner = structured_runner or _default_structured_runner
    validate_fn = validator or (lambda src: AgentContextStore().validate_pine(src, bars=bars))

    compile_messages = [
        {"role": "system", "content": _PINE_COMPILE_SYSTEM_PROMPT},
        {
            "role": "user",
            "content": (
                "Compile this confirmed StrategySpec into valid Pine Script v6:\n"
                + json.dumps(spec_model.model_dump(), ensure_ascii=False, indent=2)
            ),
        },
    ]
    compiled, compile_attempts = runner(
        resolved_llm,
        compile_messages,
        PineCompileResult,
        max_retries=max_autofix_retries,
    )
    if not isinstance(compiled, PineCompileResult):
        compiled = PineCompileResult.model_validate(compiled)

    validation = validate_fn(compiled.source)
    if bool(validation.get("ok")):
        return {
            "ok": True,
            "spec": spec_model.model_dump(),
            "source": compiled.source,
            "explanation": compiled.explanation,
            "compileAttempts": int(compile_attempts or 1),
            "autofixAttempts": 0,
            "validation": validation,
        }

    diagnostics = _extract_error_diagnostics(validation)
    fix_result = autofix_pine(
        compiled.source,
        diagnostics,
        resolved_llm=resolved_llm,
        max_retries=max_autofix_retries,
        validator=validate_fn,
        structured_runner=runner,
        bars=bars,
    )
    return {
        "ok": bool(fix_result.get("ok")),
        "spec": spec_model.model_dump(),
        "source": str(fix_result.get("fixedSource") or compiled.source),
        "explanation": str(fix_result.get("explanation") or compiled.explanation),
        "compileAttempts": int(compile_attempts or 1),
        "autofixAttempts": int(fix_result.get("attempts") or 0),
        "validation": fix_result.get("validation") or validation,
    }
