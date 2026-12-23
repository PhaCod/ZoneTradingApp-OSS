"""Unit tests for V2.1 SDK Architecture Cleanup.

Covers:
1. Reconciler unification (ExecutionReconciler helpers reused by CrossProviderReconciler).
2. Shared bar serialization/IO helpers between HistoricalBarCache and StreamingDataCatalog.
3. StrategyBase execution inside IsolatedStrategyWorker + strict allowlist blocking os:system.
4. SDK top-level subpackage exports (alpha, engines, events_feed, options, runtime) and
   capabilities/registry coverage for alpaca, vn30f, cqg, ibkr, okx, bybit, ccxt.
5. LiveFxRateProvider fxFallbackCurrencies metadata & lazy registry_getter.
"""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

import zonetrading_sdk
from BE.algo_runtime.reconciler import CrossProviderReconciler, _infer_close_reason
from BE.algo_runtime.worker import (
    IsolatedStrategyWorker,
    adapt_strategy_base,
    validate_strategy_spec,
)
from zonetrading_sdk.capabilities import (
    PROVIDER_CAPABILITIES,
    get_provider_capabilities,
)
from zonetrading_sdk.execution.reconciler import (
    ExecutionReconciler,
    classify_close_reason,
    normalize_broker_order_status,
)
from zonetrading_sdk.execution.registry import KNOWN_PROVIDERS
from zonetrading_sdk.ohlc import catalog as catalog_mod
from zonetrading_sdk.ohlc.models import CanonicalBar
from zonetrading_sdk.portfolio.aggregator import LiveFxRateProvider, _FX_TARGET_CURRENCIES
from zonetrading_sdk.runtime.events import BarEvent, TickEvent
from zonetrading_sdk.runtime.strategy import StrategyBase
from zonetrading_sdk.storage import parquet_cache


class _SimpleTestStrategy(StrategyBase):
    """Minimal StrategyBase subclass used to verify AlgoRuntime worker adaptation."""

    def on_bar(self, event: BarEvent) -> None:
        if event.close > event.open:
            self.submit_order(event.symbol, "BUY", 1.5, comment="bar_bull")

    def on_tick(self, event: TickEvent) -> None:
        if event.price >= 100.0:
            self.submit_order(event.symbol, "SELL", 0.5, reduce_only=True, comment="tick_exit")


class TestReconcilerUnification(unittest.TestCase):
    def test_shared_helpers_and_core_reconciler_attached(self) -> None:
        self.assertEqual(classify_close_reason("STOP_MARKET"), "SL_HIT")
        self.assertEqual(classify_close_reason("TAKE_PROFIT"), "TP_HIT")
        self.assertEqual(classify_close_reason("MARKET", reduce_only=True), "REDUCE_ONLY_FILL")
        self.assertEqual(classify_close_reason("MARKET", exec_type="LIQUIDATION"), "LIQUIDATION")
        self.assertEqual(_infer_close_reason("STOP_MARKET", "", False), "SL_HIT")

        self.assertEqual(normalize_broker_order_status("NEW"), "OPEN")
        self.assertEqual(normalize_broker_order_status("PARTIALLY_FILLED"), "PARTIAL")
        self.assertEqual(normalize_broker_order_status("FILLED"), "FILLED")
        self.assertEqual(normalize_broker_order_status("CANCELED"), "CANCELLED")
        self.assertEqual(normalize_broker_order_status("EXPIRED_IN_MATCH"), "REJECTED")

        rec = CrossProviderReconciler()
        self.assertIsInstance(rec.core_reconciler, ExecutionReconciler)


class TestSharedBarCacheHelpers(unittest.TestCase):
    def test_catalog_reuses_parquet_cache_helpers_and_roundtrips(self) -> None:
        self.assertIs(catalog_mod.bar_to_record, parquet_cache.bar_to_record)
        self.assertIs(catalog_mod.record_to_bar, parquet_cache.record_to_bar)
        self.assertIs(
            catalog_mod.write_jsonl_gz_records_atomic,
            parquet_cache.write_jsonl_gz_records_atomic,
        )
        self.assertIs(catalog_mod.has_pyarrow, parquet_cache.has_pyarrow)

        bars = [
            CanonicalBar(
                time_sec=1_700_000_000 + i * 60,
                open=100.0 + i,
                high=101.0 + i,
                low=99.0 + i,
                close=100.5 + i,
                volume=10.0,
                source="binance",
                timeframe="1m",
            )
            for i in range(5)
        ]
        with tempfile.TemporaryDirectory() as tmp:
            cache = parquet_cache.HistoricalBarCache(Path(tmp) / "cache", backend="jsonl_gz")
            cache.save_bars("binance", "BTCUSDT", "1m", bars)
            loaded = cache.load_bars("binance", "BTCUSDT", "1m")
            self.assertEqual(len(loaded), 5)

            cat = catalog_mod.StreamingDataCatalog(Path(tmp) / "catalog", backend="jsonl_gz")
            written = cat.write_bars("binance", "spot", "BTCUSDT", "1m", loaded, dedupe=True)
            self.assertEqual(written, 5)
            # Re-writing with dedupe=True does not duplicate records
            cat.write_bars("binance", "spot", "BTCUSDT", "1m", loaded, dedupe=True)
            queried = cat.query_bars("binance", "spot", "BTCUSDT", "1m")
            self.assertEqual(len(queried), 5)
            self.assertEqual([b.time_sec for b in queried], [b.time_sec for b in bars])


