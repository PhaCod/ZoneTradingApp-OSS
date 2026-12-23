"""Unit tests & benchmarks for Issue #66: Continuous Futures Rollover, Margin Accounting & FND Risk Guard."""

from __future__ import annotations

import tempfile
import unittest
from datetime import date, datetime, timezone
from types import SimpleNamespace

from fastapi import HTTPException

from BE import paper_broker
from BE.market_data.local_cache import LocalMarketDataCache
from zonetrading_sdk.backtest.derivatives_margin import (
    DerivativesMarginAccount,
    FndRiskGuard,
    FndRiskViolationError,
    InsufficientMarginError,
    compute_contract_pnl,
    compute_notional_exposure,
)
from zonetrading_sdk.ohlc.models import CanonicalBar
from zonetrading_sdk.ohlc.rollover import (
    ContractBars,
    stitch_continuous_futures,
    stitch_from_local_cache,
)
from zonetrading_sdk.symbology import BUILTIN_DERIVATIVE_ROOTS


def _make_daily_bars(
    start_day: date,
    closes: list[float],
    *,
    source: str = "cme",
) -> list[CanonicalBar]:
    bars: list[CanonicalBar] = []
    base_ts = int(datetime(start_day.year, start_day.month, start_day.day, tzinfo=timezone.utc).timestamp())
    for idx, c in enumerate(closes):
        ts = base_ts + idx * 86400
        bars.append(
            CanonicalBar(
                time_sec=ts,
                open=c - 1.0,
                high=c + 2.0,
                low=c - 2.0,
                close=c,
                volume=1000.0 + idx * 10.0,
                source=source,
                timeframe="1d",
                closed=True,
            )
        )
    return bars


class TestContinuousRollover(unittest.TestCase):
    def _four_quarterly_contracts(self) -> list[ContractBars]:
        # 4 overlapping quarterly contracts with deliberate contango jumps (+15, +22, +18)
        # Q1 (H26): days 0..4 (closes 2000..2004)
        # Q2 (M26): days 4..8 (overlaps day 4 at 2019 -> +15 contango, then +1/day)
        # Q3 (U26): days 8..12 (overlaps day 8 at 2045 -> +22 contango, then +1/day)
        # Q4 (Z26): days 12..16 (overlaps day 12 at 2067 -> +18 contango, then +1/day)
        c1 = ContractBars("GCH26", tuple(_make_daily_bars(date(2026, 1, 1), [2000.0, 2001.0, 2002.0, 2003.0, 2004.0])))
        c2 = ContractBars("GCM26", tuple(_make_daily_bars(date(2026, 1, 5), [2019.0, 2020.0, 2021.0, 2022.0, 2023.0])))
        c3 = ContractBars("GCU26", tuple(_make_daily_bars(date(2026, 1, 9), [2045.0, 2046.0, 2047.0, 2048.0, 2049.0])))
        c4 = ContractBars("GCZ26", tuple(_make_daily_bars(date(2026, 1, 13), [2067.0, 2068.0, 2069.0, 2070.0, 2071.0])))
        return [c1, c2, c3, c4]

    def test_panama_4_quarterly_contracts_zero_rollover_gap(self) -> None:
        contracts = self._four_quarterly_contracts()
        res = stitch_continuous_futures(contracts, method="panama")

        self.assertEqual(len(res.adjustments), 3)
        self.assertEqual(len(res.roll_dates), 3)
        self.assertEqual(len(res.bars), 17)
        self.assertEqual(len(res.active_contract_by_bar), 17)
        self.assertEqual(res.max_rollover_gap, 0.0)

        # Every single bar-to-bar close delta must be exactly +1.0 (0 artificial roll jump!)
        deltas = [res.bars[i].close - res.bars[i - 1].close for i in range(1, len(res.bars))]
        max_err = max(abs(d - 1.0) for d in deltas)
        print(f"BENCH_ISSUE66_ROLLOVER_GAP={res.max_rollover_gap:.1f} (panama_max_step_err={max_err:.2e})")
        self.assertLess(max_err, 1e-9)
        # Anchor (latest contract) close matches actual market price
        self.assertAlmostEqual(res.bars[-1].close, 2071.0, places=9)

    def test_ratio_4_quarterly_contracts_zero_rollover_gap(self) -> None:
        contracts = self._four_quarterly_contracts()
        res = stitch_continuous_futures(contracts, method="ratio")

        self.assertEqual(len(res.adjustments), 3)
        self.assertEqual(res.max_rollover_gap, 0.0)
        self.assertAlmostEqual(res.bars[-1].close, 2071.0, places=9)

        # Verify at each roll boundary, adjusted prior close matches new contract overlap close exactly
        for adj in res.adjustments:
            self.assertEqual(adj.gap_after_adjustment, 0.0)
            self.assertGreater(adj.ratio_factor, 1.0)

    def test_stitch_from_local_market_data_cache(self) -> None:
        contracts = self._four_quarterly_contracts()
        with tempfile.TemporaryDirectory() as tmpdir:
            cache = LocalMarketDataCache(root_dir=tmpdir, backend="jsonl_gz")
            for c in contracts:
                cache.save_series("cme", c.contract, "1d", list(c.bars))
            res = stitch_from_local_cache(
                cache,
                "cme",
                [c.contract for c in contracts],
                timeframe="1d",
                method="panama",
            )
            self.assertEqual(len(res.bars), 17)
            self.assertEqual(res.max_rollover_gap, 0.0)


