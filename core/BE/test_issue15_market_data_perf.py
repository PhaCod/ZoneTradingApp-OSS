"""Issue #15 tests & quantitative benchmarks:
- Tick-to-Chart latency (p95 < 100ms) with concurrent WS fan-out & Binance WS bookTicker cache
- SQLite prune() secondary indexes (EXPLAIN QUERY PLAN + < 50ms on 100k rows)
- Heatmap RAM stability across 10,000 snapshots & bounded SQL grid()
- Sub-minute candle cache TTL & VN-Stock Asia/Ho_Chi_Minh (ICT) bucketing
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import sqlite3
import tempfile
import time
import tracemalloc
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from BE import app as be_app
from BE.liquidity_heatmap import LiquidityStore, MAX_COLUMNS
from BE.market_data.binance_provider import BinanceSpotProvider
from BE.market_data.trade_tape import TradeTapeStore
from BE.market_data.vn_provider import _WEEK, _bucket


class Issue15MarketDataPerfTests(unittest.TestCase):
    def test_sqlite_prune_uses_indexes_and_runs_under_50ms_on_100k_rows(self):
        with tempfile.TemporaryDirectory() as tmp:
            liq_path = Path(tmp) / "liq.sqlite3"
            tape_path = Path(tmp) / "tape.sqlite3"
            liq = LiquidityStore(liq_path, bucket_seconds=60)
            tape = TradeTapeStore(tape_path)
            self.addCleanup(tape.close)

            # Seed 100,000 rows in liquidity_levels (1,000 buckets x 100 price levels)
            base_bucket = 1_700_000_000
            liq_rows = [
                ("binance", "BTCUSDT", base_bucket + (i // 100) * 60, 50000.0 + (i % 100), 1.0, 2.0)
                for i in range(100_000)
            ]
            with sqlite3.connect(liq_path) as db:
                db.executemany("INSERT INTO liquidity_levels VALUES (?,?,?,?,?,?)", liq_rows)
                plan_liq = " ".join(
                    str(r)
                    for r in db.execute(
                        "EXPLAIN QUERY PLAN DELETE FROM liquidity_levels WHERE bucket < ?",
                        (base_bucket + 600,),
                    ).fetchall()
                )
            self.assertIn("idx_liquidity_levels_bucket", plan_liq)

            # Prune oldest 10 buckets (1,000 rows out of 100,000) and time it
            t0 = time.perf_counter()
            liq.prune(now=base_bucket + 600 + 86400, days=1.0)
            liq_prune_ms = (time.perf_counter() - t0) * 1000.0
            self.assertLess(liq_prune_ms, 50.0, f"liquidity prune took {liq_prune_ms:.2f}ms")

            # Seed 100,000 rows in trades (10,000 seconds x 10 price levels)
            base_sec = 1_700_000_000
            tape_rows = [
                ("binance", "BTCUSDT", base_sec + (i // 10), 50000.0 + (i % 10), 1.0, 0.5, 1)
                for i in range(100_000)
            ]
            with sqlite3.connect(tape_path) as db:
                db.executemany("INSERT INTO trades VALUES (?,?,?,?,?,?,?)", tape_rows)
                plan_tape = " ".join(
                    str(r)
                    for r in db.execute(
                        "EXPLAIN QUERY PLAN DELETE FROM trades WHERE second < ?",
                        (base_sec + 100,),
                    ).fetchall()
                )
            self.assertIn("idx_trades_second", plan_tape)

            t1 = time.perf_counter()
            with tape._connect() as db:
                db.execute("DELETE FROM trades WHERE second < ?", (base_sec + 100,))
            tape_prune_ms = (time.perf_counter() - t1) * 1000.0
            self.assertLess(tape_prune_ms, 50.0, f"trades prune took {tape_prune_ms:.2f}ms")

    def test_heatmap_grid_bounded_and_ram_stable_over_10k_snapshots(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = LiquidityStore(Path(tmp) / "heatmap_ram.sqlite3", bucket_seconds=60)
            base = 1_700_000_000
            levels = [{"side": "bid", "price": 100.0 + i, "volume": 5.0} for i in range(5)]

            tracemalloc.start()
            try:
                mem_samples = {}
                for batch in range(1, 11):
                    # 1,000 snapshots per batch -> 10,000 snapshots total across 1,000 buckets
                    snaps = [
                        (base + ((batch - 1) * 100 + (j // 10)) * 60, levels)
                        for j in range(1000)
                    ]
                    store.record("binance", "BTCUSDT", snaps)
                    end_ts = base + batch * 100 * 60
                    grid = store.grid(
                        "binance",
                        "BTCUSDT",
                        start=base,
                        end=end_ts,
                        timeframe=60,
                        step=1.0,
                    )
                    self.assertLessEqual(len(grid["columns"]), MAX_COLUMNS)
                    current_bytes, _ = tracemalloc.get_traced_memory()
                    if batch in (2, 5, 10):
                        mem_samples[batch * 1000] = current_bytes
            finally:
                tracemalloc.stop()

            # Heap at 10k ticks must stay bounded (not linear growth: delta 5k->10k < 2MB)
            growth_5k_to_10k = mem_samples[10000] - mem_samples[5000]
            self.assertLess(
                growth_5k_to_10k,
                2 * 1024 * 1024,
                f"Heatmap heap grew too much from 5k to 10k ticks: {growth_5k_to_10k} bytes",
            )

    def test_tick_to_chart_concurrent_fanout_and_binance_ws_cache_p95_under_100ms(self):
        urlopen_mock = Mock(side_effect=AssertionError("REST must not be called when WS tick is fresh"))
        provider = BinanceSpotProvider(enabled=True, urlopen=urlopen_mock)

        class FastWs:
            def __init__(self):
                self.received_at: list[float] = []

            async def send_json(self, _payload):
                self.received_at.append(time.perf_counter())

            async def close(self):
                pass

        class SlowWs:
            async def send_json(self, _payload):
                await asyncio.sleep(0.05)

            async def close(self):
                pass

        async def _run() -> list[float]:
            fast_clients = [FastWs() for _ in range(9)]
            slow_client = SlowWs()
            all_ws = [*fast_clients, slow_client]
            clients = [(ws, ({"binance:BTCUSDT"}, set())) for ws in all_ws]
            for ws in all_ws:
                be_app._ws_send_locks[ws] = asyncio.Lock()
                be_app._ws_requested_symbols[ws] = {"binance:BTCUSDT": {"binance:BTCUSDT"}}
            latencies_ms: list[float] = []
            try:
                for i in range(100):
                    t_start = time.perf_counter()
                    provider.ingest_book_ticker(
                        {
                            "s": "BTCUSDT",
                            "b": f"{60000.0 + i * 0.1:.2f}",
                            "a": f"{60000.5 + i * 0.1:.2f}",
                            "E": 1_700_000_000_000 + i * 10,
                        }
                    )
                    ticks = provider.snapshot_ticks({"BTCUSDT"})
                    tick = ticks["BTCUSDT"]
                    snapshots = {
                        "binance:BTCUSDT": {
                            "symbol": "binance:BTCUSDT",
                            "bid": tick["bid"],
                            "ask": tick["ask"],
                            "occurredAt": tick["occurredAt"],
                        }
                    }
                    # Send concurrently; measure delivery to all 9 healthy fast clients
                    send_task = asyncio.create_task(
                        be_app.send_ticks_to_clients(
                            clients, snapshots, include_chart=True, include_watchlist=False
                        )
                    )
                    while any(len(c.received_at) <= i for c in fast_clients):
                        await asyncio.sleep(0.0005)
                    latencies_ms.append((max(c.received_at[i] for c in fast_clients) - t_start) * 1000.0)
                    await send_task
            finally:
                for ws in all_ws:
                    be_app._ws_last_sent_ticks.pop(ws, None)
                    be_app._ws_send_locks.pop(ws, None)
                    be_app._ws_requested_symbols.pop(ws, None)
            return latencies_ms

        latencies = sorted(asyncio.run(_run()))
        p95 = latencies[int(0.95 * len(latencies))]
        self.assertLess(p95, 100.0, f"Tick-to-Chart p95={p95:.2f}ms exceeded 100ms")
        urlopen_mock.assert_not_called()

    def test_sub_minute_cache_does_not_long_cache_truncated_mid_block(self):
        with patch.object(be_app, "mt5") as fake_mt5:
            fake_mt5.tick_candles.return_value = [{"time": 1_700_000_000, "close": 100.0}]
            be_app._second_candle_cache.clear()
            start_ms = 1_700_000_100_000  # not aligned to 900_000ms block
            end_ms = start_ms + 300_000   # partial 5-min slice (< 15-min block_ms)
            before = time.monotonic()
            be_app.read_second_candle_block("XAUUSD", 5, start_ms, end_ms)
            key = (be_app.cache_identity(), "XAUUSD", 5, start_ms, end_ms)
            expiry, _ = be_app._second_candle_cache[key]
            self.assertLess(expiry - before, 10.0)

            # Full aligned closed 15-min block gets 900s TTL
            full_start = (1_700_000_000_000 // 900_000) * 900_000
            full_end = full_start + 900_000
            before2 = time.monotonic()
            be_app.read_second_candle_block("XAUUSD", 5, full_start, full_end)
            key2 = (be_app.cache_identity(), "XAUUSD", 5, full_start, full_end)
            expiry2, _ = be_app._second_candle_cache[key2]
            self.assertGreater(expiry2 - before2, 800.0)

    def test_vn_stock_2h_4h_1w_bucketing_uses_ict_timezone(self):
        # 2026-06-15 (Monday) 09:00 ICT = 2026-06-15 02:00 UTC
        mon_09_ict = int(datetime(2026, 6, 15, 2, 0, tzinfo=timezone.utc).timestamp())
        # 4h ICT bucket: 08:00 ICT = 01:00 UTC
        expected_4h = int(datetime(2026, 6, 15, 1, 0, tzinfo=timezone.utc).timestamp())
        self.assertEqual(_bucket(mon_09_ict, 4 * 3600), expected_4h)

        # 2h ICT bucket: 08:00 ICT = 01:00 UTC
        self.assertEqual(_bucket(mon_09_ict, 2 * 3600), expected_4h)

        # 1w ICT bucket: Sunday 17:00 UTC (= Monday 00:00 ICT) groups into Monday 2026-06-15 week
        sun_17_utc = int(datetime(2026, 6, 14, 17, 0, tzinfo=timezone.utc).timestamp())
        expected_1w = int(datetime(2026, 6, 15, 0, 0, tzinfo=timezone.utc).timestamp())
        self.assertEqual(_bucket(mon_09_ict, _WEEK), expected_1w)
        self.assertEqual(_bucket(sun_17_utc, _WEEK), expected_1w)


if __name__ == "__main__":
    unittest.main()
