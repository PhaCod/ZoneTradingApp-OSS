# Direct trading, symbol routing and multiple data sources

Core account access and order APIs live in `BE/copy_trading/`, with route
persistence in `BE/trade_routes.py`, symbol validation in `BE/symbol_mapping.py`,
and instance permissions in `BE/user_access.py` / `BE/access_control.py`.
Frontend source selection, account connections and order targeting live in
`ZoneTrading/src/features/copy-trading/`.

All `/api/trading` routes require a signed-in, unlocked account except the
existing guest chart/data routes. Direct-order POSTs also apply the existing
`check_origin` rule. Account authorization is checked when the request is made
and again independently for every selected account.

## Multiple data sources per user

- `user_access.data_sources` contains every granted source. `data_source` remains
  the default for new charts and is always included.
- Market-data access is filtered to the granted sources and trade instances.
- `GET /api/auth/access` retains its existing fields and returns
  `dataSources` / `dataProviderIds` for every granted source.
- The frontend groups duplicate MT5 source instances by server for display but
  keeps every provider ID for symbol search and route matching.

## Chart-to-account routes

The frontend owns the connection UI and saves an owner-scoped, revisioned
`trade-routes` document through Core. A route connects a chart provider ID (or
`*`) and a trade-account instance to symbol rules. A specific source/account
route takes precedence over a wildcard. One chart source may connect to multiple
accounts, and each account can map that chart symbol to a different destination.
The Accounts & MT5 editor lists chart symbols and creates each destination pair
individually. It requests broker-symbol suggestions only when a row is opened,
validates the chosen destination through `resolveMapping`, and saves the explicit
pair to the revisioned route document. A route with no pair or affix is not an
implicit identity connection in frontend execution; existing configured affix
routes remain valid and are preserved.

The panel has only Data sources and Trade accounts tabs; workspaces stay in their
navbar. An account's Connect chart action opens the separate Match symbols panel
(TradeRoutePanel), with its own account selector and a return action. Closing or
returning restores the Trade accounts tab. TradeRouteEditor/TradeRouteMap show
chart symbols in the left column. The right column starts empty except for saved
routes or the currently edited route; unconfigured symbols do not get placeholder
target rows or wires. The empty target column explains the click-or-drag workflow,
and accepts a chart symbol dropped anywhere inside it. Clicking a source row also
opens its target selector. Both paths request broker-symbol suggestions and create
an unsaved draft. Cubic SVG wires connect saved routes and the active draft using
fixed row geometry. The diagram's headings/nodes/wires share one scroll surface
and use existing popup, theme and shared control tokens. Connect still validates
via resolveMapping before saving a revisioned document. Keyboard/click selection,
cancel and unlink remain available. The diagram exposes route configuration,
separately from account Algo readiness shown in the account header.

The source list and active/saved targets use shared `useVirtualWindow` geometry;
only viewport rows plus four rows of overscan are mounted. Wires are rendered
only for visible saved routes and the active draft. Off-screen endpoints are
calculated without measuring hidden nodes; editing/dragging rows stay mounted so
a dropdown draft survives scrolling. Search resets to the top, uses a deferred
value and cached lowercase text, and never truncates the result set. Explicit
pairs and symbol IDs use Maps to avoid a full mapping scan for every row. Target
candidates use the shared Select's HeroUI Virtualizer above 60 options, retaining
collection keyboard navigation and selection semantics.

On the first route read, Core imports existing per-account user symbol mappings
as wildcard routes. It keeps original mapping documents unchanged. Subsequent
route edits only update the revisioned route document. A stale revision returns
409 and must be resolved rather than silently overwritten.

Before placement, the frontend resolves the selected destination symbol. Core
still checks source access, trade permission, target role/connection and symbol
existence. A missing route is submitted as `tradeSymbol: null`; that account is
reported as skipped without blocking other selected accounts. The client never
infers a trading account from the chart source.

## Direct multi-account orders

