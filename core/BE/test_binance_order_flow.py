import json
import tempfile
import unittest
from pathlib import Path

from BE.access_control import FREE_DEFAULT_SYMBOL, Principal, source_allowed
from BE.market_data.binance_provider import BinanceFuturesProvider, BinanceSpotProvider
from BE.market_data.trade_tape import SourceRecorder, TradeRecorder, TradeTapeStore


class Response:
    def __init__(self, body, headers=None):
        self.body = body
        self.headers = headers or {}

    def read(self):
        return self.body

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False


def kline(open_ms, o, h, low, c, v):
    return [open_ms, str(o), str(h), str(low), str(c), str(v), open_ms + 59_999]


class BinanceFuturesTests(unittest.TestCase):
    def test_lists_perpetuals_with_market_categories_and_tags(self):
        info = {
            "symbols": [
                {
                    "symbol": "XAUUSDT",
                    "status": "TRADING",
                    "contractType": "TRADIFI_PERPETUAL",
                    "baseAsset": "XAU",
                    "quoteAsset": "USDT",
                    "underlyingType": "COMMODITY",
                    "underlyingSubType": ["TradFi"],
                    "filters": [{"filterType": "PRICE_FILTER", "tickSize": "0.01"}],
                },
                {
                    "symbol": "BTCUSDT_261225",
                    "status": "TRADING",
                    "contractType": "CURRENT_QUARTER",
                },
                {
                    "symbol": "TSLAUSDT",
                    "status": "TRADING",
                    "contractType": "TRADIFI_PERPETUAL",
                    "baseAsset": "TSLA",
                    "quoteAsset": "USDT",
                    "underlyingType": "EQUITY",
                    "filters": [],
                },
            ]
        }
        urls = []

        def urlopen(request, _timeout):
            urls.append(request.full_url)
            return Response(json.dumps(info).encode())

        rows = BinanceFuturesProvider(urlopen=urlopen).list_symbols()
        self.assertTrue(urls[0].startswith("https://fapi.binance.com/fapi/v1/exchangeInfo"))
        by_code = {row["code"]: row for row in rows}
        self.assertEqual(set(by_code), {"XAUUSDT", "TSLAUSDT"})
        gold = by_code["XAUUSDT"]
        self.assertEqual(gold["id"], "binance-futures:XAUUSDT")
        self.assertEqual(gold["category"], "METALS")
        self.assertEqual(gold["tags"], ["perpetual", "TradFi"])
        self.assertEqual(gold["digits"], 2)
        self.assertFalse(gold["tradable"])
        self.assertEqual(by_code["TSLAUSDT"]["category"], "STOCKS")

    def test_derived_timeframes_combine_real_native_bars(self):
        page = [
            kline(0, 10, 12, 9, 11, 1),
            kline(60_000, 11, 15, 10, 14, 2),
            kline(120_000, 14, 14, 8, 9, 3),
            kline(180_000, 9, 10, 9, 10, 4),
        ]
        provider = BinanceFuturesProvider(
            urlopen=lambda *_: Response(json.dumps(page).encode())
        )
        candles = provider.get_candles(
            "XAUUSDT", "2m", limit=2, from_ms=None, to_ms=None, strict=False
        )["candles"]
        self.assertEqual(
            [(c["time"], c["open"], c["high"], c["low"], c["close"], c["volume"]) for c in candles],
            [(0, 10.0, 15.0, 9.0, 14.0, 3.0), (120, 14.0, 14.0, 8.0, 10.0, 7.0)],
        )

    def test_futures_has_no_second_klines_and_rate_limit_blocks_requests(self):
        from urllib.error import HTTPError

        from BE.market_data.provider import ProviderUnavailable, UnsupportedTimeframe

        calls = []

        def limited(request, _timeout):
            calls.append(request.full_url)
            raise HTTPError(request.full_url, 429, "busy", {"Retry-After": "30"}, None)

        provider = BinanceFuturesProvider(urlopen=limited)
        with self.assertRaises(UnsupportedTimeframe):
            provider.get_candles("XAUUSDT", "5s", limit=1, from_ms=None, to_ms=None, strict=False)
        for _ in range(2):
            with self.assertRaises(ProviderUnavailable) as caught:
                provider.get_depth("XAUUSDT")
            self.assertEqual(caught.exception.code, "rate_limited")
        self.assertEqual(len(calls), 1)
        self.assertIn("1s", BinanceSpotProvider().timeframes())

    def test_depth_returns_real_levels_only(self):
        book = {"bids": [["100.5", "2"], ["100.4", "0"]], "asks": [["100.6", "1.5"]]}
        provider = BinanceFuturesProvider(
            urlopen=lambda *_: Response(
                json.dumps(book).encode(), {"x-mbx-used-weight-1m": "12"}
            )
        )
        depth = provider.get_depth("xauusdt")
        self.assertEqual(
            depth["levels"],
            [
                {"price": 100.6, "volume": 1.5, "side": "ask"},
                {"price": 100.5, "volume": 2.0, "side": "bid"},
            ],
        )
        self.assertEqual(provider.used_weight(), 12)


class FakeExchange:
    id = "binance-futures"

    def __init__(self, pages=()):
        self.pages = list(pages)
        self.requests = []

    def available(self):
        return True

    def stream_url(self, codes):
        return "wss://example.invalid"

    def agg_trades(self, code, **params):
        self.requests.append(params)
        return self.pages.pop(0) if self.pages else []


