"""Unit tests & benchmarks for Issue #65: Derivatives InstrumentSpec, ContractMaster & ExchangeCalendars."""

from __future__ import annotations

import time
import unittest
from datetime import date, datetime
from zoneinfo import ZoneInfo

from zonetrading_sdk.models import InstrumentId, InstrumentSpec
from zonetrading_sdk.symbology import (
    BUILTIN_DERIVATIVE_ROOTS,
    ContractMaster,
    ExchangeCalendar,
    compute_price_limits,
    validate_price_limit,
)


class TestDerivativesInstrumentSpec(unittest.TestCase):
    def test_backward_compatibility_spot_spec(self) -> None:
        spec = InstrumentSpec(
            instrument_id=InstrumentId("binance", "spot", "BTCUSDT"),
            raw_symbol="BTCUSDT",
            underlying="BTC",
        )
        self.assertEqual(spec.canonical_id, "binance:spot:BTCUSDT")
        self.assertEqual(spec.tick_size, 0.01)
        self.assertEqual(spec.contract_multiplier, 1.0)
        self.assertEqual(spec.settlement_type, "cash")
        self.assertFalse(spec.is_derivative)
        payload = spec.payload()
        self.assertEqual(payload["instrumentId"], "binance:spot:BTCUSDT")
        self.assertEqual(payload["contractMultiplier"], 1.0)

    def test_derivatives_spec_validation(self) -> None:
        with self.assertRaises(ValueError):
            InstrumentSpec(
                instrument_id=InstrumentId("dnse", "vn_derivatives", "VN30F2612"),
                raw_symbol="VN30F2612",
                underlying="VN30",
                contract_multiplier=-10.0,
            )
        with self.assertRaises(ValueError):
            InstrumentSpec(
                instrument_id=InstrumentId("cme", "comex", "GCZ26"),
                raw_symbol="GCZ26",
                underlying="XAU",
                expiry_date="2026-12-01",
                first_notice_date="2026-12-15",
            )
        with self.assertRaises(ValueError):
            InstrumentSpec(
                instrument_id=InstrumentId("cme", "comex", "GCZ26"),
                raw_symbol="GCZ26",
                underlying="XAU",
                initial_margin=5000.0,
                maintenance_margin=6000.0,
            )

    def test_builtin_reference_specs(self) -> None:
        vn = BUILTIN_DERIVATIVE_ROOTS["VN30F"].build_spec(2026, 12)
        self.assertEqual(vn.asset_class, "index_futures")
        self.assertEqual(vn.contract_multiplier, 100_000.0)
        self.assertEqual(vn.tick_size, 0.1)
        self.assertEqual(vn.tick_value, 10_000.0)
        self.assertEqual(vn.settlement_type, "cash")
        self.assertEqual(vn.price_limit_pct, 7.0)
        self.assertEqual(vn.expiry_date, "2026-12-17")  # 3rd Thursday of Dec 2026

        gc = BUILTIN_DERIVATIVE_ROOTS["GC"].build_spec(2026, 12)
        self.assertEqual(gc.contract_multiplier, 100.0)
        self.assertEqual(gc.tick_size, 0.1)
        self.assertEqual(gc.tick_value, 10.0)
        self.assertEqual(gc.settlement_type, "physical")

        cl = BUILTIN_DERIVATIVE_ROOTS["CL"].build_spec(2027, 1)
        self.assertEqual(cl.contract_multiplier, 1_000.0)
        self.assertEqual(cl.tick_size, 0.01)
        self.assertEqual(cl.tick_value, 10.0)
        self.assertEqual(cl.settlement_type, "physical")

        zs = BUILTIN_DERIVATIVE_ROOTS["ZS"].build_spec(2026, 11)
        self.assertEqual(zs.contract_multiplier, 50.0)
        self.assertEqual(zs.tick_size, 0.25)
        self.assertEqual(zs.tick_value, 12.50)
        self.assertEqual(zs.settlement_type, "physical")

        zc = BUILTIN_DERIVATIVE_ROOTS["ZC"].build_spec(2026, 12)
        self.assertEqual(zc.tick_size, 0.25)
        self.assertEqual(zc.tick_value, 12.50)
        self.assertEqual(zc.settlement_type, "physical")


