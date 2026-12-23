# Workspaces and chart state

WorkspaceRecord contains id, revision, updatedAt and document. Document version 2 owns a name and exactly one LayoutDocument version 1. Layout owns id/name, arrangement, activePaneId, up to four panes and extensions. Reducing the visible pane count retains hidden panes so restoring an arrangement preserves their state.

A pane owns id, symbol, timeframe, chartType (candles, heikin-ashi, line, area, bars, bubble, footprint; Core validates the same list), showGrid, settings, indicator instances, drawings/drawingSets, viewport and extensions. Viewport stores absolute UTC seconds, not mutable logical indices. Switching symbols saves/restores drawing sets independently and clears the old viewport. Base chart colors are not part of a pane or template.

MT5 market requests and order routing retain the provider-qualified symbol ID so
Core can select the correct terminal. When multiple MT5 rows share a normalized
server name and broker symbol, chart pickers show one instrument and account
drawings use that server+symbol identity. The first authenticated read of
`/api/profile/drawings/server-symbol` merges legacy bare-symbol and provider-ID
sets once per account/server/symbol/alias into a table keyed by
`(user_id, server, symbol)`. Source rows and workspace/template documents are
retained; alias migration markers prevent deleted drawings from being restored.
Conflicting drawing IDs with different contents are preserved as distinct lines.
Guest drawings keep workspace ownership and merge old alias caches only inside
the current workspace.

Chart timeframes now share one 24-value domain across the workspace parser and
terminal: 1s/5s/15s/30s; 1m/2m/3m/4m/5m/6m/10m/12m/15m/20m/30m;
1h/2h/3h/4h/6h/8h/12h; 1d/1w. Toolbar favorites live in Chart settings > Timeframes and persist in the existing
workspace terminal preferences. Main and multi-chart selectors share that subset
and always include the active interval. There is no exposed All timeframes picker.
Keyboard prefix/suffix aliases, history intervals, replay, drawing projection and
Core workspace validation use that domain. Core maps added minute/hour frames to
their native MT5 constants; existing H4 session-alignment behavior is preserved.
The running Core process must reload after this backend change.

Each indicator instance stores id, definitionId, version, enabled, inputs, style and extensions. Inputs/style are JSON objects; definition IDs are stable and instance IDs allow duplicates. Registered trusted definitions declare an input schema, placement and pure calculation function. Add definitions in features/indicators/registry/custom.ts. Unknown definitions and newer instance versions are retained, shown as unavailable and skipped during rendering. Pine source is interpreted only by the bounded Worker described in pine.md; no JavaScript evaluation or broker APIs are exposed. Pine instances retain the same envelope, with source/schema under extensions.pine and values under inputs.

## Core APIs

- GET /api/workspaces/session establishes an opaque guest cookie, or resolves a Bearer-authenticated account.
- GET /api/workspaces; PUT/DELETE /api/workspaces/{id}.
- GET /api/layout-templates; PUT/DELETE /api/layout-templates/{id}.
- Authenticated GET/PUT /api/profile/chart-style.

Writes carry { revision, document }; revision 0 creates. Saves return the new revision. Stale saves/deletes return 409; deletes require If-Match. Owners are resolved server-side, never accepted from request bodies. Guest tokens are HttpOnly, SameSite=Lax, stored hashed; browser storage cannot select another server owner. Guest writes validate Origin. Payloads are bounded to 5 MB and finite JSON; chart arrangements, IDs, timeframes and active panes are validated. Existing auth/template/analysis routes are preserved.

workspace_records and layout_templates use (owner_id,id) primary keys. chart_profiles keys by user_id. Existing user/legacy tables are not replaced; earlier flat workspace rows are copied only when absent and normalized on read. Tests use temporary databases.

## Client lifecycle

As of 2026-12-09, the collection reads remote changes every five visible seconds
and on focus, online and visibility restoration. GETs and PUTs share one in-flight
coordinator; edits during a save rebase onto its returned revision. Equal revisions
retain record/document references and do not notify chart consumers. Clean remote
updates/additions/deletions reconcile automatically while tab order stays local.
Dirty documents with a competing revision, including a remotely deleted document,
remain recoverable drafts and block saves rather than recreating/overwriting data.
This synchronizes devices authenticated to the same Core account/server; separate
Core databases or unrelated guest cookies are separate owners.

A local-only remoteVersion marker distinguishes incoming layout changes from save
acknowledgements. TerminalWorkspace rehydrates its virtual storage and publishes
the new chart context to existing single/multi chart components. Old pending
context/viewport writes are suppressed during hydration; unchanged polls and
renames do not reset the terminal. Remote hydration waits until replay stops and
does not select another execution account. Workspace documents and API bodies
never contain the hydration marker.

Saved template rows offer confirmed deletion through the existing DELETE endpoint
with If-Match. A 409 keeps the record, refreshes its current version and requires a
new confirmation. Opening/applying templates still creates/copies layout content;
deleting a template does not delete a workspace created from it. The workspace menu
no longer exposes the previous-application library. Original library data/APIs and
ordinary template file import remain intact. Library/save/rename dialog bodies use
the shared --popup-inset for horizontal spacing.

Owner-specific local caches keep recoverable drafts and tab order. One synchronizer per mounted workspace collection loads server records, saves dirty documents sequentially after a debounce, and rebases edits made while saving onto the returned revision. A provisional default never creates an unwanted blank beside restored BE layouts. Closing a tab affects openIds only. Deletion requires a separate confirmed action.

