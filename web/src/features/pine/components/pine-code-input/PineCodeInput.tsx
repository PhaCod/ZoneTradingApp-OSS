import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react';
import { Compartment, EditorState } from '@codemirror/state';
import {
  EditorView,
  crosshairCursor,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  redo,
} from '@codemirror/commands';
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from '@codemirror/language';
import {
  autocompletion,
  acceptCompletion,
  closeCompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete';
import { highlightSelectionMatches } from '@codemirror/search';
import { lintGutter, setDiagnostics } from '@codemirror/lint';
import { useScopedTheme } from '../../../../shared/theme/theme-scope/useScopedTheme.ts';
import { PineFindBar } from '../pine-find-bar/PineFindBar.tsx';
import { pineLanguage, pineHighlight, pineFolding } from './language.ts';
import { pineCompletions } from './completions.ts';
import { changeSearch, findMatches, pineSearchHighlights } from './search.ts';
import { pineEditorTheme } from './theme.ts';
import './pine-code-input.css';

export interface PineCodeInputHandle {
  focusLine: (line: number) => void;
  openFind: () => void;
}

export function PineCodeInput({
  ref,
  source,
  label,
  onChange,
  onSubmit,
  onPosition,
  errorLine,
  errorMessage,
  wrapLines = false,
}: {
  ref?: Ref<PineCodeInputHandle>;
  source: string;
  label: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onPosition: (position: { line: number; column: number }) => void;
  errorLine?: number | null;
  errorMessage?: string;
  wrapLines?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const container = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const theme = useScopedTheme();
  const [themeSlot] = useState(() => new Compartment());
  const [wrapSlot] = useState(() => new Compartment());
  const [findOpen, setFindOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [selection, setSelection] = useState({ from: 0, to: 0 });
  const search = useMemo(
    () => findMatches(source, query, caseSensitive),
    [source, query, caseSensitive],
  );
  const searchSnapshot = useRef(search);
  useLayoutEffect(() => {
    searchSnapshot.current = search;
  }, [search]);
  const current = search.matches.findIndex(
    (match) => match.from === selection.from && match.to === selection.to,
  );
  const initial = useRef({ source, label, theme, wrapLines });

  const openFind = () => {
    const view = editor.current;
    if (view) {
      const selected = view.state.sliceDoc(
        view.state.selection.main.from,
        view.state.selection.main.to,
      );
      if (selected && selected.length <= 256 && !selected.includes('\n')) {
        setQuery(selected);
      }
    }
    setFindOpen(true);
    requestAnimationFrame(() => {
      const input =
        container.current?.querySelector<HTMLInputElement>('.pine-find-bar input');
      input?.focus();
      input?.select();
    });
  };
  const closeFind = () => {
    setFindOpen(false);
    editor.current?.focus();
  };
  const moveMatch = (direction: 1 | -1) => {
    const view = editor.current;
    if (!view || !search.matches.length) {
      return;
    }
    const index =
      current >= 0
        ? (current + direction + search.matches.length) % search.matches.length
        : direction === 1
          ? Math.max(
              0,
              search.matches.findIndex(
                (match) => match.from >= view.state.selection.main.head,
              ),
            )
          : search.matches.length - 1;
    const match = search.matches[index]!;
    view.dispatch({
      selection: { anchor: match.from, head: match.to },
      scrollIntoView: true,
    });
  };
  const callbacks = useRef({
    onChange,
    onSubmit,
    onPosition,
    openFind,
    closeFind,
    moveMatch,
    findOpen,
  });
  useLayoutEffect(() => {
    callbacks.current = {
      onChange,
      onSubmit,
      onPosition,
      openFind,
      closeFind,
      moveMatch,
      findOpen,
    };
  });

  useEffect(() => {
    if (!host.current) {
      return;
    }
    const seed = initial.current;
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: seed.source,
        extensions: [
          lineNumbers(),
          highlightActiveLineGutter(),
          foldGutter(),
          lintGutter(),
          history(),
          drawSelection(),
          dropCursor(),
          rectangularSelection(),
          crosshairCursor(),
          EditorState.allowMultipleSelections.of(true),
          EditorState.tabSize.of(4),
          indentUnit.of('    '),
          pineLanguage,
          pineFolding,
          syntaxHighlighting(pineHighlight),
          indentOnInput(),
          bracketMatching(),
          closeBrackets(),
          autocompletion({
            override: [pineCompletions],
            maxRenderedOptions: 18,
            defaultKeymap: false,
          }),
          highlightActiveLine(),
          highlightSelectionMatches(),
          pineSearchHighlights,
          themeSlot.of(pineEditorTheme(seed.theme)),
          wrapSlot.of(seed.wrapLines ? EditorView.lineWrapping : []),
          EditorView.contentAttributes.of({
            role: 'textbox',
            'aria-label': seed.label,
            'aria-multiline': 'true',
            spellcheck: 'false',
            autocorrect: 'off',
            autocapitalize: 'off',
          }),
          keymap.of([
            { key: 'Mod-Shift-z', run: redo, preventDefault: true },
            {
              key: 'Mod-Enter',
              run: () => {
                callbacks.current.onSubmit();

                return true;
              },
            },
            {
              key: 'Mod-f',
              run: () => {
                callbacks.current.openFind();

                return true;
              },
            },
            {
              key: 'Escape',
              stopPropagation: true,
              run: () => {
                if (editor.current && closeCompletion(editor.current)) {
                  return true;
                }
                if (!callbacks.current.findOpen) {
                  return true;
                }
                callbacks.current.closeFind();

                return true;
              },
            },
            {
              key: 'F3',
              run: () => {
                callbacks.current.moveMatch(1);

                return true;
              },
            },
            {
              key: 'Shift-F3',
              run: () => {
                callbacks.current.moveMatch(-1);

                return true;
              },
            },
            ...closeBracketsKeymap,
            ...completionKeymap,
            {
              ...indentWithTab,
              run: (view) => acceptCompletion(view) || indentWithTab.run!(view),
            },
            ...defaultKeymap,
            ...historyKeymap,
            ...foldKeymap,
          ]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              callbacks.current.onChange(update.state.doc.toString());
            }
            if (update.docChanged || update.selectionSet) {
              const selected = update.state.selection.main;
              const line = update.state.doc.lineAt(selected.head);
              setSelection({ from: selected.from, to: selected.to });
              callbacks.current.onPosition({
                line: line.number,
                column: selected.head - line.from + 1,
              });
            }
          }),
        ],
      }),
    });
    editor.current = view;

    return () => {
      editor.current = null;
      view.destroy();
    };
  }, [themeSlot, wrapSlot]);

  // Imports replace the document through a transaction; normal typing keeps its view/history.
  useEffect(() => {
    const view = editor.current;
    if (view && view.state.doc.toString() !== source) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: source } });
    }
  }, [source]);
  useEffect(() => {
    editor.current?.dispatch({ effects: themeSlot.reconfigure(pineEditorTheme(theme)) });
  }, [theme, themeSlot]);
  useEffect(() => {
    editor.current?.dispatch({
      effects: wrapSlot.reconfigure(wrapLines ? EditorView.lineWrapping : []),
    });
  }, [wrapLines, wrapSlot]);
  useEffect(() => {
    const view = editor.current;
    if (!view) {
      return;
    }
    const line = errorLine
      ? view.state.doc.line(Math.max(1, Math.min(view.state.doc.lines, errorLine)))
      : null;
    view.dispatch(
      setDiagnostics(
        view.state,
        line
          ? [
              {
                from: line.from,
                to: line.to,
                severity: 'error',
                message: errorMessage ?? '',
              },
            ]
          : [],
      ),
    );
  }, [errorLine, errorMessage, source]);
  useEffect(() => {
    const view = editor.current;
    if (!view) {
      return;
    }
    const { query: nextQuery, matches } = findOpen
      ? searchSnapshot.current
      : findMatches('', '', false);
    view.dispatch({ effects: changeSearch.of(nextQuery) });
    if (matches.length) {
      const match =
        matches.find((item) => item.from >= view.state.selection.main.head) ??
        matches[0]!;
      view.dispatch({
        selection: { anchor: match.from, head: match.to },
        scrollIntoView: true,
      });
    }
  }, [query, caseSensitive, findOpen]);
  useImperativeHandle(ref, () => ({
    openFind,
    focusLine(number) {
      const view = editor.current;
      if (!view) {
        return;
      }
      const line = view.state.doc.line(
        Math.max(1, Math.min(view.state.doc.lines, number)),
      );
      view.dispatch({
        selection: { anchor: line.from, head: line.to },
        effects: EditorView.scrollIntoView(line.from, { y: 'center' }),
      });
      view.focus();
    },
  }));

  return (
    <div
      className="pine-code-input"
      ref={container}
    >
      {findOpen && (
        <PineFindBar
          query={query}
          caseSensitive={caseSensitive}
          current={current + 1}
          total={search.matches.length}
          onQuery={setQuery}
          onCaseSensitive={setCaseSensitive}
          onMove={moveMatch}
          onClose={closeFind}
        />
      )}
      <div
        className="pine-code-input__viewport"
        ref={host}
      />
    </div>
  );
}
