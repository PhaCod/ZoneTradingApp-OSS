import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  DrawingToolsManager,
  type DrawingToolsManagerOptions,
} from '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/manager.ts';
import { setShortcutBinding } from '../../../../../src/features/keyboard-shortcuts/store.ts';
import { wasShortcutHandled } from '../../../../../src/features/keyboard-shortcuts/consumed.ts';

vi.mock(
  '../../../../../src/features/terminal/lib/chart-plugins/drawing-tools/drawings-primitive.ts',
  () => ({
    DrawingsPrimitive: class {
      setIntervalSec() {}
      setAccountEquity() {}
      setAccentColor() {}
      setDrawings() {}
      setPreview() {}
      setSelected() {}
      setHovered() {}
    },
  }),
);

const managers: DrawingToolsManager[] = [];
afterEach(() => {
  managers.splice(0).forEach((manager) => manager.destroy());
  document.body.replaceChildren();
});

function createManager(
  callbacks: Partial<DrawingToolsManagerOptions['callbacks']>,
  resolveShortcut?: DrawingToolsManagerOptions['resolveShortcut'],
) {
  const container = document.createElement('div');
  document.body.append(container);
  const manager = new DrawingToolsManager({
    container,
    timeframe: '5m',
    intervalSec: 300,
    chart: { timeScale: () => ({}), applyOptions() {} },
    series: { attachPrimitive() {}, detachPrimitive() {} },
    callbacks: {
      onAdd() {},
      onUpdate() {},
      onToolFinished() {},
      onRemove() {},
      ...callbacks,
    },
    resolveShortcut,
  } as unknown as DrawingToolsManagerOptions);
  managers.push(manager);

  return manager;
}

const press = (init: KeyboardEventInit) => {
  const event = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  window.dispatchEvent(event);

  return event;
};

describe('drawing manager keyboard actions', () => {
  it('dispatches through an injected resolver', () => {
    const onUndo = vi.fn();
    const onSelectTool = vi.fn();
    createManager({ onUndo, onSelectTool }, (event) =>
      event.code === 'KeyU'
        ? 'drawing.undo'
        : event.code === 'KeyP'
          ? 'drawing.tool.path'
          : null,
    );
    const undo = press({ code: 'KeyU', key: 'u' });
    press({ code: 'KeyP', key: 'p' });
    // Default chords are not used when a resolver is injected.
    press({ code: 'KeyZ', key: 'z', ctrlKey: true });
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(undo.defaultPrevented).toBe(true);
    expect(wasShortcutHandled(undo)).toBe(true);
    expect(onSelectTool).toHaveBeenCalledWith('path');
  });

  it('follows rebound account shortcuts by default, including unbound-by-default tools', () => {
    const onRedo = vi.fn();
    const onSelectTool = vi.fn();
    createManager({ onRedo, onSelectTool });
    press({ code: 'KeyY', key: 'y', ctrlKey: true });
    expect(onRedo).toHaveBeenCalledTimes(1);

    setShortcutBinding('drawing.redo', [{ code: 'KeyR', mod: true, shift: true }]);
    setShortcutBinding('drawing.tool.ray', [{ code: 'KeyY', alt: true }]);
    press({ code: 'KeyY', key: 'y', ctrlKey: true });
    press({ code: 'KeyR', key: 'R', ctrlKey: true, shiftKey: true });
    press({ code: 'KeyY', key: 'y', altKey: true });
    press({ code: 'KeyT', key: 't', altKey: true });
    expect(onRedo).toHaveBeenCalledTimes(2);
    expect(onSelectTool.mock.calls).toEqual([['ray'], ['trendline']]);
  });

  it('ignores keys typed into text fields', () => {
    const onUndo = vi.fn();
    createManager({ onUndo });
    const input = document.createElement('input');
    document.body.append(input);
    input.dispatchEvent(
      new KeyboardEvent('keydown', {
        code: 'KeyZ',
        key: 'z',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(onUndo).not.toHaveBeenCalled();
  });
});
