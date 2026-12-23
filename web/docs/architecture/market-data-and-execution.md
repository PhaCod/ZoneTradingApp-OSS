# Market data and execution

Status 2026-11-22: this is a long-term design reference. The implemented Core market adapter and trusted indicator registry are described in workspaces.md. Arbitrary-script execution and new trade execution UI remain future work.

## Current runtime

The latest user direction is a clean chart frame and incremental migration. The chart uses deterministic illustrative OHLCV samples in `features/chart/sampleData.ts`, normalized through the retained pure candle utilities. The interface labels this data as sample data. No backend HTTP requests, WebSocket subscriptions, account selectors, execution APIs, or replay/trading UI are connected.

The previously introduced dormant history/tick adapter, backend configuration/proxy, data-source identities, and execution/account contracts were removed rather than left without consumers. Earlier adapter fixture tests and transport descriptions in the historical verification log do not describe the current runtime. The original Python backend and source repository remain read-only.

`shared/types/market.ts` contains only the candle/timeframe model needed by real chart consumers. Pure calculations do not depend on a rendering library. The renderer owns chart lifecycle, chart-library conversion, resize, candle/line views, and data/plot updates.

## Future data integration

Add a provider only when an actual feature needs it. Define supported capabilities from the real transport, with validated symbols, prices, UTC timestamps, cancellation, errors, cleanup, and explicit loading readiness. Do not promise candle streaming for a tick-only feed or silently equate symbols across providers. A future live view must include data readiness in its visible loading state.

Source selection and execution account selection must remain independent if execution is later requested. The inspected legacy backend serves its configured MT5 terminal; multi-provider/account routing would require explicit backend support. A chart quote is not an authoritative broker execution price. Execution, broker constraints, authorization, uncertain results, and credential handling belong to a separately scoped implementation rather than this UI foundation.

The historical module/source audit remains a reference for future selective migration. It must not be imported as a runtime catalog or treated as proof that unported live flows work.

## Market data sources (2026-12-03)

Status: the runtime now uses real Core market data (the "Current runtime" section above is historical). Core has a source-neutral provider layer in `ZoneTradingCore/BE/market_data/` so crypto, Vietnamese equities or other read-only feeds can be added without touching MT5 behaviour.

### Provider contract

- `provider.py` defines the `MarketDataProvider` Protocol: `id`, `label`, `capabilities()`, `available()`, `list_symbols()`, `get_candles(code, timeframe, *, limit, from_ms, to_ms, strict)`, `get_tick(code)`, `snapshot_ticks(codes)` and `health()`. Codes are provider-native, never formatted ids. Candles are `{time (UTC s), timestamp, open, high, low, close, volume}`; ticks are `{bid, ask, occurredAt (UTC ms)}`.
- `Capabilities` is a frozen dataclass: `has_volume`, `volume_kind` (`tick`/`real`/`none`), `has_bid_ask`, `has_ticks`, `has_depth`, `has_footprint`, `trading_supported`, `paper_supported`, `timeframes`. Per-provider timeframe support is a capability; `workspace_models.TIMEFRAMES` stays the shared 24-value validation domain.
- Errors are `MarketDataError` subclasses with a machine code and HTTP status: `ProviderUnavailable` 503 `source_unavailable`, `Unsupported` 501 `capability_unsupported`, `UnsupportedTimeframe` 400 `unsupported_timeframe`, `SymbolNotFound` 404 `symbol_not_found`. Upstream messages are never echoed.
- A provider never fabricates data. When disabled or failing it reports `unavailable` and raises `ProviderUnavailable`.

### Symbol id grammar

- Bare ids are MT5 broker names (`XAUUSD`, `US30.cash`, `EURUSD#`). Other sources use `<source>:<code>` (`binance:BTCUSDT`). The prefix grammar is `^[a-z][a-z0-9-]{1,23}$`.
- Only registered non-MT5 prefixes are parsed (`symbols.py parse_symbol_id`, mirrored by `features/market-data/source.ts parseSymbolId`), so a broker name containing `:` stays MT5. MT5 ids are always formatted bare, so saved workspaces, account drawings, templates and watchlists stay valid without migration.
- Watchlist live prices follow the rows on screen (virtualized rows plus overscan, at most
  `WATCHLIST_LIVE_LIMIT` = 60), sent 250 ms after scrolling settles; favourites only filter
  and sort. Subscribing the whole market (thousands of symbols) made Core resolve every
  symbol under the MT5 lock and poll them one per cycle, starving the chart. A row keeps its
  last price while its subscription catches up.

### Registry and routes

