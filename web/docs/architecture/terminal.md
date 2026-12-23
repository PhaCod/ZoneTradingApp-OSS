# Terminal ownership

MT5 history/performance (2026-12-09): bare and named `mt5-<id>` chart IDs share
incremental history loading. Desktop first paint is 400 bars (mobile single 200,
multi 300); named feeds no longer trigger the delayed deep fetch (up to 12,000 bars).
Dragging requests exact bounded history through the existing abortable paging
path, preserving the native chart and viewport. External providers keep their
existing deep-load policy. This classification is a rendering affordance and
never grants data or execution access.

The chart route renders the compact ChartNavbar and TerminalWorkspace. The latter
owns a QueryClient and the ported TradingPage. The original app is never imported at
runtime. `terminal-port.json` preserves provenance and explicitly identifies replaced
demo/template modules.

The native market-studies feature adds an independently persisted Bubble chart
and catalog entries for Volume Watch, Trendline Architect and ICT MSS/MSB. It
reuses terminal OHLC/volume streams and chart primitives without importing the
original app. Footprint keeps only bid/ask and delta layouts. Detailed rules,
settings, source attribution and conservative replay behavior are documented in
[market-studies.md](market-studies.md).

## UI

`shared/ui` owns HeroUI wrappers and the common overlay surface. The terminal's
ControlPrimitives, DialogParts, MenuParts and TabsParts adapt the existing engine's
props to that source. Component styles use the components layer so Tailwind className
overrides work. Dialog positioning belongs to HeroUI; legacy drag transforms apply
to the visible dialog. Every product surface consumes these same controls.

ChartSettingsDialog owns its shell, tab configuration, context, fields, eight tab
components and CSS in separate folders. Account appearance controls are not repeated
inside the toolbar. The journal, ticket, panel tabs and level editors use shared
controls with explicit loading/error states.

Each Chart settings tab heading has a "?" button that opens that tab's guide
(`chart-settings-dialog/settings-guide`): an overview, then one step per visible
section marked `data-guide` on its Section, with copy in `settingsGuide.ts` (en/vi).
It uses the shared `GuideTour` (shared/ui/guide-tour, with the `GuideMascot`)
contained in the dialog element so the modal keeps focus and outside-press handling;
Escape closes only the guide. The desktop panel's first-run guide uses the same
component in window scope.

IndicatorSettingsFrame is owned by features/indicators and shared by registry and
legacy editors; the terminal component only applies existing locale mappings.
MenuParts suppresses inherited Popover.Dialog padding so menus have one compact
inset. Optional Bubble notices reuse the terminal toast store with an eight-second
expiry; existing notices without a duration remain persistent. Volume Watch keeps
its normalized draggable position in the owning indicator inputs.

## Persistence

Indicator removal (2026-12-08): `integration/paneIndicatorOverrides.ts` records
legacy indicator-name overrides inside the workspace's virtual storage, keyed by
pane ID, symbol and timeframe. IndicatorManager edits update this projection along
with the real pane instances. A saved empty override is distinct from no override:
single/multi setup, preset refresh and layout projection cannot seed deleted HTF
instances from old toolbar/default-preset flags. Source preset documents are not
rewritten by these pane edits, and other panes retain their IDs/inputs/visibility.
Explicit preset selection clears the destination-context override so the user can
apply that preset again. Unknown definitions/versions and other saved fields remain
under their existing ownership; no account-global indicator flags are introduced.

`integration/storage.ts` presents the engine with workspace-owned virtual storage.
Only chart values enter `layout.extensions.terminal`; auth credentials never do.
The outgoing layout-effect cleanup flushes before the next workspace initializes.
Writes address a workspace ID rather than whichever tab happens to be active later.

`integration/layout.ts` maps visible native panes to layout documents. A pane archive
retains hidden charts when an arrangement shrinks. Symbol drawing sets remain
independent. `drawingPersistence` and `drawingAnalyses` update this snapshot; the
workspace coordinator is the only cloud transport. Original account analysis and
template APIs are used only by the read-only conversion library.

Indicator instances own their ID, definition/version, enabled state, inputs and
style. Registry calculations are trusted pure functions. Advanced legacy engines
store their complete settings in per-pane `inputs.settings`. Unknown definitions
remain in the document. Candle/background colors are global account/guest settings,
not template content.

