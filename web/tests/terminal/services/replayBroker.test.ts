import { describe, expect, it } from 'vitest';
import {
  commandVisible,
  emptyReplayBook,
  replayEquity,
  replayPositionPnl,
  replayStats,
  runReplayEvents,
  type BrokerCommand,
  type BrokerSettings,
  type ReplayInstrument,
  type ReplayOrder,
  type ReplayQuote,
} from '../../../src/features/terminal/services/replayBroker.ts';

const settings: BrokerSettings = {
  startingBalance: 10_000,
  currency: 'USD',
  commissionPerLotSide: 0,
};
const instrument: ReplayInstrument = {
  symbol: 'XAUUSD',
  tickSize: 0.01,
  valuePerPrice: 100,
  minLot: 0.01,
  lotStep: 0.01,
  maxLot: 100,
};
const tick = (
  timeMs: number,
  bid: number,
  ask: number,
  sequence = 0,
  symbol = 'XAUUSD',
): ReplayQuote => ({ timeMs, bid, ask, sequence, symbol, last: 0, volume: 1 });

function place(
  side: 'BUY' | 'SELL' = 'BUY',
  extra: Partial<ReplayOrder> = {},
  quote = tick(1000, 100, 100.4),
): BrokerCommand {
  return {
    id: 'command',
    at: quote.timeMs,
    position: null,
    quote,
    action: {
      type: 'place',
      order: {
        id: 'order',
        symbol: quote.symbol,
        side,
        quantity: 1,
        kind: 'MARKET',
        stopLoss: null,
        takeProfit: null,
        instrument,
        createdAt: quote.timeMs,
        ...extra,
      },
    },
  };
}

