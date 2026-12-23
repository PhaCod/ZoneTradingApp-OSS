import type { Candle } from '../../services/schemas.ts';
import { TF_INTERVAL_MS, type Timeframe } from './constants.ts';

/** Locate the session with M1 before requesting a small, real tick candle window. */
export async function loadReplayStartWindow(
  timeframe: Timeframe,
  range: { fromMs: number; toMs: number },
  fetchCandles: (
    timeframe: Timeframe,
    range: { fromMs: number; toMs: number },
  ) => Promise<Candle[]>,
): Promise<Candle[]> {
  if (!timeframe.endsWith('s')) {
    return fetchCandles(timeframe, range);
  }
  const minutes = await fetchCandles('1m', {
    ...range,
    fromMs: Math.floor(range.fromMs / 60_000) * 60_000,
  });
  const first = minutes.find(
    (bar) => (bar.time + 60) * 1_000 > range.fromMs && bar.time * 1_000 < range.toMs,
  );
  if (!first) {
    return [];
  }
  const fromMs = Math.max(range.fromMs, first.time * 1_000);

  return fetchCandles(timeframe, {
    fromMs,
    toMs: Math.min(range.toMs, fromMs + 400 * TF_INTERVAL_MS[timeframe]),
  });
}

export function randomReplayStart(times: number[], random = Math.random): number | null {
  const ordered = [...new Set(times)].sort((a, b) => a - b);
  // Leave at least one future candle available after the random starting bar.
  if (ordered.length < 2) {
    return null;
  }

  return ordered[
    Math.min(ordered.length - 2, Math.floor(random() * (ordered.length - 1)))
  ]!;
}

export function localReplayDate(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, '0');

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Find an actual candle at/after the chosen local date, including closed sessions. */
export async function resolveReplayDate({
  timestamp,
  timeframe,
  fetchRange,
  now = Date.now(),
}: {
  timestamp: number;
  timeframe: string;
  fetchRange: (range: { fromMs: number; toMs: number }) => Promise<Candle[]>;
  now?: number;
}): Promise<{ timestamp: number; candles: Candle[] }> {
  if (!Number.isFinite(timestamp) || timestamp > now) {
    throw new Error('Choose a valid date in the past.');
  }
  const interval = TF_INTERVAL_MS[timeframe as Timeframe] ?? 60_000;
  const windowMs = Math.max(32 * interval, 86_400_000);
  const end = Math.min(now, timestamp + Math.max(7 * 86_400_000, interval * 2));
  for (
    let fromMs = Math.floor(timestamp / interval) * interval;
    fromMs < end;
    fromMs += windowMs
  ) {
    const toMs = Math.min(end, fromMs + windowMs);
    const candles = (await fetchRange({ fromMs, toMs }))
      .filter((bar) => bar.time * 1_000 >= fromMs && bar.time * 1_000 < toMs)
      .sort((a, b) => a.time - b.time);
    const first = candles.find((bar) => bar.time * 1_000 >= timestamp);
    if (first) {
      return { timestamp: first.time * 1_000, candles };
    }
  }
  throw new Error('No candle history available from this date. Try another date.');
}

/** Sample broker history independently of the candles currently on screen. */
export async function resolveRandomReplayStart({
  timeframe,
  loadedStart,
  years,
  fetchRange,
  now = Date.now(),
  random = Math.random,
}: {
  timeframe: string;
  loadedStart: number;
  years: number;
  fetchRange: (range: { fromMs: number; toMs: number }) => Promise<Candle[]>;
  now?: number;
  random?: () => number;
}): Promise<{ timestamp: number; candles: Candle[] }> {
  const interval = TF_INTERVAL_MS[timeframe as Timeframe] ?? 60_000;
  const earliest = new Date(now);
  earliest.setFullYear(earliest.getFullYear() - Math.max(1, Math.min(10, years)));
  const from = earliest.getTime();
  let until = now - Math.max(7 * 86_400_000, interval * 2);
  // Prefer dates outside the loaded chart whenever the chosen range permits.
  if (loadedStart > from && loadedStart < until) {
    until = loadedStart - interval;
  }
  if (until <= from) {
    throw new Error('Choose a wider random history range.');
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    const target = Math.floor((from + random() * (until - from)) / interval) * interval;
    const toMs = Math.min(
      until + interval,
      target + Math.max(3 * 86_400_000, interval * 4),
    );
    const candles = (await fetchRange({ fromMs: target, toMs }))
      .filter((bar) => bar.time * 1_000 >= target && bar.time * 1_000 < toMs)
      .sort((a, b) => a.time - b.time);
    const timestamp = randomReplayStart(
      candles.map((bar) => bar.time * 1_000),
      random,
    );
    if (timestamp != null) {
      return { timestamp, candles };
    }
  }
  throw new Error('No broker history found in this random range. Try a shorter range.');
}
