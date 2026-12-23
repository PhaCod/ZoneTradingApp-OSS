"""Issue #36 tests & quantitative benchmarks:
- Local Market Data Cache (HistoricalBarCache + SQLite market_cache_index)
- Canonical instrument_id (provider:symbol) zero cross-provider collision (Issue #56)
- Warm cache hit 1,000 bars < 20ms & 0 redundant REST calls
- ForwardAutoSync delta sync, BackfillQueue, offline fallback, and /api/market/cache/* routes
"""

from __future__ import annotations

from datetime import datetime, timezone
import os
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from BE.market_data.local_cache import (
    BackfillQueue,
    ForwardAutoSync,
    LocalMarketDataCache,
    canonical_instrument_id,
)
from BE.market_data.provider import Capabilities, ProviderUnavailable
from BE.market_data.registry import MarketDataRegistry
from BE.market_data.routes import build_market_router


def _make_bars(start_sec: int, count: int, step_sec: int = 3600, base_price: float = 100.0) -> list[dict]:
    out = []
    for i in range(count):
        ts = start_sec + i * step_sec
        px = base_price + i * 0.1
        out.append(
            {
                "time": ts,
                "timestamp": datetime.fromtimestamp(ts, tz=timezone.utc).isoformat(),
                "open": px,
                "high": px + 1.0,
                "low": px - 1.0,
                "close": px + 0.5,
                "volume": 100.0 + i,
            }
        )
    return out


class _CountingProvider:
    def __init__(self, provider_id: str, bars_by_symbol: dict[str, list[dict]]) -> None:
        self.id = provider_id
        self.label = provider_id.upper()
        self.bars_by_symbol = bars_by_symbol
        self.calls: list[dict] = []
        self.offline = False

    def capabilities(self) -> Capabilities:
        return Capabilities(has_volume=True, volume_kind="real", has_bid_ask=True)

    def available(self) -> bool:
        return not self.offline

    def list_symbols(self) -> list[dict]:
        return [{"code": sym, "name": sym} for sym in self.bars_by_symbol]

    def get_candles(
        self,
        code: str,
        timeframe: str,
        *,
        limit: int = 100,
        from_ms: int | None = None,
        to_ms: int | None = None,
        strict: bool = False,
    ) -> dict:
        self.calls.append(
            {"code": code, "timeframe": timeframe, "limit": limit, "from_ms": from_ms, "to_ms": to_ms}
        )
        if self.offline:
            raise ProviderUnavailable(f"{self.label} is offline.")
        rows = list(self.bars_by_symbol.get(code, []))
        if from_ms is not None and to_ms is not None:
            from_s, to_s = from_ms // 1000, to_ms // 1000
            rows = [r for r in rows if from_s <= r["time"] <= to_s]
        else:
            rows = rows[-limit:]
        return {"symbol": code, "timeframe": timeframe, "candles": rows}

    def get_tick(self, code: str) -> dict:
        return {"symbol": code, "bid": 100.0, "ask": 100.1}

    def snapshot_ticks(self, codes: set[str]) -> dict:
        return {}

    def health(self) -> dict:
        return {"ok": not self.offline}


