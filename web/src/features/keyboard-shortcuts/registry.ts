import type { MessageKey } from '../../shared/i18n/types.ts';
import type { KeyChord } from './chord.ts';

/**
 * Where a shortcut listens. `global` reaches every surface; chart, drawing and
 * replay handlers all listen while a chart is focused, so they share keys.
 */
export type ShortcutScope = 'global' | 'chart' | 'drawing' | 'replay';
export type ShortcutGroup = 'navigation' | 'chart' | 'drawing' | 'tools' | 'replay';

export interface ShortcutDefinition {
  id: string;
  scope: ShortcutScope;
  group: ShortcutGroup;
  defaults: readonly KeyChord[];
  /** Shared dictionary label; drawing tools take the catalog label instead. */
  labelKey?: MessageKey;
  /** Drawing tool armed by a `drawing.tool.*` action. */
  tool?: string;
  /** Fixed reference rows (typing patterns, nudge, delete) are not rebindable. */
  rebindable: boolean;
  /** Fixed rows describe their keys instead of a chord list. */
  display?: string;
  allowRepeat?: boolean;
}

export const DRAWING_TOOL_PREFIX = 'drawing.tool.';

export function drawingToolActionId(tool: string): string {
  return `${DRAWING_TOOL_PREFIX}${tool}`;
}

export function toolFromActionId(id: string): string | null {
  return id.startsWith(DRAWING_TOOL_PREFIX) ? id.slice(DRAWING_TOOL_PREFIX.length) : null;
}

const mod = (code: string, extra: Partial<KeyChord> = {}): KeyChord => ({
  code,
  mod: true,
  ...extra,
});
const alt = (code: string): KeyChord => ({ code, alt: true });

/** Default drawing-tool chords; every other catalog tool is unbound by default. */
const DEFAULT_TOOL_CHORDS: Record<string, KeyChord> = {
  trendline: alt('KeyT'),
  horizontal: alt('KeyH'),
  fibonacci: alt('KeyF'),
  rectangle: alt('KeyR'),
};

export const SHORTCUT_DEFINITIONS: readonly ShortcutDefinition[] = [
  {
    id: 'app.symbolSearch',
    scope: 'global',
    group: 'navigation',
    defaults: [mod('KeyK')],
    labelKey: 'shortcutSymbolSearch',
    rebindable: true,
  },
  {
    id: 'chart.typeCandles',
    scope: 'chart',
    group: 'chart',
    defaults: [{ code: 'KeyC' }],
    labelKey: 'shortcutTypeCandles',
    rebindable: true,
  },
  {
    id: 'chart.typeLine',
    scope: 'chart',
    group: 'chart',
    defaults: [{ code: 'KeyL' }],
    labelKey: 'shortcutTypeLine',
    rebindable: true,
  },
  {
    id: 'chart.toggleFootprint',
    scope: 'chart',
    group: 'chart',
    defaults: [{ code: 'KeyF' }],
    labelKey: 'shortcutToggleFootprint',
    rebindable: true,
  },
  {
    id: 'chart.intervalPrompt',
    scope: 'chart',
    group: 'chart',
    defaults: [],
    labelKey: 'shortcutIntervalPrompt',
    rebindable: false,
    display: '0–9',
  },
  {
    id: 'chart.symbolPrompt',
    scope: 'chart',
    group: 'chart',
    defaults: [],
    labelKey: 'shortcutSymbolPrompt',
    rebindable: false,
    display: 'A–Z',
  },
  {
    id: 'drawing.undo',
    scope: 'drawing',
    group: 'drawing',
    defaults: [mod('KeyZ')],
    labelKey: 'shortcutUndo',
    rebindable: true,
    allowRepeat: true,
  },
  {
    id: 'drawing.redo',
    scope: 'drawing',
    group: 'drawing',
    defaults: [mod('KeyZ', { shift: true }), mod('KeyY')],
    labelKey: 'shortcutRedo',
    rebindable: true,
    allowRepeat: true,
  },
  {
    id: 'drawing.copy',
    scope: 'drawing',
    group: 'drawing',
    defaults: [mod('KeyC')],
    labelKey: 'shortcutCopyDrawing',
    rebindable: true,
  },
  {
    id: 'drawing.paste',
    scope: 'drawing',
    group: 'drawing',
    defaults: [mod('KeyV')],
    labelKey: 'shortcutPasteDrawing',
    rebindable: true,
  },
  {
    id: 'drawing.duplicate',
    scope: 'drawing',
    group: 'drawing',
    defaults: [mod('KeyD')],
    labelKey: 'shortcutDuplicateDrawing',
    rebindable: true,
  },
  {
    id: 'drawing.delete',
    scope: 'drawing',
    group: 'drawing',
    defaults: [],
    labelKey: 'shortcutDeleteDrawing',
    rebindable: false,
    display: 'Del / Backspace',
  },
  {
    id: 'drawing.nudge',
    scope: 'drawing',
    group: 'drawing',
    defaults: [],
    labelKey: 'shortcutNudgeDrawing',
    rebindable: false,
    display: '← ↑ → ↓ (Shift ×10)',
  },
  {
    id: 'drawing.cancel',
    scope: 'drawing',
    group: 'drawing',
    defaults: [],
    labelKey: 'shortcutCancelDrawing',
    rebindable: false,
    display: 'Esc',
  },
  {
    id: 'drawing.measure',
    scope: 'drawing',
    group: 'drawing',
    defaults: [],
    labelKey: 'shortcutMeasure',
    rebindable: false,
    display: 'Shift + drag',
  },
  ...Object.entries(DEFAULT_TOOL_CHORDS).map(([tool, chord]): ShortcutDefinition => ({
    id: drawingToolActionId(tool),
    scope: 'drawing',
    group: 'tools',
    defaults: [chord],
    tool,
    rebindable: true,
  })),
  {
    id: 'replay.stepBack',
    scope: 'replay',
    group: 'replay',
    defaults: [{ code: 'ArrowLeft' }],
    labelKey: 'shortcutReplayBack',
    rebindable: true,
    allowRepeat: true,
  },
  {
    id: 'replay.stepForward',
    scope: 'replay',
    group: 'replay',
    defaults: [{ code: 'ArrowRight' }],
    labelKey: 'shortcutReplayForward',
    rebindable: true,
    allowRepeat: true,
  },
];

const BY_ID = new Map(SHORTCUT_DEFINITIONS.map((item) => [item.id, item]));

/**
 * Definition for a known action. Any `drawing.tool.<tool>` id is a valid,
 * unbound-by-default drawing tool action even without a static entry.
 */
export function getShortcutDefinition(id: string): ShortcutDefinition | undefined {
  const known = BY_ID.get(id);
  if (known) {
    return known;
  }
  const tool = toolFromActionId(id);

  return tool && /^[a-z0-9][a-z0-9-]{0,47}$/.test(tool)
    ? { id, scope: 'drawing', group: 'tools', defaults: [], tool, rebindable: true }
    : undefined;
}

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  'navigation',
  'chart',
  'drawing',
  'tools',
  'replay',
];
