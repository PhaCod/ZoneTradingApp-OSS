import { act, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { getPreference } from '../../../src/features/account-preferences/store.ts';
import {
  chordFromEvent,
  chordMatches,
  formatChord,
  isEditableTarget,
  toAriaKeyShortcuts,
} from '../../../src/features/keyboard-shortcuts/chord.ts';
import {
  checkChord,
  findConflicts,
  reservedReason,
  scopesIntersect,
} from '../../../src/features/keyboard-shortcuts/conflicts.ts';
import { markShortcutHandled } from '../../../src/features/keyboard-shortcuts/consumed.ts';
import {
  drawingToolActionId,
  getShortcutDefinition,
  SHORTCUT_DEFINITIONS,
} from '../../../src/features/keyboard-shortcuts/registry.ts';
import {
  assignShortcut,
  getResolvedBindings,
  KEYBOARD_KEY,
  KEYBOARD_NAMESPACE,
  parseShortcutDocument,
  resetAllShortcuts,
  resetShortcut,
  resolveBindings,
  setShortcutBinding,
} from '../../../src/features/keyboard-shortcuts/store.ts';
import { useShortcut } from '../../../src/features/keyboard-shortcuts/useShortcut.ts';

const key = (init: KeyboardEventInit) =>
  new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });

describe('key chords', () => {
  it('uses physical codes and the platform mod key', () => {
    const ctrlK = key({ code: 'KeyK', key: 'k', ctrlKey: true });
    const metaK = key({ code: 'KeyK', key: 'k', metaKey: true });
    expect(chordFromEvent(ctrlK, false)).toEqual({ code: 'KeyK', mod: true });
    expect(chordFromEvent(metaK, true)).toEqual({ code: 'KeyK', mod: true });
    // Meta on Windows and Ctrl on macOS are not the `mod` key.
    expect(chordFromEvent(metaK, false)).toBeNull();
    expect(chordFromEvent(ctrlK, true)).toBeNull();
    expect(
      chordFromEvent(key({ code: 'ShiftLeft', key: 'Shift', shiftKey: true })),
    ).toBeNull();
    // Alt+T on a macOS layout produces "†" but keeps the physical code.
    expect(
      chordMatches(key({ code: 'KeyT', key: '†', altKey: true }), {
        code: 'KeyT',
        alt: true,
      }),
    ).toBe(true);
    // Synthetic events without a code derive it from the key.
    expect(chordFromEvent(key({ key: 'c' }), false)).toEqual({ code: 'KeyC' });
  });

  it('formats labels and aria values per platform', () => {
    const chord = { code: 'KeyZ', mod: true, shift: true };
    expect(formatChord(chord, false)).toBe('Ctrl+Shift+Z');
    expect(formatChord(chord, true)).toBe('⌘⇧Z');
    expect(formatChord({ code: 'ArrowLeft' }, false)).toBe('←');
    expect(toAriaKeyShortcuts(chord, false)).toBe('Control+Shift+Z');
    expect(toAriaKeyShortcuts({ code: 'KeyK', mod: true }, true)).toBe('Meta+K');
  });

  it('guards every kind of text entry', () => {
    const input = document.createElement('input');
    const box = document.createElement('div');
    box.setAttribute('role', 'textbox');
    const child = document.createElement('span');
    box.append(child);
    expect(isEditableTarget(input)).toBe(true);
    expect(isEditableTarget(child)).toBe(true);
    expect(isEditableTarget(document.body)).toBe(false);
  });
});

describe('shortcut registry and conflicts', () => {
  it('declares unique ids and unbound-by-default drawing tool actions', () => {
    const ids = SHORTCUT_DEFINITIONS.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(getShortcutDefinition(drawingToolActionId('ray'))).toMatchObject({
      scope: 'drawing',
      defaults: [],
      rebindable: true,
    });
    expect(getShortcutDefinition('drawing.tool.Bad Tool')).toBeUndefined();
    expect(getResolvedBindings().get('drawing.tool.ray')).toEqual([]);
    expect(getResolvedBindings().get('drawing.tool.trendline')).toEqual([
      { code: 'KeyT', alt: true },
    ]);
  });

  it('has no conflicts between default bindings', () => {
    expect(findConflicts(resolveBindings({}).bindings)).toEqual([]);
  });

  it('rejects reserved chords and reports intersecting-scope conflicts', () => {
    expect(reservedReason({ code: 'KeyW', mod: true })).toBe('browser');
    expect(reservedReason({ code: 'F5' })).toBe('browser');
    expect(reservedReason({ code: 'Digit4' })).toBe('typing');
    expect(reservedReason({ code: 'KeyA', mod: true })).toBe('text');
    expect(reservedReason({ code: 'Escape' })).toBe('fixed');
    expect(reservedReason({ code: 'KeyK' })).toBeNull();
    expect(scopesIntersect('global', 'replay')).toBe(true);
    expect(scopesIntersect('chart', 'drawing')).toBe(true);

    const { bindings } = resolveBindings({});
    expect(checkChord('chart.typeLine', { code: 'KeyC' }, bindings)).toEqual({
      kind: 'conflict',
      ids: ['chart.typeCandles'],
    });
    expect(checkChord('drawing.tool.ray', { code: 'KeyK', mod: true }, bindings)).toEqual(
      {
        kind: 'conflict',
        ids: ['app.symbolSearch'],
      },
    );
    expect(checkChord('chart.typeLine', { code: 'ArrowLeft' }, bindings)).toEqual({
      kind: 'reserved',
      reason: 'fixed',
    });
    // Replay keeps its arrows: the drawing nudge yields only with a selection.
    expect(checkChord('replay.stepBack', { code: 'ArrowLeft' }, bindings)).toEqual({
      kind: 'ok',
    });
    expect(checkChord('chart.typeLine', { code: 'KeyQ' }, bindings)).toEqual({
      kind: 'ok',
    });
  });
});