def trade(trade_id, stamp, price, qty, maker):
    return {"a": trade_id, "T": stamp, "p": str(price), "q": str(qty), "m": maker}


def message(trade_id, stamp, price, qty, maker):
    return json.dumps(
        {"data": {"e": "aggTrade", "s": "XAUUSDT", "E": stamp, **trade(trade_id, stamp, price, qty, maker)}}
    )


class TradeTapeTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.store = TradeTapeStore(Path(self.folder.name) / "trades.sqlite3")
        self.now = 1_000.0

    def tearDown(self):
        self.store._db.close()
        self.folder.cleanup()

    def recorder(self, exchange):
        owner = TradeRecorder(self.store, lambda _source: exchange, clock=lambda: self.now)
        return owner, SourceRecorder(exchange, self.store, owner)

    def test_exchange_aggressor_flag_builds_the_profile_and_coverage(self):
        exchange = FakeExchange([[trade(5, 990_000, 100.0, 1, False)]])
        owner, source = self.recorder(exchange)
        owner._sources["binance-futures"] = source
        fresh = {"XAUUSDT"}
        source._handle(message(6, 995_000, 100.01, 2, True), fresh)
        source._handle(message(6, 995_000, 100.01, 2, True), fresh)  # duplicate id
        source._handle(message(7, 999_000, 100.0, 3, False), fresh)
        result = owner.footprint("binance-futures", "XAUUSDT", 960_000, 1_020_000, 0.01)
        self.assertTrue(result["recorded"])
        self.assertEqual(result["count"], 3)
        self.assertEqual(
            [(row["price"], row["buy"], row["sell"]) for row in result["rows"]],
            [(100.0, 4.0, 0.0), (100.01, 0.0, 2.0)],
        )
        self.assertGreater(result["coverage"], 0)

    def test_unwatched_window_is_unrecorded_not_an_empty_profile(self):
        owner, _source = self.recorder(FakeExchange())
        result = owner.footprint("binance-futures", "XAUUSDT", 100_000, 160_000, 0.01)
        self.assertFalse(result["recorded"])
        self.assertEqual(result["rows"], [])

    def test_incomplete_gap_fill_never_claims_the_hole(self):
        exchange = FakeExchange([[trade(1, 700_000, 99.0, 1, False)] * 1000] * 20)
        owner, source = self.recorder(exchange)
        owner._sources["binance-futures"] = source
        source._handle(message(50_000, 999_000, 100.0, 1, False), {"XAUUSDT"})
        result = owner.footprint("binance-futures", "XAUUSDT", 700_000, 990_000, 1)
        self.assertFalse(result["recorded"])


class GuestWithoutMt5Tests(unittest.TestCase):
    def test_none_guest_reads_exchange_data_but_no_mt5(self):
        guest = Principal(None, "none")
        self.assertFalse(guest.mt5_allowed)
        self.assertFalse(source_allowed(guest, "mt5"))
        self.assertTrue(source_allowed(guest, "binance-futures"))
        self.assertFalse(guest.may_read_instance("a"))
        payload = guest.payload()
        self.assertFalse(payload["mt5Data"])
        self.assertEqual(payload["defaultSymbol"], FREE_DEFAULT_SYMBOL)
        self.assertEqual(payload["dataSources"], [])
        self.assertTrue(Principal(None, "default").mt5_allowed)


class TradeTapeReliabilityTests(unittest.TestCase):
    def test_subsecond_profile_window_returns_trades(self):
        with tempfile.TemporaryDirectory() as tmp:
            store = TradeTapeStore(Path(tmp) / "tape.sqlite3")
            try:
                store.write(
                    "binance-futures",
                    "XAUUSDT",
                    [(1_000_250, 2650.0, 2.5, False)],
                    (1_000_000, 1_001_000, 10),
                )
                rows, count = store.profile(
                    "binance-futures", "XAUUSDT", 1_000_200, 1_000_700, 1.0
                )
                self.assertEqual(count, 1)
                self.assertEqual(len(rows), 1)
                self.assertAlmostEqual(rows[0]["buy"], 2.5)
            finally:
                store.close()

    def test_flush_restores_pending_on_transient_error_and_ignores_closed_store(self):
        import sqlite3
        from unittest.mock import patch
        from BE.market_data.trade_tape import SourceRecorder, _Tape

        with tempfile.TemporaryDirectory() as tmp:
            store = TradeTapeStore(Path(tmp) / "tape.sqlite3")
            provider = type("P", (), {"id": "binance-futures"})()
            owner = TradeRecorder(store, lambda _s: provider)
            recorder = SourceRecorder(provider, store, owner)
            tape = _Tape(1)
            tape.pending = [(1_000_250, 2650.0, 1.0, False)]
            tape.start = 1_000_000
            tape.end = 1_001_000
            recorder._tapes["XAUUSDT"] = tape

            with patch.object(store, "write", side_effect=sqlite3.OperationalError("locked")):
                recorder.flush()
            self.assertEqual(len(tape.pending), 1)

            store.close()
            # Flushing after close must not raise ProgrammingError
            recorder.flush()


if __name__ == "__main__":
    unittest.main()
