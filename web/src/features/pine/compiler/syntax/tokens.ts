// ZoneTrading Pine compiler: token model (independent implementation).
import type { SourceSpan } from '../diagnostics.ts';

export type TokenKind =
  | 'identifier'
  | 'keyword'
  | 'int'
  | 'float'
  | 'string'
  | 'color'
  | 'operator'
  | 'punct'
  | 'newline'
  | 'indent'
  | 'dedent'
  | 'eof';

export interface Token extends SourceSpan {
  kind: TokenKind;
  /** Source text; for strings the decoded value. */
  value: string;
  /** Absolute offset of the first character. */
  offset: number;
}

/**
 * Reserved words. Type names (int, float, array…) stay identifiers because they are
 * also namespaces; `to`, `by`, `in` and qualifiers are contextual words.
 */
export const KEYWORDS = new Set([
  'and',
  'or',
  'not',
  'if',
  'else',
  'for',
  'while',
  'switch',
  'var',
  'varip',
  'import',
  'export',
  'method',
  'type',
  'enum',
  'true',
  'false',
  'break',
  'continue',
]);

/** Longest operators first so the lexer is greedy. */
export const OPERATORS = [
  ':=',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '==',
  '!=',
  '<=',
  '>=',
  '=>',
  '+',
  '-',
  '*',
  '/',
  '%',
  '<',
  '>',
  '=',
  '?',
  ':',
] as const;

export const PUNCTUATION = new Set(['(', ')', '[', ']', ',', '.']);

/** Lines ending in these tokens continue on the next physical line. */
export const CONTINUES_LINE = new Set([
  '+',
  '-',
  '*',
  '/',
  '%',
  '<',
  '>',
  '<=',
  '>=',
  '==',
  '!=',
  '?',
  ':',
  ',',
  '=',
  ':=',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  'and',
  'or',
  'not',
]);
