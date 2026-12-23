import type { ReplayInstrument, ReplayOrderKind, ReplaySide } from './replayBroker.ts';

/**
 * Pure order-planning helpers shared by replay, paper and live tickets.
 * Nothing here touches stores, React or execution APIs.
 */
export type InstrumentSpec = Pick<
  ReplayInstrument,
  'tickSize' | 'valuePerPrice' | 'minLot' | 'lotStep' | 'maxLot'
>;
export type LotSpec = Pick<ReplayInstrument, 'minLot' | 'lotStep' | 'maxLot'>;
export type MarketQuote = { bid: number; ask: number };
export type PlanResult<T> = ({ ok: true } & T) | { ok: false; error: string };

const EPSILON = 1e-9;
const clean = (value: number) => Number(value.toFixed(10));
const finitePositive = (value: number) => Number.isFinite(value) && value > 0;

/** Snap a volume onto the broker lot grid. Returns null when it falls below minLot. */
export function snapLots(
  lots: number,
  spec: LotSpec,
  mode: 'floor' | 'nearest' = 'nearest',
): number | null {
  if (!Number.isFinite(lots) || !(spec.lotStep > 0)) {
    return null;
  }
  const steps = lots / spec.lotStep;
  const snapped = clean(
    (mode === 'floor' ? Math.floor(steps + EPSILON) : Math.round(steps)) * spec.lotStep,
  );
  const bounded = Math.min(spec.maxLot, snapped);
  if (bounded < spec.minLot - EPSILON) {
    return null;
  }

  return Number(bounded.toFixed(8));
}

/** Snap a price to the tick grid. */
export function snapPrice(
  price: number,
  tickSize: number,
  mode: 'up' | 'down' | 'nearest' = 'nearest',
): number {
  if (!(tickSize > 0)) {
    return price;
  }
  const steps = price / tickSize;
  const rounded =
    mode === 'up'
      ? Math.ceil(steps - EPSILON)
      : mode === 'down'
        ? Math.floor(steps + EPSILON)
        : Math.round(steps);
  const decimals = Math.min(10, Math.max(0, Math.ceil(-Math.log10(tickSize)) + 2));

  return Number((rounded * tickSize).toFixed(decimals));
}

/**
 * Internal grid helper: derive Market / Limit / Stop for a grid leg from its
 * price against the executable side of the market (Ask for buys, Bid for sells).
 * The order ticket exposes only explicit Market / Limit / Stop kinds.
 */
export function resolveSmartKind(
  side: ReplaySide,
  price: number,
  quote: MarketQuote,
  tickSize = 0,
): ReplayOrderKind {
  const reference = side === 'BUY' ? quote.ask : quote.bid;
  if (Math.abs(price - reference) <= tickSize / 2 + EPSILON) {
    return 'MARKET';
  }
  if (side === 'BUY') {
    return price < reference ? 'LIMIT' : 'STOP';
  }

  return price > reference ? 'LIMIT' : 'STOP';
}

/** Money lost at the stop for the given volume, including round-trip commission. */
export function riskAt(
  entry: number,
  stopLoss: number,
  lots: number,
  spec: Pick<InstrumentSpec, 'valuePerPrice'>,
  commissionPerLotSide = 0,
) {
  return (
    Math.abs(entry - stopLoss) * lots * spec.valuePerPrice +
    2 * Math.max(0, commissionPerLotSide) * lots
  );
}

/** Lots so that hitting the stop loses no more than `risk`. */
export function lotsForRisk({
  risk,
  entry,
  stopLoss,
  spec,
  commissionPerLotSide = 0,
}: {
  risk: number;
  entry: number;
  stopLoss: number;
  spec: InstrumentSpec;
  commissionPerLotSide?: number;
}): PlanResult<{ lots: number; risk: number }> {
  if (!finitePositive(risk)) {
    return { ok: false, error: 'Enter the money you accept to risk.' };
  }
  if (!finitePositive(entry) || !finitePositive(stopLoss)) {
    return { ok: false, error: 'Entry and stop loss must be valid prices.' };
  }
  const perLot =
    Math.abs(entry - stopLoss) * spec.valuePerPrice +
    2 * Math.max(0, commissionPerLotSide);
  if (Math.abs(entry - stopLoss) < spec.tickSize / 2 || !(perLot > 0)) {
    return { ok: false, error: 'Stop loss must differ from entry.' };
  }
  const lots = snapLots(Math.min(risk / perLot, spec.maxLot), spec, 'floor');
  if (lots == null) {
    return { ok: false, error: 'Risk is too small for the minimum lot at this stop.' };
  }

  return {
    ok: true,
    lots,
    risk: Number(riskAt(entry, stopLoss, lots, spec, commissionPerLotSide).toFixed(2)),
  };
}

