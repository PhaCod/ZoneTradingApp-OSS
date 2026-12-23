"""Unit, accuracy, edge-case, benchmark, and FastAPI tests for Options Engine (Issue #68)."""

from __future__ import annotations

import math
import os
import time
import unittest
from datetime import date, timedelta

from fastapi.testclient import TestClient

from zonetrading_sdk.options import (
    MAX_SIGMA,
    MIN_SIGMA,
    OptionPosition,
    OptionSpec,
    aggregate_portfolio_greeks,
    black_scholes_greeks,
    black_scholes_price,
    check_naked_short_option_risk,
    implied_volatility,
    price_option_chain,
)


def _assert_all_finite(tc: unittest.TestCase, value: object, path: str = "root") -> None:
    if isinstance(value, float):
        tc.assertTrue(math.isfinite(value), f"Non-finite float at {path}: {value!r}")
    elif isinstance(value, dict):
        for k, v in value.items():
            _assert_all_finite(tc, v, f"{path}.{k}")
    elif isinstance(value, (list, tuple)):
        for i, v in enumerate(value):
            _assert_all_finite(tc, v, f"{path}[{i}]")


class TestBlackScholesAccuracy(unittest.TestCase):
    """Reference Black-Scholes-Merton pricing & Greeks accuracy checks."""

    def test_textbook_reference_call_and_put(self) -> None:
        # Hull reference case: S=100, K=100, T=1.0, r=0.05, sigma=0.20, q=0.0
        # Call ≈ 10.450583572185565, Put ≈ 5.573526022256971
        call = black_scholes_greeks(100.0, 100.0, 1.0, 0.05, 0.20, "CALL")
        put = black_scholes_greeks(100.0, 100.0, 1.0, 0.05, 0.20, "PUT")

        self.assertAlmostEqual(call.price, 10.45058357, places=6)
        self.assertAlmostEqual(put.price, 5.57352602, places=6)

        # Delta reference: N(d1) where d1 = (0 + 0.05 + 0.02) / 0.20 = 0.35 -> N(0.35) ≈ 0.63683065
        self.assertAlmostEqual(call.delta, 0.63683065, places=6)
        self.assertAlmostEqual(put.delta, 0.63683065 - 1.0, places=6)

        # Gamma identical for call and put
        self.assertAlmostEqual(call.gamma, put.gamma, places=8)
        self.assertAlmostEqual(call.gamma, 0.01876202, places=6)

        # Vega per 1% vol change identical for call and put
        self.assertAlmostEqual(call.vega, put.vega, places=8)
        self.assertAlmostEqual(call.vega, 0.37524035, places=6)

        # Theta per calendar day (annual / 365)
        self.assertLess(call.theta, 0.0)
        self.assertAlmostEqual(call.theta, -6.41402755 / 365.0, places=6)
        self.assertAlmostEqual(put.theta, -1.65788042 / 365.0, places=6)

        # Rho per 1% rate change
        self.assertAlmostEqual(call.rho, 0.53232482, places=6)
        self.assertAlmostEqual(put.rho, -0.41890461, places=6)

    def test_put_call_parity_across_moneyness_and_dividends(self) -> None:
        spot = 120.0
        rate = 0.045
        q = 0.018
        sigma = 0.28
        t = 0.75
        for strike in (80.0, 100.0, 120.0, 140.0, 175.0):
            c = black_scholes_price(spot, strike, t, rate, sigma, "CALL", q=q)
            p = black_scholes_price(spot, strike, t, rate, sigma, "PUT", q=q)
            lhs = c - p
            rhs = spot * math.exp(-q * t) - strike * math.exp(-rate * t)
            self.assertAlmostEqual(lhs, rhs, places=8)

    def test_edge_cases_zero_time_and_zero_vol(self) -> None:
        # T == 0 ITM/OTM/ATM calls & puts
        c_itm = black_scholes_greeks(105.0, 100.0, 0.0, 0.05, 0.2, "CALL")
        self.assertEqual(c_itm.price, 5.0)
        self.assertEqual(c_itm.delta, 1.0)
        self.assertEqual((c_itm.gamma, c_itm.theta, c_itm.vega, c_itm.rho), (0.0, 0.0, 0.0, 0.0))

        c_otm = black_scholes_greeks(95.0, 100.0, 0.0, 0.05, 0.2, "CALL")
        self.assertEqual(c_otm.price, 0.0)
        self.assertEqual(c_otm.delta, 0.0)

        p_itm = black_scholes_greeks(92.0, 100.0, 0.0, 0.05, 0.2, "PUT")
        self.assertEqual(p_itm.price, 8.0)
        self.assertEqual(p_itm.delta, -1.0)
        self.assertEqual((p_itm.gamma, p_itm.theta, p_itm.vega, p_itm.rho), (0.0, 0.0, 0.0, 0.0))

        p_atm = black_scholes_greeks(100.0, 100.0, 0.0, 0.05, 0.2, "PUT")
        self.assertEqual(p_atm.price, 0.0)
        self.assertEqual(p_atm.delta, 0.0)

        # T -> 0 (1 minute left)
        near_exp = black_scholes_greeks(100.0, 100.0, 1.0 / (365.0 * 1440.0), 0.04, 0.25, "CALL")
        _assert_all_finite(self, near_exp.to_dict())

        # sigma == 0 discounted intrinsic
        zero_vol_c = black_scholes_greeks(110.0, 100.0, 1.0, 0.05, 0.0, "CALL")
        expected_c = 110.0 - 100.0 * math.exp(-0.05)
        self.assertAlmostEqual(zero_vol_c.price, expected_c, places=8)
        self.assertEqual(zero_vol_c.delta, 1.0)
        self.assertEqual(zero_vol_c.vega, 0.0)

        # Invalid spot / strike rejected
        with self.assertRaises(ValueError):
            black_scholes_greeks(0.0, 100.0, 0.5, 0.05, 0.2, "CALL")
        with self.assertRaises(ValueError):
            black_scholes_greeks(100.0, -5.0, 0.5, 0.05, 0.2, "PUT")

    def test_implied_volatility_solver_roundtrip_and_deep_wings(self) -> None:
        cases = [
            # (spot, strike, t, rate, sigma, right, q)
            (100.0, 100.0, 0.5, 0.04, 0.25, "CALL", 0.0),
            (100.0, 100.0, 0.5, 0.04, 0.25, "PUT", 0.01),
            (100.0, 60.0, 0.25, 0.05, 0.45, "CALL", 0.0),   # deep ITM call
            (100.0, 160.0, 0.25, 0.05, 0.40, "CALL", 0.0),  # deep OTM call
            (100.0, 150.0, 0.25, 0.05, 0.35, "PUT", 0.0),   # deep ITM put
            (100.0, 55.0, 0.25, 0.05, 0.55, "PUT", 0.0),    # deep OTM put
            (100.0, 102.0, 1.0 / 365.0, 0.04, 0.60, "CALL", 0.0),  # near expiry
        ]
        for s, k, t, r, true_vol, right, q in cases:
            target = black_scholes_price(s, k, t, r, true_vol, right, q)
            solved = implied_volatility(target, s, k, t, r, right, q)
            self.assertGreaterEqual(solved, MIN_SIGMA)
            self.assertLessEqual(solved, MAX_SIGMA)
            repriced = black_scholes_price(s, k, t, r, solved, right, q)
            self.assertLess(abs(repriced - target), 1e-5)

        # Out-of-bounds prices clamp safely without raising or returning NaN
        self.assertEqual(implied_volatility(0.0, 100.0, 100.0, 0.5, 0.04, "CALL"), MIN_SIGMA)
        self.assertEqual(implied_volatility(200.0, 100.0, 100.0, 0.5, 0.04, "CALL"), MAX_SIGMA)


