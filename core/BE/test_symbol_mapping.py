"""Symbol mapping, auto-suggest ambiguity and multiple data sources per user."""

import os
import tempfile
import unittest
from unittest.mock import patch

from fastapi import HTTPException

from BE import mt5_instances, symbol_mapping, user_access
from BE.copy_trading.fake_broker import FakeBroker
from BE.test_copy_trading import CopyCase


class RuleTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        env = patch.dict(
            os.environ, {"OPENCHARTS_USERS_DB": os.path.join(directory.name, "u.db")}
        )
        env.start()
        self.addCleanup(env.stop)

    def test_precedence_user_pair_then_instance_then_affix(self):
        instance = {"pairs": {"XAUUSD": "GOLD"}, "prefix": "", "suffix": "m"}
        user = {"pairs": {"btcusd": "BTCUSD.x"}, "prefix": "", "suffix": ""}
        apply = symbol_mapping.apply_rules
        self.assertEqual(apply("BTCUSD", instance, user), ("BTCUSD.x", "user-pair"))
        self.assertEqual(apply("xauusd", instance, user), ("GOLD", "pair"))
        self.assertEqual(apply("EURUSD", instance, user), ("EURUSDm", "affix"))
        self.assertEqual(
            apply("EURUSD", instance, {"pairs": {}, "prefix": "#", "suffix": ""}),
            ("#EURUSD", "user-affix"),
        )
        self.assertEqual(
            apply("EURUSD", symbol_mapping.empty_rules()), ("EURUSD", "identity")
        )

    def test_storage_is_per_instance_and_user(self):
        symbol_mapping.save_rules("ex", {"suffix": "m"})
        symbol_mapping.save_rules("ex", {"pairs": {"US30": "DJ30m"}}, "user-1")
        self.assertEqual(symbol_mapping.load_rules("ex")["suffix"], "m")
        self.assertEqual(
            symbol_mapping.load_rules("ex", "user-1")["pairs"], {"US30": "DJ30m"}
        )
        self.assertEqual(
            symbol_mapping.load_rules("ex", "user-2"), symbol_mapping.empty_rules()
        )
        with self.assertRaises(HTTPException) as error:
            symbol_mapping.save_rules("ex", {"pairs": {"A": "B", "a": "C"}})
        self.assertEqual(error.exception.detail["code"], "invalid_symbol_mapping")
        with self.assertRaises(HTTPException):
            symbol_mapping.save_rules("ex", {"suffix": "bad suffix with spaces"})

    def test_suggest_is_case_insensitive_and_never_picks_ambiguous(self):
        names = ["BTCUSDm", "ETHUSD.pro", "ETHUSDc", "EURUSD", "XAUUSD.r", "USDJPYfoo"]
        self.assertEqual(symbol_mapping.suggest("btcusd", names)["status"], "unique")
        self.assertEqual(symbol_mapping.suggest("btcusd", names)["symbol"], "BTCUSDm")
        ambiguous = symbol_mapping.suggest("ETHUSD", names)
        self.assertEqual(ambiguous["status"], "ambiguous")
        self.assertIsNone(ambiguous["symbol"])
        self.assertEqual(len(ambiguous["candidates"]), 2)
        self.assertEqual(symbol_mapping.suggest("eurusd", names)["status"], "exact")
        self.assertEqual(symbol_mapping.suggest("USDJPY", names)["status"], "none")

    def test_suggest_accepts_separated_broker_affixes(self):
        names = ["XAUUSD.prop", "XAUUSDT", "fx.EURUSD", "GBPUSD-ecn2"]
        gold = symbol_mapping.suggest("XAUUSD", names)
        self.assertEqual(gold["status"], "unique")
        self.assertEqual(gold["symbol"], "XAUUSD.prop")
        self.assertEqual(gold["candidates"][0]["suffix"], ".prop")
        self.assertEqual(symbol_mapping.suggest("EURUSD", names)["symbol"], "fx.EURUSD")
        self.assertEqual(
            symbol_mapping.suggest("GBPUSD", names)["symbol"], "GBPUSD-ecn2"
        )

    def test_price_difference(self):
        result = symbol_mapping.price_difference(
            {"bid": 100.0, "ask": 100.2}, {"bid": 100.5, "ask": 100.9}
        )
        self.assertAlmostEqual(result["offset"], 0.6)
        self.assertAlmostEqual(result["spreadDifference"], 0.2)
        self.assertTrue(result["warning"])
        self.assertFalse(
            symbol_mapping.price_difference(None, {"bid": 1, "ask": 1})["available"]
        )


