"""Tests for Issue #82: Optional NautilusTrader / Rust hot-path execution bridge."""

from __future__ import annotations

import unittest
from typing import Any

from zonetrading_sdk.engines import (
    BridgeConfig,
    NautilusEngineBridge,
    canonical_bar_to_nautilus,
    detect_nautilus_trader,
    detect_rust_hotpath,
    get_bridge_diagnostics,
    nautilus_bar_to_canonical,
    nautilus_event_to_receipt,
    order_request_to_nautilus,
)
from zonetrading_sdk.errors import CanonicalBrokerError
from zonetrading_sdk.models import ExecutionReceipt, InstrumentId, OrderRequest
from zonetrading_sdk.ohlc.models import CanonicalBar


class _FakeFallbackRouter:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    def submit_order(
        self,
        owner_id: str,
        account_key: str,
        req: OrderRequest,
        **kwargs: Any,
    ) -> ExecutionReceipt:
        self.calls.append(
            {
                "owner_id": owner_id,
                "account_key": account_key,
                "req": req,
                **kwargs,
            }
        )
        return ExecutionReceipt(
            client_order_id=req.client_order_id,
            broker_order_id="fb-router-1",
            status="FILLED",
            filled_qty=req.quantity,
            avg_fill_price=100.5,
            message="filled via fallback_router",
        )


class _FakeFallbackNode:
    def __init__(self) -> None:
        self.calls: list[OrderRequest] = []

    def _execute_submit_order(self, req: OrderRequest) -> ExecutionReceipt:
        self.calls.append(req)
        return ExecutionReceipt(
            client_order_id=req.client_order_id,
            broker_order_id="fb-node-1",
            status="FILLED",
            filled_qty=req.quantity,
            avg_fill_price=200.25,
            message="filled via fallback_node",
        )


class _MockExternalEngine:
    def __init__(self, *, event_override: dict[str, Any] | None = None, error: Exception | None = None) -> None:
        self.orders: list[dict[str, Any]] = []
        self.bars: list[dict[str, Any]] = []
        self.event_override = event_override
        self.error = error

    def publish_bar(self, payload: dict[str, Any]) -> None:
        self.bars.append(payload)

    def submit_order(self, cmd: dict[str, Any], **kwargs: Any) -> dict[str, Any]:
        self.orders.append({"cmd": cmd, **kwargs})
        if self.error is not None:
            raise self.error
        if self.event_override is not None:
            return dict(self.event_override)
        return {
            "event_type": "OrderFilled",
            "client_order_id": cmd["client_order_id"],
            "venue_order_id": "nt-ord-999",
            "filled_qty": cmd["quantity"],
            "avg_px": cmd["price"] if cmd["price"] is not None else 65123.45,
            "commission": 0.42,
            "latency_ms": 1,
            "reason": "mock fill",
        }


def _missing_nautilus() -> dict[str, Any]:
    return {
        "backend": "nautilus_trader",
        "available": False,
        "module": "nautilus_trader",
        "version": None,
        "installHint": "pip install 'nautilus_trader>=1.200'",
        "reason": "Optional package 'nautilus_trader' is not installed.",
    }


def _present_nautilus() -> dict[str, Any]:
    return {
        "backend": "nautilus_trader",
        "available": True,
        "module": "nautilus_trader",
        "version": "1.201.0",
        "installHint": "pip install 'nautilus_trader>=1.200'",
        "reason": "nautilus_trader detected (version=1.201.0).",
    }


def _missing_rust() -> dict[str, Any]:
    return {
        "backend": "rust_hotpath",
        "available": False,
        "module": None,
        "binary": None,
        "version": None,
        "installHint": "Build optional Rust hot-path crate.",
        "reason": "Optional Rust hot-path backend is not installed.",
    }


def _present_rust() -> dict[str, Any]:
    return {
        "backend": "rust_hotpath",
        "available": True,
        "module": "zonetrading_rust_hotpath",
        "binary": None,
        "version": "0.1.0",
        "installHint": "Build optional Rust hot-path crate.",
        "reason": "Rust hot-path backend detected.",
    }


