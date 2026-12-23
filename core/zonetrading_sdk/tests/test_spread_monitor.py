"""Tests for Issue #49: Read-Only Cross-Exchange Spread & Funding Rate Monitor."""

from __future__ import annotations

import ast
import json
import math
import statistics
import subprocess
import sys
import unittest
from pathlib import Path

from zonetrading_sdk.quant.spread_monitor import (
    SpreadMonitor,
    SpreadSnapshot,
    VenueQuote,
)


def _assert_snapshot_finite_and_json_safe(
    tc: unittest.TestCase, snapshot: SpreadSnapshot
) -> None:
    numeric_fields = (
        snapshot.raw_spread_bps,
        snapshot.mid_spread_bps,
        snapshot.executable_spread_bps,
        snapshot.z_score,
        snapshot.funding_diff_bps,
        snapshot.net_edge_bps,
        snapshot.total_fee_bps,
        snapshot.net_edge_with_funding_bps,
    )
    for val in numeric_fields:
        tc.assertTrue(math.isfinite(val), f"Expected finite metric, got {val!r}")
    serialized = json.dumps(snapshot.payload(), allow_nan=False)
    tc.assertIsInstance(serialized, str)


class TestSpreadMonitorAnalyticAndCrossVenue(unittest.TestCase):
    def test_binance_spot_vs_futures_analytic_basis_and_net_edge(self) -> None:
        # Leg A: Binance Spot BTCUSDT @ (100_000.0, 100_000.0) -> mid = 100_000.0
        # Leg B: Binance Futures BTCUSDT @ (100_500.0, 100_500.0) -> mid = 100_500.0
        # raw_spread_bps = (500 / 100_000) * 10_000 = 50.0 bps
        # mid_spread_bps = (500 / 100_250) * 10_000 = 49.87531172... bps
        # executable_spread_bps (Buy A @ 100_000, Sell B @ 100_500) = 50.0 bps
        # fees = 4.0 + 2.0 = 6.0 bps -> net_edge_bps = 44.0 bps
        # funding carry = (0.0003 - 0.0) * 10_000 = 3.0 bps -> with funding = 47.0 bps
        leg_a = VenueQuote(
            venue="binance_spot",
            symbol="BTCUSDT",
            bid=100_000.0,
            ask=100_000.0,
            funding_rate=0.0,
            fee_bps=4.0,
            timestamp_ms=1_700_000_000_000,
        )
        leg_b = VenueQuote(
            venue="binance_futures",
            symbol="BTCUSDT",
            bid=100_500.0,
            ask=100_500.0,
            funding_rate=0.0003,
            fee_bps=2.0,
            timestamp_ms=1_700_000_000_120,
        )

        monitor = SpreadMonitor(window_size=60, z_threshold=2.0, min_net_edge_bps=5.0)
        snap = monitor.update("BTC_SPOT_PERP", leg_a, leg_b)

        self.assertEqual(snap.pair_id, "BTC_SPOT_PERP")
        self.assertEqual(snap.direction, "BUY_A_SELL_B")
        self.assertEqual(snap.timestamp_ms, 1_700_000_000_120)
        self.assertAlmostEqual(snap.raw_spread_bps, 50.0, places=9)
        self.assertAlmostEqual(
            snap.mid_spread_bps, (500.0 / 100_250.0) * 10_000.0, places=9
        )
        self.assertAlmostEqual(snap.executable_spread_bps, 50.0, places=9)
        self.assertAlmostEqual(snap.funding_diff_bps, 3.0, places=9)
        self.assertAlmostEqual(snap.net_edge_bps, 44.0, places=9)
        self.assertAlmostEqual(snap.net_edge_with_funding_bps, 47.0, places=9)
        # n = 1 -> Z-score must be 0.0 and no spurious alert
        self.assertEqual(snap.z_score, 0.0)
        self.assertFalse(snap.alert_triggered)
        _assert_snapshot_finite_and_json_safe(self, snap)

    def test_mt5_xauusd_vs_binance_futures_xauusdt_reverse_direction(self) -> None:
        # Leg A (MT5 XAUUSD) is more expensive than Leg B (Binance Futures XAUUSDT)
        # Buy B @ ask=2640.0, Sell A @ bid=2650.0 -> (2650 - 2640) / 2640 * 10_000
        leg_a = VenueQuote(
            venue="mt5",
            symbol="XAUUSD",
            bid=2_650.0,
            ask=2_650.5,
            funding_rate=-0.0001,
            fee_bps=1.5,
            timestamp_ms=1000,
        )
        leg_b = VenueQuote(
            venue="binance_futures",
            symbol="XAUUSDT",
            bid=2_639.5,
            ask=2_640.0,
            funding_rate=0.0002,
            fee_bps=2.5,
            timestamp_ms=1050,
        )

        monitor = SpreadMonitor(window_size=10, z_threshold=2.0, min_net_edge_bps=0.0)
        snap = monitor.update(None, leg_a, leg_b)

        expected_pair = "mt5:XAUUSD::binance_futures:XAUUSDT"
        self.assertEqual(snap.pair_id, expected_pair)
        self.assertEqual(snap.direction, "BUY_B_SELL_A")
        expected_exec = ((2_650.0 - 2_640.0) / 2_640.0) * 10_000.0
        self.assertAlmostEqual(snap.executable_spread_bps, expected_exec, places=9)
        self.assertAlmostEqual(snap.net_edge_bps, expected_exec - 4.0, places=9)
        # Long B (pays +0.0002), Short A (pays -0.0001 -> receives -0.0001) => -3.0 bps carry
        self.assertAlmostEqual(snap.funding_diff_bps, -3.0, places=9)
        _assert_snapshot_finite_and_json_safe(self, snap)

    def test_enveloping_quotes_never_pair_same_venue_bid_and_ask(self) -> None:
        # Leg A has wide spread (99, 103); Leg B has tight spread (100, 101).
        # Cross-venue options:
        # - Buy A @ 103, Sell B @ 100 -> -291.26 bps
        # - Buy B @ 101, Sell A @ 99  -> -198.02 bps (best cross-venue, still negative)
        # Must NOT compute B.bid - B.ask = -99.01 bps!
        leg_a = VenueQuote("mt5", "XAUUSD", bid=99.0, ask=103.0)
        leg_b = VenueQuote("binance_futures", "XAUUSDT", bid=100.0, ask=101.0)

        monitor = SpreadMonitor()
        snap = monitor.update("XAU_PAIR", leg_a, leg_b)

        expected_best_cross = ((99.0 - 101.0) / 101.0) * 10_000.0
        self.assertAlmostEqual(snap.executable_spread_bps, expected_best_cross, places=9)
        self.assertEqual(snap.direction, "NEUTRAL")
        self.assertLess(snap.executable_spread_bps, 0.0)
        _assert_snapshot_finite_and_json_safe(self, snap)

    def test_include_funding_carry_option_adjusts_net_edge(self) -> None:
        leg_a = VenueQuote("binance_spot", "BTCUSDT", bid=100.0, ask=100.0, funding_rate=0.0, fee_bps=2.0)
        leg_b = VenueQuote("binance_futures", "BTCUSDT", bid=100.1, ask=100.1, funding_rate=0.0005, fee_bps=2.0)

        # Executable spread = 10.0 bps, fees = 4.0 bps, funding_diff = +5.0 bps
        base_monitor = SpreadMonitor(include_funding_carry=False)
        carry_monitor = SpreadMonitor(include_funding_carry=True)

        snap_base = base_monitor.update("BTC", leg_a, leg_b)
        snap_carry = carry_monitor.update("BTC", leg_a, leg_b)

        self.assertAlmostEqual(snap_base.net_edge_bps, 6.0, places=9)
        self.assertAlmostEqual(snap_base.net_edge_with_funding_bps, 11.0, places=9)
        self.assertAlmostEqual(snap_carry.net_edge_bps, 11.0, places=9)
        self.assertAlmostEqual(snap_carry.net_edge_with_funding_bps, 11.0, places=9)


