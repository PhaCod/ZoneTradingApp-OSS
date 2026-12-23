import { describe, expect, it } from 'vitest';
import { parseProposal } from '../../../src/features/chart-assistant/model/types.ts';
import { prepareDrawingEdits } from '../../../src/features/chart-assistant/model/drawings.ts';
import {
  CHART_COLORS,
  type DrawingLine,
} from '../../../src/features/terminal/pages/trading/constants.ts';

const drawing: DrawingLine = {
  id: 'existing',
  type: 'horizontal',
  price: 2600,
  color: '#006fee',
};

describe('AI proposals stay within chart and Pine boundaries', () => {
  it('parses fenced structured responses, rejects executable/unknown actions and oversized code', () => {
    expect(
      parseProposal('```json\n{"message":"Gold context","drawings":[]}\n```').message,
    ).toBe('Gold context');
    for (const value of [
      { message: 'bad', execute: 'alert(1)' },
      { message: 'bad', drawings: [{ operation: 'trade', price: 2600 }] },
      { message: 'bad', pine: { source: 'x'.repeat(200_001) } },
    ]) {
      expect(() => parseProposal(JSON.stringify(value))).toThrow();
    }
  });

  it('makes fresh native drawings and preserves existing identity/appearance when editing', () => {
    const edits = prepareDrawingEdits(
      [
        { operation: 'add', type: 'horizontal', price: 2601, text: 'Resistance' },
        { operation: 'update', id: 'existing', price: 2599 },
      ],
      [drawing],
      [drawing],
      '15m',
    );
    expect(edits[0]!.drawing).toMatchObject({
      type: 'horizontal',
      price: 2601,
      text: 'Resistance',
      createdTf: '15m',
    });
    expect(edits[0]!.id).not.toBe('existing');
    expect(edits[1]!.drawing).toMatchObject({
      id: 'existing',
      price: 2599,
      color: '#006fee',
    });
  });

  it('defaults new AI zones to semantic colors, thin lines, 15-bar extension and lower TFs', () => {
    const parsed = parseProposal(
      JSON.stringify({
        message: 'Buy and sell areas',
        drawings: [
          {
            operation: 'add',
            type: 'rectangle',
            price: 2600,
            price2: 2610,
            time: 100,
            time2: 200,
            text: 'Buy demand zone',
            width: 0.5,
          },
          {
            operation: 'add',
            type: 'rectangle',
            price: 2620,
            price2: 2630,
            time: 300,
            time2: 400,
            text: 'Vùng canh bán',
          },
        ],
      }),
    );
    const [buy, sell] = prepareDrawingEdits(
      parsed.drawings,
      [],
      [],
      '1h',
      [100, 200, 300, 400].map((time) => ({ time, low: 2590, high: 2640 })),
    );

    expect(buy!.drawing).toMatchObject({
      width: 0.5,
      subpixelWidth: true,
      color: CHART_COLORS.dark.positionLong,
      fillColor: CHART_COLORS.dark.positionLong,
      fillOpacity: 0.12,
      extendFromCurrent: true,
      extendBars: 15,
      createdTf: '1h',
    });
    expect(buy!.drawing?.visibleTimeframes).toContain('1h');
    expect(buy!.drawing?.visibleTimeframes).toContain('30m');
    expect(buy!.drawing?.visibleTimeframes).not.toContain('4h');
    expect(sell!.drawing).toMatchObject({
      color: CHART_COLORS.dark.positionShort,
      fillColor: CHART_COLORS.dark.positionShort,
    });
    expect(() =>
      parseProposal(
        JSON.stringify({
          message: 'Too thin',
          drawings: [{ operation: 'add', type: 'horizontal', price: 2, width: 0.49 }],
        }),
      ),
    ).toThrow();
  });

  it('rejects unknown, locked, stale and duplicate targets before applying any edits', () => {
    for (const current of [
      [],
      [{ ...drawing, locked: true }],
      [{ ...drawing, price: 2700 }],
    ]) {
      expect(() =>
        prepareDrawingEdits(
          [{ operation: 'remove', id: 'existing' }],
          [drawing],
          current,
          '15m',
        ),
      ).toThrow('assistantDrawingChanged');
    }
    expect(() =>
      prepareDrawingEdits(
        [
          { operation: 'remove', id: 'existing' },
          { operation: 'update', id: 'existing', price: 2 },
        ],
        [drawing],
        [drawing],
        '15m',
      ),
    ).toThrow();
  });

  it('requires both anchors for zones and trend lines, keeping NaN and missing prices out', () => {
    expect(() =>
      prepareDrawingEdits(
        [{ operation: 'add', type: 'rectangle', price: 2 }],
        [],
        [],
        '1h',
      ),
    ).toThrow('assistantInvalidDrawing');
    expect(() =>
      prepareDrawingEdits(
        [{ operation: 'add', type: 'horizontal', price: NaN }],
        [],
        [],
        '1h',
      ),
    ).toThrow('assistantInvalidDrawing');
    expect(
      prepareDrawingEdits(
        [
          {
            operation: 'add',
            type: 'trendline',
            price: 2600,
            price2: 2610,
            time: 100,
            time2: 200,
          },
        ],
        [],
        [],
        '1h',
        [
          { time: 100, low: 2590, high: 2610 },
          { time: 200, low: 2600, high: 2620 },
        ],
      ),
    ).toHaveLength(1);
  });

  it('rejects new drawing anchors that are not exact target-pane candle times', () => {
    expect(() =>
      prepareDrawingEdits(
        [
          {
            operation: 'add',
            type: 'trendline',
            price: 2600,
            price2: 2610,
            time: 100,
            time2: 201,
          },
        ],
        [],
        [],
        '1h',
        [100, 200, 300].map((time) => ({ time, low: 2590, high: 2620 })),
      ),
    ).toThrow('assistantInvalidAnchor');
  });

  it('rejects line endpoints outside the selected candles price range', () => {
    expect(() =>
      prepareDrawingEdits(
        [
          {
            operation: 'add',
            type: 'trendline',
            price: 2500,
            price2: 2610,
            time: 100,
            time2: 200,
          },
        ],
        [],
        [],
        '1h',
        [
          { time: 100, low: 2590, high: 2610 },
          { time: 200, low: 2600, high: 2620 },
        ],
      ),
    ).toThrow('assistantInvalidAnchor');
  });
  it('does not treat an unchanged server document with reordered JSON keys as a conflict', () => {
    const reordered: DrawingLine = {
      color: '#006fee',
      price: 2600,
      type: 'horizontal',
      id: 'existing',
    };
    expect(
      prepareDrawingEdits(
        [{ operation: 'update', id: 'existing', price: 2601 }],
        [drawing],
        [reordered],
        '15m',
      )[0]?.drawing?.price,
    ).toBe(2601);
  });
});
