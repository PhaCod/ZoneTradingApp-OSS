import io
import json
import unittest
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit

from BE.market_data.provider import (
    ProviderUnavailable,
    SymbolNotFound,
    UnsupportedTimeframe,
)
from BE.market_data.vn_provider import VnStockProvider

NOW = 1_796_976_000  # Friday 2026-12-11 08:00 UTC, after the close.


class Response(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()


class Upstream:
    """Fixed fake hosts; records every request, never touches the network."""

    def __init__(self, bars=None, stocks=None, fail_list=False, retained_from=None):
        self.bars = bars or {}
        self.retained_from = retained_from
        self.stocks = stocks if stocks is not None else []
        self.fail_list = fail_list
        self.calls = []

    def __call__(self, request, timeout):
        url = urlsplit(request.full_url)
        query = {key: value[0] for key, value in parse_qs(url.query).items()}
        self.calls.append((url.netloc, url.path, query))
        if url.netloc == "api-finfo.vndirect.com.vn":
            if self.fail_list:
                raise OSError("offline")
            return Response(json.dumps({"data": self.stocks}).encode())
        assert url.netloc == "services.entrade.com.vn"
        kind = url.path.rsplit("/", 1)[1]
        key = (kind, query["symbol"], query["resolution"])
        if key not in self.bars:
            raise HTTPError(request.full_url, 400, "bad", {}, None)
        start, end = int(query["from"]), int(query["to"])
        if self.retained_from is not None and end <= self.retained_from:
            # DNSE's answer outside its intraday retention.
            payload = {name: None for name in "tohlcv"}
            payload["nextTime"] = 0
            return Response(json.dumps(payload).encode())
        rows = [row for row in self.bars[key] if start <= row[0] < end]
        payload = {name: [row[i] for row in rows] for i, name in enumerate("tohlcv")}
        return Response(json.dumps(payload).encode())


def minute_bars(start, count, price=54.5):
    return [
        (start + i * 60, price, price + 0.1, price - 0.1, price, 100)
        for i in range(count)
    ]


class VnProviderTest(unittest.TestCase):
    def provider(self, upstream):
        return VnStockProvider(urlopen=upstream, clock=lambda: NOW)

    def test_capabilities_are_chart_only(self):
        caps = VnStockProvider().capabilities().payload()
        self.assertFalse(caps["hasFootprint"])
        self.assertFalse(caps["hasDepth"])
        self.assertFalse(caps["tradingSupported"])
        self.assertIn("1w", caps["timeframes"])

    def test_symbols_list_indices_futures_and_listed_stocks(self):
        upstream = Upstream(
            stocks=[
                {"code": "VNM", "floor": "HOSE", "shortName": "Vinamilk"},
                {"code": "bad code", "floor": "HNX"},
            ]
        )
        rows = self.provider(upstream).list_symbols()
        by_code = {row["code"]: row for row in rows}
        self.assertEqual(by_code["VNM"]["id"], "vn-stock:VNM")
        self.assertEqual(by_code["VNM"]["tags"], ["HOSE"])
        self.assertFalse(by_code["VNM"]["tradable"])
        self.assertEqual(by_code["VNINDEX"]["market"], "index")
        self.assertEqual(by_code["VN30F1M"]["market"], "derivative")
        self.assertNotIn("BAD CODE", by_code)

    def test_stock_list_failure_keeps_indices_and_retries(self):
        upstream = Upstream(fail_list=True)
        provider = self.provider(upstream)
        self.assertIn("VNINDEX", {row["code"] for row in provider.list_symbols()})
        provider.list_symbols()
        lists = [call for call in upstream.calls if "vndirect" in call[0]]
        self.assertEqual(len(lists), 2)

    def test_stock_prices_are_published_in_vnd(self):
        session = 1_796_954_400  # 09:00 Vietnam time
        upstream = Upstream(bars={("stock", "VNM", "1"): minute_bars(session, 30)})
        result = self.provider(upstream).get_candles(
            "vnm", "1m", limit=10, from_ms=None, to_ms=None, strict=False
        )
        self.assertEqual(len(result["candles"]), 10)
        self.assertEqual(result["candles"][-1]["close"], 54500.0)
        self.assertEqual(result["candles"][-1]["high"], 54600.0)

    def test_derived_timeframes_combine_real_bars(self):
        session = 1_796_954_400
        upstream = Upstream(
            bars={("index", "VNINDEX", "1"): minute_bars(session, 6, price=1660)}
        )
        candles = self.provider(upstream).get_candles(
            "VNINDEX", "3m", limit=5, from_ms=None, to_ms=None, strict=False
        )["candles"]
        self.assertEqual([bar["time"] for bar in candles], [session, session + 180])
        self.assertEqual(candles[0]["volume"], 300)
        self.assertEqual(candles[0]["close"], 1660)

    def test_weekly_bars_start_on_monday(self):
        days = [1_796_608_800 + i * 86_400 for i in range(5)]  # Mon..Fri 02:00 UTC
        rows = [(t, 10, 11, 9, 10 + i, 5) for i, t in enumerate(days)]
        upstream = Upstream(bars={("stock", "VNM", "1D"): rows})
        candles = self.provider(upstream).get_candles(
            "VNM", "1w", limit=3, from_ms=None, to_ms=None, strict=False
        )["candles"]
        self.assertEqual(len(candles), 1)
        self.assertEqual(candles[0]["timestamp"], "2026-12-07T00:00:00+00:00")
        self.assertEqual(candles[0]["close"], 14_000.0)
        self.assertEqual(candles[0]["volume"], 25)

    def test_history_window_is_bounded(self):
        session = 1_796_954_400
        upstream = Upstream(bars={("stock", "VNM", "1"): minute_bars(session, 30)})
        result = self.provider(upstream).get_candles(
            "VNM",
            "1m",
            limit=100,
            from_ms=(session + 600) * 1000,
            to_ms=(session + 900) * 1000,
            strict=True,
        )
        times = [bar["time"] for bar in result["candles"]]
        self.assertEqual(times[0], session + 600)
        self.assertEqual(times[-1], session + 840)

    def test_history_before_retention_is_empty_not_an_error(self):
        session = 1_796_954_400
        upstream = Upstream(
            bars={("stock", "VNM", "5"): minute_bars(session, 30)},
            retained_from=session,
        )
        provider = self.provider(upstream)
        older = provider.get_candles(
            "VNM",
            "5m",
            limit=100,
            from_ms=None,
            to_ms=(session - 86_400) * 1000,
            strict=False,
        )
        self.assertEqual(older["candles"], [])
        recent = provider.get_candles(
            "VNM", "5m", limit=100, from_ms=None, to_ms=None, strict=False
        )
        self.assertEqual(len(recent["candles"]), 30)

    def test_tick_is_last_trade_without_inventing_a_spread(self):
        session = 1_796_954_400
        upstream = Upstream(
            bars={("derivative", "VN30F1M", "1"): minute_bars(session, 5, 1755.3)}
        )
        tick = self.provider(upstream).get_tick("VN30F1M")
        self.assertEqual(tick["bid"], tick["ask"])
        self.assertEqual(tick["last"], 1755.3)

    def test_errors_never_fabricate(self):
        provider = self.provider(Upstream())
        with self.assertRaises(SymbolNotFound):
            provider.get_candles(
                "ZZZZ", "1d", limit=5, from_ms=None, to_ms=None, strict=False
            )
        with self.assertRaises(UnsupportedTimeframe):
            provider.get_candles(
                "VNM", "1s", limit=5, from_ms=None, to_ms=None, strict=False
            )
        offline = self.provider(Upstream(fail_list=True))
        with self.assertRaises(ProviderUnavailable):
            offline._get("api-finfo.vndirect.com.vn", "/v4/stocks", {})

    def test_429_respects_retry_after_and_snapshot_ticks_propagates_unavailable(self):
        from urllib.error import HTTPError
        from email.message import Message

        now = [1000.0]
        calls = [0]

        def urlopen(request, timeout):
            calls[0] += 1
            headers = Message()
            headers["Retry-After"] = "15"
            raise HTTPError(request.full_url, 429, "Too Many Requests", headers, None)

        provider = VnStockProvider(urlopen=urlopen, clock=lambda: now[0])
        with self.assertRaises(ProviderUnavailable):
            provider.snapshot_ticks({"VNM"})
        self.assertEqual(calls[0], 1)
        # During Retry-After cooldown, no upstream HTTP request is fired.
        now[0] += 5.0
        with self.assertRaises(ProviderUnavailable):
            provider.snapshot_ticks({"VNM"})
        self.assertEqual(calls[0], 1)


if __name__ == "__main__":
    unittest.main()
