import { describe, expect, it } from 'vitest';
import {
  basketBreakEven,
  breakEvenAction,
  buildGrid,
  lotsForRisk,
  newOrderGroup,
  orderGroupFromComment,
  resolveSmartKind,
  riskAt,
  snapLots,
  snapPrice,
  stopForRisk,
  type InstrumentSpec,
} from '../../../src/features/terminal/services/orderPlanning.ts';

// XAUUSD-like: 0.01 tick, 100 money per 1.00 price per lot.
const spec: InstrumentSpec = {
  tickSize: 0.01,
  valuePerPrice: 100,
  minLot: 0.01,
  lotStep: 0.01,
  maxLot: 50,
};
const quote = { bid: 2000, ask: 2000.2 };

describe('snapLots / snapPrice', () => {
  it('snaps to the lot step and rejects volumes below the minimum', () => {
    expect(snapLots(0.126, spec)).toBe(0.13);
    expect(snapLots(0.126, spec, 'floor')).toBe(0.12);
    expect(snapLots(0.004, spec)).toBeNull();
    expect(snapLots(80, spec)).toBe(50);
    expect(snapLots(0.3, { minLot: 0.1, lotStep: 0.1, maxLot: 10 }, 'floor')).toBe(0.3);
  });

  it('snaps prices in the requested direction', () => {
    expect(snapPrice(1.23456, 0.0001)).toBe(1.2346);
    expect(snapPrice(1.23451, 0.0001, 'down')).toBe(1.2345);
    expect(snapPrice(1.23451, 0.0001, 'up')).toBe(1.2346);
    expect(snapPrice(2000.3, 0.25, 'down')).toBe(2000.25);
  });
});

describe('resolveSmartKind', () => {
  it('derives limit / stop from price vs the executable quote', () => {
    expect(resolveSmartKind('BUY', 1990, quote, 0.01)).toBe('LIMIT');
    expect(resolveSmartKind('BUY', 2010, quote, 0.01)).toBe('STOP');
    expect(resolveSmartKind('SELL', 2010, quote, 0.01)).toBe('LIMIT');
    expect(resolveSmartKind('SELL', 1990, quote, 0.01)).toBe('STOP');
  });

  it('treats prices within half a tick of the market as market orders', () => {
    expect(resolveSmartKind('BUY', 2000.2, quote, 0.01)).toBe('MARKET');
    expect(resolveSmartKind('SELL', 2000.004, quote, 0.01)).toBe('MARKET');
    // A buy at the bid is below the ask: a limit, not market.
    expect(resolveSmartKind('BUY', 2000, quote, 0.01)).toBe('LIMIT');
  });
});

