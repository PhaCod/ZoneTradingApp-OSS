// ZoneTrading Pine runtime: `ta` library (independent implementation from the
// formulas published in the Pine Script reference manual).
import { fn, type BuiltinTable, type CallContext, type SourceHistory } from '../core.ts';
import { isNa, NA, num, Tuple, truthy, type PineValue } from '../values.ts';

/** Values pushed once per call, newest last. */
class Buf {
  readonly values: number[] = [];
  /** Full history of the source series, when the argument has one. */
  external: SourceHistory | null = null;

  push(value: number) {
    this.values.push(value);
    if (this.values.length > 10000) {
      this.values.splice(0, 5000);
    }
  }

  get(offset = 0): number {
    if (this.external) {
      return offset >= 0 && offset < this.external.size ? this.external.get(offset) : NA;
    }
    const index = this.values.length - 1 - offset;

    return index >= 0 ? this.values[index]! : NA;
  }

  /** The last `length` values, oldest first; null while fewer exist. */
  window(length: number): number[] | null {
    if (this.external) {
      if (length < 1 || this.external.size < length) {
        return null;
      }

      return Array.from({ length }, (_value, index) =>
        this.external!.get(length - 1 - index),
      );
    }
    if (length < 1 || this.values.length < length) {
      return null;
    }

    return this.values.slice(this.values.length - length);
  }
}

/**
 * Pine reads a series argument's own history (`high`, a variable), so a call made
 * only on some bars still sees every bar. Other expressions use per-call values.
 */
function feed(ctx: CallContext, value: number): Buf {
  const buf = ctx.state(() => new Buf());
  buf.external = ctx.history?.(0) ?? null;
  if (!buf.external) {
    buf.push(value);
  }

  return buf;
}

function feedPrice(ctx: CallContext, key: 'h' | 'l'): Buf {
  const buf = ctx.state(() => new Buf());
  const { bars, bar } = ctx.rt;
  buf.external = { size: bar + 1, get: (offset) => bars[key][bar - offset] ?? NA };

  return buf;
}

const len = (value: PineValue | undefined, fallback = NA) => {
  const n = num(value);

  return Number.isNaN(n) ? fallback : Math.trunc(n);
};

/** Highest/lowest value ignoring na; na when every value is na. */
function extreme(values: number[], highest: boolean): number {
  const valid = values.filter((value) => !Number.isNaN(value));
  if (!valid.length) {
    return NA;
  }

  return highest ? Math.max(...valid) : Math.min(...valid);
}

const sum = (values: number[]) => values.reduce((acc, value) => acc + value, 0);
const anyNa = (values: number[]) => values.some(Number.isNaN);

function smaOf(buf: Buf, length: number): number {
  const window = buf.window(length);

  return !window || anyNa(window) ? NA : sum(window) / length;
}

function wmaOf(buf: Buf, length: number): number {
  const window = buf.window(length);
  if (!window || anyNa(window)) {
    return NA;
  }
  let total = 0;
  let weights = 0;
  window.forEach((value, index) => {
    total += value * (index + 1);
    weights += index + 1;
  });

  return total / weights;
}

function stdevOf(buf: Buf, length: number, biased: boolean): number {
  const window = buf.window(length);
  if (!window || anyNa(window)) {
    return NA;
  }
  const mean = sum(window) / length;
  const squares = sum(window.map((value) => (value - mean) ** 2));

  return Math.sqrt(squares / (biased ? length : length - 1));
}

/** Exponential average seeded with the simple average of its first `length` values. */
class Smoothed {
  private readonly src = new Buf();
  private previous = NA;

  update(value: number, length: number, alpha: number): number {
    this.src.push(value);
    if (Number.isNaN(this.previous)) {
      this.previous = smaOf(this.src, length);
    } else if (!Number.isNaN(value)) {
      this.previous = alpha * value + (1 - alpha) * this.previous;
    }

    return this.previous;
  }
}

const ema = (state: Smoothed, value: number, length: number) =>
  state.update(value, length, 2 / (length + 1));
const rma = (state: Smoothed, value: number, length: number) =>
  state.update(value, length, 1 / length);

function trueRange(ctx: CallContext, handleNa: boolean, offset = 0): number {
  const { bars } = ctx.rt;
  const bar = ctx.rt.bar - offset;
  const high = bars.h[bar] ?? NA;
  const low = bars.l[bar] ?? NA;
  const previous = bar > 0 ? bars.c[bar - 1]! : NA;
  if (Number.isNaN(previous)) {
    return handleNa ? high - low : NA;
  }

  return Math.max(high - low, Math.abs(high - previous), Math.abs(low - previous));
}

