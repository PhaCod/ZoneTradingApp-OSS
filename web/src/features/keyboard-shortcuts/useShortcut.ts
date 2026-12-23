import { useEffect, useRef } from 'react';

import { chordMatches, isEditableTarget, isKeyboardOverlayOpen } from './chord.ts';
import { markShortcutHandled, wasShortcutHandled } from './consumed.ts';
import { getShortcutDefinition } from './registry.ts';
import { getResolvedBindings } from './store.ts';

export interface UseShortcutOptions {
  enabled?: boolean;
  /** Also fire while a modal dialog, menu or listbox is open. Default false. */
  allowInOverlay?: boolean;
  /** Skip while any `[role="dialog"]` exists, modal or not. */
  skipWhenAnyDialog?: boolean;
  /** Also fire from text fields for Ctrl/⌘/Alt chords (never bare keys). Default false. */
  allowInEditable?: boolean;
  /**
   * Yield to contextual handlers: run after the event finished dispatching and
   * only if no other handler marked it handled (e.g. drawing nudge vs replay).
   */
  deferred?: boolean;
}

/**
 * The shared shortcut guard: already-handled events, IME composition and text
 * entry are never stolen by an app shortcut.
 */
export function shouldIgnoreShortcutEvent(event: KeyboardEvent): boolean {
  return (
    event.defaultPrevented ||
    wasShortcutHandled(event) ||
    event.isComposing ||
    isEditableTarget(event.target)
  );
}

/**
 * Run `handler` when the bound chord of `id` is pressed. Bindings are read at
 * event time, so rebinding needs no re-subscription. Repeats fire only for
 * actions that allow them; the event's default is prevented when handled.
 */
export function useShortcut(
  id: string,
  handler: (event: KeyboardEvent) => void,
  {
    enabled = true,
    allowInOverlay = false,
    skipWhenAnyDialog = false,
    allowInEditable = false,
    deferred = false,
  }: UseShortcutOptions = {},
): void {
  const handlerRef = useRef(handler);
  useEffect(() => {
    handlerRef.current = handler;
  });

  useEffect(() => {
    if (!enabled) {
      return;
    }
    const definition = getShortcutDefinition(id);
    const timers = new Set<number>();
    const listener = (event: KeyboardEvent) => {
      if (
        allowInEditable
          ? event.defaultPrevented || wasShortcutHandled(event) || event.isComposing
          : shouldIgnoreShortcutEvent(event)
      ) {
        return;
      }
      if (event.repeat && !definition?.allowRepeat) {
        return;
      }
      const chord = getResolvedBindings()
        .get(id)
        .find((item) => chordMatches(event, item));
      if (!chord) {
        return;
      }
      // A rebind to a bare or Shift-only key must never steal typing in fields.
      if (allowInEditable && !chord.mod && !chord.alt && isEditableTarget(event.target)) {
        return;
      }
      if (!allowInOverlay && isKeyboardOverlayOpen()) {
        return;
      }
      if (skipWhenAnyDialog && document.querySelector('[role="dialog"]')) {
        return;
      }
      event.preventDefault();
      if (!deferred) {
        markShortcutHandled(event);
        handlerRef.current(event);

        return;
      }
      const timer = window.setTimeout(() => {
        timers.delete(timer);
        if (!wasShortcutHandled(event)) {
          handlerRef.current(event);
        }
      }, 0);
      timers.add(timer);
    };
    window.addEventListener('keydown', listener);

    return () => {
      window.removeEventListener('keydown', listener);
      for (const timer of timers) {
        window.clearTimeout(timer);
      }
    };
  }, [allowInEditable, allowInOverlay, deferred, enabled, id, skipWhenAnyDialog]);
}
