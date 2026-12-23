import { beforeEach, describe, expect, it, vi } from 'vitest';

const sendLiveTrade = vi.hoisted(() => vi.fn());
vi.mock('../../../src/features/terminal/services/liveTrading.ts', () => ({
  sendLiveTrade,
}));

import {
  basketBreakEvenActions,
  clusterSummary,
  closeClusterActions,
  clusterCloseNotches,
  partialClusterActions,
  gridOrderInputs,
  liveExecutionPort,
  placeBatch,
  runActions,
  type ClusterPosition,
  type ExecutionPort,
} from '../../../src/features/terminal/services/orderBatch.ts';
import { buildGrid } from '../../../src/features/terminal/services/orderPlanning.ts';
import type { ReplayInstrument } from '../../../src/features/terminal/services/replayBroker.ts';

const instrument: ReplayInstrument = {
  symbol: 'XAUUSD',
  tickSize: 0.01,
  valuePerPrice: 100,
  minLot: 0.01,
  lotStep: 0.01,
  maxLot: 50,
};
const quote = { bid: 2000, ask: 2000.2 };
const grid = () => {
  const result = buildGrid({
    side: 'BUY',
    startPrice: 1999,
    count: 3,
    step: 1,
    baseLots: 0.1,
    quote,
    spec: instrument,
  });
  if (!result.ok) {
    throw new Error(result.error);
  }

  return gridOrderInputs(result.legs, instrument, 'BUY', 'G1');
};

beforeEach(() => {
  sendLiveTrade.mockReset();
});

describe('placeBatch', () => {
  it('places legs strictly sequentially with the group tag', async () => {
    let active = 0;
    const order: number[] = [];
    const port: ExecutionPort = {
      place: vi.fn(async (input) => {
        active++;
        expect(active).toBe(1);
        await new Promise((resolve) => setTimeout(resolve, 1));
        order.push(input.price!);
        active--;

        return input.price;
      }),
      execute: vi.fn(),
    };
    const result = await placeBatch(port, grid());
    expect(result).toMatchObject({ completed: 3, failedAt: null, error: null });
    expect(order).toEqual([1999, 1998, 1997]);
    expect(vi.mocked(port.place).mock.calls[0]![0]).toMatchObject({
      kind: 'LIMIT',
      group: 'G1',
      quantity: 0.1,
    });
  });

  it('stops at the first failure and never retries', async () => {
    const port: ExecutionPort = {
      place: vi
        .fn()
        .mockResolvedValueOnce('ok')
        .mockRejectedValueOnce(new Error('Rejected'))
        .mockResolvedValue('never'),
      execute: vi.fn(),
    };
    const result = await placeBatch(port, grid());
    expect(port.place).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ completed: 1, failedAt: 1, error: 'Rejected' });
    expect(result.steps.map((step) => step.ok)).toEqual([true, false]);
  });

  it('honours cancellation between legs', async () => {
    const controller = new AbortController();
    const port: ExecutionPort = {
      place: vi.fn(async () => controller.abort()),
      execute: vi.fn(),
    };
    const result = await placeBatch(port, grid(), controller.signal);
    expect(port.place).toHaveBeenCalledTimes(1);
    expect(result.failedAt).toBe(1);
  });
});

describe('cluster actions', () => {
  const positions: ClusterPosition[] = [
    {
      id: '1',
      side: 'BUY',
      quantity: 0.1,
      entryPrice: 1990,
      stopLoss: null,
      takeProfit: null,
      instrument,
    },
    {
      id: '2',
      side: 'BUY',
      quantity: 0.3,
      entryPrice: 1994,
      stopLoss: 1980,
      takeProfit: null,
      instrument,
    },
    {
      id: '3',
      side: 'SELL',
      quantity: 1,
      entryPrice: 1990,
      stopLoss: null,
      takeProfit: null,
      instrument,
    },
  ];

  it('summarises one side and chooses SL or draft TP at basket BE', () => {
    const buy = clusterSummary(positions, 'BUY', quote);
    expect(buy?.legs).toHaveLength(2);
    expect(buy?.breakEven.price).toBe(1993);
    expect(buy?.pnl).toBeCloseTo(100 + 180);
    expect(buy?.action).toEqual({ type: 'stopLoss', price: 1993 });
    const sell = clusterSummary(positions, 'SELL', quote);
    expect(sell?.action).toEqual({ type: 'takeProfit', price: 1990, draft: true });
    expect(clusterSummary(positions, 'BUY', undefined)?.action).toBeNull();
  });

  it('includes the replay exit commission in the basket break-even', () => {
    // 0.4 lots, 5 per lot per side exit commission: 2 money / (0.4 * 100) = 0.05.
    const buy = clusterSummary(positions, 'BUY', quote, 0, 5);
    expect(buy?.breakEven.price).toBe(1993.05);
    const sell = clusterSummary(positions, 'SELL', quote, 0, 5);
    // 5 money / (1 * 100) = 0.05 below the sell entry.
    expect(sell?.breakEven.price).toBe(1989.95);
  });

  it('rejects a grid whose chosen SL / TP mode has no valid value', () => {
    const result = buildGrid({
      side: 'BUY',
      startPrice: 1999,
      count: 2,
      step: 1,
      baseLots: 0.1,
      stopLoss: { mode: 'price', value: 0 },
      quote,
      spec: instrument,
    });
    expect(result).toEqual({ ok: false, error: 'Enter a valid grid SL / TP value.' });
    expect(
      buildGrid({
        side: 'SELL',
        startPrice: 2001,
        count: 2,
        step: 1,
        baseLots: 0.1,
        takeProfit: { mode: 'offset', value: Number.NaN },
        quote,
        spec: instrument,
      }).ok,
    ).toBe(false);
  });

  it('builds modify and close actions for every leg', async () => {
    const legs = positions.filter((position) => position.side === 'BUY');
    expect(basketBreakEvenActions(legs, 'stopLoss', 1993)).toEqual([
      { type: 'modify', id: '1', changes: { stopLoss: 1993 } },
      { type: 'modify', id: '2', changes: { stopLoss: 1993 } },
    ]);
    // A stop already beyond BE in the profitable direction is never loosened.
    expect(
      basketBreakEvenActions(
        [
          { ...legs[0]!, stopLoss: 1995 },
          { ...legs[1]!, stopLoss: 1990 },
        ],
        'stopLoss',
        1993,
      ),
    ).toEqual([{ type: 'modify', id: '2', changes: { stopLoss: 1993 } }]);
    expect(
      basketBreakEvenActions(
        [{ ...legs[0]!, side: 'SELL', stopLoss: 1990 }],
        'stopLoss',
        1993,
      ),
    ).toEqual([]);
    expect(closeClusterActions(legs)).toEqual([
      { type: 'close', id: '1' },
      { type: 'close', id: '2' },
    ]);
    const port: ExecutionPort = { place: vi.fn(), execute: vi.fn(async () => 'ok') };
    const result = await runActions(port, closeClusterActions(legs));
    expect(result.completed).toBe(2);
  });
});