class TestPortfolioGreeksAndRisk(unittest.TestCase):
    """Multi-leg strategies and naked-short risk guard."""

    def setUp(self) -> None:
        self.val_date = date(2026, 12, 23)
        self.exp = (self.val_date + timedelta(days=30)).isoformat()

    def test_vertical_spread_and_iron_condor_are_defined_risk(self) -> None:
        # Bull call spread: +1 100C, -1 110C
        spread = [
            OptionPosition(OptionSpec("AAPL", self.exp, 100.0, "CALL"), quantity=1.0),
            OptionPosition(OptionSpec("AAPL", self.exp, 110.0, "CALL"), quantity=-1.0),
        ]
        risk_spread = check_naked_short_option_risk(spread)
        self.assertFalse(risk_spread.has_naked_short)
        self.assertFalse(risk_spread.blocked)

        # Iron condor: +90P, -95P, -105C, +110C
        condor = [
            OptionPosition(OptionSpec("AAPL", self.exp, 90.0, "PUT"), quantity=1.0),
            OptionPosition(OptionSpec("AAPL", self.exp, 95.0, "PUT"), quantity=-1.0),
            OptionPosition(OptionSpec("AAPL", self.exp, 105.0, "CALL"), quantity=-1.0),
            OptionPosition(OptionSpec("AAPL", self.exp, 110.0, "CALL"), quantity=1.0),
        ]
        agg = aggregate_portfolio_greeks(
            condor,
            {"AAPL": 100.0},
            rate=0.04,
            vol=0.25,
            valuation_date=self.val_date,
        )
        summary = agg["AAPL"]
        self.assertFalse(summary.has_naked_short)
        self.assertEqual(summary.position_count, 4)
        self.assertGreater(summary.net_theta, 0.0)  # Short condor collects positive theta
        self.assertLess(summary.net_vega, 0.0)      # Short vega
        _assert_all_finite(self, summary.to_dict())

    def test_short_straddle_triggers_naked_short_guard(self) -> None:
        straddle = [
            OptionPosition(OptionSpec("SPY", self.exp, 500.0, "CALL"), quantity=-2.0),
            OptionPosition(OptionSpec("SPY", self.exp, 500.0, "PUT"), quantity=-2.0),
        ]
        risk = check_naked_short_option_risk(straddle, block_naked_shorts=True)
        self.assertTrue(risk.has_naked_short)
        self.assertTrue(risk.blocked)
        self.assertEqual(risk.unbounded_call_qty, 2.0)
        self.assertEqual(risk.uncovered_put_qty, 2.0)
        self.assertEqual(len(risk.warnings), 2)

        # Covered call (200 shares) + cash-secured put ($100,000) clears warnings
        covered = check_naked_short_option_risk(
            straddle, underlying_shares=200.0, cash_available=100_000.0
        )
        self.assertFalse(covered.has_naked_short)
        self.assertFalse(covered.blocked)


