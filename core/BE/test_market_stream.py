import asyncio
import threading
import unittest
from unittest.mock import AsyncMock, patch

from fastapi import WebSocketDisconnect
from BE import app as bridge


class FakeSocket:
    def __init__(self):
        self.accept = AsyncMock()
        self.send_json = AsyncMock()
        self.close = AsyncMock()
        self.receive_json = AsyncMock(
            side_effect=[
                {"chartSymbols": ["XAUUSD"], "watchlistSymbols": ["EURUSD"]},
                WebSocketDisconnect(),
            ]
        )


class MarketStreamTests(unittest.IsolatedAsyncioTestCase):
    async def test_stream_delivers_fast_source_while_another_terminal_is_blocked(self):
        socket = FakeSocket()
        bridge._ws_clients[socket] = ({"slow:EURUSD", "fast:XAUUSD"}, set())
        bridge._ws_send_locks[socket] = asyncio.Lock()
        bridge._ws_last_chart_poll[socket] = 0
        release = threading.Event()
        entered = threading.Event()
        delivered = asyncio.Event()

        def snapshot(symbols):
            if "slow:EURUSD" in symbols:
                entered.set()
                release.wait(3)
            return {
                symbol: {
                    "eventType": "MarketTick",
                    "symbol": symbol,
                    "bid": 1,
                    "ask": 2,
                    "occurredAt": 3,
                }
                for symbol in symbols
            }

        async def send(event):
            if event.get("symbol") == "fast:XAUUSD":
                delivered.set()

        socket.send_json.side_effect = send
        with patch.object(
            bridge.market_registry, "parse", side_effect=lambda s: s.split(":")
        ), patch.object(bridge, "snapshot_market_ticks", side_effect=snapshot):
            task = asyncio.create_task(bridge.stream_mt5_ticks())
            try:
                await asyncio.wait_for(delivered.wait(), 1)
                self.assertTrue(entered.is_set())
                self.assertFalse(release.is_set())
            finally:
                release.set()
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await task

    async def asyncTearDown(self):
        for socket in list(bridge._ws_clients):
            await bridge.remove_ws_client(socket)

    async def test_subscription_resolves_off_event_loop_and_cleans_up_heartbeat(self):
        socket = FakeSocket()
        main_thread = threading.get_ident()
        worker_threads = []

        def resolve(chart, watchlist):
            worker_threads.append(threading.get_ident())
            return set(chart), set(watchlist)

        with patch.object(
            bridge, "resolve_market_subscription", side_effect=resolve
        ), patch.object(bridge, "snapshot_market_ticks", return_value={}):
            await bridge.mt5_socket(socket)
        self.assertEqual(len(worker_threads), 1)
        self.assertNotEqual(worker_threads[0], main_thread)
        self.assertNotIn(socket, bridge._ws_clients)
        self.assertNotIn(socket, bridge._ws_send_locks)
        self.assertFalse(
            any(
                task.get_coro().__name__ == "market_heartbeat"
                for task in asyncio.all_tasks()
            )
        )

    async def test_heartbeat_does_not_wait_for_mt5_or_a_changed_quote(self):
        socket = FakeSocket()
        bridge._ws_clients[socket] = ({"XAUUSD"}, set())
        bridge._ws_send_locks[socket] = asyncio.Lock()
        release_mt5 = threading.Event()
        entered_mt5 = threading.Event()
        heartbeat_sent = asyncio.Event()

        def slow_mt5():
            entered_mt5.set()
            release_mt5.wait(2)

        async def send(message):
            self.assertEqual(message, {"eventType": "MarketHeartbeat"})
            heartbeat_sent.set()

        socket.send_json.side_effect = send
        worker = asyncio.create_task(asyncio.to_thread(slow_mt5))
        heartbeat = asyncio.create_task(bridge.market_heartbeat(socket))
        try:
            await asyncio.wait_for(heartbeat_sent.wait(), timeout=1)
            self.assertTrue(entered_mt5.is_set())
            self.assertFalse(worker.done())
        finally:
            release_mt5.set()
            heartbeat.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await heartbeat
            await worker

    async def test_failed_heartbeat_removes_dead_socket(self):
        socket = FakeSocket()
        bridge._ws_clients[socket] = (set(), set())
        bridge._ws_send_locks[socket] = asyncio.Lock()
        socket.send_json.side_effect = ConnectionError("transport lost")
        await bridge.market_heartbeat(socket)
        self.assertNotIn(socket, bridge._ws_clients)
        socket.close.assert_awaited_once()

    async def test_subscription_keeps_chart_priority_and_ignores_invalid_symbols(self):
        def resolve(symbol):
            if symbol == "bad":
                raise bridge.HTTPException(404, "unknown")
            return symbol.upper()

        with patch.object(bridge, "resolve_symbol", side_effect=resolve):
            chart, watchlist = await asyncio.to_thread(
                bridge.resolve_market_subscription,
                ["xauusd", "bad", None],
                ["xauusd", "eurusd"],
            )
        self.assertEqual(chart, {"XAUUSD"})
        self.assertEqual(watchlist, {"EURUSD"})


if __name__ == "__main__":
    unittest.main()
