// ZoneTrading Pine runtime: request/ticker/timeframe helpers, enumeration constants
// and v4 name mapping (independent implementation from the Pine Script reference).
import { V5_MOVED } from '../../semantics/builtins.ts';
import { fn, type Bars, type BuiltinTable, type CallContext } from '../core.ts';
import { NA, num, str, truthy } from '../values.ts';
import { timeframePeriod, timeframeSeconds, timeParts } from './general.ts';

/** Ticker modifiers carried inside a ticker string after this marker. */
export const MODIFIER = '#';

export function periodBucket(ms: number, seconds: number, timezone: string): number {
  if (seconds < 86_400) {
    return Math.floor(ms / 1000 / seconds);
  }
  const parts = timeParts(ms, timezone);
  const day = Math.floor(Date.UTC(parts.year, parts.month - 1, parts.day) / 86_400_000);
  if (seconds % 2_592_000 === 0) {
    return Math.floor((parts.year * 12 + parts.month - 1) / (seconds / 2_592_000));
  }
  if (seconds % 604_800 === 0) {
    // Epoch day 0 was a Thursday; weeks start on Monday.
    return Math.floor((day + 3) / 7 / (seconds / 604_800));
  }

  return Math.floor(day / (seconds / 86_400));
}

const CURRENCY = /^[A-Z]{3,4}$/;
const STALE_MS = 7 * 86_400_000;

/** Close of the last source bar that opened before the chart bar closed. */
function closeBefore(data: Bars, barTime: number, barEnd: number): number {
  let low = 0;
  let high = data.t.length - 1;
  let found = -1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (data.t[middle]! < barEnd) {
      found = middle;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }

  return found < 0 || data.t[found]! < barTime - STALE_MS ? NA : data.c[found]!;
}

/**
 * request.currency_rate: the FROM to TO rate from the application's market data, via
 * the FROMTO pair or the inverse of TOFROM at the chart timeframe. Missing pairs give
 * na with one legend warning.
 */
function currencyRate(
  ctx: CallContext,
  from: string,
  to: string,
  ignoreInvalid: boolean,
) {
  const valid = (code: string) => CURRENCY.test(code) && code !== 'NONE';
  if (!valid(from) || !valid(to)) {
    if (ignoreInvalid) {
      return NA;
    }

    return ctx.rt.error(
      `request.currency_rate: invalid currency '${valid(from) ? to : from}'`,
    );
  }
  if (from === to) {
    return 1;
  }
  const { bars, bar, meta } = ctx.rt;
  const barTime = bars.t[bar]!;
  const barEnd = barTime + Math.max(1, meta.tfSeconds) * 1000;
  const direct = ctx.rt.dataset(`${from}${to}`);
  if (direct) {
    return closeBefore(direct, barTime, barEnd);
  }
  if (direct === undefined) {
    return NA;
  }
  const inverse = ctx.rt.dataset(`${to}${from}`);
  if (inverse) {
    const value = closeBefore(inverse, barTime, barEnd);

    return value > 0 ? 1 / value : NA;
  }
  if (inverse === null && !ignoreInvalid) {
    ctx.rt.warn(
      `currency_rate|${from}|${to}`,
      `request.currency_rate: no ${from}${to} or ${to}${from} data from this chart's data sources - its values are na`,
    );
  }

  return NA;
}

const modified = (modifier: string) =>
  fn('symbol', (ctx, [ticker]) => {
    const base =
      typeof ticker === 'string' ? ticker : (ctx.rt.meta.tickerid ?? ctx.rt.meta.ticker);

    return `${base.split(MODIFIER)[0]}${MODIFIER}${modifier}`;
  });

