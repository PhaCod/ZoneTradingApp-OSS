import { TIMEFRAMES, type Timeframe } from '../../shared/types/market.ts';

export const TIMEFRAME_MS: Record<Timeframe, number> = {
  '1s': 1000,
  '5s': 5000,
  '15s': 15000,
  '30s': 30000,
  '1m': 60000,
  '2m': 120000,
  '3m': 180000,
  '4m': 240000,
  '6m': 360000,
  '10m': 600000,
  '12m': 720000,
  '20m': 1200000,
  '2h': 7200000,
  '3h': 10800000,
  '6h': 21600000,
  '8h': 28800000,
  '12h': 43200000,
  '5m': 300000,
  '15m': 900000,
  '30m': 1800000,
  '1h': 3600000,
  '4h': 14400000,
  '1d': 86400000,
  '1w': 604800000,
};

/** Adapted from the legacy timeframeInput.ts; bare numbers mean minutes. */
export function parseTimeframeInput(input: string): Timeframe | null {
  const match = /^(?:(\d+)([smhdw])?|([smhdw])(\d+)?)$/.exec(
    input.trim().replace(/\s+/g, '').toLowerCase(),
  );
  if (!match) {
    return null;
  }
  const count = Number(match[1] ?? match[4] ?? 1);
  if (!Number.isSafeInteger(count) || count < 1) {
    return null;
  }
  const units: Record<string, number> = {
    s: 1000,
    m: 60000,
    h: 3600000,
    d: 86400000,
    w: 604800000,
  };
  const duration = count * (units[match[2] ?? match[3] ?? 'm'] ?? 0);

  return TIMEFRAMES.find((timeframe) => TIMEFRAME_MS[timeframe] === duration) ?? null;
}