const price = (ctx: CallContext, key: 'h' | 'l' | 'c' | 'v' | 'o') =>
  ctx.rt.bars[key][ctx.rt.bar] ?? NA;

/** Rolling single-source helper: pushes the value, then reduces the window. */
function rolling(
  reduce: (window: number[], buf: Buf, args: PineValue[]) => number,
  params = 'source, length',
) {
  return fn(params, (ctx, args) => {
    const buf = feed(ctx, num(args[0]));
    const window = buf.window(len(args[1]));

    return window ? reduce(window, buf, args) : NA;
  });
}

function extremeIndex(window: number[], highest: boolean): number {
  let best = 0;
  window.forEach((value, index) => {
    if (highest ? value >= window[best]! : value <= window[best]!) {
      best = index;
    }
  });

  return best;
}

function pivot(ctx: CallContext, args: PineValue[], highSide: boolean) {
  // ta.pivothigh(left, right) uses high; ta.pivothigh(source, left, right) otherwise.
  const explicit = args.length >= 3 && !isNa(args[2]);
  const left = len(explicit ? args[1]! : args[0]!);
  const right = len(explicit ? args[2]! : args[1]!);
  const buf = explicit ? feed(ctx, num(args[0])) : feedPrice(ctx, highSide ? 'h' : 'l');
  const window = buf.window(left + right + 1);
  if (!window) {
    return NA;
  }
  const center = window[left]!;
  if (Number.isNaN(center)) {
    return NA;
  }
  for (let index = 0; index < window.length; index++) {
    if (index === left) {
      continue;
    }
    const value = window[index]!;
    const beats = highSide ? center > value : center < value;
    const ties = highSide ? center >= value : center <= value;
    if (index < left ? !beats : !ties) {
      return NA;
    }
  }

  return center;
}

