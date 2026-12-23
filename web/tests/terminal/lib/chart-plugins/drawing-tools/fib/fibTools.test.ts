import { describe, expect, it } from 'vitest';
import {
  buildExtraDrawing,
  extraGeometry,
  type ExtraGeometry,
  type GeoCtx,
} from '../../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extraTools.ts';
import { fibLevelText } from '../../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/fib.ts';
import {
  FIB_ARCS_TV_LEVELS,
  FIB_CHANNEL_LEGACY_LEVELS,
  FIB_CHANNEL_OPTIONS,
  FIB_CHANNEL_TV_LEVELS,
  FIB_CIRCLES_TV_LEVELS,
  FIB_SPEED_FAN_OPTIONS,
  FIB_SPEED_FAN_TV_LEVELS,
  FIB_TIME_ZONE_TV_LEVELS,
  FIB_TOOL_OPTIONS,
  FIB_TOOL_SETTINGS,
  FIB_WEDGE_TV_LEVELS,
  type FibToolType,
} from '../../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/settings/fib.settings.ts';
import type { DrawingLine } from '../../../../../../src/features/terminal/pages/trading/constants.ts';
import { LEGACY_FIB_GEOMETRY } from './fibLegacyReference.ts';

const g: GeoCtx = {
  width: 800,
  height: 500,
  distance: (value) => value.toFixed(2),
  price: (value) => value.toFixed(2),
  bars: (from, to) => (to - from) / 60,
  priceToY: (price) => 500 - price,
  closes: () => [],
  candles: () => [],
  priceOffset: 0,
};

const anchors = {
  a: { x: 100, y: 300 },
  b: { x: 160, y: 200 },
  c: { x: 130, y: 360 },
};

const TYPES = Object.keys(LEGACY_FIB_GEOMETRY) as FibToolType[];

function drawing(type: FibToolType, patch: Partial<DrawingLine> = {}): DrawingLine {
  return {
    ...buildExtraDrawing(
      type,
      { id: type, createdTf: '1m' },
      { time: 0, price: 200 },
      { time: 600, price: 300 },
      { time: 300, price: 140 },
    ),
    ...patch,
  };
}

/** A drawing stored before tool options existed. */
const legacy = (type: FibToolType, patch: Partial<DrawingLine> = {}) =>
  drawing(type, { toolOptions: undefined, ...patch });

const geometry = (d: DrawingLine) => extraGeometry(d, anchors, g)!;

const round = (pts: Array<{ x: number; y: number }>) =>
  pts.map((p) => `${p.x.toFixed(4)},${p.y.toFixed(4)}`).join(' ');

/** What extraRenderer actually paints, with defaults resolved from the drawing. */
function rendered(geo: ExtraGeometry, d: DrawingLine) {
  const strokes = geo.strokes
    .map((s) =>
      JSON.stringify({
        pts: round(s.pts),
        closed: !!s.closed,
        color: s.color ?? d.color,
        width: s.width ?? d.width ?? 1.5,
        style: s.style ?? d.lineStyle ?? 'solid',
        alpha: s.alpha ?? 1,
      }),
    )
    .sort();
  const fills = geo.fills.map((f) => ({
    pts: round(f.pts),
    color: f.color ?? d.fillColor ?? d.color,
    alpha: f.alpha ?? 0.14,
  }));

  return { strokes, fills, texts: geo.texts, handles: geo.handles };
}

const values = (levels: ReadonlyArray<{ value: number; enabled: boolean }>) =>
  levels.filter((l) => l.enabled).map((l) => l.value);

