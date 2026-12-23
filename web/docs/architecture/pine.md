# Pine integration

Pine runs on ZoneTrading's own clean-room engine in `src/features/pine/compiler`
(see `pine-compiler.md`). Since 2026-12-11 it replaces the former Code2trade
TestChart interpreter, whose bundle, primitives, build script and notices were
removed. The integration retains Lightweight Charts 4 and never changes broker
execution. Historical notes below that mention vendor overrides describe the former
engine.

## Execution

The chart toolbar includes an icon-only Pine action immediately after Indicators.
It captures the active pane when opened; applying a script appends to that pane's
latest indicator list. The indicator menu and parameter editor open the same
PineEditor, with symbol/timeframe context and unchanged persistence contracts.

PineCodeInput lazy-loads CodeMirror 6 as a specialized code surface. Its separate
Pine streaming language provides syntax colors, four-space block indentation,
indentation-based folding and curated qualified-name/snippet completions. It is
an editing aid, not the execution parser or a TradingView language server. Runtime
diagnostics still come from the bounded Worker and appear as selectable messages,
gutter markers and underlines. CodeMirror handles selection, undo/redo, brackets,
line numbers, viewport rendering and editing shortcuts. Theme/wrap changes use
compartments instead of recreating the view or discarding history.

The find bar uses shared HeroUI Input/Button controls, literal search, optional
case sensitivity, match counts and previous/next navigation. Search decorations
are restricted to visible ranges, while document offsets remain exact. Esc closes
completion/find without dismissing the editor while typing. Ctrl/Command+Enter
checks/applies; Tab indents or accepts completion and Shift+Tab outdents.

The document tab shows unapplied changes and file actions, find/wrap and expanded
editor controls. Its footer shows real compile state, caret position, four-space
indentation, UTF-8 and Pine Script. The modal fits desktop/phone viewports; the
editor chunk loads only when requested and has a real Suspense skeleton. Toolbar,
find bar and settings chrome consume shared popup tokens. CodeMirror and Lezer's
MIT notices are preserved in THIRD_PARTY_NOTICES.

`PineSession` parses and interprets source in a module Worker. It never evaluates
JavaScript or receives application stores, credentials, broker execution or
arbitrary network functions. Source is limited to 200,000 characters, chart bars
to 50,000, auxiliary datasets to 24, allocations to 100,000 elements and execution
to ten seconds. Prototype-member paths are rejected. The host terminates a stuck
worker, resolves pending requests and creates a new worker for a later retry.

Live ticks coalesce while a run is busy. Forming-bar execution rolls back; a new
bar commits the old one once. History corrections/prepends and settings changes
rebuild the interpreter. Renderer series update their tails, retain the chart
instance and never fit/reset its viewport. Each renderer disposes only its own
series, including when its parent chart has already been removed during a layout
change. Oscillator panes follow the main time range. Price offsets change
formatting only; engine data and order prices stay in broker space.

Lines, labels, boxes, tables, polylines and linefills draw through the project-owned
`rendering/primitives.ts`, attached to an invisible anchor line series. Lightweight Charts converts
prices only for a series with a first value, so the anchor carries the bar closes
(never whitespace-only data, which silently hid every drawing) while
`autoscaleInfoProvider: () => null` keeps that range out of oscillator scales.

`request.security` uses the existing market-data adapter and broker symbols,
native supported TFs or explicitly resolved base intervals. Monthly requests carry
daily source resolution for the engine's calendar aggregation. Replay auxiliary
bars end at the cursor and exclude incomplete source candles. Missing datasets
remain unavailable values; they are never invented. Engine compatibility follows
the public Pine manuals; it is not a certified TradingView equivalent.
Symbols the broker does not offer (for example `CME_MINI:NQ1!`) are never mapped
to a CFD: the run continues with an engine warning and `na` values, and the user
may choose an available symbol through the script's own input. TradingView
published-library `import` statements are unsupported because those libraries are
not available offline.

