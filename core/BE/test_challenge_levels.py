"""Challenge rules/metrics with fake MT5 rows; never touches a real terminal."""

import os
import tempfile
import unittest
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import patch

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from BE import challenge_levels
from BE.challenge_levels import Target, build_router, metrics_for
from BE.challenge_metrics import (
    compute_metrics,
    deal_net,
    high_water_balance,
    read_deals,
    reset_window,
)
from BE.trading_access import set_live_access
from BE.user_sync import router as auth_router

NOW = datetime(2026, 7, 15, 12, 0, tzinfo=timezone.utc)  # 14:00 in Prague (CEST)
RESET = datetime(2026, 7, 14, 22, 0, tzinfo=timezone.utc)
PHASE1 = {
    "preset": "ftmo-2step-phase1",
    "initialBalance": 100_000,
    "dailyLossPercent": 5,
    "maxLossPercent": 10,
    "maxLossMode": "static",
    "profitTargetPercent": 10,
    "dailyResetTimeZone": "Europe/Prague",
    "dailyBasis": "balance",
}


def deal(ticket, when, profit=0.0, swap=0.0, commission=0.0, fee=0.0, kind=0):
    return {
        "ticket": ticket,
        "time": int(when.timestamp()),
        "type": kind,
        "entry": 1,
        "profit": profit,
        "swap": swap,
        "commission": commission,
        "fee": fee,
    }


class ResetWindowTests(unittest.TestCase):
    def test_prague_midnight_in_summer_and_winter(self):
        self.assertEqual(reset_window(NOW, "Europe/Prague")[0], RESET)
        winter = datetime(2026, 1, 10, 5, 0, tzinfo=timezone.utc)
        start, end = reset_window(winter, "Europe/Prague")
        self.assertEqual(start, datetime(2026, 1, 9, 23, 0, tzinfo=timezone.utc))
        self.assertEqual(end, datetime(2026, 1, 10, 23, 0, tzinfo=timezone.utc))

    def test_dst_change_day_has_23_hours(self):
        day = datetime(2026, 3, 29, 12, 0, tzinfo=timezone.utc)
        start, end = reset_window(day, "Europe/Prague")
        self.assertEqual((end - start).total_seconds(), 23 * 3600)

    def test_unknown_zone_is_rejected(self):
        with self.assertRaises(ValueError):
            reset_window(NOW, "Mars/Olympus")


class MetricsTests(unittest.TestCase):
    def test_day_start_balance_excludes_deals_since_reset(self):
        deals = [
            deal(1, RESET.replace(hour=20), profit=500),  # yesterday
            deal(2, RESET.replace(hour=23), profit=-1_200, commission=-7, swap=-3),
            deal(3, NOW.replace(hour=10), profit=200, fee=-1),
        ]
        result = compute_metrics(PHASE1, 101_489, 100_900, deals, NOW)
        self.assertEqual(result["dayStartBalance"], 102_500)
        self.assertEqual(result["dealsSinceReset"], 2)
        self.assertEqual(result["dailyLossFloor"], 97_500)
        self.assertEqual(result["dailyLossRemaining"], 3_400)
        self.assertFalse(result["dailyLossBreached"])
        self.assertEqual(result["maxLossFloor"], 90_000)
        self.assertEqual(result["maxLossRemaining"], 10_900)
        self.assertEqual(result["profitTargetEquity"], 110_000)
        self.assertEqual(result["profitTargetRemaining"], 9_100)
        self.assertAlmostEqual(result["targetProgress"], 0.09)
        self.assertEqual(result["resetAt"], "2026-07-14T22:00:00Z")

    def test_breaches_and_target_reached(self):
        breached = compute_metrics(PHASE1, 100_000, 94_000, [], NOW)
        self.assertTrue(breached["dailyLossBreached"])
        self.assertFalse(breached["maxLossBreached"])
        self.assertEqual(breached["targetProgress"], 0)
        blown = compute_metrics(PHASE1, 100_000, 89_999, [], NOW)
        self.assertTrue(blown["maxLossBreached"])
        passed = compute_metrics(PHASE1, 110_500, 110_500, [], NOW)
        self.assertTrue(passed["profitTargetReached"])
        self.assertEqual(passed["targetProgress"], 1)

    def test_funded_has_no_target(self):
        rules = {**PHASE1, "preset": "ftmo-funded", "profitTargetPercent": None}
        result = compute_metrics(rules, 100_000, 100_000, [], NOW)
        self.assertIsNone(result["profitTargetEquity"])
        self.assertIsNone(result["targetProgress"])
        self.assertFalse(result["profitTargetReached"])

    def test_max_basis_uses_observed_equity_only_when_higher(self):
        rules = {**PHASE1, "dailyBasis": "max"}
        higher = compute_metrics(rules, 100_000, 100_000, [], NOW, 101_000)
        self.assertEqual(higher["dailyBasisAmount"], 101_000)
        self.assertEqual(higher["dailyLossFloor"], 96_000)
        lower = compute_metrics(rules, 100_000, 100_000, [], NOW, 99_000)
        self.assertEqual(lower["dailyLossFloor"], 95_000)
        unobserved = compute_metrics(rules, 100_000, 100_000, [], NOW)
        self.assertEqual(unobserved["dailyLossFloor"], 95_000)

    def test_trailing_uses_closed_balance_high_water_mark(self):
        rules = {**PHASE1, "maxLossMode": "trailing"}
        deals = [
            deal(1, datetime(2026, 7, 1, tzinfo=timezone.utc), profit=4_000),
            deal(2, datetime(2026, 7, 2, tzinfo=timezone.utc), profit=-3_000),
        ]
        self.assertEqual(high_water_balance(101_000, deals, 100_000), 104_000)
        result = compute_metrics(rules, 101_000, 101_000, deals, NOW)
        self.assertEqual(result["highWaterBalance"], 104_000)
        self.assertEqual(result["maxLossFloor"], 94_000)

    def test_credit_deals_do_not_move_balance(self):
        self.assertEqual(deal_net(deal(1, NOW, profit=500, kind=3)), 0)
        self.assertEqual(deal_net(deal(1, NOW, profit=500, kind=2)), 500)