class TestDerivativesMarginAndMTM(unittest.TestCase):
    def test_exact_pnl_and_margin_math_across_all_4_roots(self) -> None:
        vn = BUILTIN_DERIVATIVE_ROOTS["VN30F"].build_spec(2026, 12)
        gc = BUILTIN_DERIVATIVE_ROOTS["GC"].build_spec(2026, 12)
        cl = BUILTIN_DERIVATIVE_ROOTS["CL"].build_spec(2027, 1)
        zs = BUILTIN_DERIVATIVE_ROOTS["ZS"].build_spec(2026, 11)

        # (spec, side, qty, entry, exit, expected_pnl, expected_notional_at_exit)
        cases = [
            (vn, "LONG", 2.0, 1300.0, 1312.5, 2_500_000.0, 262_500_000.0),
            (gc, "SHORT", 3.0, 2650.0, 2635.5, 4_350.0, 790_650.0),
            (cl, "LONG", 2.0, 72.50, 74.25, 3_500.0, 148_500.0),
            (zs, "LONG", 4.0, 1020.0, 1032.25, 2_450.0, 206_450.0),
        ]
        max_err = 0.0
        for spec, side, qty, entry, exit_p, exp_pnl, exp_notional in cases:
            pnl = compute_contract_pnl(spec, side, qty, entry, exit_p)
            notional = compute_notional_exposure(spec, qty, exit_p)
            max_err = max(max_err, abs(pnl - exp_pnl), abs(notional - exp_notional))
            self.assertLess(abs(pnl - exp_pnl), 1e-6)
            self.assertLess(abs(notional - exp_notional), 1e-6)

        print(f"BENCH_ISSUE66_MARGIN_MAX_ERR={max_err:.2e}")
        self.assertLess(max_err, 1e-6)

    def test_net_worth_excludes_leveraged_notional_and_mtm_margin_call_liquidation(self) -> None:
        gc = BUILTIN_DERIVATIVE_ROOTS["GC"].build_spec(2026, 12)  # mult=100, IM=11000, MM=10000
        acct = DerivativesMarginAccount(initial_cash=25_000.0, liquidation_maintenance_ratio=0.5)
        acct.open_position(gc, "LONG", 1.0, 2600.0)

        snap0 = acct.snapshot()
        # Net Worth / Equity MUST equal 25,000 — NEVER 25,000 + 260,000 notional!
        self.assertAlmostEqual(snap0.equity, 25_000.0, places=6)
        self.assertAlmostEqual(snap0.notional_exposure, 260_000.0, places=6)
        self.assertAlmostEqual(snap0.leverage, 260_000.0 / 25_000.0, places=6)
        self.assertAlmostEqual(snap0.free_margin, 14_000.0, places=6)
        self.assertFalse(snap0.margin_call_active)

        # Insufficient margin check
        with self.assertRaises(InsufficientMarginError):
            acct.open_position(gc, "LONG", 2.0, 2600.0)  # needs 22,000 > 14,000 free margin

        # Daily MTM settlement +$20/oz -> +$2,000 settled to cash
        snap1 = acct.mark_to_market({gc.raw_symbol: 2620.0}, settle_daily=True, as_of="2026-10-02")
        self.assertAlmostEqual(snap1.cash_balance, 27_000.0, places=6)
        self.assertAlmostEqual(snap1.equity, 27_000.0, places=6)
        self.assertAlmostEqual(snap1.unrealized_pnl, 0.0, places=6)

        # Drop -$180/oz -> -$18,000 -> equity = 9,000 < MM (10,000) -> Margin Call (above 5,000 liq threshold)
        snap2 = acct.mark_to_market({gc.raw_symbol: 2440.0}, settle_daily=False, as_of="2026-10-03")
        self.assertTrue(snap2.margin_call_active)
        self.assertFalse(snap2.liquidation_triggered)
        self.assertEqual(len(acct.margin_calls), 1)
        self.assertIn(gc.raw_symbol, acct.positions)

        # Further drop -$225/oz from 2620 -> 2395 -> equity = 4,500 <= 5,000 (0.5 * MM) -> Forced Liquidation
        snap3 = acct.mark_to_market({gc.raw_symbol: 2395.0}, settle_daily=False, as_of="2026-10-04")
        self.assertTrue(snap3.liquidation_triggered)
        self.assertEqual(len(acct.liquidations), 1)
        self.assertNotIn(gc.raw_symbol, acct.positions)
        self.assertAlmostEqual(snap3.equity, 4_500.0, places=6)


