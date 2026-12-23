// ZoneTrading Pine runtime: declarations, inputs, plots, shapes, fills, colours,
// candles, alerts (independent implementation from the Pine Script reference).
import type { JsonValue } from '../../../../../shared/types/json.ts';
import type { PineInput } from '../../../runtime/types.ts';
import { fn, type Builtin, type BuiltinTable, type CallContext } from '../core.ts';
import {
  DEFAULT_COLOR,
  NA_COLOR,
  OutputRef,
  type FillRecord,
  type HlineRecord,
  type PlotRecord,
} from '../output-store.ts';
import {
  EnumValue,
  formatColor,
  isNa,
  NA,
  num,
  parseColor,
  PineArray,
  str,
  truthy,
  Tuple,
  type PineValue,
} from '../values.ts';

const text = (value: PineValue | undefined, fallback: string) =>
  typeof value === 'string' ? value : fallback;
const numberOr = (value: PineValue | undefined, fallback: number) => {
  const parsed = num(value);

  return Number.isNaN(parsed) ? fallback : parsed;
};
const colorOf = (value: PineValue | undefined): string | null =>
  typeof value === 'string' ? value : null;
/** A plotted na colour hides that bar's segment: export it fully transparent. */
const seriesColor = (value: PineValue | undefined): string =>
  typeof value === 'string' ? value : NA_COLOR;

/** v4 `transp` argument: 0–100 transparency applied to the colour. */
function withTransp(color: string | null, transp: PineValue | undefined): string | null {
  const parsed = color ? parseColor(color) : null;
  if (!parsed || color === NA_COLOR || transp === undefined || isNa(transp)) {
    return color;
  }

  return formatColor({ ...parsed, t: num(transp) });
}

/** show_last may be a series: the latest value on the bars where it is given wins. */
function updateShowLast(target: { showLast?: number }, value: PineValue | undefined) {
  const count = num(value);
  if (value !== undefined && !Number.isNaN(count)) {
    target.showLast = count;
  }
}

/** Values of the declared parameters by name. */
const PARAM_NAMES = new Map<string, string[]>();

function argsByName(params: string, args: PineValue[], ctx: CallContext) {
  let names = PARAM_NAMES.get(params);
  if (!names) {
    names = params.split(',').map((item) => item.trim());
    PARAM_NAMES.set(params, names);
  }
  const result: Record<string, PineValue | undefined> = { ...ctx.named };
  for (let index = 0; index < names.length; index++) {
    if (args[index] !== undefined) {
      result[names[index]!] = args[index];
    }
  }

  return result;
}

// ---------- inputs ----------

const PRICE_SOURCES: Record<string, (ctx: CallContext) => number> = {
  open: ({ rt }) => rt.bars.o[rt.bar]!,
  high: ({ rt }) => rt.bars.h[rt.bar]!,
  low: ({ rt }) => rt.bars.l[rt.bar]!,
  close: ({ rt }) => rt.bars.c[rt.bar]!,
  volume: ({ rt }) => rt.bars.v[rt.bar]!,
  hl2: ({ rt }) => (rt.bars.h[rt.bar]! + rt.bars.l[rt.bar]!) / 2,
  hlc3: ({ rt }) => (rt.bars.h[rt.bar]! + rt.bars.l[rt.bar]! + rt.bars.c[rt.bar]!) / 3,
  ohlc4: ({ rt }) =>
    (rt.bars.o[rt.bar]! + rt.bars.h[rt.bar]! + rt.bars.l[rt.bar]! + rt.bars.c[rt.bar]!) /
    4,
  hlcc4: ({ rt }) =>
    (rt.bars.h[rt.bar]! + rt.bars.l[rt.bar]! + 2 * rt.bars.c[rt.bar]!) / 4,
};

const V4_INPUT_KINDS: Record<string, string> = {
  'input.integer': 'int',
  'input.float': 'float',
  'input.bool': 'bool',
  'input.string': 'string',
  'input.source': 'source',
  'input.resolution': 'timeframe',
  'input.session': 'session',
  'input.symbol': 'symbol',
  'input.color': 'color',
  'input.time': 'time',
  'input.price': 'price',
};

function json(value: PineValue | undefined): JsonValue {
  if (value instanceof EnumValue) {
    return value.name;
  }
  if (typeof value === 'number') {
    return Number.isNaN(value) ? null : value;
  }

  return typeof value === 'string' || typeof value === 'boolean' ? value : null;
}

/**
 * Inputs are constants: the first evaluation is cached per call site. Source inputs are
 * series (the chosen price on each bar), so they are read every time.
 */
