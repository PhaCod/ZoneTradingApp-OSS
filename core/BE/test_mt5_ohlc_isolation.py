"""Unit and concurrency tests for per-terminal MT5 lock isolation and the OhlcMerger bridge.

Runs cleanly in system Python with zero heavy dependencies and without ``MetaTrader5``
installed. All external I/O (MT5 handles, Binance/VN-Stock HTTP) is mocked.
"""

from __future__ import annotations

import io
import json
import sys
import threading
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from BE import mt5_instances
from BE.market_data.binance_provider import BinanceSpotProvider
from BE.market_data.mt5_provider import Mt5Provider
from BE.market_data.ohlc_bridge import (
    detect_candle_gaps,
    merge_backfill_candles,
    normalize_candles,
)
from BE.market_data.vn_provider import VnStockProvider
from zonetrading_sdk.fallback import override_flags
from zonetrading_sdk.ohlc.merger import OhlcMerger


class _FakeHttpResponse:
    def __init__(self, payload: object, headers: dict[str, str] | None = None) -> None:
        self._body = json.dumps(payload).encode("utf-8")
        self.headers = headers or {}

    def read(self) -> bytes:
        return self._body

    def __enter__(self) -> _FakeHttpResponse:
        return self

    def __exit__(self, *_args: object) -> None:
        return None


class _FakeHandle:
    def __init__(self, instance_id: str, *, role: str = "both", connected: bool = True) -> None:
        self.id = instance_id
        self.role = role
        self.connected = connected
        self.calls: list[tuple[str, dict | None]] = []

    def descriptor(self) -> dict[str, object]:
        return {
            "id": self.id,
            "name": f"Terminal {self.id}",
            "role": self.role,
            "status": "connected" if self.connected else "offline",
            "connected": self.connected,
            "account": None,
        }

    def call(
        self,
        method: str,
        params: dict | None = None,
        timeout: float | None = None,
    ) -> object:
        self.calls.append((method, params))
        if method == "tick":
            return {"symbol": (params or {}).get("symbol", "XAUUSD"), "bid": 2500.0, "ask": 2500.2}
        if method == "mt5":
            return {"login": 12345, "server": "Demo-Server", "balance": 10000.0}
        if method == "candles":
            return {
                "symbol": (params or {}).get("symbol", "XAUUSD"),
                "timeframe": (params or {}).get("label", "1m"),
                "candles": [
                    {
                        "time": 1_700_000_060,
                        "timestamp": "2023-11-14T22:14:20+00:00",
                        "open": 2500.0,
                        "high": 2501.0,
                        "low": 2499.0,
                        "close": 2500.5,
                        "volume": 10.0,
                    }
                ],
            }
        return []


