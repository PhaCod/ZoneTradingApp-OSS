import { lowerBound, type IctBar } from './engine.ts';
import type { IctInputs } from './settings.ts';

export function pineSeconds(value: string): number {
  if (/^\d+S$/i.test(value)) {
    return Number(value.slice(0, -1));
  }
  const match = /^(\d+)?([HDWM])$/i.exec(value);
  if (match) {
    return (
      Number(match[1] ?? 1) *
      ({ H: 3600, D: 86400, W: 604800, M: 2592000 }[match[2]!.toUpperCase()] ?? 60)
    );
  }

  return Number(value) > 0 ? Number(value) * 60 : 60;
}
export function volumeTimeframe(inputs: IctInputs, chartSeconds: number) {
  const minutes = chartSeconds / 60;
  const target = inputs.autoVpTf
    ? chartSeconds <= 30
      ? 1
      : chartSeconds <= 60
        ? 5
        : minutes <= 15
          ? 60
          : minutes <= 60
            ? 300
            : minutes <= 240
              ? 900
              : 3600
    : pineSeconds(String(inputs.customVpTf));

  return target < chartSeconds ? target : chartSeconds;
}
export function backendTimeframe(seconds: number) {
  return (
    [
      [604800, '1w'],
      [86400, '1d'],
      [14400, '4h'],
      [3600, '1h'],
      [1800, '30m'],
      [900, '15m'],
      [300, '5m'],
      [60, '1m'],
      [30, '30s'],
      [15, '15s'],
      [5, '5s'],
      [1, '1s'],
    ] as const
  ).find(([size]) => seconds >= size && seconds % size === 0)!;
}
export function aggregateIctBars(bars: IctBar[], seconds: number): IctBar[] {
  const result: IctBar[] = [];
  for (const bar of bars) {
    const time = Math.floor(bar.time / seconds) * seconds;
    const prev = result.at(-1);
    if (prev?.time === time) {
      prev.high = Math.max(prev.high, bar.high);
      prev.low = Math.min(prev.low, bar.low);
      prev.close = bar.close;
      prev.volume += bar.volume;
    } else {
      result.push({ ...bar, time });
    }
  }

  return result;
}
/** No future high/low/close/volume may enter the replay calculations. */
export function completedIctBars(
  bars: IctBar[],
  seconds: number,
  cursor: number,
): IctBar[] {
  return bars.slice(0, lowerBound(bars, cursor - seconds + 0.0001));
}
export function minuteOpensAtCursor(bars: IctBar[], cursor: number): IctBar[] {
  const closed = completedIctBars(bars, 60, cursor);
  const current = bars[closed.length];
  if (current && current.time <= cursor) {
    closed.push({
      ...current,
      high: current.open,
      low: current.open,
      close: current.open,
      volume: 0,
    });
  }

  return closed;
}
export function resolveIctSymbol(ticker: string, available: string[]): string | null {
  const requested = (ticker.split(':').at(-1) ?? ticker).trim();
  if (!requested) {
    return null;
  }

  return (
    available.find((s) => s.toUpperCase() === requested.toUpperCase()) ??
    available.find((s) => s.toUpperCase().startsWith(requested.toUpperCase())) ??
    null
  );
}