/** Stop-loss price for a fixed volume so the loss at the stop does not exceed `risk`. */
export function stopForRisk({
  risk,
  entry,
  lots,
  side,
  spec,
  commissionPerLotSide = 0,
}: {
  risk: number;
  entry: number;
  lots: number;
  side: ReplaySide;
  spec: InstrumentSpec;
  commissionPerLotSide?: number;
}): PlanResult<{ stopLoss: number; risk: number }> {
  if (!finitePositive(risk) || !finitePositive(lots) || !finitePositive(entry)) {
    return { ok: false, error: 'Enter risk money, lots and a valid entry.' };
  }
  const distance =
    (risk - 2 * Math.max(0, commissionPerLotSide) * lots) / (lots * spec.valuePerPrice);
  if (!(distance >= spec.tickSize - EPSILON)) {
    return { ok: false, error: 'Risk is too small for this volume.' };
  }
  // Snap toward entry so rounding never increases the loss.
  const stopLoss =
    side === 'BUY'
      ? snapPrice(entry - distance, spec.tickSize, 'up')
      : snapPrice(entry + distance, spec.tickSize, 'down');
  if (!(stopLoss > 0) || Math.abs(entry - stopLoss) < spec.tickSize / 2) {
    return { ok: false, error: 'Risk is too small for this volume.' };
  }

  return {
    ok: true,
    stopLoss,
    risk: Number(riskAt(entry, stopLoss, lots, spec, commissionPerLotSide).toFixed(2)),
  };
}

export type GridBracket =
  { mode: 'none' } | { mode: 'price'; value: number } | { mode: 'offset'; value: number };
export type GridLeg = {
  index: number;
  kind: ReplayOrderKind;
  /** Requested level. Market legs execute at the current executable quote. */
  price: number;
  lots: number;
  stopLoss: number | null;
  takeProfit: number | null;
};
export type GridInput = {
  side: ReplaySide;
  startPrice: number;
  count: number;
  /** Distance between levels, in price or in ticks/points. */
  step: number;
  stepUnit?: 'price' | 'points';
  /** Defaults to buying lower / selling higher (a limit ladder). */
  direction?: 'down' | 'up';
  baseLots: number;
  /** Multiply: lots_i = base * factor^i. Add: lots_i = base + factor * i. */
  lotMode?: 'multiply' | 'add';
  lotFactor?: number;
  stopLoss?: GridBracket;
  takeProfit?: GridBracket;
  quote: MarketQuote;
  spec: InstrumentSpec;
};
export const MAX_GRID_LEGS = 20;

function bracketPrice(
  bracket: GridBracket | undefined,
  entry: number,
  side: ReplaySide,
  field: 'stopLoss' | 'takeProfit',
  tickSize: number,
) {
  if (!bracket || bracket.mode === 'none') {
    return null;
  }
  if (bracket.mode === 'price') {
    return bracket.value;
  }
  const lower = (side === 'BUY') === (field === 'stopLoss');

  return snapPrice(entry + (lower ? -1 : 1) * Math.abs(bracket.value), tickSize);
}

/** Build a ladder of smart-priced orders. */
export function buildGrid(input: GridInput): PlanResult<{
  legs: GridLeg[];
  totalLots: number;
  averageEntry: number;
  totalRisk: number | null;
}> {
  const { side, spec, quote } = input;
  const count = Math.floor(input.count);
  if (!(count >= 1 && count <= MAX_GRID_LEGS)) {
    return { ok: false, error: `Grid count must be between 1 and ${MAX_GRID_LEGS}.` };
  }
  if (!finitePositive(input.startPrice)) {
    return { ok: false, error: 'Enter a valid grid start price.' };
  }
  const step =
    input.stepUnit === 'points' ? input.step * spec.tickSize : Math.abs(input.step);
  if (count > 1 && !(step >= spec.tickSize - EPSILON)) {
    return { ok: false, error: 'Grid step must be at least one tick.' };
  }
  const factor = input.lotFactor ?? (input.lotMode === 'add' ? 0 : 1);
  if (!Number.isFinite(factor) || (input.lotMode === 'add' ? factor < 0 : factor <= 0)) {
    return { ok: false, error: 'Lot multiplier must be positive.' };
  }
  // A chosen SL/TP mode with an empty or invalid value must not silently mean "none".
  for (const bracket of [input.stopLoss, input.takeProfit]) {
    if (bracket && bracket.mode !== 'none' && !finitePositive(bracket.value)) {
      return { ok: false, error: 'Enter a valid grid SL / TP value.' };
    }
  }
  const direction = input.direction ?? (side === 'BUY' ? 'down' : 'up');
  const sign = direction === 'down' ? -1 : 1;
  const legs: GridLeg[] = [];
  for (let index = 0; index < count; index++) {
    const price = snapPrice(input.startPrice + sign * step * index, spec.tickSize);
    if (!(price > 0)) {
      return { ok: false, error: 'Grid levels must stay above zero.' };
    }
    const rawLots =
      input.lotMode === 'add'
        ? input.baseLots + factor * index
        : input.baseLots * factor ** index;
    const lots = snapLots(rawLots, spec, 'nearest');
    if (lots == null || rawLots > spec.maxLot + EPSILON) {
      return {
        ok: false,
        error: `Level ${index + 1} volume must be between ${spec.minLot} and ${spec.maxLot} lots.`,
      };
    }
    const kind = resolveSmartKind(side, price, quote, spec.tickSize);
    const entry = kind === 'MARKET' ? (side === 'BUY' ? quote.ask : quote.bid) : price;
    const stopLoss = bracketPrice(input.stopLoss, entry, side, 'stopLoss', spec.tickSize);
    const takeProfit = bracketPrice(
      input.takeProfit,
      entry,
      side,
      'takeProfit',
      spec.tickSize,
    );
    const below = (value: number | null) => value != null && value < entry;
    const above = (value: number | null) => value != null && value > entry;
    if (
      (stopLoss != null && (side === 'BUY' ? !below(stopLoss) : !above(stopLoss))) ||
      (takeProfit != null && (side === 'BUY' ? !above(takeProfit) : !below(takeProfit)))
    ) {
      return {
        ok: false,
        error: `Level ${index + 1}: SL / TP must be on the correct side of entry.`,
      };
    }
    legs.push({ index, kind, price: entry, lots, stopLoss, takeProfit });
  }
  const totalLots = Number(legs.reduce((sum, leg) => sum + leg.lots, 0).toFixed(8));
  const averageEntry = snapPrice(
    legs.reduce((sum, leg) => sum + leg.price * leg.lots, 0) / totalLots,
    spec.tickSize / 10,
  );
  const totalRisk = legs.every((leg) => leg.stopLoss != null)
    ? Number(
        legs
          .reduce((sum, leg) => sum + riskAt(leg.price, leg.stopLoss!, leg.lots, spec), 0)
          .toFixed(2),
      )
    : null;

  return { ok: true, legs, totalLots, averageEntry, totalRisk };
}

