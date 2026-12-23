"""Issue #56 & #57: Canonical instrument_id, Disambiguation, Shared Resilience & Live @bookTicker WS."""

from __future__ import annotations

import json
import os
import queue
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from BE.market_data.binance_provider import (
    BinanceBookTickerSubscriber,
    BinanceFuturesProvider,
    BinanceSpotProvider,
)
from BE.market_data.local_cache import LocalMarketDataCache
from BE.market_data.symbols import canonical_instrument_id, parse_instrument_id
from zonetrading_sdk.capabilities import ExecutionCapabilities
from zonetrading_sdk.connectors.base import (
    ClockSync,
    ProviderCircuitBreaker,
    WeightAwareRateLimiter,
)
from zonetrading_sdk.errors import BrokerUnavailableError, RateLimitedError
from zonetrading_sdk.execution.registry import ConnectorRegistry
from zonetrading_sdk.execution.router import ExecutionRouter
from zonetrading_sdk.models import (
    AccountSnapshot,
    AmbiguousInstrumentError,
    ExecutionReceipt,
    InstrumentId,
    InstrumentRegistry,
    InstrumentSpec,
    OrderRequest,
    SymbolSpec,
    resolve_underlying,
)


class _DummyConnector:
    provider_id = "dnse"
    account_id = "paper1"

    def capabilities(self) -> ExecutionCapabilities:
        return ExecutionCapabilities()

    def get_account_snapshot(self) -> AccountSnapshot:
        return AccountSnapshot(
            provider_id="dnse",
            account_id="paper1",
            trade_mode="PAPER",
            currency="VND",
            balance=100_000_000.0,
            equity=100_000_000.0,
            margin=0.0,
            free_margin=100_000_000.0,
            unrealized_pnl=0.0,
        )

    def get_symbol_spec(self, symbol: str) -> SymbolSpec:
        return SymbolSpec(
            symbol=symbol,
            min_qty=100.0,
            qty_step=100.0,
            max_qty=100_000.0,
            tick_size=100.0,
            contract_size=1.0,
            quote_currency="VND",
        )

    def get_positions(self) -> list:
        return []

    def place_order(self, req: OrderRequest) -> ExecutionReceipt:
        return ExecutionReceipt(
            client_order_id=req.client_order_id,
            broker_order_id="DNSE-1",
            status="FILLED",
            filled_qty=req.quantity,
            avg_fill_price=72_500.0,
        )


class _FakeWsSession:
    def __init__(self, frames: queue.Queue, *, drop_after: int | None = None) -> None:
        self._frames = frames
        self._drop_after = drop_after
        self._sent = 0

    def __enter__(self) -> "_FakeWsSession":
        return self

    def __exit__(self, *_args) -> None:
        return None

    def recv(self, timeout: float = 0.25) -> str:
        if self._drop_after is not None and self._sent >= self._drop_after:
            raise ConnectionResetError("Simulated WS drop")
        try:
            item = self._frames.get(timeout=timeout)
        except queue.Empty:
            raise TimeoutError from None
        self._sent += 1
        return item


