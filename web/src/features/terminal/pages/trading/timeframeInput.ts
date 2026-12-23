import { TF_INTERVAL_MS, TIMEFRAMES, type Timeframe } from './constants.ts';

/** Bare numbers are minutes; both H1 and 1H (and S30 / 30S) are accepted. */
export function parseTimeframeInput(input: string): Timeframe | null {
  const text = input.trim().replace(/\s+/g, '').toLowerCase();
  const match = /^(?:(\d+)([smhdw])?|([smhdw])(\d+)?)$/.exec(text);
  if (!match) {
    return null;
  }
  const count = Number(match[1] ?? match[4] ?? 1);
  const unit = match[2] ?? match[3] ?? 'm';
  if (!Number.isSafeInteger(count) || count <= 0) {
    return null;
  }
  const units: Record<string, number> = {
    s: 1_000,
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
    w: 604_800_000,
  };
  const interval = count * units[unit]!;

  return TIMEFRAMES.find((timeframe) => TF_INTERVAL_MS[timeframe] === interval) ?? null;
}