A conflict blocks saves; the user can save the local draft as a copy before restoring server data. Offline UI retains drafts and offers retry. Account chart appearance has separate synchronization, explicit conflict choices and retry. Guest chart appearance never uploads. Theme mode, accent preset/custom color and vibrant surfaces now synchronize through the account profile; locale remains local.

## Account appearance and price lines

`chart_profiles` also owns style for current-price, Bid and Ask lines. Current-price
colors, label/countdown dimensions and positioning are account-wide. Quote-line
styles include color, 1–4px width, solid/dashed/dotted pattern, label visibility,
title and label background/text colors. Bid/Ask chart visibility remains per pane,
so hiding one quote line on one symbol does not change other charts. Replay hides
live quote lines. Prices and order execution remain in their existing price spaces.

The terminal appearance adapter routes these style fields to `GlobalChartStyle`
before symbol/workspace preference handling, and applies that profile after reading
local pane preferences. Accounts therefore use the same styles across symbols,
workspaces and devices. Guests retain their styles locally. Legacy account-level
price-line preferences fill missing profile fields once read, without changing the
old preferences document. Malformed legacy values fall back to validated defaults.
Older clients omitting new fields cannot silently reset those profile fields.
Missing fields also recover from the newest owned ZoneTrading workspace's active
pane context when no old account preference exists. That read-only copy leaves
the original workspace/preference records intact; saved profile values then win.

Application appearance uses the same revision-checked profile under
`applicationAppearance`. `system` is a stored preference and resolves independently
against each device's OS. Shared theme/accent stores use account-specific browser
keys, and guest settings restore on logout. Applying server state does not echo a
write. An unset theme resolves as System/defaults without an initialization save,
avoiding a race with an unrelated chart-color update. Pending/offline drafts remain
owner-scoped; conflicts require a choice in
the profile menu or Price lines settings. Reads refresh on focus/online and every
30 visible seconds. Global radius/font design authorization is unchanged.

Templates use { format: 'zonetrading.layout-template', version: 1, name, layout }. Import validates this envelope. Opening/copying assigns a new layout identity and preserves pane/indicator content. The legacy app's prior template/analysis records remain untouched; the new template schema is separate.

## Previous application library

The authenticated GET /api/migration/legacy-library route reads the current account's original chart-templates document and analysis metadata. It never changes those rows or creates new records. Analysis bodies are fetched only after selection using the original authenticated endpoint. No user/owner ID supplied by the browser determines the query owner.

features/legacy-import contains pure adapters for OpenCharts template versions 1/2 and saved drawing analyses. Exported files use the old opencharts-chart-template envelope; analysis JSON may also be imported. The library shows a conversion preview before opening a separate workspace or saving a new template. It carries over supported arrangements, per-pane symbol/timeframe/view/bid/ask/grid, builtin indicator instances and drawing geometry. Analysis viewports convert start/end to the new absolute from/to range. Missing chart context uses the active pane and is reported explicitly.

Global chart colors stay unchanged. Original preferences, unavailable plugin/indicator settings and complete source documents remain in layout.extensions.legacyImport, with explicit notices for unsupported content. Unsupported renderers are not enabled. No localStorage keys from the old template are replayed, no arbitrary scripts execute, and no original account template/analysis rows are updated. The new workspace/template APIs own subsequent saves. Switching accounts remounts the library and aborts in-flight reads.

## Rendering

The native chart is stable across symbol/data/type updates. Realtime prices update the tail; full setData is used for repair/history. History insertions shift the visible logical range around the same time anchor. Resize, pointer-related range work and quotes batch through RAF; viewport persistence is debounced. The fancy-canvas adapter repairs bitmap dimensions through the binding invalidation API after layout, preserving native repaint behavior.

## Terminal extension

The terminal port is now part of the workspace, including replay and right/bottom
panels. extensions.terminal stores version 1, virtual values and a paneArchive.
Only visible panes occupy layout.panes; hidden settings/instances are restored from
the archive when increasing the layout again. Switching workspace flushes outgoing
virtual values in layout-effect cleanup before initializing the next owner/workspace.
Drawings/analyses use this save coordinator, with no legacy cloud sync in parallel.
Global candle colors remain excluded from templates. Advanced legacy indicators
store their full extensible settings under each instance's inputs.settings.
See terminal.md for execution, market adapter and UI ownership.

## Active tab outline

The active workspace tab uses WorkspaceTabOutline, a component-owned SVG path
that strokes the top and both concave bottom feet continuously. It measures its
rendered dimensions and uses a non-scaling stroke for consistent border thickness.
The strip reserves horizontal space for both feet and the outline ignores pointer
events, so selection, rename, close and horizontal scrolling retain their behavior.

## Shared application notices

The app-level AppNotifications host renders the shared component in
shared/ui/alert. Scoped chart/history errors carry friendly symbol/TF context
and retry callbacks, disappear on recovery/unmount and clear on account changes.
Bubble notifications retain explicit eight-second expiry and signal deduplication.
There is no separate terminal toast renderer or raw unsupported-TF chart box.

## Default chart symbol

New panes created without an explicit symbol default to `XAUUSD` and record it in
`extensions["zonetrading.autoSymbol"]`. After `/api/auth/access` and the symbol list load
(`resolveDefaultSymbol`), guests and accounts whose default MT5 source does not list
`XAUUSD` (no MT5 data, broker without gold, or MT5 offline) get the free
`binance-futures:XAUUSDT` instead. `withDefaultSymbol` moves only panes whose symbol still
equals their recorded default; a symbol the user picked is never rewritten. A symbol list
that cannot be read leaves the default unchanged.
