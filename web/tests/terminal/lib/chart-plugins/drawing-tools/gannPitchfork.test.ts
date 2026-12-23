import { describe, expect, it } from 'vitest';
import type { GeoCtx } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/common.ts';
import {
  gannRatioLabel,
  GANN_PITCHFORK_TOOLS,
  MAX_CYCLES,
  regressionStats,
  visibleCycles,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/gann-pitchfork.ts';
import {
  CYCLIC_LINES_OPTIONS,
  GANN_BOX_OPTIONS,
  GANN_FAN_OPTIONS,
  GANN_PITCHFORK_TOOL_SETTINGS,
  GANN_SQUARE_OPTIONS,
  PITCHFORK_OPTIONS,
  REGRESSION_TREND_OPTIONS,
  TIME_CYCLES_OPTIONS,
  type GannPitchforkToolType,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/settings/gann-pitchfork.settings.ts';
import { buildExtraDrawing } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extraTools.ts';
import { gannPitchforkToolsVi } from '../../../../../src/features/terminal/i18n/drawing-tools/gann-pitchfork.vi.ts';
import type { DrawingLine } from '../../../../../src/features/terminal/pages/trading/constants.ts';

const VALUES = [2, 4, 5, 4, 5];

const g: GeoCtx = {
  width: 800,
  height: 500,
  distance: (value) => value.toFixed(2),
  price: (value) => value.toFixed(2),
  bars: (from, to) => (to - from) / 60,
  priceToY: (price) => 500 - price,
  closes: () => VALUES.map((value, i) => ({ x: 100 + i * 10, value })),
  candles: () =>
    VALUES.map((value, i) => ({
      x: 100 + i * 10,
      time: i * 60,
      open: value,
      high: value + 10,
      low: value - 10,
      close: value,
    })),
  priceOffset: 0,
};

const anchors = {
  a: { x: 100, y: 300 },
  b: { x: 300, y: 200 },
  c: { x: 300, y: 400 },
};

function drawing(type: GannPitchforkToolType, toolOptions?: Record<string, unknown>) {
  const d: DrawingLine = buildExtraDrawing(
    type,
    { id: type, createdTf: '1m' },
    { time: 0, price: 200 },
    { time: 240, price: 300 },
    { time: 240, price: 100 },
  );

  return toolOptions ? { ...d, toolOptions } : d;
}

const geometry = (type: GannPitchforkToolType, toolOptions?: Record<string, unknown>) =>
  GANN_PITCHFORK_TOOLS[type].geometry(anchors, drawing(type, toolOptions), g)!;

describe('gann/pitchfork option defaults', () => {
  it('registers TradingView-style options for every tool and labels them in Vietnamese', () => {
    const labels = new Set<string>();
    for (const settings of Object.values(GANN_PITCHFORK_TOOL_SETTINGS)) {
      for (const section of settings.options?.schema.sections ?? []) {
        labels.add(section.title);
        for (const option of section.options) {
          labels.add(option.label);
          if (option.hint) {
            labels.add(option.hint);
          }
          if (option.kind === 'select') {
            option.options
              .filter((item) => !item.label.startsWith('('))
              .forEach((item) => labels.add(item.label));
          }
        }
      }
    }
    expect([...labels].filter((label) => !gannPitchforkToolsVi[label])).toEqual([]);
  });

  it('keeps pitchfork variants per stored type with TradingView level enablement', () => {
    const variants = Object.fromEntries(
      (
        [
          'pitchfork',
          'schiff-pitchfork',
          'modified-schiff-pitchfork',
          'inside-pitchfork',
        ] as const
      ).map((type) => [
        type,
        GANN_PITCHFORK_TOOL_SETTINGS[type]!.options!.defaults().variant,
      ]),
    );
    expect(variants).toEqual({
      pitchfork: 'andrews',
      'schiff-pitchfork': 'schiff',
      'modified-schiff-pitchfork': 'modified',
      'inside-pitchfork': 'inside',
    });
    const levels = PITCHFORK_OPTIONS.defaults().levels;
    expect(levels.map((level) => level.value)).toEqual([
      0.25, 0.382, 0.5, 0.618, 0.75, 1, 1.5, 1.75, 2,
    ]);
    expect(levels.filter((level) => level.enabled).map((level) => level.value)).toEqual([
      1,
    ]);
    expect(PITCHFORK_OPTIONS.defaults()).toMatchObject({
      extendLines: true,
      extendBackward: false,
      background: true,
      median: { enabled: true },
    });
  });

  it('defaults regression, Gann and cycle options to the previous rendering', () => {
    expect(REGRESSION_TREND_OPTIONS.defaults()).toMatchObject({
      source: 'close',
      useUpperDeviation: true,
      upperDeviation: 2,
      useLowerDeviation: true,
      lowerDeviation: 2,
      extendLeft: false,
      extendRight: false,
      pearsonsR: false,
      background: true,
    });
    expect(GANN_BOX_OPTIONS.defaults()).toMatchObject({
      angles: false,
      reverse: false,
      background: true,
      labelsLeft: true,
      labelsTop: true,
      labelsRight: false,
      labelsBottom: false,
    });
    expect(GANN_BOX_OPTIONS.defaults().priceLevels).toHaveLength(7);
    expect(GANN_SQUARE_OPTIONS.defaults()).toMatchObject({
      fans: true,
      arcs: true,
      labels: false,
    });
    expect(GANN_FAN_OPTIONS.defaults().angles.map((level) => level.value)).toEqual([
      1 / 8,
      1 / 4,
      1 / 3,
      1 / 2,
      1,
      2,
      3,
      4,
      8,
    ]);
    expect(CYCLIC_LINES_OPTIONS.defaults().cycleLine.width).toBe(1);
    expect(TIME_CYCLES_OPTIONS.defaults()).toMatchObject({
      baseline: true,
      background: true,
    });
  });
});

describe('gann geometry', () => {
  it('draws the gann box levels and honours level, label, angle and reverse options', () => {
    const base = geometry('gann-box');
    expect(base.strokes).toHaveLength(14);
    expect(base.texts).toHaveLength(14);
    expect(base.fills).toHaveLength(1);

    const priceLevels = GANN_BOX_OPTIONS.defaults().priceLevels.map((level) => ({
      ...level,
      enabled: level.value !== 0.5,
    }));
    const edited = geometry('gann-box', {
      priceLevels,
      labelsLeft: false,
      labelsRight: true,
      angles: true,
      reverse: true,
      zoneBackground: true,
    });
    // 7 time lines + 6 price lines + angles to every level off the origin corner.
    expect(edited.strokes).toHaveLength(7 + 6 + 5 + 6);
    expect(edited.texts.filter((text) => text.align === 'right')).toHaveLength(0);
    expect(edited.texts.filter((text) => text.align === 'left')).toHaveLength(6);
    // Reverse puts level 0 at the second corner.
    const zero = edited.strokes.find((stroke) => stroke.pts[0]!.x === stroke.pts[1]!.x)!;
    expect(zero.pts[0]!.x).toBe(anchors.b.x);
    expect(edited.fills).toHaveLength(5);
  });

  it('toggles gann square fans, arcs, background and labels', () => {
    expect(geometry('gann-square').strokes).toHaveLength(13);
    const bare = geometry('gann-square', {
      fans: false,
      arcs: false,
      background: false,
      labels: true,
    });
    expect(bare.strokes).toHaveLength(10);
    expect(bare.fills).toHaveLength(0);
    expect(bare.texts).toHaveLength(10);
  });

  it('draws gann fan angles with labels, disabled angles and background zones', () => {
    expect(gannRatioLabel(1 / 8)).toBe('1/8');
    expect(gannRatioLabel(1 / 3)).toBe('1/3');
    expect(gannRatioLabel(4)).toBe('4/1');
    const base = geometry('gann-fan');
    expect(base.strokes).toHaveLength(9);
    expect(base.texts.map((text) => text.text)).toContain('1/1');
    const angles = GANN_FAN_OPTIONS.defaults().angles.map((level) => ({
      ...level,
      enabled: level.value !== 8,
    }));
    const edited = geometry('gann-fan', {
      angles,
      labels: false,
      background: true,
      backgroundOpacity: 25,
    });
    expect(edited.strokes).toHaveLength(8);
    expect(edited.texts).toHaveLength(0);
    expect(edited.fills).toHaveLength(7);
    expect(edited.fills[0]!.alpha).toBe(0.25);
  });
});

describe('pitchfork geometry', () => {
  it('renders median and tines by default with the drawing colour', () => {
    const geo = geometry('pitchfork');
    expect(geo.strokes).toHaveLength(4);
    expect(geo.strokes[1]!.pts[0]).toEqual(anchors.b);
    // Unstored median/tines read the drawing colour, width and pattern.
    const d = drawing('pitchfork');
    expect(geo.strokes[1]!.color).toBe(d.color);
    expect(geo.strokes[0]).toMatchObject({
      color: d.color,
      width: d.width ?? 1.5,
      style: d.lineStyle ?? 'solid',
    });
    expect(geo.fills).toHaveLength(1);
  });

  it('adds enabled levels, styles the median and fills zones', () => {
    const levels = PITCHFORK_OPTIONS.defaults().levels.map((level) => ({
      ...level,
      enabled: level.value === 0.5 || level.value === 1 || level.value === 2,
    }));
    const geo = geometry('pitchfork', {
      levels,
      median: { enabled: true, color: '#00ff00', width: 3, style: 'dotted' },
    });
    // Median + 3 levels × 2 sides + b–c line.
    expect(geo.strokes).toHaveLength(1 + 6 + 1);
    // The median colour is the drawing colour (quick toolbar); width/pattern stored.
    expect(geo.strokes[0]).toMatchObject({
      color: drawing('pitchfork').color,
      width: 3,
      style: 'dotted',
    });
    // Level 0.5 on the upper side starts halfway from the median point to b.
    expect(geo.strokes[1]!.pts[0]).toEqual({ x: 300, y: 250 });
    // Level 2 doubles the offset: 300 + 2 × (200 − 300).
    expect(geo.strokes[5]!.pts[0]).toEqual({ x: 300, y: 100 });
    expect(geo.strokes[7]!.pts).toEqual([
      { x: 300, y: 100 },
      { x: 300, y: 500 },
    ]);
    expect(geo.fills).toHaveLength(6);
  });

  it('switches variant, hides the median and stops at the handle length', () => {
    const geo = geometry('pitchfork', {
      variant: 'schiff',
      median: { enabled: false, color: '#f23645', width: 1, style: 'solid' },
      extendLines: false,
      background: false,
    });
    expect(geo.fills).toHaveLength(0);
    // Schiff handle, two tines, b–c line.
    expect(geo.strokes).toHaveLength(4);
    expect(geo.strokes[0]).toMatchObject({
      style: 'dashed',
      pts: [anchors.a, { x: 100, y: 250 }],
    });
    // Tine ends one handle length (origin → median) beyond b.
    expect(geo.strokes[1]!.pts).toEqual([anchors.b, { x: 500, y: 250 }]);
  });

  it('extends lines backward when requested', () => {
    const geo = geometry('inside-pitchfork', { extendBackward: true });
    const inside = geo.strokes[0]!;
    expect(inside.style).toBe('dashed');
    expect(inside.pts[0]!.x).toBeLessThan(-100);
  });
});

describe('regression trend', () => {
  it('computes slope, intercept, deviation and Pearson R', () => {
    const stats = regressionStats(VALUES);
    expect(stats.slope).toBeCloseTo(0.6, 10);
    expect(stats.intercept).toBeCloseTo(2.8, 10);
    expect(stats.deviation).toBeCloseTo(Math.sqrt(0.48), 10);
    expect(stats.pearsonR).toBeCloseTo(6 / Math.sqrt(60), 10);
    expect(regressionStats([1, 2, 3]).pearsonR).toBeCloseTo(1, 10);
    expect(regressionStats([3, 3, 3]).pearsonR).toBe(0);
  });

  it('places deviation channels, Pearson R label and extensions', () => {
    const deviation = Math.sqrt(0.48);
    const base = geometry('regression-trend');
    expect(base.strokes).toHaveLength(3);
    expect(base.strokes[0]!.style).toBe('dashed');
    expect(base.strokes[1]!.pts[0]!.y).toBeCloseTo(500 - (2.8 + 2 * deviation), 8);

    const geo = geometry('regression-trend', {
      upperDeviation: 3,
      useLowerDeviation: false,
      extendRight: true,
      pearsonsR: true,
    });
    expect(geo.strokes).toHaveLength(2);
    expect(geo.strokes[1]!.pts[0]!.y).toBeCloseTo(500 - (2.8 + 3 * deviation), 8);
    expect(geo.strokes[0]!.pts[1]!.x).toBeGreaterThan(g.width);
    expect(geo.strokes[0]!.pts[0]!.x).toBe(100);
    expect(geo.texts[0]!.text).toBe((6 / Math.sqrt(60)).toFixed(4));
    // Handles stay on the anchored segment.
    expect(geo.handles.map((handle) => handle.x)).toEqual([100, 140]);
  });

  it('reads the selected candle source and styles base/up/down lines', () => {
    const geo = geometry('regression-trend', {
      source: 'high',
      baseLine: { enabled: false, color: '#000000', width: 1, style: 'solid' },
      upLine: { enabled: true, color: '#00ff00', width: 2, style: 'dotted' },
      background: false,
    });
    expect(geo.fills).toHaveLength(0);
    expect(geo.strokes).toHaveLength(2);
    expect(geo.strokes[0]).toMatchObject({ color: '#00ff00', width: 2, style: 'dotted' });
    // High = close + 10 shifts the channel 10 price units up.
    const deviation = Math.sqrt(0.48);
    expect(geo.strokes[0]!.pts[0]!.y).toBeCloseTo(500 - (12.8 + 2 * deviation), 8);
  });
});

describe('cycle geometry', () => {
  it('keeps width 1 by default and applies stored cycle line styles', () => {
    expect(geometry('cyclic-lines').strokes[0]).toMatchObject({ width: 1 });
    expect(geometry('cyclic-lines').strokes[0]!.color).toBe(
      drawing('cyclic-lines').color,
    );
    const styled = geometry('cyclic-lines', {
      cycleLine: { color: '#ff0000', width: 3, style: 'dashed' },
    });
    // Colour is the drawing colour; width and pattern come from the option.
    expect(styled.strokes[0]).toMatchObject({
      color: drawing('cyclic-lines').color,
      width: 3,
      style: 'dashed',
    });
  });

  it('stays bounded and keeps far-away cycles visible', () => {
    expect(visibleCycles(0, 2, -20, 820)).toEqual([-10, 410]);
    const [lo, hi] = visibleCycles(-1e9, 0.001, 0, 800);
    expect(hi - lo + 1).toBe(MAX_CYCLES);
    expect(visibleCycles(Number.NaN, 5, 0, 800)).toEqual([0, -1]);
    expect(visibleCycles(10, 0, 0, 800)).toEqual([0, -1]);
    // Anchor 10 000 px left of the pane: the lines still cover the pane.
    const far = GANN_PITCHFORK_TOOLS['cyclic-lines'].geometry(
      { a: { x: -10_000, y: 100 }, b: { x: -9_990, y: 100 }, c: null },
      drawing('cyclic-lines'),
      g,
    )!;
    expect(far.strokes.length).toBeGreaterThan(70);
    expect(far.strokes.length).toBeLessThanOrEqual(MAX_CYCLES);
    expect(
      far.strokes.every((s) => s.pts[0]!.x >= -20 && s.pts[0]!.x <= g.width + 20),
    ).toBe(true);
    const tiny = GANN_PITCHFORK_TOOLS['time-cycles'].geometry(
      { a: { x: -1e7, y: 100 }, b: { x: -1e7 + 2, y: 80 }, c: null },
      drawing('time-cycles'),
      g,
    )!;
    expect(tiny.strokes.length).toBeGreaterThan(300);
    expect(tiny.strokes.length).toBeLessThanOrEqual(MAX_CYCLES + 1);
  });

  it('toggles time cycle fill and baseline', () => {
    const base = geometry('time-cycles');
    expect(base.fills.length).toBeGreaterThan(0);
    const bare = geometry('time-cycles', { background: false, baseline: false });
    expect(bare.fills).toHaveLength(0);
    expect(bare.strokes).toHaveLength(base.strokes.length - 1);
  });

  it('draws the sine line with the generic drawing line style', () => {
    const stroke = geometry('sine-line').strokes[0]!;
    expect(stroke.color).toBeUndefined();
    expect(stroke.width).toBeUndefined();
    expect(stroke.style).toBeUndefined();
  });
});

describe('dialog values for drawings without stored options', () => {
  const legacy = (type: GannPitchforkToolType) => ({
    ...drawing(type),
    color: '#123456',
    width: 2.5,
    lineStyle: 'dashed' as const,
  });

  it('reads the drawing-following strokes the geometry renders', () => {
    const fork = PITCHFORK_OPTIONS.read(legacy('pitchfork'));
    expect(fork.median).toEqual({
      enabled: true,
      color: '#123456',
      width: 2.5,
      style: 'dashed',
    });
    expect(fork.levels.find((level) => level.value === 1)!.color).toBe('#123456');
    const regression = REGRESSION_TREND_OPTIONS.read(legacy('regression-trend'));
    expect(regression.baseLine).toMatchObject({ color: '#123456', style: 'dashed' });
    expect(regression.upLine).toMatchObject({ color: '#123456', width: 2.5 });
    expect(GANN_SQUARE_OPTIONS.read(legacy('gann-square')).levels[0]!.color).toBe(
      '#123456',
    );
    expect(CYCLIC_LINES_OPTIONS.read(legacy('cyclic-lines')).cycleLine).toEqual({
      color: '#123456',
      width: 1,
      style: 'dashed',
    });
    expect(TIME_CYCLES_OPTIONS.read(legacy('time-cycles')).cycleLine.color).toBe(
      '#123456',
    );
  });

  it('keeps following the drawing for unedited keys and syncs bound colours', () => {
    const d = legacy('pitchfork');
    const patch = PITCHFORK_OPTIONS.patch(d, { extendBackward: true });
    expect(Object.keys(patch.toolOptions!)).toEqual(['extendBackward']);
    const recoloured = { ...d, ...patch, color: '#abcdef' };
    expect(PITCHFORK_OPTIONS.read(recoloured).median.color).toBe('#abcdef');
    // Editing the median colour in the dialog writes the drawing colour.
    const median = { enabled: true, color: '#00ff00', width: 3, style: 'solid' as const };
    expect(PITCHFORK_OPTIONS.patch(d, { median })).toMatchObject({ color: '#00ff00' });
    // The quick toolbar colour still recolours a stored median.
    const stored = { ...d, toolOptions: { median }, color: '#fedcba' };
    expect(
      GANN_PITCHFORK_TOOLS.pitchfork.geometry(anchors, stored, g)!.strokes[0],
    ).toMatchObject({ color: '#fedcba', width: 3 });
  });

  it('ignores invalid stored values and drawing fields without crashing', () => {
    const broken = {
      ...drawing('pitchfork'),
      width: Number.NaN,
      lineStyle: 'zigzag' as never,
      toolOptions: { median: 'x', levels: [{ value: 'a' }, null, { value: 1e9 }] },
    };
    const geo = GANN_PITCHFORK_TOOLS.pitchfork.geometry(anchors, broken, g)!;
    expect(geo.strokes.length).toBeGreaterThan(0);
    expect(PITCHFORK_OPTIONS.read({ ...broken, toolOptions: {} }).median).toMatchObject({
      width: 1.5,
      style: 'solid',
    });
    for (const type of Object.keys(GANN_PITCHFORK_TOOLS) as GannPitchforkToolType[]) {
      const d = {
        ...drawing(type),
        toolOptions: { levels: 5, angles: 'x', cycleLine: null, priceLevels: [{}] },
      };
      expect(() => GANN_PITCHFORK_TOOLS[type].geometry(anchors, d, g)).not.toThrow();
    }
  });
});
