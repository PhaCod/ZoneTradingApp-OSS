"""Tests for Issue #48: Point-in-Time Fundamental Store & Factor IC/RankIC Diagnostics."""

from __future__ import annotations

import json
import math
import sqlite3
import tempfile
import unittest
from pathlib import Path

from zonetrading_sdk.equities.fundamentals import FundamentalSnapshot, score_universe_factors
from zonetrading_sdk.equities.pit_store import PitFundamentalRecord, PitFundamentalStore
from zonetrading_sdk.quant.factor_eval import (
    FactorDiagnosticsReport,
    compute_factor_diagnostics,
)

DAY_SEC = 86_400


def _assert_json_safe(tc: unittest.TestCase, payload: object) -> None:
    dumped = json.dumps(payload, allow_nan=False)
    tc.assertIsInstance(dumped, str)


def _assert_report_finite(tc: unittest.TestCase, report: FactorDiagnosticsReport) -> None:
    for val in (
        report.ic_mean,
        report.ic_std,
        report.icir,
        report.rank_ic_mean,
        report.rank_ic_std,
        report.rank_ic_ir,
        report.quantile_spread,
        report.factor_turnover,
    ):
        tc.assertTrue(math.isfinite(val), f"Non-finite report metric: {val}")
    tc.assertGreaterEqual(report.factor_turnover, 0.0)
    tc.assertLessEqual(report.factor_turnover, 1.0)
    for item in report.per_period:
        for val in (
            item.ic,
            item.rank_ic,
            item.quantile_spread,
            item.top_quantile_return,
            item.bottom_quantile_return,
        ):
            tc.assertTrue(math.isfinite(val), f"Non-finite period metric: {val}")
        if item.turnover is not None:
            tc.assertTrue(math.isfinite(item.turnover))
            tc.assertGreaterEqual(item.turnover, 0.0)
            tc.assertLessEqual(item.turnover, 1.0)
    _assert_json_safe(tc, report.payload())


