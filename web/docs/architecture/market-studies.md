# Native market studies

Bubble is a chart type. Footprint uses a zoom ladder (Auto): bid/ask price rows
for wide columns, delta columns for medium ones, and window view at the
narrowest zoom. Small spacing never changes Footprint into delta-cluster
bubbles. Changing chart type keeps the native chart, drawings, viewport and
account appearance.

## Footprint ladder, window view and liquidity heatmap (2026-12-10)

Update (2026-12-10, later): the window panel is portalled to a fixed viewport
layer (ThemeScope) and placed/sized against the viewport, so in multi-chart
layouts it may extend over neighbouring panes; `windowScale` (70–160 %, default 70) scales its cells and text. Footprint numbers/markers use
`footprintSignColor` (saturated candle colours, else teal/red), and the
liquidity ramp is theme-aware (solid teal→green→yellow→orange→red blocks on
dark charts, faint low end on light). The live candle is identified by series
position rather than the device clock, bypasses the history queue, refreshes
every 2 s, and Core clamps footprint ranges past its own clock instead of
rejecting them (tablet/tunnel clock drift previously froze modes 1–2).

Options are the additive `footprintSettings` chart preference (JSON string,
saved like `bubbleSettings` in pane settings, templates and symbol presets),
edited in Chart settings > Chart > Footprint through `IndicatorField`. An absent
or `{}` value renders: Auto ladder, 4 window neighbours, liquidity heatmap on
(60%, log), traded-volume heatmap off, delta bar and POC/max-delta badges on,
300% diagonal imbalance, stacked runs off, on-chart hover header off.
Code: `src/features/terminal/lib/footprint/{settings,layout,window,liquidity,heatmap,imbalance}.ts`,
`primitive.ts`, `pages/trading/{footprint-chart,footprint-window-panel,footprint-chart-settings}`,
`pages/trading/useLiquidityHeatmap.ts`; Core `BE/liquidity_heatmap.py`.

- Ladder (`footprintRenderMode`): spacing ≥ 68 px and pane ≥ 520 px → bid × ask;
  20–68 px → delta; below 20 px (`FOOTPRINT_WINDOW_SPACING`) → window view for
  every mode. Forced Bid × ask aggregates to delta below 68 px; forced Delta stays
  delta down to 20 px.
- Window view: the canvas draws normal OHLC candles with the global candle
  colours. Crosshair moves (mouse hover; touch-and-hold on phones) are coalesced
  per animation frame. Only the hovered candle ±N neighbours (1–8, default 3,
  reduced to what fits beside the candle) load footprint profiles. The panel is
  a real table (rows = price levels, columns = candles) in a pointer-inert layer
  using the popup-surface tokens: header "HH:MM price", signed delta per level
  coloured up/down, a thin per-column range bar with the |delta| share filled,
  POC (yellow) and max-|delta| boxed badges, bold diagonal imbalances. Rows are
  centred on the hovered price, clamped into the hovered candle's range, and
  use whole multiples of the footprint row step. `placeFootprintWindow` puts it
  right of the candle, flips left near the edge, clamps vertically, and uses the
  wider side when neither fits. Leaving the chart hides it; Escape hides it
  until another candle is hovered.
- Binance symbols (`binance:`/`binance-futures:`): footprint volume is real
  aggTrade flow recorded live by Core (`market_data/trade_tape.py`, exchange
  buyer-maker flag = sell aggression) and served by `/api/market/footprint`;
  the heatmap uses the real Binance order book sampled every 2 s through
  `/api/market/liquidity`. Bars before recording began are reported
  `recorded: false` and stay empty; the chart status says history starts when
  recording began. See market-data-and-execution.md.
