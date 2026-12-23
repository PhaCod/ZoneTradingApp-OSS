import { describe, expect, it } from 'vitest';
import {
  buildAnalysisFacts,
  extractPaneFacts,
  type MarketFact,
} from '../../../src/features/chart-assistant/model/market-facts.ts';
import {
  prepareDrawingEdits,
  snapTolerance,
} from '../../../src/features/chart-assistant/model/drawings.ts';
import {
  AI_DRAWING_PREFIX,
  aiPalette,
  clearableAiDrawings,
  declutter,
  factLabel,
  timeframeLabel,
} from '../../../src/features/chart-assistant/model/drawing-style.ts';
import {
  modelStrength,
  strongestModel,
} from '../../../src/features/chart-assistant/model/models.ts';
import { parseProposal } from '../../../src/features/chart-assistant/model/types.ts';
import type { DrawingLine } from '../../../src/features/terminal/pages/trading/constants.ts';

const START = 1_700_006_400; // 00:00 UTC
const HOUR = 3600;

/** Rising zig-zag: ten up bars, five down bars, repeated. */
function uptrend(count = 150) {
  const bars = [];
  let price = 2000;
  for (let index = 0; index < count; index++) {
    const up = index % 15 < 10;
    const open = price;
    const close = up ? price + 2 : price - 1.5;
    bars.push({
      time: START + index * HOUR,
      open,
      high: Math.max(open, close) + 0.5,
      low: Math.min(open, close) - 0.5,
      close,
      volume: 10,
    });
    price = close;
  }

  return bars;
}

const ranges = (bars: ReturnType<typeof uptrend>) =>
  bars.map(({ time, open, high, low, close }) => ({ time, open, high, low, close }));

describe('Zone AI deterministic candle facts', () => {
  it('derives bullish structure, zones and levels only from closed captured candles', () => {
    const bars = uptrend();
    const pane = extractPaneFacts({
      paneId: 'a',
      symbol: 'XAUUSD',
      timeframe: '1h',
      candles: bars,
    });
    const times = new Set(bars.map((bar) => bar.time));
    const last = bars.at(-1)!.time;
    expect(pane.formingBarExcluded).toBe(true);
    expect(pane.closedBars).toBe(bars.length - 1);
    expect(pane.bias.external).toBe('bullish');
    expect(pane.facts.some((fact) => fact.kind === 'BOS' && fact.dir === 'bull')).toBe(
      true,
    );
    for (const fact of pane.facts) {
      for (const key of ['time', 'levelTime', 'breakTime'] as const) {
        if (key in fact) {
          const value = (fact as unknown as Record<string, number>)[key]!;
          expect(times.has(value)).toBe(true);
          expect(value).not.toBe(last);
        }
      }
    }
    const blocks = pane.facts.filter((fact) => fact.kind === 'OB');
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) {
      const candle = bars.find((bar) => bar.time === (block as { time: number }).time)!;
      expect(block).toMatchObject({ top: candle.high, bottom: candle.low });
    }
    expect(pane.range!.low).toBeLessThan(pane.range!.high);
    expect(pane.facts.find((fact) => fact.id === 'EQ')).toBeTruthy();
    expect(pane.facts.map((fact) => fact.id)).toEqual(
      expect.arrayContaining(['PDH', 'PDL']),
    );
    expect(new Set(pane.facts.map((fact) => fact.id)).size).toBe(pane.facts.length);
  });

  it('detects an unfilled fair value gap at the exact three-candle edges', () => {
    const bars = Array.from({ length: 30 }, (_, index) => ({
      time: START + index * HOUR,
      open: 100,
      high: 101,
      low: 99,
      close: 100.5,
    }));
    // Displacement: bar 20 high 101, bar 22 low 104 => bullish FVG 101..104.
    bars[21] = { time: bars[21]!.time, open: 100.5, high: 106, low: 100, close: 105.5 };
    for (let index = 22; index < 30; index++) {
      bars[index] = {
        time: bars[index]!.time,
        open: 105,
        high: 107,
        low: 104,
        close: 106,
      };
    }
    const pane = extractPaneFacts({
      paneId: 'a',
      symbol: 'X',
      timeframe: '1h',
      candles: bars,
    });
    expect(pane.facts).toContainEqual(
      expect.objectContaining({
        kind: 'FVG',
        dir: 'bull',
        top: 104,
        bottom: 101,
        time: bars[21]!.time,
        status: 'fresh',
      }),
    );
  });

  it('marks too-short or missing panes explicitly instead of inventing facts', () => {
    const facts = buildAnalysisFacts({
      targetPaneId: 'a',
      workspace: {
        panes: [
          { paneId: 'a', symbol: 'X', timeframe: '1h', candles: uptrend(5) },
          { paneId: 'b', symbol: 'Y', timeframe: '4h', candles: [{ time: 1 }] },
        ],
      },
    });
    expect(facts.panes.map((pane) => pane.facts.length)).toEqual([0, 0]);
    expect(facts.panes[1]!.closedBars).toBe(0);
  });
});