class Issue36LocalOhlcvCacheTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db_path = Path(self.tmp.name) / "issue36.sqlite3"
        self.cache_dir = Path(self.tmp.name) / "market_cache"
        self.env = patch.dict(
            os.environ,
            {
                "OPENCHARTS_USERS_DB": str(self.db_path),
                "ZONETRADING_MARKET_CACHE_DIR": str(self.cache_dir),
                "ZONETRADING_LOCAL_CACHE_ENABLED": "1",
            },
        )
        self.env.start()
        self.addCleanup(self.env.stop)

    def test_warm_cache_hit_1000_bars_under_20ms_and_zero_redundant_rest_calls(self):
        base_sec = 1_700_000_000 // 3600 * 3600
        bars = _make_bars(base_sec, 1000, step_sec=3600, base_price=60000.0)
        provider = _CountingProvider("binance", {"BTCUSDT": bars})
        cache = LocalMarketDataCache(self.cache_dir)

        from_ms = bars[0]["time"] * 1000
        to_ms = bars[-1]["time"] * 1000

        # Cold read: 1 REST call, persists 1,000 bars
        res_cold = cache.get_candles_cached(
            provider, "binance", "BTCUSDT", "1h", limit=1000, from_ms=from_ms, to_ms=to_ms
        )
        self.assertEqual(len(res_cold["candles"]), 1000)
        self.assertEqual(len(provider.calls), 1)

        # Warm read (memory): 0 extra REST calls, < 20ms
        t0 = time.perf_counter()
        res_mem = cache.get_candles_cached(
            provider, "binance", "BTCUSDT", "1h", limit=1000, from_ms=from_ms, to_ms=to_ms
        )
        warm_mem_ms = (time.perf_counter() - t0) * 1000.0
        self.assertEqual(len(res_mem["candles"]), 1000)
        self.assertEqual(len(provider.calls), 1)
        self.assertLess(warm_mem_ms, 20.0, f"warm_mem_ms={warm_mem_ms:.2f}ms")

        # Warm read (cold RAM -> disk .jsonl.gz): 0 extra REST calls, < 20ms
        fresh_cache = LocalMarketDataCache(self.cache_dir)
        t1 = time.perf_counter()
        res_disk = fresh_cache.get_candles_cached(
            provider, "binance", "BTCUSDT", "1h", limit=1000, from_ms=from_ms, to_ms=to_ms
        )
        warm_disk_ms = (time.perf_counter() - t1) * 1000.0
        self.assertEqual(len(res_disk["candles"]), 1000)
        self.assertEqual(len(provider.calls), 1)
        self.assertLess(warm_disk_ms, 20.0, f"warm_disk_ms={warm_disk_ms:.2f}ms")

    def test_cross_provider_canonical_keys_zero_collisions_issue56(self):
        base_sec = 1_700_000_000 // 3600 * 3600
        spot = _CountingProvider("binance", {"BTCUSDT": _make_bars(base_sec, 10, base_price=60000.0)})
        fut = _CountingProvider("binance-futures", {"BTCUSDT": _make_bars(base_sec, 10, base_price=60500.0)})
        vn = _CountingProvider("vn-stock", {"VNM": _make_bars(base_sec, 10, base_price=72000.0)})
        us = _CountingProvider("alpaca", {"VNM": _make_bars(base_sec, 10, base_price=13.5)})

        cache = LocalMarketDataCache(self.cache_dir)
        from_ms, to_ms = base_sec * 1000, (base_sec + 9 * 3600) * 1000
        cache.get_candles_cached(spot, "binance", "BTCUSDT", "1h", from_ms=from_ms, to_ms=to_ms)
        cache.get_candles_cached(fut, "binance-futures", "BTCUSDT", "1h", from_ms=from_ms, to_ms=to_ms)
        cache.get_candles_cached(vn, "vn-stock", "VNM", "1h", from_ms=from_ms, to_ms=to_ms)
        cache.get_candles_cached(us, "alpaca", "VNM", "1h", from_ms=from_ms, to_ms=to_ms)

        # Reload from disk and verify zero overwrites across all 4 venues
        reloaded = LocalMarketDataCache(self.cache_dir)
        self.assertAlmostEqual(reloaded.load_series("binance", "BTCUSDT", "1h")[0].open, 60000.0)
        self.assertAlmostEqual(reloaded.load_series("binance-futures", "BTCUSDT", "1h")[0].open, 60500.0)
        self.assertAlmostEqual(reloaded.load_series("vn-stock", "VNM", "1h")[0].open, 72000.0)
        self.assertAlmostEqual(reloaded.load_series("alpaca", "VNM", "1h")[0].open, 13.5)

        ids = {row["instrumentId"] for row in reloaded.list_index()}
        self.assertEqual(
            ids,
            {
                canonical_instrument_id("binance", "BTCUSDT"),
                canonical_instrument_id("binance-futures", "BTCUSDT"),
                canonical_instrument_id("vn-stock", "VNM"),
                canonical_instrument_id("alpaca", "VNM"),
            },
        )

    def test_delta_auto_sync_backfill_queue_and_offline_fallback(self):
        base_sec = 1_700_000_000 // 3600 * 3600
        all_bars = _make_bars(base_sec, 125, step_sec=3600, base_price=2000.0)
        # Provider initially exposes bars [20..120) -> 100 bars
        provider = _CountingProvider("binance", {"XAUUSDT": all_bars[20:120]})
        registry = MarketDataRegistry()
        registry.register(_CountingProvider("mt5", {}))
        registry.register(provider)

        cache = LocalMarketDataCache(self.cache_dir)
        cache.get_candles_cached(
            provider,
            "binance",
            "XAUUSDT",
            "1h",
            from_ms=all_bars[20]["time"] * 1000,
            to_ms=all_bars[119]["time"] * 1000,
        )
        cache.set_auto_sync("binance", "XAUUSDT", "1h", True)

        # 5 new bars arrive on provider -> ForwardAutoSync pulls ONLY delta from last_bar_sec
        provider.bars_by_symbol["XAUUSDT"] = all_bars[0:125]
        sync = ForwardAutoSync(cache)
        now_sec = all_bars[124]["time"] + 3600
        sync_res = sync.sync_once(registry, now_sec=now_sec)
        self.assertEqual(len(sync_res), 1)
        self.assertTrue(sync_res[0]["ok"])
        self.assertGreaterEqual(provider.calls[-1]["from_ms"], all_bars[119]["time"] * 1000)
        self.assertEqual(len(cache.load_series("binance", "XAUUSDT", "1h")), 105)

        # BackfillQueue pulls earlier history [0..20] -> 125 contiguous bars, 0 gaps
        queue = BackfillQueue(cache)
        queue.enqueue(
            "binance",
            "XAUUSDT",
            "1h",
            from_ms=all_bars[0]["time"] * 1000,
            to_ms=all_bars[20]["time"] * 1000,
        )
        bf_res = queue.process_all(registry)
        self.assertTrue(bf_res[0]["ok"])
        series = cache.load_series("binance", "XAUUSDT", "1h")
        self.assertEqual(len(series), 125)
        self.assertEqual([b.time_sec for b in series], [r["time"] for r in all_bars])

        # Offline fallback serves cached bars cleanly
        provider.offline = True
        off = cache.get_candles_cached(
            provider,
            "binance",
            "XAUUSDT",
            "1h",
            limit=50,
            now_sec=all_bars[124]["time"] + 7200,
        )
        self.assertTrue(off["offline"])
        self.assertEqual(len(off["candles"]), 50)

    def test_market_routes_cache_endpoints_and_disable_flag(self):
        base_sec = 1_700_000_000 // 3600 * 3600
        bars = _make_bars(base_sec, 50, step_sec=3600, base_price=500.0)
        provider = _CountingProvider("binance", {"ETHUSDT": bars})
        registry = MarketDataRegistry()
        registry.register(_CountingProvider("mt5", {}))
        registry.register(provider)

        cache = LocalMarketDataCache(self.cache_dir)
        app = FastAPI()
        app.include_router(build_market_router(registry, local_cache=cache))

        with TestClient(app) as client:
            f_ms, t_ms = bars[0]["time"] * 1000, bars[-1]["time"] * 1000
            r1 = client.get(f"/api/market/candles/binance:ETHUSDT?timeframe=1h&from={f_ms}&to={t_ms}")
            self.assertEqual(r1.status_code, 200)
            self.assertEqual(len(provider.calls), 1)

            # Second request hits cache -> 0 extra REST calls
            r2 = client.get(f"/api/market/candles/binance:ETHUSDT?timeframe=1h&from={f_ms}&to={t_ms}")
            self.assertEqual(r2.status_code, 200)
            self.assertEqual(len(provider.calls), 1)

            # Index lists the cached canonical entry
            idx = client.get("/api/market/cache/index").json()
            self.assertEqual(len(idx["entries"]), 1)
            self.assertEqual(idx["entries"][0]["instrumentId"], "binance:ETHUSDT")

            # Disable flag bypasses cache directly to provider
            with patch.dict(os.environ, {"ZONETRADING_LOCAL_CACHE_ENABLED": "0"}):
                r3 = client.get(f"/api/market/candles/binance:ETHUSDT?timeframe=1h&from={f_ms}&to={t_ms}")
                self.assertEqual(r3.status_code, 200)
                self.assertEqual(len(provider.calls), 2)

            # Delete cache removes entry
            d = client.delete("/api/market/cache/binance:ETHUSDT?timeframe=1h")
            self.assertEqual(d.status_code, 200)
            self.assertEqual(client.get("/api/market/cache/index").json()["entries"], [])


if __name__ == "__main__":
    unittest.main()