function readInput(
  kind: string,
  ctx: CallContext,
  named: Record<string, PineValue | undefined>,
): PineValue {
  if (kind === 'source') {
    return evaluateInput(kind, ctx, named);
  }
  const cache = ctx.state<{ value?: PineValue }>(() => ({}));
  if (!('value' in cache)) {
    cache.value = evaluateInput(kind, ctx, named);
  }

  return cache.value!;
}

function evaluateInput(
  kind: string,
  ctx: CallContext,
  named: Record<string, PineValue | undefined>,
): PineValue {
  const defval = named.defval;
  const title = text(named.title, '');
  const descriptor: Omit<PineInput, 'id'> = { kind, title, defval: json(defval) };
  if (kind === 'source') {
    descriptor.defval = null;
    descriptor.sourceName = ctx.argIdentifier(0) ?? 'close';
  }
  for (const [key, name] of [
    ['group', 'group'],
    ['tooltip', 'tooltip'],
  ] as const) {
    if (typeof named[name] === 'string') {
      descriptor[key] = named[name] as string;
    }
  }
  for (const [key, name] of [
    ['min', 'minval'],
    ['max', 'maxval'],
    ['step', 'step'],
  ] as const) {
    if (typeof named[name] === 'number' && !Number.isNaN(named[name])) {
      descriptor[key] = named[name] as number;
    }
  }
  const options = named.options;
  if (options instanceof PineArray) {
    descriptor.options = options.items.map(json);
  } else if (options instanceof Tuple) {
    descriptor.options = options.items.map(json);
  } else if (kind === 'enum' && defval instanceof EnumValue) {
    descriptor.options = ctx.rt.enumNames(defval.enumName);
  }
  const saved = ctx.rt.input(ctx, descriptor);
  if (kind === 'source') {
    const read = typeof saved === 'string' ? PRICE_SOURCES[saved] : undefined;

    return read ? read(ctx) : (defval ?? NA);
  }
  if (saved === undefined || saved === null) {
    return defval ?? NA;
  }
  switch (kind) {
    case 'int':
      return typeof saved === 'number' ? Math.trunc(saved) : (defval ?? NA);
    case 'float':
    case 'price':
    case 'time':
      return typeof saved === 'number' ? saved : (defval ?? NA);
    case 'bool':
      return typeof saved === 'boolean' ? saved : (defval ?? NA);
    case 'enum':
      return defval instanceof EnumValue && typeof saved === 'string'
        ? (ctx.rt.enumValue(defval.enumName, saved) ?? defval)
        : (defval ?? null);
    default:
      return typeof saved === 'string' ? saved : (defval ?? null);
  }
}

function input(kind: string, params: string): Builtin {
  return fn(params, (ctx, args) => {
    if (kind !== 'source') {
      const cache = ctx.state<{ value?: PineValue }>(() => ({}));
      if ('value' in cache) {
        return cache.value!;
      }
    }

    return readInput(kind, ctx, argsByName(params, args, ctx));
  });
}

const INPUT_TAIL = 'tooltip, inline, group, confirm, display, active';

const legacyInput = fn(
  'defval, title, type, minval, maxval, confirm, step, tooltip, inline, group, options',
  (ctx, args) => {
    const named = argsByName(
      'defval, title, type, minval, maxval, confirm, step, tooltip, inline, group, options',
      args,
      ctx,
    );
    const defval = named.defval;
    const declared =
      typeof named.type === 'string' ? V4_INPUT_KINDS[named.type] : undefined;
    const identifier = ctx.argIdentifier(0);
    const kind =
      declared ??
      (identifier && identifier in PRICE_SOURCES
        ? 'source'
        : typeof defval === 'boolean'
          ? 'bool'
          : typeof defval === 'number'
            ? Number.isInteger(defval)
              ? 'int'
              : 'float'
            : typeof defval === 'string' && parseColor(defval)
              ? 'color'
              : 'string');

    return readInput(kind, ctx, named);
  },
);

// ---------- plots ----------

const PLOT_PARAMS =
  'series, title, color, linewidth, style, trackprice, histbase, offset, join, editable, show_last, display, format, precision, force_overlay, linestyle, transp';

