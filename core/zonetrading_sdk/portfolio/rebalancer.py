"""Portfolio rebalancing planner with SymbolSpec lot-rounding and long-only enforcement."""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal

from zonetrading_sdk.capabilities import ExecutionCapabilities
from zonetrading_sdk.models import CanonicalPosition, SymbolSpec
from zonetrading_sdk.quant.sizing import round_to_spec

RebalanceActionHint = Literal["open_or_add", "close_partial", "close_full"]


@dataclass(frozen=True)
class RebalanceOrderProposal:
    symbol: str
    side: Literal["BUY", "SELL"]
    quantity: float
    estimated_price: float
    estimated_notional: float
    current_weight: float
    target_weight: float
    drift: float
    provider_id: str = ""
    account_id: str = ""
    action_hint: RebalanceActionHint = "open_or_add"
    warnings: tuple[str, ...] = ()

    def payload(self) -> dict[str, Any]:
        return {
            "symbol": self.symbol,
            "side": self.side,
            "quantity": self.quantity,
            "estimatedPrice": self.estimated_price,
            "estimatedNotional": self.estimated_notional,
            "currentWeight": self.current_weight,
            "targetWeight": self.target_weight,
            "drift": self.drift,
            "providerId": self.provider_id,
            "accountId": self.account_id,
            "actionHint": self.action_hint,
            "warnings": list(self.warnings),
        }


@dataclass(frozen=True)
class RebalancePlan:
    total_equity: float
    reporting_currency: str
    drift_threshold: float
    max_abs_drift: float
    needs_rebalance: bool
    current_weights: dict[str, float]
    target_weights: dict[str, float]
    orders: tuple[RebalanceOrderProposal, ...]
    skipped: tuple[dict[str, Any], ...]

    def payload(self) -> dict[str, Any]:
        return {
            "totalEquity": self.total_equity,
            "reportingCurrency": self.reporting_currency,
            "driftThreshold": self.drift_threshold,
            "maxAbsDrift": self.max_abs_drift,
            "needsRebalance": self.needs_rebalance,
            "currentWeights": dict(self.current_weights),
            "targetWeights": dict(self.target_weights),
            "orders": [order.payload() for order in self.orders],
            "skipped": [dict(item) for item in self.skipped],
        }

    def to_portfolio_adjustment_payload(self) -> dict[str, Any]:
        """Emit ``{"changes": [...]}`` for reduce/exit legs compatible with ``BE.agent_risk.ALLOWED_ADJUSTMENT_ACTIONS``."""

        changes: list[dict[str, Any]] = []
        for order in self.orders:
            if order.side != "SELL":
                continue
            if order.action_hint not in ("close_partial", "close_full"):
                continue
            rationale = (
                f"Rebalance {order.symbol}: weight {order.current_weight:.2%} -> "
                f"{order.target_weight:.2%} (drift {order.drift:+.2%})"
            )
            change: dict[str, Any] = {
                "action": order.action_hint,
                "symbol": order.symbol,
                "quantity": order.quantity,
                "providerId": order.provider_id,
                "accountId": order.account_id,
                "estimatedPrice": order.estimated_price,
                "estimatedNotional": order.estimated_notional,
                "rationale": rationale,
            }
            changes.append(change)
        return {"changes": changes}

    def to_live_order_payloads(self) -> list[dict[str, Any]]:
        """Emit ``live_order`` proposal payloads for BUY/increase legs."""

        payloads: list[dict[str, Any]] = []
        for order in self.orders:
            if order.side != "BUY":
                continue
            rationale = (
                f"Rebalance {order.symbol}: weight {order.current_weight:.2%} -> "
                f"{order.target_weight:.2%} (drift {order.drift:+.2%})"
            )
            payloads.append(
                {
                    "symbol": order.symbol,
                    "side": "BUY",
                    "orderType": "MARKET",
                    "orderKind": "MARKET",
                    "quantity": order.quantity,
                    "estimatedPrice": order.estimated_price,
                    "estimatedNotional": order.estimated_notional,
                    "providerId": order.provider_id,
                    "accountId": order.account_id,
                    "rationale": rationale,
                }
            )
        return payloads


