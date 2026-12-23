"""Unit tests for BinanceConnector, VnStockConnector, and PortfolioAggregator."""

from __future__ import annotations

import base64
import email.utils
import hashlib
import hmac
import json
import os
import tempfile
import unittest
import urllib.parse
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from unittest.mock import patch

from BE import user_sync
from zonetrading_sdk.capabilities import (
    BINANCE_FUTURES_CAPABILITIES,
    MT5_CAPABILITIES,
    PAPER_CAPABILITIES,
    VN_STOCK_CAPABILITIES,
    ExecutionCapabilities,
)
from zonetrading_sdk.connectors.base import BrokerConnector
from zonetrading_sdk.connectors.binance import (
    BINANCE_FUTURES_LIVE_URL,
    BINANCE_FUTURES_TESTNET_URL,
    BINANCE_SPOT_LIVE_URL,
    BINANCE_SPOT_TESTNET_URL,
    BinanceConnector,
    sign_binance_query,
)
from zonetrading_sdk.connectors.vn_stock import (
    VN_TZ,
    VnStockConnector,
    build_dnse_lightspeed_headers,
    is_vn_derivative,
    is_vn_trading_session,
)
from zonetrading_sdk.errors import (
    AuthExpiredError,
    BrokerUnavailableError,
    CapabilityUnsupportedError,
    InsufficientMarginError,
    InvalidQuantityError,
    MarketClosedError,
    OrderNotFoundError,
    OrderUnknownError,
    RateLimitedError,
)
from zonetrading_sdk.execution.registry import ConnectorRegistry
from zonetrading_sdk.models import (
    AccountSnapshot,
    CanonicalOrder,
    CanonicalPosition,
    ExecutionReceipt,
    OrderModifyRequest,
    OrderRequest,
    SymbolSpec,
)
from zonetrading_sdk.portfolio import (
    PortfolioAggregator,
    default_fx_rate,
    normalize_underlying,
)


class _StubConnector:
    """Minimal BrokerConnector stub for PortfolioAggregator tests."""

    def __init__(
        self,
        *,
        provider_id: str,
        account_id: str,
        label: str,
        snapshot: AccountSnapshot | None = None,
        positions: list[CanonicalPosition] | None = None,
        error: Exception | None = None,
        caps: ExecutionCapabilities = PAPER_CAPABILITIES,
    ) -> None:
        self.provider_id = provider_id
        self.account_id = account_id
        self.label = label
        self._snapshot = snapshot
        self._positions = positions or []
        self._error = error
        self._caps = caps

    def capabilities(self) -> ExecutionCapabilities:
        return self._caps

    def connect(self) -> None:
        return None

    def disconnect(self) -> None:
        return None

    def health(self) -> dict[str, Any]:
        return {"ok": self._error is None, "providerId": self.provider_id}

    def get_account_snapshot(self) -> AccountSnapshot:
        if self._error is not None:
            raise self._error
        assert self._snapshot is not None
        return self._snapshot

    def get_positions(self) -> list[CanonicalPosition]:
        if self._error is not None:
            raise self._error
        return list(self._positions)

    def get_open_orders(self) -> list[CanonicalOrder]:
        return []

    def get_symbol_spec(self, symbol: str) -> SymbolSpec:
        return SymbolSpec(symbol=symbol, min_qty=0.01, qty_step=0.01, max_qty=100.0, tick_size=0.01, contract_size=1.0)

    def place_order(self, req: OrderRequest) -> ExecutionReceipt:
        raise NotImplementedError

    def modify_order(self, order_id: str, mod: OrderModifyRequest) -> ExecutionReceipt:
        raise NotImplementedError

    def cancel_order(self, order_id: str) -> ExecutionReceipt:
        raise NotImplementedError

    def close_position(self, position_id: str, quantity: float | None = None) -> ExecutionReceipt:
        raise NotImplementedError

    def reconcile_order(self, client_order_id: str, symbol: str | None = None) -> ExecutionReceipt | None:
        return None


