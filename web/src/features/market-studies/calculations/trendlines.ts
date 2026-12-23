// Adapted from the user-supplied Trendline Architect (Quantum Algo) Pine v6 source.
import type { Candle } from '../../../shared/types/market.ts';
import type { JsonObject } from '../../../shared/types/json.ts';
import {
  atrSeries,
  confirmedPivot,
  numberInput,
  type Direction,
  type Pivot,
} from './series.ts';

export interface Trendline {
  id: string;
  anchor: Pivot;
  slope: number;
  side: Direction;
  touches: number;
  stage: 'forming' | 'confirmed' | 'broken';
  born: number;
  brokeAt: number | null;
  end: number;
}

export interface TrendSignal {
  index: number;
  price: number;
  direction: Direction;
  kind: 'break' | 'retest' | 'touch';
  grade?: 'A' | 'B' | 'C';
}

export interface TrendlineResult {
  lines: Trendline[];
  signals: TrendSignal[];
  channel: [Trendline, Trendline] | null;
}

export const trendlinePrice = (line: Trendline, index: number) =>
  line.anchor.price + line.slope * (index - line.anchor.index);

function volumeZ(bars: readonly Candle[], index: number): number {
  if (index < 49) {
    return 0;
  }
  const values = bars.slice(index - 49, index + 1).map((bar) => bar.volume);
  const mean = values.reduce((sum, value) => sum + value, 0) / 50;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / 50;

  return variance > 0 ? (bars[index]!.volume - mean) / Math.sqrt(variance) : 0;
}