class MappingRouteTests(CopyCase):
    instance_ids = ("ic", "ex")

    def setUp(self):
        super().setUp()
        self.brokers["ex"].symbols = {
            "BTCUSDm": 60000.0,
            "ETHUSDm": 3000.0,
            "ETHUSD.pro": 3001.0,
            "EURUSD": 1.1,
        }
        self.brokers["ic"].symbols = {
            "BTCUSD": 59990.0,
            "ETHUSD": 3000.0,
            "EURUSD": 1.1,
        }
        self.brokers["ic"].role = "both"
        mt5_instances.register_handle(self.brokers["ic"])  # re-sync the data provider

    def test_orders_from_another_source_use_the_mapping(self):
        access, headers = self.user(instances=("ex",))
        user_access.update_user(access.user_id, data_sources=["ic"])
        order = {
            "requestId": "map-order-0001",
            "login": 1001,
            "server": "Fake-Demo",
            "action": "place",
            "symbol": "mt5-ic:BTCUSD",
            "side": "BUY",
            "kind": "MARKET",
            "quantity": 0.1,
        }
        ok = self.client.post(
            "/api/trading/instances/ex/trade", json=order, headers=headers
        )
        self.assertEqual(ok.status_code, 200, ok.text)
        self.assertEqual(self.brokers["ex"].sent[-1]["symbol"], "BTCUSDm")  # unique
        ambiguous = self.client.post(
            "/api/trading/instances/ex/trade",
            json={**order, "requestId": "map-order-0002", "symbol": "mt5-ic:ETHUSD"},
            headers=headers,
        )
        self.assertEqual(ambiguous.status_code, 409)
        detail = ambiguous.json()["detail"]
        self.assertEqual(detail["code"], "symbol_mapping_ambiguous")
        self.assertEqual(len(detail["candidates"]), 2)
        self.assertEqual(len(self.brokers["ex"].sent), 1)
        confirm = self.client.post(
            "/api/trading/copy/mapping/ex/confirm",
            json={"dataSymbol": "mt5-ic:ETHUSD", "tradeSymbol": "ETHUSD.pro"},
            headers=headers,
        )
        self.assertEqual(confirm.status_code, 200, confirm.text)
        self.assertEqual(confirm.json()["user"]["pairs"], {"ETHUSD": "ETHUSD.pro"})
        mapped = self.client.post(
            "/api/trading/instances/ex/trade",
            json={**order, "requestId": "map-order-0003", "symbol": "mt5-ic:ETHUSD"},
            headers=headers,
        )
        self.assertEqual(mapped.status_code, 200, mapped.text)
        self.assertEqual(self.brokers["ex"].sent[-1]["symbol"], "ETHUSD.pro")
        missing = self.client.post(
            "/api/trading/copy/mapping/ex/confirm",
            json={"dataSymbol": "XAUUSD", "tradeSymbol": "GOLDm"},
            headers=headers,
        )
        self.assertEqual(missing.json()["detail"]["code"], "mapped_symbol_missing")
        resolve = self.client.get(
            "/api/trading/copy/mapping/ex/resolve?symbol=mt5-ic:BTCUSD", headers=headers
        ).json()
        self.assertEqual(resolve["tradeSymbol"], "BTCUSDm")
        self.assertTrue(resolve["price"]["available"])
        self.assertAlmostEqual(resolve["price"]["offset"], 10.0, places=3)
        suggest = self.client.post(
            "/api/trading/copy/mapping/ex/suggest",
            json={"symbols": ["mt5-ic:ETHUSD", "BTCUSD"]},
            headers=headers,
        ).json()["suggestions"]
        self.assertTrue(suggest[0]["currentExists"])  # confirmed pair
        self.assertEqual(suggest[1]["status"], "unique")
        # Ungranted instance: no mapping access.
        self.assertEqual(
            self.client.get(
                "/api/trading/copy/mapping/ic", headers=headers
            ).status_code,
            403,
        )

    def test_ungranted_source_is_refused(self):
        _, headers = self.user(instances=("ex",))
        response = self.client.post(
            "/api/trading/instances/ex/trade",
            json={
                "requestId": "map-order-0009",
                "login": 1001,
                "server": "Fake-Demo",
                "action": "place",
                "symbol": "mt5-ic:BTCUSD",
                "side": "BUY",
                "quantity": 0.1,
            },
            headers=headers,
        )
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()["detail"]["code"], "source_not_tradable")
        self.assertEqual(self.brokers["ex"].sent, [])

    def test_explicit_frontend_symbol_is_validated_on_the_granted_target(self):
        access, headers = self.user(instances=("ex",))
        user_access.update_user(access.user_id, data_sources=["ic"])
        order = {
            "requestId": "route-order-0001",
            "login": 1001,
            "server": "Fake-Demo",
            "action": "place",
            "symbol": "mt5-ic:BTCUSD",
            "tradeSymbol": "BTCUSDm",
            "side": "BUY",
            "kind": "MARKET",
            "quantity": 0.1,
        }
        response = self.client.post(
            "/api/trading/instances/ex/trade", json=order, headers=headers
        )
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(self.brokers["ex"].sent[-1]["symbol"], "BTCUSDm")

        rejected = self.client.post(
            "/api/trading/instances/ex/trade",
            json={**order, "requestId": "route-order-0002", "tradeSymbol": "GOLD"},
            headers=headers,
        )
        self.assertEqual(rejected.status_code, 422)
        self.assertEqual(rejected.json()["detail"]["code"], "mapped_symbol_missing")
        self.assertEqual(len(self.brokers["ex"].sent), 1)

    def test_route_config_imports_legacy_mapping_and_uses_revisions(self):
        access, headers = self.user(instances=("ex",))
        symbol_mapping.save_rules(
            "ex", {"pairs": {"XAUUSD": "XAUUSDm"}}, access.user_id
        )
        migrated = self.client.get("/api/trading/copy/routes", headers=headers)
        self.assertEqual(migrated.status_code, 200, migrated.text)
        self.assertEqual(
            migrated.json(),
            {
                "revision": 1,
                "routes": [
                    {
                        "sourceId": "*",
                        "targetInstanceId": "ex",
                        "rules": {
                            "pairs": {"XAUUSD": "XAUUSDm"},
                            "prefix": "",
                            "suffix": "",
                        },
                    }
                ],
            },
        )
        update = self.client.put(
            "/api/trading/copy/routes",
            json={
                "revision": 1,
                "routes": [
                    {
                        "sourceId": "mt5-ic",
                        "targetInstanceId": "ex",
                        "rules": {"pairs": {"GOLD": "XAUUSDm"}},
                    }
                ],
            },
            headers=headers,
        )
        self.assertEqual(update.status_code, 200, update.text)
        self.assertEqual(update.json()["revision"], 2)
        conflict = self.client.put(
            "/api/trading/copy/routes",
            json={"revision": 1, "routes": []},
            headers=headers,
        )
        self.assertEqual(conflict.status_code, 409)
        self.assertEqual(conflict.json()["detail"]["code"], "route_revision_conflict")

    def test_direct_orders_report_grant_failures_per_account(self):
        access, headers = self.user(instances=("ex", "fa"))
        user_access.update_user(
            access.user_id,
            trade_instances=("ex",),
            data_sources=["ic"],
        )
        order = {
            "requestId": "direct-order-0001",
            "symbol": "mt5-ic:BTCUSD",
            "side": "BUY",
            "kind": "MARKET",
            "quantity": 0.1,
            "targets": [
                {"instanceId": "fa"},
                {"instanceId": "ex", "tradeSymbol": "BTCUSDm"},
            ],
        }
        response = self.client.post(
            "/api/trading/copy/orders", json=order, headers=headers
        )
        self.assertEqual(response.status_code, 200, response.text)
        legs = {item["instanceId"]: item for item in response.json()["legs"]}
        self.assertEqual(legs["fa"]["status"], "skipped")
        self.assertEqual(legs["fa"]["code"], "instance_not_granted")
        self.assertEqual(
            legs["fa"]["message"], "This trading account is no longer assigned to you."
        )
        self.assertEqual(legs["ex"]["status"], "ok")
        self.assertEqual(self.brokers["ex"].sent[-1]["symbol"], "BTCUSDm")

        repeated = self.client.post(
            "/api/trading/copy/orders", json=order, headers=headers
        )
        self.assertEqual(repeated.status_code, 200, repeated.text)
        self.assertEqual(len(self.brokers["ex"].sent), 1)
        stored = self.client.get(
            "/api/trading/copy/orders/direct-order-0001", headers=headers
        )
        self.assertEqual(stored.status_code, 200, stored.text)
        self.assertNotIn("fingerprint", stored.json())
        _, other_headers = self.user(
            email="another-owner@example.test",
            instances=("ex",),
        )
        hidden = self.client.get(
            "/api/trading/copy/orders/direct-order-0001", headers=other_headers
        )
        self.assertEqual(hidden.status_code, 404)

    def test_direct_orders_report_missing_routes_without_sending(self):
        access, headers = self.user(instances=("ex",))
        user_access.update_user(access.user_id, data_sources=["ic"])
        response = self.client.post(
            "/api/trading/copy/orders",
            json={
                "requestId": "direct-order-0002",
                "symbol": "mt5-ic:BTCUSD",
                "side": "BUY",
                "kind": "MARKET",
                "quantity": 0.1,
                "targets": [{"instanceId": "ex"}],
            },
            headers=headers,
        )
        self.assertEqual(response.status_code, 200, response.text)
        leg = response.json()["legs"][0]
        self.assertEqual(leg["status"], "skipped")
        self.assertEqual(leg["code"], "route_not_configured")
        self.assertEqual(self.brokers["ex"].sent, [])


