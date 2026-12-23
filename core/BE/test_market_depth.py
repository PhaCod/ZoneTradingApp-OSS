import unittest
from types import SimpleNamespace
from BE.market_depth import serialize_depth


class MarketDepthTests(unittest.TestCase):
    def test_keeps_actual_volumes_and_never_invents_levels(self):
        levels = serialize_depth(
            [
                SimpleNamespace(type=2, price=100, volume=3, volume_dbl=3.5),
                SimpleNamespace(type=1, price=101, volume=4),
                SimpleNamespace(type=1, price=float("nan"), volume=1),
                SimpleNamespace(type=3, price=99, volume=1),
            ]
        )
        self.assertEqual(
            levels,
            [
                {"price": 101, "volume": 4, "side": "ask"},
                {"price": 100, "volume": 3.5, "side": "bid"},
            ],
        )
        self.assertEqual(serialize_depth(None), [])