class TestPitFundamentalStore(unittest.TestCase):
    def test_zero_future_data_leakage_and_restatement_ordering(self) -> None:
        q1_end = 1_704_067_200  # 2024-01-01
        q1_announce = q1_end + 30 * DAY_SEC
        q1_restate = q1_end + 75 * DAY_SEC
        q2_end = q1_end + 90 * DAY_SEC
        q2_announce = q2_end + 25 * DAY_SEC
        # Out-of-order late restatement of Q1 filed *after* Q2 was already announced
        q1_late_restate = q2_announce + 10 * DAY_SEC

        with PitFundamentalStore(":memory:") as store:
            store.upsert(
                PitFundamentalRecord(
                    symbol="VNM",
                    period_end_sec=q1_end,
                    announced_at_sec=q1_announce,
                    pe=12.0,
                    roe=0.18,
                    sector="Consumer",
                    currency="VND",
                )
            )
            store.upsert(
                PitFundamentalRecord(
                    symbol="VNM",
                    period_end_sec=q1_end,
                    announced_at_sec=q1_restate,
                    pe=14.5,
                    roe=0.15,
                    sector="Consumer",
                    currency="VND",
                )
            )
            store.upsert(
                PitFundamentalRecord(
                    symbol="VNM",
                    period_end_sec=q2_end,
                    announced_at_sec=q2_announce,
                    pe=11.0,
                    roe=0.21,
                    sector="Consumer",
                    currency="VND",
                )
            )
            store.upsert(
                PitFundamentalRecord(
                    symbol="VNM",
                    period_end_sec=q1_end,
                    announced_at_sec=q1_late_restate,
                    pe=15.0,
                    roe=0.14,
                    sector="Consumer",
                    currency="VND",
                )
            )

            # Before first announcement: 0% leakage
            self.assertIsNone(store.get_as_of("VNM", q1_end))
            self.assertIsNone(store.get_as_of("VNM", q1_announce - 1))

            # Exact announcement boundary -> original Q1
            rec_initial = store.get_as_of("VNM", q1_announce)
            self.assertIsNotNone(rec_initial)
            assert rec_initial is not None
            self.assertEqual(rec_initial.period_end_sec, q1_end)
            self.assertAlmostEqual(rec_initial.pe or 0.0, 12.0)

            # Before restatement -> still original Q1
            rec_pre_restate = store.get_as_of("VNM", q1_restate - 1)
            assert rec_pre_restate is not None
            self.assertAlmostEqual(rec_pre_restate.pe or 0.0, 12.0)

            # At restatement -> updated Q1
            rec_restated = store.get_as_of("VNM", q1_restate)
            assert rec_restated is not None
            self.assertEqual(rec_restated.period_end_sec, q1_end)
            self.assertAlmostEqual(rec_restated.pe or 0.0, 14.5)
            self.assertAlmostEqual(rec_restated.roe or 0.0, 0.15)

            # At Q2 announcement -> Q2 is preferred over Q1
            rec_q2 = store.get_as_of("VNM", q2_announce)
            assert rec_q2 is not None
            self.assertEqual(rec_q2.period_end_sec, q2_end)
            self.assertAlmostEqual(rec_q2.pe or 0.0, 11.0)

            # After late Q1 restatement -> Q2 (newer period_end_sec) still wins!
            rec_after_late = store.get_as_of("VNM", q1_late_restate)
            assert rec_after_late is not None
            self.assertEqual(rec_after_late.period_end_sec, q2_end)
            self.assertAlmostEqual(rec_after_late.pe or 0.0, 11.0)

            # History respects as_of cutoff and ordering
            hist_mid = store.history_as_of("VNM", q1_restate)
            self.assertEqual(len(hist_mid), 2)
            self.assertEqual(
                [r.announced_at_sec for r in hist_mid],
                [q1_restate, q1_announce],
            )
            hist_all = store.history_as_of("VNM", q1_late_restate, limit=2)
            self.assertEqual(len(hist_all), 2)
            self.assertEqual(hist_all[0].period_end_sec, q2_end)
            self.assertEqual(hist_all[1].announced_at_sec, q1_late_restate)

    def test_anti_survivorship_bias_universe_as_of_and_wal_persistence(self) -> None:
        t0 = 1_700_000_000
        t_delist = t0 + 60 * DAY_SEC
        t_late_ipo = t0 + 90 * DAY_SEC

        with tempfile.TemporaryDirectory() as tmpdir:
            db_path = Path(tmpdir) / "pit_fundamentals.sqlite3"
            with PitFundamentalStore(db_path) as store:
                # Verify SQLite WAL mode on disk
                conn = sqlite3.connect(str(db_path))
                mode = conn.execute("PRAGMA journal_mode;").fetchone()[0]
                conn.close()
                self.assertEqual(str(mode).lower(), "wal")

                store.upsert_many(
                    [
                        PitFundamentalRecord(
                            symbol="SURVIVOR",
                            period_end_sec=t0 - 10 * DAY_SEC,
                            announced_at_sec=t0,
                            pe=10.0,
                            roe=0.22,
                            delisted_at_sec=None,
                        ),
                        PitFundamentalRecord(
                            symbol="BANKRUPT",
                            period_end_sec=t0 - 10 * DAY_SEC,
                            announced_at_sec=t0,
                            pe=5.0,
                            roe=0.05,
                            delisted_at_sec=None,
                        ),
                        # Later filing announces delisting date
                        PitFundamentalRecord(
                            symbol="BANKRUPT",
                            period_end_sec=t0 + 20 * DAY_SEC,
                            announced_at_sec=t0 + 30 * DAY_SEC,
                            pe=4.0,
                            roe=-0.10,
                            delisted_at_sec=t_delist,
                        ),
                        PitFundamentalRecord(
                            symbol="LATE_IPO",
                            period_end_sec=t_late_ipo - 5 * DAY_SEC,
                            announced_at_sec=t_late_ipo,
                            pe=25.0,
                            roe=0.30,
                            delisted_at_sec=None,
                        ),
                    ]
                )

            # Reopen store from disk to verify persistence across restarts
            with PitFundamentalStore(db_path) as store:
                # Historical date before delisting and before LATE_IPO
                u_early = store.universe_as_of(t0 + 15 * DAY_SEC)
                self.assertEqual([r.symbol for r in u_early], ["BANKRUPT", "SURVIVOR"])
                self.assertAlmostEqual(u_early[0].pe or 0.0, 5.0)

                # Historical date after BANKRUPT Q2 filing but strictly before delisting
                u_pre_delist = store.universe_as_of(t_delist - 1)
                self.assertEqual(
                    [r.symbol for r in u_pre_delist], ["BANKRUPT", "SURVIVOR"]
                )
                self.assertAlmostEqual(u_pre_delist[0].pe or 0.0, 4.0)

                # Exact delisting timestamp: excluded when include_delisted_flag=False
                u_at_delist = store.universe_as_of(t_delist)
                self.assertEqual([r.symbol for r in u_at_delist], ["SURVIVOR"])

                # After LATE_IPO: BANKRUPT excluded by default, included with flag
                u_late = store.universe_as_of(t_late_ipo + DAY_SEC)
                self.assertEqual([r.symbol for r in u_late], ["LATE_IPO", "SURVIVOR"])

                u_late_all = store.universe_as_of(
                    t_late_ipo + DAY_SEC, include_delisted_flag=True
                )
                self.assertEqual(
                    [r.symbol for r in u_late_all],
                    ["BANKRUPT", "LATE_IPO", "SURVIVOR"],
                )
                self.assertEqual(u_late_all[0].delisted_at_sec, t_delist)

                # mark_delisted updates delisting status
                store.mark_delisted("SURVIVOR", t_late_ipo + 10 * DAY_SEC)
                u_after_mark = store.universe_as_of(t_late_ipo + 15 * DAY_SEC)
                self.assertEqual([r.symbol for r in u_after_mark], ["LATE_IPO"])

    def test_snapshot_conversion_and_nan_inf_sanitization(self) -> None:
        t0 = 1_700_000_000
        with PitFundamentalStore(":memory:") as store:
            store.upsert(
                PitFundamentalRecord(
                    symbol="FPT",
                    period_end_sec=t0,
                    announced_at_sec=t0 + DAY_SEC,
                    pe=float("nan"),
                    pb=float("inf"),
                    roe=0.25,
                    free_cash_flow=float("-inf"),
                    sector="Tech",
                    currency="VND",
                )
            )
            rec = store.get_as_of("FPT", t0 + DAY_SEC)
            assert rec is not None
            self.assertIsNone(rec.pe)
            self.assertIsNone(rec.pb)
            self.assertIsNone(rec.free_cash_flow)
            self.assertAlmostEqual(rec.roe or 0.0, 0.25)
            _assert_json_safe(self, rec.payload())

            snap = rec.to_fundamental_snapshot(as_of_sec=t0 + 2 * DAY_SEC)
            self.assertIsInstance(snap, FundamentalSnapshot)
            self.assertEqual(snap.as_of_sec, t0 + 2 * DAY_SEC)
            self.assertIsNone(snap.pe)
            self.assertAlmostEqual(snap.roe or 0.0, 0.25)
            _assert_json_safe(self, snap.payload())

            snaps = store.snapshots_as_of(t0 + 2 * DAY_SEC)
            self.assertEqual(len(snaps), 1)
            self.assertEqual(snaps[0].symbol, "FPT")


