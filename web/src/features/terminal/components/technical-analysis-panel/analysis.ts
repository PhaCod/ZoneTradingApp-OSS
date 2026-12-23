export type AnalysisCandle = {
  time: number | string;
  open: number;
  high: number;
  low: number;
  close: number;
};
export type Signal = 'Buy' | 'Neutral' | 'Sell';
export type Reading = {
  name: string;
  value: number | null;
  signal: Signal | null;
  digits?: number;
};

const compare = (a: number, b: number): Signal =>
  a > b ? 'Buy' : a < b ? 'Sell' : 'Neutral';
const average = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
const tail = <T>(values: T[], n: number) => values.slice(-n);

function ema(values: number[], period: number): number[] {
  if (values.length < period) {
    return [];
  }
  const result = [average(values.slice(0, period))];
  const alpha = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    result.push(
      result[result.length - 1]! + alpha * (values[i]! - result[result.length - 1]!),
    );
  }

  return result;
}

function rsi(values: number[], period = 14): number | null {
  if (values.length <= period) {
    return null;
  }
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const change = values[i]! - values[i - 1]!;
    gain += Math.max(0, change);
    loss += Math.max(0, -change);
  }
  gain /= period;
  loss /= period;
  for (let i = period + 1; i < values.length; i++) {
    const change = values[i]! - values[i - 1]!;
    gain = (gain * (period - 1) + Math.max(0, change)) / period;
    loss = (loss * (period - 1) + Math.max(0, -change)) / period;
  }

  return loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss);
}

function normalize(candles: readonly AnalysisCandle[]) {
  const byTime = new Map<number, AnalysisCandle>();
  for (const bar of candles) {
    const time = Number(bar.time);
    if (
      Number.isFinite(time) &&
      [bar.open, bar.high, bar.low, bar.close].every(Number.isFinite) &&
      bar.high >= bar.low
    ) {
      byTime.set(time, bar);
    }
  }

  return [...byTime.values()].sort((a, b) => Number(a.time) - Number(b.time)).slice(-500);
}

function reading(
  name: string,
  value: number | null,
  signal: Signal | null,
  digits?: number,
): Reading {
  return value === null || !Number.isFinite(value)
    ? { name, value: null, signal: null, digits }
    : { name, value, signal, digits };
}

export function summarize(rows: readonly Reading[]) {
  let buy = 0;
  let sell = 0;
  let neutral = 0;
  for (const row of rows) {
    if (row.signal === 'Buy') {
      buy++;
    } else if (row.signal === 'Sell') {
      sell++;
    } else if (row.signal === 'Neutral') {
      neutral++;
    }
  }
  const total = buy + sell + neutral;
  const score = total ? (buy - sell) / total : 0;
  const label = !total
    ? 'No data'
    : score >= 0.6
      ? 'Strong Buy'
      : score > 0.1
        ? 'Buy'
        : score <= -0.6
          ? 'Strong Sell'
          : score < -0.1
            ? 'Sell'
            : 'Neutral';

  return { buy, sell, neutral, total, score, label };
}
export function calculateAnalysis(input: readonly AnalysisCandle[]) {
  const bars = normalize(input);
  const closes = bars.map((b) => b.close);
  const last = closes[closes.length - 1];
  const oscillators: Reading[] = [];
  const averages: Reading[] = [];
  const r = rsi(closes);
  // Contrarian threshold rule, not a TradingView recommendation.
  oscillators.push(
    reading(
      'RSI (14)',
      r,
      r === null ? null : r < 30 ? 'Buy' : r > 70 ? 'Sell' : 'Neutral',
      2,
    ),
  );
  const fast = ema(closes, 12);
  const slow = ema(closes, 26);
  const macd = slow.map((v, i) => fast[i + 14]! - v);
  const signal = ema(macd, 9);
  const m = macd[macd.length - 1];
  const s = signal[signal.length - 1];
  oscillators.push(
    reading(
      'MACD (12, 26, 9)',
      m ?? null,
      m === undefined || s === undefined ? null : compare(m, s),
    ),
  );
  const k: number[] = [];
  for (let i = 13; i < bars.length; i++) {
    const window = bars.slice(i - 13, i + 1);
    const low = Math.min(...window.map((b) => b.low));
    const high = Math.max(...window.map((b) => b.high));
    k.push(high === low ? 50 : (100 * (bars[i]!.close - low)) / (high - low));
  }
  const kv = k[k.length - 1];
  oscillators.push(
    reading(
      'Stochastic (14, 3)',
      kv ?? null,
      kv === undefined || k.length < 3 ? null : compare(kv, average(tail(k, 3))),
      2,
    ),
  );
  const typical = tail(bars, 20).map((b) => (b.high + b.low + b.close) / 3);
  const mean = typical.length === 20 ? average(typical) : null;
  const dev = mean === null ? null : average(typical.map((v) => Math.abs(v - mean)));
  const cci =
    mean === null || dev === null
      ? null
      : dev === 0
        ? 0
        : (typical[typical.length - 1]! - mean) / (0.015 * dev);
  oscillators.push(
    reading(
      'CCI (20)',
      cci,
      cci === null ? null : cci < -100 ? 'Buy' : cci > 100 ? 'Sell' : 'Neutral',
      2,
    ),
  );
  const momentum = closes.length > 10 ? last! - closes[closes.length - 11]! : null;
  oscillators.push(
    reading('Momentum (10)', momentum, momentum === null ? null : compare(momentum, 0)),
  );
  for (const period of [10, 20, 50, 100, 200]) {
    const sma = closes.length >= period ? average(tail(closes, period)) : null;
    const sequence = ema(closes, period);
    const exp = sequence[sequence.length - 1] ?? null;
    averages.push(
      reading(
        `SMA (${period})`,
        sma,
        sma === null || last === undefined ? null : compare(last, sma),
      ),
    );
    averages.push(
      reading(
        `EMA (${period})`,
        exp,
        exp === null || last === undefined ? null : compare(last, exp),
      ),
    );
  }

  return {
    oscillators,
    averages,
    summary: summarize([...oscillators, ...averages]),
    count: bars.length,
    lastTime: bars.length ? Number(bars[bars.length - 1]!.time) : null,
  };
}
