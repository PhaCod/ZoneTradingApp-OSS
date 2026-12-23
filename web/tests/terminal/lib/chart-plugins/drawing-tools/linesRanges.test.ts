import { describe, expect, it } from 'vitest';
import {
  buildExtraDrawing,
  extraGeometry,
  type GeoCtx,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extraTools.ts';
import {
  extendSegment,
  forecastOutcome,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/lines-ranges.ts';
import {
  compactVolume,
  priceLine,
  rangeVolume,
  tickSize,
  timeLine,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/lines-ranges-stats.ts';
import type { AnyToolOptions } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/options.ts';
import {
  DATE_RANGE_OPTIONS,
  FORECAST_OPTIONS,
  INFO_LINE_OPTIONS,
  PRICE_RANGE_OPTIONS,
  LINES_RANGES_TOOL_SETTINGS,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/settings/lines-ranges.settings.ts';
import { toolDialogVi } from '../../../../../src/features/terminal/i18n/drawing-tools/dialog.vi.ts';
import { fibToolsVi } from '../../../../../src/features/terminal/i18n/drawing-tools/fib.vi.ts';
import { gannPitchforkToolsVi } from '../../../../../src/features/terminal/i18n/drawing-tools/gann-pitchfork.vi.ts';
import { linesRangesToolsVi } from '../../../../../src/features/terminal/i18n/drawing-tools/lines-ranges.vi.ts';
import { shapesAnnotationsToolsVi } from '../../../../../src/features/terminal/i18n/drawing-tools/shapes-annotations.vi.ts';
import { volumeToolsVi } from '../../../../../src/features/terminal/i18n/drawing-tools/volume.vi.ts';
import { FIB_TOOL_SETTINGS } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/settings/fib.settings.ts';
import { GANN_PITCHFORK_TOOL_SETTINGS } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/settings/gann-pitchfork.settings.ts';
import { SHAPES_ANNOTATIONS_TOOL_SETTINGS } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/settings/shapes-annotations.settings.ts';
import { drawingToolsVi } from '../../../../../src/features/terminal/i18n/drawing-tools/index.ts';
import {
  terminalCatalogVi,
  terminalVi,
} from '../../../../../src/features/terminal/i18n/vi.ts';
import type {
  DrawingLine,
  ExtraDrawingType,
} from '../../../../../src/features/terminal/pages/trading/constants.ts';

const g: GeoCtx = {
  width: 800,
  height: 500,
  distance: (value) => value.toFixed(2),
  price: (value) => value.toFixed(2),
  bars: (from, to) => (to - from) / 60,
  priceToY: (price) => 500 - price,
  closes: () => [],
  candles: (from, to) =>
    Array.from(
      { length: Math.max(0, Math.floor((Math.min(to, 1800) - from) / 60) + 1) },
      (_, i) => ({
        x: 100 + i * 10,
        time: from + i * 60,
        open: 200 + i,
        high: 210 + i,
        low: 190 + i,
        close: 200 + i + (i % 2 ? 4 : -4),
        volume: 100 + i * 10,
      }),
    ),
  priceOffset: 0,
};

const anchors = {
  a: { x: 100, y: 300 },
  b: { x: 300, y: 200 },
  c: { x: 200, y: 360 },
};

function drawing(type: ExtraDrawingType, toolOptions?: Record<string, unknown>) {
  const d = buildExtraDrawing(
    type,
    { id: type, createdTf: '1m' },
    { time: 0, price: 200 },
    { time: 1200, price: 300 },
    { time: 600, price: 140 },
  );

  return toolOptions ? { ...d, toolOptions } : d;
}

function geo(
  type: ExtraDrawingType,
  toolOptions?: Record<string, unknown>,
  ctx: Partial<GeoCtx> = {},
  d: DrawingLine = drawing(type, toolOptions),
) {
  return extraGeometry(d, anchors, { ...g, ...ctx })!;
}

const texts = (type: ExtraDrawingType, options?: Record<string, unknown>) =>
  geo(type, options).texts.map((text) => text.text);

describe('lines/ranges stats helpers', () => {
  const d = drawing('info-line');

  it('formats each price part independently', () => {
    expect(priceLine(d, g, { change: true, percent: true, ticks: false })).toBe(
      '+100.00 (50.00%)',
    );
    expect(priceLine(d, g, { change: false, percent: true, ticks: false })).toBe(
      '+50.00%',
    );
    expect(priceLine(d, g, { change: true, percent: false, ticks: true })).toBe(
      '+100.00 +10000 ticks',
    );
    expect(
      priceLine({ ...d, price2: 150 }, g, { change: true, percent: true, ticks: true }),
    ).toBe('−50.00 (-25.00%) -5000 ticks');
  });

  it('uses the series tick size before the formatter precision', () => {
    expect(tickSize(g)).toBe(0.01);
    expect(tickSize({ ...g, minMove: 0.25 })).toBe(0.25);
    expect(
      priceLine(
        d,
        { ...g, minMove: 0.25 },
        { change: false, percent: false, ticks: true },
      ),
    ).toBe('+400 ticks');
  });

  it('formats bars and time span independently', () => {
    expect(timeLine(d, g, { bars: true, span: true })).toBe('20 bars, 20m');
    expect(timeLine(d, g, { bars: false, span: true })).toBe('20m');
    expect(timeLine(d, g, { bars: true, span: false })).toBe('20 bars');
  });

  it('sums range volume from the candles between the anchors', () => {
    // 21 bars (0..1200 step 60) with volumes 100 + i * 10.
    expect(rangeVolume(d, g)).toBe(4200);
    expect(rangeVolume({ ...d, time: 1200, time2: 0 }, g)).toBe(4200);
    expect(
      rangeVolume(d, {
        ...g,
        candles: (from, to) => g.candles(from, to).map(({ volume: _, ...bar }) => bar),
      }),
    ).toBeNull();
    expect(compactVolume(4200)).toBe('4.2K');
    expect(compactVolume(1_234_567)).toBe('1.23M');
    expect(compactVolume(12)).toBe('12');
  });
});

describe('info line and trend angle', () => {
  it('keeps the original stats rows by default', () => {
    const result = geo('info-line');
    expect(result.strokes).toHaveLength(1);
    expect(result.texts.map((text) => text.text)).toEqual([
      '+100.00 (50.00%)',
      '20 bars, 20m',
      '26.6°',
    ]);
    expect(result.texts[0]).toMatchObject({ x: 310, align: 'left' });
  });

  it('honours every stats toggle', () => {
    expect(
      texts('info-line', {
        showPriceRange: false,
        showTicks: true,
        showBars: false,
        showDistance: true,
        showAngle: false,
      }),
    ).toEqual(['+50.00% +10000 ticks', '20m', '224 px']);
  });

  it('places stats left, centre or right', () => {
    expect(geo('info-line', { statsPosition: 'left' }).texts[0]).toMatchObject({
      x: 90,
      align: 'right',
    });
    expect(geo('info-line', { statsPosition: 'center' }).texts[0]).toMatchObject({
      x: 200,
      align: 'center',
    });
  });

  it('hides stats unless active when always show stats is off', () => {
    expect(geo('info-line', { alwaysShowStats: false }).texts).toHaveLength(0);
    expect(
      geo('info-line', { alwaysShowStats: false }, { active: true }).texts,
    ).toHaveLength(3);
    expect(geo('trend-angle', { alwaysShowStats: false }).texts).toHaveLength(0);
  });

  it('draws arrow ends, extensions, middle point and price labels', () => {
    const result = geo('info-line', {
      leftEnd: 'arrow',
      rightEnd: 'arrow',
      extendLeft: true,
      extendRight: true,
      middlePoint: true,
      priceLabels: true,
    });
    expect(result.strokes[0]).toMatchObject({ arrowStart: true, arrowEnd: true });
    const [left, right] = [result.strokes[1]!, result.strokes[2]!];
    expect(left.pts[1]).toEqual(anchors.a);
    expect(left.pts[0]!.x).toBeLessThan(-500);
    expect(right.pts[0]).toEqual(anchors.b);
    expect(right.pts[1]!.x).toBeGreaterThan(1300);
    expect(result.fills).toHaveLength(1);
    expect(result.texts.map((text) => text.text)).toContain('300.00');
  });

  it('extends by visual side regardless of point order', () => {
    const [p, q] = extendSegment(anchors.b, anchors.a, true, false, g);
    expect(p).toBe(anchors.b);
    expect(q.x).toBeLessThan(anchors.a.x);
  });

  it('trend angle keeps its angle label and adds optional stats', () => {
    expect(texts('trend-angle')).toEqual(['26.6°']);
    expect(texts('trend-angle', { showAngle: false, showPriceRange: true })).toEqual([
      '+100.00',
    ]);
  });

  it('renders free text with its font options', () => {
    const text = geo('info-line', {
      text: 'Note',
      fontSize: 16,
      bold: true,
      italic: true,
      textAlign: 'right',
      textPosition: 'bottom',
    }).texts.at(-1);
    expect(text).toMatchObject({
      text: 'Note',
      size: 16,
      bold: true,
      italic: true,
      align: 'right',
      baseline: 'top',
      x: 300,
      y: 206,
    });
  });
});

describe('levels and channels', () => {
  it('horizontal ray and cross line add price labels and text', () => {
    expect(geo('horizontal-ray').texts).toHaveLength(0);
    const ray = geo('horizontal-ray', {
      showPriceLabel: true,
      text: 'R',
      textAlign: 'left',
    });
    expect(ray.texts.map((text) => text.text)).toEqual(['200.00', 'R']);
    expect(ray.texts[1]).toMatchObject({ x: 100, align: 'left' });
    expect(geo('cross-line', { showPriceLabel: true }).texts[0]).toMatchObject({
      x: 794,
      text: '200.00',
    });
  });

  it('channels keep the original geometry by default', () => {
    const flat = geo('flat-top-bottom');
    expect(flat.fills).toHaveLength(1);
    expect(flat.strokes).toHaveLength(2);
    expect(flat.strokes[1]!.pts).toEqual([
      { x: 100, y: 360 },
      { x: 300, y: 360 },
    ]);
  });

  it('channels honour middle line, background, extension and labels', () => {
    const result = geo('disjoint-channel', {
      middleLine: { enabled: true, color: '#00ff00', width: 2, style: 'dotted' },
      showBackground: false,
      extendRight: true,
      priceLabels: true,
    });
    expect(result.fills).toHaveLength(0);
    expect(result.strokes).toHaveLength(3);
    expect(result.strokes[2]).toMatchObject({
      color: '#00ff00',
      width: 2,
      style: 'dotted',
    });
    expect(result.strokes[0]!.pts[0]).toEqual(anchors.a);
    expect(result.strokes[0]!.pts[1]!.x).toBeGreaterThan(1000);
    expect(result.texts.map((text) => text.text)).toEqual([
      '200.00',
      '300.00',
      '140.00',
      '40.00',
    ]);
    expect(result.handles[2]).toMatchObject({ x: 100, y: 360, priceKey: 'price3' });
  });
});

describe('ranges', () => {
  it('keeps the original label by default', () => {
    expect(texts('date-price-range')).toEqual(['+100.00 (50.00%)\n20 bars, 20m']);
    expect(texts('price-range')).toEqual(['+100.00 (50.00%)']);
    expect(texts('date-range')).toEqual(['20 bars, 20m']);
  });

  it('adds the summed volume and other stats rows', () => {
    expect(texts('date-range', { showVolume: true, showBars: false })).toEqual([
      '20m\nVol 4.2K',
    ]);
    expect(
      texts('date-price-range', {
        showPercent: false,
        showTicks: true,
        showVolume: true,
      }),
    ).toEqual(['+100.00 +10000 ticks\n20 bars, 20m\nVol 4.2K']);
  });

  it('honours border, background, label colours and extension', () => {
    const result = geo('price-range', {
      border: { enabled: true, color: '#123456', width: 2, style: 'dashed' },
      showBackground: false,
      extendRight: true,
      labelBackground: { enabled: true, color: '#abcdef', width: 1, style: 'solid' },
      labelTextColor: { color: '#000000', opacity: 1 },
    });
    expect(result.fills).toHaveLength(0);
    const border = result.strokes.at(-1)!;
    expect(border).toMatchObject({ closed: true, color: '#123456', style: 'dashed' });
    expect(Math.max(...border.pts.map((p) => p.x))).toBe(820);
    expect(result.strokes[0]!.pts[1]!.x).toBe(820);
    expect(result.texts[0]).toMatchObject({ box: '#abcdef', color: '#000000' });
    const date = geo('date-range', { extendTop: true });
    expect(date.strokes[0]!.pts[0]!.y).toBe(-20);
  });
});

describe('forecast and projection', () => {
  it('evaluates the forecast outcome from later bars', () => {
    const d = drawing('forecast');
    expect(forecastOutcome(d, g)).toBe('failure');
    expect(forecastOutcome({ ...d, price2: 215 }, g)).toBe('success');
    expect(forecastOutcome({ ...d, time2: 3000 }, g)).toBe('pending');
    expect(forecastOutcome({ ...d, price2: 185 }, g)).toBe('failure');
  });

  it('colours the target by direction by default and by outcome when asked', () => {
    expect(geo('forecast').strokes[3]!.color).toBe('#089981');
    const outcome = geo('forecast', {
      colorBy: 'outcome',
      failureColor: { color: '#111111', opacity: 1 },
      sourceColor: { enabled: true, color: '#222222', width: 1, style: 'solid' },
      labelTextColor: { color: '#333333', opacity: 1 },
      showBackground: true,
    });
    expect(outcome.strokes[3]!.color).toBe('#111111');
    expect(outcome.strokes[2]!.color).toBe('#222222');
    expect(outcome.texts[0]).toMatchObject({ box: '#111111', color: '#333333' });
    expect(outcome.fills).toHaveLength(1);
    expect(geo('forecast', { showLabel: false }).texts).toHaveLength(0);
  });

  it('projection fills by direction and can hide border and labels', () => {
    expect(geo('projection').fills[0]!.color).toBeUndefined();
    const result = geo('projection', {
      colorByDirection: true,
      showBorder: false,
      showLabels: false,
    });
    expect(result.fills[0]).toMatchObject({ color: '#089981', alpha: 0.2 });
    expect(result.strokes).toHaveLength(0);
    expect(result.texts).toHaveLength(0);
  });
});

describe('bars pattern', () => {
  it('copies candles with wick strokes and body fills by default', () => {
    const result = geo('bars-pattern');
    // Guide line + one wick per bar (21 bars between the anchors).
    expect(result.strokes).toHaveLength(22);
    expect(result.fills).toHaveLength(21);
    // The first close (196) starts at C.
    expect(result.strokes[1]!.pts[0]).toEqual({ x: 200, y: 360 - 14 });
  });

  it('draws HL bars, OC bars and close lines', () => {
    const hl = geo('bars-pattern', { mode: 'hl-bars' });
    expect(hl.fills).toHaveLength(0);
    expect(hl.strokes).toHaveLength(22);
    const oc = geo('bars-pattern', { mode: 'oc-bars' });
    expect(oc.strokes[1]!.pts).toEqual([
      // Open 200 sits 4 above the first close 196.
      { x: 200, y: 360 - 4 },
      { x: 200, y: 360 },
    ]);
    const line = geo('bars-pattern', { mode: 'line-close' });
    expect(line.strokes).toHaveLength(2);
    expect(line.strokes[1]!.pts).toHaveLength(21);
    expect(line.strokes[1]!.pts[0]).toEqual({ x: 200, y: 360 });
  });

  it('mirrors time and flips prices', () => {
    const mirrored = geo('bars-pattern', { mode: 'line-close', mirrored: true });
    const pts = mirrored.strokes[1]!.pts;
    // Last bar (close 216) plotted first at C, earlier bars to its right.
    expect(pts[0]).toEqual({ x: 200, y: 360 });
    expect(pts[1]).toEqual({ x: 210, y: 360 + 216 - 223 });
    const flipped = geo('bars-pattern', { mode: 'line-close', flipped: true });
    // Second close 205 is 9 above the first (196); flipped it plots 9 below C.
    expect(flipped.strokes[1]!.pts[1]).toEqual({ x: 210, y: 369 });
  });
});

describe('lines/ranges options', () => {
  it('falls back to defaults for invalid values and keeps unknown keys on reset', () => {
    const d = drawing('info-line', {
      statsPosition: 'diagonal',
      fontSize: 400,
      foreign: 1,
    });
    expect(INFO_LINE_OPTIONS.read(d)).toMatchObject({
      statsPosition: 'right',
      fontSize: 48,
    });
    expect(INFO_LINE_OPTIONS.reset(d)).toEqual({ toolOptions: { foreign: 1 } });
    expect(DATE_RANGE_OPTIONS.patch(d, { showVolume: true }).toolOptions).toMatchObject({
      foreign: 1,
      showVolume: true,
    });
  });

  it('registers options for every lane tool', () => {
    expect(Object.keys(LINES_RANGES_TOOL_SETTINGS).sort()).toEqual(
      [
        'bars-pattern',
        'cross-line',
        'date-price-range',
        'date-range',
        'disjoint-channel',
        'flat-top-bottom',
        'forecast',
        'horizontal-ray',
        'info-line',
        'price-range',
        'projection',
        'trend-angle',
      ].sort(),
    );
  });

  it('translates every label, hint, heading and choice into Vietnamese', () => {
    const vi = (label: string) =>
      terminalVi[label] ?? terminalCatalogVi[label] ?? drawingToolsVi[label];
    const missing = new Set<string>();
    for (const settings of Object.values(LINES_RANGES_TOOL_SETTINGS)) {
      const options = settings.options as AnyToolOptions;
      for (const section of options.schema.sections) {
        const labels = [
          section.title,
          ...section.options.flatMap((option) => [
            option.label,
            ...(option.hint ? [option.hint] : []),
            ...(option.kind === 'select' ? option.options.map((item) => item.label) : []),
            ...(option.kind === 'text' && option.placeholder ? [option.placeholder] : []),
          ]),
        ];
        labels.filter((label) => !vi(label)).forEach((label) => missing.add(label));
      }
    }
    expect([...missing]).toEqual([]);
  });
});

describe('lines/ranges review regressions', () => {
  it('shows the line colour in unchecked custom-colour rows', () => {
    const range = { ...drawing('price-range'), color: '#123456' };
    expect(PRICE_RANGE_OPTIONS.read(range).labelBackground).toMatchObject({
      enabled: false,
      color: '#123456',
    });
    const custom = {
      ...range,
      toolOptions: {
        labelBackground: { enabled: true, color: '#ff0000', width: 1, style: 'solid' },
      },
    };
    expect(PRICE_RANGE_OPTIONS.read(custom).labelBackground.color).toBe('#ff0000');
    // Editing an unchecked row never rewrites the drawing colour.
    expect(
      PRICE_RANGE_OPTIONS.patch(range, {
        labelBackground: { enabled: false, color: '#00ff00', width: 1, style: 'solid' },
      }),
    ).not.toHaveProperty('color');
    const forecast = { ...drawing('forecast'), color: '#654321' };
    expect(FORECAST_OPTIONS.read(forecast).sourceColor.color).toBe('#654321');
    // The rendered label box uses the colour the dialog shows.
    const box = extraGeometry(range, anchors, g)!.texts.at(-1)!.box;
    expect(box).toBe(PRICE_RANGE_OPTIONS.read(range).labelBackground.color);
  });

  it('extends by screen side like the built-in trend line', () => {
    const p = { x: 300, y: 200 };
    const q = { x: 100, y: 300 };
    const [p1, q1] = extendSegment(p, q, false, true, g);
    expect(p1.x).toBeGreaterThan(g.width);
    expect(q1).toBe(q);
  });

  it('never throws on malicious stored options', () => {
    for (const type of Object.keys(LINES_RANGES_TOOL_SETTINGS) as ExtraDrawingType[]) {
      const d = drawing(type, {
        text: { evil: true },
        fontSize: Number.POSITIVE_INFINITY,
        textAlign: '<script>',
        border: 'x',
        labelBackground: [1, 2],
        middleLine: { enabled: true, width: -1, color: 'url(x)' },
        mode: 'line-__proto__',
        statsPosition: null,
      });
      expect(() => geo(type, undefined, {}, d), type).not.toThrow();
    }
  });
});

describe('geometry-tool Vietnamese dictionaries', () => {
  const groups = {
    dialog: toolDialogVi,
    volume: volumeToolsVi,
    fib: fibToolsVi,
    gannPitchfork: gannPitchforkToolsVi,
    linesRanges: linesRangesToolsVi,
    shapesAnnotations: shapesAnnotationsToolsVi,
  };

  it('gives keys shared by several lane files the same translation', () => {
    const seen = new Map<string, Map<string, string[]>>();
    for (const [group, dictionary] of Object.entries(groups)) {
      for (const [key, value] of Object.entries(dictionary)) {
        const byValue = seen.get(key) ?? new Map<string, string[]>();
        byValue.set(value, [...(byValue.get(value) ?? []), group]);
        seen.set(key, byValue);
      }
    }
    const conflicts = [...seen]
      .filter(([, byValue]) => byValue.size > 1)
      .map(([key, byValue]) => `${key}: ${JSON.stringify(Object.fromEntries(byValue))}`);
    expect(conflicts).toEqual([]);
  });

  it('translates every fib, gann/pitchfork, lines and shapes label as shown', () => {
    // Same precedence as useTerminalText: terminal dictionaries win.
    const vi = (label: string) =>
      terminalVi[label] ?? terminalCatalogVi[label] ?? drawingToolsVi[label];
    const missing = new Set<string>();
    const lanes = [
      FIB_TOOL_SETTINGS,
      GANN_PITCHFORK_TOOL_SETTINGS,
      LINES_RANGES_TOOL_SETTINGS,
      SHAPES_ANNOTATIONS_TOOL_SETTINGS,
    ];
    for (const settings of lanes.flatMap((lane) => Object.values(lane))) {
      for (const section of settings.options?.schema.sections ?? []) {
        [
          section.title,
          ...section.options.flatMap((option) => [
            option.label,
            ...(option.hint ? [option.hint] : []),
            ...(option.kind === 'select' ? option.options.map((item) => item.label) : []),
            ...(option.kind === 'text' && option.placeholder ? [option.placeholder] : []),
          ]),
        ]
          .filter((label) => !label.startsWith('(') && !vi(label))
          .forEach((label) => missing.add(label));
      }
    }
    expect([...missing]).toEqual([]);
    // Regression sources mean prices, never the "Close" (dismiss) button label.
    expect(['close', 'open', 'high', 'low'].map(vi)).toEqual([
      'Giá đóng cửa',
      'Giá mở cửa',
      'Giá cao nhất',
      'Giá thấp nhất',
    ]);
  });
});