class DataSourceTests(CopyCase):
    instance_ids = ("ic", "ft", "zz")

    def setUp(self):
        super().setUp()
        for broker in self.brokers.values():
            broker.role = "data"
            mt5_instances.register_handle(broker)

    def test_multiple_sources_grant_market_data_and_summary(self):
        access, headers = self.user(live=False, instances=())
        updated = user_access.update_user(access.user_id, data_sources=["ic", "ft"])
        self.assertEqual(updated.sources, ("ic", "ft"))  # list replaces
        updated = user_access.update_user(access.user_id, data_source="ft")
        self.assertEqual(updated.sources, ("ft", "ic"))
        info = self.client.get("/api/auth/access", headers=headers).json()
        self.assertEqual(info["dataSource"], "ft")
        self.assertEqual(info["dataSources"], ["ft", "ic"])
        self.assertEqual(info["dataProviderIds"], ["mt5-ft", "mt5-ic"])
        for source in ("mt5-ic", "mt5-ft"):
            response = self.client.get(
                f"/api/market/tick/{source}:EURUSD", headers=headers
            )
            self.assertEqual(response.status_code, 200, (source, response.text))
        refused = self.client.get("/api/market/tick/mt5-zz:EURUSD", headers=headers)
        self.assertEqual(refused.status_code, 403)
        sources = {
            item["id"]
            for item in self.client.get("/api/market/sources", headers=headers).json()
        }
        self.assertIn("mt5", sources)
        self.assertEqual(len(sources & {"mt5-ic", "mt5-ft"}), 1)
        summary = self.client.get("/api/trading/summary", headers=headers).json()
        self.assertEqual(
            [(item["id"], item["default"]) for item in summary["dataSources"]],
            [("ft", True), ("ic", False)],
        )

    def test_legacy_rows_migrate_to_one_item_lists(self):
        access = user_access.create_user(
            "old@example.test", "long-enough-1", data_source="ic"
        )
        with user_access._connection() as db:
            db.execute(
                "UPDATE user_access SET data_sources=NULL WHERE user_id=?",
                (access.user_id,),
            )
        user_access.invalidate_cache()
        legacy = user_access.get_user(access.user_id)
        self.assertEqual(legacy.sources, ("ic",))
        self.assertEqual(legacy.payload()["dataSources"], ["ic"])
        self.assertEqual(legacy.payload()["dataSource"], "ic")


if __name__ == "__main__":
    unittest.main()