describe('risk sizing', () => {
  it('computes lots from risk money and never exceeds the risk', () => {
    const result = lotsForRisk({ risk: 100, entry: 2000, stopLoss: 1995, spec });
    expect(result).toEqual({ ok: true, lots: 0.2, risk: 100 });
    const odd = lotsForRisk({ risk: 105, entry: 2000, stopLoss: 1993, spec });
    expect(odd.ok && odd.lots).toBe(0.15);
    expect(odd.ok && odd.risk).toBeLessThanOrEqual(105);
  });

  it('includes round-trip commission', () => {
    const result = lotsForRisk({
      risk: 100,
      entry: 2000,
      stopLoss: 1995,
      spec,
      commissionPerLotSide: 3.5,
    });
    // 507 money per lot → 0.19 lots.
    expect(result.ok && result.lots).toBe(0.19);
  });

  it('rejects stops at entry and risk below the minimum lot', () => {
    expect(lotsForRisk({ risk: 100, entry: 2000, stopLoss: 2000, spec }).ok).toBe(false);
    expect(lotsForRisk({ risk: 0.5, entry: 2000, stopLoss: 1990, spec }).ok).toBe(false);
  });

  it('computes the stop price from risk money for both sides', () => {
    expect(stopForRisk({ risk: 100, entry: 2000, lots: 0.2, side: 'BUY', spec })).toEqual(
      { ok: true, stopLoss: 1995, risk: 100 },
    );
    expect(
      stopForRisk({ risk: 100, entry: 2000, lots: 0.2, side: 'SELL', spec }),
    ).toEqual({ ok: true, stopLoss: 2005, risk: 100 });
    const rounded = stopForRisk({ risk: 100, entry: 2000, lots: 0.3, side: 'BUY', spec });
    expect(rounded.ok && rounded.stopLoss).toBe(1996.67);
    expect(rounded.ok && rounded.risk).toBeLessThanOrEqual(100);
  });

  it('round-trips lots → stop → lots', () => {
    const stop = stopForRisk({ risk: 250, entry: 2000, lots: 0.5, side: 'SELL', spec });
    expect(stop.ok).toBe(true);
    const lots = lotsForRisk({
      risk: 250,
      entry: 2000,
      stopLoss: stop.ok ? stop.stopLoss : 0,
      spec,
    });
    expect(lots.ok && lots.lots).toBe(0.5);
  });

  it('rejects a risk that cannot cover commission', () => {
    expect(
      stopForRisk({
        risk: 1,
        entry: 2000,
        lots: 1,
        side: 'BUY',
        spec,
        commissionPerLotSide: 3,
      }).ok,
    ).toBe(false);
  });
});

describe('buildGrid', () => {
  it('builds a buy limit ladder below the market with multiplied lots', () => {
    const grid = buildGrid({
      side: 'BUY',
      startPrice: 1999,
      count: 4,
      step: 1.5,
      baseLots: 0.1,
      lotMode: 'multiply',
      lotFactor: 1.5,
      stopLoss: { mode: 'price', value: 1990 },
      takeProfit: { mode: 'offset', value: 3 },
      quote,
      spec,
    });
    expect(grid.ok).toBe(true);
    if (!grid.ok) {
      return;
    }
    expect(grid.legs.map((leg) => leg.price)).toEqual([1999, 1997.5, 1996, 1994.5]);
    expect(grid.legs.map((leg) => leg.lots)).toEqual([0.1, 0.15, 0.23, 0.34]);
    expect(grid.legs.every((leg) => leg.kind === 'LIMIT')).toBe(true);
    expect(grid.legs.map((leg) => leg.takeProfit)).toEqual([2002, 2000.5, 1999, 1997.5]);
    expect(grid.totalLots).toBe(0.82);
    expect(grid.totalRisk).toBe(
      Number(
        grid.legs
          .reduce((sum, leg) => sum + riskAt(leg.price, 1990, leg.lots, spec), 0)
          .toFixed(2),
      ),
    );
  });

  it('derives the smart kind on both sides of the quote', () => {
    const grid = buildGrid({
      side: 'SELL',
      startPrice: 1999,
      count: 3,
      step: 100,
      stepUnit: 'points',
      baseLots: 0.1,
      quote,
      spec,
    });
    expect(grid.ok && grid.legs.map((leg) => [leg.kind, leg.price])).toEqual([
      ['STOP', 1999],
      ['MARKET', 2000],
      ['LIMIT', 2001],
    ]);
  });

  it('adds lots linearly and validates count, steps and brackets', () => {
    const grid = buildGrid({
      side: 'BUY',
      startPrice: 1990,
      count: 3,
      step: 1,
      baseLots: 0.1,
      lotMode: 'add',
      lotFactor: 0.05,
      quote,
      spec,
    });
    expect(grid.ok && grid.legs.map((leg) => leg.lots)).toEqual([0.1, 0.15, 0.2]);
    const base = { side: 'BUY' as const, startPrice: 1990, baseLots: 0.1, quote, spec };
    expect(buildGrid({ ...base, count: 0, step: 1 }).ok).toBe(false);
    expect(buildGrid({ ...base, count: 21, step: 1 }).ok).toBe(false);
    expect(buildGrid({ ...base, count: 2, step: 0.001 }).ok).toBe(false);
    expect(
      buildGrid({ ...base, count: 2, step: 1, stopLoss: { mode: 'price', value: 1995 } })
        .ok,
    ).toBe(false);
    expect(
      buildGrid({ ...base, count: 3, step: 1, lotMode: 'multiply', lotFactor: 1000 }).ok,
    ).toBe(false);
  });
});