Legacy sources run through `runtime/legacy-upgrade.ts` inside the Worker before
parsing. Versionless (v1) to v4 scripts get TradingView's documented v5 renames:
`study`/`resolution`, global `ta.*`/`math.*`/`request.*`/`str.*` functions and
variables, typed `input(type=…)` or inferred `input.*`, `iff`, renamed label
styles, v1/v2 bare colours/plot styles and v4 default background transparency.
Names the script declares itself are never renamed. The removed `transp` argument
is folded into `color.new` in every version. Edits never add or remove line breaks,
so diagnostics keep the author's line numbers. The stored source and instance stay
unchanged, and the editor shows that the legacy syntax was converted.
`plotcandle` wicks and borders default to the candle colour, and `plotchar` draws
its character (an empty one draws nothing) rather than a glyph.
Pine strategies produce simulated reports only; no order/account API is exposed.

## Tables

`table.new` objects are not painted on the canvas; as on TradingView, a table no cell was
ever set on draws nothing (scripts create empty styled tables). `PineIndicators` passes them to
`components/pine-tables/PineTables`, which renders each one as an HTML table in a floating
panel: on the main chart through a portal into `[data-chart-plot]` (overlay scripts, and
`force_overlay` tables of oscillators), otherwise inside the script's own `PinePane`. The
script's `position.*` is the default corner, inset from the price and time scales. The
panel reuses Volume Watch's `useWatchPosition`/`useWatchResize` (minimum 40×20 px): drag
anywhere to move, drag a corner to resize (cells stretch; overflow scrolls), arrow keys
move it, double-click returns it to the script's corner. Placements are saved in
`instance.extensions.pineTables["<position>:<order>"]`, because runtime table ids change
whenever a script recreates its table. Merges become `colSpan`/`rowSpan`, cell tooltips use
the shared Tooltip, and explicit cell `width`/`height` stay percentages of the pane.

## Persistence and source catalog

`pine.script` version 1 uses the unchanged IndicatorInstance envelope. Its
`extensions.pine` stores source, title, overlay, kind and JSON input descriptors;
`inputs` stores input-ID values. Instance IDs, unknown fields and styles survive
editing and roundtrips. Unambiguous unchanged input titles/types retain values
when an earlier input is inserted. Source editing applies only after successful
compilation; closing the editor discards its uncommitted draft.

Pine settings have Inputs and Visibility tabs. Timeframe visibility is shared with
registry/native indicators (`features/indicators/visibility.ts`): `enabled` is the
global switch and the timeframe list is stored additively under
`extensions.visibility.timeframes` (absent/`[]` = every timeframe, `['none']` = no
timeframe), so Pine input IDs, values, version and ownership never change. ChartPanel
filters instances with `instancesForTimeframe` before Pine, overlay, oscillator and
native-study renderers, for single and multi-chart panes. ICT keeps its saved
`inputs.settings.visible/timeframes` and uses the same `visibleOnTimeframe` check.

Workspace v2, Layout v1, account/guest ownership, pane identity, template exports,
server revisions and conflict handling are unchanged. The backend stores source
as ordinary finite JSON and never executes it. There is no separate Pine account
or storage namespace. A native indicator's Source action creates a separate Pine
instance and cannot overwrite the existing native instance.

The indicator menu's Pine action opens the shared HeroUI editor. Existing entries
have Source actions; Pine entries also have a parameter form using IndicatorField.
English/Vietnamese strings and component CSS are colocated/separate as elsewhere.
The editor shows source attribution and allows opening, checking, applying and
downloading `.pine` files. Ctrl/Command+Enter checks/applies; Tab inserts four
spaces. Parameter groups use the shared Select/IndicatorField controls, and the
initial oscillator pane has a skeleton while its Worker prepares the output.

## Indicator coverage and deliberate compatibility boundaries

