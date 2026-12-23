import tempfile
import unittest
from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient

from BE.liquidity_heatmap import (
    LiquidityRecorder,
    LiquidityService,
    LiquidityStore,
    liquidity_service,
    router,
)


def book(*levels):
    return [
        {"side": side, "price": price, "volume": volume}
        for side, price, volume in levels
    ]


class FakeClock:
    def __init__(self, now):
        self.now = now

    def __call__(self):
        return self.now


class LiquidityHeatmapTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.store = LiquidityStore(Path(self.folder.name) / "liquidity.sqlite3")

    def tearDown(self):
        self.folder.cleanup()

    def test_bins_average_resting_volume_per_timeframe_column(self):
        self.store.record(
            "native",
            "XAUUSD",
            [
                (1000, book(("bid", 100.0, 4), ("bid", 100.1, 2), ("ask", 100.6, 3))),
                (1001, book(("bid", 100.0, 6), ("ask", 100.6, 1))),
                (1061, book(("ask", 101.2, 8))),
                (1062, []),
            ],
        )
        grid = self.store.grid("native", "XAUUSD", 960, 1140, 60, 0.5, anchor=0)
        self.assertEqual(grid["bucketSeconds"], 60)
        self.assertEqual(grid["samples"], 4)
        self.assertEqual(grid["emptySamples"], 1)
        first, second = grid["columns"]
        self.assertEqual(first["time"], 960)
        # Bin 100.0 holds 100.0 and 100.1: (4 + 2 + 6) / 2 snapshots.
        self.assertEqual(first["levels"], [[100.0, 6.0], [100.5, 2.0]])
        self.assertEqual(second["time"], 1020)
        # The empty snapshot dilutes the average instead of inventing levels.
        self.assertEqual(second["levels"], [[101.0, 4.0]])
        self.assertEqual(
            self.store.grid("native", "EURUSD", 960, 1140, 60, 0.5)["columns"], []
        )
        self.assertEqual(
            self.store.grid("other", "XAUUSD", 960, 1140, 60, 0.5)["columns"], []
        )

    def test_anchor_aligns_columns_to_chart_bars(self):
        self.store.record("native", "X", [(1000, book(("bid", 10, 1)))])
        grid = self.store.grid("native", "X", 0, 4000, 3600, 1, anchor=900)
        self.assertEqual(grid["columns"][0]["time"], 900)

    def test_replay_bound_excludes_buckets_recorded_after_the_cursor(self):
        self.store.record(
            "native",
            "X",
            [
                (1000, book(("bid", 10, 1))),
                (1007, book(("bid", 10, 9))),
                (1015, book(("ask", 11, 5))),
            ],
        )
        bounded = self.store.grid("native", "X", 960, 1080, 60, 1, until=1006)
        self.assertEqual(bounded["columns"][0]["levels"], [[10.0, 1.0]])
        self.assertEqual(bounded["samples"], 1)
        live = self.store.grid("native", "X", 960, 1080, 60, 1)
        self.assertEqual(
            live["columns"][0]["levels"],
            [[10.0, round(10 / 3, 6)], [11.0, round(5 / 3, 6)]],
        )

    def test_retention_prunes_old_buckets(self):
        self.store.record(
            "native", "X", [(1000, book(("bid", 10, 1))), (90000, book(("bid", 10, 1)))]
        )
        self.store.prune(now=90000 + 3600, days=0.5)
        grid = self.store.grid("native", "X", 0, 100000, 60, 1)
        self.assertEqual([column["time"] for column in grid["columns"]], [90000])

    def test_recorder_samples_interest_and_backs_off_on_empty_dom(self):
        clock = FakeClock(5000.0)
        calls = []

        def sampler(symbol):
            calls.append(symbol)
            if symbol == "CFD":
                return "native", {"symbol": symbol, "levels": [], "available": False}
            return "native", {
                "symbol": symbol,
                "levels": book(("bid", 10, 2)),
                "available": True,
            }

        recorder = LiquidityRecorder(self.store, sampler, clock=clock)
        recorder._stop.set()  # no background thread in tests
        recorder.touch("XAUUSD")
        recorder.touch("CFD")
        self.assertEqual(recorder.sample_once(), 2)
        self.assertFalse(recorder.status("CFD")["available"])
        self.assertTrue(recorder.status("XAUUSD")["available"])
        clock.now += 1
        recorder.sample_once()
        self.assertEqual(calls.count("CFD"), 1)
        self.assertEqual(calls.count("XAUUSD"), 2)
        clock.now += 200
        self.assertEqual(recorder.sample_once(), 0)  # interest expired
        grid = self.store.grid("native", "CFD", 4800, 5400, 60, 1)
        self.assertEqual(grid["columns"], [])
        self.assertEqual(grid["emptySamples"], 1)

    def test_endpoint_reports_empty_dom_and_never_records_for_replay(self):
        clock = FakeClock(10000.0)
        recorder = LiquidityRecorder(
            self.store,
            lambda symbol: ("native", {"levels": [], "available": False}),
            clock=clock,
        )
        recorder._stop.set()
        app = FastAPI()
        app.include_router(router, prefix="/api")
        app.dependency_overrides[liquidity_service] = lambda: LiquidityService(
            self.store, recorder, lambda: "native"
        )
        client = TestClient(app)
        params = {"from": 9000_000, "to": 10060_000, "timeframe": 60, "step": 0.5}
        replay = client.get(
            "/api/mt5/liquidity/CFD", params={**params, "until": 9500_000}
        )
        self.assertEqual(replay.status_code, 200)
        self.assertEqual(recorder.active(), [])
        self.assertFalse(replay.json()["recording"])
        response = client.get("/api/mt5/liquidity/CFD", params=params)
        self.assertEqual(recorder.active(), ["CFD"])
        recorder.sample_once()
        body = client.get("/api/mt5/liquidity/CFD", params=params).json()
        self.assertIs(body["available"], False)
        self.assertEqual(body["columns"], [])
        self.assertEqual(body["retentionDays"], 7.0)
        self.assertEqual(response.json()["source"], "native")
        bad = client.get("/api/mt5/liquidity/CFD", params={**params, "to": 1})
        self.assertEqual(bad.status_code, 422)


if __name__ == "__main__":
    unittest.main()
