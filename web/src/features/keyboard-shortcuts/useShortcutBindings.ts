import { useCallback, useMemo, useSyncExternalStore } from 'react';

import { formatChord, isMacPlatform, toAriaKeyShortcuts } from './chord.ts';
import { drawingToolActionId } from './registry.ts';
import {
  getResolvedBindings,
  subscribeShortcutBindings,
  type ResolvedBindings,
} from './store.ts';

export interface ShortcutBindingsView extends ResolvedBindings {
  /** Display label of the first chord, or '' when unbound. */
  label(id: string): string;
  /** `aria-keyshortcuts` value for every chord, or undefined when unbound. */
  aria(id: string): string | undefined;
}

/**
 * Display hints for drawing tools: the bound `drawing.tool.<tool>` chord, else
 * the catalog's fixed hint (e.g. "Shift" for quick measure).
 */
export function useToolShortcutHint(): (
  tool: string,
  fallback?: string,
) => { label?: string; aria?: string } {
  const view = useShortcutBindings();

  return useCallback(
    (tool: string, fallback?: string) => {
      const id = drawingToolActionId(tool);
      const label = view.label(id);

      return label ? { label, aria: view.aria(id) } : { label: fallback, aria: fallback };
    },
    [view],
  );
}

export function useShortcutBindings(): ShortcutBindingsView {
  const resolved = useSyncExternalStore(subscribeShortcutBindings, getResolvedBindings);

  return useMemo(() => {
    const mac = isMacPlatform();

    return {
      ...resolved,
      label: (id: string) => {
        const chord = resolved.get(id)[0];

        return chord ? formatChord(chord, mac) : '';
      },
      aria: (id: string) => {
        const chords = resolved.get(id);

        return chords.length
          ? chords.map((chord) => toAriaKeyShortcuts(chord, mac)).join(' ')
          : undefined;
      },
    };
  }, [resolved]);
}