class TestRollingZScoreAndAlerts(unittest.TestCase):
    def test_zero_variance_returns_zero_z_score_even_when_prices_move(self) -> None:
        monitor = SpreadMonitor(window_size=10, z_threshold=2.0, min_net_edge_bps=0.0)

        # Exact 10 bps basis maintained across different underlying price levels
        for idx, base in enumerate((1_000.0, 1_500.0, 2_000.0, 2_500.0, 3_000.0)):
            leg_a = VenueQuote("binance_spot", "BTCUSDT", bid=base, ask=base, timestamp_ms=idx)
            leg_b = VenueQuote(
                "binance_futures",
                "BTCUSDT",
                bid=base * 1.001,
                ask=base * 1.001,
                timestamp_ms=idx,
            )
            snap = monitor.update("BTC_BASIS", leg_a, leg_b)
            self.assertEqual(snap.z_score, 0.0)
            self.assertFalse(snap.alert_triggered)

    def test_rolling_z_score_matches_exact_statistics_and_evicts_old_values(self) -> None:
        monitor = SpreadMonitor(window_size=5, z_threshold=1.5, min_net_edge_bps=5.0)

        # Feed 4 baseline ticks around ~10 bps, then a spike at ~50 bps
        spreads_bps_inputs = [10.0, 12.0, 8.0, 10.0, 50.0, 10.0, 10.0, 10.0, 10.0, 10.0]
        recorded_mids: list[float] = []

        for i, bps in enumerate(spreads_bps_inputs):
            leg_a = VenueQuote("binance_spot", "BTCUSDT", bid=10_000.0, ask=10_000.0, fee_bps=1.0, timestamp_ms=i)
            px_b = 10_000.0 * (1.0 + bps / 10_000.0)
            leg_b = VenueQuote("binance_futures", "BTCUSDT", bid=px_b, ask=px_b, fee_bps=1.0, timestamp_ms=i)
            snap = monitor.update("BTC", leg_a, leg_b)
            recorded_mids.append(snap.mid_spread_bps)

            window = recorded_mids[-5:]
            if len(window) < 2:
                expected_z = 0.0
            else:
                std = statistics.stdev(window)
                expected_z = 0.0 if std <= 1e-12 else (window[-1] - statistics.fmean(window)) / std
            self.assertAlmostEqual(snap.z_score, expected_z, places=9)

            if i == 4:
                # Spike tick: Z-score > 1.5 and net_edge = 50 - 2 = 48 >= 5 -> alert!
                self.assertGreater(snap.z_score, 1.5)
                self.assertTrue(snap.alert_triggered)

        # After 5 baseline ticks at 10.0 bps, the 50 bps spike was evicted from window_size=5
        self.assertEqual(len(monitor.history("BTC")), 5)
        latest = monitor.latest("BTC")
        assert latest is not None
        self.assertEqual(latest.z_score, 0.0)
        self.assertFalse(latest.alert_triggered)

    def test_alert_suppressed_when_fees_exceed_executable_spread(self) -> None:
        monitor = SpreadMonitor(window_size=5, z_threshold=1.5, min_net_edge_bps=0.0)

        for i, bps in enumerate((0.0, 0.0, 0.0, 5.0)):
            leg_a = VenueQuote("mt5", "XAUUSD", bid=2000.0, ask=2000.0, fee_bps=4.0, timestamp_ms=i)
            px_b = 2000.0 * (1.0 + bps / 10_000.0)
            leg_b = VenueQuote("binance_futures", "XAUUSDT", bid=px_b, ask=px_b, fee_bps=4.0, timestamp_ms=i)
            snap = monitor.update("XAU", leg_a, leg_b)

        # On tick 3: Z-score is 1.5 (exact for [0, 0, 0, x]), executable_spread = 5.0 bps,
        # but total fees = 8.0 bps -> net_edge_bps = -3.0 bps < 0.0 -> NO alert!
        self.assertGreaterEqual(abs(snap.z_score), 1.5)
        self.assertLess(snap.net_edge_bps, 0.0)
        self.assertFalse(snap.alert_triggered)

    def test_multi_pair_isolation_and_reset(self) -> None:
        monitor = SpreadMonitor(window_size=4)
        q1_a = VenueQuote("binance_spot", "BTCUSDT", bid=50_000.0, ask=50_001.0)
        q1_b = VenueQuote("binance_futures", "BTCUSDT", bid=50_050.0, ask=50_052.0)
        q2_a = VenueQuote("mt5", "XAUUSD", bid=2_500.0, ask=2_500.5)
        q2_b = VenueQuote("binance_futures", "XAUUSDT", bid=2_501.0, ask=2_501.5)

        monitor.update("BTC", q1_a, q1_b)
        monitor.update("XAU", q2_a, q2_b)

        self.assertEqual(set(monitor.pair_ids()), {"BTC", "XAU"})
        self.assertEqual(len(monitor.history("BTC")), 1)
        self.assertEqual(len(monitor.history("XAU")), 1)

        monitor.reset("BTC")
        self.assertEqual(monitor.pair_ids(), ("XAU",))
        self.assertIsNone(monitor.latest("BTC"))

        monitor.reset()
        self.assertEqual(monitor.pair_ids(), ())