- Liquidity heatmap: Core records `market_book_get` (via `read_depth`, inside
  `market_read`, so the selected data instance and its grants apply) about once
  per second for symbols whose heatmap was requested in the last 120 s (max 16
  symbols). Each snapshot adds resting bid+ask volume per price into 5 s base
  buckets in `zonetrading-liquidity.sqlite3` beside the accounts DB
  (`ZONETRADING_LIQUIDITY_DB`), pruned after `ZONETRADING_LIQUIDITY_RETENTION_DAYS`
  (default 7). `GET /api/mt5/liquidity/{symbol}?from&to&timeframe&step&anchor[&until]`
  returns the average resting volume per price bin and chart-timeframe column
  (anchored to bar times). `until` (replay) keeps only base buckets that ended at
  or before the cursor and never starts recording. Empty DOM snapshots are
  counted and reported as `available: false`; the settings panel then shows
  "No market depth available from broker for SYMBOL". History exists only for
  periods the server recorded while a chart asked; nothing is back-filled or
  estimated. The frontend requests power-of-two tick steps for 256-bar chunks,
  re-bins to ≥ 3 px display bins, scales log/percentile once per grid, paints
  dark → green → yellow → red behind the candles (`zOrder: 'bottom'`) and polls
  the live chunk every 3 s.
- Traded-volume heatmap (optional, off): per candle and price bin, footprint
  volume (`/footprint/{symbol}` trade-flagged volume or the labelled quote-tick
  estimate), blue → red ramp; drawn only in bid × ask/delta modes.
- Cells: k/M compact numbers, delta-coloured text, POC and max-|delta| badges,
  configurable diagonal imbalance ratio and stacked-imbalance edge marks.
- Performance: one canvas primitive draws only the visible logical range;
  per-profile rows/imbalances are cached in a WeakMap; heatmap scales are
  computed once per data set, step and mode.
- VWAP: the existing builtin VWAP indicator covers the curved anchored line.
- Saved `mode: 'delta-volume'` reads as Auto; other saved keys are kept and the
  old preset no longer forces the traded-volume heatmap on.

The indicator catalog separately registers `zonetrading.volume-watch`,
`zonetrading.trendline-architect` and `ict.market-structure`, version 1. Their
inputs are normal versioned layout data, saved by Core and included in layout
templates. Trendline and structure instances have independent settings. A pane
has one volume table, with selectable timeframes and corner position. No old
ICT bundle or profile mode is needed to enable these studies.

## Bubble and volume watch

`features/market-studies/calculations/bubbles.ts` ports the supplied MQL5
`CalculateTF` bubble lifecycle: confirmed strict pivots seed a source after a
closing break; an existing source emits a bubble when a wick raids its boundary
and the candle closes back inside. A closing mitigation removes the source.
History retention, per-direction deduplication and source capacity are separate
options. Detection uses source blocks internally; the renderer never paints
OB/BRK blocks, their profiles, or the original structure labels.

Volume is normalized against the event candle's preceding 200 bars, including
itself. The MQL5 8/12/16/22/28px size buckets and sensitivity are preserved.
Panning and price zoom change coordinates, never the stored diameter. The current
Core candle endpoint supplies tick volume. This is not centralized exchange
volume or a measured aggressor buy/sell split.

Bubble settings live in the pane's `bubbleSettings` chart preference, a JSON
object string accepted by the existing preference/template transport. The chart
settings editor uses the same shared HeroUI input controls as indicator settings.
Default detection history is 550 bars for both bubble chart and table. The table
can show a provisional latest bubble with an explicit Live label; confirmed-only
mode excludes the open candle. Replay always uses closed watch candles, because
requesting a higher-timeframe bar does not reconstruct its intrabar history.
This is intentionally conservative and prevents future OHLC/volume leakage.

The table defaults to eleven timeframes (M1/M2/M3/M5/M6/M10/M15/M30/H1/H4/D1)
and accepts all 24 supported second/minute/hour/day/week choices in its settings.
Live queries request the latest available bars by count, with no wall-clock from/to
range. This keeps Friday's M1/M2/M3 history visible on Sunday rather than reporting
an empty range during market closure. Derived intervals fetch enough source bars,
discard a partial leading bucket and retain the requested observation count.
Derived multi-hour data uses H1 to avoid splitting broker H4 boundaries. Replay
keeps its strict cursor-bounded range and incomplete-bar exclusion; it never uses
the live fallback. Genuine errors/empty feed responses retain retry and empty UI.
Queries share stable keys, refresh every
three seconds only when live, and stop on unmount. Each row has loading, empty,
error/retry and closed/live states. The table's structure column uses the new
confirmed-close engine below, rather than the old MQL5 last-pivot classifier.

