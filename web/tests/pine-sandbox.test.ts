import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

import type * as SessionModule from '../src/features/pine/compiler/session.ts';
import { validatePineAst } from '../src/features/pine/runtime/limits.ts';

registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith('file:') && url.endsWith('.ts') && url.includes('/features/pine/')) {
      const source = readFileSync(fileURLToPath(url), 'utf8');
      const { outputText } = ts.transpileModule(source, {
        fileName: fileURLToPath(url),
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          target: ts.ScriptTarget.ES2022,
        },
      });

      return { format: 'module', source: outputText, shortCircuit: true };
    }

    return nextLoad(url, context);
  },
});

const { EnginePineSession } = (await import(
  '../src/features/pine/compiler/session.ts'
)) as typeof SessionModule;

test('validatePineAst blocks __proto__, prototype, and constructor in identifiers and member access (#16)', () => {
  for (const forbidden of ['__proto__', 'prototype', 'constructor']) {
    assert.throws(
      () => validatePineAst({ kind: 'identifier', name: forbidden }),
      /Prototype access is not available/,
    );
    assert.throws(
      () =>
        validatePineAst({
          kind: 'member',
          object: { kind: 'identifier', name: 'x' },
          property: forbidden,
        }),
      /Prototype access is not available/,
    );
  }

  // Deep nesting > 300 is rejected
  let nested: Record<string, unknown> = { kind: 'literal', value: 1 };
  for (let i = 0; i < 310; i += 1) {
    nested = { kind: 'unary', operand: nested };
  }
  assert.throws(() => validatePineAst(nested), /nesting exceeds/);
});

test('EnginePineSession enforces validatePineAst before execution and blocks prototype paths (#16)', () => {
  const session = new EnginePineSession();
  const malicious = [
    '//@version=6',
    'indicator("Malicious")',
    'x = __proto__',
    'plot(close)',
  ].join('\n');

  const res = session.execute({
    rid: 1,
    type: 'compile',
    source: malicious,
  });
  assert.equal(res.ok, false);
  assert.match(res.errors?.[0]?.message ?? '', /Prototype access is not available|Undeclared/);
});
