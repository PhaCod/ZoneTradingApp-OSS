// ZoneTrading Pine compiler: abstract syntax tree (independent implementation).
import type { SourceSpan } from '../diagnostics.ts';

export type PineVersion = 4 | 5 | 6;

export type Qualifier = 'const' | 'simple' | 'series' | 'input';

export interface TypeRef {
  /** Base name, e.g. `float`, `array`, `map`, `OrderBlock`, `lib.Type`. */
  name: string;
  /** Generic arguments for array<T>, matrix<T>, map<K, V>. */
  args: TypeRef[];
  /** Legacy `float[]` array suffix. */
  arraySuffix: boolean;
  span: SourceSpan;
}

interface Node {
  span: SourceSpan;
}

// ---------- expressions ----------

export interface NumberLiteral extends Node {
  kind: 'number';
  value: number;
  integer: boolean;
}
export interface StringLiteral extends Node {
  kind: 'string';
  value: string;
}
export interface BoolLiteral extends Node {
  kind: 'bool';
  value: boolean;
}
export interface ColorLiteral extends Node {
  kind: 'color';
  value: string;
}
export interface Identifier extends Node {
  kind: 'identifier';
  name: string;
}
export interface MemberExpression extends Node {
  kind: 'member';
  object: Expression;
  property: string;
  propertySpan: SourceSpan;
}
export interface Argument {
  name?: string;
  value: Expression;
  span: SourceSpan;
}
export interface CallExpression extends Node {
  kind: 'call';
  callee: Expression;
  typeArgs: TypeRef[];
  args: Argument[];
}
export interface HistoryExpression extends Node {
  kind: 'history';
  target: Expression;
  offset: Expression;
}
export interface UnaryExpression extends Node {
  kind: 'unary';
  operator: '-' | '+' | 'not';
  operand: Expression;
}
export interface BinaryExpression extends Node {
  kind: 'binary';
  operator: string;
  left: Expression;
  right: Expression;
}
export interface TernaryExpression extends Node {
  kind: 'ternary';
  condition: Expression;
  whenTrue: Expression;
  whenFalse: Expression;
}
export interface TupleExpression extends Node {
  kind: 'tuple';
  items: Expression[];
}
export interface IfExpression extends Node {
  kind: 'if';
  condition: Expression;
  then: Block;
  otherwise?: Block | IfExpression;
}
export interface SwitchCase {
  /** Absent for the default `=>` branch. */
  match?: Expression;
  body: Block;
  span: SourceSpan;
}
export interface SwitchExpression extends Node {
  kind: 'switch';
  subject?: Expression;
  cases: SwitchCase[];
}
export interface ForExpression extends Node {
  kind: 'for';
  counter: string;
  from: Expression;
  to: Expression;
  step?: Expression;
  body: Block;
}
export interface ForInExpression extends Node {
  kind: 'for-in';
  /** `for x in a` gives [x]; `for [i, x] in a` gives [i, x]. */
  names: string[];
  collection: Expression;
  body: Block;
}
export interface WhileExpression extends Node {
  kind: 'while';
  condition: Expression;
  body: Block;
}

export type Expression =
  | NumberLiteral
  | StringLiteral
  | BoolLiteral
  | ColorLiteral
  | Identifier
  | MemberExpression
  | CallExpression
  | HistoryExpression
  | UnaryExpression
  | BinaryExpression
  | TernaryExpression
  | TupleExpression
  | IfExpression
  | SwitchExpression
  | ForExpression
  | ForInExpression
  | WhileExpression;

// ---------- statements ----------

export interface Block extends Node {
  kind: 'block';
  body: Statement[];
}

export interface VariableDeclaration extends Node {
  kind: 'declaration';
  mode?: 'var' | 'varip';
  qualifier?: Qualifier;
  type?: TypeRef;
  name: string;
  nameSpan: SourceSpan;
  value: Expression;
}
export interface TupleDeclaration extends Node {
  kind: 'tuple-declaration';
  names: { name: string; span: SourceSpan }[];
  value: Expression;
}
export interface Assignment extends Node {
  kind: 'assignment';
  operator: ':=' | '+=' | '-=' | '*=' | '/=' | '%=';
  target: Expression;
  value: Expression;
}
export interface Parameter {
  name: string;
  qualifier?: Qualifier;
  type?: TypeRef;
  defaultValue?: Expression;
  span: SourceSpan;
}
export interface FunctionDeclaration extends Node {
  kind: 'function';
  name: string;
  nameSpan: SourceSpan;
  params: Parameter[];
  body: Block;
  isMethod: boolean;
  exported: boolean;
}
export interface TypeField {
  name: string;
  type: TypeRef;
  varip: boolean;
  defaultValue?: Expression;
  span: SourceSpan;
}
export interface TypeDeclaration extends Node {
  kind: 'type';
  name: string;
  fields: TypeField[];
  exported: boolean;
}
export interface EnumField {
  name: string;
  title?: string;
  span: SourceSpan;
}
export interface EnumDeclaration extends Node {
  kind: 'enum';
  name: string;
  fields: EnumField[];
  exported: boolean;
}
export interface ImportDeclaration extends Node {
  kind: 'import';
  path: string;
  alias: string;
}
export interface ExpressionStatement extends Node {
  kind: 'expression';
  expression: Expression;
}
export interface BreakStatement extends Node {
  kind: 'break';
}
export interface ContinueStatement extends Node {
  kind: 'continue';
}

export type Statement =
  | VariableDeclaration
  | TupleDeclaration
  | Assignment
  | FunctionDeclaration
  | TypeDeclaration
  | EnumDeclaration
  | ImportDeclaration
  | ExpressionStatement
  | BreakStatement
  | ContinueStatement;

export interface Script extends Node {
  kind: 'script';
  version: PineVersion;
  /** True when no //@version annotation was present (TradingView then assumes v1). */
  versionMissing: boolean;
  body: Statement[];
}
