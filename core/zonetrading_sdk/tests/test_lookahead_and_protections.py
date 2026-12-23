"""Issue #22 & #46 unit/simulation tests & quantitative benchmarks:
- Lookahead-Bias Detector: 100% (4/4) detection on lookahead trap scripts, 0% (0/3) false positives on causal scripts
- Trading Protections (StoplossGuard, CooldownPeriod, LowProfitPairs) + ExecutionRouter wiring + reduce_only=True always allowed
- Strategy Diagnostics (Asia/London/NY sessions, weekday, MFE/MAE, max consecutive losses, Before-vs-After)
- Anti-Overfit Suite (IS/OOS 70/30, Walk-Forward, Monte Carlo DD95, Overfit Risk Badge, Budgeted Sweep <= 100 combos)
"""

from __future__ import annotations

import math
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

from BE import agent_risk
from zonetrading_sdk.connectors.paper import PaperConnector
from zonetrading_sdk.errors import CanonicalBrokerError
from zonetrading_sdk.execution.protections import (
    CooldownPeriod,
    LowProfitPairs,
    ProtectionManager,
    StoplossGuard,
)
from zonetrading_sdk.execution.registry import ConnectorRegistry
from zonetrading_sdk.execution.router import ExecutionRouter
from zonetrading_sdk.models import OrderRequest
from zonetrading_sdk.quant.lookahead import detect_lookahead_bias
from zonetrading_sdk.quant.strategy_diagnostics import (
    compare_before_after,
    compute_strategy_diagnostics,
    run_anti_overfit_suite,
)


def _synthetic_bars(n: int = 120) -> list[dict[str, float]]:
    bars: list[dict[str, float]] = []
    price = 100.0
    for i in range(n):
        wave = math.sin(i * 0.25) * 2.5 + math.cos(i * 0.11) * 1.2
        c = max(10.0, price + wave)
        bars.append(
            {
                "t": 1700000000 + i * 3600,
                "o": price,
                "h": max(price, c) + 0.8,
                "l": min(price, c) - 0.8,
                "c": c,
                "v": 1000.0 + (i % 7) * 50.0,
            }
        )
        price = c
    return bars


# --- Lookahead Trap Fixtures (MUST be caught 100%) ---


def _trap_future_close(bars: list[dict[str, float]]) -> list[int]:
    n = len(bars)
    out = [0] * n
    for i in range(n - 1):
        out[i] = 1 if bars[i + 1]["c"] > bars[i]["c"] else -1
    return out


def _trap_centered_ma(bars: list[dict[str, float]]) -> list[int]:
    closes = [b["c"] for b in bars]
    n = len(closes)
    out = [0] * n
    for i in range(n):
        lo = max(0, i - 2)
        hi = min(n, i + 3)
        centered = sum(closes[lo:hi]) / (hi - lo)
        out[i] = 1 if closes[i] > centered else -1
    return out


def _trap_full_series_zscore(bars: list[dict[str, float]]) -> list[int]:
    closes = [b["c"] for b in bars]
    mean = sum(closes) / len(closes)
    return [1 if c > mean else -1 for c in closes]


# --- Clean Causal Strategies (MUST return clean=True, 0% false positive) ---


def _causal_ema_crossover(bars: list[dict[str, float]]) -> list[int]:
    fast_k = 2.0 / (5 + 1)
    slow_k = 2.0 / (13 + 1)
    fast = bars[0]["c"]
    slow = bars[0]["c"]
    out: list[int] = []
    for b in bars:
        c = b["c"]
        fast = c * fast_k + fast * (1.0 - fast_k)
        slow = c * slow_k + slow * (1.0 - slow_k)
        out.append(1 if fast > slow else -1)
    return out


def _causal_rsi(bars: list[dict[str, float]], period: int = 14) -> list[int]:
    out: list[int] = [0]
    gains: list[float] = []
    losses: list[float] = []
    for i in range(1, len(bars)):
        diff = bars[i]["c"] - bars[i - 1]["c"]
        gains.append(max(0.0, diff))
        losses.append(max(0.0, -diff))
        window_g = gains[-period:]
        window_l = losses[-period:]
        avg_g = sum(window_g) / len(window_g)
        avg_l = sum(window_l) / len(window_l)
        rsi = 100.0 if avg_l == 0 else 100.0 - (100.0 / (1.0 + avg_g / avg_l))
        out.append(1 if rsi < 35 else (-1 if rsi > 65 else 0))
    return out


def _causal_sma(bars: list[dict[str, float]], period: int = 10) -> list[int]:
    closes = [b["c"] for b in bars]
    out: list[int] = []
    for i in range(len(closes)):
        win = closes[max(0, i - period + 1) : i + 1]
        sma = sum(win) / len(win)
        out.append(1 if closes[i] > sma else -1)
    return out