class ReadDealsTests(unittest.TestCase):
    def test_reads_bounded_plain_rows(self):
        calls = []

        class Fake:
            def history_deals_get(self, start, end):
                calls.append((start, end))
                return (
                    SimpleNamespace(ticket=9, time=50, type=1, entry=1, profit=2.5),
                )

        rows = read_deals(Fake(), 10, 100)
        self.assertEqual(rows[0]["profit"], 2.5)
        self.assertEqual(rows[0]["fee"], 0)
        self.assertEqual(calls[0][0], datetime.fromtimestamp(10, timezone.utc))

    def test_rejects_invalid_or_missing_history(self):
        class Missing:
            def history_deals_get(self, start, end):
                return None

        with self.assertRaises(ValueError):
            read_deals(Missing(), 100, 10)
        with self.assertRaises(ValueError):
            read_deals(Missing(), 0, 500 * 86_400)
        with self.assertRaises(RuntimeError):
            read_deals(Missing(), 10, 100)


class FakeTarget(Target):
    def __init__(self, instance_id="ft", login=5001, balance=100_000.0, deals=()):
        self.account = {
            "login": login,
            "server": "FTMO-Demo",
            "currency": "USD",
            "balance": balance,
            "equity": balance,
        }
        self.reads = []
        super().__init__(
            instance_id,
            lambda: {"account": dict(self.account)},
            self._deals,
        )
        self.rows = list(deals)

    def _deals(self, start, end):
        self.reads.append((start, end))
        return self.rows


class RouteTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.env = patch.dict(
            os.environ,
            {"OPENCHARTS_USERS_DB": os.path.join(self.directory.name, "t.sqlite3")},
        )
        self.env.start()
        challenge_levels._deal_cache.clear()
        self.targets = {"ft": FakeTarget(), "b": FakeTarget("b", login=7002)}

        def resolve(instance_id, authorization):
            if not authorization:
                raise HTTPException(401, "Sign in")
            if instance_id not in self.targets:
                raise HTTPException(403, {"code": "instance_not_granted"})
            return self.targets[instance_id]

        app = FastAPI()
        app.include_router(auth_router)
        app.include_router(build_router(resolve), prefix="/api/trading")
        self.client = TestClient(app)

    def tearDown(self):
        self.client.close()
        self.env.stop()
        self.directory.cleanup()

    def account(self, email):
        response = self.client.post(
            "/api/auth/register", json={"email": email, "password": "password12345"}
        )
        self.assertEqual(response.status_code, 200, response.text)
        set_live_access(email, True)
        return {"Authorization": "Bearer " + response.json()["accessToken"]}

    def put(self, headers, instance="ft", revision=0, rules=PHASE1):
        return self.client.put(
            f"/api/trading/challenge/{instance}/rules",
            headers=headers,
            json={"revision": revision, "rules": rules},
        )

    def test_guest_is_rejected(self):
        self.assertEqual(
            self.client.get("/api/trading/challenge/ft/metrics").status_code, 401
        )

    def test_rules_are_revisioned_per_owner_and_account(self):
        owner = self.account("owner@example.test")
        other = self.account("other@example.test")
        self.assertEqual(
            self.client.get("/api/trading/challenge/ft/rules", headers=owner).json(),
            {
                "instanceId": "ft",
                "login": 5001,
                "server": "FTMO-Demo",
                "revision": 0,
                "rules": None,
            },
        )
        saved = self.put(owner)
        self.assertEqual(saved.status_code, 200, saved.text)
        self.assertEqual(saved.json()["revision"], 1)
        conflict = self.put(owner)
        self.assertEqual(conflict.status_code, 409)
        self.assertEqual(
            conflict.json()["detail"]["code"], "challenge_revision_conflict"
        )
        self.assertIsNone(
            self.client.get("/api/trading/challenge/ft/rules", headers=other).json()[
                "rules"
            ]
        )
        self.assertIsNone(
            self.client.get("/api/trading/challenge/b/rules", headers=owner).json()[
                "rules"
            ]
        )
        cleared = self.put(owner, revision=1, rules=None)
        self.assertEqual(
            cleared.json(), {**cleared.json(), "revision": 2, "rules": None}
        )

    def test_invalid_rules_are_rejected(self):
        owner = self.account("invalid@example.test")
        for change in (
            {"initialBalance": 0},
            {"dailyLossPercent": 101},
            {"maxLossMode": "weekly"},
            {"dailyResetTimeZone": "Nowhere/City"},
            {"preset": "unknown"},
            {"dailyBasis": "equity"},
        ):
            with self.subTest(change=change):
                response = self.put(owner, rules={**PHASE1, **change})
                self.assertEqual(response.status_code, 422)

    def test_metrics_unconfigured_then_configured(self):
        owner = self.account("metrics@example.test")
        first = self.client.get("/api/trading/challenge/ft/metrics", headers=owner)
        self.assertEqual(first.status_code, 200, first.text)
        self.assertFalse(first.json()["configured"])
        self.assertEqual(self.targets["ft"].reads, [])
        self.put(owner)
        self.targets["ft"].rows = [deal(1, datetime.now(timezone.utc), profit=-500)]
        self.targets["ft"].account.update(balance=99_500, equity=99_000)
        body = self.client.get(
            "/api/trading/challenge/ft/metrics", headers=owner
        ).json()
        self.assertTrue(body["configured"])
        self.assertEqual(body["dayStartBalance"], 100_000)
        self.assertEqual(body["dailyLossFloor"], 95_000)
        self.assertEqual(body["dailyLossRemaining"], 4_000)
        self.assertEqual(body["maxLossRemaining"], 9_000)

    def test_ungranted_account_is_refused(self):
        owner = self.account("refused@example.test")
        response = self.client.get("/api/trading/challenge/zz/metrics", headers=owner)
        self.assertEqual(response.status_code, 403)

    def test_max_basis_records_first_observed_equity(self):
        owner = self.account("observed@example.test")
        self.put(owner, rules={**PHASE1, "dailyBasis": "max"})
        target = self.targets["ft"]
        user = challenge_levels._user_id(owner["Authorization"])
        target.account.update(equity=101_000)
        first = metrics_for(target, user, NOW)
        self.assertEqual(first["dayStartEquity"], 101_000)
        self.assertEqual(first["dailyLossFloor"], 96_000)
        target.account.update(equity=99_000)
        later = metrics_for(target, user, NOW)
        self.assertEqual(later["dayStartEquity"], 101_000)

    def test_trailing_reads_long_history_once_within_cache(self):
        owner = self.account("trailing@example.test")
        self.put(owner, rules={**PHASE1, "maxLossMode": "trailing"})
        user = challenge_levels._user_id(owner["Authorization"])
        target = self.targets["ft"]
        metrics_for(target, user, NOW)
        metrics_for(target, user, NOW)
        self.assertEqual(len(target.reads), 1)
        start, end = target.reads[0]
        self.assertGreaterEqual(int(RESET.timestamp()) - start, 365 * 86_400)
        self.assertGreater(end, int(NOW.timestamp()))


if __name__ == "__main__":
    unittest.main()