- `registry.py` builds the registry from `ZONETRADING_MARKET_PROVIDERS` (comma list, default `mt5`). MT5 is always registered; unknown ids are logged and ignored; a provider whose initialisation fails is listed as unavailable.
- `mt5_provider.py` delegates at call time to the unchanged functions in `BE/app.py` (symbol resolution and aliases, H4 alignment, second candles, weekend fallback, tick and health), so `/api/mt5/*` and `/api/market/*` return identical MT5 payloads and share the MT5 lock. Non-MT5 providers never take `_mt5_lock`.
- `routes.py` adds `GET /api/market/sources`, `/api/market/symbols?source=` (per-provider merge; one failing source does not hide the others), `/api/market/candles/{id}`, `/api/market/tick/{id}` and `/api/market/health?source=`. Responses add `source`; symbols add `id` (formatted), `code`, `digits`, `volumeKind`, `tradable` and, where known, `sessionTimezone`.
- `/ws/market` is an alias of the `/ws/mt5` handler with the same subscribe protocol. External ids are polled outside the MT5 lock. Every `MarketTick` carries `requestedSymbol` (the id the client subscribed with) next to the resolved `symbol`, which also fixes alias tick loss (`XAUUSD` to `XAUUSDc`). Every `/api/mt5/*` route and `/ws/mt5` remain.
- `binance_provider.py` holds two read-only public providers on fixed official hosts through `chart_assistant_transport.provider_urlopen`: `binance` (Spot, `api.binance.com`, adds `1s` klines and 5s/15s/30s built from them) and `binance-futures` (USD-M perpetuals on `fapi.binance.com`, including TradFi contracts such as `XAUUSDT`; categories METALS/ENERGY/STOCKS/FOREX/CRYPTO from `underlyingType`, plus `market` and sector `tags`). Chart intervals Binance lacks (2m, 4m, 6m, 10m, 12m, 20m, 3h) combine real native bars; klines page up to 20 requests. Both track `x-mbx-used-weight-1m`, refuse optional work (depth, trade gap fill) above a weight budget and stop all requests until Retry-After after 418/429. Core registers them only when `ZONETRADING_MARKET_PROVIDERS` lists them; the desktop app enables both unless the operator turned them off in Settings. Neither trades (`trading_supported=False`, `paper_supported=False`). Tests inject a fake opener and make no network calls.
- `vn_provider.py` (`vn-stock`, label "VN Stocks", shown as "Chứng khoán VN" in Vietnamese by `marketSourceLabel`) is a read-only keyless provider: bars from the DNSE/Entrade chart API (`services.entrade.com.vn/chart-api/v2/ohlcs/{stock|index|derivative}`), the listed HOSE/HNX/UPCoM stock list from VNDirect finfo (`api-finfo.vndirect.com.vn/v4/stocks`, cached 6 h; indices VNINDEX/VN30/VN100/HNX/HNX30/UPCOM and VN30F1M/F2M/F1Q/F2Q stay listed when it is unreachable). Stock prices arrive in thousand VND and are published in VND (tick 10, 0 digits); index/futures points are unchanged. Native 1m/5m/15m/30m/1h/1d; 2m/3m/10m/2h/4h/1w combine real bars (weeks start Monday). Without `from`, windows grow backwards over sessions/holidays (max 4 requests). DNSE keeps only about 90 days of sub-hourly stock bars (1h from late 2023; indices and VN30F longer) and answers null columns outside it: that is the end of history, not an error, and never bars rebuilt from a coarser timeframe. Provider requests trust the Windows store plus certifi's Mozilla roots (`provider_ssl_context`, hostname verification unchanged): a fresh Windows such as Windows Sandbox lacks GlobalSign R46 for Python until CryptoAPI fetches it, which blocked DNSE/VNDirect. The desktop build bundles certifi. No bid/ask, depth or trades: the tick is the last 1-minute close with bid = ask, `has_footprint`/`has_depth`/`trading_supported` are false, session Asia/Ho_Chi_Minh 09:00–15:00. The desktop enables it by default (`marketProviders` version 3 adds it to choices saved at version 2). The frontend keeps footprint, liquidity heatmap and DOM requests off for such bar-only sources (`hasOrderFlowSource`); order tickets refuse them because rows are `tradable: false`.
- Binance order flow is recorded, never reconstructed: `market_data/trade_tape.py` keeps one aggTrade WebSocket per provider (Futures uses `wss://fstream.binance.com/market/stream`; the legacy `/stream` path is silent for USD-M market data) for pinned symbols (`ZONETRADING_TRADE_PINNED`, default `binance-futures:XAUUSDT`) and symbols a footprint asked for in the last 6 hours (max 12). Buyer-maker trades are sell aggression, others buy aggression (the exchange flag). Trades are summed per second and exact price in `zonetrading-trades.sqlite3` (retention `ZONETRADING_TRADE_RETENTION_DAYS`, default 3) with coverage intervals; reconnect gaps up to 30 minutes and a 5-minute start backfill are filled by trade id from REST within 15 pages, otherwise the hole stays unrecorded. `GET /api/market/footprint/{id}` returns the usual profile plus `recorded`, `coverage` and `recording`; `/api/market/liquidity/{id}` reuses the liquidity store with the Binance order book sampled every 2 seconds (500 levels); `/api/market/depth/{id}` returns the live book. MT5 symbols keep `/api/mt5/footprint|liquidity|depth`; the frontend picks the route with `fetchOrderFlow`.
- Guests can be limited to free data: the desktop Users tab offers guest data source `none`. Such a principal (`mt5_allowed=False`) is refused every MT5 read (`/api/mt5/*` via `market_read`, bare/`mt5-*` sources in `/api/market/*`, WebSocket subscriptions), and `/api/auth/access` returns `mt5Data: false` with `defaultSymbol: "binance-futures:XAUUSDT"`. The frontend then creates panes with that symbol and switches existing guest MT5 panes to it (drawings stay in the pane's per-symbol sets).
- Symbol pickers share `market-data/symbolTags.ts`: class tags (metals, forex, crypto, indices, energy, stocks, commodities; broker category first, symbol-name fallback), instrument tags (MT5 CFD, Binance spot/perpetual) and the most common exchange sectors. Pickers show sources as buttons and the tags as one dropdown (with counts that follow the selected source).

### Execution guard

`market_data/guard.py require_tradable_source` is authoritative. `/api/trading/trade` (and its `/api/mt5/trade` alias) calls it before paper or live execution, and the paper quote provider refuses external ids before any terminal access. Non-MT5 sources answer 409 `{code: "source_not_tradable"}` for live trading always and for paper unless the provider declares `paper_supported`. Real orders are only ever routed to MT5.

### Frontend

- `features/market-data/source.ts`: `parseSymbolId`, `formatSymbolId`, `symbolSource`, `isTradableSymbol` (client affordance only; a prefixed id is not assumed tradable before sources load), `loadMarketSources`/`useMarketSources` (one shared in-flight request).
- `features/market-data/marketRoutes.ts`: market requests go to `/api/market/*`; a generic FastAPI `404 Not Found` (older Core) retries once on `/api/mt5/*` and the page remembers the legacy routes. Structured 404s such as `symbol_not_found` are returned unchanged.
- `features/market-data/socket.ts`: `MARKET_SOCKET_PATH = '/ws/market'` is used by `useMarketCandles` and `MarketDataBridge`; repeated closes before any open switch to `/ws/mt5`. Ticks are keyed by `requestedSymbol ?? symbol`.
- `MarketSymbol` and `SymbolSchema` carry optional `source`, `code`, `digits`, `volumeKind`, `tradable`, `sessionTimezone`; older payloads default to `mt5`. Symbol search rows choose the formatted `id` and show a source badge for non-MT5 rows. The live order ticket is disabled for non-tradable sources. TradingPage uses incremental history for MT5 sources instead of the former `XAUUSD` name check.
- DOM depth, footprint and replay ticks remain on `/api/mt5/*` and are MT5-only.

### Adding a provider

1. Implement the Protocol in `BE/market_data/<id>_provider.py` (Black formatted), returning provider-native codes, honest capabilities and `ProviderUnavailable` on any upstream failure. Use a fixed host and the provider-local HTTPS opener; never accept caller-selected destinations or store credentials in records/logs.
2. Register its factory in `app.py _build_market_registry` and enable it with `ZONETRADING_MARKET_PROVIDERS=mt5,<id>`.
3. Add unit tests with an injected fake transport (no network) for symbols, candles, unsupported timeframes and unavailability.
4. Keep execution disabled unless a separately scoped, authorized execution integration exists; the 409 guard enforces this.

## Order planning and batches (2026-12-03)

- `features/terminal/services/orderPlanning.ts` is pure (no stores/React): lot and tick snapping, the internal grid-leg kind helper `resolveSmartKind` (price vs Ask for buys / Bid for sells → Market within half a tick, else Limit/Stop; the ticket itself offers only explicit Market / Limit / Stop since 2026-12-03, and no kind is persisted), `lotsForRisk` / `stopForRisk` (risk money incl. round-trip commission, rounding never increases the loss), `buildGrid` (≤ 20 legs, price or point step, multiply/add lot scaling, shared price or distance SL/TP), `basketBreakEven` (volume-weighted, fees/swap/exit commission shift BE away from the loss) and `breakEvenAction` (beyond BE in profit → SL at BE; under water → draft TP at BE; inside stops level → blocked).
- `orderBatch.ts` adapts each mode to one `ExecutionPort` (replay broker or `sendLiveTrade`). Batches run strictly sequentially, stop at the first error, never retry and never roll back; results list each step. Paper/live grids always open `GridBatchReview` (even with one-click) and cluster BE/close actions need a second click.
- Grid legs carry an optional `group` tag: replay stores it on orders, Core validates `^[A-Za-z0-9]{1,8}$` and writes the MT5 comment `ZoneT g:<group>` (paper: `Paper trade g:<group>`); clients parse it back with `orderGroupFromComment`. Core position payloads add `swap`/`comment`; symbol payloads add `digits`, `point` and `stopsLevel` (price units).
- On-chart levels: the entry row has a partial-close menu, BE follows `breakEvenAction` (under water it shows a draggable "TP at BE" draft that is applied explicitly) and TP labels support inline price edit (double-click or pencil).