class TestBinanceConnector(unittest.TestCase):
    def test_protocol_and_urls_and_trade_mode(self) -> None:
        fut_test = BinanceConnector(api_key="k", api_secret="s", market="futures", testnet=True)
        fut_live = BinanceConnector(api_key="k", api_secret="s", market="futures", testnet=False)
        spot_test = BinanceConnector(api_key="k", api_secret="s", market="spot", testnet=True)
        spot_live = BinanceConnector(api_key="k", api_secret="s", market="spot", testnet=False)

        self.assertIsInstance(fut_test, BrokerConnector)
        self.assertEqual(fut_test.provider_id, "binance-futures")
        self.assertEqual(fut_test.base_url, BINANCE_FUTURES_TESTNET_URL)
        self.assertEqual(fut_test.trade_mode, "DEMO")
        self.assertEqual(fut_test.capabilities(), BINANCE_FUTURES_CAPABILITIES)

        self.assertEqual(fut_live.base_url, BINANCE_FUTURES_LIVE_URL)
        self.assertEqual(fut_live.trade_mode, "REAL")

        self.assertEqual(spot_test.provider_id, "binance")
        self.assertEqual(spot_test.base_url, BINANCE_SPOT_TESTNET_URL)
        self.assertEqual(spot_test.trade_mode, "DEMO")
        self.assertFalse(spot_test.capabilities().supports_short)

        self.assertEqual(spot_live.base_url, BINANCE_SPOT_LIVE_URL)
        self.assertEqual(spot_live.trade_mode, "REAL")

    def test_exact_hmac_sha256_signature_and_headers(self) -> None:
        captured: list[tuple[str, str, dict[str, str], float]] = []
        api_key = "test-api-key-12345"
        api_secret = "super-secret-value-98765"

        def fake_transport(
            method: str, url: str, headers: dict[str, str], timeout: float
        ) -> tuple[int, dict[str, str], str]:
            captured.append((method, url, headers, timeout))
            return (
                200,
                {},
                json.dumps(
                    {
                        "orderId": 42001,
                        "clientOrderId": "cid-hmac-1",
                        "symbol": "BTCUSDT",
                        "status": "FILLED",
                        "executedQty": "0.05",
                        "avgPrice": "68000.5",
                    }
                ),
            )

        conn = BinanceConnector(
            api_key=api_key,
            api_secret=api_secret,
            market="futures",
            testnet=True,
            transport=fake_transport,
            clock=lambda: 1700000000.0,
        )

        receipt = conn.place_order(
            OrderRequest(
                client_order_id="cid-hmac-1",
                symbol="BTCUSDT",
                side="BUY",
                order_type="MARKET",
                quantity=0.05,
                expected_trade_mode="DEMO",
            )
        )

        self.assertEqual(receipt.broker_order_id, "42001")
        self.assertEqual(receipt.client_order_id, "cid-hmac-1")
        self.assertEqual(receipt.status, "FILLED")
        self.assertAlmostEqual(receipt.filled_qty, 0.05)
        self.assertAlmostEqual(receipt.avg_fill_price, 68000.5)

        self.assertEqual(len(captured), 1)
        method, url, headers, _ = captured[0]
        self.assertEqual(method, "POST")
        self.assertTrue(url.startswith(f"{BINANCE_FUTURES_TESTNET_URL}/fapi/v1/order?"))
        self.assertEqual(headers["X-MBX-APIKEY"], api_key)

        parsed = urllib.parse.urlparse(url)
        raw_query = parsed.query
        query_without_sig, sig_part = raw_query.rsplit("&signature=", 1)
        expected_sig = hmac.new(
            api_secret.encode("utf-8"),
            query_without_sig.encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
        self.assertEqual(sig_part, expected_sig)
        self.assertEqual(sig_part, sign_binance_query(query_without_sig, api_secret))
        self.assertIn("newClientOrderId=cid-hmac-1", query_without_sig)
        self.assertIn("timestamp=1700000000000", query_without_sig)

    def test_hedge_mode_cancel_and_reconcile_order(self) -> None:
        calls: list[tuple[str, str]] = []

        def fake_transport(
            method: str, url: str, headers: dict[str, str], timeout: float
        ) -> tuple[int, dict[str, str], str]:
            calls.append((method, url))
            if method == "POST":
                return (
                    200,
                    {},
                    json.dumps(
                        {
                            "orderId": 99001,
                            "clientOrderId": "cid-hedge-1",
                            "symbol": "ETHUSDT",
                            "status": "NEW",
                            "executedQty": "0",
                            "price": "3500",
                        }
                    ),
                )
            if method == "GET":
                if "origClientOrderId=cid-missing" in url:
                    return (
                        400,
                        {},
                        json.dumps({"code": -2013, "msg": "Order does not exist."}),
                    )
                return (
                    200,
                    {},
                    json.dumps(
                        {
                            "orderId": 99001,
                            "clientOrderId": "cid-hedge-1",
                            "symbol": "ETHUSDT",
                            "status": "PARTIALLY_FILLED",
                            "executedQty": "0.5",
                            "avgPrice": "3500.0",
                        }
                    ),
                )
            if method == "DELETE":
                return (
                    200,
                    {},
                    json.dumps(
                        {
                            "orderId": 99001,
                            "clientOrderId": "cid-hedge-1",
                            "symbol": "ETHUSDT",
                            "status": "CANCELED",
                            "executedQty": "0.5",
                            "avgPrice": "3500.0",
                        }
                    ),
                )
            raise AssertionError(f"Unexpected call: {method} {url}")

        conn = BinanceConnector(
            api_key="k",
            api_secret="s",
            market="futures",
            testnet=True,
            hedge_mode=True,
            transport=fake_transport,
            clock=lambda: 1700000100.0,
        )

        placed = conn.place_order(
            OrderRequest(
                client_order_id="cid-hedge-1",
                symbol="ETHUSDT",
                side="SELL",
                order_type="LIMIT",
                quantity=1.0,
                price=3500.0,
                expected_trade_mode="DEMO",
            )
        )
        self.assertEqual(placed.status, "OPEN")
        self.assertIn("positionSide=SHORT", calls[0][1])

        reconciled = conn.reconcile_order("cid-hedge-1", symbol="ETHUSDT")
        self.assertIsNotNone(reconciled)
        assert reconciled is not None
        self.assertEqual(reconciled.status, "PARTIAL")
        self.assertIn("origClientOrderId=cid-hedge-1", calls[1][1])

        missing = conn.reconcile_order("cid-missing", symbol="ETHUSDT")
        self.assertIsNone(missing)

        cancelled = conn.cancel_order("99001")
        self.assertEqual(cancelled.status, "CANCELLED")
        self.assertEqual(calls[3][0], "DELETE")
        self.assertIn("orderId=99001", calls[3][1])

    def test_error_code_mapping_and_timeout(self) -> None:
        cases = [
            (400, {"code": -2019, "msg": "Margin is insufficient."}, {}, InsufficientMarginError),
            (400, {"code": -1013, "msg": "Filter failure: LOT_SIZE"}, {}, InvalidQuantityError),
            (400, {"code": -1111, "msg": "Precision is over the maximum"}, {}, InvalidQuantityError),
            (400, {"code": -4003, "msg": "Quantity less than zero"}, {}, InvalidQuantityError),
            (429, {"code": -1003, "msg": "Too many requests"}, {"Retry-After": "7"}, RateLimitedError),
            (401, {"code": -2015, "msg": "Invalid API-key, IP, or permissions"}, {}, AuthExpiredError),
            (400, {"code": -2011, "msg": "Unknown order sent."}, {}, OrderNotFoundError),
        ]

        for status_code, payload, headers, expected_exc in cases:
            def transport(
                _m: str, _u: str, _h: dict[str, str], _t: float,
                sc: int = status_code, pl: dict[str, Any] = payload, hd: dict[str, str] = headers,
            ) -> tuple[int, dict[str, str], str]:
                return sc, hd, json.dumps(pl)

            conn = BinanceConnector(
                api_key="k",
                api_secret="s",
                transport=transport,
                clock=lambda: 1700000000.0,
            )
            with self.assertRaises(expected_exc) as ctx:
                conn.place_order(
                    OrderRequest(
                        client_order_id="cid-err",
                        symbol="BTCUSDT",
                        side="BUY",
                        quantity=0.01,
                    )
                )
            if expected_exc is RateLimitedError:
                self.assertEqual(ctx.exception.retry_after, 7.0)

        # Timeout during place_order -> OrderUnknownError
        def timeout_transport(
            _m: str, _u: str, _h: dict[str, str], _t: float
        ) -> tuple[int, dict[str, str], str]:
            raise TimeoutError("timed out")

        conn_timeout = BinanceConnector(
            api_key="k",
            api_secret="s",
            transport=timeout_transport,
            clock=lambda: 1700000000.0,
        )
        with self.assertRaises(OrderUnknownError):
            conn_timeout.place_order(
                OrderRequest(
                    client_order_id="cid-timeout",
                    symbol="BTCUSDT",
                    side="BUY",
                    quantity=0.01,
                )
            )

    def test_secret_redaction_in_repr_health_and_errors(self) -> None:
        api_key = "MY_LIVE_KEY_ABCDEF"
        api_secret = "MY_TOP_SECRET_999999"

        def leaky_transport(
            _m: str, _u: str, _h: dict[str, str], _t: float
        ) -> tuple[int, dict[str, str], str]:
            return (
                401,
                {},
                json.dumps(
                    {
                        "code": -2015,
                        "msg": f"Rejected key={api_key} secret={api_secret}",
                    }
                ),
            )

        conn = BinanceConnector(
            api_key=api_key,
            api_secret=api_secret,
            transport=leaky_transport,
            clock=lambda: 1700000000.0,
        )

        self.assertNotIn(api_key, repr(conn))
        self.assertNotIn(api_secret, repr(conn))
        health_json = json.dumps(conn.health())
        self.assertNotIn(api_key, health_json)
        self.assertNotIn(api_secret, health_json)

        with self.assertRaises(AuthExpiredError) as ctx:
            conn.get_account_snapshot()
        self.assertNotIn(api_key, str(ctx.exception))
        self.assertNotIn(api_secret, str(ctx.exception))
        self.assertIn("[REDACTED]", str(ctx.exception))

    def test_auto_time_sync_on_minus_1021_and_retry_succeeds(self) -> None:
        for market, expected_time_path in (("futures", "/fapi/v1/time"), ("spot", "/api/v3/time")):
            calls: list[tuple[str, str]] = []
            local_sec = 1700000000.0
            server_time_ms = 1700000008000  # +8000ms drift
            api_secret = "sync-secret-key"

            def fake_transport(
                method: str,
                url: str,
                headers: dict[str, str],
                timeout: float,
                *,
                _calls: list[tuple[str, str]] = calls,
                _time_path: str = expected_time_path,
                _market: str = market,
            ) -> tuple[int, dict[str, str], str]:
                _calls.append((method, url))
                if url.endswith(_time_path):
                    return 200, {}, json.dumps({"serverTime": server_time_ms})
                if len(_calls) == 1:
                    return (
                        400,
                        {},
                        json.dumps(
                            {
                                "code": -1021,
                                "msg": "Timestamp for this request is outside of the recvWindow.",
                            }
                        ),
                    )
                if _market == "futures":
                    return (
                        200,
                        {},
                        json.dumps(
                            {
                                "totalWalletBalance": "1000.0",
                                "totalMarginBalance": "1010.0",
                                "availableBalance": "900.0",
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
                            "balances": [{"asset": "USDT", "free": "500.0", "locked": "0.0"}],
                        }
                    ),
                )

            conn = BinanceConnector(
                api_key="sync-key",
                api_secret=api_secret,
                market=market,  # type: ignore[arg-type]
                testnet=True,
                transport=fake_transport,
                clock=lambda: local_sec,
            )

            snap = conn.get_account_snapshot()
            self.assertGreater(snap.balance, 0.0)
            self.assertEqual(conn._time_offset_ms, 8000)

            # 1st signed call (-1021) -> GET server time -> 2nd signed call (synced)
            self.assertEqual(len(calls), 3)
            self.assertTrue(calls[1][1].endswith(expected_time_path))

            retry_query = urllib.parse.urlparse(calls[2][1]).query
            query_without_sig, sig_part = retry_query.rsplit("&signature=", 1)
            self.assertIn(f"timestamp={server_time_ms}", query_without_sig)
            self.assertEqual(sig_part, sign_binance_query(query_without_sig, api_secret))


class TestVnStockConnector(unittest.TestCase):
    def _make_connector(
        self,
        *,
        now_vn: datetime,
        positions: list[dict[str, Any]] | None = None,
        symbol_specs: dict[str, SymbolSpec] | None = None,
        captured: list[dict[str, Any]] | None = None,
        provider_id: str = "vn-dnse",
    ) -> VnStockConnector:
        def fake_transport(
            method: str,
            url: str,
            headers: dict[str, str],
            body: str | None,
            timeout: float,
        ) -> tuple[int, dict[str, str], str]:
            if captured is not None:
                captured.append(
                    {
                        "method": method,
                        "url": url,
                        "headers": headers,
                        "body": json.loads(body) if body else None,
                    }
                )
            if "deals" in url or "stockPosition" in url:
                return 200, {}, json.dumps({"deals": positions or []})
            if "account-balances" in url or "stockAccountBalance" in url:
                return (
                    200,
                    {},
                    json.dumps(
                        {
                            "totalCash": 500_000_000,
                            "netAssetValue": 525_000_000,
                            "purchasingPower": 500_000_000,
                            "currency": "VND",
                        }
                    ),
                )
            if method == "POST":
                req_data = json.loads(body or "{}")
                return (
                    200,
                    {},
                    json.dumps(
                        {
                            "id": "vn-ord-101",
                            "clientOrderId": req_data.get("clientOrderId", ""),
                            "orderStatus": "OPEN",
                            "filledQuantity": 0,
                            "price": req_data.get("price", 0),
                        }
                    ),
                )
            return 200, {}, json.dumps({})

        return VnStockConnector(
            provider_id=provider_id,  # type: ignore[arg-type]
            account_id="000123456",
            access_token="vn-access-token",
            trading_token="vn-trading-token",
            symbol_specs=symbol_specs,
            transport=fake_transport,
            clock=lambda: now_vn,
        )

    def test_protocol_and_helpers(self) -> None:
        morning = datetime(2026, 6, 15, 9, 30, tzinfo=VN_TZ)  # Monday
        conn = self._make_connector(now_vn=morning)
        self.assertIsInstance(conn, BrokerConnector)
        self.assertEqual(conn.capabilities(), VN_STOCK_CAPABILITIES)
        self.assertFalse(is_vn_derivative("HPG"))
        self.assertTrue(is_vn_derivative("VN30F1M"))
        self.assertTrue(is_vn_trading_session(morning))
        self.assertTrue(is_vn_trading_session(datetime(2026, 6, 15, 14, 0, tzinfo=VN_TZ)))
        self.assertFalse(is_vn_trading_session(datetime(2026, 6, 15, 12, 0, tzinfo=VN_TZ)))
        self.assertFalse(is_vn_trading_session(datetime(2026, 6, 15, 15, 0, tzinfo=VN_TZ)))
        self.assertFalse(is_vn_trading_session(datetime(2026, 6, 13, 10, 0, tzinfo=VN_TZ)))  # Saturday

    def test_short_blocked_on_stock_hpg_and_allowed_when_closing_long(self) -> None:
        in_session = datetime(2026, 6, 15, 10, 0, tzinfo=VN_TZ)
        conn_no_pos = self._make_connector(now_vn=in_session, positions=[])
        with self.assertRaises(CapabilityUnsupportedError):
            conn_no_pos.place_order(
                OrderRequest(
                    client_order_id="vn-short-hpg",
                    symbol="HPG",
                    side="SELL",
                    order_type="LIMIT",
                    quantity=100,
                    price=28_500,
                    expected_trade_mode="REAL",
                )
            )

        # Selling existing LONG position succeeds.
        conn_with_long = self._make_connector(
            now_vn=in_session,
            positions=[{"id": "deal-1", "symbol": "HPG", "side": "LONG", "openQuantity": 200}],
        )
        receipt = conn_with_long.place_order(
            OrderRequest(
                client_order_id="vn-close-hpg",
                symbol="HPG",
                side="SELL",
                order_type="LIMIT",
                quantity=100,
                price=28_500,
                expected_trade_mode="REAL",
            )
        )
        self.assertEqual(receipt.broker_order_id, "vn-ord-101")
        self.assertEqual(receipt.status, "OPEN")

    def test_lot_100_and_price_band_enforced(self) -> None:
        in_session = datetime(2026, 6, 15, 13, 30, tzinfo=VN_TZ)
        hpg_spec = SymbolSpec(
            symbol="HPG",
            min_qty=100.0,
            qty_step=100.0,
            max_qty=500_000.0,
            tick_size=50.0,
            contract_size=1.0,
            quote_currency="VND",
            price_band_low=26_000.0,
            price_band_high=30_000.0,
        )
        conn = self._make_connector(now_vn=in_session, symbol_specs={"HPG": hpg_spec})

        # Invalid lot sizes (not multiples of 100)
        for bad_qty in (50, 150):
            with self.assertRaises(InvalidQuantityError):
                conn.place_order(
                    OrderRequest(
                        client_order_id=f"vn-bad-lot-{bad_qty}",
                        symbol="HPG",
                        side="BUY",
                        order_type="LIMIT",
                        quantity=bad_qty,
                        price=28_000,
                        expected_trade_mode="REAL",
                    )
                )

        # Below floor price
        with self.assertRaises(InvalidQuantityError):
            conn.place_order(
                OrderRequest(
                    client_order_id="vn-below-floor",
                    symbol="HPG",
                    side="BUY",
                    order_type="LIMIT",
                    quantity=100,
                    price=25_900,
                    expected_trade_mode="REAL",
                )
            )

        # Above ceiling price
        with self.assertRaises(InvalidQuantityError):
            conn.place_order(
                OrderRequest(
                    client_order_id="vn-above-ceil",
                    symbol="HPG",
                    side="BUY",
                    order_type="LIMIT",
                    quantity=100,
                    price=30_100,
                    expected_trade_mode="REAL",
                )
            )

        # Valid lot-100 within price band succeeds
        ok = conn.place_order(
            OrderRequest(
                client_order_id="vn-ok-hpg",
                symbol="HPG",
                side="BUY",
                order_type="LIMIT",
                quantity=200,
                price=28_500,
                expected_trade_mode="REAL",
            )
        )
        self.assertEqual(ok.broker_order_id, "vn-ord-101")

    def test_session_hours_enforced_and_vn30f1m_short_allowed(self) -> None:
        # Outside session hours (lunch break 12:15 ICT)
        lunch = datetime(2026, 6, 15, 12, 15, tzinfo=VN_TZ)
        conn_closed = self._make_connector(now_vn=lunch)
        with self.assertRaises(MarketClosedError):
            conn_closed.place_order(
                OrderRequest(
                    client_order_id="vn-lunch",
                    symbol="HPG",
                    side="BUY",
                    order_type="LIMIT",
                    quantity=100,
                    price=28_000,
                    expected_trade_mode="REAL",
                )
            )

        # Inside session hours: VN30F1M allows Short with qty_step=1
        afternoon = datetime(2026, 6, 15, 14, 15, tzinfo=VN_TZ)
        captured: list[dict[str, Any]] = []
        conn_deriv = self._make_connector(now_vn=afternoon, positions=[], captured=captured)
        receipt = conn_deriv.place_order(
            OrderRequest(
                client_order_id="vn-short-vn30f",
                symbol="VN30F1M",
                side="SELL",
                order_type="LIMIT",
                quantity=1,
                price=1285.5,
                expected_trade_mode="REAL",
            )
        )
        self.assertEqual(receipt.broker_order_id, "vn-ord-101")
        self.assertEqual(captured[-1]["body"]["symbol"], "VN30F1M")
        self.assertEqual(captured[-1]["body"]["side"], "NS")
        self.assertEqual(captured[-1]["body"]["quantity"], 1)
        self.assertEqual(captured[-1]["body"]["market"], "DERIVATIVES")

    def test_dnse_lightspeed_signing_headers_and_secret_redaction(self) -> None:
        api_key = "dnse-ls-key-12345"
        api_secret = "dnse-ls-secret-98765"
        ts = 1700000000.0
        expected_date = email.utils.formatdate(timeval=ts, usegmt=True)
        path = "/order-service/account-balances/000123456"

        hdrs = build_dnse_lightspeed_headers(
            "GET",
            path,
            api_key,
            api_secret,
            timestamp=ts,
        )
        self.assertEqual(hdrs["X-API-Key"], api_key)
        self.assertEqual(hdrs["Date"], expected_date)
        self.assertTrue(hdrs["Date"].endswith("GMT"))
        self.assertEqual(hdrs["Accept"], "application/json")
        self.assertEqual(hdrs["User-Agent"], "ZoneTrading")

        expected_signing = f"(request-target): get {path}\ndate: {expected_date}"
        expected_sig_b64 = base64.b64encode(
            hmac.new(
                api_secret.encode("utf-8"),
                expected_signing.encode("utf-8"),
                hashlib.sha256,
            ).digest()
        ).decode("ascii")
        expected_x_sig = (
            f'Signature keyId="{api_key}",'
            f'algorithm="hmac-sha256",'
            f'headers="(request-target) date",'
            f'signature="{expected_sig_b64}"'
        )
        self.assertEqual(hdrs["X-Signature"], expected_x_sig)

        # Verify VnStockConnector(auth_mode="dnse_lightspeed") sends exact signed headers.
        captured_req: list[dict[str, Any]] = []

        def ok_transport(
            method: str,
            url: str,
            headers: dict[str, str],
            body: str | None,
            timeout: float,
        ) -> tuple[int, dict[str, str], str]:
            captured_req.append({"method": method, "url": url, "headers": headers})
            return (
                200,
                {},
                json.dumps(
                    {
                        "totalCash": 100_000_000,
                        "netAssetValue": 100_000_000,
                        "purchasingPower": 100_000_000,
                        "currency": "VND",
                    }
                ),
            )

        conn = VnStockConnector(
            provider_id="vn-dnse",
            account_id="000123456",
            api_key=api_key,
            api_secret=api_secret,
            auth_mode="dnse_lightspeed",
            transport=ok_transport,
            clock=lambda: ts,
        )
        self.assertEqual(conn.auth_mode, "dnse_lightspeed")
        snap = conn.get_account_snapshot()
        self.assertEqual(snap.balance, 100_000_000.0)
        self.assertEqual(len(captured_req), 1)
        sent_headers = captured_req[0]["headers"]
        self.assertEqual(sent_headers["X-API-Key"], api_key)
        self.assertEqual(sent_headers["Date"], expected_date)
        self.assertEqual(sent_headers["X-Signature"], expected_x_sig)
        self.assertNotIn("Authorization", sent_headers)

        # Verify repr, health, and errors never leak api_key or api_secret.
        self.assertNotIn(api_key, repr(conn))
        self.assertNotIn(api_secret, repr(conn))
        health_json = json.dumps(conn.health())
        self.assertNotIn(api_key, health_json)
        self.assertNotIn(api_secret, health_json)

        def leaky_transport(
            method: str,
            url: str,
            headers: dict[str, str],
            body: str | None,
            timeout: float,
        ) -> tuple[int, dict[str, str], str]:
            return (
                401,
                {},
                json.dumps({"message": f"Denied key={api_key} secret={api_secret}"}),
            )

        leaky_conn = VnStockConnector(
            provider_id="vn-dnse",
            account_id="000123456",
            api_key=api_key,
            api_secret=api_secret,
            transport=leaky_transport,
            clock=lambda: ts,
        )
        self.assertEqual(leaky_conn.auth_mode, "dnse_lightspeed")
        with self.assertRaises(AuthExpiredError) as ctx:
            leaky_conn.get_account_snapshot()
        self.assertNotIn(api_key, str(ctx.exception))
        self.assertNotIn(api_secret, str(ctx.exception))
        self.assertIn("[REDACTED]", str(ctx.exception))


class TestPortfolioAggregator(unittest.TestCase):
    def test_normalize_underlying_and_fx_rates(self) -> None:
        self.assertEqual(normalize_underlying("XAUUSD"), "XAU")
        self.assertEqual(normalize_underlying("XAUUSDm"), "XAU")
        self.assertEqual(normalize_underlying("XAUUSDT"), "XAU")
        self.assertEqual(normalize_underlying("GOLD"), "XAU")
        self.assertEqual(normalize_underlying("BTCUSD"), "BTC")
        self.assertEqual(normalize_underlying("BTCUSDT"), "BTC")
        self.assertEqual(normalize_underlying("HPG"), "HPG")

        self.assertAlmostEqual(default_fx_rate("USDT", "USD"), 1.0)
        self.assertAlmostEqual(default_fx_rate("USD", "VND"), 25_000.0)
        self.assertAlmostEqual(default_fx_rate("VND", "USD"), 1.0 / 25_000.0)

    def test_real_vs_virtual_separation_currency_conversion_fault_isolation_and_cross_provider(
        self,
    ) -> None:
        registry = ConnectorRegistry()

        # 1. REAL MT5 account (USD) holding XAUUSDm LONG
        mt5_real = _StubConnector(
            provider_id="mt5",
            account_id="real-1001",
            label="Exness MT5 Live",
            caps=MT5_CAPABILITIES,
            snapshot=AccountSnapshot(
                provider_id="mt5",
                account_id="real-1001",
                trade_mode="REAL",
                currency="USD",
                balance=10_000.0,
                equity=10_500.0,
                margin=1_000.0,
                free_margin=9_500.0,
                unrealized_pnl=500.0,
            ),
            positions=[
                CanonicalPosition(
                    position_id="mt5-pos-1",
                    symbol="XAUUSDm",
                    side="LONG",
                    quantity=2.0,
                    entry_price=2600.0,
                    current_price=2650.0,
                    stop_loss=None,
                    take_profit=None,
                    unrealized_pnl=100.0,
                )
            ],
        )

        # 2. REAL Binance Futures account (USDT) holding XAUUSDT LONG + BTCUSDT SHORT
        binance_real = _StubConnector(
            provider_id="binance-futures",
            account_id="bin-live-1",
            label="Binance Futures Live",
            caps=BINANCE_FUTURES_CAPABILITIES,
            snapshot=AccountSnapshot(
                provider_id="binance-futures",
                account_id="bin-live-1",
                trade_mode="REAL",
                currency="USDT",
                balance=5_000.0,
                equity=5_200.0,
                margin=500.0,
                free_margin=4_700.0,
                unrealized_pnl=200.0,
            ),
            positions=[
                CanonicalPosition(
                    position_id="bin-pos-xau",
                    symbol="XAUUSDT",
                    side="LONG",
                    quantity=1.0,
                    entry_price=2640.0,
                    current_price=2650.0,
                    stop_loss=None,
                    take_profit=None,
                    unrealized_pnl=10.0,
                ),
                CanonicalPosition(
                    position_id="bin-pos-btc",
                    symbol="BTCUSDT",
                    side="SHORT",
                    quantity=0.1,
                    entry_price=68_000.0,
                    current_price=67_000.0,
                    stop_loss=None,
                    take_profit=None,
                    unrealized_pnl=100.0,
                ),
            ],
        )

        # 3. REAL VN Stock account (VND: 250,000,000 VND = $10,000 USD)
        vn_real = _StubConnector(
            provider_id="vn-dnse",
            account_id="dnse-01",
            label="DNSE Live",
            caps=VN_STOCK_CAPABILITIES,
            snapshot=AccountSnapshot(
                provider_id="vn-dnse",
                account_id="dnse-01",
                trade_mode="REAL",
                currency="VND",
                balance=250_000_000.0,
                equity=250_000_000.0,
                margin=0.0,
                free_margin=250_000_000.0,
                unrealized_pnl=0.0,
            ),
        )

        # 4. VIRTUAL Paper account ($100,000 PAPER) + DEMO account ($50,000 DEMO)
        paper_virtual = _StubConnector(
            provider_id="paper",
            account_id="paper-1",
            label="Paper Account",
            snapshot=AccountSnapshot(
                provider_id="paper",
                account_id="paper-1",
                trade_mode="PAPER",
                currency="USD",
                balance=100_000.0,
                equity=100_000.0,
                margin=0.0,
                free_margin=100_000.0,
                unrealized_pnl=0.0,
            ),
            positions=[
                CanonicalPosition(
                    position_id="paper-btc",
                    symbol="BTCUSD",
                    side="LONG",
                    quantity=1.0,
                    entry_price=67_000.0,
                    current_price=67_000.0,
                    stop_loss=None,
                    take_profit=None,
                    unrealized_pnl=0.0,
                )
            ],
        )
        demo_virtual = _StubConnector(
            provider_id="binance-futures",
            account_id="testnet-1",
            label="Binance Testnet",
            snapshot=AccountSnapshot(
                provider_id="binance-futures",
                account_id="testnet-1",
                trade_mode="DEMO",
                currency="USDT",
                balance=50_000.0,
                equity=50_000.0,
                margin=0.0,
                free_margin=50_000.0,
                unrealized_pnl=0.0,
            ),
        )

        # 5. Offline / broken connector (fault isolation)
        offline = _StubConnector(
            provider_id="vn-ssi",
            account_id="ssi-down",
            label="SSI Offline",
            error=BrokerUnavailableError("SSI gateway timeout"),
        )

        for conn in (mt5_real, binance_real, vn_real, paper_virtual, demo_virtual, offline):
            registry.register(conn)

        aggregator = PortfolioAggregator(registry, clock=lambda: 1700000500.0)

        # Aggregate in USD
        summary_usd = aggregator.aggregate(reporting_currency="USD")
        self.assertEqual(summary_usd["reportingCurrency"], "USD")
        self.assertFalse(summary_usd["fallbackUsed"])

        # Strict REAL vs VIRTUAL separation:
        # REAL equity = 10,500 (MT5) + 5,200 (Binance) + 10,000 (DNSE VND->USD) = 25,700
        self.assertAlmostEqual(summary_usd["realSummary"]["netWorth"], 25_700.0)
        self.assertEqual(summary_usd["realSummary"]["accountCount"], 3)
        # VIRTUAL equity = 100,000 (Paper) + 50,000 (Demo) = 150,000
        self.assertAlmostEqual(summary_usd["virtualSummary"]["netWorth"], 150_000.0)
        self.assertEqual(summary_usd["virtualSummary"]["accountCount"], 2)

        # Fault isolation: SSI offline recorded in degradedAccounts without crashing
        self.assertEqual(len(summary_usd["degradedAccounts"]), 1)
        self.assertEqual(summary_usd["degradedAccounts"][0]["accountKey"], "vn-ssi:ssi-down")
        self.assertEqual(summary_usd["degradedAccounts"][0]["errorCode"], "BROKER_UNAVAILABLE")

        # Cross-Provider Exposure:
        # XAU held on MT5 (2 * 2650 = 5300) + Binance Futures (1 * 2650 = 2650) => 7950, multiProvider=True!
        exp_by_root = {item["underlying"]: item for item in summary_usd["exposures"]}
        self.assertIn("XAU", exp_by_root)
        xau = exp_by_root["XAU"]
        self.assertTrue(xau["multiProvider"])
        self.assertEqual(xau["providers"], ["binance-futures", "mt5"])
        self.assertAlmostEqual(xau["netExposure"], 7_950.0)
        self.assertAlmostEqual(xau["grossExposure"], 7_950.0)

        # BTC held only on REAL Binance Futures (Paper BTC must NOT trigger multiProvider!)
        btc = exp_by_root["BTC"]
        self.assertFalse(btc["multiProvider"])
        self.assertEqual(btc["providers"], ["binance-futures"])
        self.assertAlmostEqual(btc["netExposure"], -6_700.0)

        self.assertEqual(len(summary_usd["crossProviderAlerts"]), 1)
        self.assertEqual(summary_usd["crossProviderAlerts"][0]["underlying"], "XAU")

        # Aggregate in VND (25,700 * 25,000 = 642,500,000 VND)
        summary_vnd = aggregator.aggregate(reporting_currency="VND")
        self.assertEqual(summary_vnd["reportingCurrency"], "VND")
        self.assertAlmostEqual(summary_vnd["realSummary"]["netWorth"], 642_500_000.0)

    def test_sqlite_portfolio_snapshots_persistence(self) -> None:
        registry = ConnectorRegistry()
        registry.register(
            _StubConnector(
                provider_id="mt5",
                account_id="real-1",
                label="MT5",
                snapshot=AccountSnapshot(
                    provider_id="mt5",
                    account_id="real-1",
                    trade_mode="REAL",
                    currency="USD",
                    balance=12_000.0,
                    equity=12_345.0,
                    margin=1_000.0,
                    free_margin=11_345.0,
                    unrealized_pnl=345.0,
                ),
            )
        )

        with tempfile.TemporaryDirectory() as tmpdir:
            db_path = Path(tmpdir) / "test-portfolio.sqlite3"
            with patch.dict(os.environ, {"OPENCHARTS_USERS_DB": str(db_path)}):
                user_sync._initialized_databases.clear()
                t = [1700001000.0]
                aggregator = PortfolioAggregator(registry, clock=lambda: t[0])

                s1 = aggregator.aggregate("USD")
                saved1 = aggregator.save_snapshot("user:alice", s1)
                self.assertEqual(saved1["ownerId"], "user:alice")
                self.assertAlmostEqual(saved1["realNetWorth"], 12_345.0)

                t[0] = 1700002000.0
                s2 = aggregator.aggregate("USD")
                s2["realSummary"]["netWorth"] = 13_000.0
                aggregator.save_snapshot("user:alice", s2, account_key="mt5:real-1")

                all_rows = aggregator.list_snapshots("user:alice")
                self.assertEqual(len(all_rows), 2)
                # Newest first
                self.assertAlmostEqual(all_rows[0]["realNetWorth"], 13_000.0)
                self.assertAlmostEqual(all_rows[1]["realNetWorth"], 12_345.0)
                self.assertEqual(all_rows[1]["summary"]["reportingCurrency"], "USD")

                filtered = aggregator.list_snapshots("user:alice", account_key="mt5:real-1")
                self.assertEqual(len(filtered), 1)
                self.assertEqual(filtered[0]["accountKey"], "mt5:real-1")

    def test_legacy_summary_fallback(self) -> None:
        class _BrokenRegistry(ConnectorRegistry):
            def all(self) -> list[Any]:
                raise RuntimeError("unexpected registry failure")

        aggregator = PortfolioAggregator(
            _BrokenRegistry(),
            legacy_summary_fn=lambda: {"realSummary": {"netWorth": 999.0}},
        )
        result = aggregator.aggregate("USD")
        self.assertTrue(result["fallbackUsed"])
        self.assertEqual(result["realSummary"]["netWorth"], 999.0)


if __name__ == "__main__":
    unittest.main()
