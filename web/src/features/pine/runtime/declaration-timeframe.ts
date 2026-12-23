import type { PineBars, PineDeclaration, PineMeta, PineOutputs } from './types.ts';

/**
 * indicator(timeframe=..., timeframe_gaps=...): TradingView runs the whole script on the
 * requested higher timeframe and shows its outputs on chart bars like
 * request.security with lookahead off. The preserved interpreter parsed both arguments
 * but always ran on the chart timeframe. This project-owned adapter aggregates the
 * chart's own bars (the interpreter's same-symbol request.security path does the same),
 * runs the script on them, then maps every per-bar output back to chart bars:
 *
 * - a higher-timeframe bar's value appears on the chart bar where that bar closes (on
 *   the last loaded bar for a still-forming one);
 * - with timeframe_gaps=true (the default) the other chart bars are na; with false they
 *   repeat the last completed higher-timeframe value;
 * - bar_index coordinates of drawings move to the chart bar where their bar closes,
 *   bar_time coordinates are unchanged.
 */

const WEEK0 = 4 * 86_400; // The epoch is a Thursday; weeks start on Monday.

export interface PineDeclarationTimeframe {
  label: string;
  sec: number;
  kind: 'sec' | 'week' | 'month';
  n: number;
  gaps: boolean;
}

type DeclarationArguments = PineDeclaration & {
  timeframe?: unknown;
  timeframe_gaps?: unknown;
};

/**
 * The declaration's timeframe when it is higher than the chart's. `lower` means a valid
 * timeframe at or below the chart's; the script then runs on the chart timeframe.
 */
export function declarationTimeframe(
  decl: PineDeclaration | undefined,
  chartSeconds: number,
): PineDeclarationTimeframe | 'chart' | 'lower' {
  const args = decl as DeclarationArguments | undefined;
  if (!args || args.kind !== 'indicator' || typeof args.timeframe !== 'string') {
    return 'chart';
  }
  const label = args.timeframe.trim();
  if (!label) {
    return 'chart';
  }
  const match = /^(\d*)([SDWMH]?)$/i.exec(label);
  const count = match?.[1] ? Number(match[1]) : 1;
  if (!match || !Number.isSafeInteger(count) || count < 1) {
    throw new Error(`indicator: invalid timeframe '${label}'.`);
  }
  const unit = (match[2] ?? '').toUpperCase();
  const frame: PineDeclarationTimeframe = {
    label,
    sec: count * 60,
    kind: 'sec',
    n: count,
    gaps: args.timeframe_gaps !== false,
  };
  if (unit === 'S') {
    frame.sec = count;
  } else if (unit === 'H') {
    frame.sec = count * 3_600;
  } else if (unit === 'D') {
    frame.sec = count * 86_400;
  } else if (unit === 'W') {
    frame.sec = count * 604_800;
    frame.kind = 'week';
  } else if (unit === 'M') {
    frame.sec = count * 2_592_000;
    frame.kind = 'month';
  }
  const chart = Math.max(1, chartSeconds || 60);

  return frame.sec > chart ? frame : 'lower';
}

function bucketStart(time: number, frame: PineDeclarationTimeframe): number {
  if (frame.kind === 'week') {
    const span = 604_800 * frame.n;

    return Math.floor((time - WEEK0) / span) * span + WEEK0;
  }
  if (frame.kind === 'month') {
    const date = new Date(time * 1000);
    const months = date.getUTCFullYear() * 12 + date.getUTCMonth();
    const first = Math.floor(months / frame.n) * frame.n;

    return Date.UTC(Math.floor(first / 12), first % 12, 1) / 1000;
  }

  return Math.floor(time / frame.sec) * frame.sec;
}

function bucketEnd(start: number, frame: PineDeclarationTimeframe): number {
  if (frame.kind === 'month') {
    const date = new Date(start * 1000);

    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + frame.n, 1) / 1000;
  }

  return start + (frame.kind === 'week' ? 604_800 * frame.n : frame.sec);
}

export interface PineFrameMapping {
  /** Higher-timeframe bars built from the chart bars. */
  bars: PineBars;
  /** True when the last higher-timeframe bar has not closed on the loaded chart bars. */
  forming: boolean;
  /** Per chart bar: the higher-timeframe bar whose values it shows, or -1 (gap). */
  source: Int32Array;
  /** Per higher-timeframe bar: the chart bar where it closes (or the last loaded bar). */
  closeIndex: number[];
  /** Chart bars per higher-timeframe bar, for bar_index coordinates beyond the data. */
  ratio: number;
  chartBars: number;
}

export function frameMapping(
  bars: PineBars,
  frame: PineDeclarationTimeframe,
  chartSeconds: number,
): PineFrameMapping {
  const htf: PineBars = { t: [], o: [], h: [], l: [], c: [], v: [] };
  const n = bars.t.length;
  const owner = new Int32Array(n);
  const closeIndex: number[] = [];
  for (let i = 0; i < n; i++) {
    const start = bucketStart(bars.t[i]!, frame);
    const k = htf.t.length - 1;
    if (k < 0 || htf.t[k] !== start) {
      htf.t.push(start);
      htf.o.push(bars.o[i]!);
      htf.h.push(bars.h[i]!);
      htf.l.push(bars.l[i]!);
      htf.c.push(bars.c[i]!);
      htf.v.push(bars.v[i]!);
      closeIndex.push(i);
    } else {
      htf.h[k] = Math.max(htf.h[k]!, bars.h[i]!);
      htf.l[k] = Math.min(htf.l[k]!, bars.l[i]!);
      htf.c[k] = bars.c[i]!;
      htf.v[k] = htf.v[k]! + bars.v[i]!;
      closeIndex[k] = i;
    }
    owner[i] = htf.t.length - 1;
  }
  const chart = Math.max(1, chartSeconds || 60);
  const lastStart = htf.t.at(-1);
  const forming =
    lastStart !== undefined && bars.t[n - 1]! + chart < bucketEnd(lastStart, frame);
  const source = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const j = owner[i]!;
    const closes = closeIndex[j] === i;
    source[i] = closes ? j : frame.gaps ? -1 : j - 1;
  }

  return {
    bars: htf,
    forming,
    source,
    closeIndex,
    ratio: Math.max(1, Math.round(frame.sec / chart)),
    chartBars: n,
  };
}

