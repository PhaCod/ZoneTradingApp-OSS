import { fireEvent } from '../../../../hero-interactions.ts';
import {} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DrawingLine } from '../../../../../src/features/terminal/pages/trading/constants.ts';
import {
  DrawingToolsManager,
  type DrawingToolsManagerOptions,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/manager.ts';
import { getPositionSettings } from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/positionSettings.ts';
const preview = vi.hoisted(() => vi.fn());

vi.mock(
  '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/drawings-primitive.ts',
  () => ({
    DrawingsPrimitive: class {
      setIntervalSec() {}
      setAccountEquity() {}
      setAccentColor() {}
      setDrawings() {}
      setPreview(drawing: DrawingLine | null) {
        preview(drawing);
      }
      setSelected() {}
      setHovered() {}
    },
  }),
);

const managers: DrawingToolsManager[] = [];
afterEach(() => {
  managers.splice(0).forEach((m) => m.destroy());
  document.body.replaceChildren();
});

function setup() {
  const container = document.createElement('div');
  document.body.append(container);
  container.getBoundingClientRect = () => ({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 800,
    bottom: 600,
    width: 800,
    height: 600,
    toJSON() {},
  });
  const onAdd = vi.fn();
  const onUpdate = vi.fn();
  const onToolFinished = vi.fn();
  const onSelectTool = vi.fn();
  const onSelectionChange = vi.fn();
  const manager = new DrawingToolsManager({
    container,
    timeframe: '1m',
    intervalSec: 60,
    chart: {
      timeScale: () => ({
        width: () => 800,
        height: () => 28,
        coordinateToTime: (x: number) => x,
        timeToCoordinate: (t: number) => t,
        logicalToCoordinate: (index: number) => 100 + index * 100,
      }),
    },
    series: {
      data: () => [100, 200, 300].map((time) => ({ time })),
      priceToCoordinate: (p: number) => 500 - p,
      coordinateToPrice: (y: number) => 500 - y,
      priceFormatter: () => ({ format: String }),
      attachPrimitive() {},
      detachPrimitive() {},
    },
    callbacks: {
      onAdd,
      onUpdate,
      onToolFinished,
      onSelectTool,
      onSelectionChange,
      onRemove: vi.fn(),
    },
  } as unknown as DrawingToolsManagerOptions);
  managers.push(manager);
  const click = (x: number, y: number) => {
    fireEvent.mouseDown(container, { clientX: x, clientY: y, button: 0 });
    fireEvent.mouseUp(window, { clientX: x, clientY: y, button: 0 });
  };
  const drag = (x1: number, y1: number, x2: number, y2: number) => {
    fireEvent.mouseDown(container, { clientX: x1, clientY: y1, button: 0 });
    fireEvent.mouseMove(window, { clientX: x2, clientY: y2 });
    fireEvent.mouseUp(window, { clientX: x2, clientY: y2 });
  };

  return {
    manager,
    container,
    onAdd,
    onUpdate,
    onToolFinished,
    onSelectTool,
    onSelectionChange,
    click,
    drag,
  };
}

describe('Shift drawing shortcut', () => {
  it('does not arm Measure from Shift alone, including key repeats', () => {
    const t = setup();
    fireEvent.keyDown(window, { key: 'Shift' });
    fireEvent.keyDown(window, { key: 'Shift', repeat: true });
    fireEvent.keyUp(window, { key: 'Shift' });
    t.drag(100, 400, 200, 350);
    expect(t.onSelectTool).not.toHaveBeenCalled();
    expect(t.onAdd).not.toHaveBeenCalled();
  });

  it('starts a temporary free-angle ruler only on Shift + mouse-down in the clicked chart', () => {
    const t = setup();
    const other = setup();
    fireEvent.keyDown(window, { key: 'Shift' });
    expect(t.onSelectTool).not.toHaveBeenCalled();
    expect(other.onSelectTool).not.toHaveBeenCalled();
    fireEvent.mouseDown(t.container, {
      clientX: 100,
      clientY: 400,
      button: 0,
      shiftKey: true,
    });
    expect(t.onSelectTool).toHaveBeenCalledWith('measure');
    expect(other.onSelectTool).not.toHaveBeenCalled();
    fireEvent.mouseMove(window, { clientX: 200, clientY: 350, shiftKey: true });
    fireEvent.mouseUp(window, { clientX: 200, clientY: 350, shiftKey: true });
    expect(preview).toHaveBeenLastCalledWith(
      expect.objectContaining({
        measure: true,
        time: 100,
        time2: 200,
        price: 100,
        price2: 150,
      }),
    );
    expect(t.onAdd).not.toHaveBeenCalled();
    expect(t.onToolFinished).toHaveBeenCalledOnce();
    t.click(300, 250);
    expect(t.onSelectTool).toHaveBeenCalledOnce();
    expect(t.onAdd).not.toHaveBeenCalled();
  });

  it('cancels a Shift-click without a drag and leaves the normal cursor active', () => {
    const t = setup();
    fireEvent.mouseDown(t.container, {
      clientX: 100,
      clientY: 400,
      button: 0,
      shiftKey: true,
    });
    fireEvent.mouseUp(window, { clientX: 100, clientY: 400, shiftKey: true });
    expect(t.onToolFinished).toHaveBeenCalledOnce();
    expect(preview).toHaveBeenLastCalledWith(null);
    t.drag(150, 350, 250, 300);
    expect(t.onSelectTool).toHaveBeenCalledOnce();
    expect(t.onAdd).not.toHaveBeenCalled();
  });

  it('preserves Shift-click multi-selection of existing drawings', () => {
    const t = setup();
    t.manager.setDrawings([
      { id: 'level', type: 'horizontal', color: '#000000', price: 100 },
    ]);
    fireEvent.mouseDown(t.container, {
      clientX: 150,
      clientY: 400,
      button: 0,
      shiftKey: true,
    });
    fireEvent.mouseUp(window, { clientX: 150, clientY: 400, shiftKey: true });
    expect(t.onSelectTool).not.toHaveBeenCalled();
    expect(t.onSelectionChange).toHaveBeenCalledWith(['level']);
  });

  it('does not start Measure on UI controls or a secondary mouse button', () => {
    const t = setup();
    const button = document.createElement('button');
    t.container.append(button);
    fireEvent.mouseDown(button, {
      clientX: 100,
      clientY: 100,
      button: 0,
      shiftKey: true,
    });
    fireEvent.mouseDown(t.container, {
      clientX: 100,
      clientY: 100,
      button: 2,
      shiftKey: true,
    });
    expect(t.onSelectTool).not.toHaveBeenCalled();
  });

  it("keeps the explicitly selected Measure tool's two-click workflow", () => {
    const t = setup();
    t.manager.setTool('measure');
    t.click(100, 400);
    expect(t.onToolFinished).not.toHaveBeenCalled();
    t.click(200, 350);
    expect(t.onToolFinished).toHaveBeenCalledOnce();
    expect(preview).toHaveBeenLastCalledWith(
      expect.objectContaining({ measure: true, price2: 150 }),
    );
    expect(t.onAdd).not.toHaveBeenCalled();
  });

  it('uses Shift to angle-snap a trendline without switching to Measure', () => {
    const t = setup();
    t.manager.setTool('trendline');
    fireEvent.keyDown(window, { key: 'Shift' });
    expect(t.onSelectTool).not.toHaveBeenCalled();

    fireEvent.mouseDown(t.container, { clientX: 100, clientY: 400, button: 0 });
    fireEvent.mouseMove(window, { clientX: 200, clientY: 350, shiftKey: true });
    fireEvent.mouseUp(window, { clientX: 200, clientY: 350, shiftKey: true });

    expect(t.onAdd).toHaveBeenCalledOnce();
    const drawing = t.onAdd.mock.calls[0]![0];
    expect(drawing.type).toBe('trendline');
    expect(drawing.time2! - drawing.time!).toBeCloseTo(drawing.price2! - drawing.price!);
  });
  it('keeps a trendline armed when Shift is held before its first anchor', () => {
    const t = setup();
    t.manager.setTool('trendline');
    fireEvent.keyDown(window, { key: 'Shift' });
    fireEvent.mouseDown(t.container, {
      clientX: 100,
      clientY: 400,
      button: 0,
      shiftKey: true,
    });
    fireEvent.mouseUp(window, { clientX: 100, clientY: 400, shiftKey: true });
    fireEvent.mouseDown(t.container, {
      clientX: 200,
      clientY: 350,
      button: 0,
      shiftKey: true,
    });
    fireEvent.mouseUp(window, { clientX: 200, clientY: 350, shiftKey: true });
    expect(t.onSelectTool).not.toHaveBeenCalled();
    expect(t.onAdd).toHaveBeenCalledWith(expect.objectContaining({ type: 'trendline' }));
    expect(t.onAdd.mock.calls[0]![0].measure).not.toBe(true);
  });
});

describe('three-point Fib Extension interaction', () => {
  it('waits for three clicks and keeps all three coordinates', () => {
    const t = setup();
    t.manager.setTool('fibextension');
    t.click(100, 400);
    t.click(200, 300);
    expect(t.onAdd).not.toHaveBeenCalled();
    t.click(300, 350);
    expect(t.onAdd).toHaveBeenCalledTimes(1);
    expect(t.onAdd.mock.calls[0]![0]).toMatchObject({
      type: 'fibextension',
      price: 100,
      price2: 200,
      price3: 150,
      time: 100,
      time2: 200,
      time3: 300,
    });
    expect(t.onToolFinished).toHaveBeenCalledOnce();
  });
  it('accepts a dragged swing then a third click, and can cancel before committing', () => {
    const t = setup();
    t.manager.setTool('fibextension');
    t.drag(100, 400, 200, 300);
    expect(t.onAdd).not.toHaveBeenCalled();
    t.click(300, 350);
    expect(t.onAdd).toHaveBeenCalledOnce();
    t.manager.setTool('fibextension');
    t.click(120, 410);
    t.click(220, 310);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(t.onAdd).toHaveBeenCalledOnce();
  });
  it('moves the third handle independently and moves all three anchors on a body drag', () => {
    const t = setup();
    const ext: DrawingLine = {
      id: 'extension',
      type: 'fibextension',
      color: '#000000',
      price: 100,
      price2: 200,
      price3: 150,
      time: 100,
      time2: 200,
      time3: 300,
    };
    t.manager.setDrawings([ext]);
    t.drag(300, 350, 330, 330);
    expect(t.onUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        price: 100,
        price2: 200,
        price3: 170,
        time: 100,
        time2: 200,
        time3: 330,
      }),
    );
    t.manager.setDrawings([ext]);
    t.drag(250, 350, 300, 330);
    expect(t.onUpdate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        price: 120,
        price2: 220,
        price3: 170,
        time: 150,
        time2: 250,
        time3: 350,
      }),
    );
  });
});

