import type {
  PineBars,
  PineCandles,
  PineFill,
  PineHline,
  PineOutputs,
  PinePlot,
  PineShape,
} from '../../pine/runtime/types.ts';
import type { BridgePlot } from './api.ts';
import { wingdings } from './glyphs.ts';
import { convertObjects, emptyDrawings, type Mt5Drawings } from './objects.ts';
import type { Mt5Series } from './series.ts';

/** Buffers each MT5 draw type uses, in buffer order. */
const BUFFERS: Readonly<Record<string, number>> = {
  none: 1,
  line: 1,
  histogram: 1,
  arrow: 1,
  section: 1,
  histogram2: 2,
  zigzag: 2,
  filling: 2,
  color_line: 2,
  color_section: 2,
  color_histogram: 2,
  color_histogram2: 3,
  color_arrow: 2,
  color_zigzag: 3,
  bars: 4,
  candles: 4,
  color_bars: 5,
  color_candles: 5,
};

const PALETTE = ['#2962ff', '#f23645', '#089981', '#ff9800', '#9c27b0', '#00bcd4'];

export type Mt5Render = {
  outputs: PineOutputs;
  /** The indicator's own window (0 = on the price chart). */
  overlay: boolean;
};

function aligned(
  bars: PineBars,
  series: Mt5Series,
  column: readonly (number | null)[],
  emptyZero: boolean,
  cursor: number | null,
): Float64Array {
  const result = new Float64Array(bars.t.length).fill(Number.NaN);
  const index = new Map<number, number>();
  bars.t.forEach((time, i) => index.set(time, i));
  series.times.forEach((time, i) => {
    const at = index.get(time);
    const value = column[i];
    if (
      at === undefined ||
      value === null ||
      value === undefined ||
      (emptyZero && value === 0) ||
      (cursor !== null && time > cursor)
    ) {
      return;
    }
    result[at] = value;
  });

  return result;
}

function palette(plot: BridgePlot, index: number): string[] {
  const colors = plot.colors.filter((color): color is string => !!color);

  return colors.length ? colors : [PALETTE[index % PALETTE.length]!];
}

function indexColors(
  values: Float64Array,
  indexes: Float64Array,
  colors: readonly string[],
): (string | null)[] {
  return Array.from(values, (value, i) =>
    Number.isFinite(value)
      ? (colors[Math.max(0, Math.round(indexes[i] ?? 0))] ?? colors[0]!)
      : null,
  );
}

const plotBase = (title: string, id: number): Omit<PinePlot, 'values' | 'style'> => ({
  id,
  title,
  color: PALETTE[0]!,
  linewidth: 1,
  offset: 0,
  histbase: 0,
  display: 'all',
  colors: null,
});

function points(
  bars: PineBars,
  columns: readonly Float64Array[],
): { index: null; time: number; price: number }[] {
  const result: { index: null; time: number; price: number }[] = [];
  for (let i = 0; i < bars.t.length; i++) {
    for (const column of columns) {
      const value = column[i]!;
      if (Number.isFinite(value)) {
        result.push({ index: null, time: bars.t[i]! * 1000, price: value });
      }
    }
  }

  return result;
}

/**
 * The indicator's buffers, levels and objects of its own window as Pine outputs
 * on the chart's bars. Values after `cursor` (replay) are hidden.
 */