const plot = fn(PLOT_PARAMS, (ctx, args) => {
  const named = argsByName(PLOT_PARAMS, args, ctx);
  const { out, bar } = ctx.rt;
  let record = out.plots.get(ctx.site);
  if (!record) {
    const showLast = num(named.show_last);
    record = {
      ...out.stamp(ctx.order),
      plot: {
        title: text(named.title, 'Plot'),
        style: text(named.style, 'line'),
        color: DEFAULT_COLOR,
        linewidth: numberOr(named.linewidth, 1),
        offset: numberOr(named.offset, 0),
        histbase: numberOr(named.histbase, 0),
        display: text(named.display, 'all'),
        trackprice: named.trackprice === true,
        ...(Number.isNaN(showLast) ? {} : { showLast }),
        ...(typeof named.linestyle === 'string' ? { linestyle: named.linestyle } : {}),
        ...(named.force_overlay === true ? { overlay: true } : {}),
      },
      values: out.numbers(),
      colors: named.color !== undefined ? out.colorsArray() : null,
    } satisfies PlotRecord;
    out.plots.set(ctx.site, record);
  }
  updateShowLast(record.plot, named.show_last);
  const value = named.series;
  record.values[bar] = typeof value === 'boolean' ? (value ? 1 : 0) : num(value);
  if (record.colors) {
    record.colors[bar] = withTransp(seriesColor(named.color), named.transp);
  }

  return new OutputRef('plot', record);
});

function shapeCall(kind: 'shape' | 'char', params: string): Builtin {
  return fn(params, (ctx, args) => {
    const named = argsByName(params, args, ctx);
    const { out, bar } = ctx.rt;
    let record = out.shapes.get(ctx.site);
    const location = text(named.location, 'abovebar');
    if (!record) {
      const showLast = num(named.show_last);
      record = {
        ...out.stamp(ctx.order),
        shape: {
          kind,
          title: text(named.title, ''),
          style: kind === 'char' ? 'circle' : text(named.style, 'xcross'),
          char: kind === 'char' ? text(named.char, '★') : '',
          location,
          color: DEFAULT_COLOR,
          textcolor: '#ffffffff',
          size: text(named.size, 'auto'),
          offset: numberOr(named.offset, 0),
          display: text(named.display, 'all'),
          on: new Uint8Array(out.bars),
          texts:
            named.text !== undefined
              ? new Array<string | null>(out.bars).fill(null)
              : null,
          colors: named.color !== undefined ? out.colorsArray() : null,
          ...(named.textcolor !== undefined ? { textcolors: out.colorsArray() } : {}),
          values: location === 'absolute' ? new Array<number>(out.bars).fill(NA) : null,
          ...(Number.isNaN(showLast) ? {} : { showLast }),
        },
      };
      out.shapes.set(ctx.site, record);
    }
    updateShowLast(record.shape, named.show_last);
    const { shape } = record;
    const series = named.series;
    const on =
      location === 'absolute'
        ? !isNa(series)
        : typeof series === 'number'
          ? truthy(series)
          : series === true;
    shape.on[bar] = on ? 1 : 0;
    if (shape.values) {
      shape.values[bar] = num(series);
    }
    if (shape.texts) {
      shape.texts[bar] = typeof named.text === 'string' ? named.text : null;
    }
    if (shape.colors) {
      shape.colors[bar] = withTransp(seriesColor(named.color), named.transp);
    }
    if (shape.textcolors) {
      shape.textcolors[bar] = colorOf(named.textcolor);
    }

    return null;
  });
}

const ARROW_PARAMS =
  'series, title, colorup, colordown, offset, minheight, maxheight, editable, show_last, display, format, precision, force_overlay, transp';

const plotarrow = fn(ARROW_PARAMS, (ctx, args) => {
  const named = argsByName(ARROW_PARAMS, args, ctx);
  const { out, bar } = ctx.rt;
  const up = colorOf(named.colorup) ?? '#4caf50ff';
  const down = colorOf(named.colordown) ?? '#f23645ff';
  let record = out.shapes.get(ctx.site);
  if (!record) {
    record = {
      ...out.stamp(ctx.order),
      shape: {
        kind: 'arrow',
        title: text(named.title, ''),
        style: 'arrow',
        location: 'absolute',
        color: up,
        colorup: up,
        colordown: down,
        offset: numberOr(named.offset, 0),
        display: text(named.display, 'all'),
        on: new Uint8Array(out.bars),
        texts: null,
        colors: out.colorsArray(),
        values: new Array<number>(out.bars).fill(NA),
      },
    };
    out.shapes.set(ctx.site, record);
  }
  updateShowLast(record.shape, named.show_last);
  const value = num(named.series);
  record.shape.on[bar] = !Number.isNaN(value) && value !== 0 ? 1 : 0;
  record.shape.values![bar] = value;
  record.shape.colors![bar] = value > 0 ? up : value < 0 ? down : null;

  return null;
});

