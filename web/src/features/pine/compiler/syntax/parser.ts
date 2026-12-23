// ZoneTrading Pine compiler: recursive-descent parser (independent implementation).
import { DiagnosticBag, spanOf, type SourceSpan } from '../diagnostics.ts';
import type {
  Argument,
  Block,
  EnumField,
  Expression,
  ForExpression,
  ForInExpression,
  IfExpression,
  Parameter,
  PineVersion,
  Qualifier,
  Script,
  Statement,
  SwitchCase,
  SwitchExpression,
  TypeField,
  TypeRef,
  WhileExpression,
} from './ast.ts';
import { lex, type Annotation } from './lexer.ts';
import type { Token } from './tokens.ts';

export interface ParseResult {
  script: Script;
  annotations: Annotation[];
  diagnostics: DiagnosticBag;
}

class ParseError extends Error {
  readonly span: SourceSpan;

  constructor(message: string, span: SourceSpan) {
    super(message);
    this.span = spanOf(span);
  }
}

const ASSIGNMENT_OPERATORS = new Set([':=', '+=', '-=', '*=', '/=', '%=']);
const QUALIFIERS = new Set(['const', 'simple', 'series']);

function describe(token: Token): string {
  switch (token.kind) {
    case 'newline':
      return 'end of line without line continuation';
    case 'indent':
      return 'indentation';
    case 'dedent':
      return 'end of block';
    case 'eof':
      return 'end of script';
    case 'string':
      return JSON.stringify(token.value);
    default:
      return token.value;
  }
}

