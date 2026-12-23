import type { Candle } from '../../shared/types/market.ts';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Ported from services/candleData.ts; validates unknown wire data before use. */
export function normalizeCandles(
  input: readonly unknown[],
  range?: { readonly fromMs: number; readonly toMs: number },
): Candle[] {
  const byTime = new Map<number, Candle>();
  for (const item of input) {
    if (!isRecord(item)) {
      throw new Error('Invalid candle object.');
    }
    const { time, open, high, low, close, volume } = item;
    if (
      typeof time !== 'number' ||
      !Number.isSafeInteger(time) ||
      time <= 0 ||
      typeof open !== 'number' ||
      typeof high !== 'number' ||
      typeof low !== 'number' ||
      typeof close !== 'number' ||
      typeof volume !== 'number' ||
      ![open, high, low, close, volume].every(Number.isFinite) ||
      volume < 0 ||
      high < Math.max(open, close, low) ||
      low > Math.min(open, close)
    ) {
      throw new Error(
        'Invalid OHLCV candle; expected UTC Unix seconds and finite prices.',
      );
    }
    if (range && (time * 1000 < range.fromMs || time * 1000 >= range.toMs)) {
      continue;
    }
    byTime.set(time, { time, open, high, low, close, volume });
  }

  return [...byTime.values()].sort((a, b) => a.time - b.time);
}
