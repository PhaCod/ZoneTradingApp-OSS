"""Multi-broker portfolio aggregation with strict REAL vs VIRTUAL separation and SQLite NAV history."""

from __future__ import annotations

import json
import math
import re
import time
from collections.abc import Callable
from datetime import datetime, timezone
from typing import Any

from BE import workspace_storage
from zonetrading_sdk.execution.registry import ConnectorRegistry, make_account_key
from zonetrading_sdk.models import AssetClass, AssetHolding

FxRateProvider = Callable[[str, str], float]

_USD_RATES: dict[str, float] = {
    "USD": 1.0,
    "USDT": 1.0,
    "USDC": 1.0,
    "BUSD": 1.0,
    "VND": 1.0 / 25_000.0,
    "EUR": 1.08,
    "GBP": 1.27,
    "JPY": 1.0 / 150.0,
    "AUD": 0.65,
    "CAD": 0.73,
    "CHF": 1.13,
}

_UNDERLYING_ALIASES: dict[str, str] = {
    "GOLD": "XAU",
    "XAU": "XAU",
    "SILVER": "XAG",
    "XAG": "XAG",
    "XBT": "BTC",
    "BITCOIN": "BTC",
    "ETHER": "ETH",
}

_BROKER_SUFFIX_RE = re.compile(
    r"(?:[-_]?PERP|\.(?:M|A|C|ECN|PRO|RAW|STD|MICRO))$", re.IGNORECASE
)
_QUOTE_SUFFIXES = ("USDT", "USDC", "BUSD", "USD", "VND")


def default_fx_rate(from_ccy: str, to_ccy: str) -> float:
    """Convert 1 unit of ``from_ccy`` into ``to_ccy`` using sensible default rates."""

    src = str(from_ccy or "USD").strip().upper()
    dst = str(to_ccy or "USD").strip().upper()
    if src == dst:
        return 1.0
    src_usd = _USD_RATES.get(src)
    dst_usd = _USD_RATES.get(dst)
    if src_usd is None or dst_usd is None:
        raise ValueError(f"Unsupported FX pair: {src}->{dst}")
    return src_usd / dst_usd


def normalize_underlying(symbol: str) -> str:
    """Normalize broker-specific symbols into a canonical underlying asset root.

    Examples:
        - ``XAUUSD``, ``XAUUSDm``, ``XAUUSDT``, ``GOLD`` -> ``XAU``
        - ``BTCUSD``, ``BTCUSDT``, ``BTC-PERP`` -> ``BTC``
        - ``HPG`` -> ``HPG``
    """

    raw = str(symbol or "").strip()
    if not raw:
        return ""
    # Strip lowercase broker micro-lot suffix like "XAUUSDm" before uppercasing.
    if len(raw) > 4 and raw[-1] in ("m", "c", "i") and raw[-2].isupper():
        raw = raw[:-1]
    cleaned = raw.upper().replace("/", "").replace(" ", "")
    cleaned = _BROKER_SUFFIX_RE.sub("", cleaned)

    if cleaned in _UNDERLYING_ALIASES:
        return _UNDERLYING_ALIASES[cleaned]

    for quote in _QUOTE_SUFFIXES:
        if cleaned.endswith(quote) and len(cleaned) - len(quote) >= 2:
            root = cleaned[: -len(quote)]
            return _UNDERLYING_ALIASES.get(root, root)

    return _UNDERLYING_ALIASES.get(cleaned, cleaned)


def _safe_float(value: Any, default: float = 0.0) -> float:
    try:
        num = float(value)
    except (TypeError, ValueError):
        return default
    return num if math.isfinite(num) else default


def _normalize_vn_price_vnd(price: float) -> float:
    """Normalize VN-stock prices to full VND (e.g. 95.5 thousand -> 95_500 VND)."""
    val = _safe_float(price, 0.0)
    if 0.0 < val < 1000.0:
        return val * 1000.0
    return val


def _classify_asset_class(provider_id: str, position_id: str, symbol: str) -> AssetClass:
    pid = str(provider_id or "").lower()
    pos_id = str(position_id or "").upper()
    sym = str(symbol or "").upper()
    if "futures" in pid or "perp" in sym or ":BOTH" in pos_id or ":LONG" in pos_id or ":SHORT" in pos_id:
        return "crypto_futures"
    if "binance" in pid or "okx" in pid or "bybit" in pid or ":SPOT" in pos_id or sym.endswith("USDT"):
        return "crypto_spot"
    if any(k in pid for k in ("dnse", "ssi", "vn_", "vnstock", "vps", "tcbs")) or sym.startswith(("VN:", "HOSE:", "HNX:")):
        return "vn_stock"
    return "forex_cfd"


