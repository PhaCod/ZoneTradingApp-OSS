"""Unit tests for Issue #43: L2 Orderbook Depth, LatencyModel & Maker/Taker Matching Engine Simulator."""

from __future__ import annotations

import unittest

from zonetrading_sdk.models import OrderModifyRequest, OrderRequest, SymbolSpec
from zonetrading_sdk.paper.engine import PaperEngine, PaperEngineConfig
from zonetrading_sdk.paper.latency import LatencyModel
from zonetrading_sdk.paper.orderbook_sim import (
    FeeSchedule,
    OrderBookL2,
    OrderBookL2Simulator,
)
from zonetrading_sdk.runtime.clock import TestClock

_NS_PER_MS = 1_000_000


def _btc_spec() -> SymbolSpec:
    return SymbolSpec(
        symbol="BTCUSDT",
        min_qty=0.01,
        qty_step=0.01,
        max_qty=10000.0,
        tick_size=0.01,
        contract_size=1.0,
    )


def _vn_stock_spec(symbol: str = "FPT") -> SymbolSpec:
    return SymbolSpec(
        symbol=symbol,
        min_qty=100.0,
        qty_step=100.0,
        max_qty=1_000_000.0,
        tick_size=10.0,
        contract_size=1.0,
        quote_currency="VND",
    )