class TestValidationAndGuards(unittest.TestCase):
    def test_invalid_quotes_and_nan_inf_rejected(self) -> None:
        invalid_cases = [
            dict(venue="", symbol="BTCUSDT", bid=100.0, ask=101.0),
            dict(venue="binance", symbol=" ", bid=100.0, ask=101.0),
            dict(venue="binance", symbol="BTCUSDT", bid=0.0, ask=101.0),
            dict(venue="binance", symbol="BTCUSDT", bid=-10.0, ask=101.0),
            dict(venue="binance", symbol="BTCUSDT", bid=102.0, ask=101.0),
            dict(venue="binance", symbol="BTCUSDT", bid=float("nan"), ask=101.0),
            dict(venue="binance", symbol="BTCUSDT", bid=100.0, ask=float("inf")),
            dict(venue="binance", symbol="BTCUSDT", bid=100.0, ask=float("-inf")),
            dict(venue="binance", symbol="BTCUSDT", bid=True, ask=101.0),
            dict(venue="binance", symbol="BTCUSDT", bid=100.0, ask=101.0, funding_rate=float("nan")),
            dict(venue="binance", symbol="BTCUSDT", bid=100.0, ask=101.0, fee_bps=float("inf")),
            dict(venue="binance", symbol="BTCUSDT", bid=100.0, ask=101.0, timestamp_ms=-1),
        ]
        for kwargs in invalid_cases:
            with self.subTest(kwargs=kwargs):
                with self.assertRaises(ValueError):
                    VenueQuote(**kwargs)

    def test_invalid_monitor_parameters_rejected(self) -> None:
        for bad_kwargs in (
            dict(window_size=0),
            dict(window_size=-5),
            dict(window_size=True),
            dict(z_threshold=-0.1),
            dict(z_threshold=float("nan")),
            dict(min_net_edge_bps=float("inf")),
        ):
            with self.subTest(bad_kwargs=bad_kwargs):
                with self.assertRaises(ValueError):
                    SpreadMonitor(**bad_kwargs)

    def test_extreme_finite_prices_produce_zero_nan_or_inf(self) -> None:
        monitor = SpreadMonitor(window_size=5)
        q_small = VenueQuote("mt5", "MICRO", bid=1e-9, ask=1.01e-9, timestamp_ms=1)
        q_large = VenueQuote("binance_futures", "MEGA", bid=1e308, ask=1e308, timestamp_ms=1)

        snap1 = monitor.update("EXTREME_1", q_small, q_small)
        _assert_snapshot_finite_and_json_safe(self, snap1)

        snap2 = monitor.update("EXTREME_2", q_small, q_large)
        _assert_snapshot_finite_and_json_safe(self, snap2)

        snap3 = monitor.update("EXTREME_2", q_small, q_large)
        _assert_snapshot_finite_and_json_safe(self, snap3)


