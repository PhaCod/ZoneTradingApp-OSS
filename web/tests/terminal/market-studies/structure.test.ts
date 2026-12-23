import { describe, expect, it } from 'vitest';
import {
  analyzeStructure,
  calculateStructure,
} from '../../../src/features/market-studies/calculations/structure.ts';
import { structureScene } from '../../../src/features/market-studies/presentation/scenes.ts';
import { candle, structureBars } from './fixtures.ts';

describe('confirmed ICT MSS / MSB', () => {
  it('separates internal CHoCH from the later external protected-swing reversal', () => {
    const internal = calculateStructure(structureBars, {
      pivotLength: 1,
      structureMode: 'internal',
      mssConfirmation: 'close',
    });
    const swing = calculateStructure(structureBars, { pivotLength: 1 });
    expect(internal.find((event) => event.index === 7)).toMatchObject({
      kind: 'MSS',
      direction: -1,
      anchor: { index: 5, price: 10.5 },
    });
    expect(swing.find((event) => event.index === 7)).toBeUndefined();
    expect(swing.find((event) => event.index === 8)?.kind).toBe('MSS');
  });

  it('allows closing CHoCH confirmation without silently imposing a displacement candle', () => {
    const weak = structureBars
      .slice(0, 9)
      .map((bar, index) => (index === 8 ? { ...bar, open: 7.1 } : bar));
    expect(
      calculateStructure(weak, { pivotLength: 1, mssConfirmation: 'close' }).at(-1),
    ).toMatchObject({ index: 8, kind: 'MSS' });
    expect(
      calculateStructure(weak, { pivotLength: 1, mssConfirmation: 'displacement' }).some(
        (event) => event.kind === 'MSS',
      ),
    ).toBe(false);
  });

  it('applies custom line and text options without changing detected structure', () => {
    const inputs = {
      pivotLength: 1,
      mssLineWidth: 3,
      msbLineWidth: 2,
      mssLineStyle: 'dotted',
      msbLineStyle: 'solid',
      textSize: 18,
      mssText: 'CHoCH',
      msbText: 'BOS',
      textBold: false,
      textPosition: 'end',
      textSide: 'below',
      textOffset: 14,
      textUseDirectionColor: false,
      textColor: '#aabbcc',
      lineOpacity: 50,
    };
    const scene = structureScene(structureBars, inputs);
    expect(scene.lines[0]).toMatchObject({
      style: 'solid',
      width: 2,
      color: '#08998180',
    });
    expect(scene.lines.find((line) => line.x2 === 8)).toMatchObject({
      style: 'dotted',
      width: 3,
    });
    expect(scene.texts.find((text) => text.text === 'CHoCH')).toMatchObject({
      x: 8,
      size: 18,
      bold: false,
      color: '#aabbcc',
      offsetY: 14,
    });
    expect(structureScene(structureBars, { ...inputs, showLines: false }).lines).toEqual(
      [],
    );
    expect(structureScene(structureBars, { ...inputs, showLabels: false }).texts).toEqual(
      [],
    );
  });

  it('seeds on the actual break without waiting for an unrelated opposite pivot', () => {
    const bars = [10, 11, 14, 13, 12, 15].map((close, index) =>
      candle(index, close - 0.1, close + 0.5, close - 0.5, close),
    );
    expect(calculateStructure(bars, { pivotLength: 2 })).toMatchObject([
      { index: 5, kind: 'MSB', anchor: { index: 2 } },
    ]);
  });

  it('does not call a lower internal high a bullish BOS', () => {
    const bars = [10, 12, 9, 11, 14, 12, 13, 11, 12, 13.8].map((close, index) =>
      candle(index, close - 0.1, close + 0.5, close - 0.5, close),
    );
    expect(calculateStructure(bars, { pivotLength: 1 })).toMatchObject([
      { index: 4, kind: 'MSB', direction: 1 },
    ]);
  });

  it('protects the retracement extreme rather than its most recent internal low', () => {
    const bars = [10, 12, 9, 11, 14, 10, 12, 11, 13, 12, 15, 12, 10, 9].map(
      (close, index) =>
        candle(
          index,
          index === 13 ? 12 : close - 0.1,
          Math.max(close + 0.5, index === 13 ? 12.5 : 0),
          close - 0.5,
          close,
        ),
    );
    const analysis = analyzeStructure(bars, { pivotLength: 1 });
    expect(analysis.transitions.find((event) => event.index === 10)).toMatchObject({
      kind: 'MSB',
      protection: { index: 5, price: 9.5 },
    });
    expect(analysis.transitions.some((event) => event.index === 12)).toBe(false);
    expect(analysis.events.find((event) => event.index === 13)).toMatchObject({
      kind: 'MSS',
      direction: -1,
      anchor: { index: 5, price: 9.5 },
    });
  });

  it('updates structure after a filtered reversal instead of retaining the old bias', () => {
    const bars = structureBars.map((bar, index) =>
      index === 8 ? { ...bar, open: 7.1 } : bar,
    );
    const analysis = analyzeStructure(bars, { pivotLength: 1 });
    expect(analysis.transitions.find((event) => event.index === 8)).toMatchObject({
      kind: 'MSS',
      previousDirection: 1,
      direction: -1,
      qualified: false,
    });
    expect(analysis.events.find((event) => event.index === 8)).toBeUndefined();
    expect(analysis.events.find((event) => event.index === 11)).toMatchObject({
      kind: 'MSB',
      direction: -1,
    });
    expect(analysis.direction).toBe(-1);
  });

  it('recognizes equal-price swing plateaus once, at their last confirmed candle', () => {
    const bars = [10, 12, 12, 9, 11, 14].map((close, index) =>
      candle(index, close - 0.1, close + 0.5, close - 0.5, close),
    );
    expect(calculateStructure(bars, { pivotLength: 1 })).toMatchObject([
      { index: 5, anchor: { index: 2, confirmedAt: 3 }, direction: 1 },
    ]);
  });

  it('does not manufacture a break when ATR shrinks under stationary prices', () => {
    const bars = [
      ...structureBars.slice(0, 8),
      ...Array.from({ length: 70 }, (_, offset) =>
        candle(8 + offset, 7.6, 7.7, 7.4, 7.5),
      ),
    ];
    const analysis = analyzeStructure(bars, {
      pivotLength: 1,
      breakBuffer: 0.5,
      displacementAtr: 0,
      bodyRatio: 0,
    });
    expect(analysis.transitions.map((event) => event.index)).toEqual([4]);
  });

  it('distinguishes continuation from protected-swing reversal and ignores internal pullbacks', () => {
    const events = calculateStructure(structureBars, { pivotLength: 1 });
    expect(events[0]).toMatchObject({ index: 4, direction: 1, kind: 'MSB' });
    expect(events.find((event) => event.index === 7)).toBeUndefined();
    expect(events.find((event) => event.index === 8)).toMatchObject({
      direction: -1,
      kind: 'MSS',
      anchor: { index: 2, price: 8.5 },
    });
    expect(
      new Set(events.map((event) => `${event.direction}:${event.anchor.index}`)).size,
    ).toBe(events.length);
  });

  it('does not call a wick sweep or a tiny opposing body a confirmed shift', () => {
    const wick = structureBars
      .slice(0, 9)
      .map((bar, index) =>
        index === 8 ? { ...bar, open: 10, close: 10, high: 10.5, low: 7 } : bar,
      );
    expect(
      calculateStructure(wick, { pivotLength: 1 }).some((event) => event.kind === 'MSS'),
    ).toBe(false);
    const weak = structureBars
      .slice(0, 9)
      .map((bar, index) => (index === 8 ? { ...bar, open: 7.1 } : bar));
    expect(
      calculateStructure(weak, { pivotLength: 1 }).some((event) => event.kind === 'MSS'),
    ).toBe(false);
  });

  it('requires a prior sweep when enabled, rather than inventing one from future candles', () => {
    expect(
      calculateStructure(structureBars, { pivotLength: 1, requireSweep: true }).some(
        (event) => event.kind === 'MSS',
      ),
    ).toBe(false);
    const swept = structureBars
      .slice(0, 9)
      .map((bar, index) => (index === 6 ? { ...bar, high: 16 } : bar));
    expect(
      calculateStructure(swept, { pivotLength: 1, requireSweep: true }).find(
        (event) => event.kind === 'MSS',
      ),
    ).toMatchObject({ index: 8, swept: true });
    expect(
      calculateStructure(swept, {
        pivotLength: 1,
        requireSweep: true,
        sweepWindow: 1,
      }).some((event) => event.kind === 'MSS'),
    ).toBe(false);
  });

  it('preserves causal prefix events and mirrors bullish/bearish rules', () => {
    const final = calculateStructure(structureBars, { pivotLength: 1 });
    for (let size = 1; size <= structureBars.length; size++) {
      expect(
        calculateStructure(structureBars.slice(0, size), { pivotLength: 1 }),
      ).toEqual(final.filter((event) => event.index < size));
    }
    const mirror = structureBars.map((bar) => ({
      ...bar,
      open: -bar.open,
      high: -bar.low,
      low: -bar.high,
      close: -bar.close,
    }));
    expect(
      calculateStructure(mirror, { pivotLength: 1 }).map((event) => [
        event.index,
        event.kind,
        event.direction,
      ]),
    ).toEqual(final.map((event) => [event.index, event.kind, -event.direction]));
  });

  it('filters only the selected label family without changing calculation state', () => {
    expect(
      structureScene(structureBars, { pivotLength: 1, showMsb: false }).texts.every(
        (text) => text.text === 'MSS',
      ),
    ).toBe(true);
    expect(
      structureScene(structureBars, { pivotLength: 1, showLabels: false }).texts,
    ).toEqual([]);
  });
});