class TestOrderBookL2Simulator(unittest.TestCase):
    def test_market_buy_walks_3_l2_levels_exact_vwap(self) -> None:
        book = OrderBookL2(
            symbol="BTCUSDT",
            bids=[(99.5, 10.0), (99.0, 20.0), (98.5, 30.0)],
            asks=[(100.0, 10.0), (101.0, 15.0), (102.5, 25.0)],
            ts_ns=1_000 * _NS_PER_MS,
        )
        sim = OrderBookL2Simulator()
        sim.update_book(book)

        # Request 35.0: consumes 10@100.0 + 15@101.0 + 10@102.5
        res = sim.match_market_order("BTCUSDT", "BUY", 35.0)
        expected_vwap = (10.0 * 100.0 + 15.0 * 101.0 + 10.0 * 102.5) / 35.0

        self.assertTrue(res.is_complete)
        self.assertFalse(res.is_partial)
        self.assertEqual(res.liquidity, "TAKER")
        self.assertAlmostEqual(res.filled_qty, 35.0, places=12)
        self.assertAlmostEqual(res.unfilled_qty, 0.0, places=12)
        self.assertIsNotNone(res.vwap_price)
        assert res.vwap_price is not None
        self.assertLess(abs(res.vwap_price - expected_vwap), 1e-9)
        self.assertEqual(len(res.slices), 3)
        self.assertEqual([(s.price, s.quantity) for s in res.slices], [
            (100.0, 10.0),
            (101.0, 15.0),
            (102.5, 10.0),
        ])

        # Internal book consumed 35 of 50 asks -> 15 left at 102.5
        rem_book = sim.get_book("BTCUSDT")
        assert rem_book is not None
        self.assertEqual(rem_book.asks, [(102.5, 15.0)])
        # Caller's original book was never mutated
        self.assertEqual(len(book.asks), 3)

    def test_market_sell_walks_3_l2_levels_exact_vwap(self) -> None:
        # Deliberately pass unsorted bids to verify normalization
        book = OrderBookL2(
            symbol="BTCUSDT",
            bids=[(98.0, 20.0), (100.0, 5.0), (99.25, 10.0)],
            asks=[(100.5, 10.0)],
            ts_ns=2_000 * _NS_PER_MS,
        )
        sim = OrderBookL2Simulator()
        sim.update_book(book)

        # Request 25.0: consumes 5@100.0 + 10@99.25 + 10@98.0
        res = sim.match_market_order("BTCUSDT", "SELL", 25.0)
        expected_vwap = (5.0 * 100.0 + 10.0 * 99.25 + 10.0 * 98.0) / 25.0

        self.assertTrue(res.is_complete)
        self.assertEqual(res.liquidity, "TAKER")
        assert res.vwap_price is not None
        self.assertLess(abs(res.vwap_price - expected_vwap), 1e-9)
        self.assertEqual([(s.price, s.quantity) for s in res.slices], [
            (100.0, 5.0),
            (99.25, 10.0),
            (98.0, 10.0),
        ])

    def test_market_order_exhausts_book_depth_reports_unfilled(self) -> None:
        book = OrderBookL2(
            symbol="BTCUSDT",
            bids=[(99.0, 10.0)],
            asks=[(100.0, 4.0), (101.0, 6.0)],
            ts_ns=1_000 * _NS_PER_MS,
        )
        sim = OrderBookL2Simulator()
        sim.update_book(book)

        # Request 15.0 when only 10.0 exists across 2 levels
        res = sim.match_market_order("BTCUSDT", "BUY", 15.0)
        expected_vwap = (4.0 * 100.0 + 6.0 * 101.0) / 10.0

        self.assertFalse(res.is_complete)
        self.assertTrue(res.is_partial)
        self.assertAlmostEqual(res.filled_qty, 10.0, places=12)
        self.assertAlmostEqual(res.unfilled_qty, 5.0, places=12)
        assert res.vwap_price is not None
        self.assertLess(abs(res.vwap_price - expected_vwap), 1e-9)

    def test_paper_engine_l2_market_order_vwap_and_exhaustion(self) -> None:
        book = OrderBookL2(
            symbol="BTCUSDT",
            bids=[(99.5, 10.0)],
            asks=[(100.0, 10.0), (101.0, 20.0), (103.0, 10.0)],
            ts_ns=5_000 * _NS_PER_MS,
        )
        sim = OrderBookL2Simulator()
        engine = PaperEngine(
            PaperEngineConfig(
                initial_balance=100_000.0,
                leverage=10.0,
                orderbook_sim=sim,
            )
        )
        req = OrderRequest(
            client_order_id="mkt-l2-1",
            symbol="BTCUSDT",
            side="BUY",
            order_type="MARKET",
            quantity=35.0,
        )
        receipt = engine.place_order(req, book, _btc_spec())
        expected_vwap = (10.0 * 100.0 + 20.0 * 101.0 + 5.0 * 103.0) / 35.0

        self.assertEqual(receipt.status, "FILLED")
        self.assertAlmostEqual(receipt.filled_qty, 35.0, places=12)
        self.assertLess(abs(receipt.avg_fill_price - expected_vwap), 1e-9)
        self.assertEqual(receipt.raw["liquidity"], "TAKER")
        self.assertAlmostEqual(receipt.raw["unfilledQty"], 0.0, places=12)

        # Second market order of 10.0 hits only remaining 5.0 at 103.0 -> PARTIAL
        req2 = OrderRequest(
            client_order_id="mkt-l2-2",
            symbol="BTCUSDT",
            side="BUY",
            order_type="MARKET",
            quantity=10.0,
        )
        receipt2 = engine.place_order(req2, {"bid": 99.5, "ask": 103.0}, _btc_spec())
        self.assertEqual(receipt2.status, "PARTIAL")
        self.assertAlmostEqual(receipt2.filled_qty, 5.0, places=12)
        self.assertAlmostEqual(receipt2.avg_fill_price, 103.0, places=12)
        self.assertAlmostEqual(receipt2.raw["unfilledQty"], 5.0, places=12)