describe('fib tools keep pre-options drawings visually identical', () => {
  const variants: Array<Partial<DrawingLine>> = [
    {},
    { color: '#ff0000', width: 3, lineStyle: 'dashed', fillOpacity: 0.3 },
    { fillColor: '#00ff00', fillOpacity: undefined, lineStyle: 'dotted' },
  ];

  it.each(TYPES)('%s renders exactly like the legacy geometry', (type) => {
    for (const variant of variants) {
      const d = legacy(type, variant);
      const before = LEGACY_FIB_GEOMETRY[type](anchors, d, g)!;
      expect(rendered(geometry(d), d)).toEqual(rendered(before, d));
    }
  });

  it.each(TYPES)(
    '%s shows the legacy values in the dialog and keeps them on edit',
    (type) => {
      const options = FIB_TOOL_OPTIONS[type];
      const d = legacy(type, { color: '#123456' });
      const shown = options.read(d);
      expect(options.isLegacy(d)).toBe(true);
      const patched = { ...d, ...options.patch(d, {}) };
      expect(options.isLegacy(patched)).toBe(false);
      expect(options.read(patched)).toEqual(shown);
      expect(rendered(geometry(patched), patched)).toEqual(rendered(geometry(d), d));
    },
  );

  it('reset writes the TradingView defaults and keeps unknown keys', () => {
    const d = legacy('fib-channel', { toolOptions: { future: 1 } });
    const reset = FIB_CHANNEL_OPTIONS.reset(d);
    expect(reset.toolOptions).toMatchObject({ future: 1, levels: FIB_CHANNEL_TV_LEVELS });
    expect(FIB_CHANNEL_OPTIONS.read({ ...d, ...reset })).toEqual(
      FIB_CHANNEL_OPTIONS.defaults(),
    );
  });
});

describe('fib tool defaults', () => {
  it('declares a dialog schema for every fib tool', () => {
    for (const type of TYPES) {
      expect(FIB_TOOL_SETTINGS[type]?.options).toBe(FIB_TOOL_OPTIONS[type]);
    }
    expect(FIB_TOOL_SETTINGS['fib-spiral']?.line).not.toBe(false);
    expect(FIB_TOOL_SETTINGS['fib-channel']?.line).toBe(false);
  });

  it('uses the TradingView level sets', () => {
    expect(values(FIB_CHANNEL_TV_LEVELS)).toEqual([
      0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236,
    ]);
    expect(FIB_CHANNEL_TV_LEVELS.length).toBe(24);
    expect(values(FIB_TIME_ZONE_TV_LEVELS)).toEqual([
      0, 1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144,
    ]);
    expect(values(FIB_SPEED_FAN_TV_LEVELS)).toEqual([
      0, 0.25, 0.382, 0.5, 0.618, 0.75, 1,
    ]);
    expect(values(FIB_CIRCLES_TV_LEVELS)).toEqual([
      0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618, 2.618, 3.618, 4.236,
    ]);
    expect(FIB_ARCS_TV_LEVELS).toEqual(FIB_CIRCLES_TV_LEVELS);
    expect(values(FIB_WEDGE_TV_LEVELS)).toEqual([0.236, 0.382, 0.5, 0.618, 0.786, 1]);
    expect(FIB_CHANNEL_TV_LEVELS.find((l) => l.value === 0.618)?.color).toBe('#089981');
  });

  it('stores TradingView defaults on new drawings, each with its own copy', () => {
    for (const type of TYPES) {
      const d = drawing(type);
      expect(d.toolOptions).toEqual(FIB_TOOL_OPTIONS[type].defaults());
      expect(FIB_TOOL_OPTIONS[type].isLegacy(d)).toBe(false);
    }
    expect(drawing('fib-channel').toolOptions).not.toBe(
      drawing('fib-channel').toolOptions,
    );
    const levels = drawing('fib-channel').toolOptions!.levels;
    expect(values(levels as typeof FIB_CHANNEL_TV_LEVELS)).not.toEqual(
      values(FIB_CHANNEL_LEGACY_LEVELS),
    );
  });

  it('formats levels as values or percents', () => {
    expect(fibLevelText(0.618)).toBe('0.618');
    expect(fibLevelText(0.618, 'percents')).toBe('61.8%');
    expect(fibLevelText(1.2365, 'percents')).toBe('123.65%');
  });
});

/** New drawing with option overrides. */
function withOptions(type: FibToolType, options: Record<string, unknown>) {
  const d = drawing(type);

  return { ...d, ...FIB_TOOL_OPTIONS[type].patch(d, options) };
}

const level = (value: number, color = '#111111', enabled = true) => ({
  value,
  color,
  enabled,
});