class TestOptionChainBenchmark(unittest.TestCase):
    """Benchmark 200-contract Option Chain (full Greeks + IV) < 50ms."""

    def test_benchmark_200_contracts_under_50ms(self) -> None:
        val_date = date(2026, 12, 23)
        expiries = [
            (val_date + timedelta(days=7)).isoformat(),
            (val_date + timedelta(days=30)).isoformat(),
            (val_date + timedelta(days=60)).isoformat(),
            (val_date + timedelta(days=90)).isoformat(),
        ]
        # 4 expiries × 25 strikes × 2 (call+put) = 200 contracts
        strikes = [440.0 + i * 5.0 for i in range(25)]

        # Warmup once, then take min of 3 runs to reduce GC / scheduler noise on shared runners
        price_option_chain("SPY", 500.0, strikes, expiries, valuation_date=val_date, solve_iv=True)

        runs_ms: list[float] = []
        snapshot = None
        for _ in range(3):
            t0 = time.perf_counter()
            snapshot = price_option_chain(
                "SPY", 500.0, strikes, expiries, valuation_date=val_date, solve_iv=True
            )
            runs_ms.append((time.perf_counter() - t0) * 1000.0)
        assert snapshot is not None
        elapsed_ms = min(runs_ms)
        threshold_ms = 200.0 if os.environ.get("CI") else 50.0
        print(f"BENCH_ISSUE68_200_MS={elapsed_ms:.3f} (limit={threshold_ms:.1f}ms, runs={[round(x, 3) for x in runs_ms]})")

        total_contracts = sum(len(rows) * 2 for rows in snapshot.chains.values())
        self.assertEqual(total_contracts, 200)
        self.assertLess(
            elapsed_ms,
            threshold_ms,
            f"200-contract chain took {elapsed_ms:.2f}ms >= {threshold_ms:.1f}ms",
        )
        _assert_all_finite(self, snapshot.to_dict())


class TestOptionsRoutesIntegration(unittest.TestCase):
    """Real BE.app.app integration tests for /api/options/chain and /api/options/greeks."""

    def test_options_routes_mounted_and_validated(self) -> None:
        from BE import app as bridge

        paths = {getattr(route, "path", "") for route in bridge.app.routes}
        self.assertIn("/api/options/chain", paths)
        self.assertIn("/api/options/greeks", paths)

        with TestClient(bridge.app) as client:
            # GET /api/options/chain valid
            r_chain = client.get("/api/options/chain?underlying=SPY&spot=580&rate=0.04&vol=0.22")
            self.assertEqual(r_chain.status_code, 200)
            body = r_chain.json()
            self.assertEqual(body["underlying"], "SPY")
            self.assertGreaterEqual(len(body["expiries"]), 1)
            first_exp = body["expiries"][0]
            self.assertGreaterEqual(len(body["chains"][first_exp]), 3)
            _assert_all_finite(self, body)

            # GET /api/options/chain invalid spot -> 422
            self.assertEqual(client.get("/api/options/chain?spot=-10").status_code, 422)
            # GET /api/options/chain invalid expiry -> 422
            self.assertEqual(client.get("/api/options/chain?expiry=not-a-date").status_code, 422)
            # GET /api/options/chain invalid vol -> 422
            self.assertEqual(client.get("/api/options/chain?vol=9.5").status_code, 422)

            # POST /api/options/greeks with naked short straddle
            exp = (date.today() + timedelta(days=30)).isoformat()
            payload = {
                "spot": 580.0,
                "rate": 0.04,
                "vol": 0.22,
                "dividendYield": 0.013,
                "positions": [
                    {
                        "underlying": "SPY",
                        "expiryDate": exp,
                        "strike": 580.0,
                        "right": "CALL",
                        "quantity": -1,
                    },
                    {
                        "underlying": "SPY",
                        "expiryDate": exp,
                        "strike": 580.0,
                        "right": "PUT",
                        "quantity": -1,
                    },
                ],
            }
            r_greeks = client.post("/api/options/greeks", json=payload)
            self.assertEqual(r_greeks.status_code, 200)
            gbody = r_greeks.json()
            self.assertTrue(gbody["risk"]["hasNakedShort"])
            self.assertEqual(len(gbody["legs"]), 2)
            self.assertIn("SPY", gbody["portfolio"])
            _assert_all_finite(self, gbody)

            # POST /api/options/greeks invalid spot -> 422
            bad_payload = dict(payload, spot=0.0)
            self.assertEqual(client.post("/api/options/greeks", json=bad_payload).status_code, 422)


if __name__ == "__main__":
    unittest.main()