## Market and execution

Core provides symbols, candles, replay ticks, clock, depth and calendar feeds. Health
is read from the actual terminal endpoint. The news panel and chart markers share a
normalized calendar parser and cached feed. Native chart instances survive context
changes; incremental updates, cancellation, anchored history and batched sizing
avoid resetting the view.

Forex Factory news (`BE/forex_factory.py`, `services/forexFactoryCalendar.ts`) loads
source weeks (Sunday, America/New_York) as current-week feed, then the runtime archive
(`BE/.forex_factory_archive`, one JSON file per week, about two years, merged so newer
values win), then a forexfactory.com scrape. The feed stays fresh for 15 minutes,
honours Retry-After on 429 without an immediate XML request and serves the last good
same-week copy on failure. Scrape failures are classified (unreachable, http, invalid);
an unreachable network backs off every week for 10 minutes. Responses keep
`{events, warning?}` and add `unavailableWeeks: [{week, reason}]`; an unpublished
future week is a `future` note, never an error, and HTTP 502 means nothing loaded and
no week was merely future. The panel shows loaded events with calm localized notes
instead of the warning text and caches note payloads for 60 seconds. No DNS/IP/proxy
workaround is attempted when the site is blocked.

`tradingSession.ts` resolves authenticated or opaque guest requests. Core owns paper
books and request deduplication. Its paper monitor fetches quotes outside database
write locks, then re-reads each book transactionally before applying fills/targets.
Paper and live execution never share an implicit fallback. Live requires an exact
email grant and explicit mode; revocation and mode changes close legacy account
streams. The client blocks changing mode while an order is pending and never retries
an uncertain write automatically.
The Trading account row (TradingModeControl) aligns its error with the row label,
names an offline MT5 instance in the user's language and, in paper mode, offers
PaperResetAction: a confirmed `POST /api/trading/paper/reset` that starts a new book
with a validated balance (100 to 100,000,000 USD, default 100,000) while keeping the
ticket counter, so old journal tickets never repeat.
Replay panes show ReplayPaneNotice instead of a blank chart: loading while replay
pages download, otherwise "No candles at this replay time". Second timeframes add
that their candles come from broker ticks, which brokers keep for only recent
months; candles are never synthesized from minute bars.
Replay execution normally fills on real broker ticks. Before a symbol's tick history
starts (a forward tick search finds nothing within five days of a minute that has an
M1 bar), `services/replayBarQuotes.ts` quotes real M1 bars along the MT5 Strategy
Tester "1 minute OHLC" path (open, nearer extreme, other extreme, close at 0/15/30/
59.999 s) with zero spread. Those quotes carry `fromBar`, and the replay ticket says
fills are candle based. Missing ticks inside the tick history still pause replay
with the retryable "not synchronized" error.

### Account levels (prop-firm challenge rules)

Chart settings > Trading > Account levels is enabled for the legacy paper account
and for a live MT5 account (the live store identity: `instanceId`, or `default` for
the default terminal). MT5 rules live in Core per signed-in owner and broker
identity `login@server` (`user_documents` kind `challenge-rules`, revisioned; a
stale revision returns 409 `challenge_revision_conflict`). Presets: FTMO 2-Step
Phase 1 (10% target, 5% daily, 10% max), Phase 2 (5% target), Funded (no target)
and Custom; an FTMO 1-Step preset is intentionally absent until its current public
rules are verified. Fields: initial balance, daily/max loss %, static or trailing
max loss, optional target %, daily reset time zone (default Europe/Prague) and daily
basis `balance` or `max`.

`BE/challenge_levels.py` (routes, mounted by `trading_sessions.py` at
`/api/trading/challenge/{instanceId}/rules|metrics`) and the pure
`BE/challenge_metrics.py` compute: start-of-day balance = balance minus the sum of profit,
swap, commission and fee of deals since local midnight in the reset zone (credit deals
excluded); daily floor = basis − initial × daily%; static max floor = initial ×
(1 − max%); trailing max floor = closed-balance high-water mark (365-day deal
window) − initial × max%; target = initial × (1 + target%). `max` basis uses the
first equity Core observed after the reset (persisted in `challenge_day_start`,
conservative when observed late). Every route needs live access plus the existing
trade grant and connection for that terminal; reads are bounded and cached for 3 s.
Instance workers expose only a read-only `deals` IPC method (`history_deals_get`);
an older desktop worker yields 503 `challenge_history_unsupported`. Nothing in this
path sends, modifies or closes orders.

