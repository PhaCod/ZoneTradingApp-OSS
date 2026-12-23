import io
import json
import unittest

from BE.market_data.binance_provider import BinanceSpotProvider
from BE.market_data.provider import (
    Capabilities,
    ProviderUnavailable,
    UnsupportedTimeframe,
)
from BE.market_data.registry import (
    MarketDataRegistry,
    build_registry,
    configured_provider_ids,
)
from BE.market_data.symbols import format_symbol_id, parse_symbol_id


class FakeMt5:
    id = "mt5"
    label = "MetaTrader 5"

    def capabilities(self):
        return Capabilities(trading_supported=True, paper_supported=True)

    def available(self):
        return True


class SymbolIdTests(unittest.TestCase):
    def test_bare_ids_and_unregistered_prefixes_stay_mt5(self):
        self.assertEqual(parse_symbol_id("XAUUSD", {"binance"}), ("mt5", "XAUUSD"))
        self.assertEqual(parse_symbol_id("US30.cash"), ("mt5", "US30.cash"))
        self.assertEqual(parse_symbol_id("vn:VNM", {"binance"}), ("mt5", "vn:VNM"))
        self.assertEqual(parse_symbol_id("mt5:XAUUSD", {"mt5"}), ("mt5", "mt5:XAUUSD"))
        self.assertEqual(
            parse_symbol_id("Binance:BTCUSDT", {"binance"}),
            ("mt5", "Binance:BTCUSDT"),
        )

    def test_registered_prefix_round_trips(self):
        registered = {"binance", "vn"}
        for source, code in (("binance", "BTCUSDT"), ("vn", "VNM"), ("mt5", "XAUUSD")):
            with self.subTest(source=source):
                raw = format_symbol_id(source, code)
                self.assertEqual(parse_symbol_id(raw, registered), (source, code))
        self.assertEqual(format_symbol_id("mt5", "XAUUSD"), "XAUUSD")
        self.assertEqual(format_symbol_id("binance", "BTCUSDT"), "binance:BTCUSDT")
        with self.assertRaises(ValueError):
            format_symbol_id("Bad Source", "X")


class RegistryTests(unittest.TestCase):
    def test_default_configuration_is_mt5_only(self):
        self.assertEqual(configured_provider_ids(""), ["mt5"])
        self.assertEqual(
            configured_provider_ids(" MT5 , binance,binance"), ["mt5", "binance"]
        )
        registry = build_registry(FakeMt5(), {}, "mt5")
        self.assertEqual([item.id for item in registry.providers()], ["mt5"])
        self.assertFalse(registry.is_external("binance:BTCUSDT"))

    def test_unknown_ids_are_ignored_and_failed_providers_are_listed_unavailable(self):
        def broken():
            raise RuntimeError("no network")

        registry = build_registry(
            FakeMt5(), {"vn": ("Vietnam equities", broken)}, "mt5,vn,unknown"
        )
        self.assertEqual([item.id for item in registry.providers()], ["mt5", "vn"])
        payload = registry.source_payload(registry.get("vn"))
        self.assertEqual(payload["status"], "unavailable")
        self.assertFalse(payload["capabilities"]["tradingSupported"])
        with self.assertRaises(ProviderUnavailable):
            registry.get("vn").get_candles(
                "VNM", "1m", limit=1, from_ms=None, to_ms=None, strict=False
            )
        self.assertEqual(registry.parse("vn:VNM"), ("vn", "VNM"))

    def test_register_rejects_invalid_ids(self):
        provider = FakeMt5()
        provider.id = "Bad Id"
        with self.assertRaises(ValueError):
            MarketDataRegistry().register(provider)


class Response(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False


class BinanceProviderTests(unittest.TestCase):
    def test_disabled_provider_is_unavailable_and_never_opens_a_connection(self):
        calls = []
        provider = BinanceSpotProvider(
            enabled=False, urlopen=lambda *args: calls.append(args)
        )
        self.assertFalse(provider.available())
        self.assertEqual(provider.health()["status"], "unavailable")
        with self.assertRaises(ProviderUnavailable):
            provider.get_candles(
                "BTCUSDT", "1m", limit=10, from_ms=None, to_ms=None, strict=False
            )
        self.assertEqual(provider.snapshot_ticks({"BTCUSDT"}), {})
        self.assertEqual(calls, [])
        self.assertFalse(provider.capabilities().trading_supported)
        self.assertFalse(provider.capabilities().paper_supported)

    def test_requests_only_the_fixed_host_and_maps_klines(self):
        requests = []

        def urlopen(request, timeout):
            requests.append((request.full_url, timeout))
            return Response(
                json.dumps([[60_000, "1", "3", "0.5", "2", "7.5", 119_999]]).encode()
            )

        provider = BinanceSpotProvider(urlopen=urlopen)
        result = provider.get_candles(
            "btcusdt", "1m", limit=5000, from_ms=60_000, to_ms=120_000, strict=True
        )
        self.assertEqual(
            result["candles"][0],
            {
                "time": 60,
                "timestamp": "1970-01-01T00:01:00+00:00",
                "open": 1.0,
                "high": 3.0,
                "low": 0.5,
                "close": 2.0,
                "volume": 7.5,
            },
        )
        url, timeout = requests[0]
        self.assertTrue(url.startswith("https://api.binance.com/api/v3/klines?"))
        self.assertIn("symbol=BTCUSDT", url)
        self.assertIn("limit=1000", url)
        self.assertLessEqual(timeout, 10)

    def test_unsupported_timeframes_and_failures_never_fabricate_data(self):
        def failing(_request, _timeout):
            raise OSError("offline")

        provider = BinanceSpotProvider(urlopen=failing)
        with self.assertRaises(UnsupportedTimeframe):
            provider.get_candles(
                "BTCUSDT", "7m", limit=1, from_ms=None, to_ms=None, strict=False
            )
        with self.assertRaises(ProviderUnavailable):
            provider.get_candles(
                "BTCUSDT", "1m", limit=1, from_ms=None, to_ms=None, strict=False
            )
        self.assertEqual(provider.health()["status"], "degraded")


if __name__ == "__main__":
    unittest.main()
