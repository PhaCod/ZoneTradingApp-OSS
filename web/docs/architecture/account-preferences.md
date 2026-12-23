# Account preferences

Account-level user options are stored in one revisioned document per account. They are
not stored in workspaces, so every workspace, tab and device of a signed-in account shows
the same values. Candle colours, price-line styles and application appearance stay in the
chart-style profile (`/api/profile/chart-style`). Drawings stay in
`/api/profile/drawings/{symbol}` for legacy/non-MT5 IDs and
`/api/profile/drawings/server-symbol?server=...&symbol=...` for MT5 charts, whose current
account drawing identity is the normalized server+symbol pair.

## Core contract

- `GET /api/profile/preferences` returns `{revision, document, updatedAt}`.
- `PUT /api/profile/preferences {revision, document}` returns the next revision.
  - Returns 409 when the revision is stale.
  - Returns 413 when the document is over 256 KB.
  - Returns 422 when a known namespace is invalid.
- Both routes require a session. Guests never call them.
- The document has the shape `{version: 1, namespaces: {ns: {key: value}}}`.
  - Known namespaces are validated: `trader` (string values, toolbar timeframes from the
    shared 24-value domain, no workspace keys), `locale`, `panels`, `watchlist`, `news`
    and `sound`.
  - Unknown namespaces and unknown top-level keys are stored unchanged for forward
    compatibility, for example `keyboard`.
- The first read inserts revision 1. The seed comes from the legacy
  `/api/auth/preferences` document and the newest owned workspace's terminal values.
  - Seeding reads those sources and never modifies them.
  - The inserted row marks the migration as done, so a deleted value is never brought
    back from those sources.
  - `/api/auth/preferences` stays only for API compatibility.

## Client

`src/features/account-preferences/`:

- `store.ts`: one store per owner, cached in `localStorage` under
  `zonetrading.account-preferences.<owner>`.
  - The cache holds `{document, base, revision, dirty}`.
  - Generic API: `getPreference(ns, key)`, `setPreference(ns, key, value)`,
    `patchPreferences(ns, patch)` and `usePreference(ns, key, fallback)`.
  - On logout the guest cache is restored. Guest values are never copied into an account.
- `sync.ts`: saves with a 650 ms debounced PUT that carries the revision.
  - Reloads on focus, on `online`, and every 30 s while there are no unsaved changes.
  - Aborts its requests when the owner changes.
  - Values received from the server are applied as clean, so they are never written back.
- `merge.ts`: three-way merge for each `namespace.key` value, using `base`.
  - On a 409 the client merges and saves again.
  - If both sides changed the same value, the state becomes `conflict` until the user
    chooses Use account settings or Keep this device.
  - 413 and 422 responses set `rejected` and are not retried, including on focus/online/poll refreshes; only an explicit choice in the status panel resumes sync.
- `useAccountPreferencesSync` is mounted once in `ThemedApp`. It mirrors the shared i18n
  locale through a bridge, so `shared/` never imports features.

## Terminal wiring

- `terminal/integration/accountPreferences.ts` adapts the flat `trader_prefs` string map.
  - Account keys go to the `trader` namespace.
  - `chartSymbolContextPreferences`, `activeIndicators` and `sharedChartType` stay in the
    workspace bag.
  - Until the document is settled (first server load, or the one-time guest import),
    reads fall back to the legacy workspace copy. Legacy copies are never deleted.
- `useTerminalPreference(ns, key, fallback, guard)` backs:
  - the default panel visibility and right-panel tab (`panels`). Open windows do
    not follow it: `useWindowPanelPreference` (`integration/windowPanels.ts`) keeps
    each browser window's right/bottom panel state in `sessionStorage`
    (`zt.window-panels:<owner>:<key>`, per tab, kept on reload), pinned from the
    account value once preferences settle. A window's own toggle also updates the
    account value, which only seeds newly opened windows;
  - watchlist favourites (`watchlist.favorites`);
  - the news overlay config (`news.overlayConfig`);
  - the trade-sound mute (`sound.tradeMuted`).
- One-click execution is safety state that stays on the device. It is stored in
  `localStorage` under `zonetrading.one-click.<owner>.<login>.<server>.<symbol>` and
  defaults to off.
- New templates and downloads remove account `trader_prefs` keys and one-click values
  (`stripAccountTerminalValues`). Existing template records are not rewritten.
- Device-local, not synced: panel sizes, floating rail position, session tokens, AI keys
  and model catalogues.
- Keyboard shortcuts (`features/keyboard-shortcuts`) store only overrides in namespace
  `keyboard`, key `shortcuts`: `{version: 1, overrides: {<actionId>: KeyChord[] | null}}`.
  A missing id uses the registry default, `null` unbinds, and unknown ids from newer
  clients are kept (Reset all preserves them). Handlers read `getResolvedBindings()` at
  event time, so a synced change applies without re-subscribing.

## Chart defaults (2026-12-10)

New chart-style documents store empty candle colours with `borderVisible: true`
(Core `ChartStyle` accepts `""` or `#rrggbb`). Empty values follow the active theme:
bodies match the effective chart background (hollow candles), borders/wicks use
`#17b890`/`#f0697c` in dark and `#0f9d7a`/`#e0485e` in light; hiding borders fills
theme bodies with the border colour. Saved hex values keep their previous meaning,
including driving the semantic up/down colour. Pane fallbacks for unsaved keys are a
clean chart: grid, watermark, OHLC legend, symbol/timeframe, spread and Bid/Ask lines
off, chart shift (`extendTimeScale`) on; new panes start with both quote lines hidden.
The current-price line stays a 1px dotted account style with 11px/92px labels.