describe('liveExecutionPort (mocked)', () => {
  const expected = { login: 123, server: 'Test' };

  it('maps orders and cluster actions to guarded single requests', async () => {
    sendLiveTrade.mockResolvedValue({ retcode: 10009 });
    const port = liveExecutionPort(expected, (id) => id === '77');
    await placeBatch(port, grid().slice(0, 1));
    expect(sendLiveTrade).toHaveBeenLastCalledWith(
      expect.objectContaining({
        action: 'place',
        symbol: 'XAUUSD',
        side: 'BUY',
        kind: 'LIMIT',
        price: 1999,
        group: 'G1',
      }),
      expected,
    );
    await port.execute({ type: 'modify', id: '99', changes: { stopLoss: 1993 } });
    expect(sendLiveTrade).toHaveBeenLastCalledWith(
      { action: 'modify-position', ticket: 99, stopLoss: 1993 },
      expected,
    );
    await port.execute({ type: 'modify', id: '77', changes: { takeProfit: 2001 } });
    expect(sendLiveTrade).toHaveBeenLastCalledWith(
      { action: 'modify-order', ticket: 77, takeProfit: 2001 },
      expected,
    );
    await port.execute({ type: 'close', id: '99', quantity: 0.05 });
    expect(sendLiveTrade).toHaveBeenLastCalledWith(
      { action: 'close', ticket: 99, quantity: 0.05 },
      expected,
    );
    await expect(
      port.execute({ type: 'modify', id: '99', changes: { breakEvenTrigger: 1 } }),
    ).rejects.toThrow();
  });
});

describe('partial basket close', () => {
  const leg = (id: string, quantity: number) => ({ id, quantity, instrument });

  it('spreads the volume over the legs by size, in lot steps', () => {
    const result = partialClusterActions([leg('a', 0.3), leg('b', 0.1)], 0.2);
    expect(result).toEqual({
      actions: [
        { type: 'close', id: 'a', quantity: 0.15 },
        { type: 'close', id: 'b', quantity: 0.05 },
      ],
      lots: 0.2,
    });
  });

  it('closes small legs whole instead of leaving less than the minimum', () => {
    const minimum = { ...instrument, minLot: 0.1, lotStep: 0.1 };
    const legs = [
      { id: 'a', quantity: 0.1, instrument: minimum },
      { id: 'b', quantity: 0.5, instrument: minimum },
    ];
    const result = partialClusterActions(legs, 0.3);
    expect(result.lots).toBe(0.3);
    const closed = result.actions.reduce(
      (sum, action) =>
        sum +
        (action.type === 'close'
          ? (action.quantity ?? legs.find((item) => item.id === action.id)!.quantity)
          : 0),
      0,
    );
    expect(Number(closed.toFixed(8))).toBe(0.3);
    for (const action of result.actions) {
      if (action.type === 'close' && action.quantity != null) {
        const size = legs.find((item) => item.id === action.id)!.quantity;
        expect(action.quantity).toBeGreaterThanOrEqual(0.1);
        expect(Number((size - action.quantity).toFixed(8))).toBeGreaterThanOrEqual(0.1);
      }
    }
  });

  it('closes every leg for the whole basket and offers notches', () => {
    expect(partialClusterActions([leg('a', 0.3), leg('b', 0.1)], 0.4).actions).toEqual([
      { type: 'close', id: 'a' },
      { type: 'close', id: 'b' },
    ]);
    expect(clusterCloseNotches(0.4, instrument)).toEqual([0.01, 0.1, 0.2, 0.3, 0.4]);
  });
});
