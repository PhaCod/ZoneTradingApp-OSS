import { sendLiveTrade, type Mt5Account } from './liveTrading.ts';
import {
  basketBreakEven,
  breakEvenAction,
  type BreakEvenAction,
  type GridLeg,
  type MarketQuote,
} from './orderPlanning.ts';
import type {
  BrokerAction,
  ReplayInstrument,
  ReplayOrder,
  ReplayPosition,
  ReplaySide,
} from './replayBroker.ts';
import {
  placeReplayOrderAsync,
  synchronizedReplayAction,
  type ReplayOrderInput,
} from './replayTradingStore.ts';

/**
 * One execution surface per mode. Every mutation goes through the mode's
 * existing guarded path (replay broker / sendLiveTrade); there is no batch
 * endpoint, so requests stay individually idempotent and never retried.
 */
export type ExecutionPort = {
  place: (input: ReplayOrderInput) => Promise<unknown>;
  execute: (action: Exclude<BrokerAction, { type: 'place' }>) => Promise<unknown>;
};
export type BatchStep = { index: number; ok: boolean; result?: unknown; error?: string };
export type BatchResult = {
  steps: BatchStep[];
  completed: number;
  failedAt: number | null;
  error: string | null;
};

async function sequential<T>(
  items: readonly T[],
  run: (item: T) => Promise<unknown>,
  signal?: AbortSignal,
): Promise<BatchResult> {
  const steps: BatchStep[] = [];
  for (const [index, item] of items.entries()) {
    if (signal?.aborted) {
      return {
        steps,
        completed: steps.length,
        failedAt: index,
        error: 'Batch cancelled.',
      };
    }
    try {
      steps.push({ index, ok: true, result: await run(item) });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Order failed';
      steps.push({ index, ok: false, error: message });

      // Stop on the first failure: later legs may depend on the earlier ones and
      // a failed live request may still have executed, so never continue blindly.
      return { steps, completed: index, failedAt: index, error: message };
    }
  }

  return { steps, completed: steps.length, failedAt: null, error: null };
}

/** Place orders strictly one at a time; stop at the first error. */
export function placeBatch(
  port: ExecutionPort,
  inputs: readonly ReplayOrderInput[],
  signal?: AbortSignal,
) {
  return sequential(inputs, (input) => port.place(input), signal);
}

/** Run modify / close / cancel actions strictly one at a time; stop at the first error. */
export function runActions(
  port: ExecutionPort,
  actions: readonly Exclude<BrokerAction, { type: 'place' }>[],
  signal?: AbortSignal,
) {
  return sequential(actions, (action) => port.execute(action), signal);
}

export function gridOrderInputs(
  legs: readonly GridLeg[],
  instrument: ReplayInstrument,
  side: ReplaySide,
  group?: string,
): ReplayOrderInput[] {
  return legs.map((leg) => ({
    instrument,
    side,
    kind: leg.kind,
    quantity: leg.lots,
    price: leg.kind === 'MARKET' ? undefined : leg.price,
    stopLoss: leg.stopLoss,
    takeProfit: leg.takeProfit,
    ...(group ? { group } : {}),
  }));
}

export type ClusterPosition = Pick<
  ReplayPosition,
  'id' | 'side' | 'quantity' | 'entryPrice' | 'stopLoss' | 'takeProfit' | 'instrument'
> & { entryFee?: number; swap?: number; group?: string };