describe('shortcut overrides in account preferences', () => {
  it('stores only overrides under keyboard/shortcuts and resolves them', () => {
    setShortcutBinding('chart.typeCandles', [{ code: 'KeyK' }]);
    expect(getPreference(KEYBOARD_NAMESPACE, KEYBOARD_KEY)).toEqual({
      version: 1,
      overrides: { 'chart.typeCandles': [{ code: 'KeyK' }] },
    });
    expect(getResolvedBindings().match(key({ code: 'KeyK', key: 'k' }))).toBe(
      'chart.typeCandles',
    );
    expect(getResolvedBindings().match(key({ code: 'KeyC', key: 'c' }))).toBeNull();

    // Setting the default again removes the override instead of storing it.
    setShortcutBinding('chart.typeCandles', [{ code: 'KeyC' }]);
    expect(getPreference(KEYBOARD_NAMESPACE, KEYBOARD_KEY)).toBeUndefined();
  });

  it('unbinds with null, replaces conflicts explicitly and resets', () => {
    setShortcutBinding('drawing.copy', []);
    expect(getResolvedBindings().overrides).toEqual({ 'drawing.copy': null });
    expect(getResolvedBindings().get('drawing.copy')).toEqual([]);

    assignShortcut('chart.typeLine', { code: 'KeyC' }, ['chart.typeCandles']);
    expect(getResolvedBindings().get('chart.typeLine')).toEqual([{ code: 'KeyC' }]);
    expect(getResolvedBindings().get('chart.typeCandles')).toEqual([]);

    assignShortcut('drawing.tool.ray', { code: 'KeyR', alt: true }, [
      'drawing.tool.rectangle',
    ]);
    expect(
      getResolvedBindings().match(key({ code: 'KeyR', altKey: true }), ['drawing']),
    ).toBe('drawing.tool.ray');

    resetShortcut('chart.typeLine');
    expect(getResolvedBindings().get('chart.typeLine')).toEqual([{ code: 'KeyL' }]);
    resetAllShortcuts();
    expect(getPreference(KEYBOARD_NAMESPACE, KEYBOARD_KEY)).toBeUndefined();
  });

  it('parses untrusted documents and keeps unknown ids from newer clients', () => {
    expect(
      parseShortcutDocument({
        version: 1,
        overrides: {
          'future.action': [{ code: 'KeyP', shift: true }],
          'chart.typeLine': [{ code: 'Shift' }, { code: 'bad code' }],
          'Bad Id': [{ code: 'KeyB' }],
          'drawing.undo': null,
        },
      }),
    ).toEqual({
      version: 1,
      overrides: {
        'future.action': [{ code: 'KeyP', shift: true }],
        'chart.typeLine': null,
        'drawing.undo': null,
      },
    });
    expect(parseShortcutDocument({ version: 2, overrides: {} }).overrides).toEqual({});

    setShortcutBinding('chart.typeLine', [{ code: 'KeyQ' }]);
    // Simulate a newer client's id arriving with the account document.
    setShortcutBinding('chart.typeLine', [{ code: 'KeyQ' }], {
      ...getResolvedBindings().overrides,
      'future.action': [{ code: 'KeyP' }],
    });
    resetAllShortcuts();
    expect(getPreference(KEYBOARD_NAMESPACE, KEYBOARD_KEY)).toEqual({
      version: 1,
      overrides: { 'future.action': [{ code: 'KeyP' }] },
    });
  });
});

function ReplayProbe({ onStep }: { onStep: () => void }) {
  useShortcut('replay.stepForward', onStep, { deferred: true });

  return null;
}

describe('useShortcut', () => {
  it('lets a later contextual handler (drawing nudge) win over a deferred replay step', () => {
    vi.useFakeTimers();
    const onStep = vi.fn();
    render(<ReplayProbe onStep={onStep} />);
    const nudge = (event: KeyboardEvent) => {
      if (event.code === 'ArrowRight') {
        event.preventDefault();
        markShortcutHandled(event);
      }
    };
    window.addEventListener('keydown', nudge);
    act(() => {
      window.dispatchEvent(key({ code: 'ArrowRight', key: 'ArrowRight' }));
      vi.runAllTimers();
    });
    expect(onStep).not.toHaveBeenCalled();
    window.removeEventListener('keydown', nudge);

    act(() => {
      window.dispatchEvent(key({ code: 'ArrowRight', key: 'ArrowRight' }));
      vi.runAllTimers();
    });
    expect(onStep).toHaveBeenCalledTimes(1);

    // Rebinding takes effect without re-subscribing.
    act(() => setShortcutBinding('replay.stepForward', [{ code: 'Period' }]));
    act(() => {
      window.dispatchEvent(key({ code: 'ArrowRight', key: 'ArrowRight' }));
      window.dispatchEvent(key({ code: 'Period', key: '.' }));
      vi.runAllTimers();
    });
    expect(onStep).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});
