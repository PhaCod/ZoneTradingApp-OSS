"""Deterministic offline schema-drift guard and template patch suggester.

Pure Python standard library implementation: performs zero LLM calls and never
persists or emits raw payload values, secrets, API keys, JWTs, passwords,
balances, or account identifiers.
"""

from __future__ import annotations

import hashlib
import json
import re
from typing import Any

REDACTED_KEY = "<redacted_key>"

# Exact normalized tokens and substrings that indicate sensitive field names.
_SENSITIVE_KEY_TOKENS: frozenset[str] = frozenset(
    {
        "api_key",
        "apikey",
        "secret",
        "secret_key",
        "secretkey",
        "access_key",
        "accesskey",
        "private_key",
        "privatekey",
        "token",
        "access_token",
        "refresh_token",
        "id_token",
        "auth_token",
        "session_token",
        "csrf",
        "jwt",
        "bearer",
        "password",
        "passwd",
        "pwd",
        "passphrase",
        "pin",
        "authorization",
        "auth",
        "cookie",
        "set_cookie",
        "credential",
        "credentials",
        "signature",
        "sig",
        "hmac",
        "balance",
        "balances",
        "equity",
        "margin",
        "free_margin",
        "available_balance",
        "wallet_balance",
        "account_number",
        "account_no",
        "account_id",
        "account_key",
        "acct",
        "iban",
        "routing_number",
        "card_number",
        "cvv",
        "cvc",
        "ssn",
        "email",
        "phone",
        "webhook_secret",
    }
)

_SENSITIVE_KEY_SUBSTRINGS: tuple[str, ...] = (
    "api_key",
    "apikey",
    "secret",
    "token",
    "password",
    "passwd",
    "passphrase",
    "authorization",
    "cookie",
    "credential",
    "private_key",
    "access_key",
    "balance",
    "equity",
    "account_num",
    "account_no",
    "account_id",
    "bearer",
    "jwt",
    "hmac",
    "signature",
)

# Shapes that may accidentally be used as dict keys (JWT, long hex/base64, email).
_JWT_KEY_RE = re.compile(r"^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}$")
_EMAIL_KEY_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_LONG_SECRET_KEY_RE = re.compile(r"^[A-Za-z0-9+/=_-]{28,}$")
_DIGITS_KEY_RE = re.compile(r"^\d{6,}$")
_CAMEL_BOUNDARY_RE = re.compile(r"([a-z0-9])([A-Z])")
_NON_ALNUM_RE = re.compile(r"[^a-z0-9]+")


def _normalize_key_name(key: str) -> str:
    spaced = _CAMEL_BOUNDARY_RE.sub(r"\1_\2", key)
    return _NON_ALNUM_RE.sub("_", spaced.lower()).strip("_")


def is_sensitive_key(key: Any) -> bool:
    """Return True if a mapping key name looks sensitive or value-bearing."""
    if not isinstance(key, str):
        return True
    raw = key.strip()
    if not raw:
        return True
    if (
        _JWT_KEY_RE.match(raw)
        or _EMAIL_KEY_RE.match(raw)
        or _LONG_SECRET_KEY_RE.match(raw)
        or _DIGITS_KEY_RE.match(raw)
    ):
        return True
    norm = _normalize_key_name(raw)
    if not norm:
        return True
    if norm in _SENSITIVE_KEY_TOKENS:
        return True
    parts = set(norm.split("_"))
    if parts & {"secret", "token", "password", "passwd", "passphrase", "jwt", "cookie", "balance", "equity", "apikey", "credential", "credentials", "authorization"}:
        return True
    return any(sub in norm for sub in _SENSITIVE_KEY_SUBSTRINGS)


def _scalar_type_name(value: Any) -> str:
    if value is None:
        return "NoneType"
    if isinstance(value, bool):
        return "bool"
    if isinstance(value, int):
        return "int"
    if isinstance(value, float):
        return "float"
    if isinstance(value, str):
        return "str"
    if isinstance(value, (bytes, bytearray)):
        return "bytes"
    if isinstance(value, dict):
        return "dict"
    if isinstance(value, (list, tuple)):
        return "list"
    if isinstance(value, (set, frozenset)):
        return "set"
    return type(value).__name__


def _split_union_types(spec: str) -> set[str]:
    return {part.strip() for part in spec.split("|") if part.strip()}


def _merge_union_types(left: str, right: str) -> str:
    merged = _split_union_types(left) | _split_union_types(right)
    return "|".join(sorted(merged))