export const environmentLibrary: BuiltinTable = {
  // request.security / request.security_lower_tf are evaluated by the interpreter.
  'request.dividends': fn('ticker, field, gaps, lookahead', () => NA),
  'request.earnings': fn('ticker, field, gaps, lookahead', () => NA),
  'request.splits': fn('ticker, field, gaps, lookahead', () => NA),
  'request.financial': fn('symbol, financial_id, period, gaps', () => NA),
  'request.economic': fn('country_code, field, gaps', () => NA),
  'request.quandl': fn('ticker, gaps, index', () => NA),
  'request.currency_rate': fn(
    'from, to, ignore_invalid_currency',
    (ctx, [from, to, ignoreInvalid]) =>
      currencyRate(
        ctx,
        str(from).toUpperCase(),
        str(to).toUpperCase(),
        ignoreInvalid === true,
      ),
  ),
  'request.seed': fn(
    'source, symbol, expression, ignore_invalid_symbol, calc_bars_count',
    () => NA,
  ),
  'ticker.new': fn('prefix, ticker, session, adjustment', (_c, [prefix, ticker]) =>
    str(prefix) ? `${str(prefix)}:${str(ticker)}` : str(ticker),
  ),
  'ticker.modify': fn('tickerid, session, adjustment', (_c, [ticker]) => ticker ?? null),
  'ticker.standard': fn(
    'symbol',
    (ctx, [ticker]) =>
      (typeof ticker === 'string'
        ? ticker
        : (ctx.rt.meta.tickerid ?? ctx.rt.meta.ticker)
      ).split(MODIFIER)[0]!,
  ),
  'ticker.heikinashi': modified('ha'),
  'ticker.renko': fn('symbol', (_c, [ticker]) => ticker ?? null),
  'ticker.linebreak': fn('symbol', (_c, [ticker]) => ticker ?? null),
  'ticker.kagi': fn('symbol', (_c, [ticker]) => ticker ?? null),
  'ticker.pointfigure': fn('symbol', (_c, [ticker]) => ticker ?? null),
  'timeframe.in_seconds': fn('timeframe', (ctx, [timeframe]) =>
    timeframeSeconds(str(timeframe), ctx.rt.meta.tfSeconds),
  ),
  'timeframe.from_seconds': fn('seconds', (_c, [seconds]) =>
    timeframePeriod(num(seconds)),
  ),
  'timeframe.change': fn('timeframe', (ctx, [timeframe]) => {
    const { bars, bar, meta } = ctx.rt;
    if (bar === 0) {
      return false;
    }
    const seconds = timeframeSeconds(str(timeframe), meta.tfSeconds);
    const zone = meta.timezone ?? 'UTC';

    return (
      periodBucket(bars.t[bar]!, seconds, zone) !==
      periodBucket(bars.t[bar - 1]!, seconds, zone)
    );
  }),
  iff: fn('condition, then, _else', (_c, [condition, whenTrue, whenFalse]) =>
    truthy(condition) ? (whenTrue ?? NA) : (whenFalse ?? NA),
  ),
};

/** v4 global names: functions that moved under a namespace. */
export const V4_FUNCTIONS: Record<string, string> = {
  ...Object.fromEntries(
    Object.entries(V5_MOVED).filter(([, target]) => /^(ta|math)\./.test(target)),
  ),
  security: 'request.security',
  tostring: 'str.tostring',
  tickerid: 'ticker.new',
  tr: 'ta.tr',
  vwap: 'ta.vwap',
  heikinashi: 'ticker.heikinashi',
  renko: 'ticker.renko',
  linebreak: 'ticker.linebreak',
  kagi: 'ticker.kagi',
  pointfigure: 'ticker.pointfigure',
};

/** v4 global variables that moved under a namespace. */
export const V4_VARIABLES: Record<string, string> = {
  tr: 'ta.tr',
  obv: 'ta.obv',
  accdist: 'ta.accdist',
  vwap: 'ta.vwap',
  period: 'timeframe.period',
  interval: 'timeframe.multiplier',
  isintraday: 'timeframe.isintraday',
  isdaily: 'timeframe.isdaily',
  isweekly: 'timeframe.isweekly',
  ismonthly: 'timeframe.ismonthly',
  isdwm: 'timeframe.isdwm',
  ticker: 'syminfo.ticker',
  tickerid: 'syminfo.tickerid',
  n: 'bar_index',
};

/** Constants the renderer consumes by their short name: `plot.style_area` → `area`. */
const SHORT_NAMESPACES = new Set([
  'plot',
  'hline',
  'line',
  'label',
  'box',
  'shape',
  'location',
  'size',
  'position',
  'xloc',
  'yloc',
  'extend',
  'text',
  'font',
  'display',
  'currency',
  'order',
  'scale',
]);
/** Namespaces whose members stay qualified strings (`barmerge.gaps_on`…). */
const QUALIFIED_NAMESPACES = new Set([
  'format',
  'barmerge',
  'alert',
  'adjustment',
  'session',
  'dividends',
  'earnings',
  'splits',
  'settlement_as_close',
  'backadjustment',
  'input',
  'xloc',
]);

/** Value of an enumeration constant such as `shape.triangleup`; undefined otherwise. */
export function constantValue(name: string): string | undefined {
  const dot = name.indexOf('.');
  const namespace = name.slice(0, dot);
  if (dot < 0) {
    return undefined;
  }
  if (SHORT_NAMESPACES.has(namespace)) {
    return name
      .slice(dot + 1)
      .replace(/^(style_|linestyle_|align_|wrap_|format_|family_)/, '');
  }

  return QUALIFIED_NAMESPACES.has(namespace) ? name : undefined;
}