export const taLibrary: BuiltinTable = {
  'ta.sma': fn('source, length', (ctx, [source, length]) => {
    const buf = feed(ctx, num(source));

    return smaOf(buf, len(length));
  }),
  'ta.ema': fn('source, length', (ctx, [source, length]) =>
    ema(
      ctx.state(() => new Smoothed()),
      num(source),
      len(length),
    ),
  ),
  'ta.rma': fn('source, length', (ctx, [source, length]) =>
    rma(
      ctx.state(() => new Smoothed()),
      num(source),
      len(length),
    ),
  ),
  'ta.wma': fn('source, length', (ctx, [source, length]) => {
    const buf = feed(ctx, num(source));

    return wmaOf(buf, len(length));
  }),
  'ta.vwma': fn('source, length', (ctx, [source, length]) => {
    const state = ctx.state(() => ({ product: new Buf(), volume: new Buf() }));
    const volume = price(ctx, 'v');
    state.product.push(num(source) * volume);
    state.volume.push(volume);

    return smaOf(state.product, len(length)) / smaOf(state.volume, len(length));
  }),
  'ta.swma': fn('source', (ctx, [source]) => {
    const buf = feed(ctx, num(source));
    const window = buf.window(4);

    return window ? (window[0]! + 2 * window[1]! + 2 * window[2]! + window[3]!) / 6 : NA;
  }),
  'ta.hma': fn('source, length', (ctx, [source, length]) => {
    const n = len(length);
    const state = ctx.state(() => ({
      half: new Buf(),
      full: new Buf(),
      diff: new Buf(),
    }));
    state.half.push(num(source));
    state.full.push(num(source));
    state.diff.push(2 * wmaOf(state.half, Math.floor(n / 2)) - wmaOf(state.full, n));

    return wmaOf(state.diff, Math.floor(Math.sqrt(n)));
  }),
  'ta.alma': fn(
    'series, length, offset, sigma, floor',
    (ctx, [source, length, offset, sigma, floor]) => {
      const n = len(length);
      const buf = feed(ctx, num(source));
      const window = buf.window(n);
      if (!window || anyNa(window)) {
        return NA;
      }
      const m = truthy(floor ?? false)
        ? Math.floor(num(offset) * (n - 1))
        : num(offset) * (n - 1);
      const s = n / num(sigma);
      let total = 0;
      let norm = 0;
      window.forEach((value, index) => {
        const weight = Math.exp(-((index - m) ** 2) / (2 * s * s));
        total += value * weight;
        norm += weight;
      });

      return total / norm;
    },
  ),
  'ta.rsi': fn('source, length', (ctx, [source, length]) => {
    const state = ctx.state(() => ({
      previous: NA,
      up: new Smoothed(),
      down: new Smoothed(),
    }));
    const value = num(source);
    const change = value - state.previous;
    state.previous = value;
    const n = len(length);
    const up = rma(state.up, Math.max(change, 0), n);
    const down = rma(state.down, Math.max(-change, 0), n);
    if (Number.isNaN(up) || Number.isNaN(down)) {
      return NA;
    }

    return down === 0 ? 100 : up === 0 ? 0 : 100 - 100 / (1 + up / down);
  }),
  'ta.change': fn('source, length', (ctx, [source, length]) => {
    const buf = ctx.state(() => new Buf());
    const value = source;
    if (typeof value === 'boolean') {
      buf.push(value ? 1 : 0);

      return buf.get(0) !== buf.get(len(length, 1));
    }
    buf.external = ctx.history?.(0) ?? null;
    if (!buf.external) {
      buf.push(num(value));
    }

    return buf.get(0) - buf.get(len(length, 1));
  }),
  'ta.mom': fn('source, length', (ctx, [source, length]) => {
    const buf = feed(ctx, num(source));

    return buf.get(0) - buf.get(len(length));
  }),
  'ta.roc': fn('source, length', (ctx, [source, length]) => {
    const buf = feed(ctx, num(source));
    const past = buf.get(len(length));

    return (100 * (buf.get(0) - past)) / past;
  }),
  'ta.tr': fn('handle_na', (ctx, [handleNa]) =>
    trueRange(ctx, truthy(handleNa ?? false)),
  ),
  'ta.atr': fn('length', (ctx, [length]) =>
    rma(
      ctx.state(() => new Smoothed()),
      trueRange(ctx, true),
      len(length),
    ),
  ),
  'ta.highest': fn('source, length', (ctx, args) => {
    const single = args.length < 2 || isNa(args[1]);
    const buf = single ? feedPrice(ctx, 'h') : feed(ctx, num(args[0]));
    const window = buf.window(len(single ? args[0]! : args[1]!));

    return window ? extreme(window, true) : NA;
  }),
  'ta.lowest': fn('source, length', (ctx, args) => {
    const single = args.length < 2 || isNa(args[1]);
    const buf = single ? feedPrice(ctx, 'l') : feed(ctx, num(args[0]));
    const window = buf.window(len(single ? args[0]! : args[1]!));

    return window ? extreme(window, false) : NA;
  }),
  'ta.highestbars': fn('source, length', (ctx, args) => {
    const single = args.length < 2 || isNa(args[1]);
    const buf = single ? feedPrice(ctx, 'h') : feed(ctx, num(args[0]));
    const window = buf.window(len(single ? args[0]! : args[1]!));

    return window ? extremeIndex(window, true) - (window.length - 1) : NA;
  }),
  'ta.lowestbars': fn('source, length', (ctx, args) => {
    const single = args.length < 2 || isNa(args[1]);
    const buf = single ? feedPrice(ctx, 'l') : feed(ctx, num(args[0]));
    const window = buf.window(len(single ? args[0]! : args[1]!));

    return window ? extremeIndex(window, false) - (window.length - 1) : NA;
  }),
  'ta.stdev': rolling(
    (window, buf, args) =>
      stdevOf(buf, window.length, args[2] === undefined || truthy(args[2])),
    'source, length, biased',
  ),
  'ta.variance': rolling((window, buf, args) => {
    const deviation = stdevOf(
      buf,
      window.length,
      args[2] === undefined || truthy(args[2]),
    );

    return deviation * deviation;
  }, 'source, length, biased'),
  'ta.dev': rolling((window) => {
    if (anyNa(window)) {
      return NA;
    }
    const mean = sum(window) / window.length;

    return sum(window.map((value) => Math.abs(value - mean))) / window.length;
  }),
  'ta.median': rolling((window) => {
    const sorted = window.filter((value) => !Number.isNaN(value)).sort((a, b) => a - b);
    if (!sorted.length) {
      return NA;
    }
    const middle = Math.floor(sorted.length / 2);

    return sorted.length % 2
      ? sorted[middle]!
      : (sorted[middle - 1]! + sorted[middle]!) / 2;
  }),
  'ta.range': rolling((window) => Math.max(...window) - Math.min(...window)),
  'ta.percentrank': fn('source, length', (ctx, [source, length]) => {
    // Share of the previous `length` values that are <= the current one.
    const window = feed(ctx, num(source)).window(len(length) + 1);
    const current = window?.at(-1) ?? NA;
    if (!window || Number.isNaN(current)) {
      return NA;
    }
    const previous = window.slice(0, -1);

    return (100 * previous.filter((value) => value <= current).length) / previous.length;
  }),
  'ta.linreg': fn('source, length, offset', (ctx, [source, length, offset]) => {
    const buf = feed(ctx, num(source));
    const n = len(length);
    const window = buf.window(n);
    if (!window || anyNa(window)) {
      return NA;
    }
    const meanX = (n - 1) / 2;
    const meanY = sum(window) / n;
    let covariance = 0;
    let varianceX = 0;
    window.forEach((value, index) => {
      covariance += (index - meanX) * (value - meanY);
      varianceX += (index - meanX) ** 2;
    });
    const slope = covariance / varianceX;
    const intercept = meanY - slope * meanX;

    return intercept + slope * (n - 1 - len(offset, 0));
  }),
  'ta.cci': fn('source, length', (ctx, [source, length]) => {
    const buf = feed(ctx, num(source));
    const window = buf.window(len(length));
    if (!window || anyNa(window)) {
      return NA;
    }
    const mean = sum(window) / window.length;
    const deviation = sum(window.map((value) => Math.abs(value - mean))) / window.length;

    return (window.at(-1)! - mean) / (0.015 * deviation);
  }),
  'ta.mfi': fn('series, length', (ctx, [source, length]) => {
    const state = ctx.state(() => ({ previous: NA, up: new Buf(), down: new Buf() }));
    const value = num(source);
    const change = value - state.previous;
    state.previous = value;
    const volume = price(ctx, 'v');
    state.up.push(change <= 0 || Number.isNaN(change) ? 0 : volume * value);
    state.down.push(change >= 0 || Number.isNaN(change) ? 0 : volume * value);
    const up = state.up.window(len(length));
    const down = state.down.window(len(length));
    if (!up || !down) {
      return NA;
    }

    return 100 - 100 / (1 + sum(up) / sum(down));
  }),
  'ta.cmo': fn('series, length', (ctx, [source, length]) => {
    const state = ctx.state(() => ({ previous: NA, up: new Buf(), down: new Buf() }));
    const value = num(source);
    const change = value - state.previous;
    state.previous = value;
    state.up.push(change >= 0 ? change : 0);
    state.down.push(change >= 0 ? 0 : -change);
    const up = state.up.window(len(length));
    const down = state.down.window(len(length));
    if (!up || !down || anyNa(up)) {
      return NA;
    }

    return (100 * (sum(up) - sum(down))) / (sum(up) + sum(down));
  }),
  'ta.wpr': fn('length', (ctx, [length]) => {
    const state = ctx.state(() => ({ high: new Buf(), low: new Buf() }));
    state.high.push(price(ctx, 'h'));
    state.low.push(price(ctx, 'l'));
    const highs = state.high.window(len(length));
    const lows = state.low.window(len(length));
    if (!highs || !lows) {
      return NA;
    }
    const highest = extreme(highs, true);
    const lowest = extreme(lows, false);

    return (100 * (price(ctx, 'c') - highest)) / (highest - lowest);
  }),
  'ta.stoch': fn('source, high, low, length', (ctx, [source, high, low, length]) => {
    const state = ctx.state(() => ({ high: new Buf(), low: new Buf() }));
    state.high.push(num(high));
    state.low.push(num(low));
    const highs = state.high.window(len(length));
    const lows = state.low.window(len(length));
    if (!highs || !lows) {
      return NA;
    }
    const highest = extreme(highs, true);
    const lowest = extreme(lows, false);

    return (100 * (num(source) - lowest)) / (highest - lowest);
  }),
  'ta.cog': fn('source, length', (ctx, [source, length]) => {
    const buf = feed(ctx, num(source));
    const window = buf.window(len(length));
    if (!window) {
      return NA;
    }
    const reversed = [...window].reverse();
    const total = sum(reversed);
    let weighted = 0;
    reversed.forEach((value, index) => {
      weighted += value * (index + 1);
    });

    return -weighted / total;
  }),
  'ta.correlation': fn('source1, source2, length', (ctx, [a, b, length]) => {
    const state = ctx.state(() => ({ a: new Buf(), b: new Buf() }));
    state.a.push(num(a));
    state.b.push(num(b));
    const x = state.a.window(len(length));
    const y = state.b.window(len(length));
    if (!x || !y || anyNa(x) || anyNa(y)) {
      return NA;
    }
    const meanX = sum(x) / x.length;
    const meanY = sum(y) / y.length;
    let covariance = 0;
    let varianceX = 0;
    let varianceY = 0;
    x.forEach((value, index) => {
      covariance += (value - meanX) * (y[index]! - meanY);
      varianceX += (value - meanX) ** 2;
      varianceY += (y[index]! - meanY) ** 2;
    });

    return covariance / Math.sqrt(varianceX * varianceY);
  }),
  'ta.cum': fn('source', (ctx, [source]) => {
    const state = ctx.state(() => ({ total: 0 }));
    const value = num(source);
    if (!Number.isNaN(value)) {
      state.total += value;
    }

    return state.total;
  }),
  'ta.max': fn('source', (ctx, [source]) => {
    const state = ctx.state(() => ({ value: NA }));
    const value = num(source);
    if (!Number.isNaN(value) && !(value <= state.value)) {
      state.value = value;
    }

    return state.value;
  }),
  'ta.min': fn('source', (ctx, [source]) => {
    const state = ctx.state(() => ({ value: NA }));
    const value = num(source);
    if (!Number.isNaN(value) && !(value >= state.value)) {
      state.value = value;
    }

    return state.value;
  }),
  'ta.crossover': fn('source1, source2', (ctx, [a, b]) => {
    const state = ctx.state(() => ({ a: NA, b: NA }));
    const result = num(a) > num(b) && state.a <= state.b;
    state.a = num(a);
    state.b = num(b);

    return result;
  }),
  'ta.crossunder': fn('source1, source2', (ctx, [a, b]) => {
    const state = ctx.state(() => ({ a: NA, b: NA }));
    const result = num(a) < num(b) && state.a >= state.b;
    state.a = num(a);
    state.b = num(b);

    return result;
  }),
  'ta.cross': fn('source1, source2', (ctx, [a, b]) => {
    const state = ctx.state(() => ({ a: NA, b: NA }));
    const now = num(a) - num(b);
    const before = state.a - state.b;
    state.a = num(a);
    state.b = num(b);

    return (now > 0 && before <= 0) || (now < 0 && before >= 0);
  }),
  'ta.rising': fn('source, length', (ctx, [source, length]) => {
    const buf = feed(ctx, num(source));
    const window = buf.window(len(length) + 1);

    return !!window && window.slice(0, -1).every((value) => window.at(-1)! > value);
  }),
  'ta.falling': fn('source, length', (ctx, [source, length]) => {
    const buf = feed(ctx, num(source));
    const window = buf.window(len(length) + 1);

    return !!window && window.slice(0, -1).every((value) => window.at(-1)! < value);
  }),
  'ta.barssince': fn('condition', (ctx, [condition]) => {
    const state = ctx.state(() => ({ since: NA }));
    if (truthy(condition)) {
      state.since = 0;
    } else if (!Number.isNaN(state.since)) {
      state.since += 1;
    }

    return state.since;
  }),
  'ta.valuewhen': fn(
    'condition, source, occurrence',
    (ctx, [condition, source, occurrence]) => {
      const state = ctx.state(() => ({ values: [] as PineValue[] }));
      if (truthy(condition)) {
        state.values.push(source ?? NA);
        if (state.values.length > 5000) {
          state.values.shift();
        }
      }
      const index = state.values.length - 1 - len(occurrence, 0);

      return index >= 0 ? state.values[index]! : typeof source === 'number' ? NA : null;
    },
  ),
  'ta.pivothigh': fn('source, leftbars, rightbars', (ctx, args) =>
    pivot(ctx, args, true),
  ),
  'ta.pivotlow': fn('source, leftbars, rightbars', (ctx, args) =>
    pivot(ctx, args, false),
  ),
  'ta.macd': fn(
    'source, fastlen, slowlen, siglen',
    (ctx, [source, fast, slow, signal]) => {
      const state = ctx.state(() => ({
        fast: new Smoothed(),
        slow: new Smoothed(),
        signal: new Smoothed(),
      }));
      const value = num(source);
      const macd = ema(state.fast, value, len(fast)) - ema(state.slow, value, len(slow));
      const line = ema(state.signal, macd, len(signal));

      return new Tuple([macd, line, macd - line]);
    },
  ),
  'ta.bb': fn('series, length, mult', (ctx, [source, length, mult]) => {
    const buf = feed(ctx, num(source));
    const basis = smaOf(buf, len(length));
    const deviation = num(mult) * stdevOf(buf, len(length), true);

    return new Tuple([basis, basis + deviation, basis - deviation]);
  }),
  'ta.bbw': fn('series, length, mult', (ctx, [source, length, mult]) => {
    const buf = feed(ctx, num(source));
    const basis = smaOf(buf, len(length));
    const deviation = num(mult) * stdevOf(buf, len(length), true);

    return ((basis + deviation - (basis - deviation)) / basis) * 100;
  }),
  'ta.kc': fn(
    'series, length, mult, useTrueRange',
    (ctx, [source, length, mult, useTrueRange]) => {
      const state = ctx.state(() => ({ basis: new Smoothed(), range: new Smoothed() }));
      const n = len(length);
      const basis = ema(state.basis, num(source), n);
      const span =
        useTrueRange === undefined || truthy(useTrueRange)
          ? trueRange(ctx, false)
          : price(ctx, 'h') - price(ctx, 'l');
      const range = ema(state.range, span, n);

      return new Tuple([basis, basis + range * num(mult), basis - range * num(mult)]);
    },
  ),
  'ta.kcw': fn(
    'series, length, mult, useTrueRange',
    (ctx, [source, length, mult, useTrueRange]) => {
      const state = ctx.state(() => ({ basis: new Smoothed(), range: new Smoothed() }));
      const n = len(length);
      const basis = ema(state.basis, num(source), n);
      const span =
        useTrueRange === undefined || truthy(useTrueRange)
          ? trueRange(ctx, false)
          : price(ctx, 'h') - price(ctx, 'l');
      const range = ema(state.range, span, n) * num(mult);

      return (2 * range) / basis;
    },
  ),
  'ta.dmi': fn('diLength, adxSmoothing', (ctx, [diLength, adxSmoothing]) => {
    const state = ctx.state(() => ({
      tr: new Smoothed(),
      plus: new Smoothed(),
      minus: new Smoothed(),
      adx: new Smoothed(),
    }));
    const { bars, bar } = ctx.rt;
    const up = bar > 0 ? bars.h[bar]! - bars.h[bar - 1]! : NA;
    const down = bar > 0 ? bars.l[bar - 1]! - bars.l[bar]! : NA;
    const plusDm = Number.isNaN(up) ? NA : up > down && up > 0 ? up : 0;
    const minusDm = Number.isNaN(down) ? NA : down > up && down > 0 ? down : 0;
    const n = len(diLength);
    const range = rma(state.tr, trueRange(ctx, false), n);
    const plus = (100 * rma(state.plus, plusDm, n)) / range;
    const minus = (100 * rma(state.minus, minusDm, n)) / range;
    const total = plus + minus;
    const adx =
      100 *
      rma(
        state.adx,
        Math.abs(plus - minus) / (total === 0 ? 1 : total),
        len(adxSmoothing),
      );

    return new Tuple([plus, minus, adx]);
  }),
  'ta.supertrend': fn('factor, atrPeriod', (ctx, [factor, atrPeriod]) => {
    const state = ctx.state(() => ({
      atr: new Smoothed(),
      upper: NA,
      lower: NA,
      trend: NA,
      direction: NA,
      close: NA,
    }));
    const atr = rma(state.atr, trueRange(ctx, true), len(atrPeriod));
    const close = price(ctx, 'c');
    const mid = (price(ctx, 'h') + price(ctx, 'l')) / 2;
    let upper = mid + num(factor) * atr;
    let lower = mid - num(factor) * atr;
    const previousClose = state.close;
    if (!Number.isNaN(state.lower)) {
      lower = lower > state.lower || previousClose < state.lower ? lower : state.lower;
    }
    if (!Number.isNaN(state.upper)) {
      upper = upper < state.upper || previousClose > state.upper ? upper : state.upper;
    }
    let direction: number;
    if (Number.isNaN(atr) || Number.isNaN(state.trend)) {
      direction = 1;
    } else if (state.trend === state.upper) {
      direction = close > upper ? -1 : 1;
    } else {
      direction = close < lower ? 1 : -1;
    }
    const trend = direction === -1 ? lower : upper;
    Object.assign(state, {
      upper,
      lower,
      trend: Number.isNaN(atr) ? NA : trend,
      direction,
      close,
    });

    return new Tuple([
      Number.isNaN(atr) ? NA : trend,
      Number.isNaN(atr) ? NA : direction,
    ]);
  }),
  'ta.sar': fn('start, inc, max', (ctx, [start, increment, maximum]) => {
    const state = ctx.state(() => ({
      sar: NA,
      ep: NA,
      af: 0,
      long: true,
      started: false,
    }));
    const { bars, bar } = ctx.rt;
    const high = bars.h[bar]!;
    const low = bars.l[bar]!;
    if (bar === 0) {
      return NA;
    }
    if (!state.started) {
      state.started = true;
      state.long = bars.c[bar]! > bars.c[bar - 1]!;
      state.sar = state.long ? bars.l[bar - 1]! : bars.h[bar - 1]!;
      state.ep = state.long ? high : low;
      state.af = num(start);

      return state.sar;
    }
    let sar = state.sar + state.af * (state.ep - state.sar);
    if (state.long) {
      sar = Math.min(sar, bars.l[bar - 1]!, bars.l[Math.max(0, bar - 2)]!);
      if (low < sar) {
        state.long = false;
        sar = state.ep;
        state.ep = low;
        state.af = num(start);
      } else if (high > state.ep) {
        state.ep = high;
        state.af = Math.min(num(maximum), state.af + num(increment));
      }
    } else {
      sar = Math.max(sar, bars.h[bar - 1]!, bars.h[Math.max(0, bar - 2)]!);
      if (high > sar) {
        state.long = true;
        sar = state.ep;
        state.ep = high;
        state.af = num(start);
      } else if (low < state.ep) {
        state.ep = low;
        state.af = Math.min(num(maximum), state.af + num(increment));
      }
    }
    state.sar = sar;

    return sar;
  }),
  'ta.tsi': fn(
    'source, short_length, long_length',
    (ctx, [source, shortLength, longLength]) => {
      const state = ctx.state(() => ({
        previous: NA,
        a1: new Smoothed(),
        a2: new Smoothed(),
        b1: new Smoothed(),
        b2: new Smoothed(),
      }));
      const value = num(source);
      const change = value - state.previous;
      state.previous = value;
      const numerator = ema(
        state.a2,
        ema(state.a1, change, len(longLength)),
        len(shortLength),
      );
      const denominator = ema(
        state.b2,
        ema(state.b1, Math.abs(change), len(longLength)),
        len(shortLength),
      );

      return numerator / denominator;
    },
  ),
  'ta.vwap': fn('source, anchor, stdev_mult', (ctx, [source, anchor, mult]) => {
    const state = ctx.state(() => ({ day: NA, volume: 0, product: 0, squares: 0 }));
    const { bars, bar } = ctx.rt;
    const day = Math.floor(bars.t[bar]! / 86_400_000);
    // Without an anchor the average restarts every session (UTC day).
    const reset = anchor === undefined ? day !== state.day : bar === 0 || truthy(anchor);
    if (reset) {
      Object.assign(state, { day, volume: 0, product: 0, squares: 0 });
    }
    const value = num(source);
    const volume = bars.v[bar]!;
    if (!Number.isNaN(value) && !Number.isNaN(volume)) {
      state.volume += volume;
      state.product += value * volume;
      state.squares += value * value * volume;
    }
    const vwap = state.volume ? state.product / state.volume : NA;
    if (mult === undefined) {
      return vwap;
    }
    const deviation = Math.sqrt(Math.max(0, state.squares / state.volume - vwap * vwap));
    const width = num(mult) * deviation;

    return new Tuple([vwap, vwap + width, vwap - width]);
  }),
  'ta.mode': rolling((window) => {
    const counts = new Map<number, number>();
    for (const value of window) {
      if (!Number.isNaN(value)) {
        counts.set(value, (counts.get(value) ?? 0) + 1);
      }
    }
    let best = NA;
    let count = 0;
    for (const [value, seen] of counts) {
      if (seen > count || (seen === count && value < best)) {
        best = value;
        count = seen;
      }
    }

    return best;
  }),
  'ta.percentile_nearest_rank': rolling((window, _buf, args) => {
    const sorted = window.filter((value) => !Number.isNaN(value)).sort((a, b) => a - b);
    const rank = Math.ceil((num(args[2]) / 100) * sorted.length);

    return sorted[Math.max(0, rank - 1)] ?? NA;
  }, 'source, length, percentage'),
  'ta.percentile_linear_interpolation': rolling((window, _buf, args) => {
    const sorted = window.filter((value) => !Number.isNaN(value)).sort((a, b) => a - b);
    if (!sorted.length) {
      return NA;
    }
    const position = (num(args[2]) / 100) * (sorted.length - 1);
    const lower = Math.floor(position);
    const upper = Math.ceil(position);

    return sorted[lower]! + (sorted[upper]! - sorted[lower]!) * (position - lower);
  }, 'source, length, percentage'),
};

