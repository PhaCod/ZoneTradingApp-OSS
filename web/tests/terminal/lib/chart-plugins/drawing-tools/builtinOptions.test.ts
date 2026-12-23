import { describe, expect, it } from 'vitest';
import type { BitmapCoordinatesRenderingScope } from 'fancy-canvas';
import type { DrawingLine } from '../../../../../src/features/terminal/pages/trading/constants.ts';
import {
  builtinToolOptions,
  CHANNEL_OPTIONS,
  ELLIPSE_OPTIONS,
  HORIZONTAL_OPTIONS,
  PATH_OPTIONS,
  PRICE_NOTE_OPTIONS,
  statOptions,
  TEXT_OPTIONS,
  TRENDLINE_OPTIONS,
  TRIANGLE_OPTIONS,
  VERTICAL_OPTIONS,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/extra-tools/settings/builtin.settings.ts';
import { hitTest } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/hit-test.ts';
import { renderEntry } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/renderers.ts';
import {
  resolveEntry,
  type ResolveCtx,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/resolve.ts';
import type {
  DrawCtxInfo,
  ResolvedEntry,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/types.ts';

type Call = { name: string; args: unknown[]; state: Record<string, unknown> };

/** Canvas stub recording every call with the style state at call time. */
function recorder() {
  const calls: Call[] = [];
  const state: Record<string, unknown> = {
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    font: '',
    textAlign: 'left',
    lineWidth: 1,
  };
  const ctx = new Proxy(state, {
    get(target, key: string) {
      if (key in target) {
        return target[key];
      }
      if (key === 'measureText') {
        return (text: string) => ({ width: text.length * 6 });
      }

      return (...args: unknown[]) => {
        calls.push({ name: key, args, state: { ...target } });
      };
    },
    set(target, key: string, value) {
      target[key] = value;

      return true;
    },
  });
  const scope = {
    context: ctx,
    horizontalPixelRatio: 1,
    verticalPixelRatio: 1,
    bitmapSize: { width: 500, height: 300 },
  } as unknown as BitmapCoordinatesRenderingScope;

  return { calls, scope, names: () => calls.map((call) => call.name) };
}

const info: DrawCtxInfo = {
  accountEquity: 0,
  priceFormat: (price) => price.toFixed(2),
};

function context(): ResolveCtx {
  const times = [100, 160, 220, 280];

  return {
    data: times.map((time) => ({ time })),
    intervalSec: 60,
    chart: {
      timeScale: () => ({
        timeToCoordinate: (time: number) => {
          const index = times.indexOf(time);

          return index < 0 ? null : 100 + index * 50;
        },
        logicalToCoordinate: (n: number) => 100 + n * 50,
        coordinateToLogical: (x: number) => (x - 100) / 50,
        width: () => 500,
      }),
    },
    series: {
      priceToCoordinate: (price: number) => 300 - price,
      priceFormatter: () => ({ format: (price: number) => price.toFixed(2) }),
      options: () => ({ priceFormat: { minMove: 0.01 } }),
    },
  } as unknown as ResolveCtx;
}

const base = { id: 'd', color: '#ff0000', price: 200, time: 100 } as const;

function entry(d: DrawingLine, state: ResolvedEntry['state'] = 'normal') {
  return resolveEntry(d, context(), state);
}

describe('built-in tool option defaults keep the legacy look', () => {
  it('reads defaults for drawings without toolOptions', () => {
    const trend = { ...base, type: 'trendline', price2: 210, time2: 160 } as DrawingLine;
    expect(TRENDLINE_OPTIONS.read(trend)).toMatchObject({
      middlePoint: false,
      priceLabels: false,
      alwaysShowStats: false,
      showAngle: true,
      statsPosition: 'right',
    });
    expect(HORIZONTAL_OPTIONS.read({}).showPriceLabel).toBe(true);
    expect(VERTICAL_OPTIONS.read({})).toEqual({ extend: 'both', showTimeLabel: false });
    expect(TRIANGLE_OPTIONS.read({})).toEqual({ border: true, showBackground: true });
    expect(TEXT_OPTIONS.read({})).toEqual({
      wordWrap: false,
      maxWidth: 200,
      horizontalAnchor: 'center',
      verticalAlign: 'middle',
    });
    expect(PRICE_NOTE_OPTIONS.read({}).priceDisplay).toBe('auto');
  });

  it('follows the drawing for dynamic defaults until a value is stored', () => {
    const channel = { ...base, type: 'channel', color: '#00ff00' } as DrawingLine;
    const polyline: DrawingLine = { ...base, type: 'path', pathKind: 'polyline' };
    expect(CHANNEL_OPTIONS.read(channel).middleLine.color).toBe('#00ff00');
    expect(ELLIPSE_OPTIONS.read(channel).middleLine.enabled).toBe(false);
    const stored = CHANNEL_OPTIONS.patch(channel, {
      middleLine: { enabled: true, color: '#123456', width: 2, style: 'solid' },
    });
    expect(CHANNEL_OPTIONS.read({ ...channel, ...stored }).middleLine.color).toBe(
      '#123456',
    );
    expect(PATH_OPTIONS.read(polyline)).toEqual({
      closePath: true,
      fill: true,
    });
    expect(PATH_OPTIONS.read({})).toEqual({ closePath: false, fill: false });
    expect(PATH_OPTIONS.read({ ...polyline, toolOptions: { fill: false } })).toEqual({
      closePath: true,
      fill: false,
    });
  });

  it('keeps unknown keys on reset and selects schemas per drawing', () => {
    const reset = TEXT_OPTIONS.reset({ toolOptions: { wordWrap: true, other: 1 } });
    expect(reset.toolOptions).toEqual({ other: 1 });
    expect(
      builtinToolOptions({ ...base, type: 'path', pathKind: 'brush' }),
    ).toBeUndefined();
    expect(
      builtinToolOptions({ ...base, type: 'path', pathPattern: 'xabcd' }),
    ).toBeUndefined();
    expect(builtinToolOptions({ ...base, type: 'rectangle' })).toBeUndefined();
    expect(
      builtinToolOptions({ ...base, type: 'trendline', measure: true })?.options.map(
        (option) => option.key,
      ),
    ).toContain('showVolume');
    expect(statOptions({ ...base, type: 'trendline' }).showVolume).toBe(false);
  });
});

describe('trendline stats honour the per-stat options', () => {
  const trend: DrawingLine = {
    ...base,
    type: 'trendline',
    price2: 210,
    time2: 220,
  };

  it('keeps the legacy readout without options', () => {
    expect(entry(trend, 'selected').stats).toEqual(['+10.00 (5.00%)', '2 bars']);
    expect(entry(trend).stats).toBeUndefined();
  });

  it('builds only the enabled rows and can always show them', () => {
    const custom = {
      ...trend,
      ...TRENDLINE_OPTIONS.patch(trend, {
        showPriceRange: false,
        showTicks: true,
        showBars: false,
        showDateRange: true,
        showDistance: true,
        alwaysShowStats: true,
      }),
    };
    expect(entry(custom).stats).toEqual(['+5.00% +1000 ticks', '2m', '100 px']);
  });

  it('renders the stats label with configured colours, side and angle row', () => {
    const custom = {
      ...trend,
      ...TRENDLINE_OPTIONS.patch(trend, {
        showAngle: false,
        statsPosition: 'left',
        statsBackground: { color: '#000000', opacity: 0.5 },
        statsTextColor: { color: '#ffffff', opacity: 1 },
        middlePoint: true,
      }),
    };
    const { calls, scope } = recorder();
    renderEntry(scope, entry(custom, 'selected'), info);
    const texts = calls.filter((call) => call.name === 'fillText');
    expect(texts.map((call) => call.args[0])).toEqual(['+10.00 (5.00%)', '2 bars']);
    expect(texts[0]!.state.fillStyle).toBe('#ffffff');
    const box = calls.find((call) => call.name === 'roundRect')!;
    expect(box.args[0]).toBe(110); // left stats sit beside the first point
    expect(
      calls.find(
        (call) => call.name === 'fill' && call.state.fillStyle === 'rgba(0, 0, 0, 0.5)',
      ),
    ).toBeTruthy();
    // Middle point: a filled arc at the segment midpoint.
    expect(calls.some((call) => call.name === 'arc' && call.args[0] === 150)).toBe(true);
  });
});

describe('shape renderers honour border/background options', () => {
  const box: DrawingLine = { ...base, type: 'triangle', price2: 150, time2: 220 };

  it('draws fill and border by default and skips them when disabled', () => {
    const legacy = recorder();
    renderEntry(legacy.scope, entry(box), info);
    expect(legacy.names()).toEqual(expect.arrayContaining(['fill', 'stroke']));
    const off = recorder();
    renderEntry(
      off.scope,
      entry({
        ...box,
        ...TRIANGLE_OPTIONS.patch(box, { border: false, showBackground: false }),
      }),
      info,
    );
    expect(off.names()).not.toContain('fill');
    expect(off.names()).not.toContain('stroke');
  });

  it('adds an ellipse middle line that can extend to the pane edges', () => {
    const ellipse: DrawingLine = { ...box, type: 'ellipse' };
    const options = ELLIPSE_OPTIONS.patch(ellipse, {
      middleLine: { enabled: true, color: '#00ff00', width: 1, style: 'solid' },
      extendRight: true,
    });
    const { calls, scope } = recorder();
    renderEntry(scope, entry({ ...ellipse, ...options }), info);
    const line = calls.filter((call) => call.name === 'lineTo').at(-1)!;
    expect(line.args[0]).toBe(500);
  });
});

describe('channel, vertical and text layout options', () => {
  const channel: DrawingLine = {
    ...base,
    type: 'channel',
    price2: 210,
    time2: 160,
    time3: 100,
    price3: 180,
  };

  it('extends channel borders and hit-tests the extension', () => {
    const extended = {
      ...channel,
      ...CHANNEL_OPTIONS.patch(channel, { extendRight: true, showBackground: false }),
    };
    const resolved = entry(extended);
    expect(resolved.channel?.main.x2).toBe(500);
    expect(hitTest([resolved], { x: 400, y: 300 - 200 - 10 * 6 })).toMatchObject({
      region: { kind: 'body' },
    });
    expect(hitTest([entry(channel)], { x: 400, y: 300 - 200 - 10 * 6 })).toBeNull();
    const { names, scope } = recorder();
    renderEntry(scope, resolved, info);
    expect(names()).not.toContain('fill');
  });

  it('draws vertical half-lines and limits hits to them', () => {
    const vertical: DrawingLine = { ...base, type: 'vertical' };
    const up = { ...vertical, ...VERTICAL_OPTIONS.patch(vertical, { extend: 'up' }) };
    const { calls, scope } = recorder();
    renderEntry(scope, entry(up), info);
    const move = calls.find((call) => call.name === 'moveTo')!;
    const to = calls.find((call) => call.name === 'lineTo')!;
    expect([move.args[1], to.args[1]]).toEqual([0, 100]);
    expect(hitTest([entry(up)], { x: 100, y: 50 })).not.toBeNull();
    expect(hitTest([entry(up)], { x: 100, y: 250 })).toBeNull();
    expect(hitTest([entry(vertical)], { x: 100, y: 250 })).not.toBeNull();
  });

  it('wraps text and aligns its box vertically', () => {
    const text: DrawingLine = {
      ...base,
      type: 'text',
      text: 'one two three four',
      fontSize: 10,
    };
    const legacy = recorder();
    renderEntry(legacy.scope, entry(text), info);
    expect(legacy.calls.filter((call) => call.name === 'fillText')).toHaveLength(1);
    const wrapped = {
      ...text,
      ...TEXT_OPTIONS.patch(text, { wordWrap: true, maxWidth: 50, verticalAlign: 'top' }),
    };
    const { calls, scope } = recorder();
    renderEntry(scope, entry(wrapped), info);
    const lines = calls.filter((call) => call.name === 'fillText');
    expect(lines.map((call) => call.args[0])).toEqual(['one two', 'three', 'four']);
    // Top alignment puts the box below the anchor (y = 100) instead of centering it:
    // padding 4, then the middle of a 13px line.
    expect(lines[0]!.args[2]).toBe(110.5);
  });

  it('shows the price next to the note text when asked', () => {
    const note: DrawingLine = { ...base, type: 'price-note', text: 'Entry' };
    const legacy = recorder();
    renderEntry(legacy.scope, entry(note), info);
    expect(legacy.calls.find((call) => call.name === 'fillText')!.args[0]).toBe('Entry');
    const both = recorder();
    renderEntry(
      both.scope,
      entry({ ...note, ...PRICE_NOTE_OPTIONS.patch(note, { priceDisplay: 'always' }) }),
      info,
    );
    expect(both.calls.find((call) => call.name === 'fillText')!.args[0]).toBe(
      'Entry  200',
    );
  });

  it('closes and fills a plain path only when configured', () => {
    const path: DrawingLine = {
      ...base,
      type: 'path',
      pathPoints: [
        { time: 100, price: 200 },
        { time: 160, price: 150 },
        { time: 220, price: 210 },
      ],
    };
    const legacy = recorder();
    renderEntry(legacy.scope, entry(path), info);
    expect(legacy.names()).not.toContain('closePath');
    const closed = recorder();
    renderEntry(
      closed.scope,
      entry({ ...path, ...PATH_OPTIONS.patch(path, { closePath: true, fill: true }) }),
      info,
    );
    expect(closed.names()).toEqual(expect.arrayContaining(['closePath', 'fill']));
  });
});