class TestNautilusBridgeDefaultsAndDetection(unittest.TestCase):
    def test_default_config_disabled_and_approval_required(self) -> None:
        cfg = BridgeConfig()
        self.assertFalse(cfg.enabled)
        self.assertEqual(cfg.backend, "auto")
        self.assertEqual(cfg.autonomy_mode, "APPROVAL_REQUIRED")
        self.assertFalse(cfg.allow_live_execution)

    def test_invalid_backend_rejected(self) -> None:
        with self.assertRaises(ValueError):
            BridgeConfig(backend="unknown_engine")  # type: ignore[arg-type]

    def test_detectors_return_structured_status_without_crashing(self) -> None:
        nt = detect_nautilus_trader()
        rs = detect_rust_hotpath()
        self.assertEqual(nt["backend"], "nautilus_trader")
        self.assertIn("available", nt)
        self.assertIn("installHint", nt)
        self.assertEqual(rs["backend"], "rust_hotpath")
        self.assertIn("available", rs)
        self.assertIn("installHint", rs)

    def test_diagnostics_auto_degrades_when_missing(self) -> None:
        cfg = BridgeConfig(enabled=True, backend="auto")
        diag = get_bridge_diagnostics(
            cfg,
            nautilus_detector=_missing_nautilus,
            rust_detector=_missing_rust,
        )
        self.assertTrue(diag["degraded"])
        self.assertEqual(diag["resolvedBackend"], "native_fallback")
        self.assertIn("neither nautilus_trader nor Rust hot-path", diag["notice"])
        self.assertIn("pip install", diag["installInstructions"]["nautilus_trader"])

    def test_diagnostics_prefers_rust_then_nautilus_in_auto_mode(self) -> None:
        cfg = BridgeConfig(enabled=True, backend="auto")
        diag_both = get_bridge_diagnostics(
            cfg,
            nautilus_detector=_present_nautilus,
            rust_detector=_present_rust,
        )
        self.assertFalse(diag_both["degraded"])
        self.assertEqual(diag_both["resolvedBackend"], "rust_hotpath")

        diag_nt = get_bridge_diagnostics(
            cfg,
            nautilus_detector=_present_nautilus,
            rust_detector=_missing_rust,
        )
        self.assertFalse(diag_nt["degraded"])
        self.assertEqual(diag_nt["resolvedBackend"], "nautilus_trader")


class TestTranslatorsParity(unittest.TestCase):
    def test_canonical_bar_roundtrip_parity(self) -> None:
        bar = CanonicalBar(
            time_sec=1735000000,
            open=65000.0,
            high=65250.5,
            low=64890.25,
            close=65110.75,
            volume=123.456,
            source="binance",
            timeframe="15m",
            closed=True,
        )
        nt_payload = canonical_bar_to_nautilus(bar, "binance:spot:BTCUSDT")
        self.assertEqual(nt_payload["instrument_id"], "binance:spot:BTCUSDT")
        self.assertEqual(nt_payload["bar_type"], "binance:spot:BTCUSDT-15-MINUTE-LAST-EXTERNAL")
        self.assertEqual(nt_payload["ts_event"], 1735000000 * 1_000_000_000)

        roundtrip = nautilus_bar_to_canonical(nt_payload)
        self.assertEqual(roundtrip, bar)

    def test_canonical_bar_infers_timeframe_from_bar_type(self) -> None:
        payload = {
            "bar_type": "binance:perp:ETHUSDT-1-HOUR-LAST-EXTERNAL",
            "ts_event": 1735003600_000_000_000,
            "open": 3200.0,
            "high": 3250.0,
            "low": 3180.0,
            "close": 3240.0,
            "volume": 500.0,
        }
        bar = nautilus_bar_to_canonical(payload)
        self.assertEqual(bar.timeframe, "1h")
        self.assertEqual(bar.time_sec, 1735003600)
        self.assertEqual(bar.source, "nautilus_trader")

    def test_canonical_bar_rejects_bare_symbol(self) -> None:
        bar = CanonicalBar(
            time_sec=1735000000,
            open=1.0,
            high=2.0,
            low=0.5,
            close=1.5,
            volume=10.0,
            source="mt5",
            timeframe="1m",
        )
        with self.assertRaises(CanonicalBrokerError) as ctx:
            canonical_bar_to_nautilus(bar, "BTCUSDT")
        self.assertEqual(ctx.exception.status_code, 400)
        self.assertEqual(ctx.exception.code, "INVALID_INSTRUMENT_ID")

    def test_order_request_and_event_receipt_parity(self) -> None:
        req = OrderRequest(
            client_order_id="cid-100",
            symbol="binance:perp:BTCUSDT",
            side="BUY",
            order_type="LIMIT",
            quantity=0.25,
            price=64000.0,
            stop_loss=63000.0,
            take_profit=66000.0,
            expected_trade_mode="PAPER",
            reduce_only=False,
            comment="test limit",
            strategy_id="strat-alpha",
            strategy_version_id="v1",
            deployment_id="dep-1",
        )
        cmd = order_request_to_nautilus(req)
        self.assertEqual(cmd["instrument_id"], "binance:perp:BTCUSDT")
        self.assertEqual(cmd["client_order_id"], "cid-100")
        self.assertEqual(cmd["order_side"], "BUY")
        self.assertEqual(cmd["order_type"], "LIMIT")
        self.assertEqual(cmd["quantity"], 0.25)
        self.assertEqual(cmd["price"], 64000.0)
        self.assertIn("strategy_id:strat-alpha", cmd["tags"])

        receipt = nautilus_event_to_receipt(
            {
                "event_type": "OrderFilled",
                "client_order_id": "cid-100",
                "venue_order_id": "venue-42",
                "last_qty": 0.25,
                "last_px": 64000.0,
                "commission": 1.25,
                "latency_ms": 2,
                "reason": "filled",
            }
        )
        self.assertEqual(receipt.client_order_id, "cid-100")
        self.assertEqual(receipt.broker_order_id, "venue-42")
        self.assertEqual(receipt.status, "FILLED")
        self.assertEqual(receipt.filled_qty, 0.25)
        self.assertEqual(receipt.avg_fill_price, 64000.0)
        self.assertEqual(receipt.commission, 1.25)
        self.assertEqual(receipt.latency_ms, 2)


