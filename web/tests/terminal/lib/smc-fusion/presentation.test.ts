import { expect, it, vi } from 'vitest';
import { normalizeOverlay } from '../../../../src/features/terminal/lib/overlay-indicators/settings.ts';
import {
  FusionEngine,
  type Fusion,
} from '../../../../src/features/terminal/lib/smc-fusion/engine.ts';
import {
  fusionPresentation,
  FusionPositionsPrimitive,
  hoveredFusionBox,
} from '../../../../src/features/terminal/lib/smc-fusion/presentation.ts';
import { DrawingsPrimitive } from '../../../../src/features/terminal/lib/chart-plugins/drawing-tools/drawings-primitive.ts';
import type { ResolvedEntry } from '../../../../src/features/terminal/lib/chart-plugins/drawing-tools/types.ts';
import { getPositionSettings } from '../../../../src/features/terminal/lib/chart-plugins/drawing-tools/positionSettings.ts';
import type { DrawingLine } from '../../../../src/features/terminal/pages/trading/constants.ts';
const values = normalizeOverlay('SMC_FUSION', null);
const bars = Array.from({ length: 5 }, (_, i) => ({
  time: 1700000100 + i * 300,
  open: 100,
  close: 101,
  high: 102,
  low: 98,
  volume: 10,
}));

function engine() {
  const result = new FusionEngine(values, 300, 0.01);
  result.bars = bars;
  result.zones = [
    {
      buy: true,
      bar: 1,
      start: bars[0]!.time,
      end: bars[1]!.time,
      accepted: bars[1]!.time,
      top: 102,
      bottom: 98,
      entry: 100,
      sl: 96,
      tp1: 108,
      tp2: 114,
      active: true,
      mitigated: false,
      high: 102,
      low: 98,
      atr: 2,
      count: 3,
      score: 4,
      names: 'OB+FVG+CE',
      finish: bars[1]!.time,
      tp1hit: false,
      tp2hit: false,
      slhit: false,
    } satisfies Fusion,
  ];

  return result;
}