class TestReadOnlyIsolation(unittest.TestCase):
    def test_spread_monitor_is_pure_stdlib_and_never_imports_execution_router(self) -> None:
        module_path = (
            Path(__file__).resolve().parents[1] / "quant" / "spread_monitor.py"
        )
        source = module_path.read_text(encoding="utf-8")
        tree = ast.parse(source, filename=str(module_path))

        imported_roots: set[str] = set()
        imported_full: set[str] = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    imported_full.add(alias.name)
                    imported_roots.add(alias.name.split(".")[0])
            elif isinstance(node, ast.ImportFrom):
                mod = node.module or ""
                imported_full.add(mod)
                if mod:
                    imported_roots.add(mod.split(".")[0])

        allowed_stdlib = {"__future__", "collections", "dataclasses", "math", "statistics", "typing"}
        self.assertTrue(
            imported_roots.issubset(allowed_stdlib),
            f"Unexpected non-stdlib imports: {imported_roots - allowed_stdlib}",
        )
        for forbidden in ("zonetrading_sdk", "execution", "router", "connectors", "BE"):
            self.assertNotIn(forbidden, imported_roots)
        for full_name in imported_full:
            self.assertNotIn("execution", full_name)
            self.assertNotIn("router", full_name)
        self.assertNotIn("ExecutionRouter", source)
        self.assertNotIn("execution.router", source)

    def test_loading_spread_monitor_directly_does_not_import_execution_router(self) -> None:
        module_path = (
            Path(__file__).resolve().parents[1] / "quant" / "spread_monitor.py"
        )
        code = (
            "import importlib.util, sys; "
            f"spec = importlib.util.spec_from_file_location('isolated_spread_monitor', {str(module_path)!r}); "
            "mod = importlib.util.module_from_spec(spec); "
            "sys.modules['isolated_spread_monitor'] = mod; "
            "spec.loader.exec_module(mod); "
            "bad = [m for m in sys.modules if 'execution' in m or 'router' in m or 'connectors' in m]; "
            "assert not bad, f'Forbidden modules loaded: {bad}'"
        )
        proc = subprocess.run(
            [sys.executable, "-c", code],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, msg=proc.stderr or proc.stdout)


if __name__ == "__main__":
    unittest.main()