const initial = () => emptyReplayBook(settings);
describe('historical Bid/Ask execution', () => {
  it('matches MT5 Buy Ask / Sell Bid and charges spread once through actual exits', () => {
    const book = runReplayEvents(initial(), settings, [], [place()]);
    expect(book.positions[0]!.entryPrice).toBe(100.4);
    expect(replayPositionPnl(book.positions[0]!, tick(1000, 100, 100.4))).toBeCloseTo(
      -40,
    );
    const closed = runReplayEvents(
      book,
      settings,
      [],
      [
        {
          id: 'close',
          at: 2000,
          position: null,
          quote: tick(2000, 101, 101.8),
          action: { type: 'close', id: 'order' },
        },
      ],
    );
    expect(closed.deals[0]!.exitPrice).toBe(101);
    expect(closed.deals[0]!.netPnl).toBeCloseTo(60);
    expect(closed.balance).toBeCloseTo(10_060);
    expect(closed.deals[0]!.entryAsk - closed.deals[0]!.entryBid).toBeCloseTo(0.4);
    expect(closed.deals[0]!.exitAsk - closed.deals[0]!.exitBid).toBeCloseTo(0.8);
  });
  it('marks shorts to Ask, including widening spread with an unchanged Bid', () => {
    const book = runReplayEvents(
      initial(),
      settings,
      [],
      [place('SELL', { stopLoss: 101 })],
    );
    const widened = runReplayEvents(book, settings, [tick(2000, 100, 101.2)]);
    expect(widened.positions).toHaveLength(0);
    expect(widened.deals[0]!).toMatchObject({
      reason: 'SL',
      entryPrice: 100,
      exitPrice: 101.2,
    });
    expect(widened.balance).toBeCloseTo(9880);
  });
  it('processes SL before a later recovery, with actual gap slippage', () => {
    const book = runReplayEvents(
      initial(),
      settings,
      [],
      [place('BUY', { stopLoss: 99, takeProfit: 103 })],
    );
    const result = runReplayEvents(book, settings, [
      tick(3000, 104, 104.4),
      tick(2000, 97, 97.4),
    ]);
    expect(result.deals).toHaveLength(1);
    expect(result.deals[0]!).toMatchObject({
      reason: 'SL',
      exitPrice: 97,
      closedAt: 2000,
    });
  });
  it.each([
    ['BUY', 'LIMIT', 99, 98.5, 98.9, 98.9],
    ['BUY', 'STOP', 102, 103, 103.4, 103.4],
    ['SELL', 'LIMIT', 102, 103, 103.4, 103],
    ['SELL', 'STOP', 99, 98.5, 98.9, 98.5],
  ] as const)(
    'triggers %s %s on the correct side and fills at the executable quote',
    (side, kind, price, bid, ask, fill) => {
      const book = runReplayEvents(
        initial(),
        settings,
        [],
        [place(side, { kind, price })],
      );
      expect(book.positions).toHaveLength(0);
      expect(book.orders).toHaveLength(1);
      const result = runReplayEvents(book, settings, [tick(2000, bid, ask)]);
      expect(result.orders).toHaveLength(0);
      expect(result.positions[0]!.entryPrice).toBe(fill);
    },
  );
  it('does not fill a Buy Limit when Bid touches but Ask does not', () => {
    const book = runReplayEvents(
      initial(),
      settings,
      [],
      [place('BUY', { kind: 'LIMIT', price: 99 })],
    );
    const result = runReplayEvents(book, settings, [tick(2000, 98.8, 99.2)]);
    expect(result.orders).toHaveLength(1);
  });
  it('handles TP on Bid for longs and Ask for shorts', () => {
    const long = runReplayEvents(
      initial(),
      settings,
      [],
      [place('BUY', { takeProfit: 102 })],
    );
    expect(
      runReplayEvents(long, settings, [tick(2000, 101.8, 102.2)]).positions,
    ).toHaveLength(1);
    expect(
      runReplayEvents(long, settings, [tick(2000, 102, 102.4)]).deals[0]!.reason,
    ).toBe('TP');
    const short = runReplayEvents(
      initial(),
      settings,
      [],
      [place('SELL', { takeProfit: 98 })],
    );
    expect(
      runReplayEvents(short, settings, [tick(2000, 97.8, 98.2)]).positions,
    ).toHaveLength(1);
    expect(
      runReplayEvents(short, settings, [tick(2000, 97.6, 98)]).deals[0]!.reason,
    ).toBe('TP');
  });
  it('moves replay stop to entry at the break-even trigger without closing the position', () => {
    const long = runReplayEvents(
      initial(),
      settings,
      [],
      [place('BUY', { stopLoss: 99, breakEvenTrigger: 101 })],
    );
    const movedLong = runReplayEvents(long, settings, [tick(2000, 101, 101.4)]);
    expect(movedLong.positions[0]).toMatchObject({
      stopLoss: 100.4,
      breakEvenTrigger: null,
    });
    expect(movedLong.deals).toHaveLength(0);
    expect(
      runReplayEvents(movedLong, settings, [tick(3000, 100.4, 100.8)]).deals[0],
    ).toMatchObject({ reason: 'SL', exitPrice: 100.4 });

    const short = runReplayEvents(
      initial(),
      settings,
      [],
      [place('SELL', { stopLoss: 101, breakEvenTrigger: 99 })],
    );
    const movedShort = runReplayEvents(short, settings, [tick(2000, 98.6, 99)]);
    expect(movedShort.positions[0]).toMatchObject({
      stopLoss: 100,
      breakEvenTrigger: null,
    });
    expect(movedShort.deals).toHaveLength(0);
    expect(
      runReplayEvents(movedShort, settings, [tick(3000, 99.6, 100)]).deals[0],
    ).toMatchObject({ reason: 'SL', exitPrice: 100 });
  });
  it('keeps break-even triggers disabled by default and carries an explicit trigger through pending fills', () => {
    const fallback = runReplayEvents(initial(), settings, [], [place('BUY')]);
    expect(fallback.positions[0]?.breakEvenTrigger).toBeUndefined();
    const pending = runReplayEvents(
      initial(),
      settings,
      [],
      [place('BUY', { kind: 'LIMIT', price: 99, stopLoss: 98, breakEvenTrigger: 101 })],
    );
    expect(pending.orders[0]?.breakEvenTrigger).toBe(101);
    const filled = runReplayEvents(pending, settings, [tick(2000, 98.8, 99)]);
    expect(filled.positions[0]?.breakEvenTrigger).toBe(101);
    expect(
      runReplayEvents(filled, settings, [tick(3000, 101, 101.4)]).positions[0],
    ).toMatchObject({ stopLoss: 99, breakEvenTrigger: null });
  });
  it('preserves intramillisecond command order without looking at later ticks', () => {
    const order = place('BUY', { stopLoss: 99 });
    order.position = { symbol: 'XAUUSD', sequence: 0 };
    const result = runReplayEvents(
      initial(),
      settings,
      [tick(1000, 100, 100.4, 0), tick(1000, 98, 98.4, 1)],
      [order],
    );
    expect(result.deals[0]!).toMatchObject({
      entryPrice: 100.4,
      exitPrice: 98,
      reason: 'SL',
    });
    expect(
      commandVisible({ ...order, position: { symbol: 'XAUUSD', sequence: 1 } }, 1000, {
        symbol: 'XAUUSD',
        sequence: 0,
      }),
    ).toBe(false);
    expect(commandVisible(order, 1000, null)).toBe(true);
  });
  it('charges entry and exit fees proportionally on partial closes', () => {
    const charged = { ...settings, commissionPerLotSide: 3 };
    const open = runReplayEvents(emptyReplayBook(charged), charged, [], [place()]);
    expect(open.balance).toBe(9997);
    const half: BrokerCommand = {
      id: 'half',
      at: 2000,
      position: null,
      quote: tick(2000, 101, 101.4),
      action: { type: 'close', id: 'order', quantity: 0.5 },
    };
    const split = runReplayEvents(open, charged, [], [half]);
    expect(split.positions[0]!).toMatchObject({ quantity: 0.5, entryFee: 1.5 });
    expect(split.deals[0]!.fees).toBe(3);
    const closed = runReplayEvents(
      split,
      charged,
      [],
      [{ ...half, id: 'rest', action: { type: 'close', id: 'order' } }],
    );
    expect(closed.deals.reduce((sum, d) => sum + d.fees, 0)).toBe(6);
    expect(closed.balance).toBeCloseTo(10_054);
    expect(replayStats(closed, charged).net).toBeCloseTo(54);
  });
  it('validates lot steps, bracket direction and pending entry; cannot move a filled entry', () => {
    expect(() =>
      runReplayEvents(initial(), settings, [], [place('BUY', { quantity: 0.015 })]),
    ).toThrow('steps');
    expect(() =>
      runReplayEvents(initial(), settings, [], [place('BUY', { stopLoss: 101 })]),
    ).toThrow('SL');
    expect(() =>
      runReplayEvents(
        initial(),
        settings,
        [],
        [place('BUY', { kind: 'LIMIT', price: 102 })],
      ),
    ).toThrow('LIMIT');
    expect(() =>
      runReplayEvents(initial(), settings, [], [place('BUY', { stopLoss: 99.123 })]),
    ).toThrow('tick size');
    const open = runReplayEvents(initial(), settings, [], [place()]);
    expect(() =>
      runReplayEvents(
        open,
        settings,
        [],
        [
          {
            id: 'edit',
            at: 2000,
            position: null,
            quote: tick(2000, 101, 101.4),
            action: { type: 'modify', id: 'order', changes: { price: 90 } },
          },
        ],
      ),
    ).toThrow('cannot be moved');
    expect(open.positions[0]!.entryPrice).toBe(100.4);
  });
  it('ignores invalid quotes and keeps different symbols isolated', () => {
    const book = runReplayEvents(
      initial(),
      settings,
      [],
      [place('BUY', { stopLoss: 99 })],
    );
    const result = runReplayEvents(book, settings, [
      tick(2000, 0, 0),
      tick(3000, 90, 90.4, 0, 'EURUSD'),
    ]);
    expect(result.positions).toHaveLength(1);
    expect(result.deals).toHaveLength(0);
  });
  it('measures equity drawdown on every tick even when price recovers in the same minute', () => {
    const open = runReplayEvents(initial(), settings, [], [place()]);
    const result = runReplayEvents(open, settings, [
      tick(2000, 90, 90.4),
      tick(3000, 110, 110.4),
    ]);
    expect(result.maxDrawdown).toBeCloseTo(1040);
    expect(result.maxDrawdownPercent).toBeCloseTo(10.4);
    expect(replayEquity(result)).toBeCloseTo(10_960);
    expect(open.balance).toBe(10_000);
    expect(open.positions).toHaveLength(1);
  });
});