/** Chart bar index of a higher-timeframe bar_index coordinate. */
function chartIndex(value: unknown, mapping: PineFrameMapping): unknown {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return value;
  }
  const index = Math.trunc(value);
  const last = mapping.closeIndex.length - 1;
  if (index >= 0 && index <= last) {
    return mapping.closeIndex[index];
  }
  if (last < 0) {
    return value;
  }
  // Past either end of the data: keep the higher timeframe's bar spacing.
  const anchor = index < 0 ? mapping.closeIndex[0]! : mapping.closeIndex[last]!;

  return anchor + (index - (index < 0 ? 0 : last)) * mapping.ratio;
}

type DrawingObject = Record<string, unknown> & { xloc?: string };

function remapDrawings(drawings: unknown, mapping: PineFrameMapping): unknown {
  if (!drawings || typeof drawings !== 'object') {
    return drawings;
  }
  const source = drawings as Record<string, DrawingObject[] | undefined>;
  const byIndex = (object: DrawingObject) => object.xloc !== 'bar_time';
  const move = (list: DrawingObject[] | undefined, keys: string[]) =>
    list?.map((object) => {
      if (!byIndex(object)) {
        return object;
      }
      const copy: DrawingObject = { ...object };
      for (const key of keys) {
        copy[key] = chartIndex(object[key], mapping);
      }

      return copy;
    });

  return {
    ...source,
    lines: move(source.lines, ['x1', 'x2']),
    labels: move(source.labels, ['x']),
    boxes: move(source.boxes, ['left', 'right']),
    polylines: source.polylines?.map((object) =>
      byIndex(object) && Array.isArray(object.points)
        ? {
            ...object,
            points: (object.points as Record<string, unknown>[]).map((point) => ({
              ...point,
              index: chartIndex(point.index, mapping),
            })),
          }
        : object,
    ),
  };
}

/** Map higher-timeframe outputs onto chart bars. */
export function remapFrameOutputs(
  outputs: PineOutputs,
  mapping: PineFrameMapping,
): PineOutputs {
  const { source, chartBars: n } = mapping;
  const numbers = (values: ArrayLike<number>) => {
    const result = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const j = source[i]!;
      result[i] = j >= 0 && j < values.length ? values[j]! : NaN;
    }

    return result;
  };
  const list = <T>(values: (T | null)[] | null | undefined): (T | null)[] | null => {
    if (!values) {
      return values ?? null;
    }
    const result = new Array<T | null>(n).fill(null);
    for (let i = 0; i < n; i++) {
      const j = source[i]!;
      if (j >= 0) {
        result[i] = values[j] ?? null;
      }
    }

    return result;
  };

  return {
    ...outputs,
    from: 0,
    n,
    plots: outputs.plots.map((plot) => ({
      ...plot,
      values: numbers(plot.values),
      colors: list(plot.colors),
    })),
    fills: outputs.fills.map((fill) => ({
      ...fill,
      colors: list(fill.colors),
      grad: list(fill.grad),
    })),
    bgcolors: outputs.bgcolors.map((entry) => ({ ...entry, colors: list(entry.colors) })),
    barcolors: outputs.barcolors.map((entry) => ({
      ...entry,
      colors: list(entry.colors),
    })),
    shapes: outputs.shapes.map((shape) => {
      const on = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        const j = source[i]!;
        on[i] = j >= 0 && shape.on[j] ? 1 : 0;
      }

      return {
        ...shape,
        on,
        texts: list(shape.texts),
        colors: list(shape.colors),
        ...(shape.textcolors ? { textcolors: list(shape.textcolors) } : {}),
        values: shape.values ? Array.from(numbers(shape.values)) : null,
      };
    }),
    candles: outputs.candles.map((candle) => ({
      ...candle,
      o: numbers(candle.o),
      h: numbers(candle.h),
      l: numbers(candle.l),
      c: numbers(candle.c),
      colors: list(candle.colors),
      wickcolors: list(candle.wickcolors),
      bordercolors: list(candle.bordercolors),
    })),
    logs: outputs.logs.map((log) => ({
      ...log,
      bar: (chartIndex(log.bar, mapping) as number) ?? log.bar,
    })),
    drawings: remapDrawings(outputs.drawings, mapping),
  };
}

/** Meta for the higher-timeframe run; timeframe.main_period still reads the chart's. */
export function frameMeta(meta: PineMeta | undefined, frame: PineDeclarationTimeframe) {
  const base: PineMeta = meta ?? { ticker: '', tfSeconds: 60 };

  // Own copies of every field; the chart meta as prototype is what the interpreter's
  // timeframe.main_period getter walks to.
  return Object.assign(Object.create(base) as PineMeta, base, { tfSeconds: frame.sec });
}