The table header and grip support pointer/touch dragging. Arrow keys on the grip
move 10px; Shift plus an arrow moves 1px. Drag previews stay local until release.
The final normalized position is saved as an indicator input with the workspace.
The measured plot bounds movement and reserves the time-axis strip. Resizing
recomputes pixel coordinates. Choosing a settings corner clears custom placement;
resetting the indicator also resets placement. Cancellation/unmount removes pointer
listeners.

All four corner grips resize the table, with pointer/touch and arrow-key support.
The corner diagonally opposite the active grip stays fixed. Header/footer remain visible while the table body scrolls.
Default minimum size is 240×140px, reduced only when the plot itself cannot fit it.
Expansion is bounded by the remaining plot and time-axis reserve. Release atomically saves floatingSize and a
recomputed floatingPosition in the same indicator input update. Cancel/blur restores
the previous size, and unmount removes listeners. The saved size is capped to the
available pane on smaller screens. Resetting the indicator clears custom sizing.

As width/explicit height decrease, the table first reduces text and cell padding
through compact and dense modes (11px → 10.5px → 10px text, 5px → 4px → 3px row
padding). Column headers stop at 9.5px. Text does not keep shrinking: overflow uses
the existing overlay scroll area once the densest readable mode is insufficient.
Auto-height tables choose density from width only to avoid measurement feedback
when the number of rows changes. ResizeObserver updates density with the measured
pane, including during a corner gesture.

Bubble chart settings puts Show bubble volume near the top, together with an
optional Notify new bubbles on every timeframe switch, disabled by default.
Enabled Bubble panes monitor their symbol across supported chart/watch timeframes,
including seconds, independently of the visible timeframe. Shared history query
keys reuse requests and the existing bounded queue limits expensive second-based
history work. Live queries refresh every three seconds. Monitoring runs in the
browser while the chart is open; this is not an offline notification service.

The first successful history load seeds each timeframe silently. Only a newly
appearing latest bubble is announced, including an open-candle signal. A volume
increase, candle close or temporary disappearance does not announce the same event
again. Identity uses symbol, timeframe, time and direction. An account-scoped claim
prevents duplicate announcements from multiple panes in the page. Enabling alerts
or changing symbol/settings reseeds history. Replay does not mount this observer.
Bubble notices show symbol/timeframe/direction/volume and expire after eight seconds;
existing persistent notices keep their previous behavior.

## Shared settings presentation

Registry and legacy ICT/SMC/HTF/Profile editors use one shell and stylesheet under
features/indicators/components/indicator-settings-frame. The terminal frame is a
localization adapter. Parameter/appearance tabs, aligned rows, 36px controls and
common reset/done actions replace the registry editor's long stacked form.
IndicatorField is reused by Bubble settings. Boolean parameters in legacy editors
use the same shared Switch; specialized line-table checkboxes retain their semantics.

MenuParts gives the inherited HeroUI dialog a zt-menu-dialog class with zero padding.
The enclosing menu owns its single 4px inset. Shared Select/Menu items have 32px
minimum height, compact spacing and the global radius. General Popover content uses
a 12px default inset that consumer classes can override. Color areas retain their
editor spacing. Outside dismissal and nested select/color portals retain HeroUI's
normal behavior.

## MSS / MSB rules

Terminology varies across implementations. This project's explicit rules are:

Scope and confirmation are independent settings. New instances default to
`structureMode=internal` and `mssConfirmation=close`, matching the requested
short-term CHoCH reading. Internal mode tracks each newly confirmed high/low and
classifies its first closing break by the current bias. `swing` mode uses the
external frontier and protected origin below. `displacement` confirmation also
filters opposing labels by directional body/ATR and body/range; `close` mode does
not silently impose that body filter. Required sweeps apply in either mode.