describe('basket break-even', () => {
  it('weights entries by volume for buys and sells', () => {
    const buy = basketBreakEven(
      [
        { side: 'BUY', entryPrice: 2000, quantity: 0.1 },
        { side: 'BUY', entryPrice: 1990, quantity: 0.3 },
      ],
      spec,
    );
    expect(buy?.price).toBe(1992.5);
    const sell = basketBreakEven(
      [
        { side: 'SELL', entryPrice: 2000, quantity: 1 },
        { side: 'SELL', entryPrice: 2010, quantity: 1 },
      ],
      spec,
    );
    expect(sell?.price).toBe(2005);
  });

  it('moves BE away from the loss by fees, swap cost and exit commission', () => {
    const legs = [
      { side: 'BUY' as const, entryPrice: 2000, quantity: 0.5, fees: 3.5, swap: -1.5 },
      { side: 'BUY' as const, entryPrice: 1990, quantity: 0.5, fees: 3.5 },
    ];
    // Costs: 7 fees + 1.5 swap + 7 exit = 15.5 → 0.155 price over 1 lot → round up.
    expect(basketBreakEven(legs, spec, 7)?.price).toBe(1995.16);
    const sell = basketBreakEven(
      legs.map((leg) => ({ ...leg, side: 'SELL' as const })),
      spec,
      7,
    );
    expect(sell?.price).toBe(1994.84);
  });

  it('refuses mixed sides and empty baskets', () => {
    expect(basketBreakEven([], spec)).toBeNull();
    expect(
      basketBreakEven(
        [
          { side: 'BUY', entryPrice: 1, quantity: 1 },
          { side: 'SELL', entryPrice: 1, quantity: 1 },
        ],
        spec,
      ),
    ).toBeNull();
  });
});

describe('breakEvenAction', () => {
  it('moves SL to BE when the market is beyond it in profit', () => {
    expect(
      breakEvenAction({ side: 'BUY', breakEven: 1990, quote, tickSize: 0.01 }),
    ).toEqual({ type: 'stopLoss', price: 1990 });
    expect(
      breakEvenAction({ side: 'SELL', breakEven: 2010, quote, tickSize: 0.01 }),
    ).toEqual({ type: 'stopLoss', price: 2010 });
  });

  it('turns an under-water BE into a draft TP', () => {
    expect(
      breakEvenAction({ side: 'BUY', breakEven: 2010, quote, tickSize: 0.01 }),
    ).toEqual({ type: 'takeProfit', price: 2010, draft: true });
    expect(
      breakEvenAction({ side: 'SELL', breakEven: 1990, quote, tickSize: 0.01 }),
    ).toEqual({ type: 'takeProfit', price: 1990, draft: true });
  });

  it('blocks levels inside the broker stops distance', () => {
    expect(
      breakEvenAction({
        side: 'BUY',
        breakEven: 1999.5,
        quote,
        tickSize: 0.01,
        stopsLevel: 1,
      }).type,
    ).toBe('blocked');
  });
});

describe('order groups', () => {
  it('parses MT5 comments and generates short alphanumeric tags', () => {
    expect(orderGroupFromComment('ZoneT g:AB12')).toBe('AB12');
    expect(orderGroupFromComment('ZoneT')).toBeUndefined();
    expect(orderGroupFromComment(null)).toBeUndefined();
    expect(newOrderGroup(() => 0)).toBe('AAAAAA');
    expect(newOrderGroup()).toMatch(/^[A-Z0-9]{6}$/);
  });
});
