import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Candle } from '../../src/shared/types/market.ts';
export const CAPTURE_TIMEFRAMES = [
  '1s',
  '5s',
  '15s',
  '30s',
  '1m',
  '5m',
  '15m',
  '30m',
  '1h',
  '4h',
  '1d',
  '1w',
];
import { aggregateIctBars } from '../../src/features/terminal/lib/ict/security.ts';
import { closedBars } from '../../src/features/market-studies/calculations/series.ts';

export interface MarketSample {
  symbol: string;
  timeframe: string;
  source: string;
  capturedAt: string;
  bars: Candle[];
}

export const MARKET_SYMBOLS = ['XAUUSD', 'US100.cash'];

export function timeframeSeconds(timeframe: string) {
  const match = /^(\d+)([smhdw])$/.exec(timeframe);

  if (!match) {
    throw new Error(`Unknown timeframe: ${timeframe}`);
  }

  return Number(match[1]) * { s: 1, m: 60, h: 3600, d: 86400, w: 604800 }[match[2]!]!;
}

export async function readMarketHistory(
  directory: string,
  symbols = MARKET_SYMBOLS,
): Promise<MarketSample[]> {
  const samples: MarketSample[] = [];
  for (const symbol of symbols) {
    for (const timeframe of CAPTURE_TIMEFRAMES) {
      const path = join(directory, `${symbol}-${timeframe}.json`);
      const payload = JSON.parse(await readFile(path, 'utf8'));
      const cursor = Date.parse(payload.fetchedAt) / 1000;
      if (!Number.isFinite(cursor)) {
        throw new Error(`Missing capture time: ${path}`);
      }
      const bars = closedBars(payload.candles, timeframeSeconds(timeframe), cursor);
      samples.push({
        symbol,
        timeframe,
        source: 'MT5/Core snapshot',
        capturedAt: payload.fetchedAt,
        bars,
      });
    }
  }

  return samples;
}

export async function readMarketFixtures(): Promise<MarketSample[]> {
  const root = resolve('tests/fixtures/market-structure');
  const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
  const csv = await readFile(join(root, 'gold-nas.csv'), 'utf8');
  const grouped = new Map<string, Candle[]>();
  for (const row of csv.trim().split(/\r?\n/).slice(1)) {
    const [symbol, timeframe, ...values] = row.split(',');
    const [time, open, high, low, close, volume] = values.map(Number);
    const key = `${symbol}-${timeframe}`;
    const bars = grouped.get(key) ?? [];
    bars.push({
      time: time!,
      open: open!,
      high: high!,
      low: low!,
      close: close!,
      volume: volume!,
    });
    grouped.set(key, bars);
  }

  return manifest.samples.map((sample: Omit<MarketSample, 'bars'>) => ({
    ...sample,
    bars: grouped.get(`${sample.symbol}-${sample.timeframe}`) ?? [],
  }));
}

export function withDerivedTimeframes(samples: MarketSample[]): MarketSample[] {
  const result = [...samples];
  for (const symbol of new Set(samples.map((sample) => sample.symbol))) {
    for (const frame of [
      'M2',
      'M3',
      'M4',
      'M6',
      'M10',
      'M12',
      'M20',
      'H2',
      'H3',
      'H6',
      'H8',
      'H12',
    ]) {
      const seconds = Number(frame.slice(1)) * (frame[0] === 'H' ? 3600 : 60);
      const nativeFrame = seconds >= 3600 ? '1h' : '1m';
      const nativeSeconds = timeframeSeconds(nativeFrame);
      const native = samples.find(
        (sample) => sample.symbol === symbol && sample.timeframe === nativeFrame,
      );
      if (!native?.bars.length) {
        throw new Error(`Missing source ${symbol}/${nativeFrame}`);
      }
      const bars = aggregateIctBars(native.bars, seconds).filter(
        (bar) =>
          bar.time >= native.bars[0]!.time &&
          bar.time + seconds <= native.bars.at(-1)!.time + nativeSeconds,
      );
      result.push({
        ...native,
        timeframe: frame,
        source: `${native.source}, aggregated from ${nativeFrame}`,
        bars,
      });
    }
  }

  return result;
}
