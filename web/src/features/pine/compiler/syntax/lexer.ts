// ZoneTrading Pine compiler: lexer (independent implementation).
//
// Pine is indentation sensitive. Blocks use 4 spaces (or one tab) per level.
// A physical line continues the previous one when it is wrapped inside ( ) or [ ],
// when the previous line ends with an operator or comma, or when it is indented by
// a width that is not a multiple of four.
import { DiagnosticBag, type SourceSpan } from '../diagnostics.ts';
import {
  CONTINUES_LINE,
  KEYWORDS,
  OPERATORS,
  PUNCTUATION,
  type Token,
  type TokenKind,
} from './tokens.ts';

export interface Annotation {
  name: string;
  value: string;
  line: number;
}

export interface LexResult {
  tokens: Token[];
  annotations: Annotation[];
  diagnostics: DiagnosticBag;
}

const ESCAPES: Record<string, string> = {
  n: '\n',
  t: '\t',
  r: '\r',
  '\\': '\\',
  '"': '"',
  "'": "'",
};

function indentWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    if (char === ' ') {
      width += 1;
    } else if (char === '\t') {
      width += 4;
    } else {
      break;
    }
  }

  return width;
}

export function lex(source: string, diagnostics = new DiagnosticBag()): LexResult {
  const tokens: Token[] = [];
  const annotations: Annotation[] = [];
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const indents = [0];
  let depth = 0;
  let offset = 0;

  const push = (
    kind: TokenKind,
    value: string,
    line: number,
    column: number,
    length: number,
    at: number,
  ) => {
    tokens.push({
      kind,
      value,
      line,
      column,
      endLine: line,
      endColumn: column + Math.max(1, length),
      offset: at,
    });
  };
  const last = () => tokens.at(-1);
  const lineOpen = () => {
    const previous = last();

    return !!previous && previous.kind !== 'newline' && previous.kind !== 'indent';
  };

  for (let index = 0; index < lines.length; index++) {
    const text = lines[index]!;
    const lineNumber = index + 1;
    const lineStart = offset;
    offset += text.length + 1;
    const trimmed = text.trim();

    if (!trimmed || trimmed.startsWith('//')) {
      const annotation = /^\/\/\s*@([A-Za-z_]+)\s*(?:=\s*)?(.*)$/.exec(trimmed);
      if (annotation) {
        annotations.push({
          name: annotation[1]!,
          value: annotation[2]!.trim(),
          line: lineNumber,
        });
      }
      continue;
    }

    const width = indentWidth(text);
    const previous = last();
    const continues =
      depth > 0 ||
      (lineOpen() &&
        (previous!.kind === 'operator' ||
          previous!.kind === 'punct' ||
          previous!.kind === 'keyword') &&
        CONTINUES_LINE.has(previous!.value)) ||
      (lineOpen() && width > indents.at(-1)! && width % 4 !== 0);

    if (!continues) {
      if (lineOpen()) {
        push('newline', '\n', lineNumber - 1, 1, 1, lineStart - 1);
      }
      const current = indents.at(-1)!;
      if (width > current) {
        indents.push(width);
        push('indent', '', lineNumber, 1, width, lineStart);
      } else if (width < current) {
        while (indents.length > 1 && width < indents.at(-1)!) {
          indents.pop();
          push('dedent', '', lineNumber, 1, width, lineStart);
        }
        if (width !== indents.at(-1)) {
          diagnostics.error('indentation', 'Inconsistent indentation', {
            line: lineNumber,
            column: 1,
            endLine: lineNumber,
            endColumn: width + 1,
          });
        }
      }
    }

    let column = 0;
    while (column < text.length) {
      const char = text[column]!;
      const at = lineStart + column;
      const position = column + 1;
      if (char === ' ' || char === '\t' || char === ' ') {
        column++;
        continue;
      }
      if (char === '/' && text[column + 1] === '/') {
        break;
      }
      if (char === '"' || char === "'") {
        let value = '';
        let cursor = column + 1;
        let closed = false;
        while (cursor < text.length) {
          const next = text[cursor]!;
          if (next === '\\' && cursor + 1 < text.length) {
            const escaped = text[cursor + 1]!;
            value += ESCAPES[escaped] ?? escaped;
            cursor += 2;
            continue;
          }
          if (next === char) {
            closed = true;
            cursor++;
            break;
          }
          value += next;
          cursor++;
        }
        if (!closed) {
          diagnostics.error('unterminated-string', 'Unterminated string literal', {
            line: lineNumber,
            column: position,
            endLine: lineNumber,
            endColumn: text.length + 1,
          });
        }
        push('string', value, lineNumber, position, cursor - column, at);
        column = cursor;
        continue;
      }
      const previousToken = last();
      const memberDot =
        previousToken &&
        (previousToken.kind === 'identifier' ||
          (previousToken.kind === 'punct' &&
            (previousToken.value === ')' || previousToken.value === ']')));
      if (
        /[0-9]/.test(char) ||
        (char === '.' && /[0-9]/.test(text[column + 1] ?? '') && !memberDot)
      ) {
        const match = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(text.slice(column))!;
        const raw = match[0];
        const isFloat = /[.eE]/.test(raw);
        push(isFloat ? 'float' : 'int', raw, lineNumber, position, raw.length, at);
        column += raw.length;
        continue;
      }
      if (char === '#') {
        const match = /^#([0-9a-fA-F]{8}|[0-9a-fA-F]{6})\b/.exec(text.slice(column));
        if (match) {
          push('color', match[0], lineNumber, position, match[0].length, at);
          column += match[0].length;
          continue;
        }
      }
      if (/[A-Za-z_]/.test(char)) {
        const raw = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(column))![0];
        push(
          KEYWORDS.has(raw) ? 'keyword' : 'identifier',
          raw,
          lineNumber,
          position,
          raw.length,
          at,
        );
        column += raw.length;
        continue;
      }
      const operator = OPERATORS.find((candidate) => text.startsWith(candidate, column));
      if (operator) {
        push('operator', operator, lineNumber, position, operator.length, at);
        column += operator.length;
        continue;
      }
      if (PUNCTUATION.has(char)) {
        if (char === '(' || char === '[') {
          depth++;
        } else if ((char === ')' || char === ']') && depth > 0) {
          depth--;
        }
        push('punct', char, lineNumber, position, 1, at);
        column++;
        continue;
      }
      diagnostics.error('unexpected-character', `Unexpected character '${char}'`, {
        line: lineNumber,
        column: position,
        endLine: lineNumber,
        endColumn: position + 1,
      });
      column++;
    }
  }

  const end: SourceSpan = {
    line: lines.length,
    column: (lines.at(-1)?.length ?? 0) + 1,
    endLine: lines.length,
    endColumn: (lines.at(-1)?.length ?? 0) + 1,
  };
  if (lineOpen()) {
    tokens.push({ kind: 'newline', value: '\n', ...end, offset: source.length });
  }
  while (indents.length > 1) {
    indents.pop();
    tokens.push({ kind: 'dedent', value: '', ...end, offset: source.length });
  }
  tokens.push({ kind: 'eof', value: '', ...end, offset: source.length });

  return { tokens, annotations, diagnostics };
}
