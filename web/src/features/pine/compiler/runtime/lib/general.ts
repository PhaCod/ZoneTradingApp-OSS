// ZoneTrading Pine runtime: math, str, color, time, input and misc built-ins
// (independent implementation from the Pine Script reference manual).
import { fn, type BuiltinTable, type CallContext } from '../core.ts';
import {
  COLORS,
  EnumValue,
  formatColor,
  isNa,
  NA,
  num,
  parseColor,
  PineArray,
  str,
  truthy,
  type PineValue,
} from '../values.ts';

// ---------- formatting ----------

function formatNumber(value: number, pattern?: string): string {
  if (Number.isNaN(value)) {
    return 'NaN';
  }
  if (!pattern) {
    if (Number.isInteger(value)) {
      return String(value);
    }

    // Pine prints up to 10 decimals without trailing zeros.
    return String(Number.parseFloat(value.toFixed(10)));
  }
  if (pattern === 'percent') {
    // format.percent appends the sign; the value is already a percentage.
    return `${formatNumber(value, '#.##')}%`;
  }
  if (pattern === 'integer') {
    return String(Math.round(value));
  }
  const percent = pattern.endsWith('%');
  const body = percent ? pattern.slice(0, -1) : pattern;
  const [, decimals = ''] = body.split('.');
  const fixed = (decimals.match(/0/g) ?? []).length;
  const optional = (decimals.match(/#/g) ?? []).length;
  const scaled = percent ? value * 100 : value;
  let text = scaled.toFixed(fixed + optional);
  if (optional) {
    text = text.replace(new RegExp(`0{1,${optional}}$`), '').replace(/\.$/, '');
  }
  const grouped = body.includes(',')
    ? text.replace(/^(-?\d+)/, (digits) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ','))
    : text;

  return `${grouped}${percent ? '%' : ''}`;
}

export function toPineString(value: PineValue | undefined, pattern?: string): string {
  if (value === null || value === undefined) {
    return 'NaN';
  }
  if (typeof value === 'number') {
    return formatNumber(value, pattern);
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (typeof value === 'string') {
    return value;
  }
  if (value instanceof EnumValue) {
    return value.title;
  }
  if (value instanceof PineArray) {
    return `[${value.items.map((item) => toPineString(item)).join(', ')}]`;
  }

  return String(value);
}

function messageFormat(template: string, args: PineValue[]): string {
  return template.replace(
    /\{(\d+)(?:,\s*(\w+)(?:,\s*([^}]*))?)?\}/g,
    (_match, index, kind, style) => {
      const value = args[Number(index)];
      if (kind === 'number') {
        if (!style) {
          return formatNumber(num(value), '#,##0.###');
        }

        return formatNumber(num(value), style.trim());
      }

      return toPineString(value);
    },
  );
}

function formatMintick(ctx: CallContext, value: number) {
  const tick = ctx.rt.meta.mintick ?? 0.01;
  const decimals = Math.max(0, Math.round(-Math.log10(tick)));

  return (Math.round(value / tick) * tick).toFixed(decimals);
}

// ---------- time ----------

const formatters = new Map<string, Intl.DateTimeFormat>();

export function timeParts(ms: number, timezone = 'UTC') {
  const zone = timezone.replace(
    /^GMT([+-]\d+)$/,
    (_m, offset) => `Etc/GMT${offset.startsWith('+') ? '-' : '+'}${offset.slice(1)}`,
  );
  let formatter = formatters.get(zone);
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: zone,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
        weekday: 'short',
      });
    } catch {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: 'UTC',
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
        weekday: 'short',
      });
    }
    formatters.set(zone, formatter);
  }
  const parts = Object.fromEntries(
    formatter.formatToParts(new Date(ms)).map((part) => [part.type, part.value]),
  );
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(
    parts.weekday!,
  );

  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    /** Pine dayofweek: Sunday = 1 â€¦ Saturday = 7. */
    dayofweek: weekday + 1,
  };
}

function zoneOffsetMs(ms: number, timezone: string): number {
  const parts = timeParts(ms, timezone);

  return (
    Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
    ) -
    Math.floor(ms / 1000) * 1000
  );
}

function timestampOf(
  timezone: string,
  y: number,
  mo: number,
  d: number,
  h = 0,
  mi = 0,
  s = 0,
) {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);

  return guess - zoneOffsetMs(guess, timezone);
}