class Issue22And46Tests(unittest.TestCase):
    def test_lookahead_bias_100_percent_detection_and_zero_false_positives(self) -> None:
        bars = _synthetic_bars(100)

        # 4 traps (3 dynamic + 1 static Pine barmerge.lookahead_on)
        traps = [
            ("future_close", _trap_future_close, None),
            ("centered_ma", _trap_centered_ma, None),
            ("full_series_zscore", _trap_full_series_zscore, None),
            (
                "pine_lookahead_on",
                _causal_sma,
                "//@version=6\nx = request.security(syminfo.tickerid, 'D', close, lookahead=barmerge.lookahead_on)",
            ),
        ]
        detected = 0
        for name, fn, src in traps:
            rep = detect_lookahead_bias(bars, fn, source_code=src)
            self.assertFalse(rep.clean, f"Trap {name} was NOT caught!")
            self.assertTrue(rep.has_lookahead_bias)
            detected += 1

        # 3 clean causal strategies
        clean_strats = [
            ("ema_crossover", _causal_ema_crossover),
            ("rsi", _causal_rsi),
            ("causal_sma", _causal_sma),
        ]
        false_positives = 0
        for name, fn in clean_strats:
            rep = detect_lookahead_bias(bars, fn)
            if not rep.clean:
                false_positives += 1
            self.assertTrue(rep.clean, f"Causal strategy {name} had false positive: {rep.violations}")

        print(
            f"BENCH_LOOKAHEAD: traps_detected={detected}/{len(traps)} (100%) "
            f"false_positives={false_positives}/{len(clean_strats)} (0%)"
        )

    def test_protections_stoploss_cooldown_lowprofit_and_router_reduce_only(self) -> None:
        now_box = [1_700_000_000.0]
        clock = lambda: now_box[0]

        pm = ProtectionManager(
            [
                StoplossGuard(lookback_minutes=60, trade_limit=2, stop_duration_minutes=30),
                CooldownPeriod(cooldown_minutes=15),
                LowProfitPairs(
                    lookback_minutes=180,
                    min_profit_pct=-2.0,
                    min_trades=2,
                    stop_duration_minutes=60,
                ),
            ],
            clock=clock,
        )

        # 1. Record 1 non-SL close on EURUSD -> CooldownPeriod locks EURUSD for 15m, NOT XAUUSD
        pm.record_trade_close(symbol="EURUSD", pnl_pct=0.5, is_stoploss=False)
        self.assertIsNotNone(pm.check_entry("EURUSD"))
        self.assertEqual(pm.check_entry("EURUSD").protection_name, "CooldownPeriod")
        self.assertIsNone(pm.check_entry("XAUUSD"))
        # reduce_only=True ALWAYS bypasses lock
        self.assertIsNone(pm.check_entry("EURUSD", reduce_only=True))

        # Advance 16m -> EURUSD cooldown expires
        now_box[0] += 16 * 60
        self.assertIsNone(pm.check_entry("EURUSD"))

        # 2. LowProfitPairs: 2 losing trades on GBPUSD (-1.5% each = -3.0% < -2.0%)
        pm.record_trade_close(symbol="GBPUSD", pnl_pct=-1.5, is_stoploss=False)
        now_box[0] += 20 * 60
        pm.record_trade_close(symbol="GBPUSD", pnl_pct=-1.5, is_stoploss=False)
        # Advance 16m past cooldown so LowProfitPairs is the active lock
        now_box[0] += 16 * 60
        lp_lock = pm.check_entry("GBPUSD")
        self.assertIsNotNone(lp_lock)
        self.assertEqual(lp_lock.protection_name, "LowProfitPairs")
        # Other pair (XAUUSD) remains unaffected!
        self.assertIsNone(pm.check_entry("XAUUSD"))

        # 3. StoplossGuard: 2 SL hits within 60m -> global lock wired into ExecutionRouter
        with tempfile.TemporaryDirectory() as td:
            db_path = Path(td) / "prot46.sqlite3"
            with patch.dict(os.environ, {"OPENCHARTS_USERS_DB": str(db_path)}):
                agent_risk.save_policy("user-46", {"max_open_positions": 10})
                reg = ConnectorRegistry()
                paper = PaperConnector(
                    owner_id="user-46",
                    in_memory=True,
                    quote_provider=lambda sym: (
                        {"bid": 2650.0, "ask": 2650.2, "last": 2650.1},
                        {"tickSize": 0.01, "contractSize": 100.0, "minLot": 0.01, "lotStep": 0.01},
                    ),
                )
                acct_key = reg.register(paper)
                router = ExecutionRouter(reg, protections=pm)

                # Open initial position before SL guard triggers
                open_req = OrderRequest(
                    client_order_id="open-1",
                    symbol="XAUUSD",
                    side="BUY",
                    order_type="MARKET",
                    quantity=0.1,
                    stop_loss=2630.0,
                    expected_trade_mode="PAPER",
                )
                self.assertEqual(router.submit_order("user-46", acct_key, open_req).status, "FILLED")

                # Trigger StoplossGuard (2 SL hits)
                pm.record_trade_close(symbol="BTCUSDT", pnl_pct=-1.2, is_stoploss=True)
                pm.record_trade_close(symbol="ETHUSDT", pnl_pct=-1.1, is_stoploss=True)

                # New entry on XAUUSD is IMMEDIATELY blocked by StoplossGuard
                blocked_req = OrderRequest(
                    client_order_id="blocked-2",
                    symbol="XAUUSD",
                    side="BUY",
                    order_type="MARKET",
                    quantity=0.1,
                    stop_loss=2630.0,
                    expected_trade_mode="PAPER",
                )
                with self.assertRaises(CanonicalBrokerError) as ctx:
                    router.submit_order("user-46", acct_key, blocked_req)
                self.assertEqual(ctx.exception.code, "PROTECTION_LOCKED")
                self.assertIn("StoplossGuard", str(ctx.exception))

                # Closing order (reduce_only=True) MUST STILL PASS!
                close_req = OrderRequest(
                    client_order_id="close-1",
                    symbol="XAUUSD",
                    side="SELL",
                    order_type="MARKET",
                    quantity=0.1,
                    reduce_only=True,
                    expected_trade_mode="PAPER",
                )
                self.assertEqual(router.submit_order("user-46", acct_key, close_req).status, "FILLED")

    def test_issue22_diagnostics_before_after_and_anti_overfit_budgeted_sweep(self) -> None:
        before_trades = [
            {"entryTime": "2026-12-21T02:00:00Z", "pnl": -50.0, "mfe": 10.0, "mae": -60.0},  # Mon Asia
            {"entryTime": "2026-12-21T09:00:00Z", "pnl": -40.0, "mfe": 15.0, "mae": -45.0},  # Mon London
            {"entryTime": "2026-12-21T15:00:00Z", "pnl": 120.0, "mfe": 140.0, "mae": -20.0},  # Mon NY
            {"entryTime": "2026-12-22T16:00:00Z", "pnl": -30.0, "mfe": 5.0, "mae": -35.0},   # Tue NY
        ]
        after_trades = [
            {"entryTime": "2026-12-21T15:00:00Z", "pnl": 120.0, "mfe": 140.0, "mae": -20.0},
            {"entryTime": "2026-12-22T14:00:00Z", "pnl": 95.0, "mfe": 110.0, "mae": -15.0},
        ]

        diag = compute_strategy_diagnostics(before_trades)
        self.assertEqual(diag["maxConsecutiveLosses"], 2)
        self.assertEqual(diag["bySession"]["Asia"]["trades"], 1)
        self.assertEqual(diag["bySession"]["London"]["trades"], 1)
        self.assertEqual(diag["bySession"]["NY"]["trades"], 2)
        self.assertEqual(diag["byWeekday"]["Mon"]["trades"], 3)
        self.assertGreater(diag["mfe"]["avg"], 0.0)
        self.assertLess(diag["mae"]["avg"], 0.0)

        comp = compare_before_after(before_trades, after_trades)
        self.assertGreater(comp["delta"]["netPnl"], 0.0)
        self.assertLess(comp["delta"]["maxConsecutiveLosses"], 0)

        # Anti-Overfit Suite + Budgeted Sweep (250 combos clamped to 100)
        bars = _synthetic_bars(200)

        def eval_fn(slice_bars: list[dict[str, float]], params: dict) -> dict:
            fast = int(params.get("fast", 5))
            slow = int(params.get("slow", 15))
            sharpe = 1.6 - abs(fast - 8) * 0.05 - abs(slow - 20) * 0.02
            pnls = [40.0 if (i % 3 != 0) else -25.0 for i in range(max(10, len(slice_bars) // 5))]
            return {
                "sharpe": round(sharpe, 4),
                "netProfit": sum(pnls),
                "totalTrades": len(pnls),
                "trades": [{"pnl": p} for p in pnls],
            }

        t0 = time.perf_counter()
        report = run_anti_overfit_suite(
            bars,
            eval_fn,
            base_params={"fast": 8, "slow": 20},
            param_grid={
                "fast": list(range(3, 13)),   # 10 values
                "slow": list(range(15, 40)),  # 25 values -> 250 combos > 100 budget!
            },
            max_combinations=150,  # Hard-clamped to 100
            max_wall_clock_seconds=60.0,
        )
        sweep_ms = (time.perf_counter() - t0) * 1000.0

        self.assertEqual(report["inSampleBars"], 140)
        self.assertEqual(report["outOfSampleBars"], 60)
        self.assertEqual(len(report["walkForward"]), 4)
        self.assertIn(report["overfitRisk"].get("level", report["overfitRisk"].get("risk")), ("LOW", "MEDIUM", "HIGH"))
        self.assertIsNotNone(report["monteCarlo"]["p95DrawdownPct"])
        self.assertEqual(report["sweep"]["evaluated"], 100)
        self.assertTrue(report["sweep"]["truncated"])
        self.assertIsNotNone(report["sweep"]["stabilityPlateau"])
        print(f"BENCH_SWEEP_ANTI_OVERFIT: evaluated=100/250 truncated=True elapsed_ms={sweep_ms:.2f}ms")


if __name__ == "__main__":
    unittest.main()