class Issue56CanonicalInstrumentTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self._env = patch.dict(
            os.environ,
            {"OPENCHARTS_USERS_DB": str(Path(self._tmp.name) / "issue56.sqlite")},
        )
        self._env.start()
        self.addCleanup(self._env.stop)

    def test_zero_cross_provider_collision_and_ambiguous_bare_symbol_blocked(self) -> None:
        # 1. Canonical 3-part grammar alignment between SDK and BE/market_data/symbols.py
        specs = [
            InstrumentSpec(
                instrument_id=InstrumentId.parse(canonical_instrument_id("dnse", "stock", "VNM")),
                raw_symbol="VNM",
                underlying=resolve_underlying("dnse:stock:VNM"),
                tick_size=100.0,
                min_lot=100.0,
                lot_step=100.0,
                quote_currency="VND",
            ),
            InstrumentSpec(
                instrument_id=InstrumentId.parse("alpaca:stock:VNM"),
                raw_symbol="VNM",
                underlying=resolve_underlying("alpaca:stock:VNM"),
                tick_size=0.01,
                min_lot=1.0,
                lot_step=1.0,
                quote_currency="USD",
            ),
            InstrumentSpec(
                instrument_id=InstrumentId.parse("binance:spot:BTCUSDT"),
                raw_symbol="BTCUSDT",
                underlying=resolve_underlying("binance:spot:BTCUSDT"),
                quote_currency="USDT",
            ),
            InstrumentSpec(
                instrument_id=InstrumentId.parse("binance:futures:BTCUSDT"),
                raw_symbol="BTCUSDT",
                underlying=resolve_underlying("binance:futures:BTCUSDT"),
                quote_currency="USDT",
            ),
            InstrumentSpec(
                instrument_id=InstrumentId.parse("mt5:icmarkets:XAUUSD.raw"),
                raw_symbol="XAUUSD.raw",
                underlying=resolve_underlying("mt5:icmarkets:XAUUSD.raw"),
                quote_currency="USD",
            ),
            InstrumentSpec(
                instrument_id=InstrumentId.parse("binance:futures:XAUUSDT"),
                raw_symbol="XAUUSDT",
                underlying=resolve_underlying("binance:futures:XAUUSDT"),
                quote_currency="USDT",
            ),
        ]
        self.assertEqual(parse_instrument_id("dnse:stock:VNM"), ("dnse", "stock", "VNM"))

        inst_reg = InstrumentRegistry()
        registered_ids = [inst_reg.register(s) for s in specs]
        self.assertEqual(len(set(registered_ids)), len(specs))

        # 2. LocalMarketDataCache: zero collision between dnse:stock:VNM (72,500 VND) and alpaca:stock:VNM (12.5 USD)
        from zonetrading_sdk.ohlc.models import CanonicalBar

        cache = LocalMarketDataCache(root_dir=Path(self._tmp.name) / "ohlcv")
        cache.save_series(
            "dnse-stock",
            "VNM",
            "1d",
            [CanonicalBar(time_sec=1700000000, open=72000, high=73000, low=71500, close=72500, volume=10000, timeframe="1d", source="dnse-stock")],
        )
        cache.save_series(
            "alpaca-stock",
            "VNM",
            "1d",
            [CanonicalBar(time_sec=1700000000, open=12.2, high=12.8, low=12.1, close=12.5, volume=5000, timeframe="1d", source="alpaca-stock")],
        )
        cache.save_series(
            "binance",
            "BTCUSDT",
            "1h",
            [CanonicalBar(time_sec=1700000000, open=90000, high=90500, low=89900, close=90100, volume=100, timeframe="1h", source="binance")],
        )
        cache.save_series(
            "binance-futures",
            "BTCUSDT",
            "1h",
            [CanonicalBar(time_sec=1700000000, open=90200, high=90700, low=90100, close=90450, volume=400, timeframe="1h", source="binance-futures")],
        )
        self.assertEqual(cache.load_series("dnse-stock", "VNM", "1d")[0].close, 72500)
        self.assertEqual(cache.load_series("alpaca-stock", "VNM", "1d")[0].close, 12.5)
        self.assertEqual(cache.load_series("binance", "BTCUSDT", "1h")[0].close, 90100)
        self.assertEqual(cache.load_series("binance-futures", "BTCUSDT", "1h")[0].close, 90450)

        # 3. Ambiguous bare symbols ("VNM", "BTCUSDT") blocked with 409 in ExecutionRouter
        conn_reg = ConnectorRegistry()
        conn_reg.register(_DummyConnector())
        router = ExecutionRouter(conn_reg, instrument_registry=inst_reg)

        for bare in ("VNM", "BTCUSDT"):
            with self.assertRaises(AmbiguousInstrumentError) as ctx:
                router.submit_order(
                    "alice-56",
                    "dnse:paper1",
                    OrderRequest(
                        client_order_id=f"ambig-{bare}",
                        symbol=bare,
                        side="BUY",
                        order_type="MARKET",
                        quantity=100.0,
                        stop_loss=70000.0,
                        expected_trade_mode="PAPER",
                    ),
                )
            self.assertEqual(ctx.exception.status_code, 409)
            self.assertEqual(ctx.exception.code, "ambiguous_instrument")
            self.assertEqual(len(ctx.exception.candidates), 2)

        # Explicit canonical instrument_id resolves cleanly
        resolved = inst_reg.resolve("dnse:stock:VNM")
        self.assertIsNotNone(resolved)
        self.assertEqual(resolved.quote_currency, "VND")

        # 4. Cross-provider underlying grouping ("XAU" combines MT5 IC Markets + Binance Futures)
        grouped = inst_reg.group_by_underlying()
        xau_ids = {s.canonical_id for s in grouped["XAU"]}
        self.assertEqual(xau_ids, {"mt5:icmarkets:XAUUSD.raw", "binance:futures:XAUUSDT"})
        print("BENCH_ISSUE56_COLLISIONS=0 ambiguous_blocked=2/2 (100%) xau_grouped=2")