/** Negative/positive volume index: moves only on bars whose volume fell/rose. */
function volumeIndex(ctx: CallContext, positive: boolean) {
  const state = ctx.state(() => ({ value: 1 }));
  const { bars, bar } = ctx.rt;
  if (bar > 0) {
    const rose = bars.v[bar]! > bars.v[bar - 1]!;
    const fell = bars.v[bar]! < bars.v[bar - 1]!;
    if (positive ? rose : fell) {
      state.value += ((bars.c[bar]! - bars.c[bar - 1]!) / bars.c[bar - 1]!) * state.value;
    }
  }

  return state.value;
}

/** Series variables of the `ta` namespace (ta.tr, ta.obvâ€¦), computed per bar. */
export function taVariables(): Record<string, (ctx: CallContext) => PineValue> {
  return {
    'ta.tr': (ctx) => trueRange(ctx, false),
    'ta.obv': (ctx) => {
      const state = ctx.state(() => ({ total: 0 }));
      const { bars, bar } = ctx.rt;
      if (bar > 0) {
        state.total += Math.sign(bars.c[bar]! - bars.c[bar - 1]!) * bars.v[bar]!;
      }

      return state.total;
    },
    'ta.accdist': (ctx) => {
      const state = ctx.state(() => ({ total: 0 }));
      const { bars, bar } = ctx.rt;
      const range = bars.h[bar]! - bars.l[bar]!;
      const mfm =
        range === 0 ? 0 : (2 * bars.c[bar]! - bars.l[bar]! - bars.h[bar]!) / range;
      state.total += mfm * bars.v[bar]!;

      return state.total;
    },
    'ta.pvt': (ctx) => {
      const state = ctx.state(() => ({ total: 0 }));
      const { bars, bar } = ctx.rt;
      if (bar > 0) {
        state.total +=
          ((bars.c[bar]! - bars.c[bar - 1]!) / bars.c[bar - 1]!) * bars.v[bar]!;
      }

      return state.total;
    },
    'ta.iii': (ctx) => {
      const { bars, bar } = ctx.rt;

      return (
        (2 * bars.c[bar]! - bars.h[bar]! - bars.l[bar]!) /
        ((bars.h[bar]! - bars.l[bar]!) * bars.v[bar]!)
      );
    },
    'ta.nvi': (ctx) => volumeIndex(ctx, false),
    'ta.pvi': (ctx) => volumeIndex(ctx, true),
    'ta.wad': (ctx) => {
      const state = ctx.state(() => ({ total: 0 }));
      const { bars, bar } = ctx.rt;
      if (bar > 0) {
        const close = bars.c[bar]!;
        const previous = bars.c[bar - 1]!;
        const trueHigh = Math.max(bars.h[bar]!, previous);
        const trueLow = Math.min(bars.l[bar]!, previous);
        state.total +=
          close > previous ? close - trueLow : close < previous ? close - trueHigh : 0;
      }

      return state.total;
    },
    'ta.wvad': (ctx) => {
      const { bars, bar } = ctx.rt;

      return (
        ((bars.c[bar]! - bars.o[bar]!) / (bars.h[bar]! - bars.l[bar]!)) * bars.v[bar]!
      );
    },
    'ta.vwap': (ctx) =>
      taLibrary['ta.vwap']!.call(ctx, [
        (ctx.rt.bars.h[ctx.rt.bar]! +
          ctx.rt.bars.l[ctx.rt.bar]! +
          ctx.rt.bars.c[ctx.rt.bar]!) /
          3,
      ]),
  };
}