class TestStrategyBaseInAlgoRuntimeWorker(unittest.TestCase):
    def test_adapt_strategy_base_handles_bar_and_tick(self) -> None:
        fn = adapt_strategy_base(
            _SimpleTestStrategy,
            {"strategy_id": "test_sb", "symbols": ["BTCUSDT"], "timeframe": "1m"},
        )
        bar_intents = fn(
            {
                "symbol": "BTCUSDT",
                "timeframe": "1m",
                "open": 100.0,
                "high": 105.0,
                "low": 99.0,
                "close": 104.0,
                "volume": 12.0,
                "time_sec": 1_700_000_060,
            },
            {},
        )
        self.assertEqual(len(bar_intents), 1)
        self.assertEqual(bar_intents[0]["side"], "BUY")
        self.assertEqual(bar_intents[0]["quantity"], 1.5)
        self.assertEqual(bar_intents[0]["reason"], "bar_bull")

        tick_intents = fn({"symbol": "BTCUSDT", "price": 105.0, "time_sec": 1_700_000_120}, {})
        self.assertEqual(len(tick_intents), 1)
        self.assertEqual(tick_intents[0]["side"], "SELL")
        self.assertTrue(tick_intents[0]["reduceOnly"])

    def test_isolated_worker_executes_strategy_base_subclass(self) -> None:
        worker = IsolatedStrategyWorker(
            _SimpleTestStrategy,
            params={"strategy_id": "worker_sb", "symbols": ["ETHUSDT"], "timeframe": "5m"},
            tick_timeout_sec=5.0,
        )
        try:
            intents, _meta = worker.execute_tick(
                {
                    "symbol": "ETHUSDT",
                    "timeframe": "5m",
                    "open": 2000.0,
                    "high": 2050.0,
                    "low": 1990.0,
                    "close": 2040.0,
                    "volume": 5.0,
                    "time_sec": 1_700_000_300,
                }
            )
            self.assertEqual(len(intents), 1)
            self.assertEqual(intents[0].symbol, "ETHUSDT")
            self.assertEqual(intents[0].side, "BUY")
        finally:
            worker.stop()

    def test_allowlist_still_blocks_os_system_with_422(self) -> None:
        with self.assertRaises(ValueError):
            validate_strategy_spec("os:system")

        from BE.app import app

        client = TestClient(app)
        resp = client.post(
            "/api/runtime/deployments",
            json={
                "mode": "PAPER_FORWARD",
                "accountKey": "paper:default",
                "strategy": "os:system",
            },
        )
        # Expect 401/403 (auth) or 422 (validation). Check direct schema validation too.
        self.assertIn(resp.status_code, (401, 403, 422))

        from BE.algo_runtime.routes import StartDeploymentBody
        from pydantic import ValidationError

        with self.assertRaises(ValidationError):
            StartDeploymentBody(
                mode="PAPER_FORWARD",
                accountKey="paper:default",
                strategy="os:system",
            )


class TestSdkExportsAndCapabilities(unittest.TestCase):
    def test_subpackages_reexported_on_zonetrading_sdk(self) -> None:
        for name in ("alpha", "engines", "events_feed", "options", "runtime"):
            self.assertIn(name, zonetrading_sdk.__all__)
            self.assertTrue(hasattr(zonetrading_sdk, name))

    def test_capabilities_and_registry_cover_all_new_providers(self) -> None:
        expected = {"alpaca", "vn30f", "cqg", "ibkr", "okx", "bybit", "ccxt"}
        self.assertTrue(expected.issubset(set(PROVIDER_CAPABILITIES.keys())))
        self.assertTrue(expected.issubset(set(KNOWN_PROVIDERS)))
        for pid in expected:
            caps = get_provider_capabilities(pid)
            self.assertIsNotNone(caps, f"Missing capabilities for {pid}")


class TestLiveFxFallbackCurrencies(unittest.TestCase):
    def test_partial_live_refresh_reports_fallback_currencies(self) -> None:
        now = [1_700_000_000.0]

        def partial_fetcher() -> dict[str, float]:
            return {"EUR": 1.12, "VND": 1.0 / 25_500.0}

        provider = LiveFxRateProvider(
            ttl_sec=60.0,
            fetcher=partial_fetcher,
            clock=lambda: now[0],
            enable_network=False,
        )
        provider.refresh()
        meta = provider.metadata()
        self.assertEqual(meta["fxSource"], "live")
        self.assertEqual(meta["fxUpdatedAt"], int(now[0] * 1000))
        self.assertEqual(
            meta["fxFallbackCurrencies"],
            sorted(c for c in _FX_TARGET_CURRENCIES if c not in {"EUR", "VND"}),
        )

        # Full offline fallback reports all target currencies
        offline = LiveFxRateProvider(
            ttl_sec=60.0,
            fetcher=lambda: (_ for _ in ()).throw(ConnectionError("offline")),
            clock=lambda: now[0],
            enable_network=False,
        )
        offline.refresh()
        off_meta = offline.metadata()
        self.assertEqual(off_meta["fxSource"], "fallback")
        self.assertEqual(sorted(off_meta["fxFallbackCurrencies"]), sorted(_FX_TARGET_CURRENCIES))

        # registry_getter is resolved lazily
        class _Reg:
            def get_tick(self, sym: str):
                return {"mid": 1.15} if sym == "EURUSDT" else None

        reg_provider = LiveFxRateProvider(
            ttl_sec=60.0,
            registry_getter=lambda: _Reg(),
            enable_network=False,
        )
        self.assertAlmostEqual(reg_provider("EUR", "USD"), 1.15, places=6)
        self.assertNotIn("EUR", reg_provider.metadata()["fxFallbackCurrencies"])


if __name__ == "__main__":
    unittest.main()
