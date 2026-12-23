import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compilePine } from '../../../../src/features/pine/compiler/index.ts';
import { lex } from '../../../../src/features/pine/compiler/syntax/lexer.ts';

const CORPUS = join(import.meta.dirname, '../corpus');
const SOURCES = join(import.meta.dirname, '../../../../src/features/pine/sources');

/** Scripts that TradingView also rejects as written (repaired elsewhere before running). */
const INVALID_AS_WRITTEN = new Set([
  '54-ai-markdown-fence.pine',
  '55-ai-smart-quotes.pine',
  '56-ai-nbsp-indent.pine',
  '57-ai-v4-names-in-v5.pine',
  '58-ai-double-escaped-newlines.pine',
  '59-ai-two-space-indent.pine',
  '61-ai-c-style-operators.pine',
  '62-ai-block-comments.pine',
  '64-ai-v6-when.pine',
  '71-ai-js-python-isms.pine',
]);

const errors = (source: string) =>
  compilePine(source)
    .diagnostics.filter((item) => item.severity === 'error')
    .map((item) => `${item.line}:${item.column} ${item.message}`);

const v = (version: number, body: string) =>
  `//@version=${version}\nindicator("t")\n${body.replace(/^\n/, '')}`;

describe('Pine compiler corpus', () => {
  it.each(readdirSync(CORPUS).filter((name) => !INVALID_AS_WRITTEN.has(name)))(
    'compiles %s',
    (name) => {
      expect(errors(readFileSync(join(CORPUS, name), 'utf8'))).toEqual([]);
    },
  );

  it.each([...INVALID_AS_WRITTEN])('rejects %s with a located error', (name) => {
    const result = compilePine(readFileSync(join(CORPUS, name), 'utf8'));
    expect(result.ok).toBe(false);
    expect(result.diagnostics[0]!.line).toBeGreaterThan(0);
  });

  it.each(
    ['builtin', 'original'].flatMap((folder) =>
      readdirSync(join(SOURCES, folder)).map((name) => `${folder}/${name}`),
    ),
  )('compiles bundled source %s', (name) => {
    expect(errors(readFileSync(join(SOURCES, name), 'utf8'))).toEqual([]);
  });
});

describe('Pine lexer', () => {
  it('emits indentation and joins wrapped lines', () => {
    const { tokens } = lex('a = f(1,\n  2)\nif a\n    b = 1\nc = a +\n  1\n');
    const kinds = tokens.map((token) => token.kind);
    expect(kinds.filter((kind) => kind === 'indent')).toHaveLength(1);
    expect(kinds.filter((kind) => kind === 'dedent')).toHaveLength(1);
    expect(kinds.filter((kind) => kind === 'newline')).toHaveLength(4);
  });

  it('reads numbers, colors, escapes and annotations', () => {
    const { tokens, annotations } = lex(
      '//@version=5\nx = .5 + 1e3 + #FF000080\ns = "a\\"b"',
    );
    expect(annotations).toEqual([{ name: 'version', value: '5', line: 1 }]);
    expect(tokens.find((token) => token.kind === 'float')?.value).toBe('.5');
    expect(tokens.find((token) => token.kind === 'color')?.value).toBe('#FF000080');
    expect(tokens.find((token) => token.kind === 'string')?.value).toBe('a"b');
  });
});

describe('Pine parser', () => {
  it('parses declarations, generics, tuples, switch, loops and methods', () => {
    const result = compilePine(
      v(
        6,
        `
type Box2
    float top = na
    varip int hits = 0
method grow(Box2 self, float by = 1.0) =>
    self.top += by
    self
var array<Box2> boxes = array.new<Box2>()
map<string, float> m = map.new<string, float>()
float[] legacy = array.new_float(0)
[lo, hi] = f()
f() => [low, high]
k = switch
    close > open => 1
    => -1
for [i, b] in boxes
    if i > 2
        break
    b.grow()
for j = 10 to 0 by 2
    continue
while k < 0
    k := k + 1
x = if close > open
    1
else if close < open
    -1
else
    0
a = 1, c = 2
`,
      ),
    );
    // `f` is used before declaration: Pine resolves in order.
    expect(result.diagnostics.map((item) => item.message)).toContain(
      "Could not find function or function reference 'f'",
    );
    const kinds = result.script.body.map((statement) => statement.kind);
    expect(kinds).toContain('type');
    expect(kinds).toContain('function');
    expect(kinds).toContain('tuple-declaration');
  });

  it('reports mismatched input at the offending token', () => {
    expect(errors(v(5, 'x = (1 + \nplot(x)'))[0]).toMatch(/^4:\d+ Mismatched input/);
    expect(errors(v(5, 'x = 1\nx = 2'))).toEqual([
      "4:1 Identifier 'x' is already defined",
    ]);
    expect(errors(v(5, 'y = 1\ny = 3 +'))[0]).toMatch(/Mismatched input/);
  });

  it('tells reassignment apart from declaration', () => {
    expect(errors(v(5, 'x := 1'))).toEqual(["3:1 Undeclared identifier 'x'"]);
    expect(errors(v(5, 'close := 1'))).toEqual([
      "3:1 Cannot modify built-in variable 'close'",
    ]);
  });
});

describe('Pine semantics', () => {
  it('supports v4 globals and rejects them in v5 with the new name', () => {
    expect(
      errors(
        '//@version=4\nstudy("x")\nlen = input(14, type=input.integer)\nplot(rsi(close, len), transp=0)',
      ),
    ).toEqual([]);
    expect(errors(v(5, 'plot(rsi(close, 14))'))).toEqual([
      "3:6 Could not find function or function reference 'rsi'. Did you mean 'ta.rsi'?",
    ]);
  });

  it('gates language features by version', () => {
    const v4 = (body: string) => errors(`//@version=4\nstudy("t")\n${body}`);
    expect(v4('type P\n    float x')[0]).toContain(
      'User-defined types requires Pine Script v5',
    );
    expect(errors(v(5, 'enum E\n    a\n    b'))[0]).toContain(
      'Enums requires Pine Script v6',
    );
    expect(v4('a = array.new<float>()')[0]).toContain('Generic type arguments requires');
  });

  it('enforces scopes, loops and global mutation rules', () => {
    expect(errors(v(5, 'break'))).toEqual(["3:1 'break' can only be used inside a loop"]);
    expect(errors(v(5, 'g = 0\nf() =>\n    g := 1\nplot(f())'))).toEqual([
      "5:5 Cannot modify global variable 'g' in function",
    ]);
    expect(errors(v(5, 'f(p) =>\n    p := 1\nplot(f(1))'))).toEqual([
      "4:5 Cannot modify function parameter 'p'",
    ]);
    expect(errors(v(5, 'if true\n    t = 1\nplot(t)'))).toEqual([
      "5:6 Undeclared identifier 't'",
    ]);
  });

  it('requires exactly one declaration statement', () => {
    expect(errors('//@version=5\nplot(close)')[0]).toContain('Script must declare');
    expect(errors('//@version=5\nindicator("a")\nstrategy("b")')[0]).toContain(
      'Only one declaration',
    );
  });

  it('warns when the version annotation is missing', () => {
    const result = compilePine('indicator("x")\nplot(close)');
    expect(result.ok).toBe(true);
    expect(result.script.version).toBe(6);
    expect(result.diagnostics[0]?.code).toBe('version-missing');
  });
});