export function clusterSummary(
  positions: readonly ClusterPosition[],
  side: ReplaySide,
  quote: MarketQuote | undefined,
  stopsLevel = 0,
  /** Replay closing commission; live/paper fees are already reflected by Core. */
  exitCommissionPerLotSide = 0,
) {
  const legs = positions.filter((position) => position.side === side);
  const spec = legs[0]?.instrument;
  if (!legs.length || !spec) {
    return null;
  }
  const breakEven = basketBreakEven(
    legs.map((leg) => ({
      side,
      entryPrice: leg.entryPrice,
      quantity: leg.quantity,
      fees: leg.entryFee,
      swap: leg.swap,
    })),
    spec,
    exitCommissionPerLotSide,
  );
  if (!breakEven) {
    return null;
  }
  const exit = quote ? (side === 'BUY' ? quote.bid : quote.ask) : undefined;
  const pnl =
    exit == null
      ? null
      : legs.reduce(
          (sum, leg) =>
            sum +
            (exit - leg.entryPrice) *
              (side === 'BUY' ? 1 : -1) *
              leg.quantity *
              leg.instrument.valuePerPrice,
          0,
        );
  const action: BreakEvenAction | null = quote
    ? breakEvenAction({
        side,
        breakEven: breakEven.price,
        quote,
        tickSize: spec.tickSize,
        stopsLevel,
      })
    : null;

  return { side, legs, breakEven, pnl, action };
}

/**
 * SL (in profit) or TP (under water) of every leg moves to the basket BE.
 * A leg whose stop already locks in at least BE keeps it: BE never loosens a stop.
 */
export function basketBreakEvenActions(
  legs: readonly ClusterPosition[],
  field: 'stopLoss' | 'takeProfit',
  price: number,
): Exclude<BrokerAction, { type: 'place' }>[] {
  const tighterStop = (leg: ClusterPosition) =>
    field === 'stopLoss' &&
    leg.stopLoss != null &&
    (leg.side === 'BUY' ? leg.stopLoss > price : leg.stopLoss < price);

  return legs
    .filter((leg) => leg[field] !== price && !tighterStop(leg))
    .map((leg) => ({ type: 'modify', id: leg.id, changes: { [field]: price } }));
}

export function closeClusterActions(
  legs: readonly Pick<ClusterPosition, 'id'>[],
): Exclude<BrokerAction, { type: 'place' }>[] {
  return legs.map((leg) => ({ type: 'close', id: leg.id }));
}

/**
 * Closes `lots` of a basket, spread over its legs in proportion to their size
 * (so the basket's average entry barely moves). Every leg keeps at least the
 * minimum volume or is closed whole; volumes follow the lot step. `lots` is what
 * the actions actually close (it can fall short when legs cannot be split).
 */
export function partialClusterActions(
  legs: readonly Pick<ClusterPosition, 'id' | 'quantity' | 'instrument'>[],
  lots: number,
): { actions: Exclude<BrokerAction, { type: 'place' }>[]; lots: number } {
  const spec = legs[0]?.instrument;
  if (!spec || !legs.length || !(lots > 0)) {
    return { actions: [], lots: 0 };
  }
  const step = spec.lotStep;
  const units = (value: number) => Math.round(value / step + 1e-9);
  const minimum = Math.max(1, units(spec.minLot));
  const sizes = legs.map((leg) => units(leg.quantity));
  const total = sizes.reduce((sum, size) => sum + size, 0);
  const target = Math.min(total, units(lots));
  if (target >= total) {
    return {
      actions: closeClusterActions(legs),
      lots: Number((total * step).toFixed(8)),
    };
  }
  const valid = (close: number, size: number) =>
    close === 0 || close === size || (close >= minimum && size - close >= minimum);
  // Proportional share rounded down, lowered to the nearest valid volume.
  const closes = sizes.map((size) => {
    let close = Math.floor((size * target) / total);
    if (close > 0 && close < minimum) {
      close = 0;
    } else if (close < size && size - close < minimum) {
      close = Math.max(0, size - minimum);
      if (close > 0 && close < minimum) {
        close = 0;
      }
    }

    return close;
  });
  const next = (close: number, size: number): number | null => {
    for (let value = close + 1; value <= size; value += 1) {
      if (valid(value, size)) {
        return value;
      }
    }

    return null;
  };
  let left = target - closes.reduce((sum, close) => sum + close, 0);
  while (left > 0) {
    let best = -1;
    let bestValue = 0;
    closes.forEach((close, index) => {
      const value = next(close, sizes[index]!);
      if (value == null || value - close > left) {
        return;
      }
      if (best < 0 || close / sizes[index]! < closes[best]! / sizes[best]!) {
        best = index;
        bestValue = value;
      }
    });
    if (best < 0) {
      break;
    }
    left -= bestValue - closes[best]!;
    closes[best] = bestValue;
  }
  const actions = legs.flatMap(
    (leg, index): Exclude<BrokerAction, { type: 'place' }>[] => {
      const close = closes[index]!;
      if (close === 0) {
        return [];
      }

      return close === sizes[index]
        ? [{ type: 'close', id: leg.id }]
        : [{ type: 'close', id: leg.id, quantity: Number((close * step).toFixed(8)) }];
    },
  );

  return {
    actions,
    lots: Number(((target - left) * step).toFixed(8)),
  };
}

