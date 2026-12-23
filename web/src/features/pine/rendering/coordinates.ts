import type { IChartApi, Logical, Time } from 'lightweight-charts';
import type { PineBars } from '../runtime/types.ts';

export function timeAtIndex(
  bars: PineBars,
  index: number,
  seconds: number,
): number | null {
  if (!bars.t.length || !Number.isFinite(index)) {
    return null;
  }
  const whole = Math.trunc(index);

  return (
    bars.t[whole] ??
    (whole < 0
      ? bars.t[0]! + whole * seconds
      : bars.t.at(-1)! + (whole - bars.t.length + 1) * seconds)
  );
}

export function timeToX(
  chart: IChartApi,
  bars: PineBars,
  time: number,
  seconds: number,
): number | null {
  const direct = chart.timeScale().timeToCoordinate(time as Time);
  if (direct !== null) {
    return direct;
  }
  const first = bars.t[0];
  const last = bars.t.at(-1);
  if (first === undefined || last === undefined) {
    return null;
  }
  const logical =
    time < first ? (time - first) / seconds : bars.t.length - 1 + (time - last) / seconds;

  return chart.timeScale().logicalToCoordinate(logical as Logical);
}
