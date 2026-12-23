# ZoneTrading Pine compiler (independent engine)

This is ZoneTrading's Pine runtime. It is a clean-room implementation written only
from the public Pine Script v4/v5/v6 reference manuals, and it replaced the former
Code2trade TestChart interpreter on 2026-12-11. That bundle, its canvas primitives,
`scripts/build-pine.mjs`, `MODIFIED.md` and the TestChart notices were then removed.
Never reintroduce, copy, translate or consult third-party Pine engine code.

## Layout (`src/features/pine/compiler`)

| File                    | Responsibility                                                                                                                                                                                                                                                                                                                          |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `diagnostics.ts`        | 1-based spans, deduplicated error/warning bag.                                                                                                                                                                                                                                                                                          |
| `syntax/tokens.ts`      | Token kinds, reserved words (`to`/`by`/`in`/qualifiers/type names are contextual), operators.                                                                                                                                                                                                                                           |
| `syntax/lexer.ts`       | Indentation (INDENT/DEDENT, tab = 4), line continuation (inside `()`/`[]`, after an operator or comma, or an indent that is not a multiple of 4), strings with escapes, ints/floats/exponents, `#RRGGBB[AA]`, `//@` annotations.                                                                                                        |
| `syntax/ast.ts`         | Script, statements and expressions, including UDTs, enums, methods, imports, generics and legacy `float[]`.                                                                                                                                                                                                                             |
| `syntax/parser.ts`      | Recursive descent with TradingView-style `Mismatched input` messages. It recovers per statement. Supports `var`/`varip`, qualifiers, typed/tuple declarations, `:=` and compound assignment, comma-separated statements, `if`/`switch`/`for`/`for…in`/`while` as expressions, ternaries, named arguments, history `[]` and `<T>` calls. |
| `semantics/builtins.ts` | Per-version global names: v4 un-namespaced functions; v5/v6 namespaces. Also v4→v5 renames used for hints.                                                                                                                                                                                                                              |
| `semantics/analyzer.ts` | Declaration-before-use scopes, redeclaration, reassignment of undeclared/built-in/parameter/global-in-function variables, `break`/`continue` placement, a single declaration statement, version gates (UDT/method/import/generics v5, enum v6).                                                                                         |
| `index.ts`              | `compilePine(source)` returns the AST, annotations and sorted diagnostics.                                                                                                                                                                                                                                                              |

Runtime (`src/features/pine/compiler/runtime`):

- `values.ts`: the value model. Numeric na is NaN; other na is null. Arrays, maps, matrices, UDT/drawing objects and enum members are reference values. Colors are `#RRGGBB[AA]` strings.
- `core.ts`: series history, built-in contracts and `CallContext`. A context carries per-call-site `state()`, a plot `site` and `history(i)`.
- `typing.ts`: static int/float typing for division. v4 truncates int/int. v5 truncates only const int/const int. v6 always returns a float.
- `lib/ta.ts`, `lib/general.ts`, `lib/collections.ts`, `lib/outputs.ts`: the built-in libraries (`ta`, `math`/`str`/`color`/time, `array`/`map`/`matrix`), plus declarations, inputs, plots and drawing objects.
- `interpreter.ts`: `runPine(source, {bars, meta, inputs})`.
  - The script runs once per bar.
  - Each user-function call site owns an instance holding its variables, `var` state and the state of the built-ins it calls.
  - When a `ta` source argument is a variable or an OHLCV built-in, the call reads that series' own history. Other expressions use per-call values, as in Pine.
  - Short-circuit `and`/`or` and per-iteration `for` bounds apply only in v6.
  - v4 global names map to their v5 namespaces.
  - Loop and wall-clock guards apply. Runtime errors carry their line and bar.

Version resolution: `//@version=4|5|6`. v1–v3 compile with v4 rules (warning). If
the annotation is missing, the script is treated as v4 when it calls `study(`,
otherwise as v6 (warning).

## Phases

1. **Front end (done 2026-12-11).** Lexer, parser, AST, scope/version diagnostics.
   `tests/terminal/pine/compiler/compiler.test.ts` compiles every valid corpus script
   and the bundled builtin/original sources (including the 4.7k-line ICT script)
   without errors. It rejects the nine AI-ism scripts that TradingView also rejects
   as written, with located errors.
2. **Runtime (evaluator done 2026-12-11).** A bar-by-bar evaluator with
   `var`/`varip`, history buffers, per-call-site function state, UDTs/methods/enums,
   tuples and loops. It ships the `ta`/`math`/`str`/`array`/`matrix`/`map`/`color`/
   time/session libraries.
   - `tests/terminal/pine/compiler/runtime.test.ts` runs every runnable corpus script and checks `ta` values against their formulas.
   - While the former engine existed it also compared line-plot values with it on the corpus (output behaviour only; its code was never read).
   - Deferred:
     - strategy emulation: phase 4;
     - corpus 25's color-channel na/rounding policy, which is not verified against TradingView;
     - the full qualifier/overload type checker.
3. **Outputs (done 2026-12-11).** `runtime/output-store.ts` collects plots, shapes,
   chars, arrows, candles/bars, fills (including gradients), hlines, bgcolor/barcolor,
   alerts and logs. `lib/drawings.ts` adds labels, lines, boxes, tables, polylines and
   linefills with declaration limits, setters/getters and the chart.point overloads.
   The export uses the renderer's existing `PineOutputs` schema.
   - Inputs have stable ids (`kind:title:ordinal`) and accept saved values. v4
     `input()` infers its kind.
   - `runtime/security.ts` runs the whole script again on the requested dataset for
     `request.security`/`security_lower_tf`. Values are aligned per call path, with
     gaps/lookahead handling. Missing datasets come back as `needs`.
   - `compiler/session.ts` (`EnginePineSession`) is the Worker-facing adapter:
     transport/syntax repairs, compile/validate/run, ms bar times and
     `indicator(timeframe=)` remapping.
   - Until the switch, a differential test compared every chart output with the
     former session on the corpus. Accepted divergences followed documented
     TradingView defaults (box text color, hline color, na color channels) and Pine
     series-history semantics.
4. **Strategy, natives and switch (done 2026-12-11).**
   - `runtime/broker.ts` emulates orders: market fills at the next open (or the
     close with `process_orders_on_close`), limit/stop/trailing exits on the intrabar
     path O→nearest extreme→other extreme→C, gaps fill at the open, pyramiding,
     reversals, `strategy.order` netting, FIFO closes, commission (percent, cash per
     contract/order) and slippage. `lib/strategy.ts` exposes `strategy.*`,
     `closedtrades.*`/`opentrades.*` and the strategy variables; the export feeds the
     existing strategy report and order markers. v6 rejects `when=`.
   - `request.currency_rate` reads the conversion datasets as `needs`.
   - `compiler/native.ts` registers trusted pure native functions; the
     `zonetrading.smc` library registers through it (`native-library/register.ts`).
   - `runtime/slice.ts` limits `request.security` child runs to the statements the
     requested expression needs. Pure built-ins with constant arguments fold once,
     and call dispatch/argument layouts are cached per call site.
   - `runtime/session.ts` re-exports `EnginePineSession` as the Worker's
     `PineSession`. The runner throttles same-scope tick reruns.
   - `rendering/primitives.ts` (project-owned) paints bgcolor bands, plot/hline fills
     with solid or gradient colours, and labels, lines (extend, dashes, arrows),
     boxes (auto-size/wrapped text), tables (positions, merged cells, frames),
     polylines (curved/closed/filled) and linefills. Marker-style labels and shapes
     keep using `rendering/markers.ts`.
