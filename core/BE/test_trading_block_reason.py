import unittest
from types import SimpleNamespace as NS

from BE.live_trading import trading_block_reason


class TradingBlockReasonTest(unittest.TestCase):
    def test_names_the_first_blocking_cause(self):
        terminal = NS(trade_allowed=True, tradeapi_disabled=False)
        ok = NS(trade_allowed=True, trade_expert=True)
        self.assertIsNone(trading_block_reason(ok, terminal))
        self.assertEqual(
            trading_block_reason(NS(trade_allowed=True, trade_expert=False), terminal),
            "Algorithmic trading is disabled for this account.",
        )
        self.assertEqual(
            trading_block_reason(ok, NS(trade_allowed=False, tradeapi_disabled=False)),
            "Enable Algo Trading in the MT5 terminal.",
        )
        self.assertIn(
            "Python",
            trading_block_reason(ok, NS(trade_allowed=True, tradeapi_disabled=True)),
        )


if __name__ == "__main__":
    unittest.main()