def positions_from_snapshots(
    positions: Sequence[CanonicalPosition],
) -> dict[str, float]:
    """Aggregate signed net quantities per symbol from a sequence of ``CanonicalPosition``."""

    net: dict[str, float] = {}
    for pos in positions:
        sym = str(pos.symbol or "").strip()
        if not sym:
            continue
        qty = float(pos.quantity)
        if not math.isfinite(qty) or qty == 0.0:
            continue
        signed = abs(qty) if pos.side == "LONG" else -abs(qty)
        net[sym] = net.get(sym, 0.0) + signed
    return net


def _resolve_allow_short(
    symbol: str,
    capabilities_by_symbol: Mapping[str, ExecutionCapabilities] | None,
    allow_short_by_symbol: Mapping[str, bool] | None,
    default_allow_short: bool,
) -> bool:
    if allow_short_by_symbol is not None and symbol in allow_short_by_symbol:
        return bool(allow_short_by_symbol[symbol])
    if capabilities_by_symbol is not None and symbol in capabilities_by_symbol:
        return bool(capabilities_by_symbol[symbol].supports_short)
    return bool(default_allow_short)


def _safe_float(value: float, default: float = 0.0) -> float:
    try:
        val = float(value)
    except (TypeError, ValueError):
        return default
    return val if math.isfinite(val) else default


