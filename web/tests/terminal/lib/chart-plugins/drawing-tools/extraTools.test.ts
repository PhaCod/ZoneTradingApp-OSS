import { describe, expect, it } from 'vitest';
import {
  buildExtraDrawing,
  EXTRA_TOOLS,
  extraGeometry,
  extraPointCount,
  type GeoCtx,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extraTools.ts';
import { hitTest } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/hit-test.ts';
import {
  CHART_PATTERNS,
  pathPattern,
  pathPointCount,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/pathPatterns.ts';
import type { ResolvedEntry } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/types.ts';
import type { ExtraDrawingType } from '../../../../../src/features/terminal/pages/trading/constants.ts';
import { DRAWING_TOOL_GROUPS } from '../../../../../src/features/terminal/pages/trading/drawingToolCatalog.ts';

const g: GeoCtx = {
  width: 800,
  height: 500,
  distance: (value) => value.toFixed(2),
  price: (value) => value.toFixed(2),
  bars: (from, to) => (to - from) / 60,
  priceToY: (price) => 500 - price,
  closes: (from, to) =>
    Array.from({ length: Math.floor((to - from) / 60) + 1 }, (_, i) => ({
      x: 100 + i * 10,
      value: 200 + i * 2 + (i % 2 ? 5 : -5),
    })),
  candles: (from, to) =>
    Array.from({ length: Math.floor((Math.min(to, 1800) - from) / 60) + 1 }, (_, i) => ({
      x: 100 + i * 10,
      time: from + i * 60,
      open: 200 + i,
      high: 210 + i,
      low: 190 + i,
      close: 200 + i + (i % 2 ? 4 : -4),
      volume: 100 + i * 10,
    })),
  priceOffset: 0,
};

const anchors = {
  a: { x: 100, y: 300 },
  b: { x: 300, y: 200 },
  c: { x: 200, y: 360 },
};

function entry(type: ExtraDrawingType): ResolvedEntry {
  const d = buildExtraDrawing(
    type,
    { id: type, createdTf: '1m' },
    { time: 0, price: 200 },
    { time: 1200, price: 300 },
    { time: 600, price: 140 },
  );

  return {
    d,
    x1: anchors.a.x,
    y1: anchors.a.y,
    x2: anchors.b.x,
    y2: anchors.b.y,
    x3: anchors.c.x,
    y3: anchors.c.y,
    state: 'normal',
    extra: extraGeometry(d, anchors, g),
  };
}

describe('geometry drawing tools', () => {
  const types = Object.keys(EXTRA_TOOLS) as ExtraDrawingType[];

  it.each(types)('%s builds, renders geometry and exposes edit handles', (type) => {
    const e = entry(type);
    const points = extraPointCount(type)!;
    expect(e.d.type).toBe(type);
    expect(e.d.price2 != null).toBe(points > 1);
    expect(e.d.price3 != null).toBe(points > 2);
    const geo = e.extra!;
    expect(geo.strokes.length + geo.fills.length + geo.texts.length).toBeGreaterThan(0);
    expect(geo.handles.length).toBeGreaterThan(0);
    for (const value of [
      ...geo.strokes.flatMap((stroke) => stroke.pts),
      ...geo.fills.flatMap((fill) => fill.pts),
      ...geo.handles,
    ]) {
      expect(Number.isFinite(value.x) && Number.isFinite(value.y)).toBe(true);
    }
    // Every handle hit-tests as an editable anchor of this drawing.
    const handle = geo.handles[0]!;
    expect(hitTest([e], handle)).toMatchObject({ id: type, region: { kind: 'point' } });
  });

  it('every geometry tool is reachable from the toolbar catalog', () => {
    const catalog = new Set(
      DRAWING_TOOL_GROUPS.flatMap((group) => group.tools.map((t) => t.tool)),
    );
    for (const type of types) {
      expect(catalog.has(type)).toBe(true);
    }
  });

  it('hits a pitchfork tine as the body and ignores empty space', () => {
    const e = entry('pitchfork');
    const tine = e.extra!.strokes[1]!;
    const point = {
      x: (tine.pts[0]!.x * 3 + tine.pts[1]!.x) / 4,
      y: (tine.pts[0]!.y * 3 + tine.pts[1]!.y) / 4,
    };
    expect(hitTest([e], point)?.region).toEqual({ kind: 'body' });
    expect(hitTest([e], { x: 5, y: 5 })).toBeNull();
  });

  it('flat top/bottom edits only the flat price with its third handle', () => {
    const handle = entry('flat-top-bottom').extra!.handles[2]!;
    expect(handle).toMatchObject({ timeKey: null, priceKey: 'price3', y: anchors.c.y });
  });

  it('regression trend fits the closes between its anchors', () => {
    const geo = entry('regression-trend').extra!;
    expect(geo.strokes).toHaveLength(3);
    expect(geo.handles.map((h) => h.timeKey)).toEqual(['time', 'time2']);
  });

  it('ranges label price and bar distances', () => {
    expect(entry('date-price-range').extra!.texts[0]!.text).toBe(
      '+100.00 (50.00%)\n20 bars, 20m',
    );
  });
});

describe('chart path patterns', () => {
  it.each(Object.keys(CHART_PATTERNS))('%s uses fixed pivots with labels', (key) => {
    const pattern = CHART_PATTERNS[key as keyof typeof CHART_PATTERNS];
    expect(pathPointCount(key as keyof typeof CHART_PATTERNS)).toBe(
      pattern.labels.length,
    );
    expect(pattern.coordinates).toHaveLength(pattern.labels.length);
    expect(pathPattern({ pathPattern: key as keyof typeof CHART_PATTERNS })).toBe(
      pattern,
    );
  });

  it('keeps Elliott waves addressable with coordinate names', () => {
    expect(pathPattern({ elliottPattern: 'correction' })?.coordinates).toEqual([
      '0',
      'A',
      'B',
      'C',
    ]);
  });
});