describe('fib channel options', () => {
  it('omits disabled levels and applies colours, width and style', () => {
    const d = withOptions('fib-channel', {
      levels: [level(0, '#aa0000'), level(0.5, '#00aa00', false), level(1, '#0000aa')],
      levelsLine: { color: '#000000', width: 2, style: 'dashed' },
      background: false,
    });
    const geo = geometry(d);
    expect(geo.strokes).toHaveLength(2);
    expect(geo.strokes.map((s) => [s.color, s.width, s.style])).toEqual([
      ['#aa0000', 2, 'dashed'],
      ['#0000aa', 2, 'dashed'],
    ]);
    expect(geo.fills).toHaveLength(0);
  });

  it('extends left and right and reverses levels', () => {
    const base = { levels: [level(0), level(0.25)], background: false };
    const plain = geometry(withOptions('fib-channel', base)).strokes[1]!.pts;
    expect(plain).toEqual([
      { x: 100, y: 315 },
      { x: 160, y: 215 },
    ]);
    const extended = geometry(
      withOptions('fib-channel', { ...base, extendLeft: true, extendRight: true }),
    ).strokes[1]!.pts;
    expect(extended[0]!.x).toBeLessThan(-1000);
    expect(extended[1]!.x).toBeGreaterThan(1000);
    const reversed = geometry(withOptions('fib-channel', { ...base, reverse: true }));
    expect(reversed.strokes[1]!.pts[0]).toEqual({ x: 100, y: 345 });
    expect(reversed.texts[1]!.text).toBe('0.25 (155.00)');
  });

  it('labels levels with prices, percents and positions', () => {
    const base = { levels: [level(0.5, '#00aa00')], background: false };
    const left = geometry(withOptions('fib-channel', base)).texts[0]!;
    expect(left).toMatchObject({
      x: 96,
      y: 330,
      text: '0.5 (170.00)',
      align: 'right',
      baseline: 'middle',
      color: '#00aa00',
    });
    const right = geometry(
      withOptions('fib-channel', {
        ...base,
        levelFormat: 'percents',
        showPrices: false,
        labelsHorizontal: 'right',
        labelsVertical: 'top',
      }),
    ).texts[0]!;
    expect(right).toMatchObject({
      x: 164,
      y: 228,
      text: '50%',
      align: 'left',
      baseline: 'bottom',
    });
    const none = geometry(
      withOptions('fib-channel', { ...base, showLabels: false, showPrices: false }),
    );
    expect(none.texts).toHaveLength(0);
  });

  it('fills bands in level colours or one channel fill', () => {
    const levels = [level(0, '#aa0000'), level(0.5, '#00aa00'), level(1, '#0000aa')];
    const bands = geometry(withOptions('fib-channel', { levels })).fills;
    expect(bands.map((f) => f.color)).toEqual(['#00aa00', '#0000aa']);
    const single = geometry(
      withOptions('fib-channel', { levels, backgroundColors: 'single' }),
    ).fills;
    expect(single).toHaveLength(1);
    expect(single[0]!.color).toBeUndefined();
  });
});

describe('fib time zone options', () => {
  it('draws one vertical line per enabled level with labels', () => {
    const d = withOptions('fib-time-zone', {
      levels: [level(0, '#aa0000'), level(1, '#00aa00', false), level(2, '#0000aa')],
      trendLine: { enabled: false, color: '#000000', width: 1, style: 'solid' },
      labelsHorizontal: 'left',
      labelsVertical: 'bottom',
      background: true,
    });
    const geo = geometry(d);
    expect(geo.strokes.map((s) => [s.pts[0]!.x, s.color])).toEqual([
      [100, '#aa0000'],
      [220, '#0000aa'],
    ]);
    expect(geo.texts.map((t) => [t.text, t.x, t.y, t.align, t.baseline])).toEqual([
      ['0', 97, 494, 'right', 'bottom'],
      ['2', 217, 494, 'right', 'bottom'],
    ]);
    expect(geo.fills).toHaveLength(1);
    expect(geo.fills[0]!.color).toBe('#0000aa');
  });

  it('styles the trend line and hides labels', () => {
    const geo = geometry(
      withOptions('fib-time-zone', {
        levels: [level(0)],
        showLabels: false,
        trendLine: { enabled: true, color: '#ff00ff', width: 2, style: 'dotted' },
      }),
    );
    expect(geo.texts).toHaveLength(0);
    expect(geo.strokes.at(-1)).toMatchObject({
      pts: [anchors.a, anchors.b],
      color: '#ff00ff',
      width: 2,
      style: 'dotted',
    });
  });
});

