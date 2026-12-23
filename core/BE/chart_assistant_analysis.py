"""Additive analysis layer shared by Personal AI and ZoneTrading AI.

The base Zone AI SYSTEM prompt and request contracts are unchanged. This module adds
structured analysis instructions, server-side checks of client-computed candle facts
and screening of proposed drawings against the captured target-pane candles.
"""

import math

ANALYSIS_GUIDE = """
Analysis method (additive rules; the JSON contract above is unchanged):
context.analysisFacts holds deterministic facts computed by ZoneTrading from the
captured candles of each pane (closed bars only; replay-bounded). Facts are exact:
swing highs/lows, market structure BOS/CHoCH with internal/external scope, order
blocks (OB), fair value gaps (FVG), buy/sell-side liquidity (BSL/SSL, EQH/EQL),
premium/discount of the dealing range, session and prior-day/week levels and ATR14.
Treat them as the primary evidence. Never contradict them or invent other levels.
Work step by step, internally, then write a concise answer:
1. Higher timeframe first: bias per pane from external structure and dealing range.
2. Lower timeframes: internal structure, whether price is in premium or discount,
   nearest unmitigated OB/FVG and resting liquidity in the bias direction.
3. Scenario: one primary bias with the exact invalidation level (fact id + price),
   the next liquidity target, and the alternative scenario if invalidated.
State conflicts between timeframes. Say "no clear setup" when facts disagree.
Message format (Markdown, user's language, at most ~180 words unless asked):
**Bias** - one line per timeframe; **Key levels** - bullet list "name price (id)";
**Scenario** and **Invalidation**; short risk note. No filler, no repetition.
Drawings (only when the user asks to draw/mark, or analysis clearly benefits):
- At most 8 drawings. Each MUST set factId to a fact id of targetPaneId and copy that
  fact's exact prices/times. Do not draw anything that has no fact.
- Zones (OB/FVG) are rectangles: price=top, price2=bottom, time=fact time,
  time2=the last candle time of targetPaneId. Liquidity/levels are horizontal lines.
- Labels are short and consistent: "OB 4H", "FVG 1H", "BSL", "SSL", "EQH", "PDH",
  "BOS", "CHoCH", "EQ 50%". Omit color/width/fill: ZoneTrading applies its style.
"""

PRICE_KEYS = ("price", "top", "bottom", "level")
TIME_KEYS = ("time", "time2", "levelTime", "breakTime")


def _number(value):
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(value)
    )


def _pane_candles(context, pane_id):
    workspace = context.get("workspace")
    panes = workspace.get("panes") if isinstance(workspace, dict) else None
    for pane in panes if isinstance(panes, list) else []:
        if isinstance(pane, dict) and pane.get("paneId") == pane_id:
            candles = pane.get("candles")
            return candles if isinstance(candles, list) else []
    if pane_id == context.get("targetPaneId") and isinstance(
        context.get("candles"), list
    ):
        return context["candles"]
    return []


def candle_index(candles):
    times = set()
    low = math.inf
    high = -math.inf
    for bar in candles:
        if not isinstance(bar, dict):
            continue
        values = [bar.get(key) for key in ("time", "high", "low")]
        if not all(_number(value) for value in values):
            continue
        times.add(bar["time"])
        low = min(low, bar["low"])
        high = max(high, bar["high"])
    return {"times": times, "low": low, "high": high}


def _supported(fact, index):
    if not isinstance(fact, dict) or not isinstance(fact.get("id"), str):
        return False
    for key in TIME_KEYS:
        if key in fact and fact[key] not in index["times"]:
            return False
    for key in PRICE_KEYS:
        if key in fact and (
            not _number(fact[key]) or not index["low"] <= fact[key] <= index["high"]
        ):
            return False
    return True


def verify_facts(context):
    """Keep only facts whose times/prices exist in that pane's captured candles."""
    source = context.get("analysisFacts")
    if not isinstance(source, dict) or not isinstance(source.get("panes"), list):
        return None, 0
    panes = []
    dropped = 0
    for pane in source["panes"][:4]:
        if not isinstance(pane, dict):
            continue
        index = candle_index(_pane_candles(context, pane.get("paneId")))
        facts = pane.get("facts") if isinstance(pane.get("facts"), list) else []
        kept = [
            fact for fact in facts[:80] if index["times"] and _supported(fact, index)
        ]
        dropped += len(facts) - len(kept)
        panes.append({**pane, "facts": kept})
    return {**source, "panes": panes}, dropped


def fact_ids(verified, pane_id):
    for pane in (verified or {}).get("panes", []):
        if pane.get("paneId") == pane_id:
            return {fact["id"] for fact in pane.get("facts", [])}
    return set()


def screen_proposal(value, context, verified):
    """Drop new drawings whose anchors are not in the captured target-pane data."""
    drawings = value.get("drawings")
    if not isinstance(drawings, list):
        return value, 0
    target = context.get("targetPaneId")
    index = candle_index(_pane_candles(context, target))
    if not index["times"]:
        return value, 0
    span = max(index["high"] - index["low"], 0.0)
    low = index["low"] - span * 0.02
    high = index["high"] + span * 0.02
    known = fact_ids(verified, target) if verified else None
    kept = []
    for drawing in drawings:
        if not isinstance(drawing, dict) or drawing.get("operation") not in (
            "add",
            "update",
        ):
            kept.append(drawing)
            continue
        times_ok = all(
            drawing[key] in index["times"]
            for key in ("time", "time2")
            if key in drawing
        )
        prices_ok = all(
            _number(drawing[key]) and low <= drawing[key] <= high
            for key in ("price", "price2")
            if key in drawing
        )
        fact_ok = known is None or (
            "factId" not in drawing or drawing.get("factId") in known
        )
        if times_ok and prices_ok and fact_ok:
            kept.append(drawing)
    return {**value, "drawings": kept}, len(drawings) - len(kept)