class Mt5LockIsolationTests(unittest.TestCase):
    def tearDown(self) -> None:
        for instance_id in ("terma", "termb", "a", "b"):
            mt5_instances.unregister_handle(instance_id)
            mt5_instances.release_terminal_lock(instance_id)

    def test_no_metatrader5_imported_at_module_import(self) -> None:
        self.assertNotIn("MetaTrader5", sys.modules)

    def test_terminal_lock_registry_allocates_distinct_locks_and_releases(self) -> None:
        registry = mt5_instances.TerminalLockRegistry()
        lock_a = registry.get("a")
        lock_a_again = registry.get("a")
        lock_b = registry.get("b")

        self.assertIs(lock_a, lock_a_again)
        self.assertIsNot(lock_a, lock_b)

        registry.release("a")
        lock_a_fresh = registry.get("a")
        self.assertIsNot(lock_a, lock_a_fresh)

    def test_instance_provider_and_remote_mt5_share_own_lock_and_release_on_unregister(self) -> None:
        handle_a = _FakeHandle("terma")
        handle_b = _FakeHandle("termb")
        mt5_instances.register_handle(handle_a)
        mt5_instances.register_handle(handle_b)

        provider_a = mt5_instances.Mt5InstanceProvider(handle_a)
        remote_a = mt5_instances.RemoteMt5(handle_a)
        provider_b = mt5_instances.Mt5InstanceProvider(handle_b)
        remote_b = mt5_instances.RemoteMt5(handle_b)

        self.assertIs(provider_a.lock, mt5_instances.get_terminal_lock("terma"))
        self.assertIs(remote_a.lock, provider_a.lock)
        self.assertIs(provider_b.lock, mt5_instances.get_terminal_lock("termb"))
        self.assertIs(remote_b.lock, provider_b.lock)
        self.assertIsNot(provider_a.lock, provider_b.lock)

        old_lock_a = provider_a.lock
        mt5_instances.unregister_handle("terma")
        self.assertIsNot(mt5_instances.get_terminal_lock("terma"), old_lock_a)

    def test_hung_terminal_a_does_not_block_terminal_b_or_binance_or_vn_stock(self) -> None:
        handle_a = _FakeHandle("a")
        handle_b = _FakeHandle("b")
        mt5_instances.register_handle(handle_a)
        mt5_instances.register_handle(handle_b)

        provider_b = mt5_instances.Mt5InstanceProvider(handle_b)
        remote_b = mt5_instances.RemoteMt5(handle_b)

        # Mocked Binance & VN-Stock providers (zero network I/O)
        binance_rows = [
            [1_700_000_000_000, "100.0", "105.0", "99.0", "104.0", "12.5"],
            [1_700_000_060_000, "104.0", "106.0", "103.0", "105.5", "8.0"],
        ]
        binance = BinanceSpotProvider(
            urlopen=lambda _req, _timeout: _FakeHttpResponse(binance_rows)
        )
        vn_payload = {
            "t": [1_700_000_000, 1_700_000_060],
            "o": [25.0, 25.5],
            "h": [26.0, 26.2],
            "l": [24.8, 25.1],
            "c": [25.5, 26.0],
            "v": [1000, 1200],
        }
        vn = VnStockProvider(
            urlopen=lambda _req, _timeout: _FakeHttpResponse(vn_payload),
            clock=lambda: 1_700_000_500.0,
        )
        vn._kinds["FPT"] = "stock"

        lock_a = mt5_instances.get_terminal_lock("a")
        acquired = threading.Event()
        hold_seconds = 0.4

        def hold_terminal_a() -> None:
            with lock_a:
                acquired.set()
                time.sleep(hold_seconds)

        holder = threading.Thread(target=hold_terminal_a, daemon=True)
        holder.start()
        self.assertTrue(acquired.wait(timeout=1.0), "Holder failed to acquire terminal A lock")

        t0 = time.monotonic()
        # Terminal B lock, market provider, and remote MT5 call must NOT block on A.
        with mt5_instances.get_terminal_lock("b"):
            pass
        tick_b = provider_b.get_tick("EURUSD")
        acct_b = remote_b.account_info()
        binance_res = binance.get_candles(
            "BTCUSDT", "1m", limit=10, from_ms=None, to_ms=None, strict=False
        )
        vn_res = vn.get_candles(
            "FPT", "1m", limit=10, from_ms=None, to_ms=None, strict=False
        )
        elapsed = time.monotonic() - t0

        self.assertEqual(tick_b["symbol"], "EURUSD")
        self.assertEqual(acct_b.login, 12345)
        self.assertEqual(len(binance_res["candles"]), 2)
        self.assertEqual(len(vn_res["candles"]), 2)
        self.assertLess(
            elapsed,
            0.1,
            f"Terminal B / Binance / VN-Stock blocked behind hung terminal A ({elapsed:.3f}s)",
        )

        # Verify a second operation on terminal A DOES wait for A's lock.
        t_a = time.monotonic()
        with mt5_instances.get_terminal_lock("a"):
            waited_a = time.monotonic() - t_a
        self.assertGreaterEqual(waited_a, 0.15)
        holder.join(timeout=2.0)