describe('fib speed fan options', () => {
  const off = { enabled: false, color: '#000000', width: 1, style: 'solid' };

  it('uses separate price and time levels', () => {
    const geo = geometry(
      withOptions('fib-speed-fan', {
        priceLevels: [level(0.5, '#aa0000'), level(0.25, '#000000', false)],
        timeLevels: [level(0.5, '#0000aa')],
        grid: off,
        background: false,
        leftLabels: false,
        rightLabels: false,
        topLabels: false,
        bottomLabels: false,
      }),
    );
    // Frame, one price ray and one time ray.
    expect(geo.strokes).toHaveLength(3);
    expect(geo.strokes[1]!.color).toBe('#aa0000');
    expect(geo.strokes[2]!.color).toBe('#0000aa');
    expect(geo.texts).toHaveLength(0);
  });

  it('draws grid lines and labels on every side', () => {
    const geo = geometry(
      withOptions('fib-speed-fan', {
        priceLevels: [level(0.5)],
        timeLevels: [level(0.5)],
        levelFormat: 'percents',
      }),
    );
    // Frame + horizontal and vertical grid line + two rays.
    expect(geo.strokes).toHaveLength(5);
    expect(geo.strokes[1]!.pts).toEqual([
      { x: 100, y: 250 },
      { x: 160, y: 250 },
    ]);
    expect(geo.texts.map((t) => [t.text, t.x, t.y, t.align])).toEqual([
      ['50%', 96, 250, 'right'],
      ['50%', 164, 250, 'left'],
      ['50%', 130, 196, 'center'],
      ['50%', 130, 304, 'center'],
    ]);
  });

  it('reverses the fan inside the same box', () => {
    const d = withOptions('fib-speed-fan', {
      priceLevels: [level(0)],
      timeLevels: [],
      grid: off,
      background: false,
    });
    expect(geometry(d).strokes[1]!.pts[0]).toEqual(anchors.a);
    const reversed = geometry({
      ...d,
      ...FIB_SPEED_FAN_OPTIONS.patch(d, { reverse: true }),
    });
    expect(reversed.strokes[1]!.pts[0]).toEqual({ x: 100, y: 200 });
    expect(reversed.strokes[0]!.pts).toEqual(geometry(d).strokes[0]!.pts);
  });

  it('fills between price rays in level colours', () => {
    const geo = geometry(
      withOptions('fib-speed-fan', {
        priceLevels: [level(0, '#aa0000'), level(0.5, '#00aa00'), level(1, '#0000aa')],
      }),
    );
    expect(geo.fills.map((f) => f.color)).toEqual(['#00aa00', '#0000aa']);
  });
});

describe('fib circles and arcs options', () => {
  it('draws enabled circles with percent labels and an optional trend line', () => {
    const geo = geometry(
      withOptions('fib-circles', {
        levels: [level(0.5, '#aa0000'), level(1, '#00aa00', false)],
        levelFormat: 'percents',
        trendLine: { enabled: false, color: '#000000', width: 1, style: 'solid' },
        background: false,
      }),
    );
    expect(geo.strokes).toHaveLength(1);
    expect(geo.strokes[0]!.color).toBe('#aa0000');
    expect(geo.texts.map((t) => t.text)).toEqual(['50%']);
  });

  it('fills rings between circles', () => {
    const geo = geometry(
      withOptions('fib-circles', {
        levels: [level(0.5, '#aa0000'), level(1, '#00aa00')],
      }),
    );
    expect(geo.fills.map((f) => f.color)).toEqual(['#aa0000', '#00aa00']);
  });

  it('draws half arcs or full circles', () => {
    const base = {
      levels: [level(1)],
      background: false,
      trendLine: { enabled: false, color: '#000000', width: 1, style: 'solid' },
    };
    const span = (pts: Array<{ x: number }>) =>
      Math.max(...pts.map((p) => p.x)) - Math.min(...pts.map((p) => p.x));
    const half = geometry(withOptions('fib-arcs', base)).strokes[0]!.pts;
    const full = geometry(withOptions('fib-arcs', { ...base, fullCircles: true }))
      .strokes[0]!.pts;
    const radius = Math.hypot(60, 100);
    expect(span(full)).toBeCloseTo(radius * 2, 0);
    expect(span(half)).toBeLessThan(radius * 2 - 1);
    expect(full[0]).not.toEqual(half[0]);
  });
});