def _merge_shapes(left: Any, right: Any) -> Any:
    """Deterministically merge two redacted schema shapes."""
    if left == right:
        return left
    if isinstance(left, dict) and isinstance(right, dict):
        keys = sorted(set(left.keys()) | set(right.keys()))
        merged: dict[str, Any] = {}
        for key in keys:
            if key in left and key in right:
                merged[key] = _merge_shapes(left[key], right[key])
            elif key in left:
                merged[key] = left[key]
            else:
                merged[key] = right[key]
        return merged
    if isinstance(left, list) and isinstance(right, list):
        if not left:
            return right
        if not right:
            return left
        return [_merge_shapes(left[0], right[0])]
    if isinstance(left, str) and isinstance(right, str):
        # Preserve list[x] union cleanly when both are list descriptors.
        if left.startswith("list[") and left.endswith("]") and right.startswith("list[") and right.endswith("]"):
            inner_l = left[5:-1]
            inner_r = right[5:-1]
            return f"list[{_merge_union_types(inner_l, inner_r)}]"
        return _merge_union_types(left, right)
    # Mixed structural and scalar types (e.g. dict vs NoneType).
    left_label = "dict" if isinstance(left, dict) else ("list" if isinstance(left, list) else str(left))
    right_label = "dict" if isinstance(right, dict) else ("list" if isinstance(right, list) else str(right))
    return _merge_union_types(left_label, right_label)


def _extract_value_shape(value: Any, *, _depth: int = 0, _max_depth: int = 12) -> Any:
    if _depth >= _max_depth:
        return _scalar_type_name(value)
    if value is None or isinstance(value, (bool, int, float, str, bytes, bytearray)):
        return _scalar_type_name(value)
    if isinstance(value, dict):
        if not value:
            return {}
        out: dict[str, Any] = {}
        for raw_key in sorted(value.keys(), key=lambda k: str(k)):
            val = value[raw_key]
            if is_sensitive_key(raw_key):
                # Never inspect nested keys or values under sensitive keys; keep only top-level type.
                safe_type = _scalar_type_name(val)
                if REDACTED_KEY in out:
                    out[REDACTED_KEY] = _merge_union_types(str(out[REDACTED_KEY]), safe_type)
                else:
                    out[REDACTED_KEY] = safe_type
                continue
            safe_key = raw_key
            child_shape = _extract_value_shape(val, _depth=_depth + 1, _max_depth=_max_depth)
            if safe_key in out:
                out[safe_key] = _merge_shapes(out[safe_key], child_shape)
            else:
                out[safe_key] = child_shape
        return out
    if isinstance(value, (list, tuple)):
        if not value:
            return "list[unknown]"
        elem_shapes = [
            _extract_value_shape(item, _depth=_depth + 1, _max_depth=_max_depth)
            for item in value
        ]
        if all(isinstance(s, dict) for s in elem_shapes):
            merged_dict = elem_shapes[0]
            for extra in elem_shapes[1:]:
                merged_dict = _merge_shapes(merged_dict, extra)
            return [merged_dict]
        if all(isinstance(s, str) for s in elem_shapes):
            type_set: set[str] = set()
            for s in elem_shapes:
                type_set |= _split_union_types(s)
            return f"list[{'|'.join(sorted(type_set))}]"
        merged = elem_shapes[0]
        for extra in elem_shapes[1:]:
            merged = _merge_shapes(merged, extra)
        return [merged]
    if isinstance(value, (set, frozenset)):
        if not value:
            return "set[unknown]"
        types = sorted({_scalar_type_name(item) for item in value})
        return f"set[{'|'.join(types)}]"
    return _scalar_type_name(value)


def extract_redacted_schema(payload: Any) -> Any:
    """Extract a strictly redacted field-name/type shape from ``payload``.

    Never returns raw values, secrets, API keys, JWTs, passwords, balances,
    account numbers, or arbitrary strings. Sensitive mapping keys are replaced
    with ``<redacted_key>`` and only their top-level value type is retained.
    """
    return _extract_value_shape(payload)


def _redact_expected_schema(schema: Any) -> Any:
    """Redact sensitive key names inside a schema specification without losing type specs."""
    if isinstance(schema, dict):
        out: dict[str, Any] = {}
        for raw_key in sorted(schema.keys(), key=lambda k: str(k)):
            val = schema[raw_key]
            if is_sensitive_key(raw_key):
                if isinstance(val, str):
                    safe_type = val
                elif isinstance(val, dict):
                    safe_type = "dict"
                elif isinstance(val, list):
                    safe_type = "list"
                else:
                    safe_type = _scalar_type_name(val)
                if REDACTED_KEY in out:
                    out[REDACTED_KEY] = _merge_union_types(str(out[REDACTED_KEY]), safe_type)
                else:
                    out[REDACTED_KEY] = safe_type
                continue
            out[raw_key] = _redact_expected_schema(val)
        return out
    if isinstance(schema, list):
        return [_redact_expected_schema(item) for item in schema[:1]]
    if isinstance(schema, str):
        return schema.strip()
    return _scalar_type_name(schema)