class TestLatencyModelAndPartialFills(unittest.TestCase):
    def test_limit_order_insert_latency_50ms_and_partial_fills_across_ticks(self) -> None:
        t0 = 1_700_000_000_000 * _NS_PER_MS
        clock = TestClock(start_time_ns=t0)
        latency = LatencyModel(insert_latency_ms=50.0, clock=clock)
        sim = OrderBookL2Simulator()
        fees = FeeSchedule(maker_fee_bps=2.0, taker_fee_bps=5.0)
        engine = PaperEngine(
            PaperEngineConfig(
                initial_balance=100_000.0,
                leverage=10.0,
                latency_model=latency,
                orderbook_sim=sim,
                fee_schedule=fees,
            )
        )
        spec = _btc_spec()

        # Submit BUY LIMIT for 10.0 @ 100.0 at t0
        req = OrderRequest(
            client_order_id="lim-lat-1",
            symbol="BTCUSDT",
            side="BUY",
            order_type="LIMIT",
            quantity=10.0,
            price=100.0,
        )
        receipt = engine.place_order(req, {"bid": 100.5, "ask": 101.0}, spec)
        self.assertEqual(receipt.status, "PENDING")
        self.assertTrue(receipt.raw["inFlight"])
        self.assertEqual(receipt.raw["effectiveTsNs"], t0 + 50 * _NS_PER_MS)

        # Tick at t0 + 10ms: price dips to 99.0 with plenty of volume -> MUST NOT FILL
        clock.advance_time(t0 + 10 * _NS_PER_MS)
        m1 = engine.mark_to_market(
            {"BTCUSDT": {"bid": 98.9, "ask": 99.0, "volume": 50.0}},
            {"BTCUSDT": spec},
        )
        self.assertEqual(len(m1["filledOrders"]), 0)
        self.assertEqual(len(engine.positions()), 0)

        # Tick at t0 + 49ms: still 1ms before effective_ts_ns -> MUST NOT FILL
        clock.advance_time(t0 + 49 * _NS_PER_MS)
        m2 = engine.mark_to_market(
            {"BTCUSDT": {"bid": 98.9, "ask": 99.0, "volume": 50.0}},
            {"BTCUSDT": spec},
        )
        self.assertEqual(len(m2["filledOrders"]), 0)
        self.assertEqual(len(engine.positions()), 0)

        # Tick at t0 + 50ms: order activates! Only 3.0 volume trades at <= 100.0 -> partial fill 3.0
        clock.advance_time(t0 + 50 * _NS_PER_MS)
        m3 = engine.mark_to_market(
            {"BTCUSDT": {"bid": 99.9, "ask": 100.0, "volume": 3.0}},
            {"BTCUSDT": spec},
        )
        self.assertEqual(len(m3["filledOrders"]), 1)
        f3 = m3["filledOrders"][0]
        self.assertAlmostEqual(f3["filledQty"], 3.0, places=12)
        self.assertAlmostEqual(f3["remainingQty"], 7.0, places=12)
        self.assertTrue(f3["isPartial"])
        self.assertEqual(f3["liquidity"], "MAKER")
        self.assertAlmostEqual(f3["fillPrice"], 100.0, places=12)

        open_ords = engine.open_orders()
        self.assertEqual(len(open_ords), 1)
        self.assertEqual(open_ords[0].status, "PARTIAL")
        self.assertAlmostEqual(open_ords[0].filled_quantity, 3.0, places=12)

        # Tick at t0 + 60ms: 4.0 volume trades -> partial fill 4.0 (cumulative 7.0)
        clock.advance_time(t0 + 60 * _NS_PER_MS)
        m4 = engine.mark_to_market(
            {"BTCUSDT": {"bid": 99.8, "ask": 99.9, "volume": 4.0}},
            {"BTCUSDT": spec},
        )
        self.assertEqual(len(m4["filledOrders"]), 1)
        self.assertAlmostEqual(m4["filledOrders"][0]["filledQty"], 4.0, places=12)
        self.assertAlmostEqual(m4["filledOrders"][0]["remainingQty"], 3.0, places=12)
        self.assertTrue(m4["filledOrders"][0]["isPartial"])

        # Tick at t0 + 70ms: 10.0 volume trades -> final 3.0 fills, order completes
        clock.advance_time(t0 + 70 * _NS_PER_MS)
        m5 = engine.mark_to_market(
            {"BTCUSDT": {"bid": 99.7, "ask": 99.8, "volume": 10.0}},
            {"BTCUSDT": spec},
        )
        self.assertEqual(len(m5["filledOrders"]), 1)
        self.assertAlmostEqual(m5["filledOrders"][0]["filledQty"], 3.0, places=12)
        self.assertAlmostEqual(m5["filledOrders"][0]["remainingQty"], 0.0, places=12)
        self.assertFalse(m5["filledOrders"][0]["isPartial"])
        self.assertEqual(len(engine.open_orders()), 0)

        positions = engine.positions()
        self.assertEqual(len(positions), 1)
        self.assertAlmostEqual(positions[0].quantity, 10.0, places=12)
        self.assertAlmostEqual(positions[0].entry_price, 100.0, places=12)
        # Maker fee = 10.0 * 100.0 * 2 bps = 0.20
        self.assertAlmostEqual(positions[0].commission, 0.20, places=9)

    def test_market_order_insert_latency(self) -> None:
        t0 = 1_000 * _NS_PER_MS
        latency = LatencyModel(insert_latency_ms=50.0)
        engine = PaperEngine(PaperEngineConfig(latency_model=latency))
        spec = _btc_spec()

        req = OrderRequest(
            client_order_id="mkt-lat",
            symbol="BTCUSDT",
            side="BUY",
            order_type="MARKET",
            quantity=1.0,
        )
        receipt = engine.place_order(req, {"bid": 100.0, "ask": 100.0}, spec, ts_ns=t0)
        self.assertEqual(receipt.status, "PENDING")
        self.assertEqual(len(engine.positions()), 0)

        # At t0 + 49ms: still in-flight
        res_early = engine.mark_to_market(
            {"BTCUSDT": {"bid": 101.0, "ask": 101.0}},
            {"BTCUSDT": spec},
            ts_ns=t0 + 49 * _NS_PER_MS,
        )
        self.assertEqual(len(res_early["filledOrders"]), 0)

        # At t0 + 50ms: fills at the t0+50ms market price (102.5)
        res_due = engine.mark_to_market(
            {"BTCUSDT": {"bid": 102.5, "ask": 102.5}},
            {"BTCUSDT": spec},
            ts_ns=t0 + 50 * _NS_PER_MS,
        )
        self.assertEqual(len(res_due["filledOrders"]), 1)
        self.assertAlmostEqual(res_due["filledOrders"][0]["fillPrice"], 102.5, places=12)

    def test_modify_and_cancel_latency(self) -> None:
        t0 = 1_000 * _NS_PER_MS
        latency = LatencyModel(
            insert_latency_ms=0.0,
            modify_latency_ms=20.0,
            cancel_latency_ms=30.0,
        )
        engine = PaperEngine(PaperEngineConfig(latency_model=latency))
        spec = _btc_spec()

        req = OrderRequest(
            client_order_id="lim-mc",
            symbol="BTCUSDT",
            side="BUY",
            order_type="LIMIT",
            quantity=1.0,
            price=95.0,
        )
        r = engine.place_order(req, {"bid": 100.0, "ask": 100.5}, spec, ts_ns=t0)
        order_id = r.broker_order_id

        # Submit modify to 98.0 at t0 (effective at t0 + 20ms)
        mod_r = engine.modify_order(order_id, OrderModifyRequest(price=98.0), ts_ns=t0)
        self.assertTrue(mod_r.raw["inFlight"])
        self.assertEqual(mod_r.raw["effectiveTsNs"], t0 + 20 * _NS_PER_MS)

        # At t0 + 19ms, price is still 95.0 so ask=97.0 does NOT trigger
        m1 = engine.mark_to_market(
            {"BTCUSDT": {"bid": 96.9, "ask": 97.0}},
            {"BTCUSDT": spec},
            ts_ns=t0 + 19 * _NS_PER_MS,
        )
        self.assertEqual(len(m1["filledOrders"]), 0)
        self.assertAlmostEqual(engine.open_orders()[0].price or 0.0, 95.0, places=12)

        # At t0 + 20ms, modify takes effect (price becomes 98.0); quote at 99.0 does not fill
        engine.mark_to_market(
            {"BTCUSDT": {"bid": 98.9, "ask": 99.0}},
            {"BTCUSDT": spec},
            ts_ns=t0 + 20 * _NS_PER_MS,
        )
        self.assertAlmostEqual(engine.open_orders()[0].price or 0.0, 98.0, places=12)

        # Submit cancel at t0 + 20ms (effective at t0 + 50ms)
        can_r = engine.cancel_order(order_id, ts_ns=t0 + 20 * _NS_PER_MS)
        self.assertEqual(can_r.status, "PENDING")
        self.assertEqual(can_r.raw["effectiveTsNs"], t0 + 50 * _NS_PER_MS)

        # At t0 + 49ms: order still live
        engine.mark_to_market(
            {"BTCUSDT": {"bid": 98.9, "ask": 99.0}},
            {"BTCUSDT": spec},
            ts_ns=t0 + 49 * _NS_PER_MS,
        )
        self.assertEqual(len(engine.open_orders()), 1)

        # At t0 + 50ms: cancel completes
        engine.mark_to_market(
            {"BTCUSDT": {"bid": 98.9, "ask": 99.0}},
            {"BTCUSDT": spec},
            ts_ns=t0 + 50 * _NS_PER_MS,
        )
        self.assertEqual(len(engine.open_orders()), 0)

    def test_deterministic_seeded_jitter(self) -> None:
        m1 = LatencyModel(insert_latency_ms=10.0, jitter_ms=5.0, seed=12345)
        m2 = LatencyModel(insert_latency_ms=10.0, jitter_ms=5.0, seed=12345)
        seq1 = [m1.sample_latency_ns("insert") for _ in range(10)]
        seq2 = [m2.sample_latency_ns("insert") for _ in range(10)]
        self.assertEqual(seq1, seq2)
        for ns in seq1:
            self.assertGreaterEqual(ns, 10 * _NS_PER_MS)
            self.assertLessEqual(ns, 15 * _NS_PER_MS)
        m1.reset()
        self.assertEqual([m1.sample_latency_ns("insert") for _ in range(10)], seq1)