class TestNautilusEngineBridgeDegradation(unittest.TestCase):
    def test_disabled_bridge_degrades_to_fallback_router(self) -> None:
        router = _FakeFallbackRouter()
        ext = _MockExternalEngine()
        bridge = NautilusEngineBridge(
            BridgeConfig(enabled=False),
            fallback_router=router,
            external_engine=ext,
            nautilus_detector=_present_nautilus,
            rust_detector=_present_rust,
        )
        self.assertEqual(bridge.active_backend, "native_fallback")
        self.assertFalse(bridge.is_external_active)

        req = OrderRequest(
            client_order_id="cid-deg-1",
            symbol="binance:spot:BTCUSDT",
            side="BUY",
            quantity=0.1,
            expected_trade_mode="PAPER",
        )
        receipt = bridge.submit_order("owner-1", "paper:default", req)
        self.assertEqual(receipt.broker_order_id, "fb-router-1")
        self.assertEqual(len(router.calls), 1)
        self.assertEqual(len(ext.orders), 0)

    def test_missing_package_degrades_to_fallback_node(self) -> None:
        node = _FakeFallbackNode()
        bridge = NautilusEngineBridge(
            BridgeConfig(enabled=True, backend="nautilus_trader"),
            fallback_node=node,
            nautilus_detector=_missing_nautilus,
            rust_detector=_missing_rust,
        )
        diag = bridge.diagnostics()
        self.assertTrue(diag["degraded"])
        self.assertEqual(diag["resolvedBackend"], "native_fallback")
        self.assertIn("not installed", diag["notice"])

        req = OrderRequest(
            client_order_id="cid-deg-2",
            symbol="alpaca:equity:AAPL",
            side="BUY",
            quantity=1.0,
            expected_trade_mode="PAPER",
        )
        receipt = bridge.submit_order("owner-1", "paper:default", req)
        self.assertEqual(receipt.broker_order_id, "fb-node-1")
        self.assertEqual(len(node.calls), 1)

    def test_no_fallback_raises_503_with_notice(self) -> None:
        bridge = NautilusEngineBridge(
            BridgeConfig(enabled=True, backend="nautilus_trader"),
            nautilus_detector=_missing_nautilus,
            rust_detector=_missing_rust,
        )
        req = OrderRequest(
            client_order_id="cid-nofb",
            symbol="binance:spot:BTCUSDT",
            side="BUY",
            quantity=0.5,
            expected_trade_mode="PAPER",
        )
        with self.assertRaises(CanonicalBrokerError) as ctx:
            bridge.submit_order("owner-1", "paper:default", req)
        self.assertEqual(ctx.exception.status_code, 503)
        self.assertEqual(ctx.exception.code, "NO_FALLBACK_ENGINE")

    def test_mock_installed_forwards_bars_and_orders(self) -> None:
        ext = _MockExternalEngine()
        bridge = NautilusEngineBridge(
            BridgeConfig(enabled=True, backend="nautilus_trader"),
            external_engine=ext,
            nautilus_detector=_present_nautilus,
            rust_detector=_missing_rust,
        )
        self.assertTrue(bridge.is_external_active)
        self.assertEqual(bridge.active_backend, "nautilus_trader")

        bar = CanonicalBar(
            time_sec=1735000000,
            open=100.0,
            high=105.0,
            low=99.0,
            close=103.0,
            volume=55.0,
            source="binance",
            timeframe="1m",
        )
        pub = bridge.publish_bar(bar, InstrumentId.parse("binance:spot:SOLUSDT"))
        self.assertFalse(pub["degraded"])
        self.assertEqual(pub["routedTo"], "nautilus_trader")
        self.assertEqual(len(ext.bars), 1)

        req = OrderRequest(
            client_order_id="cid-ext-1",
            symbol="binance:spot:SOLUSDT",
            side="BUY",
            order_type="LIMIT",
            quantity=2.0,
            price=102.5,
            expected_trade_mode="PAPER",
        )
        receipt = bridge.submit_order("owner-1", "binance:spot", req)
        self.assertEqual(receipt.broker_order_id, "nt-ord-999")
        self.assertEqual(receipt.status, "FILLED")
        self.assertEqual(receipt.avg_fill_price, 102.5)
        self.assertEqual(len(ext.orders), 1)