def build_rebalance_plan(
    target_weights: Mapping[str, float],
    current_positions: Mapping[str, float] | Sequence[CanonicalPosition],
    prices: Mapping[str, float],
    total_equity: float,
    *,
    symbol_specs: Mapping[str, SymbolSpec] | None = None,
    capabilities_by_symbol: Mapping[str, ExecutionCapabilities] | None = None,
    allow_short_by_symbol: Mapping[str, bool] | None = None,
    default_allow_short: bool = False,
    drift_threshold: float = 0.02,
    reporting_currency: str = "USD",
    provider_id: str = "",
    account_id: str = "",
) -> RebalancePlan:
    """Compute a broker-safe rebalance plan from target weights and current holdings."""

    currency = str(reporting_currency or "USD").strip().upper()
    threshold = max(0.0, _safe_float(drift_threshold, 0.02))
    equity = _safe_float(total_equity, 0.0)

    if isinstance(current_positions, Mapping):
        pos_map: dict[str, float] = {
            str(sym).strip(): _safe_float(qty, 0.0)
            for sym, qty in current_positions.items()
            if str(sym).strip()
        }
    else:
        pos_map = positions_from_snapshots(current_positions)

    clean_targets: dict[str, float] = {
        str(sym).strip(): _safe_float(w, 0.0)
        for sym, w in target_weights.items()
        if str(sym).strip()
    }

    if equity <= 0.0:
        return RebalancePlan(
            total_equity=0.0,
            reporting_currency=currency,
            drift_threshold=threshold,
            max_abs_drift=0.0,
            needs_rebalance=False,
            current_weights={sym: 0.0 for sym in clean_targets},
            target_weights=clean_targets,
            orders=(),
            skipped=({"reason": "non_positive_equity"},),
        )

    # Build deterministic symbol universe: target symbols first, then extra held symbols.
    universe: list[str] = list(clean_targets.keys())
    seen = set(universe)
    for sym, qty in pos_map.items():
        if sym not in seen and abs(qty) > 1e-12:
            universe.append(sym)
            seen.add(sym)

    current_weights: dict[str, float] = {}
    final_targets: dict[str, float] = {}
    orders: list[RebalanceOrderProposal] = []
    skipped: list[dict[str, Any]] = []
    max_abs_drift = 0.0

    for sym in universe:
        cur_qty = pos_map.get(sym, 0.0)
        tgt_w = clean_targets.get(sym, 0.0)
        final_targets[sym] = tgt_w

        price = _safe_float(prices.get(sym, 0.0), 0.0)
        spec = symbol_specs.get(sym) if symbol_specs else None
        contract_size = (
            spec.contract_size
            if (spec is not None and math.isfinite(spec.contract_size) and spec.contract_size > 0.0)
            else 1.0
        )

        if price <= 0.0:
            current_weights[sym] = 0.0
            skipped.append(
                {
                    "symbol": sym,
                    "reason": "invalid_price",
                    "targetWeight": tgt_w,
                }
            )
            continue

        unit_notional = price * contract_size
        cur_notional = cur_qty * unit_notional
        cur_w = cur_notional / equity
        current_weights[sym] = cur_w

        drift = cur_w - tgt_w
        if abs(drift) > max_abs_drift:
            max_abs_drift = abs(drift)

        if abs(drift) < threshold - 1e-12:
            skipped.append(
                {
                    "symbol": sym,
                    "reason": "below_drift_threshold",
                    "currentWeight": cur_w,
                    "targetWeight": tgt_w,
                    "drift": drift,
                }
            )
            continue

        delta_notional = (tgt_w - cur_w) * equity
        raw_delta_qty = delta_notional / unit_notional
        if abs(raw_delta_qty) <= 1e-12:
            skipped.append(
                {
                    "symbol": sym,
                    "reason": "zero_quantity_delta",
                    "currentWeight": cur_w,
                    "targetWeight": tgt_w,
                    "drift": drift,
                }
            )
            continue

        side: Literal["BUY", "SELL"] = "BUY" if raw_delta_qty > 0.0 else "SELL"
        raw_qty = abs(raw_delta_qty)
        warnings: list[str] = []

        allow_short = _resolve_allow_short(
            sym,
            capabilities_by_symbol,
            allow_short_by_symbol,
            default_allow_short,
        )

        if side == "SELL" and not allow_short:
            if cur_qty <= 1e-12:
                skipped.append(
                    {
                        "symbol": sym,
                        "reason": "short_not_supported",
                        "currentWeight": cur_w,
                        "targetWeight": tgt_w,
                        "drift": drift,
                    }
                )
                continue
            if raw_qty > cur_qty + 1e-12:
                raw_qty = cur_qty
                warnings.append("sell_capped_to_current_position_short_not_supported")

        if spec is not None:
            qty = round_to_spec(raw_qty, spec)
            if side == "SELL" and not allow_short and qty > cur_qty + 1e-12:
                qty = round_to_spec(cur_qty, spec)
            if qty <= 0.0:
                skipped.append(
                    {
                        "symbol": sym,
                        "reason": "below_min_qty",
                        "rawQuantity": raw_qty,
                        "minQty": spec.min_qty,
                        "qtyStep": spec.qty_step,
                        "drift": drift,
                    }
                )
                continue
        else:
            qty = round(raw_qty, 8)
            if side == "SELL" and not allow_short and qty > cur_qty:
                qty = cur_qty
            if qty <= 1e-12:
                skipped.append(
                    {
                        "symbol": sym,
                        "reason": "below_min_qty",
                        "rawQuantity": raw_qty,
                        "drift": drift,
                    }
                )
                continue

        if side == "BUY":
            action_hint: RebalanceActionHint = "open_or_add"
        elif cur_qty <= 1e-12:
            # Opening or adding to a short when allow_short=True.
            action_hint = "open_or_add"
        elif qty >= cur_qty - 1e-9:
            action_hint = "close_full"
        else:
            action_hint = "close_partial"

        estimated_notional = qty * unit_notional
        orders.append(
            RebalanceOrderProposal(
                symbol=sym,
                side=side,
                quantity=qty,
                estimated_price=price,
                estimated_notional=estimated_notional,
                current_weight=cur_w,
                target_weight=tgt_w,
                drift=drift,
                provider_id=provider_id,
                account_id=account_id,
                action_hint=action_hint,
                warnings=tuple(warnings),
            )
        )

    # Emit SELL orders before BUY orders so capital is freed first.
    orders.sort(key=lambda item: (0 if item.side == "SELL" else 1, -abs(item.drift), item.symbol))

    return RebalancePlan(
        total_equity=equity,
        reporting_currency=currency,
        drift_threshold=threshold,
        max_abs_drift=max_abs_drift,
        needs_rebalance=len(orders) > 0,
        current_weights=current_weights,
        target_weights=final_targets,
        orders=tuple(orders),
        skipped=tuple(skipped),
    )