describe('Zone AI drawing validation and style', () => {
  const bars = uptrend();
  const pane = extractPaneFacts({
    paneId: 'a',
    symbol: 'XAUUSD',
    timeframe: '4h',
    candles: bars,
  });
  const block = pane.facts.find((fact) => fact.kind === 'OB') as Extract<
    MarketFact,
    { kind: 'OB' | 'FVG' }
  >;
  const palette = aiPalette({ up: '#112233', down: '#445566' });

  it('uses verified fact geometry, consistent labels, palette and AI grouping', () => {
    const proposal = parseProposal(
      JSON.stringify({
        message: 'ok',
        drawings: [
          {
            operation: 'add',
            type: 'rectangle',
            factId: block.id,
            price: 1,
            price2: 2,
            time: 5,
            color: '#ff00ff',
            text: 'some long label from the model',
          },
        ],
      }),
    );
    const [edit] = prepareDrawingEdits(proposal.drawings, [], [], '4h', ranges(bars), {
      facts: pane.facts,
      palette,
    });
    expect(edit!.id.startsWith(AI_DRAWING_PREFIX)).toBe(true);
    expect(edit!.drawing).toMatchObject({
      type: 'rectangle',
      price: block.top,
      price2: block.bottom,
      time: block.time,
      time2: bars.at(-1)!.time,
      text: 'OB 4H',
      color: block.dir === 'bull' ? palette.bull : palette.bear,
      fillColor: block.dir === 'bull' ? palette.bull : palette.bear,
      width: 0.5,
      fontSize: 10,
    });
  });

  it('rejects unknown facts and unsupported levels; snaps near candle extremes', () => {
    const candles = ranges(bars);
    expect(() =>
      prepareDrawingEdits(
        [{ operation: 'add', type: 'horizontal', price: 2000, factId: 'NOPE' }],
        [],
        [],
        '1h',
        candles,
        { facts: pane.facts },
      ),
    ).toThrow('assistantInvalidAnchor');
    expect(() =>
      prepareDrawingEdits(
        [{ operation: 'add', type: 'horizontal', price: 99_999 }],
        [],
        [],
        '1h',
        candles,
      ),
    ).toThrow('assistantInvalidAnchor');
    const target = bars[40]!;
    const [line] = prepareDrawingEdits(
      [{ operation: 'add', type: 'horizontal', price: target.high + 0.1, text: 'R' }],
      [],
      [],
      '1h',
      candles,
    );
    expect(line!.drawing!.price).toBe(target.high);
    // A price already on a candle value keeps the model's exact number, and an
    // explicit level inside the plausible band (e.g. a round number) is kept.
    const tol = snapTolerance(candles);
    const [exact] = prepareDrawingEdits(
      [{ operation: 'add', type: 'horizontal', price: target.high - tol * 0.01 }],
      [],
      [],
      '1h',
      candles,
    );
    expect(exact!.drawing!.price).toBe(target.high - tol * 0.01);
    const top = Math.max(...candles.map((candle) => candle.high));
    const [explicit] = prepareDrawingEdits(
      [{ operation: 'add', type: 'horizontal', price: top + tol * 4 }],
      [],
      [],
      '1h',
      candles,
    );
    expect(explicit!.drawing!.price).toBe(top + tol * 4);
    const [trend] = prepareDrawingEdits(
      [
        {
          operation: 'add',
          type: 'trendline',
          price: bars[10]!.low - 0.1,
          price2: bars[30]!.low + 0.05,
          time: bars[10]!.time,
          time2: bars[30]!.time,
        },
      ],
      [],
      [],
      '1h',
      candles,
    );
    expect(trend!.drawing).toMatchObject({ price: bars[10]!.low, price2: bars[30]!.low });
    // A free drawing keeps explicitly requested style; fact drawings do not.
    const [styled] = prepareDrawingEdits(
      [
        {
          operation: 'add',
          type: 'horizontal',
          price: target.high,
          color: '#2962ff',
          width: 2,
          lineStyle: 'dashed',
        },
      ],
      [],
      [],
      '1h',
      candles,
    );
    expect(styled!.drawing).toMatchObject({
      color: '#2962ff',
      textColor: '#2962ff',
      width: 2,
      subpixelWidth: false,
      lineStyle: 'dashed',
    });
    expect(() =>
      prepareDrawingEdits(
        [
          {
            operation: 'add',
            type: 'vertical',
            price: bars[10]!.low,
            time: bars.at(-1)!.time + HOUR,
          },
        ],
        [],
        [],
        '1h',
        candles,
      ),
    ).toThrow('assistantInvalidAnchor');
  });

  it('removes duplicates, merges overlapping labels and caps object count', () => {
    const level = bars[40]!.high;
    const edits = prepareDrawingEdits(
      [
        { operation: 'add', type: 'horizontal', price: level, text: 'BSL' },
        { operation: 'add', type: 'horizontal', price: level, text: 'BSL' },
        { operation: 'add', type: 'horizontal', price: bars[41]!.high, text: 'PDH' },
      ],
      [],
      [],
      '1h',
      ranges(bars),
    );
    expect(edits.length).toBeLessThanOrEqual(2);
    expect(edits[0]!.drawing!.text).toContain('BSL');
    const many = bars.slice(0, 14).map((bar) => ({
      operation: 'add' as const,
      type: 'horizontal' as const,
      price: bar.low,
    }));
    expect(() =>
      prepareDrawingEdits(many, [], [], '1h', ranges(bars).slice(0, 14)),
    ).toThrow('assistantTooManyDrawings');
  });

  it('declutters labels at the same price and clears only unlocked AI drawings', () => {
    const drawings: DrawingLine[] = [
      { id: 'zone-ai:1', type: 'horizontal', price: 10, color: '#000000', text: 'BSL' },
      { id: 'zone-ai:2', type: 'horizontal', price: 10.2, color: '#000000', text: 'PDH' },
    ];
    const kept = declutter(drawings, 0.2);
    expect(kept.map((item) => item.text)).toEqual(['BSL · PDH', undefined]);
    expect(
      clearableAiDrawings([
        ...drawings,
        { id: 'zone-ai:3', type: 'horizontal', price: 1, color: '#000000', locked: true },
        { id: 'user', type: 'horizontal', price: 1, color: '#000000' },
      ]).map((item) => item.id),
    ).toEqual(['zone-ai:1', 'zone-ai:2']);
    expect(aiPalette({ up: 'rgba(0,0,0,1)' }).bull).toBe(aiPalette().bull);
    expect(timeframeLabel('15m')).toBe('15m');
    expect(
      factLabel({ id: 'BSL1', kind: 'BSL', price: 1, time: 1, equal: true }, '1h'),
    ).toBe('EQH');
  });
});

describe('Personal AI default model ranking', () => {
  const list = (ids: string[]) => ids.map((id) => ({ id, name: id }));

  it('defaults to the strongest listed model per provider without inventing IDs', () => {
    expect(
      strongestModel(
        'claude',
        list([
          'claude-3-5-haiku-20241022',
          'claude-sonnet-4-20250514',
          'claude-opus-4-1-20250805',
          'claude-3-7-sonnet-20250219',
        ]),
      )?.id,
    ).toBe('claude-opus-4-1-20250805');
    expect(
      strongestModel(
        'gemini',
        list([
          'gemini-2.0-flash',
          'gemini-2.5-flash-lite',
          'gemini-2.5-pro',
          'gemini-1.5-pro',
        ]),
      )?.id,
    ).toBe('gemini-2.5-pro');
    expect(
      strongestModel('openai', list(['gpt-4o-mini', 'gpt-4.1', 'gpt-4.1-mini', 'gpt-4o']))
        ?.id,
    ).toBe('gpt-4.1');
    expect(modelStrength('openai', 'gpt-4.1-nano')).toBeLessThan(
      modelStrength('openai', 'gpt-4.1-mini'),
    );
    expect(strongestModel('openai', [])).toBeUndefined();
  });
});