class TestContractMaster(unittest.TestCase):
    def setUp(self) -> None:
        self.cm = ContractMaster()

    def test_alias_resolution_date_matrix(self) -> None:
        cases = [
            # (alias, as_of, expected_symbol)
            ("VN30F1!", date(2026, 12, 1), "VN30F2612"),
            ("VN30F2!", date(2026, 12, 1), "VN30F2701"),
            # Day after Dec 2026 expiry (2026-12-17) rolls to Jan 2027
            ("VN30F1!", date(2026, 12, 18), "VN30F2701"),
            ("GC1!", date(2026, 12, 1), "GCZ26"),
            ("GC2!", date(2026, 12, 1), "GCG27"),
            ("GC1!", date(2026, 12, 30), "GCG27"),
            ("CL1!", date(2026, 12, 1), "CLF27"),
            ("CL2!", date(2026, 12, 1), "CLG27"),
            ("CL1!", date(2026, 12, 23), "CLG27"),
            ("ZS1!", date(2026, 10, 15), "ZSX26"),
            ("ZS1!", date(2026, 12, 1), "ZSF27"),
            ("ZC1!", date(2026, 12, 1), "ZCZ26"),
            ("ZC1!", date(2026, 12, 16), "ZCH27"),
        ]
        for alias, ref_date, expected in cases:
            with self.subTest(alias=alias, as_of=ref_date.isoformat()):
                resolved = self.cm.resolve(alias, ref_date)
                self.assertEqual(resolved.symbol, expected)
                self.assertGreaterEqual(resolved.days_to_expiry, 0)

    def test_contract_lifecycle_states(self) -> None:
        # VN30F2612 expires 2026-12-17
        active = self.cm.resolve("VN30F2612", date(2026, 12, 1))
        self.assertEqual(active.status, "ACTIVE")
        near = self.cm.resolve("VN30F2612", date(2026, 12, 15))
        self.assertEqual(near.status, "NEAR_EXPIRY")
        expired = self.cm.resolve("VN30F2612", date(2026, 12, 18))
        self.assertEqual(expired.status, "EXPIRED")

        # Physical GCZ26 enters NEAR_EXPIRY once on/after FND (2026-11-30)
        gc_fnd = self.cm.resolve("GCZ26", date(2026, 12, 2))
        self.assertEqual(gc_fnd.status, "NEAR_EXPIRY")

    def test_benchmark_1000_lookups_under_1ms(self) -> None:
        queries = [
            ("VN30F1!", date(2026, 12, 1)),
            ("VN30F2!", date(2026, 12, 18)),
            ("GC1!", date(2026, 12, 1)),
            ("CL1!", date(2026, 12, 1)),
            ("ZS1!", date(2026, 10, 15)),
            ("ZC1!", date(2026, 12, 1)),
        ]
        n = 1000
        start = time.perf_counter()
        for i in range(n):
            alias, d = queries[i % len(queries)]
            self.cm.resolve(alias, d)
        elapsed_ms = (time.perf_counter() - start) * 1000.0
        per_lookup_ms = elapsed_ms / n
        print(f"BENCH_ISSUE65_LOOKUP_MS={per_lookup_ms:.6f} (total_1000_ms={elapsed_ms:.3f})")
        self.assertLess(per_lookup_ms, 1.0)


