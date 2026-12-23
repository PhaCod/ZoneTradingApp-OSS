import type { DrawingLine } from '../../terminal/pages/trading/constants.ts';
import { timeframesAtOrBelow } from '../../terminal/lib/chart-plugins/drawing-tools/drawingVisibility.ts';
import type { DrawingProposal } from './types.ts';
import { canonical } from '../../account-drawings/model.ts';
import {
  AI_DRAWING_PREFIX,
  DEFAULT_AI_PALETTE,
  MAX_AI_DRAWINGS,
  aiStyle,
  cleanLabel,
  declutter,
  factLabel,
  factRole,
  textRole,
  type AiPalette,
} from './drawing-style.ts';
import type { MarketFact } from './market-facts.ts';

export type CandleRange = {
  time: number;
  low: number;
  high: number;
  open?: number;
  close?: number;
};
export type DrawingEditOptions = {
  /** Candle-verified facts of the target pane captured with the request. */
  facts?: readonly MarketFact[];
  palette?: AiPalette;
};
type Edit = {
  operation: DrawingProposal['operation'];
  id: string;
  drawing: DrawingLine | undefined;
};

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);

  return sorted.length ? sorted[Math.floor(sorted.length / 2)]! : 0;
}

/** Snap tolerance: 15% of a typical candle range of the target pane. */
export function snapTolerance(candles: readonly CandleRange[]) {
  return median(candles.map((candle) => candle.high - candle.low)) * 0.15;
}

function candleValues(candle: CandleRange) {
  return [candle.high, candle.low, candle.close, candle.open].filter(
    (value): value is number => typeof value === 'number' && Number.isFinite(value),
  );
}

function nearest(value: number, candidates: readonly number[]) {
  let best: number | undefined;
  for (const candidate of candidates) {
    if (best === undefined || Math.abs(candidate - value) < Math.abs(best - value)) {
      best = candidate;
    }
  }

  return best;
}

/** Snaps to a candle OHLC value within tolerance; rejects points away from the candle. */
export function snapToCandle(price: number, candle: CandleRange, tolerance: number) {
  const target = nearest(price, candleValues(candle));
  if (target !== undefined && Math.abs(target - price) <= tolerance) {
    return target;
  }
  if (price >= candle.low && price <= candle.high) {
    return price;
  }
  throw new Error('assistantInvalidAnchor');
}

function factPrices(facts: readonly MarketFact[]) {
  return facts.flatMap((fact) =>
    'top' in fact
      ? [fact.top, fact.bottom]
      : 'level' in fact
        ? [fact.level]
        : [fact.price],
  );
}

/** Fact-derived geometry wins over model-typed coordinates. */
function factGeometry(
  fact: MarketFact,
  proposal: DrawingProposal,
  candleTimes: ReadonlySet<number>,
  lastTime: number | undefined,
): Partial<DrawingLine> {
  if ('top' in fact) {
    const end =
      proposal.time2 !== undefined &&
      candleTimes.has(proposal.time2) &&
      proposal.time2 > fact.time
        ? proposal.time2
        : lastTime;

    return {
      type: 'rectangle',
      price: fact.top,
      price2: fact.bottom,
      time: fact.time,
      time2: end !== undefined && end > fact.time ? end : undefined,
    };
  }
  if ('level' in fact) {
    return {
      type: 'trendline',
      price: fact.level,
      price2: fact.level,
      time: fact.levelTime,
      time2: fact.breakTime,
    };
  }
  if (proposal.type === 'text' && 'time' in fact) {
    return { type: 'text', price: fact.price, time: fact.time };
  }

  return {
    type: 'horizontal',
    price: fact.price,
    ...('time' in fact ? { time: fact.time } : {}),
    time2: undefined,
  };
}

function validateExisting(
  proposal: DrawingProposal,
  original: readonly DrawingLine[],
  current: readonly DrawingLine[],
  seen: Set<string>,
) {
  const { id } = proposal;
  const before = id ? original.find((drawing) => drawing.id === id) : undefined;
  const now = current.find((drawing) => drawing.id === id);
  if (
    !id ||
    !before ||
    !now ||
    before.locked ||
    now.locked ||
    seen.has(id) ||
    canonical(before) !== canonical(now)
  ) {
    throw new Error('assistantDrawingChanged');
  }
  seen.add(id);

  return before;
}

