import type { Candle } from '../../../shared/types/market.ts';
import { analyzeStructure } from '../../market-studies/calculations/structure.ts';
import {
  atrSeries,
  confirmedPivot,
  type Pivot,
} from '../../market-studies/calculations/series.ts';
import {
  TF_INTERVAL_MS,
  type Timeframe,
} from '../../terminal/pages/trading/constants.ts';

/**
 * Deterministic, candle-verified analysis facts sent with Zone AI requests.
 *
 * Every price/time below is copied from (or, for EQ only, derived from) captured
 * closed candles. The model must cite fact IDs; the client and Core verify them.
 */
export type Direction = 'bull' | 'bear';
export type SwingFact = {
  id: string;
  kind: 'swingHigh' | 'swingLow';
  price: number;
  time: number;
};
export type StructureFact = {
  id: string;
  kind: 'BOS' | 'CHoCH';
  scope: 'external' | 'internal';
  dir: Direction;
  level: number;
  levelTime: number;
  breakTime: number;
};
export type ZoneFact = {
  id: string;
  kind: 'OB' | 'FVG';
  dir: Direction;
  top: number;
  bottom: number;
  time: number;
  status: 'fresh' | 'mitigated' | 'partial';
};
export type LiquidityFact = {
  id: string;
  kind: 'BSL' | 'SSL';
  price: number;
  time: number;
  equal: boolean;
};
export type LevelKind =
  'PDH' | 'PDL' | 'PWH' | 'PWL' | 'ASH' | 'ASL' | 'LOH' | 'LOL' | 'NYH' | 'NYL';
export type LevelFact = { id: string; kind: LevelKind; price: number; time: number };
export type EquilibriumFact = { id: string; kind: 'EQ'; price: number };
export type MarketFact =
  SwingFact | StructureFact | ZoneFact | LiquidityFact | LevelFact | EquilibriumFact;

export type Bias = 'bullish' | 'bearish' | 'neutral';
export type PaneFacts = {
  paneId: string;
  symbol: string;
  timeframe: string;
  replay: boolean;
  closedBars: number;
  formingBarExcluded: boolean;
  lastTime?: number;
  lastClose?: number;
  atr14?: number;
  bias: { external: Bias; internal: Bias };
  range?: {
    high: number;
    highTime: number;
    low: number;
    lowTime: number;
    equilibrium: number;
    zone: 'premium' | 'discount' | 'equilibrium';
    position: number;
  };
  facts: MarketFact[];
};
export type AnalysisFacts = {
  targetPaneId?: string;
  method: string;
  panes: PaneFacts[];
};

type BarLike = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
};

const SESSIONS = [
  ['ASH', 'ASL', 0, 8],
  ['LOH', 'LOL', 7, 16],
  ['NYH', 'NYL', 12, 21],
] as const;
const MAX_FACTS = 40;

function valid(value: unknown): value is BarLike {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const bar = value as Record<string, unknown>;
  const fields = ['time', 'open', 'high', 'low', 'close'].map((key) => bar[key]);
  if (!fields.every((item) => typeof item === 'number' && Number.isFinite(item))) {
    return false;
  }
  const [, open, high, low, close] = fields as number[];

  return high! >= Math.max(open!, close!, low!) && low! <= Math.min(open!, close!);
}