class TestExchangeCalendarAndPriceLimits(unittest.TestCase):
    def setUp(self) -> None:
        self.cal = ExchangeCalendar()

    def test_vn30f_session_windows(self) -> None:
        ict = ZoneInfo("Asia/Ho_Chi_Minh")
        # Tuesday 2026-12-01
        self.assertEqual(self.cal.session_status("VN30F", datetime(2026, 12, 1, 8, 30, tzinfo=ict)).state, "CLOSED")
        self.assertFalse(self.cal.is_open("VN30F", datetime(2026, 12, 1, 8, 30, tzinfo=ict)))

        ato = self.cal.session_status("VN30F", datetime(2026, 12, 1, 8, 50, tzinfo=ict))
        self.assertTrue(ato.is_open)
        self.assertEqual(ato.state, "ATO")

        morn = self.cal.session_status("VN30F", datetime(2026, 12, 1, 10, 15, tzinfo=ict))
        self.assertTrue(morn.is_open)
        self.assertEqual(morn.state, "MORNING_CONTINUOUS")

        lunch = self.cal.session_status("VN30F", datetime(2026, 12, 1, 12, 0, tzinfo=ict))
        self.assertFalse(lunch.is_open)
        self.assertEqual(lunch.state, "LUNCH_BREAK")

        aft = self.cal.session_status("VN30F", datetime(2026, 12, 1, 13, 45, tzinfo=ict))
        self.assertTrue(aft.is_open)
        self.assertEqual(aft.state, "AFTERNOON_CONTINUOUS")

        atc = self.cal.session_status("VN30F", datetime(2026, 12, 1, 14, 35, tzinfo=ict))
        self.assertTrue(atc.is_open)
        self.assertEqual(atc.state, "ATC")

        closed = self.cal.session_status("VN30F", datetime(2026, 12, 1, 14, 50, tzinfo=ict))
        self.assertFalse(closed.is_open)
        self.assertEqual(closed.state, "CLOSED")

        # Saturday 2026-12-05
        wknd = self.cal.session_status("VN30F", datetime(2026, 12, 5, 10, 0, tzinfo=ict))
        self.assertFalse(wknd.is_open)
        self.assertEqual(wknd.state, "CLOSED")

    def test_cme_and_cbot_sessions(self) -> None:
        et = ZoneInfo("America/New_York")
        # Tuesday 17:30 ET: CME daily maintenance break
        maint = self.cal.session_status("GC", datetime(2026, 12, 1, 17, 30, tzinfo=et))
        self.assertFalse(maint.is_open)
        self.assertEqual(maint.state, "MAINTENANCE_BREAK")

        # Tuesday 18:05 ET: CME open
        open_cme = self.cal.session_status("CL", datetime(2026, 12, 1, 18, 5, tzinfo=et))
        self.assertTrue(open_cme.is_open)
        self.assertEqual(open_cme.state, "OPEN")

        # Saturday 12:00 ET: closed
        self.assertFalse(self.cal.is_open("CME", datetime(2026, 12, 5, 12, 0, tzinfo=et)))

        # CBOT day session vs pause (CT)
        ct = ZoneInfo("America/Chicago")
        self.assertTrue(self.cal.is_open("ZS", datetime(2026, 12, 1, 10, 0, tzinfo=ct)))
        pause = self.cal.session_status("ZC", datetime(2026, 12, 1, 8, 0, tzinfo=ct))
        self.assertFalse(pause.is_open)
        self.assertEqual(pause.state, "MAINTENANCE_BREAK")

    def test_vn30f_7pct_price_limit_validator(self) -> None:
        # Ref = 1300.0 -> floor = 1209.0, ceiling = 1391.0
        floor, ceil = compute_price_limits(1300.0, limit_pct=7.0, tick_size=0.1)
        self.assertAlmostEqual(floor, 1209.0, places=6)
        self.assertAlmostEqual(ceil, 1391.0, places=6)

        ok_ceil = validate_price_limit(1300.0, 1391.0, limit_pct=7.0, tick_size=0.1)
        self.assertTrue(ok_ceil.is_valid)
        ok_floor = validate_price_limit(1300.0, 1209.0, limit_pct=7.0, tick_size=0.1)
        self.assertTrue(ok_floor.is_valid)

        bad_high = validate_price_limit(1300.0, 1391.1, limit_pct=7.0, tick_size=0.1)
        self.assertFalse(bad_high.is_valid)
        bad_low = validate_price_limit(1300.0, 1208.9, limit_pct=7.0, tick_size=0.1)
        self.assertFalse(bad_low.is_valid)

        # Non-exact ref = 1301.5 -> raw ceil = 1392.605 -> floor-to-tick = 1392.6
        # raw floor = 1210.395 -> ceil-to-tick = 1210.4
        fl2, cl2 = compute_price_limits(1301.5, limit_pct=7.0, tick_size=0.1)
        self.assertAlmostEqual(cl2, 1392.6, places=6)
        self.assertAlmostEqual(fl2, 1210.4, places=6)


if __name__ == "__main__":
    unittest.main()