class TestFndRiskGuard(unittest.TestCase):
    def test_physical_delivery_blocked_in_pre_fnd_but_reduce_only_allowed(self) -> None:
        guard = FndRiskGuard(pre_fnd_days=3, warning_days=7)
        gc = BUILTIN_DERIVATIVE_ROOTS["GC"].build_spec(2026, 12)  # FND = 2026-11-30, Expiry = 2026-12-29

        # 10 days before FND: clean ALLOW
        ok = guard.check_order(gc, date(2026, 11, 20), reduce_only=False)
        self.assertTrue(ok.allowed)
        self.assertEqual(ok.action, "ALLOW")

        # 5 days before FND: ALLOW with APPROACHING_FND warning
        warn = guard.check_order(gc, date(2026, 11, 25), reduce_only=False)
        self.assertTrue(warn.allowed)
        self.assertEqual(warn.action, "WARN")
        self.assertTrue(any(w.code == "APPROACHING_FND" for w in warn.warnings))

        # 2 days before FND: BLOCK new entry
        blocked = guard.check_order(gc, date(2026, 11, 28), reduce_only=False)
        self.assertFalse(blocked.allowed)
        self.assertEqual(blocked.action, "BLOCK")
        self.assertTrue(any(w.code == "PRE_FND_WINDOW" for w in blocked.warnings))

        # Same date with reduce_only=True: ALWAYS ALLOWED
        closing = guard.check_order(gc, date(2026, 11, 28), reduce_only=True)
        self.assertTrue(closing.allowed)

        # Integrated with DerivativesMarginAccount
        acct = DerivativesMarginAccount(initial_cash=50_000.0, fnd_guard=guard)
        acct.open_position(gc, "LONG", 1.0, 2600.0, as_of=date(2026, 11, 20))
        with self.assertRaises(FndRiskViolationError):
            acct.open_position(gc, "LONG", 1.0, 2610.0, as_of=date(2026, 11, 28))
        # Closing inside pre-FND window succeeds
        pnl = acct.close_position(gc.raw_symbol, 1.0, 2615.0, as_of=date(2026, 11, 28))
        self.assertAlmostEqual(pnl, 1_500.0, places=6)

    def test_cash_settled_vn30f_allowed_until_expiry(self) -> None:
        guard = FndRiskGuard(pre_fnd_days=3, warning_days=7)
        vn = BUILTIN_DERIVATIVE_ROOTS["VN30F"].build_spec(2026, 12)  # Expiry = 2026-12-17, cash-settled

        # On expiry day itself: still allowed (with APPROACHING_EXPIRY warning)
        on_exp = guard.check_order(vn, date(2026, 12, 17), reduce_only=False)
        self.assertTrue(on_exp.allowed)
        self.assertTrue(any(w.code == "APPROACHING_EXPIRY" for w in on_exp.warnings))

        # Day after expiry: blocked for new entry, allowed for reduce_only
        after_exp = guard.check_order(vn, date(2026, 12, 18), reduce_only=False)
        self.assertFalse(after_exp.allowed)
        after_close = guard.check_order(vn, date(2026, 12, 18), reduce_only=True)
        self.assertTrue(after_close.allowed)


