import { fireEvent } from '../../../../hero-interactions.ts';
import { storage as localStorage } from '../../../../terminal-storage.ts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {} from '@testing-library/react';
import {
  DrawingToolsManager,
  type DrawingToolsManagerOptions,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/manager.ts';
import { drawingTimeframes } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/drawingVisibility.ts';
import { getFibSettings } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/fibonacci.ts';
import { getPositionSettings } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/positionSettings.ts';
import {
  getStyleDefaults,
  setTypeDefault,
} from '../../../../../src/features/terminal/pages/trading/drawingStyles.ts';
import type {
  DrawingLine,
  DrawingTool,
} from '../../../../../src/features/terminal/pages/trading/constants.ts';
import { pathPointCount } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/pathPatterns.ts';

const previewSpy = vi.hoisted(() => vi.fn());
vi.mock(
  '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/drawings-primitive.ts',
  () => ({
    DrawingsPrimitive: class {
      setIntervalSec() {}
      setAccountEquity() {}
      setAccentColor() {}
      setDrawings() {}
      setPreview(...args: unknown[]) {
        previewSpy(...args);
      }
      setSelected() {}
      setHovered() {}
    },
  }),
);
vi.mock('../../../../../src/features/terminal/services/store/store.tsx', () => ({
  useAuthStore: { getState: () => ({ user: { id: 'defaults-test' } }) },
}));
const managers: DrawingToolsManager[] = [];
afterEach(() => {
  managers.splice(0).forEach((m) => m.destroy());
  localStorage.clear();
  document.body.replaceChildren();
});
const tools: DrawingTool[] = [
  'trendline',
  'ray',
  'extended',
  'horizontal',
  'vertical',
  'channel',
  'rectangle',
  'ellipse',
  'triangle',
  'arrow',
  'path',
  'text',
  'note',
  'price-note',
  'fibonacci',
  'fibextension',
  'long-position',
  'short-position',
  'elliott-impulse',
  'elliott-correction',
  'elliott-triangle',
  'elliott-double-combo',
  'elliott-triple-combo',
  'head-and-shoulders',
];
const base: DrawingLine = { id: 'old', type: 'trendline', price: 100, color: '#123456' };
describe('new drawing visibility', () => {
  it('does not inherit trendline projection when creating a measurement', () => {
    const container = document.createElement('div');
    document.body.append(container);
    container.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect;
    const manager = new DrawingToolsManager({
      container,
      timeframe: '5m',
      intervalSec: 300,
      chart: {
        timeScale: () => ({
          width: () => 800,
          height: () => 30,
          coordinateToTime: (x: number) => x,
          coordinateToLogical: (x: number) => x,
          timeToCoordinate: (t: number) => t,
          logicalToCoordinate: (n: number) => n,
        }),
        applyOptions() {},
      },
      series: {
        data: () => [],
        priceToCoordinate: (p: number) => 500 - p,
        coordinateToPrice: (y: number) => 500 - y,
        priceFormatter: () => ({ format: String }),
        attachPrimitive() {},
        detachPrimitive() {},
      },
      callbacks: {
        onAdd() {},
        onUpdate() {},
        onToolFinished() {},
        onRemove() {},
      },
    } as unknown as DrawingToolsManagerOptions);
    managers.push(manager);
    manager.setStyleDefaults({
      trendline: { extendFromCurrent: true, extendBars: 15, extendRight: true },
    });
    previewSpy.mockClear();
    manager.setTool('measure');
    fireEvent.mouseDown(container, { clientX: 100, clientY: 400, button: 0 });
    fireEvent.mouseUp(window, { clientX: 100, clientY: 400 });
    fireEvent.mouseDown(container, { clientX: 200, clientY: 300, button: 0 });
    fireEvent.mouseUp(window, { clientX: 200, clientY: 300 });

    expect(previewSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        measure: true,
        extendFromCurrent: false,
        extendRight: false,
        extendLeft: false,
      }),
    );
  });

  it('remembers Head and Shoulders appearance separately without copying its shape', () => {
    setTypeDefault('path', { ...base, type: 'path', color: '#ff0000' });
    setTypeDefault('path', {
      ...base,
      type: 'path',
      pathPattern: 'head-and-shoulders',
      width: 3.25,
      showNeckline: false,
      showPatternLabels: false,
      pathPoints: [{ time: 100, price: 200 }],
      visibleTimeframes: ['5m'],
    });
    const defaults = getStyleDefaults();
    expect(defaults.path?.color).toBe('#ff0000');
    expect(defaults['head-and-shoulders']).toMatchObject({
      width: 3.25,
      showNeckline: false,
      showPatternLabels: false,
    });
    expect(defaults['head-and-shoulders']).not.toHaveProperty('pathPoints');
    expect(defaults['head-and-shoulders']).not.toHaveProperty('pathPattern');
    expect(defaults['head-and-shoulders']).not.toHaveProperty('visibleTimeframes');
  });
  it.each(tools)('ignores legacy visibility defaults when placing %s', (tool) => {
    const container = document.createElement('div');
    document.body.append(container);
    container.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect;
    const onAdd = vi.fn();
    const manager = new DrawingToolsManager({
      container,
      timeframe: '5m',
      intervalSec: 300,
      chart: {
        timeScale: () => ({
          width: () => 800,
          height: () => 30,
          coordinateToTime: (x: number) => x,
          coordinateToLogical: (x: number) => x,
          timeToCoordinate: (t: number) => t,
          logicalToCoordinate: (n: number) => n,
        }),
        applyOptions() {},
      },
      series: {
        data: () => [],
        priceToCoordinate: (p: number) => 500 - p,
        coordinateToPrice: (y: number) => 500 - y,
        priceFormatter: () => ({ format: String }),
        attachPrimitive() {},
        detachPrimitive() {},
      },
      callbacks: { onAdd, onUpdate() {}, onToolFinished() {}, onRemove() {} },
    } as unknown as DrawingToolsManagerOptions);
    managers.push(manager);
    const old = {
      color: '#123456',
      width: 3,
      visibility: 'tf',
      visibleTimeframes: ['1w'],
      createdTf: '1w',
      ...(tool === 'fibonacci' || tool === 'fibextension'
        ? {
            fibSettings: {
              ...getFibSettings(base),
              restrictTimeframes: true,
              timeframes: ['1w'],
            },
          }
        : {}),
      ...(tool.includes('position')
        ? {
            positionSettings: {
              ...getPositionSettings(base),
              restrictTimeframes: true,
              timeframes: ['1w'],
            },
          }
        : {}),
    };
    localStorage.setItem(
      'trader_prefs:defaults-test',
      JSON.stringify({ drawingDefaults: JSON.stringify({ [tool]: old }) }),
    );
    const defaults = getStyleDefaults();
    expect(defaults[tool]).not.toHaveProperty('visibleTimeframes');
    manager.setStyleDefaults(defaults);
    manager.setTool(tool);
    const count =
      pathPointCount(tool) ??
      (['horizontal', 'vertical', 'text', 'note', 'price-note'].includes(tool)
        ? 1
        : tool === 'fibextension'
          ? 3
          : 2);
    for (let index = 0; index < count; index++) {
      fireEvent.mouseDown(container, {
        clientX: 100 + index * 60,
        clientY: index % 2 ? 250 : 400,
        button: 0,
      });
      fireEvent.mouseUp(window, {
        clientX: 100 + index * 60,
        clientY: index % 2 ? 250 : 400,
      });
    }
    if (tool === 'path') {
      fireEvent.contextMenu(container, { clientX: 160, clientY: 250 });
    }
    expect(onAdd).toHaveBeenCalledOnce();
    const drawing = onAdd.mock.calls[0]![0] as DrawingLine;
    expect(drawing).toMatchObject({
      color: '#123456',
      width: 3,
      createdTf: '5m',
      visibleTimeframes: null,
      visibility: 'all',
    });
    expect(drawingTimeframes(drawing)).toBeUndefined();
  });
});