function weekOfYear(ms: number, timezone: string) {
  const { year, month, day } = timeParts(ms, timezone);
  const date = Date.UTC(year, month - 1, day);
  const first = Date.UTC(year, 0, 1);
  const firstDay = new Date(first).getUTCDay();

  return Math.floor(((date - first) / 86_400_000 + firstDay) / 7) + 1;
}

function sessionContains(ms: number, session: string, timezone: string): boolean {
  const [range = '', days] = session.split(':');
  const match = /^(\d{2})(\d{2})-(\d{2})(\d{2})$/.exec(range.trim());
  if (!match) {
    return true;
  }
  const parts = timeParts(ms, timezone);
  if (days && !days.includes(String(parts.dayofweek))) {
    return false;
  }
  const minute = parts.hour * 60 + parts.minute;
  const start = Number(match[1]) * 60 + Number(match[2]);
  const end = Number(match[3]) * 60 + Number(match[4]);

  return start < end ? minute >= start && minute < end : minute >= start || minute < end;
}

export function timeframePeriod(seconds: number): string {
  if (seconds % 2_592_000 === 0 && seconds >= 2_592_000) {
    return `${seconds / 2_592_000 === 1 ? '' : seconds / 2_592_000}M`;
  }
  if (seconds % 604_800 === 0) {
    return `${seconds / 604_800 === 1 ? '' : seconds / 604_800}W`;
  }
  if (seconds % 86_400 === 0) {
    return `${seconds / 86_400 === 1 ? '' : seconds / 86_400}D`;
  }
  if (seconds % 60 === 0) {
    return String(seconds / 60);
  }

  return `${seconds}S`;
}

export function timeframeSeconds(value: string, fallback: number): number {
  const match = /^(\d*)([SDWM]?)$/.exec(value.trim().toUpperCase());
  if (!value || !match) {
    return fallback;
  }
  const count = match[1] ? Number(match[1]) : 1;
  const unit = match[2];

  return unit === 'S'
    ? count
    : unit === 'D'
      ? count * 86_400
      : unit === 'W'
        ? count * 604_800
        : unit === 'M'
          ? count * 2_592_000
          : count * 60;
}

const zoneOf = (ctx: CallContext, value?: PineValue) =>
  typeof value === 'string' && value ? value : (ctx.rt.meta.timezone ?? 'UTC');
const barTime = (ctx: CallContext) => ctx.rt.bars.t[ctx.rt.bar] ?? NA;

const timePart =
  (key: 'year' | 'month' | 'day' | 'hour' | 'minute' | 'second' | 'dayofweek') =>
  (ctx: CallContext, [time, timezone]: PineValue[]) => {
    const ms = num(time ?? barTime(ctx));

    return Number.isNaN(ms) ? NA : timeParts(ms, zoneOf(ctx, timezone))[key];
  };

// ---------- color ----------

function colorNew(
  base: PineValue | undefined,
  transparency: PineValue | undefined,
): PineValue {
  const parsed = parseColor(base);
  if (!parsed) {
    return null;
  }

  return formatColor({ ...parsed, t: isNa(transparency) ? parsed.t : num(transparency) });
}

function mixColor(a: string, b: string, ratio: number) {
  const x = parseColor(a)!;
  const y = parseColor(b)!;
  const mix = (p: number, q: number) => p + (q - p) * ratio;

  return formatColor({
    r: Math.floor(mix(x.r, y.r)),
    g: Math.floor(mix(x.g, y.g)),
    b: Math.floor(mix(x.b, y.b)),
    t: mix(x.t, y.t),
  });
}

// ---------- tables ----------

const roundHalfAway = (value: number, digits = 0) => {
  const factor = 10 ** digits;

  return (Math.sign(value) * Math.round(Math.abs(value) * factor)) / factor;
};