Saved version-1 instances without explicit scope/confirmation retain the previous
swing/displacement behavior. Legacy common line width seeds the new MSS/MSB widths
without mutating the source object. Resetting uses the new defaults. Internal CHoCH
and external swing reversal intentionally need not occur on the same candle.

Appearance independently controls MSS/MSB line width/style, opacity and direction
colors. Labels support custom MSS/MSB text, 8–28px Inter text, bold/color, anchoring
at swing/middle/break, above/below/automatic placement and offset. Lines and labels
can be hidden separately; presentation never alters detection state.

1. Fractal swings need `pivotLength` closed bars on both sides. Equal-price plateaus
   resolve to their last candle after its right-hand window. Nothing is signalled
   at a pivot before confirmation.
2. A break requires a closed candle beyond the level plus its ATR buffer. The
   buffer freezes using ATR immediately before that level became known. Falling
   volatility under stationary prices cannot manufacture a later crossing.
3. The first available swing break initializes direction as MSB. It does not wait
   for an unrelated opposite fractal and then backfill a break that already happened.
   This initial MSB is a history seed, not evidence of a preceding trend.
4. Continuation MSB/BOS must break the confirmed external high/low of the leg since
   the previous structural break. A lower internal high in an uptrend, or a higher
   internal low in a downtrend, cannot replace this frontier. A wick alone does
   not break it. Each closing-broken level is consumed once.
5. Every structural break protects the actual opposite extreme between its anchor
   and its break candle, rather than the last minor fractal. This origin is known
   and structurally confirmed by the closing break; it does not require an extra
   future symmetric fractal window. Exclude the break candle from the origin scan
   because OHLC cannot reveal its intrabar high/low order. Equal extremes use the
   latest occurrence.
6. An opposing close beyond that protection changes structural bias. In strict
   displacement mode, its MSS label also needs a directional body and body/ATR
   and body/range filters. Displacement uses the previous candle's ATR.
   Optional sweep filtering requires a prior, recent wick sweep of the external
   frontier that captured this same opposite protected target. An ambiguous sweep
   on the break candle itself does not satisfy that requirement.
7. A weak/filtered opposing close still invalidates the previous bias. It is left
   unlabelled instead of freezing the old direction and misclassifying subsequent
   breaks. The next continuation in the new bias can therefore be MSB without a
   previously displayed MSS. Filters control labels, not structural history.

The code is separated into structure/engine.ts, swings.ts and types.ts.
calculateStructure supplies the shared scene and Volume Watch; analyzeStructure
also exposes filtered transitions/protection for diagnostics. Existing saved
version-1 indicator inputs remain compatible.

These selectable structure and displacement rules are explicit engineering choices.
They are not an exact reproduction of every discretionary ICT intraday shift or a
promise of profitable signals. Internal CHOCH and external swing reversal can occur
at different levels; the selected scope determines which structure is labelled.
Pure regression tests cover internal pullbacks, origin selection, weak reversals,
equal pivots, initialization, fixed buffers, wick breaks and sweep expiry.

`npm run test:structure:market` additionally validates captured broker samples for
XAUUSD, US100.cash and USTEC on all 24 supported timeframes. Twelve native captures
supply twelve derived intervals (M2/M3/M4/M6/M10/M12/M20/H2/H3/H6/H8/H12).
Ten configurations cover pivot lengths 1/3/5/10/50, sweeps, quality filters and both
scopes/confirmations: 720 fixture cases. Fresh XAUUSD/USTEC captures from November 29
are checked separately on the same 24 intervals. USTEC is the current
broker's Tech 100 CFD, used with the user's confirmation, not an NQ futures feed.
Validation independently
checks origin/frontier geometry, unique first closing crossings, qualified bodies,
mirrored/scaled prices and prefix replay at every transition plus regular checkpoints.
Small reproducible OHLC/tick-volume captures and their provenance live in
tests/fixtures/market-structure. Full local captures can be checked with
`npm run test:structure:market -- --history .cache/structure-history`.
`--live http://127.0.0.1:3000 --symbols XAUUSD,USTEC` downloads history through read-only
Core endpoints. Exact sampled intervals and counts are emitted in the JSON report;
limited/stale broker history is not treated as a live-feed or accuracy guarantee.

