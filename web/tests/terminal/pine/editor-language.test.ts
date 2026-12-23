import { describe, expect, it } from 'vitest';
import { EditorState } from '@codemirror/state';
import { CompletionContext } from '@codemirror/autocomplete';
import {
  foldService,
  getIndentation,
  indentUnit,
  syntaxTree,
} from '@codemirror/language';
import { highlightTree } from '@lezer/highlight';
import {
  pineFolding,
  pineHighlight,
  pineLanguage,
} from '../../../src/features/pine/components/pine-code-input/language.ts';
import { pineCompletions } from '../../../src/features/pine/components/pine-code-input/completions.ts';
import { findMatches } from '../../../src/features/pine/components/pine-code-input/search.ts';

function state(doc: string) {
  return EditorState.create({
    doc,
    extensions: [pineLanguage, pineFolding, indentUnit.of('    ')],
  });
}

describe('Pine code editing language support', () => {
  it('distinguishes comments, strings, namespaces, function calls, numbers and colors', () => {
    const document = state(
      '//@version=6\nindicator("literal // text", overlay=true)\nplot(ta.ema(close, 20), color=#006fee)',
    );
    const tokens: { text: string; className: string }[] = [];
    highlightTree(syntaxTree(document), pineHighlight, (from, to, className) =>
      tokens.push({ text: document.sliceDoc(from, to), className }),
    );
    expect(tokens).toEqual(
      expect.arrayContaining([
        { text: '//@version=6', className: 'pine-token-comment' },
        { text: '"literal // text"', className: 'pine-token-string' },
        { text: 'ta', className: 'pine-token-type' },
        { text: 'ema', className: 'pine-token-function' },
        { text: '20', className: 'pine-token-number' },
        { text: '#006fee', className: 'pine-token-builtin' },
      ]),
    );
  });

  it('uses four-space Pine blocks and folds only their indented body', () => {
    const document = state('if close > open\n    plot(close)\nplot(open)');
    expect(getIndentation(document, document.doc.line(2).from)).toBe(4);
    const fold = document.facet(foldService)[0]!;
    expect(fold(document, 0, document.doc.line(1).to)).toEqual({
      from: document.doc.line(1).to,
      to: document.doc.line(2).to,
    });
    expect(fold(document, document.doc.line(3).from, document.doc.line(3).to)).toBeNull();
  });

  it('completes qualified Pine names without suggesting inside comments or strings', () => {
    const document = state('ta.em');
    const result = pineCompletions(new CompletionContext(document, 5, true));
    expect(result?.from).toBe(0);
    expect(result?.options.some((option) => option.label === 'ta.ema')).toBe(true);
    for (const source of ['// ta.em', '"ta.em"']) {
      const doc = state(source);
      expect(
        pineCompletions(new CompletionContext(doc, source.length - 1, true)),
      ).toBeNull();
    }
  });

  it('finds literal matches with Unicode offsets and optional case sensitivity', () => {
    const source = 'Vàng a+b A+B\na+b';
    expect(findMatches(source, 'a+b', false).matches).toEqual([
      { from: 5, to: 8 },
      { from: 9, to: 12 },
      { from: 13, to: 16 },
    ]);
    expect(findMatches(source, 'a+b', true).matches).toHaveLength(2);
    expect(findMatches(source, '', false).matches).toEqual([]);
  });
});
