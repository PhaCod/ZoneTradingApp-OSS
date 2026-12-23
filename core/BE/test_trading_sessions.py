"""All writes use an isolated DB and deterministic quotes, never a broker."""

import os
import tempfile
import unittest
from unittest.mock import patch, Mock

from fastapi import FastAPI
from fastapi.testclient import TestClient
from BE.user_sync import router as auth_router
from BE.workspaces import router as workspace_router
from BE.trading_sessions import market_provider
from BE.trading_access import set_live_access
from BE.live_trading import mount_live_trading


class TradingSessionTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.env = patch.dict(
            os.environ,
            {
                "OPENCHARTS_USERS_DB": os.path.join(
                    self.directory.name, "accounts.sqlite3"
                )
            },
        )
        self.env.start()
        app = FastAPI()
        app.include_router(auth_router)
        app.include_router(workspace_router)
        self.quote = {"bid": 100.0, "ask": 100.1}
        self.instrument = {
            "minLot": 0.01,
            "lotStep": 0.01,
            "maxLot": 10,
            "valuePerPrice": 100,
        }
        app.dependency_overrides[market_provider] = lambda: lambda symbol: (
            self.quote,
            self.instrument,
        )
        self.app = app
        self.client = TestClient(app)
        self.live = patch("BE.trading_sessions.live_provider")
        self.live_provider = self.live.start()

    def tearDown(self):
        self.client.close()
        self.live.stop()
        self.env.stop()
        self.directory.cleanup()

    def account(self, email="paper@example.test"):
        response = self.client.post(
            "/api/auth/register", json={"email": email, "password": "password12345"}
        )
        self.assertEqual(response.status_code, 200, response.text)
        return {"Authorization": "Bearer " + response.json()["accessToken"]}

    def order(self, **changes):
        return {
            "login": 1,
            "server": "ZoneTrading Paper",
            "requestId": "paper-test-0001",
            "action": "place",
            "symbol": "XAUUSD",
            "side": "BUY",
            "kind": "MARKET",
            "quantity": 0.1,
            **changes,
        }

    def test_guest_and_account_start_in_paper_and_cannot_enable_live(self):
        for headers in ({}, self.account()):
            self.assertEqual(
                self.client.get("/api/trading/session", headers=headers).json(),
                {"mode": "paper", "liveAllowed": False},
            )
            self.assertIn(
                self.client.put(
                    "/api/trading/session", headers=headers, json={"mode": "live"}
                ).status_code,
                (401, 403),
            )
            snapshot = self.client.get("/api/trading/state", headers=headers).json()
            self.assertEqual(snapshot["account"]["balance"], 100000)
            self.assertEqual(snapshot["mode"], "paper")
        self.live_provider.assert_not_called()

    def test_grant_is_email_scoped_and_revocation_takes_effect_immediately(self):
        headers = self.account()
        other = self.account("other@example.test")
        set_live_access(" PAPER@example.test ", True)
        self.assertTrue(
            self.client.get("/api/trading/session", headers=headers).json()[
                "liveAllowed"
            ]
        )
        self.assertFalse(
            self.client.get("/api/trading/session", headers=other).json()["liveAllowed"]
        )
        self.assertEqual(
            self.client.get("/api/trading/session", headers=headers).json()["mode"],
            "paper",
        )
        self.assertEqual(
            self.client.put(
                "/api/trading/session", headers=headers, json={"mode": "live"}
            ).status_code,
            200,
        )
        set_live_access("paper@example.test", False)
        self.assertEqual(
            self.client.get("/api/trading/state", headers=headers).json()["mode"],
            "paper",
        )
        self.assertEqual(
            self.client.post(
                "/api/trading/trade",
                headers=headers,
                json=self.order(login=999, server="Broker"),
            ).status_code,
            409,
        )
        self.live_provider.assert_not_called()

    def test_paper_orders_persist_are_owner_isolated_and_are_idempotent(self):
        first = self.account()
        second = self.account("other@example.test")
        body = self.order(stopLoss=95, takeProfit=105)
        response = self.client.post("/api/trading/trade", headers=first, json=body)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(
            self.client.post("/api/trading/trade", headers=first, json=body).json(),
            response.json(),
        )
        snapshot = self.client.get("/api/trading/state", headers=first).json()
        self.assertEqual(len(snapshot["positions"]), 1)
        self.assertEqual(snapshot["positions"][0]["entryPrice"], 100.1)
        self.assertEqual(
            self.client.get("/api/trading/state", headers=second).json()["positions"],
            [],
        )
        self.quote.update(bid=105.0, ask=105.1)
        after = self.client.get("/api/trading/state", headers=first).json()
        self.assertEqual(after["positions"], [])
        self.assertAlmostEqual(after["account"]["balance"], 100049)
        self.assertEqual(
            len(self.client.get("/api/trading/history", headers=first).json()), 1
        )

    def test_paper_reset_restores_a_chosen_balance_and_keeps_tickets_unique(self):
        first = self.account()
        second = self.account("other@example.test")
        self.client.post("/api/trading/trade", headers=first, json=self.order())
        self.client.post("/api/trading/trade", headers=second, json=self.order())
        before = self.client.get("/api/trading/state", headers=first).json()
        ticket = int(before["positions"][0]["id"])
        reset = self.client.post(
            "/api/trading/paper/reset", headers=first, json={"balance": 25000}
        )
        self.assertEqual(reset.status_code, 200, reset.text)
        self.assertEqual(reset.json()["account"]["balance"], 25000)
        after = self.client.get("/api/trading/state", headers=first).json()
        self.assertEqual((after["positions"], after["orders"]), ([], []))
        self.assertEqual(
            self.client.get("/api/trading/history", headers=first).json(), []
        )
        # Another owner's book is untouched.
        self.assertEqual(
            len(
                self.client.get("/api/trading/state", headers=second).json()[
                    "positions"
                ]
            ),
            1,
        )
        placed = self.client.post(
            "/api/trading/trade",
            headers=first,
            json=self.order(requestId="after-reset"),
        )
        self.assertEqual(placed.status_code, 200, placed.text)
        new = self.client.get("/api/trading/state", headers=first).json()["positions"]
        self.assertGreater(int(new[0]["id"]), ticket)
        for balance in (0, -5, 1e12):
            self.assertEqual(
                self.client.post(
                    "/api/trading/paper/reset", headers=first, json={"balance": balance}
                ).status_code,
                422,
            )

    def test_pending_order_partial_targets_and_break_even(self):
        first = self.account()
        body = self.order(
            kind="LIMIT",
            price=99,
            targets=[{"id": "tp1", "price": 102, "quantity": 0.05}],
            breakEvenTrigger=101,
        )
        response = self.client.post("/api/trading/trade", headers=first, json=body)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(
            len(self.client.get("/api/trading/state", headers=first).json()["orders"]),
            1,
        )
        self.quote.update(bid=98.8, ask=98.9)
        self.assertEqual(
            len(
                self.client.get("/api/trading/state", headers=first).json()["positions"]
            ),
            1,
        )
        self.quote.update(bid=102.0, ask=102.1)
        position = self.client.get("/api/trading/state", headers=first).json()[
            "positions"
        ][0]
        self.assertEqual(position["quantity"], 0.05)
        self.assertEqual(position["stopLoss"], 98.9)
        self.assertEqual(position["breakEvenTriggerStatus"], "done")
        self.quote.update(bid=98.0, ask=98.1)
        self.assertEqual(
            self.client.get("/api/trading/state", headers=first).json()["positions"], []
        )

    def test_raw_mt5_routes_require_grant_before_touching_broker(self):
        broker = Mock()
        mount_live_trading(self.app, broker)
        headers = self.account()
        for authorization in ({}, headers):
            snapshot = self.client.get("/api/mt5/state", headers=authorization)
            self.assertEqual(snapshot.status_code, 200, snapshot.text)
            self.assertEqual(snapshot.json()["mode"], "paper")
            self.assertEqual(
                self.client.post(
                    "/api/mt5/trade",
                    headers=authorization,
                    json=self.order(login=999, server="Broker"),
                ).status_code,
                409,
            )
        broker.snapshot.assert_not_called()
        broker.execute.assert_not_called()

    def test_profitable_stop_can_move_to_break_even_without_changing_entry(self):
        headers = self.account()
        ticket = self.client.post(
            "/api/trading/trade", headers=headers, json=self.order()
        ).json()["order"]
        self.quote.update(bid=102, ask=102.1)
        result = self.client.post(
            "/api/trading/trade",
            headers=headers,
            json=self.order(
                action="modify-position",
                ticket=int(ticket),
                stopLoss=100.1,
                requestId="move-to-breakeven",
            ),
        )
        self.assertEqual(result.status_code, 200, result.text)
        position = self.client.get("/api/trading/state", headers=headers).json()[
            "positions"
        ][0]
        self.assertEqual(position["stopLoss"], position["entryPrice"])
        self.quote.update(bid=99, ask=99.1)
        self.assertEqual(
            self.client.get("/api/trading/state", headers=headers).json()["positions"],
            [],
        )

    def test_short_stops_and_pending_modification_validate_market_side(self):
        headers = self.account()
        ticket = self.client.post(
            "/api/trading/trade",
            headers=headers,
            json=self.order(side="SELL", kind="LIMIT", price=102),
        ).json()["order"]
        invalid = self.client.post(
            "/api/trading/trade",
            headers=headers,
            json=self.order(
                action="modify-order",
                ticket=int(ticket),
                price=99,
                requestId="invalid-pending-edit",
            ),
        )
        self.assertEqual(invalid.status_code, 422)
        self.assertEqual(
            self.client.get("/api/trading/state", headers=headers).json()["orders"][0][
                "price"
            ],
            102,
        )
        self.assertEqual(
            self.client.post(
                "/api/trading/trade",
                headers=headers,
                json=self.order(requestId="invalid-be-trigger", breakEvenTrigger=90),
            ).status_code,
            422,
        )

    def test_monitor_fills_and_closes_paper_orders_without_browser_polling(self):
        from BE.paper_monitor import update_paper_accounts

        headers = self.account()
        self.client.post(
            "/api/trading/trade",
            headers=headers,
            json=self.order(kind="LIMIT", price=99, takeProfit=104),
        )
        self.quote.update(bid=98.8, ask=98.9)
        update_paper_accounts(lambda symbol: (self.quote, self.instrument))
        self.quote.update(bid=105, ask=105.1)
        update_paper_accounts(lambda symbol: (self.quote, self.instrument))
        history = self.client.get("/api/trading/history", headers=headers).json()
        self.assertEqual(len(history), 1)
        self.assertEqual(history[0]["entryPrice"], 98.9)
        self.live_provider.assert_not_called()

    def test_journal_is_owned_and_supports_persistent_edit_and_delete(self):
        first, second = self.account(), self.account("other@example.test")
        payload = {
            "accountId": "1",
            "symbolName": "XAUUSD",
            "notes": "Review entry",
            "tags": ["plan"],
            "rating": 4,
        }
        created = self.client.post("/api/trading/journal", headers=first, json=payload)
        self.assertEqual(created.status_code, 200, created.text)
        entry_id = created.json()["id"]
        self.assertEqual(
            self.client.get("/api/trading/journal?accountId=1", headers=second).json()[
                "entries"
            ],
            [],
        )
        self.assertEqual(
            self.client.patch(
                f"/api/trading/journal/{entry_id}",
                headers=second,
                json={"notes": "other"},
            ).status_code,
            404,
        )
        changed = self.client.patch(
            f"/api/trading/journal/{entry_id}",
            headers=first,
            json={"notes": "Reviewed"},
        )
        self.assertEqual(changed.json()["tags"], ["plan"])
        self.client.delete(f"/api/trading/journal/{entry_id}", headers=first)
        self.assertEqual(
            self.client.get("/api/trading/journal?accountId=1", headers=first).json()[
                "total"
            ],
            0,
        )

    def test_access_command_rejects_domains_and_wildcards(self):
        for email in ("@gmail.com", "*@gmail.com", "person@", "two@@gmail.com"):
            with self.assertRaises(ValueError):
                set_live_access(email, True)

    def test_legacy_account_socket_rejects_paper_even_when_live_permission_was_granted(
        self,
    ):
        from starlette.websockets import WebSocketDisconnect

        broker = Mock()
        mount_live_trading(self.app, broker)
        headers = self.account()
        set_live_access("paper@example.test", True)
        for authorization in ({}, headers):
            with self.assertRaises(WebSocketDisconnect):
                with self.client.websocket_connect(
                    "/ws/mt5/account", headers=authorization
                ):
                    pass
        broker.snapshot.assert_not_called()

    def test_cross_origin_rejected_on_session_and_trade(self):
        headers = {**self.account(), "Origin": "https://evil.example"}
        self.assertEqual(
            self.client.put(
                "/api/trading/session", headers=headers, json={"mode": "paper"}
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.post(
                "/api/trading/trade", headers=headers, json=self.order()
            ).status_code,
            403,
        )