describe('fib spiral and wedge options', () => {
  it('mirrors the spiral counterclockwise and toggles the trend line', () => {
    const cw = geometry(drawing('fib-spiral'));
    const ccw = geometry(
      withOptions('fib-spiral', {
        counterClockwise: true,
        trendLine: { enabled: false, color: '#000000', width: 1, style: 'solid' },
      }),
    );
    expect(cw.strokes).toHaveLength(2);
    expect(ccw.strokes).toHaveLength(1);
    const a = cw.strokes[1]!.pts;
    const b = ccw.strokes[0]!.pts;
    expect(b).toHaveLength(a.length);
    expect(b.at(-1)).not.toEqual(a.at(-1));
    // Both pass through b at the a→b angle.
    const near = (pts: typeof a) =>
      Math.min(...pts.map((p) => Math.hypot(p.x - anchors.b.x, p.y - anchors.b.y)));
    expect(near(a)).toBeLessThan(3);
    expect(near(b)).toBeLessThan(3);
  });

  it('draws wedge levels and level-coloured fills', () => {
    const geo = geometry(
      withOptions('fib-wedge', {
        levels: [
          level(0.5, '#aa0000'),
          level(0.786, '#000000', false),
          level(1, '#00aa00'),
        ],
      }),
    );
    expect(geo.fills.map((f) => f.color)).toEqual(['#aa0000', '#00aa00']);
    // Two trend edges + two levels.
    expect(geo.strokes.map((s) => s.color).slice(2)).toEqual(['#aa0000', '#00aa00']);
    expect(geo.texts.map((t) => t.text)).toEqual(['0.5', '1']);
  });
});

describe('fib review regressions', () => {
  it('keeps right-to-left legacy channels identical and uses screen extend sides', () => {
    const reversed = { a: anchors.b, b: anchors.a, c: anchors.c };
    const d = drawing('fib-channel', {
      toolOptions: undefined,
      time: 600,
      time2: 0,
      price: 300,
      price2: 200,
    });
    const before = LEGACY_FIB_GEOMETRY['fib-channel'](reversed, d, g)!;
    const after = extraGeometry(d, reversed, g)!;
    expect(rendered(after, d)).toEqual(rendered(before, d));
    expect(FIB_CHANNEL_OPTIONS.read(d)).toMatchObject({
      extendLeft: true,
      extendRight: false,
    });
    // A stored "extend right" goes right whatever the drawing direction.
    const right = { ...d, toolOptions: { extendRight: true } };
    const xs = extraGeometry(right, reversed, g)!.strokes.flatMap((s) =>
      s.pts.map((p) => p.x),
    );
    expect(Math.max(...xs)).toBeGreaterThan(g.width);
    expect(Math.min(...xs)).toBe(anchors.a.x);
  });

  it('recolours the main stroke from the drawing colour (quick toolbar)', () => {
    for (const [type, key] of [
      ['fib-time-zone', 'trendLine'],
      ['fib-circles', 'trendLine'],
      ['fib-arcs', 'trendLine'],
      ['fib-wedge', 'trendLine'],
      ['fib-speed-fan', 'grid'],
    ] as const) {
      const d = drawing(type, { color: '#abcdef' });
      const value = FIB_TOOL_OPTIONS[type].read(d) as unknown as Record<
        string,
        { color: string }
      >;
      expect(value[key]!.color, type).toBe('#abcdef');
      expect(
        geometry(d).strokes.some((s) => s.color === '#abcdef'),
        type,
      ).toBe(true);
      const edited = FIB_TOOL_OPTIONS[type].patch(d, {
        [key]: { ...value[key], color: '#00ff00' },
      } as never);
      expect(edited, type).toMatchObject({ color: '#00ff00' });
    }
    // The spiral keeps its own trend line colour (the generic row drives the curve).
    const spiral = drawing('fib-spiral', { color: '#abcdef' });
    expect(FIB_TOOL_OPTIONS['fib-spiral'].read(spiral).trendLine.color).not.toBe(
      '#abcdef',
    );
  });

  it('bounds time zone lines and survives malicious options', () => {
    const many = Array.from({ length: 5000 }, (_, i) => ({
      value: i,
      color: '#ff0000',
      enabled: true,
    }));
    const geo = geometry(drawing('fib-time-zone', { toolOptions: { levels: many } }));
    expect(geo.strokes.length).toBeLessThanOrEqual(33);
    for (const type of TYPES) {
      const d = drawing(type, {
        toolOptions: {
          levels: [{ value: 'x' }, null, { value: Infinity }, { value: 1e300 }],
          priceLevels: 'bad',
          trendLine: { enabled: 'yes', width: -5, color: 'javascript:1' },
          levelsLine: { width: Number.NaN, style: 'zigzag' },
          backgroundColors: 7,
        },
      });
      expect(() => geometry(d), type).not.toThrow();
    }
  });
});