function checkShape(drawing: Partial<DrawingLine>) {
  if (
    !drawing.type ||
    typeof drawing.price !== 'number' ||
    !Number.isFinite(drawing.price)
  ) {
    throw new Error('assistantInvalidDrawing');
  }
  if (
    ['rectangle', 'trendline'].includes(drawing.type) &&
    (!Number.isFinite(drawing.time) ||
      !Number.isFinite(drawing.time2) ||
      !Number.isFinite(drawing.price2) ||
      drawing.time === drawing.time2 ||
      (drawing.type === 'rectangle' && drawing.price === drawing.price2))
  ) {
    throw new Error('assistantInvalidDrawing');
  }
  if (['text', 'vertical'].includes(drawing.type) && !Number.isFinite(drawing.time)) {
    throw new Error('assistantInvalidDrawing');
  }
}

export function prepareDrawingEdits(
  proposals: DrawingProposal[],
  original: readonly DrawingLine[],
  current: readonly DrawingLine[],
  timeframe: string,
  candleRanges: readonly CandleRange[] = [],
  options: DrawingEditOptions = {},
): Edit[] {
  const seen = new Set<string>();
  const candlesByTime = new Map(candleRanges.map((candle) => [candle.time, candle]));
  const candleTimes = new Set(candlesByTime.keys());
  const lastTime = candleRanges.length
    ? Math.max(...candleRanges.map((candle) => candle.time))
    : undefined;
  const tolerance = snapTolerance(candleRanges);
  const palette = options.palette ?? DEFAULT_AI_PALETTE;
  const facts = options.facts ?? [];
  const supportedLevels = [...candleRanges.flatMap(candleValues), ...factPrices(facts)];
  const edits: Edit[] = [];

  for (const proposal of proposals) {
    const { operation, id, factId, ...patch } = proposal;
    if (operation === 'remove') {
      validateExisting(proposal, original, current, seen);
      edits.push({ operation, id: id!, drawing: undefined });
      continue;
    }
    if (operation === 'update') {
      const before = validateExisting(proposal, original, current, seen);
      if ([patch.time, patch.time2].some((t) => t !== undefined && !candleTimes.has(t))) {
        throw new Error('assistantInvalidAnchor');
      }
      const drawing = {
        ...before,
        ...patch,
        id: id!,
        color: patch.color ?? before.color,
        createdTf: before.createdTf ?? timeframe,
        ...(patch.width !== undefined ? { subpixelWidth: patch.width < 1 } : {}),
        ...(before.type === 'rectangle'
          ? {
              fillColor:
                patch.fillColor ?? (patch.color ? patch.color : before.fillColor),
              fillOpacity: patch.fillOpacity ?? before.fillOpacity ?? 0.12,
            }
          : {}),
      } as DrawingLine;
      checkShape(drawing);
      edits.push({ operation, id: drawing.id, drawing });
      continue;
    }

    // New AI drawing: geometry from a verified fact when cited, otherwise snapped.
    const fact = factId ? facts.find((item) => item.id === factId) : undefined;
    if (factId && !fact) {
      throw new Error('assistantInvalidAnchor');
    }
    const geometry: Partial<DrawingLine> = fact
      ? factGeometry(fact, proposal, candleTimes, lastTime)
      : { ...patch };
    checkShape(geometry);
    const type = geometry.type!;
    if (
      [geometry.time, geometry.time2].some(
        (time) => time !== undefined && !candleTimes.has(time),
      )
    ) {
      throw new Error('assistantInvalidAnchor');
    }
    if (!fact && candleRanges.length) {
      if (type === 'trendline' || type === 'text') {
        geometry.price = snapToCandle(
          geometry.price!,
          candlesByTime.get(geometry.time!)!,
          tolerance,
        );
        if (type === 'trendline') {
          geometry.price2 = snapToCandle(
            geometry.price2!,
            candlesByTime.get(geometry.time2!)!,
            tolerance,
          );
        }
      } else if (type === 'rectangle') {
        const start = Math.min(geometry.time!, geometry.time2!);
        const end = Math.max(geometry.time!, geometry.time2!);
        const span = candleRanges.filter(
          (candle) => candle.time >= start && candle.time <= end,
        );
        const lowest = Math.min(...span.map((candle) => candle.low));
        const highest = Math.max(...span.map((candle) => candle.high));
        const edges = [...span.flatMap(candleValues), ...factPrices(facts)];
        for (const key of ['price', 'price2'] as const) {
          const value = geometry[key]!;
          if (!span.length || value < lowest - tolerance || value > highest + tolerance) {
            throw new Error('assistantInvalidAnchor');
          }
          const target = nearest(value, edges);
          geometry[key] =
            target !== undefined && Math.abs(target - value) <= tolerance
              ? target
              : Math.min(highest, Math.max(lowest, value));
        }
        if (geometry.price === geometry.price2) {
          throw new Error('assistantInvalidDrawing');
        }
      } else if (type === 'horizontal') {
        // Near-misses snap to an actual candle extreme/close or verified fact.
        // A level already on one (within a negligible fraction) keeps the
        // model's exact value; explicit levels such as round numbers or targets
        // stay allowed within a plausible band around the snapshot's range,
        // while far-off (hallucinated) prices are rejected.
        const price = geometry.price!;
        const target = nearest(price, supportedLevels);
        const distance = target === undefined ? Infinity : Math.abs(target - price);
        if (distance <= tolerance) {
          geometry.price = distance <= tolerance * 0.05 ? price : target!;
        } else {
          const lows = candleRanges.map((candle) => candle.low);
          const highs = candleRanges.map((candle) => candle.high);
          const low = Math.min(...lows);
          const high = Math.max(...highs);
          const band = high - low;
          if (price < low - band || price > high + band) {
            throw new Error('assistantInvalidAnchor');
          }
        }
      }
    }

    const label = fact ? factLabel(fact, timeframe) : cleanLabel(patch.text);
    const role = fact ? factRole(fact) : textRole(patch.text);
    const fresh = !fact || !('status' in fact) || fact.status !== 'mitigated';
    const extendable = type === 'rectangle' || type === 'trendline';
    // Fact drawings always use the cohesive house style. A free drawing keeps
    // style fields the model set explicitly (e.g. the user asked for a colour);
    // the analysis guide tells the model to omit them otherwise.
    const explicit = fact
      ? {}
      : Object.fromEntries(
          (['color', 'width', 'lineStyle', 'fillColor', 'fillOpacity'] as const)
            .filter((key) => patch[key] !== undefined)
            .map((key) => [key, patch[key]]),
        );
    const drawing = {
      ...geometry,
      ...aiStyle(type, role, palette, fact),
      ...explicit,
      ...(explicit.width !== undefined
        ? { subpixelWidth: (explicit.width as number) < 1 }
        : {}),
      ...(explicit.color && type === 'rectangle' && !explicit.fillColor
        ? { fillColor: explicit.color }
        : {}),
      ...(explicit.color ? { textColor: explicit.color } : {}),
      id: `${AI_DRAWING_PREFIX}${crypto.randomUUID()}`,
      text: label || undefined,
      createdTf: timeframe,
      visibleTimeframes: timeframesAtOrBelow(timeframe),
      ...(extendable
        ? fact && 'level' in fact
          ? { extendFromCurrent: false }
          : {
              extendFromCurrent: fresh && (patch.extendFromCurrent ?? true),
              extendBars: patch.extendBars ?? (fact ? 10 : 15),
            }
        : {}),
    } as DrawingLine;
    edits.push({ operation, id: drawing.id, drawing });
  }

  const additions = edits.filter((edit) => edit.operation === 'add');
  const kept = new Set(
    declutter(
      additions.map((edit) => edit.drawing!),
      tolerance,
    ),
  );
  if (kept.size > MAX_AI_DRAWINGS) {
    throw new Error('assistantTooManyDrawings');
  }

  return edits.filter((edit) => edit.operation !== 'add' || kept.has(edit.drawing!));
}