`features/challenge-levels` owns the API, polling hook (5 s, owner-scoped, shared
pending requests, refreshed after a rule save), the rules form and compact status.
`useChallengeLevels` projects those equity floors onto price only while the chart's
active account has net exposure in the charted symbol; replay disables it. The
Accounts panel shows each connected trade account's own status (daily/max loss
remaining, target progress, Breached/Target reached) and an inline Levels editor
when the user has live access. Copy/direct execution is unchanged.

Tests use temporary accounts/databases and deterministic market data. Production
broker execution and third-party widget availability require separate provider
validation; no real order is part of this migration's checks.

## Drawing toolbar geometry

The native chart and all chart overlays live under one reserved plot container.
A docked rail is a sibling of this container, so measured rail width/height is removed
from the selected edge exactly once. Price labels, trade levels, legend, replay picker
and axis settings retain the same plot coordinates. Hiding the rail reports null
bounds and restores the complete plot; its restore control stays compact.

OverlayScrollbars CSS belongs to the base cascade layer. Its host positioning must
not override a consumer's absolute positioning utilities. useOverlayScrollbar takes
an optional vertical/horizontal axis, preserving thumb-only scrolling without forcing
horizontal toolbars to scroll on the wrong axis. The rail's attachment ref is stable,
so tool selection does not destroy/recreate the scroll viewport.

useFloatingRailPosition owns pointer capture, keyboard movement, cleanup and bounds.
It clamps to the current chart after resizing, grouping or changing orientation and
reserves the native time-axis row so chart settings remain reachable. Pointer release
or an arrow-key move saves a pane-specific position in the workspace virtual store;
no second persistence transport is introduced. The grip handles arrow keys, with
Shift for one-pixel steps. A cancelled/unmounted drag leaves no global listeners.

ToolbarPlacement is the settings-only diagram and edge/orientation chooser. Docking,
grouping and measure defaults are separate sections. Its controls use shared HeroUI
buttons with radio semantics and keyboard navigation; English/Vietnamese labels stay
in their owning localization dictionaries. Measure keeps its own defaults instead of
inheriting trendline projection; measuring previews never extend to the current bar
or chart edges. Browser coverage: toolbar-modes.spec.ts.

OrderTicket owns order-ticket.css beside its implementation. Shared paper/live/replay
entry uses equal-width order-type choices, a single volume field surface, consistent
field heights and larger quote/action targets. The paper commission row says Not
simulated, matching the Core paper engine instead of implying a broker commission.
TerminalWorkspace retains only workspace/report styles rather than ticket-specific
form rules. Trading behavior and confirmation are unchanged by these UI styles.

## Geometry drawing tools and per-tool options

Geometry tools (`ExtraDrawingType`) are pure functions from resolved anchors to
strokes/fills/texts/handles. `drawing-tools/extraTools.ts` is only the registry
(`EXTRA_TOOLS`, `buildExtraDrawing`, `extraGeometry`, `textBox`); geometry lives in one
module per group under `drawing-tools/extra-tools/` (`volume`, `fib`,
`gann-pitchfork`, `lines-ranges`, `shapes-annotations`), each exporting its functions
and spec slice (e.g. `VOLUME_TOOLS`). Shared types/helpers are in
`extra-tools/common.ts`. Data-driven tools read bars only through `GeoCtx.candles` /
`closes` (the pane's loaded series joined by time with its volume histogram, built in
`resolve.ts`); `GeoCtx.minMove` is the series tick size when declared.

