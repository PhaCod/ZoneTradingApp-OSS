import unittest
from unittest.mock import patch
from fastapi import HTTPException
from BE.footprint import aggregate_footprint
from BE.app import footprint, _footprint_cache


def tick(ms, bid=10, ask=10.2, last=0, volume=0, flags=2, volume_real=0):
    return dict(time_msc=ms,bid=bid,ask=ask,last=last,volume=volume,flags=flags,volume_real=volume_real)


class FootprintTests(unittest.TestCase):
    def test_quotes_are_tick_counts_with_warmup_and_exact_cutoff(self):
        result=aggregate_footprint([tick(900),tick(1000,10.1,10.3),tick(1100),tick(1200),tick(2000,99,100)],.1,1000,2000)
        self.assertEqual(result["source"],"quote-ticks")
        self.assertEqual(result["count"],3)
        self.assertEqual(result["rows"],[dict(price=10,sell=2,buy=0,neutral=0),dict(price=10.1,sell=0,buy=1,neutral=0)])

    def test_true_trades_use_real_volume_and_do_not_count_retained_last_values(self):
        result=aggregate_footprint([
            tick(1000,last=10.2,volume=1,flags=32,volume_real=1.5),
            tick(1100,last=10,volume=2,flags=64),
            tick(1200,last=10,volume=2,flags=2),
            tick(1300,last=10.1,volume=1,flags=96),
        ],.1,1000,2000)
        self.assertEqual(result["source"],"trades")
        self.assertEqual(result["count"],3)
        self.assertEqual(sum(row["buy"] for row in result["rows"]),1.5)
        self.assertEqual(sum(row["sell"] for row in result["rows"]),2)
        self.assertEqual(sum(row["neutral"] for row in result["rows"]),1)

    def test_unclassified_ticks_are_neutral_and_nonfinite_quotes_are_ignored(self):
        result=aggregate_footprint([tick(1000),tick(1100,float("nan")),tick(1200,0),tick(1300,10.1,10.3)],.1,1000,2000)
        self.assertEqual(sum(row["neutral"] for row in result["rows"]),1)
        self.assertEqual(sum(row["buy"] for row in result["rows"]),1)
        self.assertEqual(result["count"],2)
        self.assertEqual(aggregate_footprint([], .01,1000,2000)["source"],"empty")

    def test_trade_tick_rule_in_spread_and_grouping_preserve_totals(self):
        rows=[tick(900,last=10.11,volume=1,flags=8),tick(1000,last=10.12,volume=1,flags=8),tick(1100,last=10.13,volume=1,flags=8),tick(1200,last=10.11,volume=1,flags=8)]
        result=aggregate_footprint(rows,1,1000,2000)
        self.assertEqual(result["rows"],[dict(price=10,sell=1,buy=2,neutral=0)])

    @patch("BE.app.resolve_symbol",return_value="XAUUSDm")
    @patch("BE.app.mt5.copy_ticks_range",return_value=[tick(900),tick(1000,10.1,10.3),tick(2000,99,100)])
    def test_endpoint_resolves_symbol_excludes_future_and_caches_closed_windows(self,copy_ticks,_resolve):
        _footprint_cache.clear()
        first=footprint("XAUUSD",1000,2000,.1)
        second=footprint("XAUUSD",1000,2000,.1)
        self.assertEqual(first,second)
        self.assertEqual(first["symbol"],"XAUUSDm")
        self.assertEqual(first["count"],1)
        self.assertEqual(copy_ticks.call_count,1)

    def test_endpoint_rejects_invalid_ranges_and_steps(self):
        for start,end,step in [(1000,1000,.1),(1000,3601001,.1),(1000,2000,float("nan")),(1000,2000,0)]:
            with self.assertRaises(HTTPException) as error:
                footprint("XAUUSD",start,end,step)
            self.assertEqual(error.exception.status_code,400)


if __name__=="__main__":
    unittest.main()
