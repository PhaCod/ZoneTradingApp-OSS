"""Owner-isolated SQLite persistence for custom indicators (zero eval/exec).

Persists declarative ``kind="formula"`` (built on ``ta.*`` presets/pipelines)
and ``kind="pine"`` (Pine Script source) custom indicators in the shared
``BE.workspace_storage`` SQLite database.
"""

from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime, timezone
import json
import re
from typing import Any, Iterator, Mapping, Sequence
from uuid import uuid4

from BE.workspace_storage import connection
from zonetrading_sdk.indicators import ta
from zonetrading_sdk.indicators.base import normalize_bars

ALLOWED_KINDS = frozenset({"formula", "pine"})
ALLOWED_FORMULA_OPS = frozenset(
    {
        "sma",
        "ema",
        "rma",
        "wma",
        "rsi",
        "macd",
        "atr",
        "bollinger",
        "stochastic",
        "vwap",
        "supertrend",
        "crossover",
        "crossunder",
        "pivothigh",
        "pivotlow",
    }
)
ALLOWED_SOURCES = frozenset(
    {"open", "high", "low", "close", "volume", "hl2", "hlc3", "ohlc4"}
)

_ID_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_\-:.]{0,79}$")
MAX_NAME_LEN = 80
MAX_TITLE_LEN = 120
MAX_PINE_LEN = 65_536
MAX_DEFINITION_BYTES = 65_536
MAX_FORMULA_STEPS = 20
MAX_INDICATORS_PER_OWNER = 200


class IndicatorStoreError(Exception):
    """Base error for custom indicator persistence."""


class IndicatorValidationError(IndicatorStoreError, ValueError):
    """Raised when a custom indicator payload fails safe validation."""


class IndicatorNotFoundError(IndicatorStoreError, KeyError):
    """Raised when a custom indicator does not exist for the given owner."""


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


@contextmanager
def _indicator_connection() -> Iterator[Any]:
    with connection() as db:
        db.executescript(
            """
            CREATE TABLE IF NOT EXISTS custom_indicators (
                owner_id TEXT NOT NULL,
                id TEXT NOT NULL,
                name TEXT NOT NULL,
                title TEXT NOT NULL,
                kind TEXT NOT NULL,
                overlay INTEGER NOT NULL,
                params_json TEXT NOT NULL,
                definition_json TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                PRIMARY KEY(owner_id, id)
            );
            CREATE INDEX IF NOT EXISTS idx_custom_indicators_owner
                ON custom_indicators(owner_id, updated_at DESC);
            """
        )
        yield db


def _validate_owner_id(owner_id: str) -> str:
    clean = str(owner_id or "").strip()
    if not clean:
        raise IndicatorValidationError("owner_id must be a non-empty string.")
    return clean


def _validate_id(indicator_id: str | None) -> str:
    if indicator_id is None or str(indicator_id).strip() == "":
        return f"ind_{uuid4().hex[:12]}"
    clean = str(indicator_id).strip()
    if not _ID_RE.match(clean):
        raise IndicatorValidationError(
            "Indicator id must be 1..80 alphanumeric characters (plus _ - : .)."
        )
    return clean


def _validate_name(name: Any) -> str:
    clean = " ".join(str(name or "").split())
    if not clean or len(clean) > MAX_NAME_LEN or not clean.isprintable():
        raise IndicatorValidationError(
            f"Indicator name must be 1..{MAX_NAME_LEN} printable characters."
        )
    return clean


def _validate_title(title: Any, fallback_name: str) -> str:
    clean = " ".join(str(title or "").split())
    if not clean:
        return fallback_name
    if len(clean) > MAX_TITLE_LEN or not clean.isprintable():
        raise IndicatorValidationError(
            f"Indicator title must be 1..{MAX_TITLE_LEN} printable characters."
        )
    return clean