export function mt5Outputs(
  series: Mt5Series,
  bars: PineBars,
  options: {
    cursor: number | null;
    digits: number;
    skip: ReadonlySet<string>;
    textScale?: number;
  },
): Mt5Render {
  const window = series.template.window >= 0 ? series.template.window : series.window;
  const overlay = window <= 0;
  const plots: PinePlot[] = [];
  const shapes: PineShape[] = [];
  const fills: PineFill[] = [];
  const candles: PineCandles[] = [];
  const drawings: Mt5Drawings = emptyDrawings();
  let buffer = 0;
  let id = 0;
  const column = (offset: number) =>
    aligned(
      bars,
      series,
      series.buffers[buffer + offset] ?? [],
      // On the price chart a zero value is MT5's other common "empty" marker.
      overlay,
      options.cursor,
    );
  series.template.plots.forEach((plot, index) => {
    const used = BUFFERS[plot.draw] ?? 1;
    if (buffer + used > series.buffers.length) {
      buffer += used;

      return;
    }
    const colors = palette(plot, index);
    const values = column(0);
    const base = {
      ...plotBase(plot.title || `Plot ${index + 1}`, id++),
      color: colors[0]!,
      linewidth: plot.width,
      offset: plot.shift,
      linestyle: plot.style,
    };
    switch (plot.draw) {
      case 'none':
        break;
      case 'line':
      case 'color_line':
      case 'histogram':
      case 'color_histogram': {
        const histogram = plot.draw.includes('histogram');
        plots.push({
          ...base,
          style: histogram ? 'histogram' : 'line',
          values,
          colors: plot.draw.startsWith('color_')
            ? indexColors(values, column(1), colors)
            : null,
        });
        break;
      }
      case 'arrow':
      case 'color_arrow':
        shapes.push({
          kind: 'char',
          style: 'char',
          title: base.title,
          location: 'absolute',
          char: wingdings(plot.arrow),
          color: colors[0]!,
          offset: plot.shift,
          display: 'all',
          on: Uint8Array.from(values, (value) => (Number.isFinite(value) ? 1 : 0)),
          texts: null,
          colors:
            plot.draw === 'color_arrow' ? indexColors(values, column(1), colors) : null,
          size: plot.width >= 3 ? 'normal' : plot.width === 2 ? 'small' : 'tiny',
          values: Array.from(values),
        });
        break;
      case 'section':
      case 'color_section':
      case 'zigzag':
      case 'color_zigzag': {
        const columns = plot.draw.includes('zigzag') ? [values, column(1)] : [values];
        drawings.polylines.push({
          points: points(bars, columns),
          curved: false,
          closed: false,
          xloc: 'bar_time',
          color: colors[0]!,
          fill: null,
          style: plot.style,
          width: plot.width,
        });
        break;
      }
      case 'filling': {
        const other = column(1);
        const first = id - 1;
        plots.push({ ...base, style: 'line', display: 'none', values });
        plots.push({
          ...plotBase(`${base.title} 2`, id++),
          style: 'line',
          display: 'none',
          values: other,
        });
        const up = `${colors[0]}55`;
        const down = `${colors[1] ?? colors[0]}55`;
        fills.push({
          a: { plot: first },
          b: { plot: first + 1 },
          display: 'all',
          colors: Array.from(values, (value, i) =>
            Number.isFinite(value) && Number.isFinite(other[i]!)
              ? value >= other[i]!
                ? up
                : down
              : null,
          ),
          grad: null,
        });
        break;
      }
      case 'histogram2':
      case 'color_histogram2':
      case 'bars':
      case 'candles':
      case 'color_bars':
      case 'color_candles': {
        const four = plot.draw.includes('bars') || plot.draw.includes('candles');
        const a = values;
        const b = column(1);
        const open = a;
        const high = four
          ? b
          : Float64Array.from(a, (value, i) => Math.max(value, b[i]!));
        const low = four
          ? column(2)
          : Float64Array.from(a, (value, i) => Math.min(value, b[i]!));
        const close = four ? column(3) : b;
        const colored = plot.draw.startsWith('color_');
        const barColors = colored
          ? indexColors(a, column(four ? 4 : 2), colors)
          : Array.from(a, (value) => (Number.isFinite(value) ? colors[0]! : null));
        candles.push({
          kind: plot.draw.includes('candles') ? 'plotcandle' : 'plotbar',
          title: base.title,
          display: 'all',
          o: open,
          h: high,
          l: low,
          c: close,
          colors: barColors,
          wickcolors: barColors,
          bordercolors: barColors,
        });
        break;
      }
    }
    buffer += used;
  });
  const hlines: PineHline[] = series.template.levels.map((level, index) => ({
    id: index,
    kind: 'hline',
    title: level.text || String(level.value),
    price: level.value,
    color: level.color ?? '#787b86',
    linewidth: level.width,
    linestyle: level.style,
    display: 'all',
  }));
  const first = (bars.t[0] ?? 0) * 1000;
  const second = (bars.t[1] ?? bars.t[0] ?? 0) * 1000 || first + 60_000;
  const visible =
    options.cursor === null
      ? series.objects
      : series.objects.filter((object) =>
          (object.p ?? []).every((point) => point[0] <= options.cursor!),
        );
  const objects = convertObjects(
    visible,
    overlay ? 0 : window,
    {
      barTimes: [first, second === first ? first + 60_000 : second],
      digits: options.digits,
      textScale: options.textScale,
    },
    options.skip,
  );
  for (const key of ['lines', 'boxes', 'labels', 'polylines'] as const) {
    drawings[key].push(...objects[key]);
  }

  return {
    overlay,
    outputs: {
      from: 0,
      n: bars.t.length,
      decl: { kind: 'indicator', title: '', overlay },
      plots,
      hlines,
      fills,
      bgcolors: [],
      barcolors: [],
      shapes,
      candles,
      drawings,
      alerts: [],
      logs: [],
    },
  };
}