function candleCall(kind: 'candle' | 'bar', params: string): Builtin {
  return fn(params, (ctx, args) => {
    const named = argsByName(params, args, ctx);
    const { out, bar } = ctx.rt;
    let record = out.candles.get(ctx.site);
    if (!record) {
      const showLast = num(named.show_last);
      record = {
        ...out.stamp(ctx.order),
        candles: {
          kind,
          title: text(named.title, ''),
          display: text(named.display, 'all'),
          o: out.numbers(),
          h: out.numbers(),
          l: out.numbers(),
          c: out.numbers(),
          colors: named.color !== undefined ? out.colorsArray() : null,
          wickcolors: named.wickcolor !== undefined ? out.colorsArray() : null,
          bordercolors: named.bordercolor !== undefined ? out.colorsArray() : null,
          ...(Number.isNaN(showLast) ? {} : { showLast }),
        },
      };
      out.candles.set(ctx.site, record);
    }
    updateShowLast(record.candles, named.show_last);
    const { candles } = record;
    candles.o[bar] = num(named.open);
    candles.h[bar] = num(named.high);
    candles.l[bar] = num(named.low);
    candles.c[bar] = num(named.close);
    if (candles.colors) {
      candles.colors[bar] = colorOf(named.color);
    }
    if (candles.wickcolors) {
      candles.wickcolors[bar] = colorOf(named.wickcolor);
    }
    if (candles.bordercolors) {
      candles.bordercolors[bar] = colorOf(named.bordercolor);
    }

    return null;
  });
}

const HLINE_PARAMS = 'price, title, color, linestyle, linewidth, editable, display';

const hline = fn(HLINE_PARAMS, (ctx, args) => {
  const named = argsByName(HLINE_PARAMS, args, ctx);
  const { out } = ctx.rt;
  let record = out.hlines.get(ctx.site);
  if (!record) {
    record = {
      ...out.stamp(ctx.order),
      hline: {
        kind: 'hline',
        title: text(named.title, ''),
        price: num(named.price),
        color: colorOf(named.color) ?? '#787b86ff',
        linewidth: numberOr(named.linewidth, 1),
        linestyle: text(named.linestyle, 'dashed'),
        display: text(named.display, 'all'),
      },
    } satisfies HlineRecord;
    out.hlines.set(ctx.site, record);
  }

  return new OutputRef('hline', record);
});

const FILL_PARAMS =
  'hline1, hline2, color, title, editable, fillgaps, display, transp, top_value, bottom_value, top_color, bottom_color';
const GRADIENT_ORDER = [
  'hline1',
  'hline2',
  'top_value',
  'bottom_value',
  'top_color',
  'bottom_color',
  'title',
  'display',
  'fillgaps',
  'editable',
];

const fill = fn(FILL_PARAMS, (ctx, args) => {
  // fill(plot1, plot2, top_value, bottom_value, top_color, bottom_color, …) is the
  // positional gradient overload: its third argument is a number, not a colour.
  const gradientPositional = typeof args[2] === 'number';
  const named = gradientPositional
    ? {
        ...ctx.named,
        ...Object.fromEntries(GRADIENT_ORDER.map((name, at) => [name, args[at]])),
      }
    : argsByName(FILL_PARAMS, args, ctx);
  const gradient = named.top_value !== undefined || named.top_color !== undefined;
  const { out, bar } = ctx.rt;
  const target = (value: PineValue | undefined) =>
    value instanceof OutputRef ? (value.record as PlotRecord | HlineRecord) : null;
  let record = out.fills.get(ctx.site);
  if (!record) {
    record = {
      ...out.stamp(ctx.order),
      a: target(named.hline1),
      b: target(named.hline2),
      title: text(named.title, ''),
      display: text(named.display, 'all'),
      colors: gradient ? null : out.colorsArray(),
      grad: gradient ? new Array(out.bars).fill(null) : null,
    } satisfies FillRecord;
    out.fills.set(ctx.site, record);
  }
  if (record.grad) {
    const top = colorOf(named.top_color);
    const bottom = colorOf(named.bottom_color);
    record.grad[bar] =
      top && bottom ? [top, bottom, num(named.top_value), num(named.bottom_value)] : null;
  } else if (record.colors) {
    record.colors[bar] =
      named.color === undefined
        ? '#2962ff33'
        : withTransp(colorOf(named.color), named.transp);
  }

  return null;
});