describe('position drag interaction', () => {
  it.each(['long', 'short'] as const)(
    'keeps locked R/R while dragging either bracket of a following %s position',
    (side) => {
      const t = setup();
      const sign = side === 'long' ? 1 : -1;
      const drawing: DrawingLine = {
        id: 'position',
        type: 'position',
        color: '#787b86',
        side,
        time: 100,
        time2: 300,
        price: 200,
        targetPrice: 200 + sign * 60,
        stopPrice: 200 - sign * 20,
        lockRiskReward: true,
        rewardRiskRatio: 3,
        extendFromCurrent: true,
        extendBars: 2,
      };
      t.manager.setDrawings([drawing]);
      t.drag(300, 500 - drawing.stopPrice!, 300, 500 - (200 - sign * 30));
      expect(t.onUpdate).toHaveBeenLastCalledWith(
        expect.objectContaining({
          price: 200,
          stopPrice: 200 - sign * 30,
          targetPrice: 200 + sign * 90,
          time: 100,
          time2: 420,
          extendBars: 2,
        }),
      );
      t.manager.setDrawings([drawing]);
      t.drag(300, 500 - drawing.targetPrice!, 300, 500 - (200 + sign * 30));
      expect(t.onUpdate).toHaveBeenLastCalledWith(
        expect.objectContaining({
          price: 200,
          stopPrice: 200 - sign * 10,
          targetPrice: 200 + sign * 30,
          time: 100,
          time2: 420,
        }),
      );
    },
  );
  it('adapts the default entry label when a new position uses the opposite direction', () => {
    const t = setup();
    const settings = getPositionSettings({
      type: 'position',
      side: 'long',
    } as DrawingLine);
    t.manager.setStyleDefaults({ position: { positionSettings: settings } });
    t.manager.setTool('short-position');
    t.click(100, 300);
    t.click(300, 350);
    expect(t.onAdd).toHaveBeenLastCalledWith(
      expect.objectContaining({
        side: 'short',
        positionSettings: expect.objectContaining({ entryLabel: 'Short' }),
      }),
    );
    expect(settings.entryLabel).toBe('Long');
  });
});
