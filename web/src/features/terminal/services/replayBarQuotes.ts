import type { QueryClient } from '@tanstack/react-query';
import { api } from './api.ts';
import type { Candle } from './schemas.ts';
import type { ReplayTick } from './replay.ts';

/**
 * Brokers keep tick history for a limited time (e.g. only recent months), while
 * M1 bars go back years. Before a symbol's tick history starts, replay executes
 * against real M1 bars using the MT5 Strategy Tester "1 minute OHLC" path:
 * open, then the nearer extreme, the other extreme and close. These quotes carry
 * `fromBar` so the ticket can say fills are candle based (no historical spread).
 */
const BLOCK_MINUTES = 1_000;
const BLOCK_MS = BLOCK_MINUTES * 60_000;
/** Longer than any weekend/holiday closure: a later first tick means a gap. */
const TICK_GAP_MS = 5 * 86_400_000;
const LOOKBACK_MS = 7 * 86_400_000;
const OFFSETS = [0, 15_000, 30_000, 59_999] as const;

type Gap = { from: number; to: number };
const gaps = new WeakMap<QueryClient, Map<string, Gap[]>>();

function gapsFor(client: QueryClient, symbol: string): Gap[] {
  let bySymbol = gaps.get(client);
  if (!bySymbol) {
    bySymbol = new Map();
    gaps.set(client, bySymbol);
  }
  let list = bySymbol.get(symbol);
  if (!list) {
    list = [];
    bySymbol.set(symbol, list);
  }

  return list;
}

/** The four "1 minute OHLC" quotes of one bar, with zero spread. */
export function barQuotes(bar: Candle): ReplayTick[] {
  const minute = bar.time * 1_000;
  const path =
    bar.close >= bar.open
      ? [bar.open, bar.low, bar.high, bar.close]
      : [bar.open, bar.high, bar.low, bar.close];

  return path.map((price, index) => ({
    timeMs: minute + OFFSETS[index]!,
    sequence: index,
    bid: price,
    ask: price,
    last: price,
    volume: 0,
    fromBar: true,
  }));
}

/** Whether `at` is inside a tick gap this session already found (no request). */
export function knownTickGap(client: QueryClient, symbol: string, at: number): boolean {
  return gapsFor(client, symbol).some((gap) => at >= gap.from && at < gap.to);
}

/** Whether `at` lies before the broker's tick history for `symbol`. */
export async function beforeTickHistory(
  client: QueryClient,
  symbol: string,
  at: number,
): Promise<boolean> {
  if (knownTickGap(client, symbol, at)) {
    return true;
  }
  const probe = Math.floor(at / 60_000) * 60_000;
  const now = Date.now();
  if (probe >= now) {
    return false;
  }
  const first = await client.fetchQuery({
    queryKey: ['replay-first-tick', symbol, probe],
    queryFn: () => api.getAdjacentReplayTick(symbol, probe, 1, probe, now),
    staleTime: 60_000,
  });
  const to = first?.timeMs ?? now;
  if (to - probe <= TICK_GAP_MS) {
    return false;
  }
  gapsFor(client, symbol).push({ from: probe, to });

  return at < to;
}

function blockBars(client: QueryClient, symbol: string, block: number) {
  return client.ensureQueryData({
    queryKey: ['replay-bar-quotes', symbol, block],
    queryFn: () =>
      api.getCandles(symbol, '1m', BLOCK_MINUTES, {
        fromMs: block,
        toMs: block + BLOCK_MS,
      }),
    staleTime: Infinity,
    gcTime: 10 * 60_000,
  });
}

const blockOf = (time: number) => Math.floor(time / BLOCK_MS) * BLOCK_MS;

/** Bar quotes of one minute (empty when the market had no bar). */
export async function minuteBarQuotes(
  client: QueryClient,
  symbol: string,
  minute: number,
): Promise<ReplayTick[]> {
  const bars = await blockBars(client, symbol, blockOf(minute));
  const bar = bars.find((item) => item.time * 1_000 === minute);

  return bar ? barQuotes(bar) : [];
}

/** First bar minute after `after` and at or before `until`, if any. */
export async function nextBarMinute(
  client: QueryClient,
  symbol: string,
  after: number,
  until: number,
): Promise<number | null> {
  for (let block = blockOf(after); block <= until; block += BLOCK_MS) {
    const bars = await blockBars(client, symbol, block);
    const next = bars.find(
      (bar) => bar.time * 1_000 > after && bar.time * 1_000 <= until,
    );
    if (next) {
      return next.time * 1_000;
    }
  }

  return null;
}

/** The latest bar quote visible at `at`, looking back over closed sessions. */
export async function barQuoteAt(
  client: QueryClient,
  symbol: string,
  at: number,
): Promise<ReplayTick | undefined> {
  for (let block = blockOf(at); block >= at - LOOKBACK_MS; block -= BLOCK_MS) {
    const bars = await blockBars(client, symbol, block);
    for (let index = bars.length - 1; index >= 0; index -= 1) {
      const quote = barQuotes(bars[index]!)
        .filter((item) => item.timeMs <= at)
        .at(-1);
      if (quote) {
        return quote;
      }
    }
  }

  return undefined;
}
