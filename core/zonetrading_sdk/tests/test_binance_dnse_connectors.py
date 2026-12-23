"""Dedicated reliability tests for Binance auto time-sync and DNSE LightSpeed OpenAPI.

100% mock transport — zero live network calls.
"""

from __future__ import annotations

import base64
import email.utils
import hashlib
import hmac
import io
import json
import socket
import threading
import unittest
import urllib.error
import urllib.parse
from datetime import datetime
from typing import Any

from zonetrading_sdk.connectors.binance import (
    BINANCE_FUTURES_LIVE_URL,
    BINANCE_FUTURES_TESTNET_URL,
    BINANCE_SPOT_LIVE_URL,
    BINANCE_SPOT_TESTNET_URL,
    BinanceConnector,
    sign_binance_query,
)
from zonetrading_sdk.connectors.vn_stock import (
    VN_DNSE_BASE_URL,
    VN_DNSE_LIGHTSPEED_URL,
    VN_TZ,
    VnStockConnector,
    build_dnse_lightspeed_headers,
)
from zonetrading_sdk.errors import (
    AuthExpiredError,
    BrokerUnavailableError,
    CanonicalBrokerError,
    OrderUnknownError,
)
from zonetrading_sdk.models import OrderRequest
from zonetrading_sdk.vault import permissions as vault_permissions
from zonetrading_sdk.vault import preflight as vault_preflight
from zonetrading_sdk.vault.preflight import (
    WithdrawPermissionForbiddenError,
    clear_time_offset_cache,
    get_cached_time_offset_ms,
    sync_binance_server_time,
    verify_binance_key_permissions,
)


def _http_error(url: str, status: int, payload: dict[str, Any]) -> urllib.error.HTTPError:
    raw = json.dumps(payload).encode("utf-8")
    return urllib.error.HTTPError(url, status, "Error", {}, io.BytesIO(raw))


