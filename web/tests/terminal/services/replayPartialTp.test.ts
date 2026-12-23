import { describe, it, expect } from 'vitest';
import {
  emptyReplayBook,
  runReplayEvents,
  type ReplayOrder,
  type BrokerCommand,
  type ReplayQuote,
} from '../../../src/features/terminal/services/replayBroker.ts';
const settings = { startingBalance: 10000, currency: 'USD', commissionPerLotSide: 2 };
const instrument = {
  symbol: 'XAUUSD',
  tickSize: 0.01,
  valuePerPrice: 100,
  minLot: 0.01,
  lotStep: 0.01,
  maxLot: 100,
};
const tick = (timeMs: number, bid: number, ask = bid + 0.1): ReplayQuote => ({
  symbol: 'XAUUSD',
  timeMs,
  bid,
  ask,
  sequence: 0,
  last: 0,
  volume: 1,
});
const place = (changes: Partial<ReplayOrder> = {}): BrokerCommand => ({
  id: 'place',
  at: 1000,
  position: null,
  quote: tick(1000, 100),
  action: {
    type: 'place',
    order: {
      id: 'p',
      symbol: 'XAUUSD',
      side: 'BUY',
      kind: 'MARKET',
      quantity: 1,
      stopLoss: 99,
      takeProfit: 104,
      createdAt: 1000,
      instrument,
      partialTakeProfits: [
        { id: 'tp1', price: 101, quantity: 0.25 },
        { id: 'tp2', price: 102, quantity: 0.5 },
      ],
      ...changes,
    },
  },
});
const opened = (changes: Partial<ReplayOrder> = {}) =>
  runReplayEvents(emptyReplayBook(settings), settings, [], [place(changes)]);
describe('replay partial take profits', () => {
  it('closes configured lots at historical Bid and allocates entry/exit fees once', () => {
    const first = runReplayEvents(opened(), settings, [tick(2000, 101)]);
    expect(first.positions[0]?.quantity).toBe(0.75);
    expect(first.positions[0]?.partialTakeProfits?.map((t) => t.id)).toEqual(['tp2']);
    expect(first.deals[0]).toMatchObject({
      reason: 'Partial TP',
      quantity: 0.25,
      entryFee: 0.5,
      fees: 1,
      exitPrice: 101,
    });
    const second = runReplayEvents(first, settings, [tick(3000, 102), tick(4000, 104)]);
    expect(second.positions).toHaveLength(0);
    expect(second.deals.map((d) => d.quantity)).toEqual([0.25, 0.5, 0.25]);
    expect(second.deals.reduce((sum, d) => sum + d.fees, 0)).toBe(4);
    expect(second.balance - 10000).toBeCloseTo(
      second.deals.reduce((sum, d) => sum + d.netPnl, 0),
    );
  });
  it('processes every crossed target in a gap once at the executable quote', () => {
    const result = runReplayEvents(opened(), settings, [
      tick(2000, 105),
      tick(3000, 106),
    ]);
    expect(result.deals.map((d) => [d.reason, d.quantity, d.exitPrice])).toEqual([
      ['Partial TP', 0.25, 105],
      ['Partial TP', 0.5, 105],
      ['TP', 0.25, 105],
    ]);
  });
  it('uses Ask for short targets and preserves stops on remaining lots', () => {
    const start = opened({
      side: 'SELL',
      stopLoss: 102,
      takeProfit: 96,
      partialTakeProfits: [{ id: 'short', price: 99, quantity: 0.5 }],
    });
    const untouched = runReplayEvents(start, settings, [tick(2000, 98.9, 99.1)]);
    expect(untouched.deals).toHaveLength(0);
    const partial = runReplayEvents(untouched, settings, [tick(3000, 98.8, 99)]);
    expect(partial.positions[0]?.quantity).toBe(0.5);
    const stopped = runReplayEvents(partial, settings, [tick(4000, 102, 102.1)]);
    expect(stopped.deals.at(-1)).toMatchObject({ reason: 'SL', quantity: 0.5 });
  });
  it('fits remaining target quantities after a manual partial close', () => {
    const quote = tick(2000, 100.5);
    const command: BrokerCommand = {
      id: 'manual',
      at: 2000,
      position: null,
      quote,
      action: { type: 'close', id: 'p', quantity: 0.5 },
    };
    const result = runReplayEvents(opened(), settings, [], [command]);
    expect(result.positions[0]?.partialTakeProfits?.map((t) => t.quantity)).toEqual([
      0.25, 0.25,
    ]);
    expect(runReplayEvents(result, settings, [tick(3000, 103)]).positions).toHaveLength(
      0,
    );
  });
  it('rejects over-allocation, wrong price side and invalid lot sizes', () => {
    for (const partialTakeProfits of [
      [{ id: 'x', price: 101, quantity: 1.1 }],
      [{ id: 'x', price: 99, quantity: 0.5 }],
      [{ id: 'x', price: 101, quantity: 0.015 }],
      [{ id: 'x', price: 105, quantity: 0.5 }],
    ]) {
      expect(() => opened({ partialTakeProfits })).toThrow();
    }
  });
  it('reconstructs partial fills deterministically after rewind', () => {
    const command = place();
    const ticks = [tick(2000, 101), tick(3000, 102), tick(4000, 104)];
    const first = runReplayEvents(emptyReplayBook(settings), settings, ticks, [command]);
    const rewound = runReplayEvents(
      emptyReplayBook(settings),
      settings,
      ticks.filter((t) => t.timeMs <= 2000),
      [command],
    );
    expect(rewound.positions[0]?.quantity).toBe(0.75);
    expect(rewound.deals).toHaveLength(1);
    expect(
      runReplayEvents(
        rewound,
        settings,
        ticks.filter((t) => t.timeMs > 2000),
      ),
    ).toEqual(first);
  });
});
