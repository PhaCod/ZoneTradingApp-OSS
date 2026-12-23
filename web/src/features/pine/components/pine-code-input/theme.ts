import { EditorView } from '@codemirror/view';
import type { Theme } from '../../../../shared/theme/theme.ts';

/** CodeMirror owns its text geometry; colors follow the application's live theme. */
export function pineEditorTheme(theme: Theme) {
  return EditorView.theme(
    {
      '&': {
        height: '100%',
        minHeight: '0',
        fontSize: '12px',
        color: 'var(--foreground)',
        backgroundColor: 'var(--pine-editor-bg)',
      },
      '&.cm-focused': { outline: 'none' },
      '.cm-scroller': {
        overflow: 'auto',
        fontFamily: 'var(--pine-mono)',
        lineHeight: '20px',
        overscrollBehavior: 'contain',
      },
      '.cm-content': { padding: '12px 0', caretColor: 'var(--accent)' },
      '.cm-line': { padding: '0 16px 0 12px' },
      '.cm-gutters': {
        padding: '0 4px',
        borderRight: '0.5px solid var(--border)',
        backgroundColor: 'var(--pine-editor-bg)',
        color: 'var(--pine-gutter)',
      },
      '.cm-lineNumbers .cm-gutterElement': {
        padding: '0 9px 0 10px',
        minWidth: '30px',
        fontSize: '11px',
        fontVariantNumeric: 'tabular-nums',
      },
      '.cm-activeLine': { backgroundColor: 'var(--pine-active-line)' },
      '.cm-activeLineGutter': {
        color: 'var(--foreground)',
        backgroundColor: 'var(--pine-active-line)',
      },
      '.cm-cursor, .cm-dropCursor': {
        borderLeftColor: 'var(--accent)',
        borderLeftWidth: '2px',
      },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
        { backgroundColor: 'var(--pine-selection)' },
      '.cm-matchingBracket': {
        backgroundColor: 'var(--pine-selection)',
        outline: '1px solid color-mix(in srgb, var(--accent) 45%, transparent)',
      },
      '.cm-searchMatch': {
        backgroundColor: 'var(--pine-search)',
        outline: '1px solid color-mix(in srgb, var(--accent) 35%, transparent)',
      },
      '.cm-selectionMatch': {
        backgroundColor: 'var(--pine-active-line)',
        outline: '0.5px solid var(--border)',
      },
      '.cm-foldPlaceholder': {
        color: 'var(--muted)',
        backgroundColor: 'var(--surface)',
        border: '0.5px solid var(--border)',
        borderRadius: '3px',
        padding: '0 4px',
      },
      '.cm-foldGutter .cm-gutterElement': { cursor: 'pointer', padding: '0 2px' },
      '.cm-tooltip': {
        color: 'var(--foreground)',
        backgroundColor: 'var(--surface)',
        border: '0.5px solid var(--border)',
        borderRadius: 'var(--radius)',
        boxShadow: 'none',
        fontSize: '11px',
      },
      '.cm-tooltip-autocomplete > ul': {
        fontFamily: 'var(--pine-mono)',
        maxHeight: '180px',
        maxWidth: 'min(520px, 85vw)',
      },
      '.cm-tooltip-autocomplete > ul > li': { padding: '4px 8px', lineHeight: '20px' },
      '.cm-tooltip-autocomplete ul li[aria-selected]': {
        backgroundColor: 'var(--popup-active)',
        color: 'var(--accent)',
      },
      '.cm-completionDetail': { color: 'var(--muted)', fontSize: '10px' },
      '.cm-diagnostic': { padding: '6px 9px' },
    },
    { dark: theme === 'dark' },
  );
}
