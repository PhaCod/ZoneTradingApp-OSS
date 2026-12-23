# ZoneTrading Core

Shared Python backend for ZoneTrading and the existing OpenCharts frontend.

ZoneTrading AI uses the server-only `GROQ_API_KEY` environment variable, default
model `openai/gpt-oss-120b` and fixed Groq HTTPS endpoint. `.env.example` documents
bounded output/context/retrieval/concurrency settings. Set environment values in
the existing Core terminal, or use uvicorn `--env-file .env`; restart the existing
process after setting them. Missing credentials disable only primary AI.
The local OpenMobius adapter needs no extra Python package/service or embedding
API. See [implementation/configuration](../ZoneTrading/docs/architecture/trading-ai.md).
Never put a live key in `.env.example`; rotate any credential previously saved
there. The optional `TRADING_AI_DIAGNOSTIC_TOKEN` enables the restricted
`POST /api/trading-ai/diagnostics` endpoint. Its response contains only check
statuses and public model/knowledge metadata.

```powershell
cd W:\ZoneTradingCore
python -m pip install -r BE/requirements.txt
python -m uvicorn BE.app:app --host 127.0.0.1 --port 3000
```

The existing account database and broker trigger data were moved intact with the backend. `extraction-manifest.json` records the original hashes. The OpenCharts launch commands still work through its small `BE` compatibility package. Both frontends use the same account database and API; new workspaces are stored separately from existing templates and analyses.

When launched from Core, static hosting defaults to `../ZoneTrading/dist`. The legacy compatibility entry selects `../OpenCharts/dist`. Override either using `ZONETRADING_FRONTEND_DIST`. Existing `OPENCHARTS_USERS_DB`, MT5 configuration, API paths, and WebSocket paths remain supported.

```powershell
python -m pip install -r requirements-dev.txt
python -m unittest discover -s BE
```

Tests use temporary databases and mocked broker access. No trade or order is required to run the frontend or tests.

Workspace v2 owns one layout v1 and its chart documents. New workspace/template endpoints support account Bearer tokens and opaque HttpOnly guest cookies, with optimistic revision conflicts. Basic chart colors are a separate authenticated profile document; guests keep colors locally. Existing chart templates and analyses retain their original tables/API.

Authenticated drawing sets are shared by account and broker symbol across workspaces. GET/PUT /api/profile/drawings/{symbol} use Bearer authentication and a separate account_symbol_drawings table; PUT accepts {revision, document: {version: 1, drawings: [...]}} and returns 409 for stale writes. The first read copies the account's existing workspace/archived/legacy drawing sources once. Original records are not rewritten, and saved empty drawing sets do not re-import deleted lines. Full extensible drawing fields are retained with finite JSON, unique IDs, count and size validation. Guests continue using workspace drawings. Restart the existing Core process in its original terminal environment to load this router while retaining origin and database settings.

GET /api/application/design exposes application-wide radius/root text size (6px/14px by default). PUT accepts {revision, document: {radius, fontSize}} and requires a currently granted exact-email live-access account, even if it is using paper mode. Radius is 0-24px, text size 12-18px; stale revisions return 409. The UI editor exists only in ZoneTrading UI Lab. Values persist in a separate application_design singleton table, without changing workspace/template/analysis data. Restart Core after adding this router, using the same terminal environment so allowed-origin and database settings are retained.

`GET /api/migration/legacy-library` is an authenticated, read-only index of the current account's original templates and analysis metadata. ZoneTrading uses it for a conversion preview and creates new workspace/template records only after the user chooses an action. Original template/analysis data is not rewritten. Analysis bodies still use the existing `/api/sync/drawing-analyses/{symbol}/{id}` endpoint.


## Paper accounts and live access

Every authenticated or opaque-cookie guest identity starts in persistent paper mode.
GET/PUT /api/trading/session selects its mode. GET /api/trading/state and /history,
POST /api/trading/trade, and /api/trading/journal serve the owner-scoped account.
Legacy /api/mt5 account/state/history/trade aliases use the same gate. A paper monitor
handles pending orders, stops, partial targets and BE without an open browser.

Only an operator can grant an exact email using the local CLI:

```powershell
npm run add -- person@gmail.com
npm run access
npm run revoke -- person@gmail.com
```

Use the same OPENCHARTS_USERS_DB as the server. Wildcards/domain-only grants are
rejected. A grant alone does not select live mode: the user must select it explicitly.
Revocation forces paper and closes any previously opened account WebSocket.
Each trade binds login/server, validates mode, and deduplicates request IDs. Never
retry an uncertain broker write without reconciling positions/history.

The paper engine models quotes/spread and instrument contract P&L. Commission,
swaps and broker margin reservation are not simulated. No actual broker trade is
required or performed by the test suite. Run python -m unittest discover -s BE
-p "test_*.py" with requirements-dev.txt installed; tests use temporary databases.