class Issue57ResilienceAndLiveBookTickerTests(unittest.TestCase):
    def test_rate_limiter_429_circuit_breaker_isolation_and_clock_sync(self) -> None:
        now = [1000.0]
        clock = lambda: now[0]

        # 1. Weight-Aware Rate Limiter: Provider A hits 429 Retry-After; Provider B unaffected (0 cascading)
        rl_a = WeightAwareRateLimiter("binance-spot", weight_limit_per_min=100, clock=clock)
        rl_b = WeightAwareRateLimiter("dnse-stock", weight_limit_per_min=100, clock=clock)
        rl_a.observe_headers({"X-MBX-USED-WEIGHT-1M": "95", "Retry-After": "15"}, status_code=429)

        with self.assertRaises(RateLimitedError):
            rl_a.acquire(1)
        # Provider B still 100% healthy
        for _ in range(10):
            rl_b.acquire(1)
        # Provider A recovers after Retry-After + window roll
        now[0] += 61.0
        rl_a.acquire(1)

        # 2. Per-Provider Circuit Breaker: 503 storm opens Provider A only; half-open recovers cleanly
        cb_a = ProviderCircuitBreaker(
            "binance-spot", failure_threshold=3, base_backoff_sec=2.0, jitter_ratio=0.0, clock=clock
        )
        cb_b = ProviderCircuitBreaker(
            "alpaca-stock", failure_threshold=3, base_backoff_sec=2.0, jitter_ratio=0.0, clock=clock
        )
        for _ in range(3):
            cb_a.record_failure()
        self.assertEqual(cb_a.state, "OPEN")
        with self.assertRaises(BrokerUnavailableError):
            cb_a.before_call()
        # Provider B completely unaffected
        cb_b.before_call()
        self.assertEqual(cb_b.state, "CLOSED")

        # Advance past backoff -> HALF_OPEN -> success -> CLOSED
        now[0] += 2.5
        self.assertEqual(cb_a.state, "HALF_OPEN")
        cb_a.before_call()
        cb_a.record_success()
        self.assertEqual(cb_a.state, "CLOSED")

        # 3. Auto Clock Sync compensates -3500ms local drift
        local_ms = [1_700_000_000_000]
        cs = ClockSync(
            "binance-futures",
            fetcher=lambda: local_ms[0] - 3500,
            local_time_ms=lambda: local_ms[0],
            clock=clock,
        )
        offset = cs.sync(force=True)
        self.assertEqual(offset, -3500)
        self.assertEqual(cs.synced_timestamp_ms(), local_ms[0] - 3500)
        print("BENCH_ISSUE57_ISOLATION: provider_a=429/OPEN provider_b=100%_OK clock_offset=-3500ms")

    def test_multiplexed_book_ticker_ws_10_clients_1_connection_0_rest_and_p95_under_100ms(self) -> None:
        rest_calls = [0]

        def fake_urlopen(req, timeout):
            rest_calls[0] += 1
            body = json.dumps({"symbol": "BTCUSDT", "bidPrice": "90001.0", "askPrice": "90002.0"}).encode()

            class _Resp:
                headers = {"X-MBX-USED-WEIGHT-1M": "2"}
                def __enter__(self): return self
                def __exit__(self, *a): return None
                def read(self): return body

            return _Resp()

        spot = BinanceSpotProvider(enabled=True, urlopen=fake_urlopen)
        futures = BinanceFuturesProvider(enabled=True, urlopen=fake_urlopen)
        self.assertIn("btcusdt@bookTicker", futures.book_ticker_stream_url(["BTCUSDT"]))

        frame_queue: queue.Queue[str] = queue.Queue()
        sub = spot.book_ticker_subscriber(ws_connect=lambda _url: _FakeWsSession(frame_queue))

        try:
            # 10 concurrent chart tabs subscribe to BTCUSDT -> MUST open only 1 upstream WS!
            for idx in range(10):
                sub.subscribe("BTCUSDT", f"tab-{idx}")

            deadline = time.monotonic() + 2.0
            while not sub.is_connected and time.monotonic() < deadline:
                time.sleep(0.01)
            self.assertTrue(sub.is_connected)
            self.assertEqual(sub.connection_count, 1)

            # Feed 200 @bookTicker frames and measure tick-to-chart latency
            latencies_ms: list[float] = []
            for i in range(200):
                bid = 90000.0 + i * 0.5
                t0 = time.perf_counter()
                frame_queue.put(
                    json.dumps(
                        {
                            "stream": "btcusdt@bookTicker",
                            "data": {"s": "BTCUSDT", "b": str(bid), "a": str(bid + 0.5), "E": int(time.time() * 1000)},
                        }
                    )
                )
                # Poll until ingested
                wait_end = time.monotonic() + 1.0
                while time.monotonic() < wait_end:
                    tick = spot.get_tick("BTCUSDT") if spot._ws_ticks.get("BTCUSDT") else None
                    if tick and tick["bid"] == bid:
                        break
                    time.sleep(0.0005)
                latencies_ms.append((time.perf_counter() - t0) * 1000.0)

            latencies_ms.sort()
            p95_ms = latencies_ms[int(len(latencies_ms) * 0.95)]
            self.assertEqual(sub.connection_count, 1)
            self.assertEqual(rest_calls[0], 0)
            self.assertLess(p95_ms, 100.0)
            print(
                f"BENCH_ISSUE57_WS_TICK_P95_MS={p95_ms:.2f}ms "
                f"(target < 100ms, ws_conns={sub.connection_count}/10_clients, rest_calls={rest_calls[0]})"
            )
        finally:
            sub.stop()

        # Verify clean REST fallback when WS tick expires (> 5s stale)
        with spot._lock:
            spot._ws_ticks["BTCUSDT"] = (time.monotonic() - 10.0, {"bid": 1.0, "ask": 2.0, "occurredAt": 1})
        fallback_tick = spot.get_tick("BTCUSDT")
        self.assertEqual(fallback_tick["bid"], 90001.0)
        self.assertEqual(rest_calls[0], 1)


if __name__ == "__main__":
    unittest.main()