class TestBinancePreflightTimeSyncAndPermissions(unittest.TestCase):
    def setUp(self) -> None:
        clear_time_offset_cache()

    def tearDown(self) -> None:
        clear_time_offset_cache()

    def test_permissions_module_reexports_preflight_symbols(self) -> None:
        self.assertIs(
            vault_permissions.verify_binance_key_permissions,
            vault_preflight.verify_binance_key_permissions,
        )
        self.assertIs(
            vault_permissions.WithdrawPermissionForbiddenError,
            vault_preflight.WithdrawPermissionForbiddenError,
        )
        self.assertIs(
            vault_permissions.sync_binance_server_time,
            vault_preflight.sync_binance_server_time,
        )
        self.assertIs(
            vault_permissions.clear_time_offset_cache,
            vault_preflight.clear_time_offset_cache,
        )
        self.assertIs(
            vault_permissions.get_cached_time_offset_ms,
            vault_preflight.get_cached_time_offset_ms,
        )

    def test_pre_sync_and_cached_offset_reused_for_spot_and_futures(self) -> None:
        for market, expected_time_url in (
            ("spot", f"{BINANCE_SPOT_LIVE_URL}/api/v3/time"),
            ("futures", f"{BINANCE_FUTURES_LIVE_URL}/fapi/v1/time"),
        ):
            clear_time_offset_cache()
            calls: list[str] = []
            local_sec = 1700000000.0
            drift_ms = 12_500  # > 5s Windows clock drift
            server_ms = int(local_sec * 1000) + drift_ms

            def fake_transport(url: str, headers: dict[str, str]) -> dict[str, Any]:
                calls.append(url)
                if url.endswith("/time"):
                    return {"serverTime": server_ms}
                return {
                    "ipRestrict": True,
                    "enableReading": True,
                    "enableSpotAndMarginTrading": market == "spot",
                    "enableFutures": market == "futures",
                    "enableWithdrawals": False,
                }

            report1 = verify_binance_key_permissions(
                "KEY_A",
                "SEC_A",
                testnet=False,
                market=market,  # type: ignore[arg-type]
                pre_sync=True,
                transport=fake_transport,
                clock=lambda: local_sec,
            )
            self.assertEqual(report1.classification, "trade_enabled")
            self.assertEqual(len(calls), 2)
            self.assertEqual(calls[0], expected_time_url)
            qs1 = urllib.parse.parse_qs(urllib.parse.urlparse(calls[1]).query)
            self.assertEqual(qs1["timestamp"][0], str(server_ms))

            cache_key = (
                BINANCE_FUTURES_LIVE_URL if market == "futures" else BINANCE_SPOT_LIVE_URL
            )
            self.assertEqual(get_cached_time_offset_ms(cache_key), drift_ms)

            # Second call with pre_sync=False reuses cached offset with zero /time call.
            report2 = verify_binance_key_permissions(
                "KEY_A",
                "SEC_A",
                testnet=False,
                market=market,  # type: ignore[arg-type]
                pre_sync=False,
                transport=fake_transport,
                clock=lambda: local_sec + 1.0,
            )
            self.assertEqual(report2.classification, "trade_enabled")
            self.assertEqual(len(calls), 3)
            qs2 = urllib.parse.parse_qs(urllib.parse.urlparse(calls[2]).query)
            self.assertEqual(qs2["timestamp"][0], str(server_ms + 1000))

    def test_minus_1021_auto_sync_retries_at_most_once_spot_and_futures(self) -> None:
        for market, expected_time_suffix in (
            ("spot", "/api/v3/time"),
            ("futures", "/fapi/v1/time"),
        ):
            clear_time_offset_cache()
            calls: list[str] = []
            local_sec = 1700001000.0
            server_ms = int(local_sec * 1000) - 9_200  # local clock 9.2s ahead

            def always_1021(url: str, headers: dict[str, str]) -> dict[str, Any]:
                calls.append(url)
                if url.endswith("/time"):
                    return {"serverTime": server_ms}
                raise _http_error(
                    url,
                    400,
                    {
                        "code": -1021,
                        "msg": "Timestamp for this request is outside of the recvWindow.",
                    },
                )

            with self.assertRaises(BrokerUnavailableError) as ctx:
                verify_binance_key_permissions(
                    "KEY_RETRY",
                    "SEC_RETRY",
                    testnet=False,
                    market=market,  # type: ignore[arg-type]
                    transport=always_1021,
                    clock=lambda: local_sec,
                )

            self.assertEqual(ctx.exception.extra.get("binanceCode"), -1021)
            # Exactly 3 calls: attempt 1 (-1021) -> time sync -> attempt 2 (-1021) -> stop
            self.assertEqual(len(calls), 3)
            self.assertTrue(calls[1].endswith(expected_time_suffix))

    def test_withdraw_enabled_key_still_hard_rejected_after_time_sync(self) -> None:
        calls: list[str] = []
        local_sec = 1700002000.0
        server_ms = int(local_sec * 1000) + 8_000

        def fake_transport(url: str, headers: dict[str, str]) -> dict[str, Any]:
            calls.append(url)
            if url.endswith("/api/v3/time"):
                return {"serverTime": server_ms}
            if len(calls) == 1:
                raise _http_error(url, 400, {"code": -1021, "msg": "Timestamp drift"})
            return {
                "enableReading": True,
                "enableSpotAndMarginTrading": True,
                "enableWithdrawals": True,
            }

        with self.assertRaises(WithdrawPermissionForbiddenError) as ctx:
            verify_binance_key_permissions(
                "WITHDRAW_KEY",
                "WITHDRAW_SECRET",
                transport=fake_transport,
                clock=lambda: local_sec,
            )

        self.assertEqual(ctx.exception.status_code, 403)
        self.assertEqual(ctx.exception.code, "WITHDRAW_PERMISSION_FORBIDDEN")
        self.assertEqual(len(calls), 3)

    def test_preflight_redacts_secrets_and_thread_safe_cache(self) -> None:
        secret_key = "SUPER_KEY_ABC123"
        secret_val = "SUPER_SECRET_XYZ789"

        def leaking_transport(url: str, headers: dict[str, str]) -> dict[str, Any]:
            raise _http_error(
                url,
                401,
                {"code": -2015, "msg": f"Denied for {secret_key} / {secret_val}"},
            )

        with self.assertRaises(AuthExpiredError) as ctx:
            verify_binance_key_permissions(
                secret_key,
                secret_val,
                transport=leaking_transport,
            )
        self.assertNotIn(secret_key, str(ctx.exception))
        self.assertNotIn(secret_val, str(ctx.exception))
        self.assertIn("[REDACTED]", str(ctx.exception))

        # Concurrent time-sync updates remain thread-safe
        errors: list[Exception] = []

        def worker(idx: int) -> None:
            try:
                base = f"https://mock-binance-{idx % 4}.example"
                offset = sync_binance_server_time(
                    base,
                    market="futures" if idx % 2 == 0 else "spot",
                    transport=lambda _u, _h: {"serverTime": 1_700_000_005_000 + idx},
                    clock=lambda: 1_700_000_000.0,
                )
                self.assertEqual(offset, 5000 + idx)
            except Exception as exc:  # pragma: no cover
                errors.append(exc)

        threads = [threading.Thread(target=worker, args=(i,)) for i in range(16)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=5.0)
        self.assertEqual(errors, [])