class TestFactorDiagnostics(unittest.TestCase):
    def test_exact_analytic_rank_ic_positive_negative_zero_and_ties(self) -> None:
        # 1. Perfect monotone non-linear -> RankIC = +1.0, Pearson IC < 1.0
        f_pos = {0: {"A": 1.0, "B": 2.0, "C": 3.0, "D": 4.0, "E": 5.0}}
        r_pos = {0: {"A": 0.01, "B": 0.02, "C": 0.04, "D": 0.08, "E": 0.32}}
        rep_pos = compute_factor_diagnostics(f_pos, r_pos, quantiles=5)
        self.assertEqual(rep_pos.periods_evaluated, 1)
        self.assertAlmostEqual(rep_pos.rank_ic_mean, 1.0, places=12)
        self.assertLess(rep_pos.ic_mean, 1.0)
        self.assertGreater(rep_pos.ic_mean, 0.7)
        self.assertAlmostEqual(rep_pos.quantile_spread, 0.32 - 0.01, places=12)
        _assert_report_finite(self, rep_pos)

        # 2. Perfect inverse monotone -> RankIC = -1.0, Pearson IC = -1.0
        f_neg = [{"A": 1.0, "B": 2.0, "C": 3.0, "D": 4.0}]
        r_neg = [{"A": 0.40, "B": 0.30, "C": 0.20, "D": 0.10}]
        rep_neg = compute_factor_diagnostics(f_neg, r_neg, quantiles=4)
        self.assertAlmostEqual(rep_neg.rank_ic_mean, -1.0, places=12)
        self.assertAlmostEqual(rep_neg.ic_mean, -1.0, places=12)
        self.assertAlmostEqual(rep_neg.quantile_spread, 0.10 - 0.40, places=12)
        _assert_report_finite(self, rep_neg)

        # 3. Symmetric U-shape -> Pearson IC = 0.0, Spearman RankIC = 0.0
        f_zero = [{"A": -2.0, "B": -1.0, "C": 0.0, "D": 1.0, "E": 2.0}]
        r_zero = [{"A": 0.04, "B": 0.01, "C": 0.00, "D": 0.01, "E": 0.04}]
        rep_zero = compute_factor_diagnostics(f_zero, r_zero, quantiles=5)
        self.assertAlmostEqual(rep_zero.ic_mean, 0.0, places=12)
        self.assertAlmostEqual(rep_zero.rank_ic_mean, 0.0, places=12)
        self.assertAlmostEqual(rep_zero.quantile_spread, 0.0, places=12)
        _assert_report_finite(self, rep_zero)

        # 4. Tie-aware average ranks:
        #    x = [1, 2, 2, 4] -> avg ranks [1.0, 2.5, 2.5, 4.0] (mean=2.5, diffs=[-1.5, 0, 0, 1.5])
        #    y = [1, 3, 2, 4] -> ranks     [1.0, 3.0, 2.0, 4.0] (mean=2.5, diffs=[-1.5, 0.5, -0.5, 1.5])
        #    cov = 1.5*1.5 + 0 + 0 + 1.5*1.5 = 4.5
        #    var_rx = 2.25 + 2.25 = 4.5
        #    var_ry = 2.25 + 0.25 + 0.25 + 2.25 = 5.0
        #    RankIC = 4.5 / sqrt(4.5 * 5.0) = sqrt(4.5 / 5.0) = sqrt(0.9)
        f_tie = [{"A": 1.0, "B": 2.0, "C": 2.0, "D": 4.0}]
        r_tie = [{"A": 1.0, "B": 3.0, "C": 2.0, "D": 4.0}]
        rep_tie = compute_factor_diagnostics(f_tie, r_tie, quantiles=4)
        self.assertAlmostEqual(rep_tie.rank_ic_mean, math.sqrt(0.9), places=12)
        _assert_report_finite(self, rep_tie)

    def test_multi_period_icir_quantile_spread_and_turnover(self) -> None:
        # 10 symbols across 3 periods, quantiles=5 (2 symbols per quantile)
        # Period 1: exact linear -> IC = +1.0, RankIC = +1.0, top={S9, S10}
        # Period 2: exact inverse -> IC = -1.0, RankIC = -1.0, top={S1, S2} (turnover=1.0)
        # Period 3: mixed -> top={S2, S9} (1 of 2 new vs {S1, S2} -> turnover=0.5)
        syms = [f"S{i}" for i in range(1, 11)]
        factors = {
            1: {s: float(i) for i, s in enumerate(syms, start=1)},
            2: {s: float(11 - i) for i, s in enumerate(syms, start=1)},
            3: {
                "S1": 1.0,
                "S2": 10.0,
                "S3": 2.0,
                "S4": 3.0,
                "S5": 4.0,
                "S6": 5.0,
                "S7": 6.0,
                "S8": 7.0,
                "S9": 9.0,
                "S10": 8.0,
            },
        }
        returns = {
            1: {s: 0.01 * i for i, s in enumerate(syms, start=1)},
            2: {s: 0.01 * i for i, s in enumerate(syms, start=1)},
            3: {
                "S1": 0.01,
                "S2": 0.10,
                "S3": 0.02,
                "S4": 0.03,
                "S5": 0.04,
                "S6": 0.05,
                "S7": 0.06,
                "S8": 0.07,
                "S9": 0.09,
                "S10": 0.08,
            },
        }
        rep = compute_factor_diagnostics(factors, returns, quantiles=5)
        self.assertEqual(rep.periods_evaluated, 3)
        self.assertEqual(rep.total_observations, 30)
        self.assertAlmostEqual(rep.per_period[0].ic, 1.0, places=12)
        self.assertAlmostEqual(rep.per_period[1].ic, -1.0, places=12)
        self.assertAlmostEqual(rep.per_period[2].ic, 1.0, places=12)

        expected_ics = [1.0, -1.0, 1.0]
        expected_mean = sum(expected_ics) / 3.0
        expected_std = math.sqrt(sum((x - expected_mean) ** 2 for x in expected_ics) / 2.0)
        self.assertAlmostEqual(rep.ic_mean, expected_mean, places=12)
        self.assertAlmostEqual(rep.ic_std, expected_std, places=12)
        self.assertAlmostEqual(rep.icir, expected_mean / expected_std, places=12)
        self.assertAlmostEqual(rep.rank_ic_ir, expected_mean / expected_std, places=12)

        # Quantile spread checks:
        # P1: top {S9,S10}=0.095, bot {S1,S2}=0.015 -> +0.08
        # P2: top {S1,S2}=0.015, bot {S9,S10}=0.095 -> -0.08
        # P3: top {S2,S9}=0.095, bot {S1,S3}=0.015 -> +0.08
        self.assertAlmostEqual(rep.quantile_spread, 0.08 / 3.0, places=12)

        # Turnover: P1->P2 = 1.0, P2->P3 = 0.5 => mean = 0.75
        self.assertAlmostEqual(rep.per_period[1].turnover or 0.0, 1.0, places=12)
        self.assertAlmostEqual(rep.per_period[2].turnover or 0.0, 0.5, places=12)
        self.assertAlmostEqual(rep.factor_turnover, 0.75, places=12)
        _assert_report_finite(self, rep)

    def test_zero_turnover_identical_top_quantile_and_sequence_input(self) -> None:
        factors = [
            [1.0, 2.0, 3.0, 4.0, 5.0],
            [1.0, 2.0, 3.0, 4.0, 5.0],
        ]
        returns = [
            [0.01, 0.02, 0.03, 0.04, 0.05],
            [0.02, 0.04, 0.06, 0.08, 0.10],
        ]
        rep = compute_factor_diagnostics(factors, returns, quantiles=5)
        self.assertEqual(rep.periods_evaluated, 2)
        self.assertAlmostEqual(rep.ic_mean, 1.0, places=12)
        self.assertAlmostEqual(rep.ic_std, 0.0, places=12)
        self.assertAlmostEqual(rep.icir, 0.0, places=12)
        self.assertAlmostEqual(rep.factor_turnover, 0.0, places=12)
        _assert_report_finite(self, rep)

    def test_edge_cases_short_constant_and_nan_inf_inputs(self) -> None:
        # Empty input
        empty_rep = compute_factor_diagnostics({}, {})
        self.assertEqual(empty_rep.periods_evaluated, 0)
        self.assertEqual(empty_rep.ic_mean, 0.0)
        self.assertEqual(empty_rep.factor_turnover, 0.0)
        _assert_report_finite(self, empty_rep)

        # Period 0 has < 2 valid pairs after NaN/None filtering -> skipped
        # Period 1 has constant factor values -> IC=0, RankIC=0, Spread=0
        # Period 2 has constant return values -> IC=0, RankIC=0
        factors = {
            0: {"A": 1.0, "B": float("nan"), "C": None},
            1: {"A": 5.0, "B": 5.0, "C": 5.0, "D": 5.0},
            2: {"A": 1.0, "B": 2.0, "C": 3.0, "D": float("inf")},
        }
        returns = {
            0: {"A": 0.05, "B": 0.02, "C": 0.01},
            1: {"A": 0.01, "B": 0.02, "C": 0.03, "D": 0.04},
            2: {"A": 0.02, "B": 0.02, "C": 0.02, "D": 0.05},
        }
        rep = compute_factor_diagnostics(factors, returns, quantiles=5)
        self.assertEqual(rep.periods_evaluated, 2)
        self.assertEqual(rep.total_observations, 7)
        self.assertEqual(rep.ic_mean, 0.0)
        self.assertEqual(rep.rank_ic_mean, 0.0)
        self.assertEqual(rep.icir, 0.0)
        self.assertEqual(rep.rank_ic_ir, 0.0)
        self.assertEqual(rep.quantile_spread, 0.0)
        _assert_report_finite(self, rep)

    def test_end_to_end_pit_store_to_factor_scoring_and_diagnostics(self) -> None:
        t1 = 1_700_000_000
        t2 = t1 + 90 * DAY_SEC

        with PitFundamentalStore(":memory:") as store:
            # 5 stocks at t1 (including DELISTED_CO which delists before t2)
            # and 1 future IPO announced only at t2.
            records = [
                PitFundamentalRecord("A", t1 - 5, t1, pe=8.0, roe=0.30, free_cash_flow=500.0),
                PitFundamentalRecord("B", t1 - 5, t1, pe=10.0, roe=0.25, free_cash_flow=400.0),
                PitFundamentalRecord("C", t1 - 5, t1, pe=15.0, roe=0.18, free_cash_flow=200.0),
                PitFundamentalRecord("D", t1 - 5, t1, pe=25.0, roe=0.10, free_cash_flow=100.0),
                PitFundamentalRecord(
                    "DELISTED_CO",
                    t1 - 5,
                    t1,
                    pe=40.0,
                    roe=0.02,
                    free_cash_flow=10.0,
                    delisted_at_sec=t2 - DAY_SEC,
                ),
                PitFundamentalRecord("A", t2 - 5, t2, pe=9.0, roe=0.28, free_cash_flow=480.0),
                PitFundamentalRecord("B", t2 - 5, t2, pe=11.0, roe=0.24, free_cash_flow=380.0),
                PitFundamentalRecord("C", t2 - 5, t2, pe=16.0, roe=0.16, free_cash_flow=180.0),
                PitFundamentalRecord("D", t2 - 5, t2, pe=26.0, roe=0.08, free_cash_flow=90.0),
                PitFundamentalRecord("IPO_CO", t2 - 5, t2, pe=7.0, roe=0.32, free_cash_flow=550.0),
            ]
            store.upsert_many(records)

            factor_by_period: dict[int, dict[str, float]] = {}
            for ts in (t1, t2):
                snaps = store.snapshots_as_of(ts)
                scores = score_universe_factors(snaps)
                factor_by_period[ts] = {fs.symbol: fs.composite_score for fs in scores}

            self.assertIn("DELISTED_CO", factor_by_period[t1])
            self.assertNotIn("IPO_CO", factor_by_period[t1])
            self.assertNotIn("DELISTED_CO", factor_by_period[t2])
            self.assertIn("IPO_CO", factor_by_period[t2])

            fwd_returns = {
                t1: {"A": 0.12, "B": 0.08, "C": 0.04, "D": 0.01, "DELISTED_CO": -0.35},
                t2: {"IPO_CO": 0.15, "A": 0.10, "B": 0.06, "C": 0.02, "D": -0.02},
            }
            report = compute_factor_diagnostics(factor_by_period, fwd_returns, quantiles=5)
            self.assertEqual(report.periods_evaluated, 2)
            self.assertAlmostEqual(report.rank_ic_mean, 1.0, places=12)
            self.assertGreater(report.quantile_spread, 0.25)
            _assert_report_finite(self, report)


if __name__ == "__main__":
    unittest.main()