export type BasketLeg = {
  side: ReplaySide;
  entryPrice: number;
  quantity: number;
  /** Money already paid (commission), positive = cost. */
  fees?: number;
  /** Accrued swap in account money, positive = credit, negative = cost. */
  swap?: number;
};

/** Volume-weighted break-even price of one side of a basket, optionally net of costs. */
export function basketBreakEven(
  legs: BasketLeg[],
  spec: Pick<InstrumentSpec, 'tickSize' | 'valuePerPrice'>,
  exitCommissionPerLotSide = 0,
): { side: ReplaySide; price: number; quantity: number; averageEntry: number } | null {
  if (!legs.length) {
    return null;
  }
  const side = legs[0]!.side;
  if (legs.some((leg) => leg.side !== side)) {
    return null;
  }
  const quantity = legs.reduce((sum, leg) => sum + leg.quantity, 0);
  if (!(quantity > 0) || !(spec.valuePerPrice > 0)) {
    return null;
  }
  const averageEntry =
    legs.reduce((sum, leg) => sum + leg.entryPrice * leg.quantity, 0) / quantity;
  const costs =
    legs.reduce((sum, leg) => sum + (leg.fees ?? 0) - (leg.swap ?? 0), 0) +
    Math.max(0, exitCommissionPerLotSide) * quantity;
  const shift = costs / (quantity * spec.valuePerPrice);
  const raw = side === 'BUY' ? averageEntry + shift : averageEntry - shift;

  return {
    side,
    // Round away from the loss so closing at BE never loses money.
    price: snapPrice(raw, spec.tickSize, side === 'BUY' ? 'up' : 'down'),
    quantity: Number(quantity.toFixed(8)),
    averageEntry,
  };
}

export type BreakEvenAction =
  | { type: 'stopLoss'; price: number }
  | { type: 'takeProfit'; price: number; draft: true }
  | { type: 'blocked'; price: number; reason: string };

/**
 * In profit beyond BE: move SL to BE. Under water: offer a draft TP at BE that
 * the user can drag before applying. Too close to the market: blocked.
 */
export function breakEvenAction({
  side,
  breakEven,
  quote,
  tickSize,
  stopsLevel = 0,
}: {
  side: ReplaySide;
  breakEven: number;
  quote: MarketQuote;
  tickSize: number;
  stopsLevel?: number;
}): BreakEvenAction {
  const exit = side === 'BUY' ? quote.bid : quote.ask;
  const gap = Math.max(tickSize, stopsLevel);
  const profitDistance = side === 'BUY' ? exit - breakEven : breakEven - exit;
  if (profitDistance >= gap - EPSILON) {
    return { type: 'stopLoss', price: breakEven };
  }
  if (profitDistance <= -gap + EPSILON) {
    return { type: 'takeProfit', price: breakEven, draft: true };
  }

  return {
    type: 'blocked',
    price: breakEven,
    reason: 'Price is too close to break-even to place SL or TP there.',
  };
}

/** Group tags are short alphanumeric IDs carried in the MT5 comment ("ZoneT g:ABC"). */
export const ORDER_GROUP_PATTERN = /^[A-Za-z0-9]{1,8}$/;
export function orderGroupFromComment(comment: string | null | undefined) {
  const match = /\bg:([A-Za-z0-9]{1,8})\b/.exec(comment ?? '');

  return match?.[1];
}
export function newOrderGroup(random: () => number = Math.random) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

  return Array.from(
    { length: 6 },
    () => alphabet[Math.floor(random() * alphabet.length)] ?? 'A',
  ).join('');
}