class TestBinanceConnectorReliability(unittest.TestCase):
    def test_sync_time_uses_market_specific_endpoint_and_retries_once_on_minus_1021(
        self,
    ) -> None:
        for market, testnet, expected_base, expected_time_path in (
            ("spot", True, BINANCE_SPOT_TESTNET_URL, "/api/v3/time"),
            ("futures", True, BINANCE_FUTURES_TESTNET_URL, "/fapi/v1/time"),
            ("spot", False, BINANCE_SPOT_LIVE_URL, "/api/v3/time"),
            ("futures", False, BINANCE_FUTURES_LIVE_URL, "/fapi/v1/time"),
        ):
            calls: list[tuple[str, str]] = []
            local_sec = 1700005000.0
            drift_ms = 14_300  # > 5s Windows clock drift
            server_ms = int(local_sec * 1000) + drift_ms
            api_secret = "binance-reliability-secret"

            def fake_transport(
                method: str,
                url: str,
                headers: dict[str, str],
                timeout: float,
                _market: str = market,
                _server_ms: int = server_ms,
                _calls: list[tuple[str, str]] = calls,
            ) -> tuple[int, dict[str, str], str]:
                _calls.append((method, url))
                if url.endswith("/api/v3/time") or url.endswith("/fapi/v1/time"):
                    return 200, {}, json.dumps({"serverTime": _server_ms})
                if len(_calls) == 1:
                    return (
                        400,
                        {},
                        json.dumps(
                            {
                                "code": -1021,
                                "msg": "Timestamp for this request was 1000ms ahead of the server's time.",
                            }
                        ),
                    )
                if _market == "futures":
                    return (
                        200,
                        {},
                        json.dumps(
                            {
                                "totalWalletBalance": "2500.0",
                                "totalMarginBalance": "2520.0",
                                "availableBalance": "2400.0",
                                "canTrade": True,
                            }
                        ),
                    )
                return (
                    200,
                    {},
                    json.dumps(
                        {
                            "canTrade": True,
                            "balances": [{"asset": "USDT", "free": "1200.0", "locked": "50.0"}],
                        }
                    ),
                )

            conn = BinanceConnector(
                api_key="rel-key",
                api_secret=api_secret,
                market=market,  # type: ignore[arg-type]
                testnet=testnet,
                transport=fake_transport,
                clock=lambda: local_sec,
            )

            snap = conn.get_account_snapshot()
            self.assertGreater(snap.balance, 0.0)
            self.assertEqual(conn._time_offset_ms, drift_ms)
            self.assertEqual(len(calls), 3)
            self.assertEqual(calls[1][1], f"{expected_base}{expected_time_path}")

            retry_query = urllib.parse.urlparse(calls[2][1]).query
            query_no_sig, sig = retry_query.rsplit("&signature=", 1)
            self.assertIn(f"timestamp={server_ms}", query_no_sig)
            self.assertEqual(sig, sign_binance_query(query_no_sig, api_secret))

    def test_persistent_minus_1021_retries_at_most_once(self) -> None:
        calls: list[str] = []

        def persistent_1021(
            method: str, url: str, headers: dict[str, str], timeout: float
        ) -> tuple[int, dict[str, str], str]:
            calls.append(url)
            if url.endswith("/fapi/v1/time"):
                return 200, {}, json.dumps({"serverTime": 1700009999000})
            return (
                400,
                {},
                json.dumps({"code": -1021, "msg": "Timestamp outside recvWindow"}),
            )

        conn = BinanceConnector(
            api_key="k",
            api_secret="s",
            market="futures",
            testnet=True,
            transport=persistent_1021,
            clock=lambda: 1700009990.0,
        )

        with self.assertRaises(CanonicalBrokerError) as ctx:
            conn.get_account_snapshot()
        self.assertEqual(ctx.exception.extra.get("binanceCode"), -1021)
        # Attempt 1 (-1021) -> /fapi/v1/time -> Attempt 2 (-1021) -> raise
        self.assertEqual(len(calls), 3)

    def test_post_order_timeout_raises_order_unknown_without_blind_retry(self) -> None:
        for exc_cls in (TimeoutError, socket.timeout):
            calls: list[tuple[str, str]] = []

            def timeout_transport(
                method: str,
                url: str,
                headers: dict[str, str],
                timeout: float,
                _exc_cls: type[Exception] = exc_cls,
                _calls: list[tuple[str, str]] = calls,
            ) -> tuple[int, dict[str, str], str]:
                _calls.append((method, url))
                raise _exc_cls("read timed out")

            conn = BinanceConnector(
                api_key="k-order",
                api_secret="s-order",
                market="futures",
                testnet=True,
                transport=timeout_transport,
                clock=lambda: 1700010000.0,
            )

            with self.assertRaises(OrderUnknownError):
                conn.place_order(
                    OrderRequest(
                        client_order_id="cid-no-blind-retry",
                        symbol="BTCUSDT",
                        side="BUY",
                        order_type="MARKET",
                        quantity=0.01,
                        expected_trade_mode="DEMO",
                    )
                )

            # CRITICAL: POST /order MUST NEVER be retried blindly on ambiguous timeout.
            self.assertEqual(len(calls), 1)
            self.assertEqual(calls[0][0], "POST")
            self.assertIn("/fapi/v1/order", calls[0][1])

    def test_sync_time_method_thread_safe_concurrent_calls(self) -> None:
        conn = BinanceConnector(
            api_key="k",
            api_secret="s",
            market="spot",
            testnet=True,
            transport=lambda m, u, h, t: (
                200,
                {},
                json.dumps({"serverTime": 1700020006000}),
            ),
            clock=lambda: 1700020000.0,
        )
        results: list[int] = []
        lock = threading.Lock()

        def worker() -> None:
            off = conn.sync_time()
            with lock:
                results.append(off)

        threads = [threading.Thread(target=worker) for _ in range(12)]
        for t in threads:
            t.start()
        for t in threads:
            t.join(timeout=5.0)
        self.assertEqual(len(results), 12)
        self.assertTrue(all(v == 6000 for v in results))
        self.assertEqual(conn._time_offset_ms, 6000)


