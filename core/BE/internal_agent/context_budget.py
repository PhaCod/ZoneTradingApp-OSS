"""Token estimation and atomic-pair-preserving context trimming for LLM prompts."""

from __future__ import annotations

import json
import math
from typing import Any

PER_MESSAGE_OVERHEAD_TOKENS = 4
PER_TOOL_CALL_OVERHEAD_TOKENS = 8
REPLY_PRIMING_TOKENS = 3
MIN_BUDGET_TOKENS = 128


def _chars_to_tokens(text: str) -> int:
    if not text:
        return 0
    return math.ceil(len(text) / 4)


def _estimate_single_message(message: dict[str, Any]) -> int:
    tokens = PER_MESSAGE_OVERHEAD_TOKENS
    tokens += _chars_to_tokens(str(message.get("role") or ""))

    content = message.get("content")
    if isinstance(content, str):
        tokens += _chars_to_tokens(content)
    elif content is not None:
        tokens += _chars_to_tokens(json.dumps(content, ensure_ascii=False, default=str))

    if message.get("name"):
        tokens += _chars_to_tokens(str(message["name"])) + 1
    if message.get("tool_call_id"):
        tokens += _chars_to_tokens(str(message["tool_call_id"])) + 1

    tool_calls = message.get("tool_calls")
    if isinstance(tool_calls, list):
        for tc in tool_calls:
            tokens += PER_TOOL_CALL_OVERHEAD_TOKENS
            if isinstance(tc, dict):
                tokens += _chars_to_tokens(str(tc.get("id") or ""))
                fn = tc.get("function")
                if isinstance(fn, dict):
                    tokens += _chars_to_tokens(str(fn.get("name") or ""))
                    args = fn.get("arguments")
                    if isinstance(args, str):
                        tokens += _chars_to_tokens(args)
                    elif args is not None:
                        tokens += _chars_to_tokens(
                            json.dumps(args, ensure_ascii=False, default=str)
                        )
                else:
                    tokens += _chars_to_tokens(str(tc.get("name") or ""))
                    args = tc.get("arguments")
                    if args is not None:
                        tokens += _chars_to_tokens(
                            args
                            if isinstance(args, str)
                            else json.dumps(args, ensure_ascii=False, default=str)
                        )
    return tokens


def estimate_tokens(messages: list[dict[str, Any]]) -> int:
    """Estimate total prompt tokens using char/4 + per-message overhead + tool call args."""
    if not messages:
        return 0
    return sum(_estimate_single_message(msg) for msg in messages) + REPLY_PRIMING_TOKENS


def _extract_tool_call_ids(message: dict[str, Any]) -> set[str]:
    ids: set[str] = set()
    tool_calls = message.get("tool_calls")
    if isinstance(tool_calls, list):
        for tc in tool_calls:
            if isinstance(tc, dict) and tc.get("id"):
                ids.add(str(tc["id"]))
    return ids


def _group_atomic_units(non_system: list[dict[str, Any]]) -> list[list[dict[str, Any]]]:
    """Group non-system messages into atomic units so tool call pairs are never split.

    An ``assistant`` message carrying ``tool_calls`` is grouped together with all
    immediately following ``tool`` response messages that correspond to it.
    """
    groups: list[list[dict[str, Any]]] = []
    idx = 0
    total = len(non_system)
    while idx < total:
        msg = non_system[idx]
        role = msg.get("role")
        tool_calls = msg.get("tool_calls")
        if role == "assistant" and isinstance(tool_calls, list) and len(tool_calls) > 0:
            expected_ids = _extract_tool_call_ids(msg)
            unit = [msg]
            idx += 1
            while idx < total and non_system[idx].get("role") == "tool":
                tool_msg = non_system[idx]
                tc_id = tool_msg.get("tool_call_id")
                if not expected_ids or not tc_id or str(tc_id) in expected_ids:
                    unit.append(tool_msg)
                    idx += 1
                else:
                    break
            groups.append(unit)
        else:
            groups.append([msg])
            idx += 1
    return groups


def trim_messages(
    messages: list[dict[str, Any]],
    *,
    context_window: int,
    reserve_output_tokens: int = 2048,
    tool_schema_tokens: int = 1200,
) -> list[dict[str, Any]]:
    """Trim oldest non-system turns to fit within ``context_window``.

    Guarantees:
    - Always preserves all ``system`` messages.
    - Always preserves the latest ``user`` message.
    - Drops oldest non-system turns first without ever splitting an
      ``assistant(tool_calls)`` message from its matching ``tool`` responses.
    """
    if not messages:
        return []

    budget = max(
        MIN_BUDGET_TOKENS,
        int(context_window) - int(reserve_output_tokens) - int(tool_schema_tokens),
    )

    if estimate_tokens(messages) <= budget:
        return list(messages)

    system_msgs = [m for m in messages if m.get("role") == "system"]
    non_system = [m for m in messages if m.get("role") != "system"]
    if not non_system:
        return list(system_msgs)

    units = _group_atomic_units(non_system)

    # Identify the index of the unit containing the latest user message.
    latest_user_unit_idx: int | None = None
    for idx in range(len(units) - 1, -1, -1):
        if any(m.get("role") == "user" for m in units[idx]):
            latest_user_unit_idx = idx
            break

    # Precompute token cost of each unit (excluding global priming).
    unit_tokens = [sum(_estimate_single_message(m) for m in unit) for unit in units]
    system_tokens = (
        sum(_estimate_single_message(m) for m in system_msgs) + REPLY_PRIMING_TOKENS
    )

    kept_flags = [True] * len(units)
    current_tokens = system_tokens + sum(unit_tokens)

    # Pass 1: drop oldest units strictly before the latest user message.
    if latest_user_unit_idx is not None:
        for idx in range(latest_user_unit_idx):
            if current_tokens <= budget:
                break
            kept_flags[idx] = False
            current_tokens -= unit_tokens[idx]

    # Pass 2: if still over budget, drop oldest units after the latest user message
    # (or any non-user unit if no user message exists), never dropping the latest user unit.
    if current_tokens > budget:
        start_idx = (latest_user_unit_idx + 1) if latest_user_unit_idx is not None else 0
        for idx in range(start_idx, len(units)):
            if current_tokens <= budget:
                break
            if idx == latest_user_unit_idx:
                continue
            kept_flags[idx] = False
            current_tokens -= unit_tokens[idx]

    result: list[dict[str, Any]] = list(system_msgs)
    for idx, unit in enumerate(units):
        if kept_flags[idx]:
            result.extend(unit)
    return result