def _validate_formula_step(step: Any, index: int) -> dict[str, Any]:
    if not isinstance(step, Mapping):
        raise IndicatorValidationError(f"Formula step {index} must be an object.")
    op = str(step.get("op") or "").strip().lower()
    if op not in ALLOWED_FORMULA_OPS:
        raise IndicatorValidationError(
            f"Unsupported formula op '{op}'. Allowed ops: {', '.join(sorted(ALLOWED_FORMULA_OPS))}."
        )
    source = step.get("source")
    if source is not None:
        if not isinstance(source, str) or not source.strip():
            raise IndicatorValidationError(f"Formula step {index} 'source' must be a non-empty string.")
    args = step.get("args", {})
    if args is not None and not isinstance(args, Mapping):
        raise IndicatorValidationError(f"Formula step {index} 'args' must be an object.")
    clean_step: dict[str, Any] = {
        "op": op,
        "args": dict(args) if isinstance(args, Mapping) else {},
    }
    if source is not None:
        clean_step["source"] = source.strip()
    if "id" in step and step["id"] is not None:
        step_id = str(step["id"]).strip()
        if not _ID_RE.match(step_id):
            raise IndicatorValidationError(f"Invalid step id '{step_id}'.")
        clean_step["id"] = step_id
    return clean_step


def validate_definition(kind: str, definition: Any) -> dict[str, Any]:
    """Validate declarative ``formula`` or ``pine`` definition with zero eval/exec."""
    clean_kind = str(kind or "").strip().lower()
    if clean_kind not in ALLOWED_KINDS:
        raise IndicatorValidationError(
            f"Unsupported indicator kind '{kind}'. Must be one of: {', '.join(sorted(ALLOWED_KINDS))}."
        )
    if not isinstance(definition, Mapping):
        raise IndicatorValidationError("Indicator definition must be a JSON object.")

    if clean_kind == "pine":
        source = definition.get("source")
        if not isinstance(source, str) or not source.strip():
            raise IndicatorValidationError(
                "Pine indicator definition requires a non-empty 'source' string."
            )
        if len(source) > MAX_PINE_LEN:
            raise IndicatorValidationError(
                f"Pine source exceeds maximum length of {MAX_PINE_LEN} characters."
            )
        clean_def: dict[str, Any] = {"source": source}
        if "version" in definition and definition["version"] is not None:
            clean_def["version"] = int(definition["version"])
    else:
        if "steps" in definition:
            raw_steps = definition["steps"]
            if not isinstance(raw_steps, list) or not raw_steps:
                raise IndicatorValidationError(
                    "Formula definition 'steps' must be a non-empty list."
                )
            if len(raw_steps) > MAX_FORMULA_STEPS:
                raise IndicatorValidationError(
                    f"Formula definition cannot exceed {MAX_FORMULA_STEPS} steps."
                )
            clean_def = {
                "steps": [
                    _validate_formula_step(step, idx)
                    for idx, step in enumerate(raw_steps)
                ]
            }
        elif "op" in definition:
            clean_def = _validate_formula_step(definition, 0)
        else:
            raise IndicatorValidationError(
                "Formula definition must include either 'op' or a non-empty 'steps' list."
            )

    encoded = json.dumps(clean_def, separators=(",", ":"))
    if len(encoded.encode("utf-8")) > MAX_DEFINITION_BYTES:
        raise IndicatorValidationError("Indicator definition exceeds maximum size.")
    return clean_def


def _validate_params(params: Any) -> Any:
    if params is None:
        return {}
    if not isinstance(params, (dict, list)):
        raise IndicatorValidationError("Indicator params must be a JSON object or list.")
    try:
        encoded = json.dumps(params, separators=(",", ":"))
    except (TypeError, ValueError) as exc:
        raise IndicatorValidationError(f"Indicator params must be JSON-serializable: {exc}") from exc
    if len(encoded.encode("utf-8")) > MAX_DEFINITION_BYTES:
        raise IndicatorValidationError("Indicator params exceed maximum size.")
    return params


def _extract_source(
    source_name: str,
    bars: Sequence[dict[str, Any]],
    outputs: Mapping[str, Any],
) -> list[float | None]:
    if source_name in outputs and isinstance(outputs[source_name], list):
        return outputs[source_name]
    if "." in source_name:
        step_key, field_key = source_name.split(".", 1)
        step_val = outputs.get(step_key)
        if isinstance(step_val, Mapping) and isinstance(step_val.get(field_key), list):
            return step_val[field_key]
    if source_name == "open":
        return [b["open"] for b in bars]
    if source_name == "high":
        return [b["high"] for b in bars]
    if source_name == "low":
        return [b["low"] for b in bars]
    if source_name == "close":
        return [b["close"] for b in bars]
    if source_name == "volume":
        return [b["volume"] for b in bars]
    if source_name == "hl2":
        return [(b["high"] + b["low"]) / 2.0 for b in bars]
    if source_name == "hlc3":
        return [(b["high"] + b["low"] + b["close"]) / 3.0 for b in bars]
    if source_name == "ohlc4":
        return [(b["open"] + b["high"] + b["low"] + b["close"]) / 4.0 for b in bars]
    raise IndicatorValidationError(f"Unknown formula source '{source_name}'.")