/** Basket volumes for the partial-close bar: minimum, 25/50/75 % and all. */
export function clusterCloseNotches(
  total: number,
  instrument: Pick<ClusterPosition['instrument'], 'lotStep' | 'minLot'>,
): number[] {
  const step = instrument.lotStep;
  const snap = (value: number) =>
    Number((Math.floor(value / step + 1e-8) * step).toFixed(8));
  const values = [
    instrument.minLot,
    snap(total * 0.25),
    snap(total * 0.5),
    snap(total * 0.75),
    snap(total),
  ];

  return [...new Set(values.filter((value) => value >= instrument.minLot - 1e-9))]
    .filter((value) => value <= total + 1e-9)
    .sort((a, b) => a - b);
}

export function cancelOrdersActions(
  orders: readonly Pick<ReplayOrder, 'id'>[],
): Exclude<BrokerAction, { type: 'place' }>[] {
  return orders.map((order) => ({ type: 'cancel', id: order.id }));
}

export function replayExecutionPort(symbol: string): ExecutionPort {
  return {
    place: (input) => placeReplayOrderAsync(input),
    execute: (action) => synchronizedReplayAction(symbol, action),
  };
}

/**
 * Paper / live port. Each call is a separate guarded sendLiveTrade request bound
 * to the reviewed account; callers must only invoke it from explicit user action.
 */
export function liveExecutionPort(
  expected: Pick<Mt5Account, 'login' | 'server' | 'instanceId'>,
  isPendingOrder: (id: string) => boolean,
  reviewedTradeSymbol?: string,
): ExecutionPort {
  return {
    place: (input) =>
      sendLiveTrade(
        {
          action: 'place',
          symbol: input.instrument.symbol,
          side: input.side,
          kind: input.kind,
          quantity: input.quantity,
          price: input.price,
          stopLoss: input.stopLoss,
          takeProfit: input.takeProfit,
          targets: input.partialTakeProfits,
          ...(input.group ? { group: input.group } : {}),
        },
        expected,
        ...(reviewedTradeSymbol ? ([reviewedTradeSymbol] as const) : []),
      ),
    execute: async (action) => {
      const ticket = Number(action.id);
      if (action.type === 'close') {
        return sendLiveTrade(
          { action: 'close', ticket, quantity: action.quantity },
          expected,
        );
      }
      if (action.type === 'cancel') {
        return sendLiveTrade({ action: 'cancel', ticket }, expected);
      }
      const { partialTakeProfits, breakEvenTrigger, ...changes } = action.changes;
      if (partialTakeProfits !== undefined || breakEvenTrigger !== undefined) {
        throw new Error('Batch actions only change price, SL and TP.');
      }

      return sendLiveTrade(
        {
          action: isPendingOrder(action.id) ? 'modify-order' : 'modify-position',
          ticket,
          ...changes,
        },
        expected,
      );
    },
  };
}