export function calculateTrendlines(
  bars: readonly Candle[],
  inputs: JsonObject = {},
): TrendlineResult {
  const n = (key: string, fallback: number, min: number, max: number) =>
    numberInput(inputs, key, fallback, min, max);
  const length = Math.round(n('pivotLength', 8, 3, 30));
  const maxSpan = n('maxSpan', 150, 20, 300);
  const maxSide = n('maxPerSide', 3, 1, 5);
  const maxAge = n('maxAge', 250, 50, 500);
  const keep = n('keepHistory', 8, 0, 30);
  const geometry = n('geometryTolerance', 0.02, 0, 0.5);
  const duplicatePrice = n('duplicatePrice', 0.5, 0.05, 3);
  const duplicateSlope = n('duplicateSlope', 0.5, 0.05, 3);
  const touchTolerance = n('touchTolerance', 0.2, 0.05, 2);
  const touchesNeeded = n('touchesNeeded', 3, 3, 6);
  const breakBuffer = n('breakBuffer', 0.1, 0, 3);
  const retestWindow = n('retestWindow', 30, 5, 100);
  const extension = n('extensionBars', 6, 0, 300);
  const atr = atrSeries(bars);
  const active: Trendline[] = [];
  const history: Trendline[] = [];
  const signals: TrendSignal[] = [];
  const previous = new Map<Direction, Pivot>();
  for (let index = 0; index < bars.length; index++) {
    const bar = bars[index]!;
    const volatility = atr[index]!;
    // Pine ATR is unavailable for the first 13 bars; do not invent early anchors.
    for (const side of [-1, 1] as const) {
      const pivot = confirmedPivot(bars, index, length, side === 1 ? -1 : 1, 'latest');
      if (!pivot) {
        continue;
      }
      const first = previous.get(side);
      previous.set(side, pivot);
      if (
        !first ||
        index < 13 ||
        pivot.index - first.index < length ||
        pivot.index - first.index > maxSpan
      ) {
        continue;
      }
      const slope = (pivot.price - first.price) / (pivot.index - first.index);
      const candidate: Trendline = {
        id: `${side}:${first.index}:${pivot.index}`,
        anchor: first,
        slope,
        side,
        touches: 2,
        stage: 'forming',
        born: index,
        brokeAt: null,
        end: index + extension,
      };
      let valid = true;
      for (let at = first.index; at <= pivot.index; at++) {
        if (
          (bars[at]!.close - trendlinePrice(candidate, at)) * side <
          -volatility * geometry
        ) {
          valid = false;
          break;
        }
      }
      const duplicate = active.some(
        (line) =>
          line.side === side &&
          line.stage !== 'broken' &&
          Math.abs(trendlinePrice(line, index) - trendlinePrice(candidate, index)) <
            volatility * duplicatePrice &&
          Math.abs(line.slope - slope) * 50 < volatility * duplicateSlope,
      );
      if (!valid || duplicate) {
        continue;
      }
      const sameSide = active.filter(
        (line) => line.side === side && line.stage !== 'broken',
      );
      if (sameSide.length >= maxSide) {
        sameSide.sort((a, b) => a.touches - b.touches || a.anchor.index - b.anchor.index);
        active.splice(active.indexOf(sameSide[0]!), 1);
      }
      active.push(candidate);
    }
    for (let at = active.length - 1; at >= 0; at--) {
      const line = active[at]!;
      const stageBefore = line.stage;
      const price = trendlinePrice(line, index);
      line.end = (inputs.followCurrentBar === false ? line.born : index) + extension;
      let retire = false;
      if (stageBefore !== 'broken') {
        const extreme = line.side === 1 ? bar.low : bar.high;
        const touched =
          Math.abs(extreme - price) <= volatility * touchTolerance &&
          (bar.close - price) * line.side > 0;
        if (touched) {
          line.touches++;
          if (line.touches >= touchesNeeded) {
            signals.push({ index, price, direction: line.side, kind: 'touch' });
            line.stage = 'confirmed';
          }
        }
        const broke = (bar.close - price) * line.side < -volatility * breakBuffer;
        if (broke) {
          if (inputs.confirmedBreakOnly !== false && stageBefore === 'forming') {
            retire = true;
          } else {
            const penetration =
              Math.abs(bar.close - price) / Math.max(volatility, Number.EPSILON);
            const bodyRatio =
              Math.abs(bar.close - bar.open) /
              Math.max(Number.EPSILON, bar.high - bar.low);
            const gradeNumber =
              1 +
              Number(volumeZ(bars, index) > 1) +
              Number(penetration > 0.5) +
              Number(bodyRatio > 0.6);
            const grade = gradeNumber >= 4 ? 'A' : gradeNumber === 3 ? 'B' : 'C';
            const floor =
              inputs.minimumGrade === 'A' ? 4 : inputs.minimumGrade === 'C' ? 1 : 3;
            if (gradeNumber >= floor) {
              signals.push({
                index,
                price: line.side === -1 ? bar.low : bar.high,
                direction: line.side === -1 ? 1 : -1,
                kind: 'break',
                grade,
              });
            }
            line.stage = 'broken';
            line.brokeAt = index;
          }
        }
        retire ||= index - line.anchor.index > maxAge;
      } else if (line.brokeAt != null) {
        if (index - line.brokeAt > retestWindow) {
          retire = true;
        } else {
          const retested =
            line.side === 1
              ? bar.high >= price - volatility * touchTolerance && bar.close < price
              : bar.low <= price + volatility * touchTolerance && bar.close > price;
          if (retested) {
            signals.push({
              index,
              price: line.side === -1 ? bar.low : bar.high,
              direction: line.side === -1 ? 1 : -1,
              kind: 'retest',
            });
            retire = true;
          }
        }
      }
      if (retire) {
        active.splice(at, 1);
        // Match Pine retirement, but freeze the endpoint at retirement, never at future bars.
        history.push({ ...line, stage: 'broken' });
        while (history.length > keep) {
          history.shift();
        }
      }
    }
  }
  let channel: TrendlineResult['channel'] = null;
  let best = Infinity;
  const last = bars.length - 1;
  const safeAtr = Math.max(atr.at(-1) ?? 0, Number.EPSILON);
  for (const support of active.filter(
    (line) => line.side === 1 && line.stage !== 'broken',
  )) {
    for (const resistance of active.filter(
      (line) => line.side === -1 && line.stage !== 'broken',
    )) {
      const reference = Math.max(
        Math.abs(support.slope),
        Math.abs(resistance.slope),
        safeAtr * 0.01,
      );
      const difference = Math.abs(support.slope - resistance.slope) / reference;
      if (
        difference <= n('channelTolerance', 25, 5, 60) / 100 &&
        difference < best &&
        trendlinePrice(resistance, last) > trendlinePrice(support, last)
      ) {
        channel = [support, resistance];
        best = difference;
      }
    }
  }
  const touches = signals
    .filter((signal) => signal.kind === 'touch')
    .slice(-Math.round(n('maxTouchDots', 30, 0, 80)) || signals.length);
  const events = signals
    .filter((signal) => signal.kind !== 'touch')
    .slice(-Math.round(n('maxSignals', 10, 0, 40)) || signals.length);

  return { lines: [...history, ...active], signals: [...touches, ...events], channel };
}