class TestSafetyInvariantsAndRedaction(unittest.TestCase):
    def test_bare_ambiguous_symbol_blocked_before_engines(self) -> None:
        ext = _MockExternalEngine()
        router = _FakeFallbackRouter()
        bridge = NautilusEngineBridge(
            BridgeConfig(enabled=True, backend="nautilus_trader"),
            fallback_router=router,
            external_engine=ext,
            nautilus_detector=_present_nautilus,
            rust_detector=_missing_rust,
        )
        req = OrderRequest(
            client_order_id="cid-bare",
            symbol="BTCUSDT",
            side="BUY",
            quantity=0.1,
            expected_trade_mode="PAPER",
        )
        with self.assertRaises(CanonicalBrokerError) as ctx:
            bridge.submit_order("owner-1", "binance:spot", req)
        self.assertEqual(ctx.exception.status_code, 400)
        self.assertEqual(ctx.exception.code, "INVALID_INSTRUMENT_ID")
        self.assertEqual(len(ext.orders), 0)
        self.assertEqual(len(router.calls), 0)

    def test_approval_required_blocks_non_reduce_only_live_order(self) -> None:
        ext = _MockExternalEngine()
        bridge = NautilusEngineBridge(
            BridgeConfig(enabled=True, backend="nautilus_trader"),
            external_engine=ext,
            nautilus_detector=_present_nautilus,
            rust_detector=_missing_rust,
        )
        req = OrderRequest(
            client_order_id="cid-live-blocked",
            symbol="binance:spot:BTCUSDT",
            side="BUY",
            quantity=0.05,
            expected_trade_mode="REAL",
            reduce_only=False,
        )
        with self.assertRaises(CanonicalBrokerError) as ctx:
            bridge.submit_order("owner-1", "binance:real", req)
        self.assertEqual(ctx.exception.status_code, 403)
        self.assertEqual(ctx.exception.code, "APPROVAL_REQUIRED")
        self.assertEqual(len(ext.orders), 0)

    def test_kill_switch_blocks_new_entry_with_423(self) -> None:
        ext = _MockExternalEngine()
        bridge = NautilusEngineBridge(
            BridgeConfig(
                enabled=True,
                backend="nautilus_trader",
                autonomy_mode="AUTONOMOUS_LIVE",
                allow_live_execution=True,
            ),
            external_engine=ext,
            kill_switch_check=lambda owner_id: owner_id == "owner-locked",
            nautilus_detector=_present_nautilus,
            rust_detector=_missing_rust,
        )
        req = OrderRequest(
            client_order_id="cid-ks-entry",
            symbol="binance:perp:BTCUSDT",
            side="BUY",
            quantity=0.1,
            expected_trade_mode="REAL",
            reduce_only=False,
        )
        with self.assertRaises(CanonicalBrokerError) as ctx:
            bridge.submit_order("owner-locked", "binance:perp", req)
        self.assertEqual(ctx.exception.status_code, 423)
        self.assertEqual(ctx.exception.code, "kill_switch_active")
        self.assertEqual(len(ext.orders), 0)

    def test_reduce_only_always_allowed_under_kill_switch_and_approval_required(self) -> None:
        ext = _MockExternalEngine()
        bridge = NautilusEngineBridge(
            BridgeConfig(
                enabled=True,
                backend="nautilus_trader",
                autonomy_mode="APPROVAL_REQUIRED",
                allow_live_execution=False,
            ),
            external_engine=ext,
            kill_switch_check=lambda _owner_id: True,
            nautilus_detector=_present_nautilus,
            rust_detector=_missing_rust,
        )
        exit_req = OrderRequest(
            client_order_id="cid-exit-safe",
            symbol="binance:perp:BTCUSDT",
            side="SELL",
            quantity=0.1,
            expected_trade_mode="REAL",
            reduce_only=True,
        )
        receipt = bridge.submit_order("owner-locked", "binance:perp", exit_req)
        self.assertEqual(receipt.status, "FILLED")
        self.assertEqual(len(ext.orders), 1)
        self.assertTrue(ext.orders[0]["cmd"]["reduce_only"])

    def test_autonomous_live_opt_in_permits_live_entry(self) -> None:
        ext = _MockExternalEngine()
        bridge = NautilusEngineBridge(
            BridgeConfig(
                enabled=True,
                backend="nautilus_trader",
                autonomy_mode="AUTONOMOUS_LIVE",
                allow_live_execution=True,
            ),
            external_engine=ext,
            kill_switch_check=lambda _owner_id: False,
            nautilus_detector=_present_nautilus,
            rust_detector=_missing_rust,
        )
        req = OrderRequest(
            client_order_id="cid-live-ok",
            symbol="binance:perp:ETHUSDT",
            side="BUY",
            quantity=1.0,
            expected_trade_mode="REAL",
        )
        receipt = bridge.submit_order("owner-1", "binance:perp", req)
        self.assertEqual(receipt.status, "FILLED")
        self.assertEqual(len(ext.orders), 1)

    def test_secret_redaction_across_repr_diagnostics_and_errors(self) -> None:
        secret_key = "AK_SUPER_SECRET_KEY_12345"
        secret_val = "SK_ULTRA_SECRET_VAL_67890"
        secret_tok = "tok_live_bearer_abcde"
        extra_pw = "db_password_xyz"

        cfg = BridgeConfig(
            enabled=True,
            backend="nautilus_trader",
            api_key=secret_key,
            api_secret=secret_val,
            auth_token=secret_tok,
            extras={"exchange_password": extra_pw, "region": "us-east-1"},
        )
        cfg_repr = repr(cfg)
        self.assertNotIn(secret_key, cfg_repr)
        self.assertNotIn(secret_val, cfg_repr)
        self.assertNotIn(secret_tok, cfg_repr)
        self.assertNotIn(extra_pw, cfg_repr)
        self.assertIn("***REDACTED***", cfg_repr)

        ext = _MockExternalEngine(
            error=RuntimeError(
                f"auth failed for api_key={secret_key} Bearer {secret_tok} with {secret_val}"
            )
        )
        bridge = NautilusEngineBridge(
            cfg,
            external_engine=ext,
            nautilus_detector=_present_nautilus,
            rust_detector=_missing_rust,
        )
        bridge_repr = repr(bridge)
        diag_str = str(bridge.diagnostics())
        for leak in (secret_key, secret_val, secret_tok, extra_pw):
            self.assertNotIn(leak, bridge_repr)
            self.assertNotIn(leak, diag_str)

        req = OrderRequest(
            client_order_id="cid-err-redact",
            symbol="binance:spot:BTCUSDT",
            side="BUY",
            quantity=0.1,
            expected_trade_mode="PAPER",
        )
        with self.assertRaises(CanonicalBrokerError) as ctx:
            bridge.submit_order("owner-1", "binance:spot", req)
        err_msg = str(ctx.exception)
        for leak in (secret_key, secret_val, secret_tok):
            self.assertNotIn(leak, err_msg)
        self.assertIn("***REDACTED***", err_msg)


if __name__ == "__main__":
    unittest.main()
