import assert from 'node:assert/strict';
import type { Candle } from '../../src/shared/types/market.ts';
import type { JsonObject } from '../../src/shared/types/json.ts';
import {
  analyzeStructure,
  type StructureAnalysis,
} from '../../src/features/market-studies/calculations/structure.ts';

export const STRUCTURE_CASES: JsonObject[] = [
  {},
  { pivotLength: 1 },
  { pivotLength: 5 },
  { pivotLength: 10 },
  { pivotLength: 50 },
  { requireSweep: true },
  { breakBuffer: 0, displacementAtr: 0, bodyRatio: 0 },
  { structureMode: 'internal', mssConfirmation: 'close' },
  { structureMode: 'internal', mssConfirmation: 'displacement' },
  { structureMode: 'internal', mssConfirmation: 'close', requireSweep: true },
];

/** Independently checks structure geometry and causality, not trading profitability. */
export function validateStructure(bars: Candle[], inputs: JsonObject): StructureAnalysis {
  assert.ok(bars.length > 0, 'Market history is empty');
  bars.forEach((bar, index) => {
    assert.ok(
      [bar.time, bar.open, bar.high, bar.low, bar.close, bar.volume].every(
        Number.isFinite,
      ),
      'Non-finite candle',
    );
    assert.ok(bar.high >= Math.max(bar.open, bar.close, bar.low), 'Invalid high');
    assert.ok(bar.low <= Math.min(bar.open, bar.close, bar.high), 'Invalid low');
    assert.ok(index === 0 || bar.time > bars[index - 1]!.time, 'Unsorted history');
  });
  const result = analyzeStructure(bars, inputs);
  const consumed = new Set<string>();
  result.transitions.forEach((transition, index) => {
    const { anchor, direction, protection } = transition;
    const previous = result.transitions[index - 1];
    assert.equal(transition.previousDirection, previous?.direction ?? 0);
    assert.equal(
      transition.kind,
      previous && previous.direction !== direction ? 'MSS' : 'MSB',
    );
    assert.ok(anchor.index < transition.index, 'Anchor must precede its break');
    assert.ok(anchor.confirmedAt <= transition.index, 'Future pivot used');
    assert.equal(transition.time, bars[transition.index]!.time);
    assert.ok(
      (bars[transition.index]!.close - transition.threshold) * direction > 0,
      'Wick-only or buffered-out break',
    );
    const key = `${direction}:${anchor.index}`;
    assert.ok(!consumed.has(key), 'Repeated break of an already spent swing');
    consumed.add(key);

    // No earlier close after the anchor became known may already break this level.
    for (let at = anchor.confirmedAt + 1; at < transition.index; at++) {
      assert.ok(
        (bars[at]!.close - transition.threshold) * direction <= 0,
        `Late break of ${key} at ${transition.index}; already crossed at ${at}`,
      );
    }
    if (previous?.direction === direction && inputs.structureMode !== 'internal') {
      assert.ok(anchor.index >= previous.index, 'Continuation uses an old swing');
      const leg = bars.slice(previous.index, anchor.index + 1);
      const extreme =
        direction === 1
          ? Math.max(...leg.map((bar) => bar.high))
          : Math.min(...leg.map((bar) => bar.low));
      assert.equal(anchor.price, extreme, 'Internal swing labelled as external BOS');
    }
    const retracement = bars.slice(anchor.index + 1, transition.index);
    if (retracement.length) {
      const origin =
        direction === 1
          ? Math.min(...retracement.map((bar) => bar.low))
          : Math.max(...retracement.map((bar) => bar.high));
      assert.equal(protection.price, origin, 'Wrong protected leg extreme');
    }
    assert.ok(protection.index < transition.index, 'Break candle used as origin');
    assert.ok(protection.confirmedAt <= transition.index, 'Future protection used');
    if (
      transition.kind === 'MSS' &&
      transition.qualified &&
      inputs.mssConfirmation !== 'close'
    ) {
      const bar = bars[transition.index]!;
      assert.ok((bar.close - bar.open) * direction > 0, 'Wrong displacement direction');
      assert.ok(transition.displacement >= Number(inputs.displacementAtr ?? 0.6));
      assert.ok(
        Math.abs(bar.close - bar.open) / (bar.high - bar.low) >=
          Number(inputs.bodyRatio ?? 0.55),
      );
      if (inputs.requireSweep === true) {
        assert.ok(transition.swept, 'Required sweep absent');
      }
    }
    if (
      transition.kind === 'MSS' &&
      transition.qualified &&
      inputs.requireSweep === true
    ) {
      assert.ok(transition.swept, 'Required sweep absent');
    }
  });
  assert.equal(
    result.events.length,
    result.transitions.filter((transition) => transition.qualified).length,
  );

  const signatures = (analysis: StructureAnalysis) =>
    analysis.transitions.map((event) => [
      event.index,
      event.anchor.index,
      event.kind,
      event.direction,
      event.qualified,
    ]);
  const mirrored = bars.map((bar) => ({
    ...bar,
    open: -bar.open,
    high: -bar.low,
    low: -bar.high,
    close: -bar.close,
  }));
  assert.deepEqual(
    signatures(analyzeStructure(mirrored, inputs)),
    signatures(result).map(([index, anchor, kind, direction, qualified]) => [
      index,
      anchor,
      kind,
      -Number(direction),
      qualified,
    ]),
  );
  const scaled = bars.map((bar) => ({
    ...bar,
    open: bar.open * 2 + 100,
    high: bar.high * 2 + 100,
    low: bar.low * 2 + 100,
    close: bar.close * 2 + 100,
  }));
  assert.deepEqual(signatures(analyzeStructure(scaled, inputs)), signatures(result));

  // Inspect every emitted/filtered break plus regular checkpoints, not just the tail.
  const checkpoints = new Set(result.transitions.map((event) => event.index + 1));
  const stride = Math.max(1, Math.floor(bars.length / 16));
  for (let size = 1; size <= bars.length; size += stride) {
    checkpoints.add(size);
  }
  for (const size of checkpoints) {
    assert.deepEqual(
      analyzeStructure(bars.slice(0, size), inputs).transitions,
      result.transitions.filter((event) => event.index < size),
      'Prefix repaints',
    );
  }

  return result;
}
