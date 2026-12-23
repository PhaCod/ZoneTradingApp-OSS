import type { Candle } from '../../../shared/types/market.ts';
import type { JsonObject } from '../../../shared/types/json.ts';
import { confirmedPivot, numberInput, type Direction, type Pivot } from './series.ts';

export interface VolumeBubble {
  index: number;
  time: number;
  price: number;
  direction: Direction;
  volume: number;
  normalized: number;
  sourceId: number;
}

interface Source {
  id: number;
  top: number;
  bottom: number;
  direction: Direction;
}

export const BUBBLE_DEFAULTS = {
  pivotLength: 3,
  sourceLimit: 15,
  sensitivity: 1,
  pixelScale: 1,
  opacity: 70,
  maxBubbles: 70,
  keepHistory: true,
  dedupePerBar: true,
  showVolume: false,
  confirmedOnly: false,
} as const;

export function bubbleDiameter(normalized: number, pixelScale = 1): number {
  const size =
    normalized > 0.8
      ? 28
      : normalized > 0.6
        ? 22
        : normalized > 0.4
          ? 16
          : normalized > 0.2
            ? 12
            : 8;

  return Math.max(4, Math.round(size * pixelScale));
}

/** Port of CalculateTF's raid lifecycle. Source blocks are internal state, never drawn. */
export function calculateBubbles(
  bars: readonly Candle[],
  inputs: JsonObject = {},
): VolumeBubble[] {
  const length = Math.round(numberInput(inputs, 'pivotLength', 3, 1, 25));
  const limit = Math.round(numberInput(inputs, 'sourceLimit', 15, 1, 100));
  const keepHistory = inputs.keepHistory !== false;
  const dedupe = inputs.dedupePerBar !== false;
  let high: Pivot | null = null;
  let low: Pivot | null = null;
  let nextId = 0;
  const sources: Source[] = [];
  let marks: VolumeBubble[] = [];
  const maxima: number[] = [];
  for (let index = 0; index < bars.length; index++) {
    const bar = bars[index]!;
    high = confirmedPivot(bars, index, length, 1) ?? high;
    low = confirmedPivot(bars, index, length, -1) ?? low;
    while (maxima.length && maxima[0]! < index - 199) {
      maxima.shift();
    }
    while (maxima.length && bars[maxima.at(-1)!]!.volume <= bar.volume) {
      maxima.pop();
    }
    maxima.push(index);
    const normalized = Math.max(0, bar.volume) / Math.max(1, bars[maxima[0]!]!.volume);
    const marked = new Set<Direction>();
    for (let sourceIndex = sources.length - 1; sourceIndex >= 0; sourceIndex--) {
      const source = sources[sourceIndex]!;
      const mitigated =
        source.direction === 1 ? bar.close < source.bottom : bar.close > source.top;
      if (mitigated) {
        sources.splice(sourceIndex, 1);
        if (!keepHistory) {
          marks = marks.filter((mark) => mark.sourceId !== source.id);
        }
        continue;
      }
      const raid =
        source.direction === 1
          ? bar.low < source.bottom && bar.close >= source.bottom
          : bar.high > source.top && bar.close <= source.top;
      if (raid && (!dedupe || !marked.has(source.direction))) {
        marks.push({
          index,
          time: bar.time,
          price: source.direction === 1 ? bar.low : bar.high,
          direction: source.direction,
          volume: Math.max(0, bar.volume),
          normalized,
          sourceId: source.id,
        });
        marked.add(source.direction);
      }
    }
    const previous = bars[index - 1];
    const up = high && previous && previous.close <= high.price && bar.close > high.price;
    const down = low && previous && previous.close >= low.price && bar.close < low.price;
    if (up || down) {
      const pivot = (up ? high : low)!;
      const anchor = bars[pivot.index]!;
      sources.push({
        id: ++nextId,
        top: anchor.high,
        bottom: anchor.low,
        direction: up ? 1 : -1,
      });
      if (sources.length > limit) {
        const removed = sources.shift()!;
        if (!keepHistory) {
          marks = marks.filter((mark) => mark.sourceId !== removed.id);
        }
      }
      if (up) {
        high = null;
      } else {
        low = null;
      }
    }
  }

  return marks;
}