| Indicator                                             | Pine behavior                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SMA, EMA, VWAP, Bollinger, RSI, ATR, MACD, Stochastic | Existing IDs/settings render through Pine. Numerical parity covers default/custom inputs, warmup, original SMA EMA seed, second-bar ATR seed, flat windows and zero volume. Native pure calculators remain as references and for foundation previews.                                                                                                 |
| Eighteen ICT modules and old ICT bundle               | Original MPL Pine source, scoped feature gates and saved input defaults; native instances stay active until explicitly adding a Pine copy. Original Pine does not contain every later native appearance/performance improvement.                                                                                                                      |
| HTF Candles / Dynamic Profile                         | Original self-contained Pine with saved defaults; reference copies preserve the source's behavior, which may differ from later native styling extensions.                                                                                                                                                                                             |
| Trendline Architect                                   | Extracted standalone trendline engine from the supplied attributed suite; other suite indicators are not enabled as side effects.                                                                                                                                                                                                                     |
| ICT MSS/MSB                                           | New Pine port of the current protected-swing engine, rather than the older supplied classifier. Causal break anchors match native results on saved XAUUSD/USTEC data at 24 TFs and three configurations. Native-only pixel label offsets remain native presentation features.                                                                         |
| Volume Watch                                          | Pine table with shared bubble lifecycle and confirmed structure, configurable TFs and request.security. Native drag/resize remains on the existing DOM table; a Pine table is a canvas table, not an identical draggable DOM widget.                                                                                                                  |
| SMC Fusion                                            | Editable Pine presentation calls the statically registered `zonetrading.smc` library for the exact existing seventeen-model engine/risk calculations. This source requires ZoneTrading and is explicitly not portable unchanged to TradingView. It does not claim a pure-Pine rewrite. Existing native Position hover/settings/alerts stay unchanged. |

The native advanced engines intentionally remain the authoritative existing
instances. Original-source availability is not a claim of full pixel/interaction
parity for an optional Pine copy. This avoids silently changing user indicators,
their validated signals or saved documents during the migration.

## AI corpus gap catalogue

`tests/terminal/pine/corpus/*.pine` holds 76 Pine v5/v6 scripts shaped like LLM output
(indicators, strategies, ta/math/str/input, arrays/matrix/map, UDTs/methods/enums,
drawings with deletion, tables, polylines, `request.security`, sessions, alerts and
strategy reports). `aiCorpus.test.ts` compiles each one through `PineSession`, then
runs it on deterministic 15-minute fixture candles. Dataset rounds follow the runner.
Each script must have no diagnostics and must produce plots, drawings or trades.
`KNOWN_GAPS` asserts each remaining failure's exact first diagnostic, so a fix must
remove its entry. Round 1 (2026-12-03) raised the corpus from 49 to 58 of 60; round 2
added scripts 61–71 and passes 69 of 71.

Fixed outside the vendor files:

- **Transport repairs** (`runtime/source-repair.ts`, before parsing): Markdown fences
  and prose outside the first fenced block become blank lines; curly quotes used as
  string delimiters become ASCII quotes; NBSP and other Unicode spaces outside string
  literals become spaces; CRLF becomes LF. All of this is line-preserving and
  idempotent, and ASCII strings and comments are untouched. A source with no real line
  break but literal `\n` escapes is unescaped into lines.
- **v5 `when=`** (`runtime/legacy-upgrade.ts`): on v5 and older sources,
  `strategy.entry/order/exit/close/close_all/cancel/cancel_all(..., when=c)` becomes
  `(c) ? strategy.entry(...) : na`. Line breaks and continuation indents are kept. The
  other order arguments are evaluated only on bars where `c` is true. v6 still reports
  `has no parameter 'when'`.
- **Retry-only repairs**: TradingView rejects two-space blocks and v4 names under a
  v5/v6 header. The session tries them only after the unmodified source fails, and
  keeps one only if the result compiles. Otherwise it reports the original diagnostic.
  The repairs are `doubleTwoSpaceIndent`, and the opt-in `tolerantV4Names` mode of
  `upgradePineSource`, which reuses the v4 rename table for undeclared names.
  `compile`/`validate` results carry a warning that names the repair. Chart runs do
  not repeat repair notes as notifications.
- **`request.currency_rate`** (`runtime/builtins/currency-rate.ts`, registered with
  `registerTrustedFunction`) uses the same host dataset round-trip as
  `request.security`. It reads the chart-timeframe `FROMTO` pair, or `1 / TOFROM`, and
  takes the close of the last source bar that opened before the chart bar closed. The
  same currency gives 1. A missing pair gives na with one legend warning, and an
  invalid currency is an error unless `ignore_invalid_currency`. When the host gives no
  `syminfo.currency`/`basecurrency`, they are inferred from FX, metal and crypto tickers
  (`XAUUSD` gives XAU/USD).