class TestPaperBrokerDerivativesIntegration(unittest.TestCase):
    def test_paper_broker_contract_multiplier_pnl_and_margin_check(self) -> None:
        book = paper_broker.new_book()
        book["balance"] = 25_000.0
        instrument = {
            "minLot": 1.0,
            "lotStep": 1.0,
            "maxLot": 100.0,
            "tickSize": 0.1,
            "contractMultiplier": 100.0,  # GC COMEX Gold
            "initialMargin": 11_000.0,
        }
        body = SimpleNamespace(
            requestId="req-gc-1",
            server="ZoneTrading Paper",
            login=1,
            action="place",
            symbol="GCZ26",
            side="BUY",
            kind="MARKET",
            quantity=1.0,
            price=None,
            stopLoss=None,
            takeProfit=None,
            breakEvenTrigger=None,
            targets=[],
            ticket=None,
            group=None,
            model_dump_json=lambda: '{"requestId":"req-gc-1"}',
        )
        paper_broker.execute_paper(book, body, {"bid": 2600.0, "ask": 2600.0}, instrument)
        self.assertEqual(len(book["positions"]), 1)
        pos = book["positions"][0]
        self.assertAlmostEqual(pos["margin"], 11_000.0, places=6)
        self.assertAlmostEqual(pos["notionalExposure"], 260_000.0, places=6)

        # Mark book at 2615.0 -> unrealized PnL = +15 * 1 * 100 = +1,500
        paper_broker.mark_book(book, {"GCZ26": {"bid": 2615.0, "ask": 2615.2}})
        self.assertAlmostEqual(pos["unrealizedPnl"], 1_500.0, places=6)

        # Try opening 2 more contracts (needs 22,000 > free margin 15,500) -> 422
        body2 = SimpleNamespace(
            **{
                **body.__dict__,
                "requestId": "req-gc-2",
                "quantity": 2.0,
                "model_dump_json": lambda: '{"requestId":"req-gc-2"}',
            }
        )
        with self.assertRaises(HTTPException) as ctx:
            paper_broker.execute_paper(book, body2, {"bid": 2615.0, "ask": 2615.2}, instrument)
        self.assertEqual(ctx.exception.status_code, 422)

        # Close position at 2615.0 -> balance = 25,000 + 1,500 = 26,500
        paper_broker.close_position(book, pos, 1.0, 2615.0)
        self.assertAlmostEqual(book["balance"], 26_500.0, places=6)

    def test_scale_in_after_daily_mtm_settlement_does_not_double_count_pnl(self) -> None:
        spec = BUILTIN_DERIVATIVE_ROOTS["GC"].build_spec(2026, 12)
        acct = DerivativesMarginAccount(initial_cash=50_000.0)
        acct.open_position(spec, "LONG", 1.0, 2600.0)

        # Daily MTM settlement at 2620.0 -> +$2,000 settled into cash (cash=52,000, last_settlement=2620)
        snap1 = acct.mark_to_market({"GCZ26": 2620.0}, settle_daily=True)
        self.assertAlmostEqual(acct.cash_balance, 52_000.0, places=6)
        self.assertAlmostEqual(snap1.equity, 52_000.0, places=6)
        self.assertAlmostEqual(snap1.unrealized_pnl, 0.0, places=6)

        # Scale in +1 LONG at 2640.0 -> lot 1 has +$2,000 unrealized since 2620, lot 2 has $0
        # Weighted last_settlement_price MUST be 2630.0 -> equity MUST be 54,000.0 (no phantom +$2,000)
        pos = acct.open_position(spec, "LONG", 1.0, 2640.0)
        self.assertAlmostEqual(pos.entry_price, 2620.0, places=6)
        self.assertAlmostEqual(pos.last_settlement_price, 2630.0, places=6)
        self.assertAlmostEqual(pos.unrealized_pnl, 2_000.0, places=6)

        snap2 = acct.snapshot()
        self.assertAlmostEqual(snap2.equity, 54_000.0, places=6)
        self.assertAlmostEqual(snap2.unrealized_pnl, 2_000.0, places=6)


if __name__ == "__main__":
    unittest.main()
