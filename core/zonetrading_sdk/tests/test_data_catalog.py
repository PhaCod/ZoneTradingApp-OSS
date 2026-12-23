"""Unit tests for Partitioned Streaming Data Catalog (Issue #45)."""

from __future__ import annotations

from datetime import datetime, timezone
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from zonetrading_sdk.ohlc.catalog import (
    CatalogStats,
    StreamingDataCatalog,
    TradeTick,
    has_duckdb,
    has_pyarrow,
    sanitize_segment,
)
from zonetrading_sdk.ohlc.models import CanonicalBar


def _utc_ts(year: int, month: int, day: int, hour: int = 0, minute: int = 0) -> int:
    return int(datetime(year, month, day, hour, minute, tzinfo=timezone.utc).timestamp())


def _make_bar(ts: int, *, close: float = 100.0, source: str = "binance", timeframe: str = "1m") -> CanonicalBar:
    return CanonicalBar(
        time_sec=ts,
        open=close - 0.5,
        high=close + 1.0,
        low=close - 1.0,
        close=close,
        volume=12.5,
        source=source,
        timeframe=timeframe,
        closed=True,
    )


class TestStreamingDataCatalog(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name) / "catalog"
        self.catalog = StreamingDataCatalog(self.root, backend="auto")

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_hive_partition_layout(self) -> None:
        day1_ts = _utc_ts(2026, 1, 10, 0, 0)
        day2_ts = _utc_ts(2026, 1, 11, 12, 30)
        written = self.catalog.write_bars(
            "binance",
            "spot",
            "BTCUSDT",
            "1m",
            [_make_bar(day1_ts, close=50000.0), _make_bar(day2_ts, close=51000.0)],
        )
        self.assertEqual(written, 2)

        p1 = self.root / "bars" / "binance" / "spot" / "BTCUSDT" / "1m" / "date=2026-01-10" / "part.jsonl.gz"
        p2 = self.root / "bars" / "binance" / "spot" / "BTCUSDT" / "1m" / "date=2026-01-11" / "part.jsonl.gz"
        self.assertTrue(p1.is_file(), f"Missing expected partition file: {p1}")
        self.assertTrue(p2.is_file(), f"Missing expected partition file: {p2}")

        parts = self.catalog.list_partitions("bars", "binance", "spot", "BTCUSDT", "1m")
        self.assertEqual([p["date"] for p in parts], ["2026-01-10", "2026-01-11"])

    def test_partition_pruning_zero_reads_outside_range(self) -> None:
        # Write bars across 5 consecutive UTC dates
        bars = [
            _make_bar(_utc_ts(2026, 2, day, hour=h), close=100.0 + day + h * 0.1)
            for day in range(1, 6)
            for h in (0, 6, 12, 18)
        ]
        self.catalog.write_bars("binance", "futures", "ETHUSDT", "1h", bars)

        opened: list[Path] = []
        stats = CatalogStats()
        start_ts = _utc_ts(2026, 2, 2, 6)
        end_ts = _utc_ts(2026, 2, 3, 12)

        result = self.catalog.query_bars(
            "binance",
            "futures",
            "ETHUSDT",
            "1h",
            start_ts_sec=start_ts,
            end_ts_sec=end_ts,
            stats=stats,
            on_partition_read=opened.append,
        )

        # Only date=2026-02-02 and date=2026-02-03 should be opened
        opened_dates = [p.parent.name for p in opened]
        self.assertEqual(opened_dates, ["date=2026-02-02", "date=2026-02-03"])
        self.assertEqual(stats.partitions_scanned, 2)
        self.assertEqual(stats.partitions_pruned, 3)

        # Exact timestamp bounds check
        expected_ts = [b.time_sec for b in bars if start_ts <= b.time_sec <= end_ts]
        self.assertEqual([b.time_sec for b in result], expected_ts)
        self.assertTrue(all(start_ts <= b.time_sec <= end_ts for b in result))

        # Single-day query inside 5-day dataset scans exactly 1 partition
        opened_single: list[Path] = []
        stats_single = CatalogStats()
        day4_bars = self.catalog.query_bars(
            "binance",
            "futures",
            "ETHUSDT",
            "1h",
            start_ts_sec=_utc_ts(2026, 2, 4, 0),
            end_ts_sec=_utc_ts(2026, 2, 4, 23),
            stats=stats_single,
            on_partition_read=opened_single.append,
        )
        self.assertEqual([p.parent.name for p in opened_single], ["date=2026-02-04"])
        self.assertEqual(stats_single.partitions_scanned, 1)
        self.assertEqual(stats_single.partitions_pruned, 4)
        self.assertEqual(len(day4_bars), 4)

    def test_streaming_append_and_chunked_iteration_20k_bars(self) -> None:
        base_ts = _utc_ts(2026, 3, 1, 0, 0)
        total_bars = 20_160  # 14 full days of 1m bars

        def _bar_stream():
            for i in range(total_bars):
                yield _make_bar(base_ts + i * 60, close=2000.0 + (i % 100) * 0.25)

        written = self.catalog.write_bars(
            "alpaca",
            "equity",
            "AAPL",
            "1m",
            _bar_stream(),
            flush_every=2500,
        )
        self.assertEqual(written, total_bars)

        parts = self.catalog.list_partitions("bars", "alpaca", "equity", "AAPL", "1m")
        self.assertEqual(len(parts), 14)

        # Stream back a 3-day slice in bounded chunks of 500
        slice_start = _utc_ts(2026, 3, 5, 0, 0)
        slice_end = _utc_ts(2026, 3, 7, 23, 59)
        stats = CatalogStats()
        chunk_gen = self.catalog.iter_bars(
            "alpaca",
            "equity",
            "AAPL",
            "1m",
            start_ts_sec=slice_start,
            end_ts_sec=slice_end,
            chunk_size=500,
            stats=stats,
        )
        self.assertTrue(hasattr(chunk_gen, "__next__"))

        count = 0
        max_chunk = 0
        prev_ts = -1
        for chunk in chunk_gen:
            max_chunk = max(max_chunk, len(chunk))
            self.assertLessEqual(len(chunk), 500)
            for bar in chunk:
                self.assertGreaterEqual(bar.time_sec, slice_start)
                self.assertLessEqual(bar.time_sec, slice_end)
                self.assertGreater(bar.time_sec, prev_ts)
                prev_ts = bar.time_sec
                count += 1

        self.assertEqual(count, 3 * 1440)
        self.assertEqual(max_chunk, 500)
        self.assertEqual(stats.partitions_scanned, 3)
        self.assertEqual(stats.partitions_pruned, 11)
        self.assertEqual(stats.records_read, 3 * 1440)

    def test_multiple_appends_and_dedupe(self) -> None:
        ts1 = _utc_ts(2026, 4, 1, 10, 0)
        ts2 = _utc_ts(2026, 4, 1, 10, 1)
        ts3 = _utc_ts(2026, 4, 1, 10, 2)

        self.catalog.write_bars("binance", "spot", "SOLUSDT", "1m", [_make_bar(ts1, close=150.0)])
        self.catalog.write_bars("binance", "spot", "SOLUSDT", "1m", [_make_bar(ts2, close=151.0)])
        loaded = self.catalog.query_bars("binance", "spot", "SOLUSDT", "1m")
        self.assertEqual([b.close for b in loaded], [150.0, 151.0])

        # Dedupe upsert on the single touched partition
        self.catalog.write_bars(
            "binance",
            "spot",
            "SOLUSDT",
            "1m",
            [_make_bar(ts2, close=152.5), _make_bar(ts3, close=153.0)],
            dedupe=True,
        )
        deduped = self.catalog.query_bars("binance", "spot", "SOLUSDT", "1m")
        self.assertEqual([(b.time_sec, b.close) for b in deduped], [(ts1, 150.0), (ts2, 152.5), (ts3, 153.0)])

    def test_ticks_and_orderbooks_roundtrip(self) -> None:
        t1 = _utc_ts(2026, 5, 1, 8, 0)
        t2 = _utc_ts(2026, 5, 2, 8, 0)
        ticks = [
            TradeTick(time_sec=float(t1), price=100.1, qty=2.5, side="buy", trade_id="id-1", symbol="BTCUSDT", source="binance"),
            {"timestamp": t2 * 1000, "price": 101.2, "qty": 1.0, "side": "sell", "trade_id": "id-2"},
        ]
        self.assertEqual(self.catalog.write_ticks("binance", "spot", "BTCUSDT", ticks), 2)

        opened_ticks: list[Path] = []
        tick_chunks = list(
            self.catalog.iter_ticks(
                "binance",
                "spot",
                "BTCUSDT",
                start_ts_sec=t2,
                end_ts_sec=t2,
                on_partition_read=opened_ticks.append,
            )
        )
        flat_ticks = [r for ch in tick_chunks for r in ch]
        self.assertEqual(len(flat_ticks), 1)
        self.assertEqual(flat_ticks[0]["trade_id"], "id-2")
        self.assertEqual([p.parent.name for p in opened_ticks], ["date=2026-05-02"])

        books = [
            {
                "time_sec": t1,
                "bids": [[100.0, 5.0], [99.9, 10.0]],
                "asks": [[100.1, 4.0], [100.2, 8.0]],
                "seq": 1,
            },
            {
                "time_sec": t2,
                "bids": [[101.0, 3.0]],
                "asks": [[101.1, 6.0]],
                "seq": 2,
            },
        ]
        self.assertEqual(self.catalog.write_orderbooks("binance", "spot", "BTCUSDT", books), 2)

        opened_books: list[Path] = []
        book_chunks = list(
            self.catalog.iter_orderbooks(
                "binance",
                "spot",
                "BTCUSDT",
                start_ts_sec=t1,
                end_ts_sec=t1,
                on_partition_read=opened_books.append,
            )
        )
        flat_books = [r for ch in book_chunks for r in ch]
        self.assertEqual(len(flat_books), 1)
        self.assertEqual(flat_books[0]["seq"], 1)
        self.assertEqual(flat_books[0]["bids"], [[100.0, 5.0], [99.9, 10.0]])
        self.assertEqual([p.parent.name for p in opened_books], ["date=2026-05-01"])

    def test_offline_fallback_without_optional_deps(self) -> None:
        with patch("zonetrading_sdk.ohlc.catalog.has_pyarrow", return_value=False):
            auto_cat = StreamingDataCatalog(self.root / "auto_fallback", backend="auto")
            self.assertEqual(auto_cat.resolved_backend, "jsonl_gz")
            ts = _utc_ts(2026, 6, 1, 0, 0)
            auto_cat.write_bars("binance", "spot", "BTCUSDT", "1m", [_make_bar(ts)])
            loaded = auto_cat.query_bars("binance", "spot", "BTCUSDT", "1m")
            self.assertEqual(len(loaded), 1)

        if not has_pyarrow():
            pq_cat = StreamingDataCatalog(self.root / "pq_missing", backend="parquet")
            with self.assertRaises(ImportError):
                pq_cat.write_bars("binance", "spot", "BTCUSDT", "1m", [_make_bar(_utc_ts(2026, 6, 1))])

        if not has_duckdb():
            with self.assertRaises(ImportError):
                self.catalog.query_duckdb("SELECT 1")

    def test_path_traversal_rejected(self) -> None:
        bad_values = [
            "../etc/passwd",
            "..\\windows\\system32",
            "foo/bar",
            "foo\\bar",
            "..",
            ".",
            "bad\x00name",
            "",
            "   ",
        ]
        for bad in bad_values:
            with self.subTest(bad=bad):
                with self.assertRaises(ValueError):
                    sanitize_segment(bad)
                with self.assertRaises(ValueError):
                    self.catalog.write_bars(bad, "spot", "BTCUSDT", "1m", [_make_bar(_utc_ts(2026, 7, 1))])
                with self.assertRaises(ValueError):
                    self.catalog.query_bars("binance", bad, "BTCUSDT", "1m")
                with self.assertRaises(ValueError):
                    self.catalog.query_bars("binance", "spot", bad, "1m")
                with self.assertRaises(ValueError):
                    self.catalog.query_bars("binance", "spot", "BTCUSDT", bad)

    def test_local_market_data_cache_roundtrip(self) -> None:
        from BE.market_data.local_cache import LocalMarketDataCache

        users_db = Path(self._tmp.name) / "users.db"
        cache_dir = Path(self._tmp.name) / "local_cache"
        with patch.dict(os.environ, {"OPENCHARTS_USERS_DB": str(users_db)}):
            src_cache = LocalMarketDataCache(root_dir=cache_dir, backend="jsonl_gz")
            dst_cache = LocalMarketDataCache(root_dir=Path(self._tmp.name) / "local_cache_dst", backend="jsonl_gz")

            bars = [
                _make_bar(_utc_ts(2026, 8, day, hour=12), close=3000.0 + day, source="binance", timeframe="1h")
                for day in (1, 2, 3)
            ]
            src_cache.save_series("binance", "ETHUSDT", "1h", bars)

            exported = self.catalog.export_from_local_cache(
                src_cache,
                "binance",
                "ETHUSDT",
                "1h",
                market="spot",
            )
            self.assertEqual(exported, 3)

            imported = self.catalog.import_to_local_cache(
                dst_cache,
                "binance",
                "spot",
                "ETHUSDT",
                "1h",
                start_ts_sec=_utc_ts(2026, 8, 2, 0),
                end_ts_sec=_utc_ts(2026, 8, 3, 23),
            )
            self.assertEqual(imported, 2)

            reloaded = dst_cache.load_series("binance", "ETHUSDT", "1h")
            self.assertEqual(len(reloaded), 2)
            self.assertEqual([b.close for b in reloaded], [3002.0, 3003.0])


if __name__ == "__main__":
    unittest.main()