/** Resolves the language version from //@version, inferring legacy scripts without one. */
export function resolveVersion(
  annotations: readonly Annotation[],
  source: string,
): { version: PineVersion; missing: boolean; declared?: number } {
  const declared = annotations.find((item) => item.name === 'version');
  const number = declared ? Number.parseInt(declared.value, 10) : Number.NaN;
  if (Number.isFinite(number)) {
    return {
      version: number >= 6 ? 6 : number === 5 ? 5 : 4,
      missing: false,
      declared: number,
    };
  }

  return { version: /^\s*study\s*\(/m.test(source) ? 4 : 6, missing: true };
}

class Parser {
  private pos = 0;
  private lastConsumed: Token | null = null;
  private readonly tokens: Token[];
  private readonly diagnostics: DiagnosticBag;
  readonly version: PineVersion;

  constructor(tokens: Token[], diagnostics: DiagnosticBag, version: PineVersion) {
    this.tokens = tokens;
    this.diagnostics = diagnostics;
    this.version = version;
  }

  // ---------- token helpers ----------

  private peek(ahead = 0): Token {
    return this.tokens[Math.min(this.pos + ahead, this.tokens.length - 1)]!;
  }

  private is(kind: Token['kind'], value?: string, ahead = 0): boolean {
    const token = this.peek(ahead);

    return token.kind === kind && (value === undefined || token.value === value);
  }

  private isOp(value: string, ahead = 0) {
    return this.is('operator', value, ahead);
  }

  private isPunct(value: string, ahead = 0) {
    return this.is('punct', value, ahead);
  }

  private isKeyword(value: string, ahead = 0) {
    return this.is('keyword', value, ahead);
  }

  /** Contextual words (to, by, in, as, qualifiers) are lexed as identifiers. */
  private isWord(value: string, ahead = 0) {
    return this.is('identifier', value, ahead);
  }

  private isQualifier(ahead = 0) {
    return (
      QUALIFIERS.has(this.peek(ahead).value) &&
      this.is('identifier', undefined, ahead) &&
      this.is('identifier', undefined, ahead + 1)
    );
  }

  private next(): Token {
    const token = this.peek();
    if (token.kind !== 'eof') {
      this.pos++;
    }
    this.lastConsumed = token;

    return token;
  }

  private fail(expected: string, token = this.peek()): never {
    const message =
      token.kind === 'eof' || token.kind === 'newline' || token.kind === 'dedent'
        ? `Mismatched input '${describe(token)}' expecting '${expected}'`
        : `Mismatched input '${describe(token)}' expecting '${expected}'`;
    throw new ParseError(message, token);
  }

  private expect(kind: Token['kind'], value?: string, label = value ?? kind): Token {
    if (!this.is(kind, value)) {
      this.fail(label);
    }

    return this.next();
  }

  private identifierName(): Token {
    // Keywords are accepted as member names (syminfo.type, strategy.long…).
    const token = this.peek();
    if (token.kind === 'identifier' || token.kind === 'keyword') {
      return this.next();
    }

    return this.fail('identifier');
  }

  private atLineEnd(): boolean {
    const token = this.peek();

    return token.kind === 'newline' || token.kind === 'eof' || token.kind === 'dedent';
  }

  private endStatement() {
    if (this.is('newline')) {
      this.next();

      return;
    }
    if (this.lastConsumed?.kind === 'dedent' || this.is('eof') || this.is('dedent')) {
      return;
    }
    this.fail('end of line without line continuation');
  }

  /** Skips the rest of a broken statement, including a block opened by it. */
  private synchronize() {
    while (!this.is('eof') && !this.is('newline') && !this.is('dedent')) {
      if (this.is('indent')) {
        this.skipBlock();
        continue;
      }
      this.next();
    }
    if (this.is('newline')) {
      this.next();
    }
    if (this.is('indent')) {
      this.skipBlock();
    }
  }

  private skipBlock() {
    let depth = 0;
    do {
      const token = this.next();
      if (token.kind === 'indent') {
        depth++;
      } else if (token.kind === 'dedent') {
        depth--;
      }
    } while (depth > 0 && !this.is('eof'));
  }

  private span(start: Token | SourceSpan): SourceSpan {
    return spanOf(start, this.lastConsumed ?? start);
  }

  // ---------- script & statements ----------

  parseScript(versionMissing: boolean): Script {
    const first = this.peek();
    const body = this.parseStatements(() => this.is('eof'));

    return {
      kind: 'script',
      version: this.version,
      versionMissing,
      body,
      span: spanOf(first, this.peek()),
    };
  }

  private parseStatements(done: () => boolean): Statement[] {
    const body: Statement[] = [];
    while (!done() && !this.is('eof')) {
      if (this.is('newline')) {
        this.next();
        continue;
      }
      if (this.is('indent')) {
        const token = this.peek();
        this.diagnostics.error('indentation', 'Unexpected indentation', token);
        this.skipBlock();
        continue;
      }
      const start = this.pos;
      try {
        body.push(this.parseStatement());
        // `a := 1, b := 2` places several statements on one line.
        while (this.isPunct(',')) {
          this.next();
          body.push(this.parseStatement());
        }
        this.endStatement();
      } catch (error) {
        if (!(error instanceof ParseError)) {
          throw error;
        }
        this.diagnostics.error('syntax', error.message, error.span);
        if (this.pos === start) {
          this.next();
        }
        this.synchronize();
      }
    }

    return body;
  }

  private parseIndentedBlock(): Block {
    const start = this.peek();
    this.expect('newline', undefined, 'end of line without line continuation');
    if (!this.is('indent')) {
      this.fail('indented block');
    }
    this.next();
    const body = this.parseStatements(() => this.is('dedent'));
    this.expect('dedent', undefined, 'end of block');

    return { kind: 'block', body, span: this.span(start) };
  }

  /** Body after `=>`: an inline statement or an indented block. */
  private parseBody(): Block {
    if (this.is('newline')) {
      return this.parseIndentedBlock();
    }
    const start = this.peek();
    const body = [this.parseStatement()];
    while (this.isPunct(',')) {
      this.next();
      body.push(this.parseStatement());
    }

    return { kind: 'block', body, span: this.span(start) };
  }

  private parseStatement(): Statement {
    const token = this.peek();
    if (token.kind === 'keyword') {
      switch (token.value) {
        case 'import':
          return this.parseImport();
        case 'export':
          return this.parseExport();
        case 'type':
          if (this.is('identifier', undefined, 1)) {
            return this.parseType(false);
          }
          break;
        case 'enum':
          return this.parseEnum(false);
        case 'method':
          return this.parseFunction(true, false);
        case 'break':
          this.next();

          return { kind: 'break', span: this.span(token) };
        case 'continue':
          this.next();

          return { kind: 'continue', span: this.span(token) };
        default:
          break;
      }
    }
    if (token.kind === 'identifier' && this.isPunct('(', 1) && this.isFunctionHead()) {
      return this.parseFunction(false, false);
    }
    if (this.isPunct('[') && this.isTupleDeclaration()) {
      return this.parseTupleDeclaration();
    }
    const declaration = this.tryDeclaration();
    if (declaration) {
      return declaration;
    }
    const expression = this.parseExpression();
    const operator = this.peek();
    if (operator.kind === 'operator' && ASSIGNMENT_OPERATORS.has(operator.value)) {
      this.next();
      if (
        expression.kind !== 'identifier' &&
        expression.kind !== 'member' &&
        expression.kind !== 'history'
      ) {
        throw new ParseError('Cannot assign to this expression', expression.span);
      }
      const value = this.parseExpression();

      return {
        kind: 'assignment',
        operator: operator.value as ':=',
        target: expression,
        value,
        span: this.span(token),
      };
    }
    if (operator.kind === 'operator' && operator.value === '=') {
      throw new ParseError(
        `Syntax error at input '='. Use ':=' to reassign, or declare a new variable name`,
        operator,
      );
    }

    return { kind: 'expression', expression, span: this.span(token) };
  }

  private parseImport(): Statement {
    const start = this.next();
    let path = '';
    while (!this.isWord('as') && !this.atLineEnd()) {
      path += this.next().value;
    }
    this.next();
    const alias = this.expect('identifier', undefined, 'alias').value;

    return { kind: 'import', path, alias, span: this.span(start) };
  }

  private parseExport(): Statement {
    this.next();
    if (this.isKeyword('type')) {
      return this.parseType(true);
    }
    if (this.isKeyword('enum')) {
      return this.parseEnum(true);
    }
    if (this.isKeyword('method')) {
      return this.parseFunction(true, true);
    }
    if (this.is('identifier') && this.isPunct('(', 1)) {
      return this.parseFunction(false, true);
    }

    return this.fail('function, method, type or enum');
  }

  private isFunctionHead(): boolean {
    let depth = 0;
    for (let index = this.pos + 1; index < this.tokens.length; index++) {
      const token = this.tokens[index]!;
      if (token.kind === 'punct' && (token.value === '(' || token.value === '[')) {
        depth++;
      } else if (token.kind === 'punct' && (token.value === ')' || token.value === ']')) {
        depth--;
        if (depth === 0) {
          const after = this.tokens[index + 1];

          return after?.kind === 'operator' && after.value === '=>';
        }
      } else if (token.kind === 'newline' || token.kind === 'eof') {
        return false;
      }
    }

    return false;
  }

  private isTupleDeclaration(): boolean {
    let depth = 0;
    for (let index = this.pos; index < this.tokens.length; index++) {
      const token = this.tokens[index]!;
      if (token.kind === 'punct' && token.value === '[') {
        depth++;
      } else if (token.kind === 'punct' && token.value === ']') {
        depth--;
        if (depth === 0) {
          const after = this.tokens[index + 1];

          return (
            after?.kind === 'operator' && (after.value === '=' || after.value === ':=')
          );
        }
      } else if (token.kind === 'newline' || token.kind === 'eof') {
        return false;
      }
    }

    return false;
  }

  private parseTupleDeclaration(): Statement {
    const start = this.next();
    const names: { name: string; span: SourceSpan }[] = [];
    while (!this.isPunct(']')) {
      const name = this.expect('identifier', undefined, 'identifier');
      names.push({ name: name.value, span: name });
      if (!this.isPunct(']')) {
        this.expect('punct', ',', ',');
      }
    }
    this.next();
    if (this.isOp(':=')) {
      throw new ParseError(
        'Tuple reassignment is not supported; declare the tuple with =',
        this.peek(),
      );
    }
    this.expect('operator', '=');
    const value = this.parseExpression();

    return { kind: 'tuple-declaration', names, value, span: this.span(start) };
  }

  /** `[var|varip] [qualifier] [Type] name = value`, without consuming on mismatch. */
  private tryDeclaration(): Statement | null {
    const start = this.pos;
    const first = this.peek();
    let mode: 'var' | 'varip' | undefined;
    let qualifier: Qualifier | undefined;
    if (this.isKeyword('var') || this.isKeyword('varip')) {
      mode = this.next().value as 'var';
    }
    if (this.isQualifier()) {
      qualifier = this.next().value as Qualifier;
    }
    let type: TypeRef | undefined;
    if (this.is('identifier') && !this.isOp('=', 1)) {
      const typeStart = this.pos;
      type = this.tryTypeRef() ?? undefined;
      if (!type || !this.is('identifier') || !this.isOp('=', 1)) {
        type = undefined;
        this.pos = typeStart;
      }
    }
    if (this.is('identifier') && this.isOp('=', 1)) {
      const name = this.next();
      this.next();
      const value = this.parseExpression();

      return {
        kind: 'declaration',
        mode,
        qualifier,
        type,
        name: name.value,
        nameSpan: name,
        value,
        span: this.span(first),
      };
    }
    if (mode || qualifier) {
      this.fail('variable declaration');
    }
    this.pos = start;

    return null;
  }

  /** Parses `float`, `array<float>`, `map<string, int>`, `lib.Type`, `float[]`. */
  private tryTypeRef(): TypeRef | null {
    if (!this.is('identifier')) {
      return null;
    }
    const start = this.next();
    let name = start.value;
    while (this.isPunct('.') && this.is('identifier', undefined, 1)) {
      this.next();
      name += `.${this.next().value}`;
    }
    const args: TypeRef[] = [];
    if (this.isOp('<')) {
      const mark = this.pos;
      this.next();
      let ok = true;
      while (ok) {
        const arg = this.tryTypeRef();
        if (!arg) {
          ok = false;
          break;
        }
        args.push(arg);
        if (this.isPunct(',')) {
          this.next();
          continue;
        }
        break;
      }
      if (!ok || !this.isOp('>')) {
        this.pos = mark;

        return null;
      }
      this.next();
    }
    let arraySuffix = false;
    if (this.isPunct('[') && this.isPunct(']', 1)) {
      this.next();
      this.next();
      arraySuffix = true;
    }

    return { name, args, arraySuffix, span: this.span(start) };
  }

  private parseFunction(isMethod: boolean, exported: boolean): Statement {
    const start = this.peek();
    if (isMethod) {
      this.next();
    }
    const name = this.expect('identifier', undefined, 'function name');
    this.expect('punct', '(');
    const params: Parameter[] = [];
    while (!this.isPunct(')')) {
      params.push(this.parseParameter());
      if (!this.isPunct(')')) {
        this.expect('punct', ',', ',');
      }
    }
    this.next();
    this.expect('operator', '=>');
    const body = this.parseBody();

    return {
      kind: 'function',
      name: name.value,
      nameSpan: name,
      params,
      body,
      isMethod,
      exported,
      span: this.span(start),
    };
  }

  private parseParameter(): Parameter {
    const start = this.peek();
    let qualifier: Qualifier | undefined;
    if (this.isQualifier()) {
      qualifier = this.next().value as Qualifier;
    }
    let type: TypeRef | undefined;
    if (
      this.is('identifier') &&
      !this.isPunct(',', 1) &&
      !this.isPunct(')', 1) &&
      !this.isOp('=', 1)
    ) {
      type = this.tryTypeRef() ?? undefined;
    }
    const name = this.expect('identifier', undefined, 'parameter name');
    let defaultValue: Expression | undefined;
    if (this.isOp('=')) {
      this.next();
      defaultValue = this.parseExpression();
    }

    return { name: name.value, qualifier, type, defaultValue, span: this.span(start) };
  }

  private parseType(exported: boolean): Statement {
    const start = this.next();
    const name = this.expect('identifier', undefined, 'type name');
    this.expect('newline', undefined, 'end of line without line continuation');
    this.expect('indent', undefined, 'indented field list');
    const fields: TypeField[] = [];
    while (!this.is('dedent') && !this.is('eof')) {
      if (this.is('newline')) {
        this.next();
        continue;
      }
      const fieldStart = this.peek();
      const varip = this.isKeyword('varip');
      if (varip) {
        this.next();
      }
      const type = this.tryTypeRef();
      if (!type) {
        this.fail('field type');
      }
      const fieldName = this.expect('identifier', undefined, 'field name');
      let defaultValue: Expression | undefined;
      if (this.isOp('=')) {
        this.next();
        defaultValue = this.parseExpression();
      }
      fields.push({
        name: fieldName.value,
        type,
        varip,
        defaultValue,
        span: this.span(fieldStart),
      });
      this.endStatement();
    }
    this.expect('dedent', undefined, 'end of block');

    return { kind: 'type', name: name.value, fields, exported, span: this.span(start) };
  }

  private parseEnum(exported: boolean): Statement {
    const start = this.next();
    const name = this.expect('identifier', undefined, 'enum name');
    this.expect('newline', undefined, 'end of line without line continuation');
    this.expect('indent', undefined, 'indented field list');
    const fields: EnumField[] = [];
    while (!this.is('dedent') && !this.is('eof')) {
      if (this.is('newline')) {
        this.next();
        continue;
      }
      const field = this.identifierName();
      let title: string | undefined;
      if (this.isOp('=')) {
        this.next();
        title = this.expect('string', undefined, 'string title').value;
      }
      fields.push({ name: field.value, title, span: this.span(field) });
      this.endStatement();
    }
    this.expect('dedent', undefined, 'end of block');

    return { kind: 'enum', name: name.value, fields, exported, span: this.span(start) };
  }

  // ---------- expressions ----------

  parseExpression(): Expression {
    if (this.is('keyword')) {
      switch (this.peek().value) {
        case 'if':
          return this.parseIf();
        case 'switch':
          return this.parseSwitch();
        case 'for':
          return this.parseFor();
        case 'while':
          return this.parseWhile();
        default:
          break;
      }
    }

    return this.parseTernary();
  }

  private parseIf(): IfExpression {
    const start = this.next();
    const condition = this.parseExpression();
    const then = this.parseIndentedBlock();
    let otherwise: Block | IfExpression | undefined;
    if (this.isKeyword('else')) {
      this.next();
      otherwise = this.isKeyword('if') ? this.parseIf() : this.parseIndentedBlock();
    }

    return { kind: 'if', condition, then, otherwise, span: this.span(start) };
  }

  private parseSwitch(): SwitchExpression {
    const start = this.next();
    const subject = this.atLineEnd() ? undefined : this.parseExpression();
    this.expect('newline', undefined, 'end of line without line continuation');
    this.expect('indent', undefined, 'indented switch cases');
    const cases: SwitchCase[] = [];
    while (!this.is('dedent') && !this.is('eof')) {
      if (this.is('newline')) {
        this.next();
        continue;
      }
      const caseStart = this.peek();
      try {
        let match: Expression | undefined;
        if (!this.isOp('=>')) {
          match = this.parseTernary();
        }
        this.expect('operator', '=>');
        const body = this.parseBody();
        cases.push({ match, body, span: this.span(caseStart) });
        this.endStatement();
      } catch (error) {
        if (!(error instanceof ParseError)) {
          throw error;
        }
        this.diagnostics.error('syntax', error.message, error.span);
        this.synchronize();
      }
    }
    this.expect('dedent', undefined, 'end of block');

    return { kind: 'switch', subject, cases, span: this.span(start) };
  }

  private parseFor(): ForExpression | ForInExpression {
    const start = this.next();
    if (this.isPunct('[')) {
      this.next();
      const names: string[] = [];
      while (!this.isPunct(']')) {
        names.push(this.expect('identifier', undefined, 'identifier').value);
        if (!this.isPunct(']')) {
          this.expect('punct', ',', ',');
        }
      }
      this.next();
      this.expect('identifier', 'in', 'in');
      const collection = this.parseTernary();
      const body = this.parseIndentedBlock();

      return { kind: 'for-in', names, collection, body, span: this.span(start) };
    }
    const counter = this.expect('identifier', undefined, 'loop variable').value;
    if (this.isWord('in')) {
      this.next();
      const collection = this.parseTernary();
      const body = this.parseIndentedBlock();

      return {
        kind: 'for-in',
        names: [counter],
        collection,
        body,
        span: this.span(start),
      };
    }
    this.expect('operator', '=');
    const from = this.parseTernary();
    this.expect('identifier', 'to', 'to');
    const to = this.parseTernary();
    let step: Expression | undefined;
    if (this.isWord('by')) {
      this.next();
      step = this.parseTernary();
    }
    const body = this.parseIndentedBlock();

    return { kind: 'for', counter, from, to, step, body, span: this.span(start) };
  }

  private parseWhile(): WhileExpression {
    const start = this.next();
    const condition = this.parseExpression();
    const body = this.parseIndentedBlock();

    return { kind: 'while', condition, body, span: this.span(start) };
  }

  private parseTernary(): Expression {
    const condition = this.parseOr();
    if (!this.isOp('?')) {
      return condition;
    }
    this.next();
    const whenTrue = this.parseTernaryBranch();
    this.expect('operator', ':', ':');
    const whenFalse = this.parseTernaryBranch();

    return {
      kind: 'ternary',
      condition,
      whenTrue,
      whenFalse,
      span: spanOf(condition.span, whenFalse.span),
    };
  }

  private parseTernaryBranch(): Expression {
    return this.parseTernary();
  }

  private binary(
    next: () => Expression,
    operators: string[],
    keyword = false,
  ): Expression {
    let left = next();
    for (;;) {
      const token = this.peek();
      const matches = keyword
        ? token.kind === 'keyword' && operators.includes(token.value)
        : token.kind === 'operator' && operators.includes(token.value);
      if (!matches) {
        return left;
      }
      this.next();
      const right = next();
      left = {
        kind: 'binary',
        operator: token.value,
        left,
        right,
        span: spanOf(left.span, right.span),
      };
    }
  }

  private parseOr(): Expression {
    return this.binary(() => this.parseAnd(), ['or'], true);
  }

  private parseAnd(): Expression {
    return this.binary(() => this.parseEquality(), ['and'], true);
  }

  private parseEquality(): Expression {
    return this.binary(() => this.parseComparison(), ['==', '!=']);
  }

  private parseComparison(): Expression {
    return this.binary(() => this.parseAdditive(), ['<', '>', '<=', '>=']);
  }

  private parseAdditive(): Expression {
    return this.binary(() => this.parseMultiplicative(), ['+', '-']);
  }

  private parseMultiplicative(): Expression {
    return this.binary(() => this.parseUnary(), ['*', '/', '%']);
  }

  private parseUnary(): Expression {
    const token = this.peek();
    if (
      (token.kind === 'operator' && (token.value === '-' || token.value === '+')) ||
      (token.kind === 'keyword' && token.value === 'not')
    ) {
      this.next();
      const operand = this.parseUnary();

      return {
        kind: 'unary',
        operator: token.value as '-',
        operand,
        span: spanOf(token, operand.span),
      };
    }

    return this.parsePostfix();
  }

  private parsePostfix(): Expression {
    let expression = this.parsePrimary();
    for (;;) {
      if (this.isPunct('.')) {
        this.next();
        const property = this.identifierName();
        expression = {
          kind: 'member',
          object: expression,
          property: property.value,
          propertySpan: property,
          span: spanOf(expression.span, property),
        };
        continue;
      }
      if (
        this.isOp('<') &&
        (expression.kind === 'identifier' || expression.kind === 'member')
      ) {
        const mark = this.pos;
        const typeArgs = this.tryTypeArguments();
        if (typeArgs && this.isPunct('(')) {
          expression = this.parseCall(expression, typeArgs);
          continue;
        }
        this.pos = mark;
      }
      if (this.isPunct('(')) {
        expression = this.parseCall(expression, []);
        continue;
      }
      if (this.isPunct('[')) {
        this.next();
        const offset = this.parseExpression();
        this.expect('punct', ']', ']');
        expression = {
          kind: 'history',
          target: expression,
          offset,
          span: this.span(expression.span),
        };
        continue;
      }

      return expression;
    }
  }

  private tryTypeArguments(): TypeRef[] | null {
    this.next();
    const args: TypeRef[] = [];
    for (;;) {
      const arg = this.tryTypeRef();
      if (!arg) {
        return null;
      }
      args.push(arg);
      if (this.isPunct(',')) {
        this.next();
        continue;
      }
      break;
    }
    if (!this.isOp('>')) {
      return null;
    }
    this.next();

    return args;
  }

  private parseCall(callee: Expression, typeArgs: TypeRef[]): Expression {
    this.next();
    const args: Argument[] = [];
    let named = false;
    while (!this.isPunct(')')) {
      const start = this.peek();
      if (
        (start.kind === 'identifier' || start.kind === 'keyword') &&
        this.isOp('=', 1)
      ) {
        this.next();
        this.next();
        const value = this.parseExpression();
        args.push({ name: start.value, value, span: this.span(start) });
        named = true;
      } else {
        const value = this.parseExpression();
        if (named) {
          this.diagnostics.error(
            'positional-after-named',
            'Positional arguments cannot follow named arguments',
            value.span,
          );
        }
        args.push({ value, span: value.span });
      }
      if (!this.isPunct(')')) {
        this.expect('punct', ',', "',' or ')'");
      }
    }
    this.next();

    return {
      kind: 'call',
      callee,
      typeArgs,
      args,
      span: this.span(callee.span),
    };
  }

  private parsePrimary(): Expression {
    const token = this.peek();
    switch (token.kind) {
      case 'int':
      case 'float':
        this.next();

        return {
          kind: 'number',
          value: Number(token.value),
          integer: token.kind === 'int',
          span: token,
        };
      case 'string':
        this.next();

        return { kind: 'string', value: token.value, span: token };
      case 'color':
        this.next();

        return { kind: 'color', value: token.value, span: token };
      case 'identifier':
        this.next();

        return { kind: 'identifier', name: token.value, span: token };
      case 'keyword':
        if (token.value === 'true' || token.value === 'false') {
          this.next();

          return { kind: 'bool', value: token.value === 'true', span: token };
        }
        break;
      case 'punct':
        if (token.value === '(') {
          this.next();
          const inner = this.parseExpression();
          this.expect('punct', ')', ')');

          return inner;
        }
        if (token.value === '[') {
          this.next();
          const items: Expression[] = [];
          while (!this.isPunct(']')) {
            items.push(this.parseExpression());
            if (!this.isPunct(']')) {
              this.expect('punct', ',', ',');
            }
          }
          this.next();

          return { kind: 'tuple', items, span: this.span(token) };
        }
        break;
      default:
        break;
    }

    return this.fail('expression', token);
  }
}

export function parse(source: string): ParseResult {
  const diagnostics = new DiagnosticBag();
  const { tokens, annotations } = lex(source, diagnostics);
  const { version, missing, declared } = resolveVersion(annotations, source);
  const parser = new Parser(tokens, diagnostics, version);
  const script = parser.parseScript(missing);
  const versionLine = annotations.find((item) => item.name === 'version')?.line ?? 1;
  const versionSpan = {
    line: versionLine,
    column: 1,
    endLine: versionLine,
    endColumn: 2,
  };
  if (missing) {
    diagnostics.warning(
      'version-missing',
      `No //@version annotation; compiling as Pine Script v${version}`,
      versionSpan,
    );
  } else if (declared !== undefined && (declared < 4 || declared > 6)) {
    diagnostics.warning(
      'version-unsupported',
      `Pine Script v${declared} is compiled with v${version} rules`,
      versionSpan,
    );
  }

  return { script, annotations, diagnostics };
}