class OhlcBridgeTests(unittest.TestCase):
    def test_normalize_candles_ms_and_sec_dedupe_sort_and_invariants(self) -> None:
        raw = [
            # Out-of-order millisecond timestamp with inverted high/low & negative volume
            {
                "time": 1_700_000_120_000,
                "open": 100.0,
                "high": 98.0,
                "low": 105.0,
                "close": 102.0,
                "volume": -5.0,
            },
            # Duplicate timestamp: forming bar followed by closed bar (closed must win)
            {
                "time": 1_700_000_060,
                "open": 99.0,
                "high": 100.0,
                "low": 98.5,
                "close": 99.2,
                "volume": 3.0,
                "closed": False,
            },
            {
                "time": 1_700_000_060_000,
                "open": 99.0,
                "high": 101.0,
                "low": 98.5,
                "close": 100.5,
                "volume": 10.0,
                "closed": True,
            },
            # Earliest bar
            {
                "time": 1_700_000_000,
                "open": 95.0,
                "high": 99.5,
                "low": 94.0,
                "close": 99.0,
                "volume": 7.0,
            },
        ]

        with override_flags(sdk=True):
            out = normalize_candles(raw, source="binance", timeframe="1m")
        self.assertEqual([bar["time"] for bar in out], [1_700_000_000, 1_700_000_060, 1_700_000_120])
        # Closed bar won the duplicate at 1_700_000_060
        self.assertEqual(out[1]["close"], 100.5)
        self.assertEqual(out[1]["volume"], 10.0)
        # OHLC invariants enforced on bar at 1_700_000_120
        self.assertEqual(out[2]["high"], 105.0)
        self.assertEqual(out[2]["low"], 98.0)
        self.assertEqual(out[2]["volume"], 0.0)
        self.assertIn("timestamp", out[0])
        self.assertTrue(out[0]["timestamp"].endswith("+00:00"))

    def test_merge_backfill_candles_fills_reconnect_gap_with_zero_duplicates(self) -> None:
        base = 1_700_000_000
        # Existing stream has a 2-bar gap at +60 and +120, plus a forming bar at +180
        existing = [
            {"time": base, "open": 10, "high": 11, "low": 9, "close": 10.5, "volume": 1},
            {
                "time": base + 180,
                "open": 12,
                "high": 12.5,
                "low": 11.8,
                "close": 12.1,
                "volume": 2,
                "closed": False,
            },
        ]
        with override_flags(sdk=True):
            gaps_before = detect_candle_gaps(existing, timeframe="1m", source="binance")
            self.assertEqual(len(gaps_before), 1)
            self.assertEqual(gaps_before[0]["missingBars"], 2)

            # Backfill arrives with overlapping base, missing +60/+120, and closed +180
            incoming = [
                {"time": base * 1000, "open": 10, "high": 11, "low": 9, "close": 10.5, "volume": 1},
                {"time": (base + 60) * 1000, "open": 10.5, "high": 11.5, "low": 10.2, "close": 11.2, "volume": 3},
                {"time": (base + 120) * 1000, "open": 11.2, "high": 12.2, "low": 11.0, "close": 12.0, "volume": 4},
                {
                    "time": (base + 180) * 1000,
                    "open": 12,
                    "high": 13.0,
                    "low": 11.8,
                    "close": 12.9,
                    "volume": 9,
                    "closed": True,
                },
            ]

            merged = merge_backfill_candles(existing, incoming, source="binance", timeframe="1m")
            self.assertEqual(
                [bar["time"] for bar in merged],
                [base, base + 60, base + 120, base + 180],
            )
            # Closed backfill bar replaced forming bar at +180
            self.assertEqual(merged[-1]["close"], 12.9)
            self.assertEqual(merged[-1]["volume"], 9.0)
            # Zero gaps remaining after backfill
            self.assertEqual(detect_candle_gaps(merged, timeframe="1m", source="binance"), [])

    def test_sdk_disabled_fallback_bypasses_ohlc_merger(self) -> None:
        raw = [
            {"time": 200, "open": 2, "high": 3, "low": 1, "close": 2.5, "volume": 5},
            {"time": 100, "open": 1, "high": 2, "low": 0.5, "close": 1.5, "volume": 4},
        ]
        incoming = [
            {"time": 200, "open": 2, "high": 4, "low": 1, "close": 3.5, "volume": 9},
            {"time": 300, "open": 3.5, "high": 4, "low": 3, "close": 3.8, "volume": 6},
        ]

        with override_flags(sdk=False):
            with patch.object(
                OhlcMerger, "merge_bars", side_effect=AssertionError("OhlcMerger must not be called")
            ), patch.object(
                OhlcMerger, "detect_gaps", side_effect=AssertionError("OhlcMerger must not be called")
            ):
                # normalize_candles returns list(candles) unchanged
                unchanged = normalize_candles(raw, source="binance", timeframe="1m")
                self.assertEqual(unchanged, raw)

                # merge_backfill_candles falls back to basic timestamp dedupe/sort
                merged = merge_backfill_candles(raw, incoming, source="binance", timeframe="1m")
                self.assertEqual([b["time"] for b in merged], [100, 200, 300])
                self.assertEqual(merged[1]["close"], 3.5)

                # detect_candle_gaps returns [] without touching OhlcMerger
                self.assertEqual(detect_candle_gaps(merged, timeframe="1m", source="binance"), [])