def evaluate_formula_definition(
    definition: Mapping[str, Any],
    bars: Sequence[Any],
    params: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Safely evaluate a declarative ``kind='formula'`` definition using ``ta.*`` (no eval/exec)."""
    clean_def = validate_definition("formula", definition)
    norm_bars = normalize_bars(bars)
    param_overrides = dict(params) if isinstance(params, Mapping) else {}

    highs = [b["high"] for b in norm_bars]
    lows = [b["low"] for b in norm_bars]
    closes = [b["close"] for b in norm_bars]
    volumes = [b["volume"] for b in norm_bars]
    times = [b["time"] for b in norm_bars]

    steps = clean_def["steps"] if "steps" in clean_def else [clean_def]
    outputs: dict[str, Any] = {}

    for idx, step in enumerate(steps):
        op = step["op"]
        step_id = step.get("id") or (op if len(steps) == 1 else f"step_{idx}")
        args = dict(step.get("args") or {})
        for k, v in list(args.items()):
            if isinstance(v, str) and v.startswith("$") and v[1:] in param_overrides:
                args[k] = param_overrides[v[1:]]

        src_name = step.get("source", "close")
        if op in {"sma", "ema", "rma", "wma"}:
            series = _extract_source(src_name, norm_bars, outputs)
            result: Any = getattr(ta, op)(series, int(args.get("length", 14)))
        elif op == "rsi":
            series = _extract_source(src_name, norm_bars, outputs)
            result = ta.rsi(series, int(args.get("length", 14)))
        elif op == "macd":
            series = _extract_source(src_name, norm_bars, outputs)
            result = ta.macd(
                series,
                fast=int(args.get("fast", 12)),
                slow=int(args.get("slow", 26)),
                signal=int(args.get("signal", 9)),
            )
        elif op == "atr":
            result = ta.atr(highs, lows, closes, int(args.get("length", 14)))
        elif op == "bollinger":
            series = _extract_source(src_name, norm_bars, outputs)
            result = ta.bollinger(
                series,
                length=int(args.get("length", 20)),
                mult=float(args.get("mult", 2.0)),
            )
        elif op == "stochastic":
            result = ta.stochastic(
                highs,
                lows,
                closes,
                k_length=int(args.get("k_length", 14)),
                k_smooth=int(args.get("k_smooth", 1)),
                d_smooth=int(args.get("d_smooth", 3)),
            )
        elif op == "vwap":
            result = ta.vwap(highs, lows, closes, volumes, times_sec=times)
        elif op == "supertrend":
            result = ta.supertrend(
                highs,
                lows,
                closes,
                period=int(args.get("period", 10)),
                factor=float(args.get("factor", 3.0)),
            )
        elif op in {"crossover", "crossunder"}:
            a_src = str(args.get("a", src_name))
            b_raw = args.get("b", 0.0)
            a_series = _extract_source(a_src, norm_bars, outputs)
            b_val: Any = (
                _extract_source(b_raw, norm_bars, outputs)
                if isinstance(b_raw, str)
                else float(b_raw)
            )
            result = getattr(ta, op)(a_series, b_val)
        elif op in {"pivothigh", "pivotlow"}:
            default_src = "high" if op == "pivothigh" else "low"
            series = _extract_source(step.get("source", default_src), norm_bars, outputs)
            result = getattr(ta, op)(
                series,
                left=int(args.get("left", 3)),
                right=int(args.get("right", 3)),
            )
        else:
            raise IndicatorValidationError(f"Unsupported formula op '{op}'.")

        outputs[step_id] = result

    return outputs


def _serialize_row(row: Any) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "title": row["title"],
        "kind": row["kind"],
        "overlay": bool(row["overlay"]),
        "params": json.loads(row["params_json"]),
        "definition": json.loads(row["definition_json"]),
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def list_custom_indicators(owner_id: str) -> list[dict[str, Any]]:
    """Return all custom indicators owned by ``owner_id``, newest first."""
    clean_owner = _validate_owner_id(owner_id)
    with _indicator_connection() as db:
        rows = db.execute(
            "SELECT * FROM custom_indicators WHERE owner_id=? ORDER BY updated_at DESC, id ASC",
            (clean_owner,),
        ).fetchall()
    return [_serialize_row(row) for row in rows]


def get_custom_indicator(owner_id: str, indicator_id: str) -> dict[str, Any] | None:
    """Fetch a single custom indicator owned by ``owner_id`` or ``None``."""
    clean_owner = _validate_owner_id(owner_id)
    clean_id = str(indicator_id or "").strip()
    if not clean_id:
        return None
    with _indicator_connection() as db:
        row = db.execute(
            "SELECT * FROM custom_indicators WHERE owner_id=? AND id=?",
            (clean_owner, clean_id),
        ).fetchone()
    return _serialize_row(row) if row is not None else None


def save_custom_indicator(
    owner_id: str,
    *,
    name: str,
    kind: str,
    definition: Mapping[str, Any],
    indicator_id: str | None = None,
    title: str | None = None,
    overlay: bool = True,
    params: Any = None,
) -> dict[str, Any]:
    """Create or update an owner-isolated custom indicator after safe validation."""
    clean_owner = _validate_owner_id(owner_id)
    clean_id = _validate_id(indicator_id)
    clean_name = _validate_name(name)
    clean_title = _validate_title(title, clean_name)
    clean_kind = str(kind or "").strip().lower()
    clean_def = validate_definition(clean_kind, definition)
    clean_params = _validate_params(params)
    overlay_int = 1 if bool(overlay) else 0

    now = _now_iso()
    params_json = json.dumps(clean_params, separators=(",", ":"))
    definition_json = json.dumps(clean_def, separators=(",", ":"))

    with _indicator_connection() as db:
        existing = db.execute(
            "SELECT created_at FROM custom_indicators WHERE owner_id=? AND id=?",
            (clean_owner, clean_id),
        ).fetchone()
        if existing is None:
            count = db.execute(
                "SELECT COUNT(*) FROM custom_indicators WHERE owner_id=?",
                (clean_owner,),
            ).fetchone()[0]
            if count >= MAX_INDICATORS_PER_OWNER:
                raise IndicatorValidationError(
                    f"Custom indicator limit ({MAX_INDICATORS_PER_OWNER}) reached."
                )
            created_at = now
        else:
            created_at = existing["created_at"]

        db.execute(
            """
            INSERT INTO custom_indicators(
                owner_id, id, name, title, kind, overlay,
                params_json, definition_json, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(owner_id, id) DO UPDATE SET
                name=excluded.name,
                title=excluded.title,
                kind=excluded.kind,
                overlay=excluded.overlay,
                params_json=excluded.params_json,
                definition_json=excluded.definition_json,
                updated_at=excluded.updated_at
            """,
            (
                clean_owner,
                clean_id,
                clean_name,
                clean_title,
                clean_kind,
                overlay_int,
                params_json,
                definition_json,
                created_at,
                now,
            ),
        )
        row = db.execute(
            "SELECT * FROM custom_indicators WHERE owner_id=? AND id=?",
            (clean_owner, clean_id),
        ).fetchone()
    return _serialize_row(row)


def delete_custom_indicator(owner_id: str, indicator_id: str) -> dict[str, Any]:
    """Delete a custom indicator belonging to ``owner_id``."""
    clean_owner = _validate_owner_id(owner_id)
    clean_id = str(indicator_id or "").strip()
    with _indicator_connection() as db:
        cursor = db.execute(
            "DELETE FROM custom_indicators WHERE owner_id=? AND id=?",
            (clean_owner, clean_id),
        )
        if cursor.rowcount == 0:
            raise IndicatorNotFoundError(f"Custom indicator '{clean_id}' not found.")
    return {"deleted": True, "id": clean_id}


__all__ = [
    "ALLOWED_FORMULA_OPS",
    "ALLOWED_KINDS",
    "ALLOWED_SOURCES",
    "IndicatorNotFoundError",
    "IndicatorStoreError",
    "IndicatorValidationError",
    "delete_custom_indicator",
    "evaluate_formula_definition",
    "get_custom_indicator",
    "list_custom_indicators",
    "save_custom_indicator",
    "validate_definition",
]