References reviewed 2026-11-29:

- [ICT 2022 Mentorship, Episode 6](https://www.youtube.com/watch?v=Bkt8B3kLATQ),
  the original lesson identified as covering fair value gaps and structure shifts.
- [LuxAlgo Price Action Concepts](https://www.luxalgo.com/library/indicator/luxalgo-price-action-concepts/),
  continuation BOS, reversal CHOCH and separate internal/swing structure dimensions.
- [LuxAlgo CHoCH reference](https://www.luxalgo.com/library/concept/change-of-character/),
  general CHoCH versus displacement-qualified MSS.
- [TradingView repainting documentation](https://www.tradingview.com/pine-script-docs/concepts/repainting/),
  closing confirmation and the difference between pivot time and detection time.

## Trendline Architect

The user-supplied Quantum Algo adaptation is ported as its own causal engine:
confirmed pivots, connecting-close validity, duplicate rejection, weakest-line
capacity eviction, touch confirmation, ATR breakout buffer, Pine's four-factor
breakout grades, retest window, historical retirement and closest parallel channel.
Pine's 50-bar volume Z-score is unavailable before 50 bars; early breakouts cannot
receive that extra point. Active geometry follows current-bar or fixed-born-bar
extension settings. Retired endpoints freeze at retirement. Styling is independently
configurable for forming, confirmed and historical lines. Touch and signal histories
are bounded separately. Markers remain visual events; no external alert is sent.

Native primitives reuse the existing chart transform and clipping, including DPR.
Trend/structure/channel geometry stays under native candles. Bubble circles use
the normal pane layer, with contrast-aware colors for monochrome candle themes.
Scene calculations only see closed candles. Loading older history supplies more
initial context and can legitimately alter the initially seeded structure; signals
do not use unseen future candles within a fixed history prefix.

## Supplied-source attribution

The MQL5 file identifies ZoneTrading_MultiSuite_Indi v2.40 and credits BigBeluga,
LuxAlgo and Quantum Algo. Its SHA-256 is
`f995eff48ab60797387abd7133a0e1fb728a21f5b361096c61e1020492728ed7`.
The combined Pine v6 file credits BigBeluga, LuxAlgo (copyright LuxAlgo) and
Quantum Algo; SHA-256
`e3d7bf0d9fd677b0d26775b52fdb288d1e903ed64d7854d2b530cdb8aa375746`.
Both supplied headers state CC BY-NC-SA 4.0 for their derivative material.
Retain that attribution and license information with adaptations. The new
protected-swing MSS/MSB implementation is separate from the supplied classifier.

## Default presentation (2026-12-10)

Fallbacks follow the user's reference XAUUSD layout; saved values are never
rewritten. Footprint window view defaults to `windowNeighbors` 3, `windowScale` 70
and `windowZoom` 25; the traded-volume heatmap stays opt-in. New Market Structure
instances use solid MSS/MSB lines and 8px labels (the native minimum) while keeping
`internal`/`close` detection. New ICT module instances (added from the indicator
manager or configured before being added) are seeded through
`ictModuleDefaultSettings`: PDH/PDL/PWH/PWL/PMH/PML, session liquidity and midnight
lines use `#3179f5` line/text, 6px labels, `offsetX` 11 and `offsetY` 2 on lows;
FVG/IFVG labels are 6px; session backgrounds use `#2962ff26`; midnight keeps two
days. Instances stored without settings still resolve to the original Pine
fallbacks. Volume Watch defaults already matched the reference.

## Volume Watch notifications (2026-12-10)

The Volume Watch header is a focusable, non-button drag group (no press styling);
keyboard movement is unchanged. A bell toggle beside it persists `inputs.notify`
(default false, also listed in settings). When enabled it builds a fresh
`BubbleAlertTracker`, silently seeds the current latest bubble per watched
timeframe, and shows an app toast only when a new latest bubble appears. Claims use
the shared `claimBubbleAlert` keys, so duplicate panes and Bubble chart alerts
announce an event once. Replay never notifies.