export const generalLibrary: BuiltinTable = {
  // math
  'math.abs': fn('number', (_c, [x]) => Math.abs(num(x))),
  'math.acos': fn('angle', (_c, [x]) => Math.acos(num(x))),
  'math.asin': fn('angle', (_c, [x]) => Math.asin(num(x))),
  'math.atan': fn('angle', (_c, [x]) => Math.atan(num(x))),
  'math.cos': fn('angle', (_c, [x]) => Math.cos(num(x))),
  'math.sin': fn('angle', (_c, [x]) => Math.sin(num(x))),
  'math.tan': fn('angle', (_c, [x]) => Math.tan(num(x))),
  'math.exp': fn('number', (_c, [x]) => Math.exp(num(x))),
  'math.log': fn('number', (_c, [x]) => Math.log(num(x))),
  'math.log10': fn('number', (_c, [x]) => Math.log10(num(x))),
  'math.sqrt': fn('number', (_c, [x]) => Math.sqrt(num(x))),
  'math.pow': fn('base, exponent', (_c, [x, y]) => num(x) ** num(y)),
  'math.sign': fn('number', (_c, [x]) => Math.sign(num(x))),
  'math.ceil': fn('number', (_c, [x]) => Math.ceil(num(x))),
  'math.floor': fn('number', (_c, [x]) => Math.floor(num(x))),
  'math.round': fn('number, precision', (_c, [x, digits]) =>
    roundHalfAway(num(x), isNa(digits ?? NA) ? 0 : num(digits)),
  ),
  'math.round_to_mintick': fn('number', (ctx, [x]) => {
    const tick = ctx.rt.meta.mintick ?? 0.01;

    return Math.round(num(x) / tick) * tick;
  }),
  'math.todegrees': fn('radians', (_c, [x]) => (num(x) * 180) / Math.PI),
  'math.toradians': fn('degrees', (_c, [x]) => (num(x) * Math.PI) / 180),
  'math.random': fn('min, max, seed', (_c, [min, max]) => {
    const low = isNa(min ?? NA) ? 0 : num(min);
    const high = isNa(max ?? NA) ? 1 : num(max);

    return low + Math.random() * (high - low);
  }),
  'math.max': fn('number0, number1', (_c, args) => {
    const values = args.map(num);

    return values.some(Number.isNaN) ? NA : Math.max(...values);
  }),
  'math.min': fn('number0, number1', (_c, args) => {
    const values = args.map(num);

    return values.some(Number.isNaN) ? NA : Math.min(...values);
  }),
  'math.avg': fn('number0, number1', (_c, args) => {
    const values = args.map(num);

    return values.reduce((a, b) => a + b, 0) / values.length;
  }),
  'math.sum': fn('source, length', (ctx, [source, length]) => {
    const state = ctx.state(() => ({ values: [] as number[] }));
    state.values.push(num(source));
    const n = Math.trunc(num(length));
    if (state.values.length > n) {
      state.values.splice(0, state.values.length - n);
    }

    return state.values.length < n ? NA : state.values.reduce((a, b) => a + b, 0);
  }),

  // str
  'str.tostring': fn('value, format', (ctx, [value, format]) => {
    const pattern = typeof format === 'string' ? format : undefined;
    if (pattern === 'format.mintick' && typeof value === 'number') {
      return formatMintick(ctx, value);
    }
    if (pattern === 'format.percent') {
      return toPineString(value, 'percent');
    }
    if (pattern === 'format.volume' && typeof value === 'number') {
      const abs = Math.abs(value);
      const [divisor, suffix] =
        abs >= 1e9
          ? [1e9, 'B']
          : abs >= 1e6
            ? [1e6, 'M']
            : abs >= 1e3
              ? [1e3, 'K']
              : [1, ''];

      return `${formatNumber(value / divisor, '#.###')}${suffix}`;
    }
    if (pattern === 'format.inherit') {
      return toPineString(value);
    }

    return toPineString(value, pattern);
  }),
  'str.tonumber': fn('string', (_c, [value]) => {
    const parsed = Number(str(value).trim());

    return str(value).trim() && Number.isFinite(parsed) ? parsed : NA;
  }),
  'str.format': fn('formatString, arg0', (_c, [template, ...args]) =>
    messageFormat(str(template), args),
  ),
  'str.format_time': fn('time, format, timezone', (ctx, [time, format, timezone]) => {
    const parts = timeParts(num(time), zoneOf(ctx, timezone));
    const pad = (value: number, width = 2) => String(value).padStart(width, '0');
    const pattern = typeof format === 'string' ? format : "yyyy-MM-dd'T'HH:mm:ssZ";

    return pattern
      .replace(/yyyy/g, String(parts.year))
      .replace(/yy/g, pad(parts.year % 100))
      .replace(/MM/g, pad(parts.month))
      .replace(/dd/g, pad(parts.day))
      .replace(/HH/g, pad(parts.hour))
      .replace(/mm/g, pad(parts.minute))
      .replace(/ss/g, pad(parts.second))
      .replace(/'T'/g, 'T')
      .replace(/Z/g, '');
  }),
  'str.length': fn('string', (_c, [value]) => str(value).length),
  'str.contains': fn('source, str', (_c, [source, part]) =>
    str(source).includes(str(part)),
  ),
  'str.startswith': fn('source, str', (_c, [source, part]) =>
    str(source).startsWith(str(part)),
  ),
  'str.endswith': fn('source, str', (_c, [source, part]) =>
    str(source).endsWith(str(part)),
  ),
  'str.pos': fn('source, str', (_c, [source, part]) => {
    const index = str(source).indexOf(str(part));

    return index < 0 ? NA : index;
  }),
  'str.substring': fn('source, begin_pos, end_pos', (_c, [source, begin, end]) =>
    str(source).substring(num(begin), isNa(end ?? NA) ? undefined : num(end)),
  ),
  'str.replace': fn(
    'source, target, replacement, occurrence',
    (_c, [source, target, replacement, occurrence]) => {
      const text = str(source);
      const find = str(target);
      const nth = isNa(occurrence ?? NA) ? 0 : num(occurrence);
      let index = -1;
      for (let count = 0; count <= nth; count++) {
        index = text.indexOf(find, index + 1);
        if (index < 0) {
          return text;
        }
      }

      return text.slice(0, index) + str(replacement) + text.slice(index + find.length);
    },
  ),
  'str.replace_all': fn(
    'source, target, replacement',
    (_c, [source, target, replacement]) =>
      str(source).split(str(target)).join(str(replacement)),
  ),
  'str.split': fn(
    'string, separator',
    (_c, [source, separator]) =>
      new PineArray(
        str(separator) === '' ? [...str(source)] : str(source).split(str(separator)),
        'string',
      ),
  ),
  'str.lower': fn('source', (_c, [source]) => str(source).toLowerCase()),
  'str.upper': fn('source', (_c, [source]) => str(source).toUpperCase()),
  'str.trim': fn('source', (_c, [source]) => str(source).trim()),
  'str.repeat': fn('source, repeat, separator', (_c, [source, count, separator]) =>
    Array.from({ length: Math.max(0, num(count)) }, () => str(source)).join(
      str(separator ?? ''),
    ),
  ),
  'str.match': fn('source, regex', (_c, [source, pattern]) => {
    try {
      return new RegExp(str(pattern)).exec(str(source))?.[0] ?? '';
    } catch {
      return '';
    }
  }),

  // color
  'color.new': fn('color, transp', (_c, [base, transparency]) =>
    colorNew(base, transparency),
  ),
  'color.rgb': fn('red, green, blue, transp', (_c, [r, g, b, t]) =>
    formatColor({ r: num(r), g: num(g), b: num(b), t: isNa(t ?? NA) ? 0 : num(t) }),
  ),
  'color.r': fn('color', (_c, [value]) => parseColor(value)?.r ?? NA),
  'color.g': fn('color', (_c, [value]) => parseColor(value)?.g ?? NA),
  'color.b': fn('color', (_c, [value]) => parseColor(value)?.b ?? NA),
  'color.t': fn('color', (_c, [value]) => parseColor(value)?.t ?? NA),
  'color.from_gradient': fn(
    'value, bottom_value, top_value, bottom_color, top_color',
    (_c, [value, bottom, top, low, high]) => {
      if (isNa(value) || !parseColor(low) || !parseColor(high)) {
        return null;
      }
      const ratio = Math.max(
        0,
        Math.min(1, (num(value) - num(bottom)) / (num(top) - num(bottom))),
      );

      return mixColor(str(low), str(high), Number.isNaN(ratio) ? 0 : ratio);
    },
  ),

  // time
  timestamp: fn('dateString, year, month, day, hour, minute, second', (ctx, args) => {
    if (typeof args[0] === 'string' && args.length === 1) {
      const parsed = Date.parse(args[0]);

      return Number.isNaN(parsed) ? NA : parsed;
    }
    const zoned = typeof args[0] === 'string';
    const timezone = zoned ? str(args[0]) : (ctx.rt.meta.timezone ?? 'UTC');
    const [y, mo, d, h, mi, s] = (zoned ? args.slice(1) : args).map((value) =>
      isNa(value ?? NA) ? 0 : num(value),
    );

    return timestampOf(timezone, y!, mo!, d!, h, mi, s);
  }),
  year: fn('time, timezone', timePart('year')),
  month: fn('time, timezone', timePart('month')),
  dayofmonth: fn('time, timezone', timePart('day')),
  dayofweek: fn('time, timezone', timePart('dayofweek')),
  hour: fn('time, timezone', timePart('hour')),
  minute: fn('time, timezone', timePart('minute')),
  second: fn('time, timezone', timePart('second')),
  weekofyear: fn('time, timezone', (ctx, [time, timezone]) =>
    weekOfYear(num(time ?? barTime(ctx)), zoneOf(ctx, timezone)),
  ),
  time: fn('timeframe, session, timezone', (ctx, [timeframe, session, timezone]) => {
    const ms = barTime(ctx);
    if (
      typeof session === 'string' &&
      session &&
      !sessionContains(ms, session, zoneOf(ctx, timezone))
    ) {
      return NA;
    }
    const seconds = timeframeSeconds(str(timeframe), ctx.rt.meta.tfSeconds);
    if (seconds > ctx.rt.meta.tfSeconds && seconds < 86_400) {
      return Math.floor(ms / (seconds * 1000)) * seconds * 1000;
    }

    return ms;
  }),
  time_close: fn(
    'timeframe, session, timezone',
    (ctx) => barTime(ctx) + ctx.rt.meta.tfSeconds * 1000,
  ),

  // misc
  na: fn('x', (_c, [value]) => isNa(value)),
  nz: fn('source, replacement', (_c, [value, replacement]) => {
    if (!isNa(value)) {
      return value!;
    }

    return replacement === undefined
      ? typeof value === 'number' || value === undefined
        ? 0
        : value
      : replacement;
  }),
  fixnan: fn('source', (ctx, [value]) => {
    const state = ctx.state(() => ({ last: NA as PineValue }));
    if (!isNa(value)) {
      state.last = value!;
    }

    return state.last;
  }),
  int: fn('x', (_c, [value]) => (isNa(value) ? NA : Math.trunc(num(value)))),
  float: fn('x', (_c, [value]) => num(value)),
  bool: fn('x', (_c, [value]) => truthy(value)),
  string: fn('x', (_c, [value]) => (typeof value === 'string' ? value : null)),
  // Object type casts (`box(na)`, `line(x)`): the value itself, na stays na.
  ...Object.fromEntries(
    ['label', 'line', 'box', 'table', 'linefill', 'polyline'].map((type) => [
      type,
      fn('x', (_c, [value]) => (value === undefined || isNa(value) ? null : value)),
    ]),
  ),
  color: fn('x', (_c, [value]) => (typeof value === 'string' ? value : null)),
  'runtime.error': fn('message', (ctx, [message]) => ctx.rt.error(str(message))),
  'log.info': fn('message', (ctx, [message, ...args]) => {
    ctx.rt.out.logs.push({
      level: 'info',
      msg: messageFormat(str(message), args),
      bar: ctx.rt.bar,
    });

    return null;
  }),
  'log.warning': fn('message', (ctx, [message, ...args]) => {
    ctx.rt.out.logs.push({
      level: 'warning',
      msg: messageFormat(str(message), args),
      bar: ctx.rt.bar,
    });

    return null;
  }),
  'log.error': fn('message', (ctx, [message, ...args]) => {
    ctx.rt.out.logs.push({
      level: 'error',
      msg: messageFormat(str(message), args),
      bar: ctx.rt.bar,
    });

    return null;
  }),
};

export const colorConstants = Object.fromEntries(
  Object.entries(COLORS).map(([name, value]) => [`color.${name}`, value]),
);

export const mathConstants: Record<string, number> = {
  'math.pi': Math.PI,
  'math.e': Math.E,
  'math.phi': (1 + Math.sqrt(5)) / 2,
  'math.rphi': (Math.sqrt(5) - 1) / 2,
};