class TestDnseLightSpeedOpenApi(unittest.TestCase):
    def test_constants_and_lightspeed_signature_headers(self) -> None:
        self.assertEqual(VN_DNSE_LIGHTSPEED_URL, "https://openapi.dnse.com.vn")
        self.assertEqual(VN_DNSE_BASE_URL, "https://services.entrade.com.vn")

        api_key = "dnse-openapi-key-001"
        api_secret = "dnse-openapi-secret-999"
        ts = 1700030000.0
        expected_date = email.utils.formatdate(timeval=ts, usegmt=True)
        path = "/accounts"

        headers = build_dnse_lightspeed_headers(
            "GET",
            path,
            api_key,
            api_secret,
            timestamp=ts,
        )
        expected_signing = f"(request-target): get {path}\ndate: {expected_date}"
        expected_sig = base64.b64encode(
            hmac.new(
                api_secret.encode("utf-8"),
                expected_signing.encode("utf-8"),
                hashlib.sha256,
            ).digest()
        ).decode("ascii")
        expected_auth = (
            f'Signature keyId="{api_key}",'
            f'algorithm="hmac-sha256",'
            f'headers="(request-target) date",'
            f'signature="{expected_sig}"'
        )

        self.assertEqual(headers["X-API-Key"], api_key)
        self.assertEqual(headers["Date"], expected_date)
        self.assertEqual(headers["Authorization"], expected_auth)
        self.assertEqual(headers["X-Signature"], expected_auth)

        # Optional include_x_signature=False still emits standard Authorization header.
        strict_headers = build_dnse_lightspeed_headers(
            "GET",
            path,
            api_key,
            api_secret,
            timestamp=ts,
            include_x_signature=False,
        )
        self.assertEqual(strict_headers["Authorization"], expected_auth)
        self.assertNotIn("X-Signature", strict_headers)

    def test_list_accounts_normalizes_dnse_lightspeed_payload(self) -> None:
        captured: list[dict[str, Any]] = []
        ts = 1700031000.0

        def fake_transport(
            method: str,
            url: str,
            headers: dict[str, str],
            body: str | None,
            timeout: float,
        ) -> tuple[int, dict[str, str], str]:
            captured.append({"method": method, "url": url, "headers": headers})
            return (
                200,
                {},
                json.dumps(
                    {
                        "accounts": [
                            {
                                "id": "0001001",
                                "accountNo": "0001001",
                                "accountType": "NORMAL",
                                "investorName": "Nguyen Van A",
                                "currency": "VND",
                                "custodyCode": "064C123456",
                            },
                            {
                                "id": "0001002",
                                "accountTypeName": "MARGIN",
                                "accountName": "Nguyen Van A Margin",
                                "custodyId": "064C123456",
                            },
                        ]
                    }
                ),
            )

        conn = VnStockConnector(
            provider_id="vn-dnse",
            account_id="0001001",
            api_key="ls-key",
            api_secret="ls-secret",
            auth_mode="dnse_lightspeed",
            base_url=VN_DNSE_LIGHTSPEED_URL,
            transport=fake_transport,
            clock=lambda: ts,
        )

        accounts = conn.list_accounts()
        self.assertEqual(len(accounts), 2)
        self.assertEqual(accounts[0]["accountNo"], "0001001")
        self.assertEqual(accounts[0]["id"], "0001001")
        self.assertEqual(accounts[0]["accountType"], "NORMAL")
        self.assertEqual(accounts[0]["investorName"], "Nguyen Van A")
        self.assertEqual(accounts[0]["currency"], "VND")
        self.assertEqual(accounts[0]["custodyCode"], "064C123456")

        self.assertEqual(accounts[1]["accountNo"], "0001002")
        self.assertEqual(accounts[1]["accountType"], "MARGIN")
        self.assertEqual(accounts[1]["investorName"], "Nguyen Van A Margin")
        self.assertEqual(accounts[1]["custodyCode"], "064C123456")

        self.assertEqual(len(captured), 1)
        self.assertEqual(captured[0]["method"], "GET")
        self.assertEqual(captured[0]["url"], f"{VN_DNSE_LIGHTSPEED_URL}/accounts")
        self.assertEqual(captured[0]["headers"]["x-api-key"], "ls-key")
        self.assertIn("date", captured[0]["headers"])
        self.assertNotIn("Authorization", captured[0]["headers"])
        self.assertTrue(
            captured[0]["headers"]["X-Signature"].startswith('Signature keyId="ls-key"')
        )
        self.assertIn('nonce="', captured[0]["headers"]["X-Signature"])

    def test_get_account_snapshot_and_positions_dnse_lightspeed_shapes(self) -> None:
        def fake_transport(
            method: str,
            url: str,
            headers: dict[str, str],
            body: str | None,
            timeout: float,
        ) -> tuple[int, dict[str, str], str]:
            if "balances" in url:
                return (
                    200,
                    {},
                    json.dumps(
                        {
                            "subAccounts": [
                                {
                                    "accountNo": "000999",
                                    "cashBalance": 10_000_000,
                                    "availableCash": 10_000_000,
                                    "totalAsset": 10_000_000,
                                },
                                {
                                    "accountNo": "000888",
                                    "cashBalance": 150_000_000,
                                    "availableCash": 120_000_000,
                                    "totalAsset": 285_000_000,
                                    "marginUsed": 30_000_000,
                                    "unrealizedProfit": 15_000_000,
                                    "currency": "VND",
                                },
                            ]
                        }
                    ),
                )
            if "positions" in url or "deals" in url:
                return (
                    200,
                    {},
                    json.dumps(
                        {
                            "data": {
                                "securities": [
                                    {
                                        "id": "sec-hpg-1",
                                        "symbol": "hpg",
                                        "sellableQuantity": 500,
                                        "avgPrice": 27_500,
                                        "marketPrice": 29_000,
                                        "unrealizedProfit": 750_000,
                                    },
                                    {
                                        "id": "sec-zero",
                                        "symbol": "FPT",
                                        "sellableQuantity": 0,
                                        "avgPrice": 120_000,
                                        "marketPrice": 125_000,
                                    },
                                    {
                                        "dealId": "sec-vn30f-1",
                                        "symbol": "VN30F1M",
                                        "side": "SHORT",
                                        "quantity": 2,
                                        "costPrice": 1310.5,
                                        "marketPrice": 1305.0,
                                        "pnl": 1_100_000,
                                    },
                                ]
                            }
                        }
                    ),
                )
            return 200, {}, json.dumps({})

        conn = VnStockConnector(
            provider_id="vn-dnse",
            account_id="000888",
            api_key="ls-key",
            api_secret="ls-secret",
            auth_mode="dnse_lightspeed",
            base_url=VN_DNSE_LIGHTSPEED_URL,
            transport=fake_transport,
            clock=lambda: datetime(2026, 6, 15, 10, 0, tzinfo=VN_TZ),
        )

        snap = conn.get_account_snapshot()
        self.assertEqual(snap.account_id, "000888")
        self.assertEqual(snap.balance, 150_000_000.0)
        self.assertEqual(snap.equity, 285_000_000.0)
        self.assertEqual(snap.margin, 30_000_000.0)
        self.assertEqual(snap.free_margin, 120_000_000.0)
        self.assertEqual(snap.unrealized_pnl, 15_000_000.0)
        self.assertEqual(snap.currency, "VND")

        positions = conn.get_positions()
        self.assertEqual(len(positions), 2)
        hpg = positions[0]
        self.assertEqual(hpg.position_id, "sec-hpg-1")
        self.assertEqual(hpg.symbol, "HPG")
        self.assertEqual(hpg.side, "LONG")
        self.assertEqual(hpg.quantity, 500.0)
        self.assertEqual(hpg.entry_price, 27_500.0)
        self.assertEqual(hpg.current_price, 29_000.0)
        self.assertEqual(hpg.unrealized_pnl, 750_000.0)

        vn30 = positions[1]
        self.assertEqual(vn30.position_id, "sec-vn30f-1")
        self.assertEqual(vn30.symbol, "VN30F1M")
        self.assertEqual(vn30.side, "SHORT")
        self.assertEqual(vn30.quantity, 2.0)
        self.assertEqual(vn30.entry_price, 1310.5)
        self.assertEqual(vn30.current_price, 1305.0)
        self.assertEqual(vn30.unrealized_pnl, 1_100_000.0)


if __name__ == "__main__":
    unittest.main()