def compute_schema_hash(schema: Any) -> str:
    """Return deterministic SHA-256 hex digest for a canonical JSON schema shape."""
    canonical = json.dumps(schema, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _types_compatible(expected_type: str, actual_type: str) -> bool:
    """Return True if ``actual_type`` satisfies ``expected_type``."""
    exp = expected_type.strip()
    act = actual_type.strip()
    if exp == "any" or exp == act:
        return True
    if exp == "list" and act.startswith("list[") and act.endswith("]"):
        return True
    if exp.startswith("list[") and exp.endswith("]") and act == "list[unknown]":
        # Empty list has no violating elements; allow it when list container matches.
        return True
    if exp.startswith("list[") and exp.endswith("]") and act.startswith("list[") and act.endswith("]"):
        exp_inner = exp[5:-1]
        act_inner = act[5:-1]
        exp_parts = _expand_type_aliases(_split_union_types(exp_inner))
        act_parts = _split_union_types(act_inner)
        if "any" in exp_parts:
            return True
        return act_parts.issubset(exp_parts)

    exp_parts = _expand_type_aliases(_split_union_types(exp))
    act_parts = _split_union_types(act)
    if "any" in exp_parts:
        return True
    # Match list container against list[...] union branch if present.
    for part in act_parts:
        if part in exp_parts:
            continue
        if part.startswith("list[") and "list" in exp_parts:
            continue
        if any(
            ep.startswith("list[") and ep.endswith("]") and _types_compatible(ep, part)
            for ep in exp_parts
        ):
            continue
        return False
    return True


def _expand_type_aliases(types: set[str]) -> set[str]:
    expanded = set(types)
    if "number" in expanded:
        expanded.discard("number")
        expanded.update({"int", "float"})
    return expanded


def _shape_label(shape: Any) -> str:
    if isinstance(shape, dict):
        return "dict"
    if isinstance(shape, list):
        return "list[dict]" if (shape and isinstance(shape[0], dict)) else "list"
    return str(shape)


def _diff_recursive(
    expected: Any,
    actual: Any,
    path: str,
    missing_fields: list[str],
    type_mismatches: list[dict[str, str]],
    added_fields: list[str],
) -> None:
    if isinstance(expected, dict) and isinstance(actual, dict):
        for key in sorted(expected.keys()):
            child_path = f"{path}.{key}" if path else key
            if key not in actual:
                missing_fields.append(child_path)
            else:
                _diff_recursive(
                    expected[key],
                    actual[key],
                    child_path,
                    missing_fields,
                    type_mismatches,
                    added_fields,
                )
        for key in sorted(actual.keys()):
            if key not in expected:
                child_path = f"{path}.{key}" if path else key
                added_fields.append(child_path)
        return

    if isinstance(expected, list) and isinstance(actual, list):
        if expected and actual:
            _diff_recursive(
                expected[0],
                actual[0],
                f"{path}[]" if path else "[]",
                missing_fields,
                type_mismatches,
                added_fields,
            )
        return

    if isinstance(expected, list) and isinstance(actual, str):
        # Empty list arrives as "list[unknown]" from extract_redacted_schema.
        if actual == "list[unknown]":
            return
        type_mismatches.append(
            {
                "path": path or "$",
                "expected": _shape_label(expected),
                "actual": actual,
            }
        )
        return

    if isinstance(expected, str) and isinstance(actual, str):
        if not _types_compatible(expected, actual):
            type_mismatches.append(
                {
                    "path": path or "$",
                    "expected": expected,
                    "actual": actual,
                }
            )
        return

    if isinstance(expected, str) and isinstance(actual, list):
        act_label = _shape_label(actual)
        if _types_compatible(expected, "list"):
            return
        type_mismatches.append(
            {
                "path": path or "$",
                "expected": expected,
                "actual": act_label,
            }
        )
        return

    exp_label = _shape_label(expected)
    act_label = _shape_label(actual)
    if exp_label != act_label:
        type_mismatches.append(
            {
                "path": path or "$",
                "expected": exp_label,
                "actual": act_label,
            }
        )


def compute_schema_diff(expected_schema: Any, actual_schema: Any) -> dict[str, Any]:
    """Compute a deterministic structural diff between expected and actual shapes."""
    missing_fields: list[str] = []
    type_mismatches: list[dict[str, str]] = []
    added_fields: list[str] = []
    _diff_recursive(
        expected_schema,
        actual_schema,
        "",
        missing_fields,
        type_mismatches,
        added_fields,
    )
    return {
        "missing_fields": missing_fields,
        "type_mismatches": type_mismatches,
        "added_fields": added_fields,
        "is_breaking": bool(missing_fields or type_mismatches),
    }


class SchemaDriftError(ValueError):
    """Fail-closed exception raised when a payload violates its expected schema."""

    def __init__(
        self,
        message: str,
        *,
        provider: str,
        endpoint: str,
        schema_hash: str,
        expected_shape: Any,
        actual_shape: Any,
        diff: dict[str, Any],
        drift_id: int | None = None,
    ) -> None:
        super().__init__(message)
        self.provider = provider
        self.endpoint = endpoint
        self.schema_hash = schema_hash
        self.expected_shape = expected_shape
        self.actual_shape = actual_shape
        self.diff = diff
        self.drift_id = drift_id

    def to_dict(self) -> dict[str, Any]:
        return {
            "error": "schema_drift",
            "message": str(self),
            "provider": self.provider,
            "endpoint": self.endpoint,
            "schema_hash": self.schema_hash,
            "drift_id": self.drift_id,
            "diff": self.diff,
            "expected_shape": self.expected_shape,
            "actual_shape": self.actual_shape,
        }


def validate_payload_schema(
    payload: Any,
    expected_schema: Any,
    *,
    provider: str,
    endpoint: str,
    drift_store: Any = None,
) -> dict[str, Any]:
    """Validate ``payload`` against ``expected_schema`` with 0 LLM calls.

    Fails closed by raising :class:`SchemaDriftError` when required fields are
    missing or have incompatible types. When ``drift_store`` is supplied, a
    strictly redacted drift snapshot is recorded before raising.
    """
    actual_shape = extract_redacted_schema(payload)
    safe_expected = _redact_expected_schema(expected_schema)
    schema_hash = compute_schema_hash(actual_shape)
    diff = compute_schema_diff(safe_expected, actual_shape)

    if diff["is_breaking"]:
        drift_id: int | None = None
        if drift_store is not None:
            record = drift_store.record_drift(
                provider=provider,
                endpoint=endpoint,
                schema_hash=schema_hash,
                expected_shape=safe_expected,
                actual_shape=actual_shape,
                diff=diff,
            )
            if isinstance(record, dict) and isinstance(record.get("id"), int):
                drift_id = record["id"]

        parts: list[str] = []
        if diff["missing_fields"]:
            parts.append(f"missing={','.join(diff['missing_fields'])}")
        if diff["type_mismatches"]:
            mism = [
                f"{m['path']}(expected={m['expected']},actual={m['actual']})"
                for m in diff["type_mismatches"]
            ]
            parts.append(f"mismatched={','.join(mism)}")
        detail = "; ".join(parts) or "incompatible_schema"
        raise SchemaDriftError(
            f"Schema drift detected for {provider}:{endpoint} [{schema_hash[:12]}]: {detail}",
            provider=provider,
            endpoint=endpoint,
            schema_hash=schema_hash,
            expected_shape=safe_expected,
            actual_shape=actual_shape,
            diff=diff,
            drift_id=drift_id,
        )

    return {
        "ok": True,
        "provider": provider,
        "endpoint": endpoint,
        "schema_hash": schema_hash,
        "actual_shape": actual_shape,
        "diff": diff,
    }


def _lookup_path_type(shape: Any, dot_path: str) -> str:
    cur = shape
    for segment in dot_path.split("."):
        if segment.endswith("[]"):
            key = segment[:-2]
            if key:
                if not isinstance(cur, dict) or key not in cur:
                    return "unknown"
                cur = cur[key]
            if isinstance(cur, list) and cur:
                cur = cur[0]
            else:
                return _shape_label(cur)
        else:
            if not isinstance(cur, dict) or segment not in cur:
                return "unknown"
            cur = cur[segment]
    return _shape_label(cur)


def suggest_patch_offline(drift_event: dict[str, Any]) -> dict[str, Any]:
    """Generate a deterministic offline parser diff template for human review.

    Pure Python template synthesis — performs zero LLM calls.
    """
    provider = str(drift_event.get("provider") or "unknown")
    endpoint = str(drift_event.get("endpoint") or "unknown")
    schema_hash = str(drift_event.get("schema_hash") or "")
    drift_id = drift_event.get("id")
    occurrences = int(drift_event.get("occurrences") or 1)
    expected_shape = drift_event.get("expected_shape") or {}
    actual_shape = drift_event.get("actual_shape") or {}
    diff = drift_event.get("diff") or compute_schema_diff(expected_shape, actual_shape)

    missing_fields: list[str] = list(diff.get("missing_fields") or [])
    type_mismatches: list[dict[str, str]] = list(diff.get("type_mismatches") or [])
    added_fields: list[str] = list(diff.get("added_fields") or [])

    actions: list[dict[str, Any]] = []
    diff_lines: list[str] = [
        f"--- a/parsers/{provider}.py",
        f"+++ b/parsers/{provider}.py",
        f"@@ endpoint={endpoint} schema_hash={schema_hash[:12]} @@",
    ]

    # Pair missing fields with added fields sharing the same type as rename hints.
    unmatched_added = list(added_fields)
    for field_path in missing_fields:
        expected_type = _lookup_path_type(expected_shape, field_path)
        rename_candidate = None
        for cand in unmatched_added:
            if _lookup_path_type(actual_shape, cand) == expected_type:
                rename_candidate = cand
                unmatched_added.remove(cand)
                break
        if rename_candidate:
            actions.append(
                {
                    "kind": "possible_rename",
                    "field": field_path,
                    "candidate": rename_candidate,
                    "expected_type": expected_type,
                    "guidance": (
                        f"Verify whether upstream renamed '{field_path}' to "
                        f"'{rename_candidate}' (both typed '{expected_type}')."
                    ),
                }
            )
            diff_lines.append(f"-    value = payload['{field_path}']  # expected {expected_type}")
            diff_lines.append(
                f"+    value = payload['{rename_candidate}']  # verify rename from '{field_path}'"
            )
        else:
            actions.append(
                {
                    "kind": "missing_field",
                    "field": field_path,
                    "expected_type": expected_type,
                    "guidance": (
                        f"Keep fail-closed validation on '{field_path}' ({expected_type}) "
                        "or confirm upstream deprecation before removing from parser contract."
                    ),
                }
            )
            diff_lines.append(f"-    value = payload['{field_path}']  # required {expected_type}")
            diff_lines.append(
                f"+    # TODO(human-review): confirm '{field_path}' ({expected_type}) removal or fallback"
            )

    for mismatch in type_mismatches:
        field_path = str(mismatch.get("path") or "$")
        exp_t = str(mismatch.get("expected") or "unknown")
        act_t = str(mismatch.get("actual") or "unknown")
        actions.append(
            {
                "kind": "type_mismatch",
                "field": field_path,
                "expected_type": exp_t,
                "actual_type": act_t,
                "guidance": (
                    f"Field '{field_path}' changed from '{exp_t}' to '{act_t}'. "
                    "Add explicit type validation/conversion only after verifying upstream contract."
                ),
            }
        )
        diff_lines.append(f"-    # expect {field_path}: {exp_t}")
        diff_lines.append(f"+    # observed {field_path}: {act_t} (validate explicitly before coercing)")

    for extra_field in unmatched_added:
        act_t = _lookup_path_type(actual_shape, extra_field)
        actions.append(
            {
                "kind": "added_field",
                "field": extra_field,
                "actual_type": act_t,
                "guidance": (
                    f"Optional new field '{extra_field}' ({act_t}) detected; ignore unless needed."
                ),
            }
        )
        diff_lines.append(f"+    # optional new field: {extra_field}: {act_t}")

    summary = (
        f"Offline drift analysis for {provider}:{endpoint} "
        f"(occurrences={occurrences}): "
        f"{len(missing_fields)} missing, "
        f"{len(type_mismatches)} type mismatch(es), "
        f"{len(added_fields)} added."
    )

    return {
        "drift_id": drift_id,
        "provider": provider,
        "endpoint": endpoint,
        "schema_hash": schema_hash,
        "occurrences": occurrences,
        "mode": "offline_template",
        "llm_calls": 0,
        "requires_human_review": True,
        "summary": summary,
        "actions": actions,
        "suggested_diff": "\n".join(diff_lines),
        "checklist": [
            "Confirm the upstream API changelog or sample payload shape offline.",
            "Update parser and expected schema together in a reviewed PR.",
            "Add a regression test covering both old and new shapes if transitioning.",
            "Verify zero secrets or raw values were added to fixtures or logs.",
        ],
    }