def _empty_bucket(reporting_currency: str) -> dict[str, Any]:
    return {
        "currency": reporting_currency,
        "netWorth": 0.0,
        "balance": 0.0,
        "equity": 0.0,
        "margin": 0.0,
        "freeMargin": 0.0,
        "unrealizedPnl": 0.0,
        "accountCount": 0,
    }


def _ensure_snapshot_table(db: Any) -> None:
    db.executescript(
        """
        CREATE TABLE IF NOT EXISTS portfolio_snapshots (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            owner_id TEXT NOT NULL,
            account_key TEXT NOT NULL DEFAULT '__ALL__',
            reporting_currency TEXT NOT NULL,
            real_net_worth REAL NOT NULL,
            virtual_net_worth REAL NOT NULL,
            as_of_ms INTEGER NOT NULL,
            payload TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_portfolio_snapshots_owner
            ON portfolio_snapshots (owner_id, account_key, as_of_ms DESC);
        """
    )


class PortfolioAggregator:
    """Aggregates balances, positions, and cross-provider exposures across a ConnectorRegistry."""

    def __init__(
        self,
        registry: ConnectorRegistry,
        *,
        fx_rate: FxRateProvider | None = None,
        legacy_summary_fn: Callable[[], dict[str, Any]] | None = None,
        clock: Callable[[], float] | None = None,
    ) -> None:
        self._registry = registry
        self._fx_rate: FxRateProvider = fx_rate or default_fx_rate
        self._legacy_summary_fn = legacy_summary_fn
        self._clock: Callable[[], float] = clock or time.time

    def aggregate(self, reporting_currency: str = "USD") -> dict[str, Any]:
        """Build a unified portfolio summary with fault isolation and REAL/VIRTUAL separation."""

        target_ccy = str(reporting_currency or "USD").strip().upper()
        try:
            return self._aggregate_inner(target_ccy)
        except Exception:
            if self._legacy_summary_fn is not None:
                fallback = self._legacy_summary_fn()
                if isinstance(fallback, dict):
                    result = dict(fallback)
                    result.setdefault("fallbackUsed", True)
                    return result
            raise

    def _aggregate_inner(self, reporting_currency: str) -> dict[str, Any]:
        as_of_ms = int(self._clock() * 1000)
        real_summary = _empty_bucket(reporting_currency)
        virtual_summary = _empty_bucket(reporting_currency)
        accounts_out: list[dict[str, Any]] = []
        degraded_accounts: list[dict[str, Any]] = []
        exposure_map: dict[str, dict[str, Any]] = {}

        for connector in self._registry.all():
            account_key = make_account_key(connector.provider_id, connector.account_id)
            try:
                snapshot = connector.get_account_snapshot()
                positions = connector.get_positions()
                rate = float(self._fx_rate(snapshot.currency, reporting_currency))
            except Exception as exc:
                degraded_accounts.append(
                    {
                        "accountKey": account_key,
                        "providerId": connector.provider_id,
                        "accountId": connector.account_id,
                        "label": connector.label,
                        "errorCode": getattr(exc, "code", type(exc).__name__),
                        "reason": str(exc),
                    }
                )
                continue

            conv_balance = snapshot.balance * rate
            conv_equity = snapshot.equity * rate
            conv_margin = snapshot.margin * rate
            conv_free_margin = snapshot.free_margin * rate
            conv_unrealized = snapshot.unrealized_pnl * rate
            is_real = snapshot.trade_mode == "REAL"

            bucket = real_summary if is_real else virtual_summary
            bucket["netWorth"] += conv_equity
            bucket["balance"] += conv_balance
            bucket["equity"] += conv_equity
            bucket["margin"] += conv_margin
            bucket["freeMargin"] += conv_free_margin
            bucket["unrealizedPnl"] += conv_unrealized
            bucket["accountCount"] += 1

            accounts_out.append(
                {
                    "accountKey": account_key,
                    "providerId": snapshot.provider_id,
                    "accountId": snapshot.account_id,
                    "label": connector.label,
                    "tradeMode": snapshot.trade_mode,
                    "isReal": is_real,
                    "nativeCurrency": snapshot.currency,
                    "fxRate": rate,
                    "reportingCurrency": reporting_currency,
                    "balance": conv_balance,
                    "equity": conv_equity,
                    "margin": conv_margin,
                    "freeMargin": conv_free_margin,
                    "unrealizedPnl": conv_unrealized,
                    "nativeBalance": snapshot.balance,
                    "nativeEquity": snapshot.equity,
                    "positionsCount": len(positions),
                    "asOfMs": snapshot.as_of_ms or as_of_ms,
                }
            )

            # Cross-provider exposure is tracked strictly for REAL accounts.
            if is_real:
                for pos in positions:
                    underlying = normalize_underlying(pos.symbol)
                    if not underlying:
                        continue
                    mark = pos.current_price if pos.current_price > 0 else pos.entry_price
                    notional = abs(pos.quantity) * mark * rate
                    signed_notional = notional if pos.side == "LONG" else -notional
                    signed_qty = (
                        abs(pos.quantity) if pos.side == "LONG" else -abs(pos.quantity)
                    )

                    entry = exposure_map.setdefault(
                        underlying,
                        {
                            "underlying": underlying,
                            "currency": reporting_currency,
                            "netExposure": 0.0,
                            "grossExposure": 0.0,
                            "longExposure": 0.0,
                            "shortExposure": 0.0,
                            "netQuantity": 0.0,
                            "grossQuantity": 0.0,
                            "_providers": set(),
                            "_accounts": set(),
                            "symbols": set(),
                        },
                    )
                    entry["netExposure"] += signed_notional
                    entry["grossExposure"] += notional
                    if pos.side == "LONG":
                        entry["longExposure"] += notional
                    else:
                        entry["shortExposure"] += notional
                    entry["netQuantity"] += signed_qty
                    entry["grossQuantity"] += abs(pos.quantity)
                    entry["_providers"].add(connector.provider_id)
                    entry["_accounts"].add(account_key)
                    entry["symbols"].add(pos.symbol)

        exposures: list[dict[str, Any]] = []
        for entry in exposure_map.values():
            providers = sorted(entry.pop("_providers"))
            accounts = sorted(entry.pop("_accounts"))
            symbols = sorted(entry.pop("symbols"))
            entry["providers"] = providers
            entry["accounts"] = accounts
            entry["symbols"] = symbols
            entry["multiProvider"] = len(providers) >= 2
            exposures.append(entry)

        exposures.sort(key=lambda item: (-item["grossExposure"], item["underlying"]))
        cross_provider_alerts = [item for item in exposures if item["multiProvider"]]

        return {
            "reportingCurrency": reporting_currency,
            "asOfMs": as_of_ms,
            "realSummary": real_summary,
            "virtualSummary": virtual_summary,
            "accounts": accounts_out,
            "degradedAccounts": degraded_accounts,
            "exposures": exposures,
            "crossProviderAlerts": cross_provider_alerts,
            "fallbackUsed": False,
        }

    def aggregate_holdings(
        self,
        reporting_currency: str = "USD",
        *,
        provider_id: str | None = None,
        account_id: str | None = None,
        asset_class: str | None = None,
        trade_mode: str | None = None,
    ) -> dict[str, Any]:
        """Collect mark-to-market canonical holdings across all registered brokers.

        Rules enforced:
        - Strict REAL vs DEMO/PAPER separation (never mixed in equity totals).
        - VN-Stock prices normalized to full VND; sellableQty -> freeQty, T+2.5 -> lockedQty.
        - Closed-market fallback: market_price <= 0 falls back to lastClose/refPrice/entryPrice.
        - Crypto Futures & Forex/CFD leveraged notional is tracked in exposure (extra.notionalExposure),
          NEVER added into Net Worth/Equity.
        - Fault isolation: failing broker accounts land in degradedAccounts.
        """
        target_ccy = str(reporting_currency or "USD").strip().upper()
        as_of_ms = int(self._clock() * 1000)
        degraded_accounts: list[dict[str, Any]] = []
        raw_holdings: list[AssetHolding] = []
        real_equity = 0.0
        virtual_equity = 0.0
        real_exposure = 0.0
        virtual_exposure = 0.0

        filter_pid = str(provider_id or "").strip().lower() or None
        filter_aid = str(account_id or "").strip() or None
        filter_cls = str(asset_class or "").strip().lower() or None
        filter_mode = str(trade_mode or "").strip().upper() or None

        for connector in self._registry.all():
            if filter_pid and connector.provider_id.lower() != filter_pid:
                continue
            if filter_aid and connector.account_id != filter_aid:
                continue
            account_key = make_account_key(connector.provider_id, connector.account_id)
            try:
                snapshot = connector.get_account_snapshot()
                positions = connector.get_positions()
                rate = _safe_float(self._fx_rate(snapshot.currency, target_ccy), 1.0)
            except Exception as exc:
                degraded_accounts.append(
                    {
                        "accountKey": account_key,
                        "providerId": connector.provider_id,
                        "accountId": connector.account_id,
                        "label": connector.label,
                        "errorCode": getattr(exc, "code", type(exc).__name__),
                        "reason": str(exc),
                    }
                )
                continue

            mode = str(snapshot.trade_mode or "PAPER").upper()
            if filter_mode and mode != filter_mode:
                continue

            is_real = mode == "REAL"
            conv_equity = _safe_float(snapshot.equity) * rate
            if is_real:
                real_equity += conv_equity
            else:
                virtual_equity += conv_equity

            # Cash / stablecoin holding representing account free+locked balance
            cash_val = _safe_float(snapshot.balance) * rate
            if cash_val > 1e-9 and (not filter_cls or filter_cls == "cash"):
                raw_holdings.append(
                    AssetHolding(
                        provider_id=snapshot.provider_id,
                        account_id=snapshot.account_id,
                        trade_mode=snapshot.trade_mode,
                        asset_class="cash",
                        symbol=snapshot.currency,
                        underlying=snapshot.currency,
                        quantity=_safe_float(snapshot.balance),
                        free_qty=_safe_float(snapshot.free_margin),
                        locked_qty=_safe_float(snapshot.margin),
                        avg_entry_price=1.0,
                        market_price=1.0 * rate,
                        market_value=cash_val,
                        unrealized_pnl=0.0,
                        unrealized_pnl_pct=0.0,
                        allocation_pct=0.0,
                        currency=target_ccy,
                        extra={"nativeCurrency": snapshot.currency, "label": connector.label},
                    )
                )

            for pos in positions:
                cls = _classify_asset_class(
                    snapshot.provider_id, pos.position_id, pos.symbol
                )
                if filter_cls and cls != filter_cls:
                    continue

                pos_extra = dict(getattr(pos, "extra", None) or {})
                qty = abs(_safe_float(pos.quantity))
                entry_price = _safe_float(pos.entry_price)
                raw_mark = _safe_float(pos.current_price)

                # Closed-market fallback (VN-Stock / US-Stock / non-spot): never return 0 if lastClose/refPrice/entryPrice exists
                if raw_mark <= 0.0 and cls != "crypto_spot":
                    raw_mark = _safe_float(
                        pos_extra.get("lastClose")
                        or pos_extra.get("refPrice")
                        or entry_price,
                        0.0,
                    )
                if cls == "vn_stock":
                    entry_price = _normalize_vn_price_vnd(entry_price)
                    raw_mark = _normalize_vn_price_vnd(raw_mark)
                    if "refPrice" in pos_extra:
                        pos_extra["refPrice"] = _normalize_vn_price_vnd(pos_extra["refPrice"])
                    if "ceilingPrice" in pos_extra:
                        pos_extra["ceilingPrice"] = _normalize_vn_price_vnd(pos_extra["ceilingPrice"])
                    if "floorPrice" in pos_extra:
                        pos_extra["floorPrice"] = _normalize_vn_price_vnd(pos_extra["floorPrice"])

                # Free / Locked quantity mapping
                if cls == "vn_stock":
                    locked_qty = _safe_float(pos_extra.get("tPlusPending", 0.0))
                    free_qty = _safe_float(
                        pos_extra.get("sellableQty", max(0.0, qty - locked_qty))
                    )
                else:
                    free_qty = _safe_float(pos_extra.get("freeQty", qty))
                    locked_qty = _safe_float(pos_extra.get("lockedQty", 0.0))

                mark_conv = raw_mark * rate
                entry_conv = entry_price * rate
                notional_conv = qty * mark_conv
                upnl_conv = _safe_float(pos.unrealized_pnl) * rate

                # Leveraged derivatives (Futures / Forex-CFD): notional is EXPOSURE, not net-worth equity!
                is_leveraged = cls in ("crypto_futures", "forex_cfd")
                if is_leveraged:
                    leverage = max(1.0, _safe_float(pos_extra.get("leverage", snapshot.leverage or 1.0), 1.0))
                    margin_used = notional_conv / leverage if notional_conv > 0 else 0.0
                    market_value = margin_used + upnl_conv
                    pos_extra["leverage"] = leverage
                    pos_extra["notionalExposure"] = notional_conv
                    pos_extra.setdefault("side", pos.side)
                    pos_extra.setdefault("ticket", pos.position_id)
                    pos_extra.setdefault("swap", _safe_float(pos.swap))
                    pos_extra.setdefault("commission", _safe_float(pos.commission))
                    if pos.stop_loss is not None:
                        pos_extra["stopLoss"] = _safe_float(pos.stop_loss)
                    if pos.take_profit is not None:
                        pos_extra["takeProfit"] = _safe_float(pos.take_profit)
                    if margin_used > 0:
                        pos_extra["roePct"] = (upnl_conv / margin_used) * 100.0
                else:
                    market_value = notional_conv
                    pos_extra["notionalExposure"] = notional_conv
                    pos_extra.setdefault("side", pos.side)

                if is_real:
                    real_exposure += notional_conv
                else:
                    virtual_exposure += notional_conv

                cost_basis = qty * entry_conv
                upnl_pct = (
                    (upnl_conv / cost_basis) * 100.0
                    if cost_basis > 1e-9
                    else 0.0
                )
                pos_extra["label"] = connector.label

                raw_holdings.append(
                    AssetHolding(
                        provider_id=snapshot.provider_id,
                        account_id=snapshot.account_id,
                        trade_mode=snapshot.trade_mode,
                        asset_class=cls,
                        symbol=pos.symbol,
                        underlying=normalize_underlying(pos.symbol) or pos.symbol,
                        quantity=qty,
                        free_qty=free_qty,
                        locked_qty=locked_qty,
                        avg_entry_price=entry_conv,
                        market_price=mark_conv,
                        market_value=_safe_float(market_value),
                        unrealized_pnl=_safe_float(upnl_conv),
                        unrealized_pnl_pct=_safe_float(upnl_pct),
                        allocation_pct=0.0,
                        currency=target_ccy,
                        extra=pos_extra,
                    )
                )

        # Compute allocation % separately within REAL and VIRTUAL buckets
        real_mv_sum = sum(
            max(0.0, h.market_value) for h in raw_holdings if h.trade_mode == "REAL"
        )
        virtual_mv_sum = sum(
            max(0.0, h.market_value) for h in raw_holdings if h.trade_mode != "REAL"
        )

        holdings_out: list[dict[str, Any]] = []
        for h in raw_holdings:
            denom = real_mv_sum if h.trade_mode == "REAL" else virtual_mv_sum
            alloc = (max(0.0, h.market_value) / denom) * 100.0 if denom > 1e-9 else 0.0
            payload = h.payload()
            payload["allocationPct"] = _safe_float(alloc)
            holdings_out.append(payload)

        holdings_out.sort(key=lambda item: (-item["marketValue"], item["symbol"]))

        return {
            "reportingCurrency": target_ccy,
            "asOfMs": as_of_ms,
            "holdings": holdings_out,
            "count": len(holdings_out),
            "realTotalEquity": _safe_float(real_equity),
            "virtualTotalEquity": _safe_float(virtual_equity),
            "realTotalExposure": _safe_float(real_exposure),
            "virtualTotalExposure": _safe_float(virtual_exposure),
            "degradedAccounts": degraded_accounts,
            "fallbackUsed": False,
        }

    def aggregate_allocation(self, reporting_currency: str = "USD") -> dict[str, Any]:
        """Compute 3-dimensional portfolio allocation: byAssetClass, byProvider, byUnderlying."""
        data = self.aggregate_holdings(reporting_currency=reporting_currency)
        holdings = data["holdings"]

        def _group(items: list[dict[str, Any]], key_name: str) -> list[dict[str, Any]]:
            buckets: dict[str, float] = {}
            total = 0.0
            for item in items:
                val = max(0.0, _safe_float(item.get("marketValue", 0.0)))
                k = str(item.get(key_name) or "unknown")
                buckets[k] = buckets.get(k, 0.0) + val
                total += val
            rows = [
                {
                    "key": k,
                    "value": _safe_float(v),
                    "pct": _safe_float((v / total) * 100.0 if total > 1e-9 else 0.0),
                }
                for k, v in buckets.items()
            ]
            rows.sort(key=lambda r: (-r["value"], r["key"]))
            return rows

        real_items = [h for h in holdings if str(h.get("tradeMode", "")).upper() == "REAL"]
        virtual_items = [h for h in holdings if str(h.get("tradeMode", "")).upper() != "REAL"]
        primary = real_items if real_items else virtual_items

        return {
            "reportingCurrency": data["reportingCurrency"],
            "asOfMs": data["asOfMs"],
            "byAssetClass": _group(primary, "assetClass"),
            "byProvider": _group(primary, "providerId"),
            "byUnderlying": _group(primary, "underlying"),
            "real": {
                "byAssetClass": _group(real_items, "assetClass"),
                "byProvider": _group(real_items, "providerId"),
                "byUnderlying": _group(real_items, "underlying"),
            },
            "virtual": {
                "byAssetClass": _group(virtual_items, "assetClass"),
                "byProvider": _group(virtual_items, "providerId"),
                "byUnderlying": _group(virtual_items, "underlying"),
            },
            "degradedAccounts": data["degradedAccounts"],
            "fallbackUsed": False,
        }

    def save_snapshot(
        self,
        owner_id: str,
        summary: dict[str, Any],
        *,
        account_key: str | None = None,
    ) -> dict[str, Any]:
        """Persist a portfolio NAV snapshot to SQLite ``portfolio_snapshots``."""

        key = account_key or "__ALL__"
        reporting_currency = str(summary.get("reportingCurrency", "USD"))
        real_net_worth = float(
            (summary.get("realSummary") or {}).get("netWorth", 0.0)
        )
        virtual_net_worth = float(
            (summary.get("virtualSummary") or {}).get("netWorth", 0.0)
        )
        as_of_ms = int(summary.get("asOfMs") or int(self._clock() * 1000))
        created_at = datetime.now(timezone.utc).isoformat()
        payload = json.dumps(summary)

        with workspace_storage.connection() as db:
            _ensure_snapshot_table(db)
            cursor = db.execute(
                """
                INSERT INTO portfolio_snapshots (
                    owner_id, account_key, reporting_currency,
                    real_net_worth, virtual_net_worth, as_of_ms,
                    payload, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    owner_id,
                    key,
                    reporting_currency,
                    real_net_worth,
                    virtual_net_worth,
                    as_of_ms,
                    payload,
                    created_at,
                ),
            )
            row_id = int(cursor.lastrowid)

        return {
            "id": row_id,
            "ownerId": owner_id,
            "accountKey": key,
            "reportingCurrency": reporting_currency,
            "realNetWorth": real_net_worth,
            "virtualNetWorth": virtual_net_worth,
            "asOfMs": as_of_ms,
            "createdAt": created_at,
        }

    def list_snapshots(
        self,
        owner_id: str,
        *,
        account_key: str | None = None,
        limit: int = 100,
    ) -> list[dict[str, Any]]:
        """Retrieve persisted portfolio NAV snapshots ordered newest-first."""

        safe_limit = max(1, min(int(limit), 1000))
        with workspace_storage.connection() as db:
            _ensure_snapshot_table(db)
            if account_key is not None:
                rows = db.execute(
                    """
                    SELECT * FROM portfolio_snapshots
                    WHERE owner_id = ? AND account_key = ?
                    ORDER BY as_of_ms DESC, id DESC
                    LIMIT ?
                    """,
                    (owner_id, account_key, safe_limit),
                ).fetchall()
            else:
                rows = db.execute(
                    """
                    SELECT * FROM portfolio_snapshots
                    WHERE owner_id = ?
                    ORDER BY as_of_ms DESC, id DESC
                    LIMIT ?
                    """,
                    (owner_id, safe_limit),
                ).fetchall()

        results: list[dict[str, Any]] = []
        for row in rows:
            results.append(
                {
                    "id": int(row["id"]),
                    "ownerId": row["owner_id"],
                    "accountKey": row["account_key"],
                    "reportingCurrency": row["reporting_currency"],
                    "realNetWorth": float(row["real_net_worth"]),
                    "virtualNetWorth": float(row["virtual_net_worth"]),
                    "asOfMs": int(row["as_of_ms"]),
                    "createdAt": row["created_at"],
                    "summary": json.loads(row["payload"]),
                }
            )
        return results