function colorSeries(kind: 'bgcolors' | 'barcolors', params: string): Builtin {
  return fn(params, (ctx, args) => {
    const named = argsByName(params, args, ctx);
    const { out, bar } = ctx.rt;
    const records = out[kind];
    let record = records.get(ctx.site);
    if (!record) {
      const showLast = num(named.show_last);
      const offset = numberOr(named.offset, 0);
      record = {
        ...out.stamp(ctx.order),
        series: {
          colors: out.colorsArray(),
          display: text(named.display, 'all'),
          ...(offset ? { offset } : {}),
          ...(Number.isNaN(showLast) ? {} : { showLast }),
        },
      };
      records.set(ctx.site, record);
    }
    updateShowLast(record.series, named.show_last);
    record.series.colors[bar] = withTransp(colorOf(named.color), named.transp);

    return null;
  });
}

const alert = fn('message, freq', (ctx, [message]) => {
  const { rt } = ctx;
  // Historical bars never fire alerts; only the latest bar reports them.
  if (rt.bar === rt.bars.t.length - 1) {
    rt.out.alerts.push({
      key: `alert:${ctx.order}`,
      msg: str(message),
      time: rt.bars.t[rt.bar]!,
      confirmed: !rt.meta.lastBarRealtime,
    });
  }

  return null;
});

const noop = (params = ''): Builtin => fn(params, () => null);
const DECLARATION_TAIL =
  'format, precision, scale, max_bars_back, timeframe, timeframe_gaps, explicit_plot_zorder, max_lines_count, max_labels_count, max_boxes_count, calc_bars_count, max_polylines_count, dynamic_requests, behind_chart';

export const outputsLibrary: BuiltinTable = {
  indicator: noop(`title, shorttitle, overlay, ${DECLARATION_TAIL}`),
  study: noop(
    'title, shorttitle, overlay, format, precision, scale, max_bars_back, resolution',
  ),
  library: noop('title, overlay, dynamic_requests'),
  strategy: noop(`title, shorttitle, overlay, ${DECLARATION_TAIL}`),
  plot,
  plotshape: shapeCall(
    'shape',
    'series, title, style, location, color, offset, text, textcolor, editable, size, show_last, display, format, precision, force_overlay, transp',
  ),
  plotchar: shapeCall(
    'char',
    'series, title, char, location, color, offset, text, textcolor, editable, size, show_last, display, format, precision, force_overlay, transp',
  ),
  plotarrow,
  plotcandle: candleCall(
    'candle',
    'open, high, low, close, title, color, wickcolor, editable, show_last, bordercolor, display, format, precision, force_overlay',
  ),
  plotbar: candleCall(
    'bar',
    'open, high, low, close, title, color, editable, show_last, display, format, precision, force_overlay',
  ),
  hline,
  fill,
  bgcolor: colorSeries(
    'bgcolors',
    'color, offset, editable, show_last, title, display, force_overlay, transp',
  ),
  barcolor: colorSeries(
    'barcolors',
    'color, offset, editable, show_last, title, display',
  ),
  alert,
  alertcondition: fn('condition, title, message', (ctx, [condition, title, message]) => {
    const { rt } = ctx;
    // The condition is reported when it holds on the latest bar.
    if (rt.bar === rt.bars.t.length - 1 && truthy(condition)) {
      rt.out.alerts.push({
        key: `alertcondition:${typeof title === 'string' ? title : ctx.order}`,
        msg: typeof message === 'string' ? message : str(title ?? ''),
        time: rt.bars.t[rt.bar]!,
        confirmed: !rt.meta.lastBarRealtime,
      });
    }

    return null;
  }),
  max_bars_back: noop('var, num'),

  input: legacyInput,
  'input.int': input(
    'int',
    `defval, title, minval, maxval, step, ${INPUT_TAIL}, options`,
  ),
  'input.float': input(
    'float',
    `defval, title, minval, maxval, step, ${INPUT_TAIL}, options`,
  ),
  'input.bool': input('bool', `defval, title, ${INPUT_TAIL}`),
  'input.string': input('string', `defval, title, options, ${INPUT_TAIL}`),
  'input.color': input('color', `defval, title, ${INPUT_TAIL}`),
  'input.source': input('source', `defval, title, ${INPUT_TAIL}`),
  'input.timeframe': input('timeframe', `defval, title, options, ${INPUT_TAIL}`),
  'input.session': input('session', `defval, title, options, ${INPUT_TAIL}`),
  'input.symbol': input('symbol', `defval, title, ${INPUT_TAIL}`),
  'input.price': input('price', `defval, title, ${INPUT_TAIL}`),
  'input.time': input('time', `defval, title, ${INPUT_TAIL}`),
  'input.text_area': input('text_area', `defval, title, ${INPUT_TAIL}`),
  'input.enum': input('enum', `defval, title, options, ${INPUT_TAIL}`),
};
