/**
 * Pre-compile repairs for Pine text that reaches the compiler through a chat model or a
 * clipboard. Every repair keeps the line structure of its input, so diagnostics keep the
 * author's line numbers. The only exception is a source that has no real line break at
 * all but carries literal `\n` escapes: that text is unescaped into lines first.
 * The stored source never changes; these passes run only in front of the compiler.
 */

const FENCE = /^[ \t]*(?:```|~~~)[\w+#.-]*[ \t]*$/;
const OPEN_DOUBLE = new Set(['\u201c', '\u201d', '\u201e', '\u201f', '\u00ab', '\u00bb']);
const OPEN_SINGLE = new Set(['\u2018', '\u2019', '\u201a', '\u201b']);
/** Unicode spaces that word processors and chat renderers put in place of ASCII spaces. */
const SPACE_LIKE = /[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/;
const INVISIBLE = /[\u200b-\u200d\u2060\ufeff]/;

export interface PineTransportRepair {
  source: string;
  /** Machine-readable repair codes, in the order they were applied. */
  fixes: PineTransportFix[];
}

export type PineTransportFix =
  'escaped-newlines' | 'markdown-fence' | 'smart-quotes' | 'unicode-spaces' | 'crlf';

/**
 * A model sometimes returns its JSON-escaped source twice, so the script arrives as one
 * line with literal `\n` sequences and the compiler sees a single comment. Unescape that
 * case only: a source with at least one real line break is left alone.
 */
function unescapeSingleLine(source: string): string | null {
  const body = source.replace(/\s+$/, '');
  if (body.includes('\n') || !/\\n/.test(body)) {
    return null;
  }
  let output = '';
  for (let index = 0; index < body.length; index++) {
    const char = body[index]!;
    if (char !== '\\' || index === body.length - 1) {
      output += char;
      continue;
    }
    const next = body[++index]!;
    output +=
      next === 'n'
        ? '\n'
        : next === 't'
          ? '\t'
          : next === 'r'
            ? ''
            : next === '"' || next === '\\'
              ? next
              : `\\${next}`;
  }

  return output;
}

/** Blank everything outside the first fenced block, and the fence lines themselves. */
function stripFences(lines: string[]): boolean {
  const open = lines.findIndex((line) => FENCE.test(line));
  if (open < 0) {
    return false;
  }
  let close = -1;
  for (let index = open + 1; index < lines.length; index++) {
    if (FENCE.test(lines[index]!)) {
      close = index;
      break;
    }
  }
  const end = close < 0 ? lines.length : close;
  for (let index = 0; index < lines.length; index++) {
    if (index <= open || index >= end) {
      lines[index] = '';
    }
  }

  return true;
}

/**
 * Map typographic quotes used as string delimiters to ASCII and Unicode spaces outside
 * string literals to ASCII spaces. Characters inside ASCII-delimited strings and inside
 * comments are never changed.
 */
function normalizeLine(line: string, fixes: Set<PineTransportFix>): string {
  let output = '';
  let quote: '"' | "'" | null = null;
  let curly = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index]!;
    if (quote) {
      if (char === '\\' && index + 1 < line.length) {
        output += char + line[++index]!;
        continue;
      }
      const closesCurly =
        curly && (quote === '"' ? OPEN_DOUBLE.has(char) : OPEN_SINGLE.has(char));
      if (char === quote || closesCurly) {
        output += quote;
        quote = null;
        curly = false;
        continue;
      }
      output += char;
      continue;
    }
    if (char === '/' && line[index + 1] === '/') {
      return output + line.slice(index);
    }
    if (char === '"' || char === "'") {
      quote = char;
      output += char;
      continue;
    }
    if (OPEN_DOUBLE.has(char) || OPEN_SINGLE.has(char)) {
      quote = OPEN_DOUBLE.has(char) ? '"' : "'";
      curly = true;
      fixes.add('smart-quotes');
      output += quote;
      continue;
    }
    if (SPACE_LIKE.test(char)) {
      fixes.add('unicode-spaces');
      output += ' ';
      continue;
    }
    if (INVISIBLE.test(char)) {
      fixes.add('unicode-spaces');
      continue;
    }
    output += char;
  }

  return output;
}

/** Clean chat/clipboard transport artefacts. Idempotent and line-preserving. */
export function normalizePineTransport(source: string): PineTransportRepair {
  const fixes = new Set<PineTransportFix>();
  let text = source;
  const unescaped = unescapeSingleLine(text);
  if (unescaped != null) {
    text = unescaped;
    fixes.add('escaped-newlines');
  }
  if (text.includes('\r')) {
    text = text.replace(/\r\n?/g, '\n');
    fixes.add('crlf');
  }
  const lines = text.split('\n');
  if (stripFences(lines)) {
    fixes.add('markdown-fence');
  }
  const output = lines.map((line) => normalizeLine(line, fixes)).join('\n');

  return { source: output, fixes: [...fixes] };
}

/**
 * Re-indent a script written with two-space blocks to Pine's four-space blocks by
 * doubling every leading run of spaces. TradingView rejects two-space blocks, so the
 * session tries this only after the unmodified source failed to compile, and keeps it
 * only when the result compiles.
 */
export function doubleTwoSpaceIndent(source: string): string | null {
  const lines = source.split('\n');
  const indents = lines
    .filter((line) => line.trim() && !line.trimStart().startsWith('//'))
    .map((line) => /^ */.exec(line)![0].length);
  if (
    lines.some((line) => /^ *\t/.test(line)) ||
    !indents.some((width) => width % 4 === 2) ||
    indents.some((width) => width % 2 === 1)
  ) {
    return null;
  }

  return lines.map((line) => line.replace(/^ +/, (spaces) => spaces + spaces)).join('\n');
}

export type PineSyntaxFix =
  'c-operators' | 'block-comments' | 'semicolons' | 'foreign-keywords';

const isSpace = (char: string | undefined) => char === undefined || /\s/.test(char);
const IDENTIFIER = /[A-Za-z0-9_]/;
/** JavaScript/Python literals and keywords with a direct Pine equivalent. */
const FOREIGN_WORDS: Record<string, string> = {
  null: 'na',
  None: 'na',
  True: 'true',
  False: 'false',
};

/**
 * Rewrite C-family and Python syntax that chat models put in Pine: `&&`/`||`/`!` become
 * `and`/`or`/`not`; `/* ... *\/` comments are blanked (lines that only held the comment
 * become empty); a statement-ending `;` is dropped; `null`/`None`/`True`/`False` become
 * `na`/`true`/`false` and a leading `elif` becomes `else if`. Strings and `//` comments
 * are untouched and line breaks are kept. TradingView rejects these forms, so the
 * session tries this only after the unmodified source failed and keeps it only when the
 * result compiles. Returns null when nothing changed.
 */
export function repairCStyleSyntax(
  source: string,
): { source: string; fixes: PineSyntaxFix[] } | null {
  const fixes = new Set<PineSyntaxFix>();
  let output = '';
  let quote: string | null = null;
  let lineComment = false;
  let blockComment = false;
  const blanked = new Set<number>();
  let line = 0;
  const word = (text: string, index: number, length: number) => {
    const before = isSpace(output.at(-1)) ? '' : ' ';
    const after = isSpace(source[index + length]) ? '' : ' ';

    return `${before}${text}${after}`;
  };
  for (let index = 0; index < source.length; index++) {
    const char = source[index]!;
    const next = source[index + 1];
    if (char === '\n') {
      line++;
      lineComment = false;
      quote = null;
      output += char;
      continue;
    }
    if (blockComment) {
      if (char === '*' && next === '/') {
        blockComment = false;
        index++;
        output += '  ';
      } else {
        output += ' ';
      }
      blanked.add(line);
      continue;
    }
    if (lineComment) {
      output += char;
      continue;
    }
    if (quote) {
      if (char === '\\' && next !== undefined && next !== '\n') {
        output += char + next;
        index++;
        continue;
      }
      if (char === quote) {
        quote = null;
      }
      output += char;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      output += char;
      continue;
    }
    if (char === '/' && next === '/') {
      lineComment = true;
      output += char;
      continue;
    }
    if (char === '/' && next === '*') {
      blockComment = true;
      fixes.add('block-comments');
      blanked.add(line);
      output += '  ';
      index++;
      continue;
    }
    if ((char === '&' && next === '&') || (char === '|' && next === '|')) {
      fixes.add('c-operators');
      output += word(char === '&' ? 'and' : 'or', index, 2);
      index++;
      continue;
    }
    if (char === '!' && next !== '=') {
      fixes.add('c-operators');
      output += word('not', index, 1);
      continue;
    }
    if (
      char === ';' &&
      /^[ \t]*(?:\/\/.*)?$/.test(source.slice(index + 1).split('\n')[0]!)
    ) {
      fixes.add('semicolons');
      continue;
    }
    if (/[A-Za-z_]/.test(char) && !IDENTIFIER.test(output.at(-1) ?? '')) {
      let end = index;
      while (end < source.length && IDENTIFIER.test(source[end]!)) {
        end++;
      }
      const name = source.slice(index, end);
      const member = output.at(-1) === '.' || source[end] === '.';
      const lineStart = /(?:^|\n)[ \t]*$/.test(output);
      const replacement =
        name === 'elif' && lineStart
          ? 'else if'
          : !member && Object.hasOwn(FOREIGN_WORDS, name)
            ? FOREIGN_WORDS[name]
            : undefined;
      if (replacement) {
        fixes.add('foreign-keywords');
      }
      output += replacement ?? name;
      index = end - 1;
      continue;
    }
    output += char;
  }
  if (!fixes.size) {
    return null;
  }
  const lines = output
    .split('\n')
    .map((text, index) => (blanked.has(index) && !text.trim() ? '' : text));

  return { source: lines.join('\n'), fixes: [...fixes] };
}

/** Data feeds that have no offline source in ZoneTrading. */
const UNAVAILABLE_FEEDS: { pattern: RegExp; feed: string }[] = [
  {
    pattern: /\b(request\.(?:earnings|dividends|splits|financial))\s*\(/,
    feed: 'fundamental',
  },
  { pattern: /\b(request\.economic)\s*\(/, feed: 'economic' },
  { pattern: /\b(request\.(?:quandl|seed))\s*\(/, feed: 'external (Quandl/seed)' },
  {
    pattern: /\b(request\.footprint|(?:footprint|volume_row)\.\w+)\s*\(/,
    feed: 'footprint (tick volume-at-price)',
  },
];

export class PineUnavailableFeedError extends Error {
  readonly line: number;
  readonly pineMessage: string;

  constructor(message: string, line: number) {
    super(message);
    this.line = line;
    this.pineMessage = message;
  }
}

function stripStringsAndComments(line: string): string {
  return line
    .replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""')
    .replace(/\/\/.*$/, '');
}

/**
 * Report the first request for a feed this application cannot supply with a clear,
 * stable message instead of the compiler's generic "not supported".
 */
export function assertAvailableFeeds(source: string): void {
  const lines = source.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const code = stripStringsAndComments(lines[index]!);
    for (const { pattern, feed } of UNAVAILABLE_FEEDS) {
      const match = pattern.exec(code);
      if (match) {
        throw new PineUnavailableFeedError(
          `${match[1]} is not available: ZoneTrading has no ${feed} data feed. ` +
            'Use chart OHLCV series or request.security instead.',
          index + 1,
        );
      }
    }
  }
}