it("preserves all Position appearance settings and ignores the drawing tool's current-bar extension", () => {
  const positionSettings = {
    ...getPositionSettings({
      type: 'position',
      color: '#111111',
      price: 100,
      id: 'style',
    } as DrawingLine),
    fillStyle: 'gradient' as const,
    fontSize: 17,
    labelOffsetX: 27,
    labelOffsetY: -8,
    fontFamily: 'monospace' as const,
    targetLabel: 'Profit',
    labelPosition: 'outside-right' as const,
    labelBorder: true,
  };
  const style = {
    color: '#123456',
    profitColor: '#abcdef',
    lossColor: '#fedcba',
    width: 2,
    positionSettings,
    extendFromCurrent: true,
    extendBars: 400,
  };
  const before = structuredClone(style);
  const output = fusionPresentation(engine(), bars, 300, 300, values, style, '#089981');
  const d = output.drawings[0]!;
  expect(d).toMatchObject({
    color: style.color,
    profitColor: style.profitColor,
    lossColor: style.lossColor,
    width: 2,
    positionSettings,
    extendFromCurrent: false,
  });
  expect(style).toEqual(before);
  expect(d.time2).toBe(Math.max(d.time! + 18 * 300, bars[4]!.time + 6 * 300));
  expect(output.scene.texts.find((t) => t.text.startsWith('Profit 1'))).toMatchObject({
    fontFamily: 'monospace',
    size: 17,
    offsetX: 35,
    offsetY: -12,
    border: '#abcdef',
  });
  expect(new FusionPositionsPrimitive().paneViews()[0]?.zOrder()).toBe('bottom');
});
it('uses independent indicator projection lengths and hides all SL/TP geometry when disabled', () => {
  const shorter = normalizeOverlay('SMC_FUSION', { projectionBars: 2, extendBars: 0 });
  const result = fusionPresentation(engine(), bars, 300, 300, shorter, {}, '#089981');
  expect(result.drawings[0]!.time2).toBe(bars[4]!.time + 300);
  const hidden = fusionPresentation(
    engine(),
    bars,
    300,
    300,
    { ...values, showTPSL: false },
    {},
    '#089981',
  );
  expect(hidden.drawings).toEqual([]);
  expect(hidden.scene.lines).toEqual([]);
  expect(hidden.scene.boxes).toHaveLength(1);
});
it('limits mitigated / excess zones and maps source anchors onto other chart timeframes', () => {
  const e = engine();
  e.zones.push({ ...e.zones[0]!, end: bars[2]!.time, mitigated: true });
  const chart = [
    { ...bars[0]!, time: bars[0]!.time },
    { ...bars[4]!, time: bars[0]!.time + 900 },
  ];
  const result = fusionPresentation(e, chart, 900, 300, values, {}, '#089981');
  expect(result.drawings).toHaveLength(1);
  expect(result.scene.boxes[0]).toMatchObject({ left: 0 });
  const off = fusionPresentation(
    e,
    bars,
    300,
    300,
    { ...values, maxZonesPerSide: 0 },
    {},
    '#089981',
  );
  expect(off.drawings).toEqual([]);
  expect(off.scene.texts).toEqual([]);
});
it('keeps source exit rules and correct long/short labels without changing user styles', () => {
  const e = engine();
  e.zones[0] = {
    ...e.zones[0]!,
    buy: false,
    sl: 104,
    tp1: 92,
    tp2: 86,
    active: false,
    slhit: true,
  };
  const settings = getPositionSettings({
    id: 's',
    type: 'position',
    price: 100,
    color: '#111111',
    side: 'long',
  });
  const result = fusionPresentation(
    e,
    bars,
    300,
    300,
    values,
    { positionSettings: settings },
    '#089981',
  );
  const d = result.drawings[0]!;
  expect(d.positionSettings?.entryLabel).toBe('Short');
  expect(settings.entryLabel).toBe('Long');
  expect(result.progress.get(d.id)).toMatchObject({
    filled: true,
    exit: 'stop',
    price: 104,
  });
});
const resolvedBox = (id: string, x1 = 20, x2 = 120): ResolvedEntry => ({
  d: { id, type: 'position', color: '#123456', price: 100 },
  x1,
  x2,
  y1: 100,
  yStop: 160,
  yTarget: 20,
  y2: 100,
  state: 'normal',
});
it('hovers only the corresponding filled SL/TP box, including short and projected boxes', () => {
  const a = resolvedBox('a');
  const b = { ...resolvedBox('b', 200, 260), yStop: 30, yTarget: 170 };
  expect(hoveredFusionBox([a, b], { x: 60, y: 40 })).toBe('a');
  expect(hoveredFusionBox([a, b], { x: 220, y: 140 })).toBe('b');
  expect(hoveredFusionBox([a, b], { x: 150, y: 100 })).toBeNull();
  expect(hoveredFusionBox([a], { x: 60, y: 180 })).toBeNull();
  expect(hoveredFusionBox([a])).toBeNull();
  expect(
    hoveredFusionBox([{ ...a, projectedRange: { x1: 20, x2: 160 } }], { x: 150, y: 50 }),
  ).toBe('a');
  expect(
    hoveredFusionBox([a, { ...a, d: { ...a.d, id: 'top' } }], { x: 50, y: 50 }),
  ).toBe('top');
});
it('hides statistics until hover, clears them on leave, and preserves style without edit handles', () => {
  const primitive = new FusionPositionsPrimitive();
  const update = vi.fn();
  const raw = [resolvedBox('a'), resolvedBox('b', 200, 260)];
  const mock = vi
    .spyOn(DrawingsPrimitive.prototype, 'resolveEntries')
    .mockReturnValue(raw);
  primitive.attached({
    chart: { timeScale: () => ({ width: () => 400 }) },
    series: { subscribeDataChanged: vi.fn(), unsubscribeDataChanged: vi.fn() },
    requestUpdate: update,
  } as unknown as Parameters<FusionPositionsPrimitive['attached']>[0]);
  try {
    primitive.setAccentColor('#ff0000');
    expect(
      primitive.resolveEntries().every((entry) => entry.d.showPositionStats === false),
    ).toBe(true);
    update.mockClear();
    primitive.setHovered('a');
    primitive.setHovered('a');
    expect(update).toHaveBeenCalledOnce();
    let entries = primitive.resolveEntries();
    expect(entries.map((entry) => entry.d.showPositionStats)).toEqual([true, false]);
    expect(entries.map((entry) => entry.state)).toEqual(['normal', 'normal']);
    expect(entries[0]?.d.positionSettings?.targetLine.color).toBe('#ff0000');
    primitive.setHovered('b');
    entries = primitive.resolveEntries();
    expect(entries.map((entry) => entry.d.showPositionStats)).toEqual([false, true]);
    primitive.setHovered(null);
    expect(
      primitive.resolveEntries().every((entry) => entry.d.showPositionStats === false),
    ).toBe(true);
    expect(raw[0]?.d).not.toHaveProperty('positionSettings');
    expect(raw[0]?.d).not.toHaveProperty('showPositionStats');
  } finally {
    primitive.detached();
    mock.mockRestore();
  }
});
it('associates TP1 and confluence details with their own box while keeping arrows visible', () => {
  const { drawings, scene } = fusionPresentation(
    engine(),
    bars,
    300,
    300,
    values,
    {},
    '#089981',
  );
  expect(scene.texts.find((text) => text.text.startsWith('Target 1'))?.hoverId).toBe(
    drawings[0]?.id,
  );
  expect(scene.texts.find((text) => text.text.startsWith('BUY'))?.hoverId).toBe(
    drawings[0]?.id,
  );
  expect(scene.texts.find((text) => text.text === '▲')?.hoverId).toBeUndefined();
});
