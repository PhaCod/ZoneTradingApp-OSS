import type { Candle } from '../../../../shared/types/market.ts';
import type { JsonObject } from '../../../../shared/types/json.ts';
import {
  atrSeries,
  confirmedPivot,
  numberInput,
  type Direction,
  type Pivot,
} from '../series.ts';
import { advanceExtreme, legOrigin, type Extreme } from './swings.ts';
import type {
  StructureAnalysis,
  StructureBreak,
  StructureTransition,
  Sweep,
} from './types.ts';

/** Closed-bar external structure. Signal filters never freeze the structural bias. */
export function calculateStructure(
  bars: readonly Candle[],
  inputs: JsonObject = {},
): StructureBreak[] {
  return analyzeStructure(bars, inputs).events;
}

export function analyzeStructure(
  bars: readonly Candle[],
  inputs: JsonObject = {},
): StructureAnalysis {
  const length = Math.round(numberInput(inputs, 'pivotLength', 3, 1, 50));
  const buffer = numberInput(inputs, 'breakBuffer', 0.05, 0, 3);
  const bodyMinimum = numberInput(inputs, 'displacementAtr', 0.6, 0, 5);
  const ratioMinimum = numberInput(inputs, 'bodyRatio', 0.55, 0, 1);
  const sweepWindow = Math.round(numberInput(inputs, 'sweepWindow', 20, 1, 200));
  const requireSweep = inputs.requireSweep === true;
  const internal = inputs.structureMode === 'internal';
  const requireDisplacement = inputs.mssConfirmation !== 'close';
  const atr = atrSeries(bars);
  const events: StructureBreak[] = [];
  const transitions: StructureTransition[] = [];
  const consumed = new Set<string>();
  let direction: Direction | 0 = 0;
  let high: Pivot | null = null;
  let low: Pivot | null = null;
  let upper: Pivot | null = null;
  let lower: Pivot | null = null;
  let extreme: Extreme | null = null;
  let sweptHigh: Sweep | null = null;
  let sweptLow: Sweep | null = null;

  for (let index = 0; index < bars.length; index++) {
    const bar = bars[index]!;
    const nextHigh = confirmedPivot(bars, index, length, 1, 'latest');
    const nextLow = confirmedPivot(bars, index, length, -1, 'latest');
    high = nextHigh ?? high;
    low = nextLow ?? low;

    if (direction === 0 || internal) {
      upper = high;
      lower = low;
    } else if (extreme) {
      extreme = advanceExtreme(extreme, bar, index, direction);
      // Matching the leg's extreme prevents nested pullbacks from becoming BOS.
      if (direction === 1 && nextHigh?.index === extreme.index) {
        upper = nextHigh;
      } else if (direction === -1 && nextLow?.index === extreme.index) {
        lower = nextLow;
      }
    }

    if (upper && lower && bar.high > upper.price && bar.close <= upper.price) {
      sweptHigh = { index, target: lower };
    }
    if (lower && upper && bar.low < lower.price && bar.close >= lower.price) {
      sweptLow = { index, target: upper };
    }

    for (const side of [1, -1] as const) {
      const target = side === 1 ? upper : lower;
      if (!target || target.confirmedAt > index) {
        continue;
      }
      const key = `${side}:${target.index}`;
      // Freeze the buffer when the level becomes known. Later ATR decay alone
      // must not turn an already stationary close into a new structure break.
      const levelAtr = atr[Math.max(0, target.confirmedAt - 1)]!;
      const threshold = target.price + side * levelAtr * buffer;
      if (consumed.has(key) || (bar.close - threshold) * side <= 0) {
        continue;
      }
      consumed.add(key);
      const reversal = direction !== 0 && direction !== side;
      const volatility = Math.max(atr[Math.max(0, index - 1)]!, Number.EPSILON);
      const body = Math.abs(bar.close - bar.open);
      const ratio = body / Math.max(Number.EPSILON, bar.high - bar.low);
      const displacement = body / volatility;
      const sweep = side === 1 ? sweptLow : sweptHigh;
      const swept =
        !!sweep &&
        sweep.index < index &&
        index - sweep.index <= sweepWindow &&
        sweep.target.index === target.index;
      const qualified =
        !reversal ||
        ((!requireDisplacement ||
          ((bar.close - bar.open) * side > 0 &&
            displacement >= bodyMinimum &&
            ratio >= ratioMinimum)) &&
          (!requireSweep || swept));
      const event: StructureBreak = {
        index,
        time: bar.time,
        anchor: target,
        direction: side,
        kind: reversal ? 'MSS' : 'MSB',
        displacement,
        swept,
      };
      if (qualified) {
        events.push(event);
      }

      // A weak opposing close still invalidates the previous structure. It is
      // unlabelled, rather than keeping a stale bias until another pivot breaks.
      const origin = legOrigin(
        bars,
        target,
        index,
        side,
        (side === 1 ? low : high) ?? target,
      );
      transitions.push({
        ...event,
        previousDirection: direction,
        qualified,
        threshold,
        protection: origin,
      });
      direction = side;
      upper = side === -1 ? origin : null;
      lower = side === 1 ? origin : null;
      extreme = { index, price: side === 1 ? bar.high : bar.low };
      sweptHigh = null;
      sweptLow = null;
      break;
    }
  }

  return { events, transitions, direction };
}
