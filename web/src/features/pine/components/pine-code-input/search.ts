import { StateEffect, StateField, Text } from '@codemirror/state';
import {
  Decoration,
  ViewPlugin,
  type EditorView,
  type ViewUpdate,
} from '@codemirror/view';
import { SearchQuery } from '@codemirror/search';

export const changeSearch = StateEffect.define<SearchQuery>();
const searchQuery = StateField.define({
  create: () => new SearchQuery({ search: '', literal: true }),
  update(query, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(changeSearch)) {
        return effect.value;
      }
    }

    return query;
  },
});

function marks(view: EditorView) {
  const query = view.state.field(searchQuery);
  if (!query.valid) {
    return Decoration.none;
  }
  const ranges = [];
  for (const visible of view.visibleRanges) {
    const cursor = query.getCursor(view.state, visible.from, visible.to);
    for (let next = cursor.next(); !next.done; next = cursor.next()) {
      const match = next.value;
      if (match.from < match.to) {
        ranges.push(
          Decoration.mark({ class: 'cm-searchMatch' }).range(match.from, match.to),
        );
      }
    }
  }

  return Decoration.set(ranges, true);
}

const searchHighlights = ViewPlugin.fromClass(
  class {
    decorations;
    constructor(view: EditorView) {
      this.decorations = marks(view);
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.state.field(searchQuery) !== update.startState.field(searchQuery)
      ) {
        this.decorations = marks(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

export const pineSearchHighlights = [searchQuery, searchHighlights];

export function findMatches(source: string, search: string, caseSensitive: boolean) {
  const query = new SearchQuery({ search, caseSensitive, literal: true });
  const matches: { from: number; to: number }[] = [];
  if (query.valid) {
    const cursor = query.getCursor(Text.of(source.split('\n')));
    for (let next = cursor.next(); !next.done; next = cursor.next()) {
      matches.push({ from: next.value.from, to: next.value.to });
    }
  }

  return { query, matches };
}