- **`validate` request** (Zone AI): it runs `compile`, then one run in a separate
  session on at most 3,000 supplied bars (`PINE_VALIDATE_BARS`). Runtime-only errors
  come back with their line and bar. A script that runs without a visible plot, shape,
  colour, drawing or trade fails with `produced no plots…`. That check is skipped while
  the script still waits for external datasets. Outputs are not returned.
  `runtime/output.ts#pineProducedOutput` is the shared definition of visible output.

Round 2 (2026-12-03), also outside the vendor files:

- **Compiler overrides** (`runtime/engine-patches.ts`, imported by `session.ts`).
  `scripts/build-pine.mjs` exports the bundled `Compiler` class; the preserved sources
  are not changed. `compileUserCall` is the interpreter's own logic plus the argument
  syntax recorded on every parameter variable. When a `request.security` sub-program
  meets a parameter, `importOuterVar` recompiles that argument (or the default value)
  in the requested context with the caller's scope, evaluated before the expression on
  every bar of that context. This is TradingView's inlining: `htfMa(src, len, tf) =>
request.security(syminfo.tickerid, tf, ta.ema(src, len))` equals the inline call,
  including history (`_src[1]`), named arguments, tuples and parameters forwarded by
  an outer function. `exportOutputs` also exports plotshape/plotchar `textcolors`.
- **More retry-only repairs** (`repairCStyleSyntax`): `&&`/`||`/`!` become
  `and`/`or`/`not`, `/* */` comments are blanked, statement-ending `;` is dropped,
  `null`/`None`/`True`/`False` become `na`/`true`/`false` (never members such as
  `x.null`) and a leading `elif` becomes `else if`. `when=` under `//@version=6` gets
  the v5 rewrite. Strings and `//` comments are never changed and lines are kept;
  each repair runs only after the unmodified source failed, survives only if it
  compiles, and adds a warning because TradingView rejects the form.
- **Markers** (`rendering/markers.ts`): plotshape/plotchar/plotarrow are drawn as
  TradingView does, a glyph of the given shape and size just outside the bar with the
  text beyond it, several markers on one bar stacked outward. `labelup/labeldown`
  shapes become label bubbles. `label.new` marker styles (triangle, arrow, circle,
  square, diamond, cross, xcross, flag) are glyphs at their point instead of filled
  boxes. Strategy orders appear on the price chart as arrows with the signal and the
  signed quantity (entries blue/red, exits magenta; FIFO pieces of one order summed;
  last 500 closed trades). In an oscillator pane, above/below-bar shapes pin to the
  pane edges. Bubble and text labels, lines, boxes, tables, polylines and linefills
  stay on the imported primitive.
- `pineProducedOutput` treats a trade that is still open as visible output.

Round 3 (2026-12-03) added scripts 72–75, so the corpus now passes 73 of 75. Some
of them check their own results with `runtime.error` (negative indices, `var` inside
functions, `str.format`, sessions, maps, dynamic `request.security`, v5 division).
About 130 more probe scripts of typical LLM output were run. Nearly all compiled and
ran correctly. These gaps were fixed in `runtime/engine-semantics.ts`, a second
override layer imported by `session.ts` that leaves vendor and bundle unchanged:

- **Dropped output arguments.** The interpreter accepted these arguments but ignored
  them: `show_last` on every plotting call, `linestyle` on `plot`, `offset` and
  `display` on `bgcolor`/`barcolor`/`plotarrow`, and `display` on
  `plotcandle`/`plotbar`. `compileBuiltinCall` wraps each argument closure, so the
  original call still evaluates it exactly once per bar, and records the latest value
  on the output object. `exportOutputs` exports `showLast`, `linestyle`, `offset` and
  `display`. The renderer then follows TradingView:
  - `rendering/output-window.ts` shifts bgcolor/barcolor colours by `offset` (the
    common `offset=-rightBars` pivot highlight) and drops colours outside the loaded
    bars.
  - Plots, shapes and candles outside the `show_last` window are not drawn.
  - `display.none` hides background and bar colours.
  - `trackprice` draws a dotted price line at the latest value.
  - `plot.linestyle_*` maps to the Lightweight Charts line style.