A lane adds options in its own `extra-tools/settings/<group>.settings.ts`:
`defineToolOptions({ sections: [{ title, tab?, options: [...] }] })` declares each
option once (`toggle`, `number`, `select`, `color`, `line`, `toggle-line`, `levels`,
`text`) and yields both the typed accessor and the dialog schema. Geometry calls
`OPTIONS.read(d)`: defaults merged with validated stored values; invalid values fall
back per field (numbers clamp to min/max); unknown keys are preserved by `patch` and
`reset`. Register `{ options, line?, fill? }` in the group's `*_TOOL_SETTINGS`; Vietnamese
labels go in `i18n/drawing-tools/<group>.vi.ts`. Values persist in
`DrawingLine.toolOptions` (plain JSON) through workspaces, account drawing sync/rebase,
templates/type defaults (`pickStyle`) and Core (drawings are `dict[str, Any]`). Absent
options must render exactly as before, and the dialog must show what is rendered:
strokes that historically followed the drawing's colour/width/pattern read those
drawing values while unstored (`settings/drawing-options.ts` `withDrawingFallbacks`,
or fib's all-or-nothing `withLegacyDefaults`), and `bindDrawingColor` ties a tool's
main stroke colour (pitchfork median, regression base, cycle lines, fib trend
line/speed-fan grid) to `drawing.color` so the quick toolbar colour recolours it
even where the generic line row is hidden; its `'unchecked'` mode makes "custom
colour" rows show the line colour while off. `ExtraToolSettings.effectiveColors`
declares the text/background colours label tools draw when `textColor`/`fillColor`
are unset (comment, callout, price label, signpost), so the generic rows show them.
Extend left/right options are screen directions (the anchor with the smaller x is
left), like the built-in trend line. Repeating geometry is bounded (cycles cap at
`MAX_CYCLES` visible repeats, level lists at their `maxItems`, spirals at 2400
steps). `tool-settings-dialog/ToolSettingsDialog` is
the Style/Text/Coordinates/Visibility dialog for every geometry tool (live preview, Ok
keeps, Cancel restores, locked drawings cannot edit coordinates); rectangle, position
and Fibonacci keep their dedicated dialogs.

Built-in tools (trendline/measure, horizontal, vertical, channel, path/polyline,
ellipse, triangle, text, note, price-note) declare options in
`extra-tools/settings/builtin.settings.ts`; `builtinToolOptions(drawing)` picks the
schema (none for rectangle/position/Fibonacci, brush/highlighter, patterns and
Elliott paths). Their defaults reproduce the pre-options rendering, and
`withDrawingDefaults` lets values such as a middle line in the drawing colour follow
the drawing until stored. The generic `DrawingSettingsDialog` keeps its own controls
(text, alerts, measure, pattern/Elliott, path coordinates, Left/Right end shapes on
`arrowStart`/`arrowEnd`) and renders the schema sections plus Reset settings.
Renderers, `resolve.ts` (stats rows, extended channel segments), hit-testing and
the axis views (horizontal/trend/channel price labels, vertical time label) read the
same accessors.

Drawing favourites and chart plugins. Favourite drawing tools are one global
ChartPreferences.drawingToolFavorites list (drawing-tool-rail/favorites.ts). The
chart toolbar shows them as desktop-only inline buttons after the Drawing Tools
menu, and both the toolbar menu and the rail use drawing-favorites/DrawingFavoriteStar
(its own menuitemcheckbox; it never selects a tool or closes the menu). The menu
trigger is active only for a non-favourite tool. Chart plugin ids
(lib/chart-plugins/plugin-list.ts) are persisted and never renamed; unknown ids
round-trip untouched. TradingPage reads activePlugins from useChartPreferences and
writes outside state updaters. Plugins never call chart.applyOptions: ChartPanel
merges crosshair line visibility from preferences and active plugins
(crosshair-overrides.ts), so turning a plugin off restores the crosshair. Tooltips
use the series' symbol-aware price formatter and the chart display-timezone
formatter; Session Highlighting uses DST-aware Tokyo/London/New York windows with
overlap colours and is off on daily and higher timeframes; Bands is a Bollinger
(20, 2) overlay without autoscaleInfo, so it never stretches the price scale.

## Localization and news lines (2026-12-10)

Static terminal labels resolve through `useTerminalText` (React) or
`translateTerminalText` (imperative code); `services/toast.ts` translates static
titles/messages before forwarding to the app notification host. Settings, drawing,
replay and order labels live in `i18n/settings.vi.ts` beside `vi.ts`. User content,
symbols and server-provided messages pass through unchanged when no entry exists.
News overlay vertical lines are opt-in (`NewsOverlayConfig.showLines`, default
false); event markers stay on the chart and line style controls are disabled while
lines are hidden.