class TestMakerTakerFeesAndVnStockSellTax(unittest.TestCase):
    def test_maker_vs_taker_fee_separation_and_crossing_limit(self) -> None:
        book = OrderBookL2(
            symbol="BTCUSDT",
            bids=[(99.0, 10.0)],
            asks=[(100.0, 4.0), (101.0, 10.0)],
            ts_ns=1_000 * _NS_PER_MS,
        )
        fees = FeeSchedule(maker_fee_bps=1.0, taker_fee_bps=5.0)
        sim = OrderBookL2Simulator(fee_schedule=fees)
        engine = PaperEngine(
            PaperEngineConfig(
                initial_balance=100_000.0,
                leverage=10.0,
                orderbook_sim=sim,
                fee_schedule=fees,
            )
        )
        spec = _btc_spec()

        # Crossing BUY LIMIT for 10.0 @ 100.0:
        # 4.0 immediately crosses ask@100.0 as TAKER (5 bps -> 4*100*0.0005 = 0.20)
        # 6.0 rests on book as MAKER
        req = OrderRequest(
            client_order_id="cross-lim",
            symbol="BTCUSDT",
            side="BUY",
            order_type="LIMIT",
            quantity=10.0,
            price=100.0,
        )
        r = engine.place_order(req, book, spec)
        self.assertEqual(r.status, "PARTIAL")
        self.assertAlmostEqual(r.filled_qty, 4.0, places=12)
        self.assertEqual(r.raw["liquidity"], "TAKER")
        self.assertAlmostEqual(r.commission, 0.20, places=9)

        # Next tick fills the resting 6.0 @ 100.0 as MAKER (1 bps -> 6*100*0.0001 = 0.06)
        m = engine.mark_to_market(
            {"BTCUSDT": {"bid": 99.9, "ask": 100.0, "volume": 10.0}},
            {"BTCUSDT": spec},
        )
        self.assertEqual(len(m["filledOrders"]), 1)
        self.assertEqual(m["filledOrders"][0]["liquidity"], "MAKER")
        self.assertAlmostEqual(m["filledOrders"][0]["filledQty"], 6.0, places=12)
        self.assertAlmostEqual(m["filledOrders"][0]["commission"], 0.06, places=9)

        pos = engine.positions()[0]
        self.assertAlmostEqual(pos.quantity, 10.0, places=12)
        self.assertAlmostEqual(pos.commission, 0.26, places=9)

    def test_vn_stock_sell_tax_10bps_on_close(self) -> None:
        # VN-Stock: 15 bps brokerage (0.15%) + 10 bps sell tax (0.1%)
        vn_fees = FeeSchedule.vn_stock(
            maker_fee_bps=15.0, taker_fee_bps=15.0, sell_tax_bps=10.0
        )
        engine = PaperEngine(
            PaperEngineConfig(
                initial_balance=1_000_000_000.0,
                leverage=1.0,
                currency="VND",
                fee_schedule=vn_fees,
            )
        )
        spec = _vn_stock_spec("FPT")

        # BUY 1,000 shares @ 100,000 VND = 100,000,000 VND notional
        # Buy fee: 0.15% = 150,000 VND, tax = 0 VND
        buy_r = engine.place_order(
            OrderRequest(
                client_order_id="vn-buy",
                symbol="FPT",
                side="BUY",
                order_type="MARKET",
                quantity=1000.0,
            ),
            {"bid": 100_000.0, "ask": 100_000.0},
            spec,
        )
        self.assertAlmostEqual(buy_r.commission, 150_000.0, places=6)
        self.assertAlmostEqual(buy_r.raw["tax"], 0.0, places=6)

        # SELL (close LONG) 1,000 shares @ 110,000 VND = 110,000,000 VND notional
        # Sell commission = 0.15% = 165,000 VND
        # Sell tax = 0.10% = 110,000 VND
        # Total close fee = 275,000 VND
        close_r = engine.close_position(
            buy_r.broker_order_id,
            None,
            {"bid": 110_000.0, "ask": 110_000.0},
            spec,
        )
        self.assertAlmostEqual(close_r.commission, 275_000.0, places=6)
        self.assertAlmostEqual(close_r.raw["tax"], 110_000.0, places=6)
        # Gross PnL = +10,000,000; total fees = 150,000 + 275,000 = 425,000 -> Net = 9,575,000
        self.assertAlmostEqual(close_r.raw["grossPnl"], 10_000_000.0, places=6)
        self.assertAlmostEqual(close_r.raw["netPnl"], 9_575_000.0, places=6)


class TestBackwardCompatibility(unittest.TestCase):
    def test_default_paper_engine_config_has_opt_in_fields_none(self) -> None:
        cfg = PaperEngineConfig()
        self.assertIsNone(cfg.latency_model)
        self.assertIsNone(cfg.orderbook_sim)
        self.assertIsNone(cfg.fee_schedule)

        engine = PaperEngine(cfg)
        spec = _btc_spec()
        r = engine.place_order(
            OrderRequest(
                client_order_id="legacy-1",
                symbol="BTCUSDT",
                side="BUY",
                order_type="MARKET",
                quantity=1.0,
            ),
            100.0,
            spec,
        )
        self.assertEqual(r.status, "FILLED")
        self.assertAlmostEqual(r.avg_fill_price, 100.0, places=12)
        self.assertAlmostEqual(r.commission, 0.0, places=12)


if __name__ == "__main__":
    unittest.main()
