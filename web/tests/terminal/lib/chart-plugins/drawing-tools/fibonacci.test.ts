import { describe, expect, it, vi } from 'vitest';
import type { BitmapCoordinatesRenderingScope } from 'fancy-canvas';
import type { DrawingLine } from '../../../../../src/features/terminal/pages/trading/constants.ts';
import {
  exportFibConfig,
  fibDrawingPrice,
  fibLabel,
  fibLevelColor,
  fibPreset,
  fibPrice,
  fibVisibleOnTimeframe,
  getFibSettings,
  importFibConfig,
  makeFibLevels,
  MAX_FIB_LEVELS,
  normalizeFibSettings,
  parseFibRatios,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/fibonacci.ts';
import {
  resolveEntry,
  type ResolveCtx,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/resolve.ts';
import { hitTest } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/hit-test.ts';
import { renderEntry } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/renderers.ts';

const drawing: DrawingLine = {
  id: 'fib',
  type: 'fibonacci',
  price: 100,
  price2: 200,
  time: 100,
  time2: 160,
  color: '#2196f3',
};

function context(times = [100, 160, 220]): ResolveCtx {
  return {
    data: times.map((time) => ({ time })),
    intervalSec: 60,
    chart: {
      timeScale: () => ({
        timeToCoordinate: (time: number) =>
          times.includes(time) ? 100 + times.indexOf(time) * 100 : null,
        logicalToCoordinate: (index: number) => 100 + index * 100,
        width: () => 800,
      }),
    },
    series: {
      priceToCoordinate: (price: number) => 500 - price * 2,
      priceFormatter: () => ({ format: (price: number) => price.toFixed(2) }),
    },
  } as unknown as ResolveCtx;
}

describe('configurable Fibonacci retracement', () => {
  it.each(['fibonacci', 'fibextension'] as const)(
    'keeps a custom red %s level independent of a black master color',
    (type) => {
      const settings = getFibSettings({ ...drawing, type });
      settings.singleColor = true;
      settings.levels = makeFibLevels([0, 0.5, 1]);
      settings.levels[1] = {
        ...settings.levels[1]!,
        color: '#ff0000',
        colorMode: 'custom',
      };
      const d = { ...drawing, type, color: '#000000', fibSettings: settings };
      expect(resolveEntry(d, context(), 'normal').fibLevels?.map((l) => l.color)).toEqual(
        ['#000000', '#ff0000', '#000000'],
      );
      expect(fibLevelColor({ color: '#555555' }, settings, settings.levels[1]!)).toBe(
        '#ff0000',
      );
      expect(
        fibLevelColor({ color: '#555555' }, settings, {
          ...settings.levels[1]!,
          colorMode: 'inherit',
        }),
      ).toBe('#555555');
      const legacy = normalizeFibSettings(
        {
          singleColor: true,
          levels: [{ id: 'red', value: 0.5, enabled: true, color: '#ff0000' }],
        },
        d,
      );
      expect(fibLevelColor(d, legacy, legacy.levels[0]!)).toBe('#ff0000');
    },
  );

  it('projects a measured swing from the third extension anchor, with reverse and log calculation', () => {
    const ext: DrawingLine = {
      ...drawing,
      type: 'fibextension',
      price: 100,
      price2: 200,
      price3: 150,
      time3: 220,
    };
    const settings = getFibSettings(ext);
    expect(fibDrawingPrice(ext, 0, settings)).toBe(150);
    expect(fibDrawingPrice(ext, 1, settings)).toBe(250);
    expect(fibDrawingPrice(ext, 1.618, settings)).toBeCloseTo(311.8);
    expect(fibDrawingPrice(ext, -0.5, settings)).toBe(100);
    expect(fibDrawingPrice(ext, 1, { ...settings, reverse: true })).toBe(50);
    expect(fibDrawingPrice(ext, 1, { ...settings, scale: 'log' })).toBeCloseTo(300);
    expect(
      fibDrawingPrice(ext, 1, { ...settings, scale: 'log', reverse: true }),
    ).toBeCloseTo(75);
    expect(
      fibDrawingPrice({ ...ext, price3: 0 }, 1, { ...settings, scale: 'log' }),
    ).toBeNull();
    expect(fibDrawingPrice({ ...ext, price3: undefined }, 1, settings)).toBe(100);
    const resolved = resolveEntry(ext, context(), 'selected');
    expect(resolved).toMatchObject({ x3: 300, y3: 200, fibRange: { x1: 200, x2: 300 } });
    expect(hitTest([resolved], { x: 300, y: 200 })?.region).toEqual({
      kind: 'point',
      timeKey: 'time3',
      priceKey: 'price3',
    });
    expect(hitTest([resolved], { x: 250, y: 150 })?.region.kind).toBe('body');
  });

  it('preserves legacy ratios, direction and labels without mutating stored drawings', () => {
    const legacy = { ...drawing, fibLevels: [0, 0.5, 1, -0.5, 1.618] };
    const copy = structuredClone(legacy);
    const resolved = resolveEntry(legacy, context(), 'normal');
    expect(resolved.fibLevels?.map((l) => l.price)).toEqual([
      200, 150, 100, 250, 38.19999999999999,
    ]);
    expect(resolved.fibLevels?.[1]?.label).toBe('0.5 (150.00)');
    expect(legacy).toEqual(copy);
    expect(
      getFibSettings({ ...drawing, type: 'fibextension' }).levels.map((l) => l.value),
    ).toEqual([0, 0.618, 1, 1.618, 2.618]);
  });

  it('calculates reversed, logarithmic and out-of-range ratios and rejects undefined log prices', () => {
    expect(fibPrice(100, 400, 0, { reverse: false, scale: 'linear' })).toBe(400);
    expect(fibPrice(100, 400, 0, { reverse: true, scale: 'linear' })).toBe(100);
    expect(fibPrice(100, 400, 0.5, { reverse: false, scale: 'log' })).toBeCloseTo(200);
    expect(fibPrice(100, 400, 0, { reverse: false, scale: 'log' })).toBe(400);
    expect(fibPrice(100, 400, 1, { reverse: false, scale: 'log' })).toBe(100);
    expect(fibPrice(100, 400, 2, { reverse: false, scale: 'log' })).toBeCloseTo(25);
    expect(fibPrice(100, 400, -1, { reverse: false, scale: 'linear' })).toBe(700);
    expect(fibPrice(0, 400, 0.5, { reverse: false, scale: 'log' })).toBeNull();
    expect(fibPrice(-100, 400, 0.5, { reverse: false, scale: 'log' })).toBeNull();
    expect(fibPrice(1, 400, -10000, { reverse: false, scale: 'log' })).toBeNull();
    expect(fibPrice(1, 400, 10000, { reverse: false, scale: 'log' })).toBeNull();
  });

  it('validates bulk inputs strictly, allows percentages and supports more than 24 styled levels', () => {
    expect(parseFibRatios('-27%, 0; .5\n61.8% 1e0 1.618')).toEqual([
      -0.27, 0, 0.5, 0.618, 1, 1.618,
    ]);
    for (const value of ['', '%', '0.5garbage', 'NaN', 'Infinity', '0, nope, 1']) {
      expect(() => parseFibRatios(value)).toThrow();
    }
    expect(() => parseFibRatios(Array(129).fill('1').join(','))).toThrow();
    const levels = makeFibLevels(Array.from({ length: 64 }, (_, i) => i / 32));
    expect(normalizeFibSettings({ levels }, drawing).levels).toHaveLength(64);
    expect(makeFibLevels(Array(500).fill(0))).toHaveLength(MAX_FIB_LEVELS);
    const normalized = normalizeFibSettings(
      {
        fontSize: -100,
        fillOpacity: 9,
        levels: [
          { id: 'same', value: 0, width: -1 },
          { id: 'same', value: 1 },
          { value: NaN },
        ],
      },
      drawing,
    );
    expect(normalized).toMatchObject({ fontSize: 6, fillOpacity: 1 });
    expect(normalized.levels).toHaveLength(2);
    expect(normalized.levels[0]?.width).toBe(0.1);
    expect(new Set(normalized.levels.map((l) => l.id)).size).toBe(2);
  });

  it('formats independent label contents, percentages, precision and multiline token templates', () => {
    const settings = getFibSettings(drawing);
    const level = { ...settings.levels[4]!, text: 'Golden zone' };
    expect(
      fibLabel(
        level,
        138.2,
        { ...settings, valueFormat: 'percent', pricePrecision: 3 },
        String,
      ),
    ).toBe('61.8% (138.200) · Golden zone');
    expect(
      fibLabel(
        level,
        138.2,
        { ...settings, showValues: false, showPrices: false },
        String,
      ),
    ).toBe('Golden zone');
    expect(
      fibLabel(
        level,
        138.2,
        { ...settings, labelFormat: '{text}\n{percent} | {price}' },
        (p) => p.toFixed(2),
      ),
    ).toBe('Golden zone\n61.8% | 138.20');
    expect(
      fibLabel(
        level,
        138.2,
        { ...settings, showText: false, labelLayout: 'stacked' },
        String,
      ),
    ).toBe('0.618\n138.2');
  });

  it('supports all, selected and zero timeframes while retaining old drawing visibility', () => {
    const fibSettings = getFibSettings(drawing);
    expect(fibVisibleOnTimeframe(drawing, '5m')).toBe(true);
    expect(
      fibVisibleOnTimeframe({ ...drawing, visibility: 'tf', createdTf: '1h' }, '5m'),
    ).toBe(false);
    const restricted = {
      ...drawing,
      fibSettings: { ...fibSettings, restrictTimeframes: true, timeframes: ['1h'] },
    };
    expect(fibVisibleOnTimeframe(restricted, '1h')).toBe(true);
    expect(fibVisibleOnTimeframe(restricted, '5m')).toBe(false);
    expect(
      fibVisibleOnTimeframe(
        { ...restricted, fibSettings: { ...restricted.fibSettings, timeframes: [] } },
        '1h',
      ),
    ).toBe(false);
    expect(fibVisibleOnTimeframe({ ...restricted, type: 'trendline' }, '5m')).toBe(true);
  });

  it('round-trips the full configuration without importing coordinates or object identity', () => {
    const configured = { ...drawing, ...fibPreset('ocean', drawing) };
    configured.fibSettings!.levels[2] = {
      ...configured.fibSettings!.levels[2]!,
      width: 2.5,
      text: 'Custom',
      fillOpacity: 0.35,
      textColor: '#abcdef',
    };
    const patch = importFibConfig(exportFibConfig(configured), {
      ...drawing,
      id: 'other',
      time: 999,
    });
    expect(patch.fibSettings).toEqual(getFibSettings(configured));
    for (const key of ['id', 'time', 'time2', 'price', 'price2', 'locked']) {
      expect(patch).not.toHaveProperty(key);
    }
    expect(() =>
      importFibConfig('{"format":"opencharts-fibonacci","version":2}', drawing),
    ).toThrow();
    expect(() =>
      importFibConfig(
        '{"format":"opencharts-fibonacci","version":1,"settings":{"levels":[{"value":"bad"}]}}',
        drawing,
      ),
    ).toThrow();
    const preset = { ...drawing, ...fibPreset('golden', drawing) };
    expect(
      preset.fibSettings?.levels.filter((l) => l.fillVisible).map((l) => l.value),
    ).toEqual([0.618]);
    expect(preset.time).toBe(drawing.time);
  });

  it('keeps hit testing aligned with extension, hidden lines and bands, including replay rewinds', () => {
    const settings = getFibSettings(drawing);
    const d = {
      ...drawing,
      fibSettings: {
        ...settings,
        levels: makeFibLevels([0, 0.5, 1]),
        extendRight: true,
        showTrendLine: false,
        showFills: false,
      },
    };
    let resolved = resolveEntry(d, context(), 'normal');
    expect(hitTest([resolved], { x: 700, y: 200 })?.region.kind).toBe('body');
    d.fibSettings.levels[1]!.lineVisible = false;
    resolved = resolveEntry(d, context(), 'normal');
    expect(hitTest([resolved], { x: 700, y: 200 })).toBeNull();
    d.fibSettings.showFills = true;
    expect(
      hitTest([resolveEntry(d, context(), 'normal')], { x: 700, y: 225 })?.region.kind,
    ).toBe('body');
    d.fibSettings.extendRight = false;
    d.fibSettings.extendFromCurrent = true;
    d.fibSettings.extendBars = 2;
    expect(resolveEntry(d, context(), 'normal').fibRange?.x2).toBe(500);
    expect(resolveEntry(d, context([100, 160]), 'normal').fibRange?.x2).toBe(400);
    d.fibSettings.levels.forEach((l) => {
      l.enabled = false;
    });
    expect(resolveEntry(d, context(), 'normal').fibLevels).toEqual([]);
  });

  it('renders per-level stroke overrides, gradients and label backgrounds at high DPI', () => {
    const strokes: unknown[] = [];
    const texts: unknown[] = [];
    const stack: Record<string, unknown>[] = [];
    const canvas = {
      globalAlpha: 1,
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: '',
      textBaseline: '',
      save() {
        stack.push({
          globalAlpha: this.globalAlpha,
          strokeStyle: this.strokeStyle,
          fillStyle: this.fillStyle,
          lineWidth: this.lineWidth,
          font: this.font,
        });
      },
      restore() {
        Object.assign(this, stack.pop());
      },
      stroke() {
        strokes.push({
          color: this.strokeStyle,
          width: this.lineWidth,
          alpha: this.globalAlpha,
        });
      },
      fillText(text: string) {
        texts.push({ text, font: this.font });
      },
      measureText: (text: string) => ({ width: text.length * 8 }),
      createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      setLineDash: vi.fn(),
    };
    const settings = getFibSettings(drawing);
    settings.levels = makeFibLevels([0, 0.5, 1]);
    settings.levels[1] = {
      ...settings.levels[1]!,
      color: '#ff0000',
      width: 2.5,
      lineStyle: 'dash-dot',
      opacity: 0.4,
    };
    settings.showTrendLine = false;
    settings.fillStyle = 'gradient';
    settings.labelBackground = true;
    settings.labelBorder = true;
    settings.bold = true;
    const e = resolveEntry({ ...drawing, fibSettings: settings }, context(), 'normal');
    renderEntry(
      {
        context: canvas,
        horizontalPixelRatio: 2,
        verticalPixelRatio: 2,
        bitmapSize: { width: 1600, height: 800 },
      } as unknown as BitmapCoordinatesRenderingScope,
      e,
      { accountEquity: 0, priceFormat: String },
    );
    expect(strokes).toContainEqual({ color: '#ff0000', width: 5, alpha: 0.4 });
    expect(canvas.setLineDash).toHaveBeenCalledWith([12, 6, 2, 6]);
    expect(canvas.createLinearGradient).toHaveBeenCalledTimes(2);
    expect(canvas.strokeRect).toHaveBeenCalledTimes(3);
    expect(texts).toContainEqual({ text: '0.5 (150.00)', font: 'bold 20px monospace' });
  });
});
