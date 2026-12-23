// ZoneTrading Pine compiler front end: lex, parse and check a Pine Script v4/v5/v6
// source. Independent implementation; see docs/architecture/pine-compiler.md.
import type { PineDiagnostic } from './diagnostics.ts';
import { analyze } from './semantics/analyzer.ts';
import type { Script } from './syntax/ast.ts';
import type { Annotation } from './syntax/lexer.ts';
import { parse } from './syntax/parser.ts';

export interface CompileResult {
  script: Script;
  annotations: Annotation[];
  diagnostics: PineDiagnostic[];
  ok: boolean;
}

export function compilePine(source: string): CompileResult {
  const { script, annotations, diagnostics } = parse(source);
  // Semantic checks only run on a syntactically valid tree; recovery nodes would
  // otherwise produce misleading follow-up errors.
  if (!diagnostics.hasErrors) {
    analyze(script, diagnostics);
  }

  return {
    script,
    annotations,
    diagnostics: diagnostics.sorted(),
    ok: !diagnostics.hasErrors,
  };
}

export type { PineDiagnostic } from './diagnostics.ts';
export type * from './syntax/ast.ts';