export function normalizeBars(source: readonly unknown[]): Candle[] {
  const byTime = new Map<number, Candle>();
  for (const bar of source) {
    if (valid(bar) && Number.isSafeInteger(bar.time)) {
      byTime.set(bar.time, {
        time: bar.time,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume:
          typeof bar.volume === 'number' && Number.isFinite(bar.volume) ? bar.volume : 0,
      });
    }
  }

  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

function decimals(bars: readonly Candle[]) {
  let places = 0;
  for (const bar of bars.slice(-40)) {
    for (const value of [bar.open, bar.high, bar.low, bar.close]) {
      const text = String(value);
      const dot = text.indexOf('.');
      if (dot >= 0 && !text.includes('e')) {
        places = Math.max(places, text.length - dot - 1);
      }
    }
  }

  return Math.min(places, 8);
}

function round(value: number, places: number) {
  return Number(value.toFixed(places));
}

function pivots(bars: readonly Candle[], length: number) {
  const highs: Pivot[] = [];
  const lows: Pivot[] = [];
  for (let at = 0; at < bars.length; at++) {
    const high = confirmedPivot(bars, at, length, 1);
    const low = confirmedPivot(bars, at, length, -1);
    if (high) {
      highs.push(high);
    }
    if (low) {
      lows.push(low);
    }
  }

  return { highs, lows };
}

const biasOf = (direction: number): Bias =>
  direction === 1 ? 'bullish' : direction === -1 ? 'bearish' : 'neutral';

function structureFacts(bars: readonly Candle[], scope: 'external' | 'internal') {
  const analysis = analyzeStructure(bars, {
    pivotLength: scope === 'external' ? 5 : 2,
    structureMode: scope,
    mssConfirmation: 'close',
  });

  return { analysis, events: analysis.transitions.filter((item) => item.qualified) };
}

/** Last opposite-colour candle at or before the leg origin that produced a break. */
function orderBlock(
  bars: readonly Candle[],
  originIndex: number,
  breakIndex: number,
  side: 1 | -1,
): Omit<ZoneFact, 'id'> | null {
  let index = -1;
  for (let at = originIndex; at >= Math.max(0, originIndex - 5); at--) {
    const bar = bars[at]!;
    if (side === 1 ? bar.close < bar.open : bar.close > bar.open) {
      index = at;
      break;
    }
  }
  if (index < 0) {
    index = originIndex;
  }
  const candle = bars[index];
  if (!candle) {
    return null;
  }
  const top = candle.high;
  const bottom = candle.low;
  let status: ZoneFact['status'] = 'fresh';
  for (let at = breakIndex + 1; at < bars.length; at++) {
    const bar = bars[at]!;
    // A close through the far edge invalidates the block entirely.
    if (side === 1 ? bar.close < bottom : bar.close > top) {
      return null;
    }
    if (side === 1 ? bar.low <= top : bar.high >= bottom) {
      status = 'mitigated';
    }
  }

  return {
    kind: 'OB',
    dir: side === 1 ? 'bull' : 'bear',
    top,
    bottom,
    time: candle.time,
    status,
  };
}

function fairValueGaps(bars: readonly Candle[], minimum: number) {
  const gaps: Omit<ZoneFact, 'id'>[] = [];
  for (let index = 2; index < bars.length; index++) {
    const first = bars[index - 2]!;
    const third = bars[index]!;
    const side = third.low > first.high ? 1 : third.high < first.low ? -1 : 0;
    if (!side) {
      continue;
    }
    const top = side === 1 ? third.low : first.low;
    const bottom = side === 1 ? first.high : third.high;
    if (top - bottom < minimum) {
      continue;
    }
    let status: ZoneFact['status'] = 'fresh';
    for (let at = index + 1; at < bars.length; at++) {
      const bar = bars[at]!;
      if (side === 1 ? bar.low <= bottom : bar.high >= top) {
        status = 'mitigated';
        break;
      }
      if (side === 1 ? bar.low < top : bar.high > bottom) {
        status = 'partial';
      }
    }
    if (status !== 'mitigated') {
      gaps.push({
        kind: 'FVG',
        dir: side === 1 ? 'bull' : 'bear',
        top,
        bottom,
        time: bars[index - 1]!.time,
        status,
      });
    }
  }

  return gaps;
}

function liquidity(
  bars: readonly Candle[],
  highs: readonly Pivot[],
  lows: readonly Pivot[],
  tolerance: number,
  close: number,
) {
  const untouched = (pivot: Pivot, side: 1 | -1) =>
    bars
      .slice(pivot.index + 1)
      .every((bar) => (side === 1 ? bar.high <= pivot.price : bar.low >= pivot.price));
  const pools = (list: readonly Pivot[], side: 1 | -1) => {
    const open = list.filter((pivot) => untouched(pivot, side));
    const result: Omit<LiquidityFact, 'id'>[] = [];
    const used = new Set<number>();
    open.forEach((pivot, index) => {
      if (used.has(index)) {
        return;
      }
      const partner = open.findIndex(
        (other, at) =>
          at > index && !used.has(at) && Math.abs(other.price - pivot.price) <= tolerance,
      );
      const pair = partner >= 0 ? open[partner]! : undefined;
      if (pair) {
        used.add(partner);
      }
      const outer = pair && (pair.price - pivot.price) * side > 0 ? pair : pivot;
      result.push({
        kind: side === 1 ? 'BSL' : 'SSL',
        price: outer.price,
        time: bars[outer.index]!.time,
        equal: !!pair,
      });
    });

    return result
      .filter((pool) => (pool.price - close) * side > 0)
      .sort((a, b) => Math.abs(a.price - close) - Math.abs(b.price - close))
      .slice(0, 3);
  };

  return [...pools(highs, 1), ...pools(lows, -1)];
}

function extreme(bars: readonly Candle[], side: 1 | -1) {
  let best = bars[0]!;
  for (const bar of bars) {
    if (side === 1 ? bar.high > best.high : bar.low < best.low) {
      best = bar;
    }
  }

  return { price: side === 1 ? best.high : best.low, time: best.time };
}

function calendarLevels(bars: readonly Candle[], seconds: number) {
  const levels: Omit<LevelFact, 'id'>[] = [];
  if (!bars.length || seconds >= 86_400) {
    return levels;
  }
  const day = (time: number) => Math.floor(time / 86_400);
  const lastDay = day(bars.at(-1)!.time);
  const previous = bars.filter((bar) => day(bar.time) === lastDay - 1);
  // A partial prior day would mislabel the true PDH/PDL; require most of the day.
  if (previous.length * seconds >= 86_400 * 0.6) {
    const high = extreme(previous, 1);
    const low = extreme(previous, -1);
    levels.push({ kind: 'PDH', ...high }, { kind: 'PDL', ...low });
  }
  if (seconds <= 14_400) {
    // ISO weeks start Monday; Unix day 0 was a Thursday.
    const week = (time: number) => Math.floor((day(time) + 3) / 7);
    const lastWeek = week(bars.at(-1)!.time);
    const prior = bars.filter((bar) => week(bar.time) === lastWeek - 1);
    if (prior.length * seconds >= 86_400 * 3) {
      levels.push(
        { kind: 'PWH', ...extreme(prior, 1) },
        { kind: 'PWL', ...extreme(prior, -1) },
      );
    }
  }
  if (seconds <= 3_600) {
    const today = bars.filter((bar) => day(bar.time) === lastDay);
    for (const [highKind, lowKind, start, end] of SESSIONS) {
      const session = today.filter((bar) => {
        const hour = new Date(bar.time * 1000).getUTCHours();

        return hour >= start && hour < end;
      });
      if (session.length >= 2) {
        levels.push(
          { kind: highKind, ...extreme(session, 1) },
          { kind: lowKind, ...extreme(session, -1) },
        );
      }
    }
  }

  return levels;
}

export function timeframeSeconds(timeframe: string) {
  return (TF_INTERVAL_MS[timeframe as Timeframe] ?? 60_000) / 1000;
}

export function extractPaneFacts(pane: {
  paneId: string;
  symbol: string;
  timeframe: string;
  replay?: boolean;
  candles: readonly unknown[];
}): PaneFacts {
  const all = normalizeBars(pane.candles);
  // The final captured candle may still be forming (live or replay cursor).
  const bars = all.length > 1 ? all.slice(0, -1) : [];
  const result: PaneFacts = {
    paneId: pane.paneId,
    symbol: pane.symbol,
    timeframe: pane.timeframe,
    replay: !!pane.replay,
    closedBars: bars.length,
    formingBarExcluded: all.length > 1,
    bias: { external: 'neutral', internal: 'neutral' },
    facts: [],
  };
  if (bars.length < 12) {
    return result;
  }
  const places = decimals(bars);
  const last = bars.at(-1)!;
  const atr = atrSeries(bars).at(-1)!;
  const tolerance = Math.max(atr * 0.1, 10 ** -places);
  result.lastTime = last.time;
  result.lastClose = last.close;
  result.atr14 = round(atr, places + 1);

  const external = structureFacts(bars, 'external');
  const internal = structureFacts(bars, 'internal');
  result.bias = {
    external: biasOf(external.analysis.direction),
    internal: biasOf(internal.analysis.direction),
  };
  const facts: MarketFact[] = [];
  const counters = new Map<string, number>();
  const id = (prefix: string) => {
    const next = (counters.get(prefix) ?? 0) + 1;
    counters.set(prefix, next);

    return `${prefix}${next}`;
  };

  const swings = pivots(bars, 3);
  const highPivot = swings.highs.at(-1);
  const lowPivot = swings.lows.at(-1);
  const rangeHigh = highPivot
    ? { price: highPivot.price, time: bars[highPivot.index]!.time }
    : extreme(bars, 1);
  const rangeLow = lowPivot
    ? { price: lowPivot.price, time: bars[lowPivot.index]!.time }
    : extreme(bars, -1);
  // The dealing range must contain price; otherwise use the captured extremes.
  const high = rangeHigh.price >= last.close ? rangeHigh : extreme(bars, 1);
  const low = rangeLow.price <= last.close ? rangeLow : extreme(bars, -1);
  if (high.price > low.price) {
    const equilibrium = round((high.price + low.price) / 2, places);
    const position = ((last.close - low.price) / (high.price - low.price)) * 100;
    result.range = {
      high: high.price,
      highTime: high.time,
      low: low.price,
      lowTime: low.time,
      equilibrium,
      zone: position > 55 ? 'premium' : position < 45 ? 'discount' : 'equilibrium',
      position: Math.round(position),
    };
    facts.push({ id: 'EQ', kind: 'EQ', price: equilibrium });
  }

  for (const [scope, set] of [
    ['external', external],
    ['internal', internal],
  ] as const) {
    for (const event of set.events.slice(scope === 'external' ? -3 : -2)) {
      facts.push({
        id: id(scope === 'external' ? 'MS' : 'IMS'),
        kind: event.kind === 'MSS' ? 'CHoCH' : 'BOS',
        scope,
        dir: event.direction === 1 ? 'bull' : 'bear',
        level: event.anchor.price,
        levelTime: bars[event.anchor.index]!.time,
        breakTime: event.time,
      });
    }
  }

  const blocks = [...external.events, ...internal.events]
    .sort((a, b) => a.index - b.index)
    .flatMap((event) => {
      const block = orderBlock(
        bars,
        event.protection.index,
        event.index,
        event.direction,
      );

      return block ? [block] : [];
    });
  const seenBlocks = new Set<number>();
  blocks
    .reverse()
    .filter((block) => !seenBlocks.has(block.time) && seenBlocks.add(block.time))
    .slice(0, 4)
    .reverse()
    .forEach((block) => facts.push({ id: id('OB'), ...block }));

  fairValueGaps(bars, atr * 0.15)
    .slice(-4)
    .forEach((gap) => facts.push({ id: id('FVG'), ...gap }));

  liquidity(bars, swings.highs, swings.lows, tolerance, last.close).forEach((pool) =>
    facts.push({ id: id(pool.kind), ...pool }),
  );

  calendarLevels(bars, timeframeSeconds(pane.timeframe)).forEach((level) =>
    facts.push({ id: level.kind, ...level }),
  );

  for (const pivot of swings.highs.slice(-2)) {
    facts.push({
      id: id('SH'),
      kind: 'swingHigh',
      price: pivot.price,
      time: bars[pivot.index]!.time,
    });
  }
  for (const pivot of swings.lows.slice(-2)) {
    facts.push({
      id: id('SL'),
      kind: 'swingLow',
      price: pivot.price,
      time: bars[pivot.index]!.time,
    });
  }
  result.facts = facts.slice(0, MAX_FACTS);

  return result;
}

export function buildAnalysisFacts(captured: {
  targetPaneId?: string;
  workspace: {
    panes: {
      paneId: string;
      symbol: string;
      timeframe: string;
      replay?: boolean;
      candles: readonly unknown[];
    }[];
  };
}): AnalysisFacts {
  return {
    targetPaneId: captured.targetPaneId,
    method:
      'Closed captured candles only. Structure: external pivot 5 / internal pivot 2, ' +
      'close confirmation. OB = last opposite candle of the breaking leg. ' +
      'FVG >= 0.15 ATR. Liquidity = unswept swing pivots (equal within 0.1 ATR). ' +
      'Sessions are UTC (Asia 00-08, London 07-16, New York 12-21).',
    panes: captured.workspace.panes.map(extractPaneFacts),
  };
}

export function factById(facts: readonly MarketFact[] | undefined, id: string) {
  return facts?.find((fact) => fact.id === id);
}