| Method | Path                       | Purpose                                               |
| ------ | -------------------------- | ----------------------------------------------------- |
| GET    | `/copy/routes`             | Read the current user's route document.               |
| PUT    | `/copy/routes`             | Save routes; revision conflicts return 409.           |
| POST   | `/copy/orders`             | Submit one order to explicitly selected accounts.     |
| GET    | `/copy/orders/{requestId}` | Read the owner-scoped result, including pending legs. |

The order request contains ordinary order fields and
`targets: [{instanceId, tradeSymbol}]`. Each target is rechecked for permission,
tradable role, connection, live authorization and valid destination symbol. The
legs execute concurrently and are not retried. One target's failure does not
block other targets.

The same request ID and body return the stored result without another send. A
request ID reused with a different body returns 409 `request_id_reused`. If a
leg remains pending after the request timeout, the frontend polls the GET route;
the Core updates the persisted direct-order record as each leg completes.

Unexpected execution exceptions remain `result_unknown` and are never retried,
because the broker may have accepted the request before the failure. Core logs
the server-side traceback for diagnosis while the API exposes only the
sanitized exception type. Check MT5 positions/history before considering any
new order.

Direct-order results from the previous release are migrated from `copy_orders`
to `direct_orders` on Core startup. The migration retains only rows marked with
the previous direct-order ID prefix, then removes the obsolete copy-group,
mirror, event, link, follower-state and group-order tables. Migration is
transactional and does not touch account, workspace, trade or market-data
records. The migration runs once; an unrecognized legacy order-table schema
fails startup instead of dropping unverified data.

## Symbol mapping compatibility

Rules have the form `{pairs: {DATA: TRADE}, prefix, suffix}` and are stored per
trade instance. Mapping resolution supports exact pairs, affixes, identity and a
unique broker-symbol suggestion. An ambiguous suggestion is never used. The
resolved symbol must exist on the selected trading account.

Suggestions accept the known short affixes and any separator-led word up to ten
characters (`XAUUSD.prop`, `GBPUSD-ecn2`, `fx.EURUSD`); unseparated letters
(`USDJPYfoo`) are not matched. When nothing is suggested, the route map row
switches to a text field for the exact trading symbol; Connect still resolves it on
Core, which rejects a symbol the account does not have.

The compatibility endpoints remain available for reading and validating
existing mappings:

| Method | Path                                            | Purpose                                                  |
| ------ | ----------------------------------------------- | -------------------------------------------------------- |
| GET    | `/copy/instances`                               | List granted market-data and trading instances.          |
| GET    | `/copy/mapping/{instanceId}`                    | Read instance and user mapping rules.                    |
| GET    | `/copy/mapping/{instanceId}/resolve?symbol=...` | Validate a selected destination or resolve legacy rules. |

Errors include `instance_not_granted`, `instance_not_tradable`,
`instance_unavailable`, `data_source_not_granted`, `invalid_symbol_mapping`,
`mapped_symbol_missing`, `route_not_configured` (per-order leg), and
`request_id_reused`.

## Account levels per trade account

Each trade account in the Trade accounts tab shows its own challenge status and an
inline Levels editor (live access only). Rules and metrics are keyed by the
account's `login@server`, so several accounts keep independent rules. See the
Account levels section of terminal.md. Direct-order execution is unaffected.

## Algo Trading state

`algoTradingEnabled` is read-only status from `terminal_info().trade_allowed`;
it may be `null` while the worker is offline. Status is available in
`/api/trading/instances`, `/copy/instances` and `/summary`. The desktop MT5 tab
can toggle Algo Trading or its startup setting. Core still refuses live orders
when the MT5 terminal disallows automated trading.

## Legacy retirement

The old group/mirror/fan-out service, group APIs, desktop monitor tab and their
history are retired. Core startup migrates eligible direct-order history and
drops only the named legacy copy-trading tables. No real trades are part of
migration or validation.