class ProviderBridgeIntegrationTests(unittest.TestCase):
    def test_mt5_provider_normalizes_candles_and_preserves_schema(self) -> None:
        fake_bridge = SimpleNamespace(
            candles=lambda code, tf, limit, f_ms, t_ms, strict: {
                "symbol": code,
                "timeframe": tf,
                "candles": [
                    {
                        "time": 1_700_000_060_000,
                        "timestamp": "2023-11-14T22:14:20+00:00",
                        "open": 1.1,
                        "high": 1.2,
                        "low": 1.0,
                        "close": 1.15,
                        "volume": 50.0,
                    },
                    {
                        "time": 1_700_000_000,
                        "timestamp": "2023-11-14T22:13:20+00:00",
                        "open": 1.0,
                        "high": 1.12,
                        "low": 0.99,
                        "close": 1.1,
                        "volume": 40.0,
                    },
                    {
                        "time": 1_700_000_060,
                        "timestamp": "2023-11-14T22:14:20+00:00",
                        "open": 1.1,
                        "high": 1.25,
                        "low": 1.0,
                        "close": 1.2,
                        "volume": 65.0,
                    },
                ],
            }
        )
        provider = Mt5Provider(fake_bridge)  # type: ignore[arg-type]
        with override_flags(sdk=True):
            payload = provider.get_candles(
                "EURUSD", "1m", limit=10, from_ms=None, to_ms=None, strict=False
            )
        self.assertEqual(payload["symbol"], "EURUSD")
        self.assertEqual(payload["timeframe"], "1m")
        self.assertEqual([c["time"] for c in payload["candles"]], [1_700_000_000, 1_700_000_060])
        self.assertEqual(payload["candles"][1]["close"], 1.2)

    def test_binance_and_vn_providers_preserve_schema_with_sdk_enabled_and_disabled(self) -> None:
        binance_rows = [
            [1_700_000_060_000, "104.0", "106.0", "103.0", "105.5", "8.0"],
            [1_700_000_000_000, "100.0", "105.0", "99.0", "104.0", "12.5"],
        ]
        binance = BinanceSpotProvider(
            urlopen=lambda _req, _timeout: _FakeHttpResponse(binance_rows)
        )
        vn_payload = {
            "t": [1_700_000_060, 1_700_000_000],
            "o": [25.5, 25.0],
            "h": [26.2, 26.0],
            "l": [25.1, 24.8],
            "c": [26.0, 25.5],
            "v": [1200, 1000],
        }
        vn = VnStockProvider(
            urlopen=lambda _req, _timeout: _FakeHttpResponse(vn_payload),
            clock=lambda: 1_700_000_500.0,
        )
        vn._kinds["VCB"] = "stock"

        for enabled in (True, False):
            with override_flags(sdk=enabled):
                b_out = binance.get_candles(
                    "BTCUSDT", "1m", limit=10, from_ms=None, to_ms=None, strict=False
                )
                v_out = vn.get_candles(
                    "VCB", "1m", limit=10, from_ms=None, to_ms=None, strict=False
                )
                self.assertEqual(set(b_out.keys()), {"symbol", "timeframe", "candles"})
                self.assertEqual(set(v_out.keys()), {"symbol", "timeframe", "candles"})
                self.assertEqual(len(b_out["candles"]), 2)
                self.assertEqual(len(v_out["candles"]), 2)
                if enabled:
                    self.assertEqual(
                        [c["time"] for c in b_out["candles"]],
                        [1_700_000_000, 1_700_000_060],
                    )
                    self.assertEqual(
                        [c["time"] for c in v_out["candles"]],
                        [1_700_000_000, 1_700_000_060],
                    )


if __name__ == "__main__":
    unittest.main()