- **v5 integer division.** Pine v5 and older divide two `const int` operands as
  integers, truncated toward zero, so `length = 9`, `length / 2` gives 4. Const ints
  are integer literals, arithmetic of them, and plain non-`var` declarations that are
  never reassigned. Inputs, series, floats and v6 scripts keep float division.

Round 4 (2026-12-03) ran 54 more probe scripts, many of them checking their own
results with `runtime.error`. They covered tuples with `_`, `force_overlay`, gradient
fills, `str.tostring` formats, `ta.vwap` bands, UDT arrays with methods, strategy
declaration and exit arguments, sessions, tables, `xloc.bar_time`, polylines, maps,
enums, downward `for` loops, every plot style and `request.security_lower_tf`. They
compiled and ran correctly, except for one silent gap, which is now fixed. Script 76
covers it, and the corpus passes 74 of 76:

- **`indicator(timeframe=..., timeframe_gaps=...)`**
  (`runtime/declaration-timeframe.ts`, used by `session.ts`). The interpreter parsed
  both arguments but always ran on the chart timeframe. Now a timeframe higher than the
  chart's builds its bars from the chart's own bars, like the interpreter's same-symbol
  `request.security` path, and runs the whole script on them.
  `timeframe.main_period` still reads the chart timeframe. A last higher bar that has
  not closed runs as forming. Every per-bar output is mapped back to chart bars, the
  same as `request.security` with lookahead off:
  - A higher bar's value appears on the chart bar where that bar closes, or on the
    last loaded bar while it is forming.
  - With `timeframe_gaps=true`, the default, the other chart bars are na. With
    `false`, they repeat the last completed value.
  - `bar_index` coordinates of drawings move to the closing chart bar.
    `xloc.bar_time` coordinates are unchanged.
  - Log bars are remapped.

  A unit test checks that this equals `request.security(..., gaps_on/off)` value for
  value. A timeframe at or below the chart's runs on the chart timeframe with a
  warning, and an invalid one is an error. Strategies have no `timeframe` parameter.
  Such scripts recompute fully on every tick, which is cheap because the higher bars
  are few. Review fixes (2026-12-03): the `compile` request (Pine editor, Zone AI
  without candles) also rejects an invalid declared timeframe, and a runtime error's
  `bar` is reported as the chart bar where the failing higher bar closes.

Checked but left unchanged: `color.t(color.new(c, 30))` returns 29.8, because the
interpreter stores colours with an 8-bit alpha. TradingView's exact value was not
measured, so the result is not rounded.

Remaining gaps:

- `53-request-fundamentals.pine`: `request.earnings/dividends/splits/financial`,
  `request.economic`, `request.quandl/seed`, `request.footprint`, `footprint.*` and
  `volume_row.*` have no offline data. They fail at compile time with
  `… is not available: ZoneTrading has no … data feed`, on the line of the first use.
- `60-ai-runtime-only-error.pine`: a real script bug (`array.get` on an empty array)
  that TradingView also raises at run time. `compile` accepts it, but `validate`
  reports it. Zone AI must send `{type: 'validate', source, bars, meta}` in place of
  `compile` for it to reach the two-attempt repair loop. That change belongs to the
  chart-assistant panel.

`features/pine/ai/pineCapabilities.ts` exports the machine-readable reference for
prompts: functions by namespace, variables, constant namespaces, constructs,
unsupported entries, automatic repairs, Worker limits and authoring rules, plus
`pineCapabilityPrompt()`. `capabilities.test.ts` compiles every listed function and
variable and the listed constructs, and checks that every unsupported entry's
`example` fails, so the reference cannot drift from the interpreter.

## Origin and licence

The Pine engine and chart primitives are ZoneTrading's own clean-room code; no
third-party Pine engine code remains. Pine Script is a TradingView trademark.
Original MPL and attributed supplied-script notices remain in the Pine sources.
