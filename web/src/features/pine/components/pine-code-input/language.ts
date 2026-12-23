import { StreamLanguage, foldService, HighlightStyle } from '@codemirror/language';
import { tags } from '@lezer/highlight';

const keywords = new Set(
  'if else for to by while switch break continue return export import method type enum var varip and or not'.split(
    ' ',
  ),
);
const types = new Set(
  'int float bool string color line label box table array matrix map chart point'.split(
    ' ',
  ),
);
const namespaces = new Set(
  'ta math str input request barstate syminfo timeframe strategy color line label box table array matrix map chart plot shape size position location format display extend xloc yloc'.split(
    ' ',
  ),
);
const values = new Set(
  'open high low close volume time time_close bar_index last_bar_index hl2 hlc3 ohlc4 hlcc4'.split(
    ' ',
  ),
);

export const pineLanguage = StreamLanguage.define({
  name: 'Pine Script',
  startState: () => ({ indent: 0, block: false }),
  token(stream, state) {
    if (stream.sol()) {
      state.indent = stream.indentation();
      const code = stream.string.replace(/\/\/.*$/, '').trim();
      state.block = /^(?:if|else|for|while|switch)\b/.test(code) || /=>\s*$/.test(code);
    }
    if (stream.eatSpace()) {
      return null;
    }
    if (stream.match('//')) {
      stream.skipToEnd();

      return 'comment';
    }
    if (stream.match(/^(?:"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?)/)) {
      return 'string';
    }
    if (stream.match(/^#[\da-fA-F]{6}(?:[\da-fA-F]{2})?\b/)) {
      return 'color';
    }
    if (stream.match(/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/)) {
      return 'number';
    }
    const word = stream.match(/^[A-Za-z_][\w]*/);
    if (word && typeof word !== 'boolean') {
      const name = word[0]!;
      if (name === 'true' || name === 'false' || name === 'na') {
        return 'atom';
      }
      if (keywords.has(name)) {
        return 'keyword';
      }
      if (types.has(name) && !stream.match(/^\s*\./, false)) {
        return 'type';
      }
      if (namespaces.has(name) && stream.match(/^\s*\./, false)) {
        return 'namespace';
      }
      if (values.has(name)) {
        return 'builtin';
      }
      if (stream.match(/^\s*\(/, false)) {
        return 'function';
      }

      return 'variableName';
    }
    if (stream.match(/^[+*/%=<>!?:&|^-]+/)) {
      return 'operator';
    }
    stream.next();

    return null;
  },
  indent: (state, _text, context) => state.indent + (state.block ? context.unit : 0),
  languageData: {
    commentTokens: { line: '//' },
    closeBrackets: { brackets: ['(', '[', '{', '"', "'"] },
  },
  tokenTable: {
    color: tags.color,
    namespace: tags.namespace,
    function: tags.function(tags.variableName),
  },
});

export const pineHighlight = HighlightStyle.define([
  { tag: tags.keyword, class: 'pine-token-keyword' },
  { tag: tags.comment, class: 'pine-token-comment' },
  { tag: tags.string, class: 'pine-token-string' },
  { tag: [tags.number, tags.bool, tags.atom], class: 'pine-token-number' },
  { tag: [tags.typeName, tags.namespace], class: 'pine-token-type' },
  { tag: tags.function(tags.variableName), class: 'pine-token-function' },
  { tag: [tags.standard(tags.variableName), tags.color], class: 'pine-token-builtin' },
  { tag: tags.operator, class: 'pine-token-operator' },
]);

/** Pine blocks end when the next nonempty line returns to their indentation. */
export const pineFolding = foldService.of((state, start, end) => {
  const first = state.doc.lineAt(start);
  if (!first.text.trim()) {
    return null;
  }
  const indent = first.text.search(/\S/);
  let last = end;
  for (let number = first.number + 1; number <= state.doc.lines; number++) {
    const line = state.doc.line(number);
    if (!line.text.trim()) {
      continue;
    }
    if (line.text.search(/\S/) <= indent) {
      break;
    }
    last = line.to;
  }

  return last > end ? { from: end, to: last } : null;
});
