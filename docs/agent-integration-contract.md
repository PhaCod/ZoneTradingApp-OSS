# ZoneTradingApp — AI Agent Integration Contract (v1.0)

> **Status:** Gate 0 Approved (v1.1 — Single Source of Truth for Waves 1–3)  
> **Scope:** Connects external AI coding/trading agents (**Codex**, **Claude Code / Claude Desktop**) to `ZoneTradingApp` via an MCP Server and scoped FastAPI `/api/agent/*` endpoints for market-fact inspection, headless Pine Script validation/backtesting, paper trading, and human-approved portfolio/live order proposals.

## 0. Security & Safety Invariants (Non-Negotiable)

1. **No Secrets in Repo or Responses:** Never commit `.env`. Never expose values from `core/desktop/zonetrading_server/mt5/secret_store.py`, `mt5-secrets.key`, `jwt_secret`, `GROQ_API_KEY`, or MT5 credentials in any API response, MCP tool output, or audit log.
2. **Human-in-the-Loop for Live Capital:** AI agents **cannot** directly execute live MT5 orders during dev/test or without explicit human approval. `propose:live` creates a `pending` Proposal; only an authenticated **human** session (never an Agent Token) may approve/reject a Proposal.
3. **Instant Revocation Across HTTP & WebSocket:** Revoking an Agent Token (or resetting a user's password) immediately invalidates that token on **all** HTTP endpoints (regardless of `guest_access`) and closes/rejects **all** WebSockets (`/ws/market`, `/ws/mt5`, `/ws/mt5/account`).
4. **No Live MT5 Execution in Tests:** All unit, integration, and E2E tests MUST run against `paper_broker` or an in-memory `fake_broker` — never against a live MT5 terminal.

---

## 1. Auth & Scope Schema

### 1.1 Scopes

| Scope | Description | Allowed Operations |
| --- | --- | --- |
| `read:market` | Read OHLCV candles and deterministic market structure facts | `get_candles`, `get_verified_market_facts`, market WS read |
| `read:portfolio` | Read paper/live account balances, positions, open orders, risk policy, audit summary | `get_portfolio_summary`, `GET /api/agent/proposals`, `GET /api/agent/audit` |
| `run:backtest` | Validate Pine scripts and execute headless strategy backtests | `validate_pine`, `run_backtest` |
| `write:workspace` | Save/update Pine strategies into the user's workspace | `save_strategy_to_workspace` |
| `trade:paper` | Place, modify, close, or cancel orders in the user's Paper Broker book | `place_paper_order`, `GET/POST /api/agent/paper/*` |
| `propose:live` | Submit `portfolio_adjustment` or `live_order` proposals for human approval | `propose_portfolio_adjustment`, `propose_live_order` |
| `trade:live` | Reserved for explicitly opt-in automated live execution (gated by Risk Policy `allow_live_execution=true` + human approval; **disabled by default**) | Checked by Risk Gate before any live execution |

### 1.2 Bearer Token Format (Scoped PAT)

- **Header:** `Authorization: Bearer zt_pat_<tokenId>_<secret>`
  - `<tokenId>`: 12-char URL-safe base64/hex identifier (indexed in SQLite).
  - `<secret>`: 32-byte CSPRNG URL-safe secret; **only** `SHA-256(secret)` is persisted in SQLite (`agent_tokens.secret_hash`). The full plaintext token is returned **once** upon creation and never retrievable again.
- **Expiration:** `expiresAt` is required (default `30 days`, max `90 days`). Expired tokens fail with `401`.
- **Revocation:** Setting `revoked_at` in SQLite immediately denies the token on the next HTTP request (`401`) and on WebSocket connect/refresh (`4401`).
- **Privilege Boundary:** Agent Tokens **cannot** create, list, or revoke Agent Tokens, cannot modify Risk Policies, and cannot approve/reject Proposals. Those actions require a human user JWT.

### 1.3 Token Management Endpoints (Human JWT Only)

| Method & Path | Description |
| --- | --- |
| `GET /api/agent/tokens` | List caller's tokens (metadata only: `id, name, scopes, prefix, createdAt, expiresAt, lastUsedAt, revokedAt`) |
| `POST /api/agent/tokens` | Create token: `{ "name": string, "scopes": Scope[], "expiresInDays": number (1..90) }` → returns `{ "token": "zt_pat_...", "record": AgentTokenRecord }` |
| `DELETE /api/agent/tokens/{tokenId}` | Immediately revoke token → `{ "revoked": true, "id": tokenId, "revokedAt": ISO8601 }` |

### 1.4 Standard Auth & Risk Error Envelope

Matches existing `BE.access_control` format (`{"detail": {"code", "message", ...}}`):

| HTTP Status | `detail.code` | Extra Fields |
| --- | --- | --- |
| `401` | `agent_token_invalid` | — |
| `401` | `agent_token_expired` | `tokenId` |
| `401` | `agent_token_revoked` | `tokenId` |
| `403` | `agent_scope_required` | `requiredScope`, `grantedScopes` |
| `403` | `human_session_required` | — |
| `422` | `agent_risk_rejected` | `violations: RiskViolation[]` |

---

## 2. Headless Pine Backtest & Market-Facts Runner Contract

Implemented under `web/src/features/pine/headless/` reusing `web/src/features/pine/compiler/` (`compilePine`, `runPine`, `Broker`) and `web/src/features/chart-assistant/model/market-facts.ts` (`buildAnalysisFacts`) with **zero DOM / Web Worker dependencies**.

- **Guaranteed Node Invocation (No TS strip-types fragility):**
  - Build script / bundle output: `web/src/features/pine/headless/dist/cli.mjs` (self-contained ESM bundle built with Vite/Rollup/esbuild so it runs cleanly on Node `v24.x` with zero TypeScript path-alias, `enum`, or `--experimental-strip-types` issues).
  - Invocation: `node web/src/features/pine/headless/dist/cli.mjs`
  - Reads **one** UTF-8 JSON object from `stdin`, writes **one** UTF-8 JSON object to `stdout`.
  - Exits `0` whenever a structured JSON response is produced (even if `ok: false` due to Pine compile/runtime error or timeout). Non-zero exit only on malformed stdin or unhandled crash.
- **Module Export:** `runHeadlessBacktest(req: BacktestRequest): BacktestResponse` and `computeMarketFactsHeadless(req: MarketFactsRequest): MarketFactsResponse` in `web/src/features/pine/headless/index.ts` (used directly by parity tests).

### 2.1 Unified Timestamp Rule

- **ALL timestamps** across `BacktestRequest` and `BacktestResponse` — `bars.t[]`, `equityCurve[].time`, `trades[].entryTime`, `trades[].exitTime`, and `openTrades[].time` — are **UTC epoch seconds** (`number`, integer).
- Because `Broker` internally stores bar timestamps in milliseconds, the headless runner MUST normalize `entryTime`, `exitTime`, and `openTrades[].time` via `Math.trunc(ms / 1000)` before serializing.

### 2.2 `BacktestRequest` (JSON Input)

```json
{
  "mode": "backtest",
  "source": "//@version=6\nstrategy(\"EMA Cross\", overlay=true)\n...",
  "bars": {
    "t": [1704067200, 1704070800],
    "o": [2060.1, 2062.0],
    "h": [2065.0, 2068.5],
    "l": [2058.5, 2061.0],
    "c": [2062.0, 2067.2],
    "v": [1250, 1480]
  },
  "meta": {
    "ticker": "XAUUSD",
    "tickerid": "binance-futures:XAUUSDT",
    "tfSeconds": 3600,
    "timezone": "Etc/UTC",
    "currency": "USD",
    "mintick": 0.01,
    "pointValue": 1
  },
  "inputs": {},
  "capital": 100000,
  "commission": {
    "type": "percent",
    "value": 0.05
  },
  "slippage": 1,
  "timeoutMs": 10000
}
```

- `mode`: `"validate" | "backtest" | "market-facts"` (default `"backtest"`).
  - `"validate"`: compiles and runs a bounded validation pass without requiring full strategy metrics.
  - `"market-facts"`: accepts `{ "mode": "market-facts", "paneId": "pane-1", "symbol": "XAUUSD", "timeframe": "1h", "candles": [{ "time": 1704067200, "open": ..., "high": ..., "low": ..., "close": ..., "volume": ... }] }` and invokes `buildAnalysisFacts(...)` from `web/src/features/chart-assistant/model/market-facts.ts`, returning `{ "ok": true, "analysisFacts": AnalysisFacts, "durationMs": number }`.
- `bars.t`: **epoch seconds**, strictly ascending, finite, `1..50000` bars (matches `PineBars`).
- `capital`, `commission`, `slippage`: optional overrides applied on top of `strategy(...)` declaration defaults.
- `timeoutMs`: optional wall-clock timeout in milliseconds (default `10000`, clamped to `500..30000`). Must guard against infinite `while`/`for` loops.

### 2.3 `BacktestResponse` (JSON Output)

```json
{
  "ok": true,
  "timedOut": false,
  "durationMs": 42,
  "decl": {
    "kind": "strategy",
    "title": "EMA Cross",
    "shorttitle": "EMAX",
    "overlay": true
  },
  "diagnostics": {
    "errors": [],
    "warnings": []
  },
  "trades": [
    {
      "entryId": "Long",
      "exitId": "Close",
      "side": "LONG",
      "dir": 1,
      "qty": 1,
      "entryPrice": 2062.0,
      "exitPrice": 2075.5,
      "entryBar": 10,
      "exitBar": 24,
      "entryTime": 1704103200,
      "exitTime": 1704153600,
      "profit": 11.43,
      "commission": 2.07,
      "maxRunup": 15.2,
      "maxDrawdown": 3.1,
      "comment": "",
      "exitComment": ""
    }
  ],
  "openTrades": [],
  "equityCurve": [
    {
      "bar": 0,
      "time": 1704067200,
      "equity": 100000.0,
      "drawdown": 0.0,
      "drawdownPct": 0.0
    }
  ],
  "metrics": {
    "initialCapital": 100000.0,
    "finalEquity": 101250.4,
    "netProfit": 1250.4,
    "netProfitPct": 1.2504,
    "grossProfit": 2100.0,
    "grossLoss": 849.6,
    "openProfit": 0.0,
    "totalTrades": 12,
    "winTrades": 8,
    "lossTrades": 4,
    "winRate": 0.666667,
    "profitFactor": 2.471751,
    "maxDrawdown": 420.5,
    "maxDrawdownPct": 0.418,
    "sharpe": 1.84
  }
}
```

- **Parity Requirement:** For any valid strategy run with identical `(source, bars, meta, inputs)` and no overrides, `trades` (with `entryTime`/`exitTime` in epoch seconds), `metrics.netProfit`, `metrics.grossProfit`, `metrics.grossLoss`, `metrics.maxDrawdown`, and `metrics.totalTrades` MUST match `web/src/features/pine/compiler/runtime/interpreter.ts` + `broker.ts` with **0 numeric drift** (`diff === 0`).

---

## 3. Proposal, Risk Gate & Audit Trail Contract

### 3.1 Risk Policy (`RiskPolicy`)

Stored per user in SQLite (`agent_risk_policies`), editable **only** by human session (`GET / PUT /api/agent/risk-policy`):

```json
{
  "max_lot": 1.0,
  "max_daily_drawdown_pct": 3.0,
  "max_open_positions": 5,
  "allowed_symbols": [],
  "require_sl": true,
  "allow_live_execution": false
}
```

- `allowed_symbols`: empty list `[]` means any tradable symbol is allowed; non-empty list enforces exact case-insensitive match against the normalized symbol.
- Hard enforcement runs server-side in `core/BE/agent_risk.py` on **both** paper orders (if requested/configured) and **all** live/portfolio proposals, plus again at approval time.

### 3.2 `Proposal` JSON Schema

Stored in SQLite (`agent_proposals`):

```json
{
  "id": "prop_0194f...",
  "ownerId": "user-uuid",
  "tokenId": "zt_tok_abc123",
  "kind": "live_order",
  "status": "pending",
  "title": "Buy 0.20 XAUUSD on H1 OB retest",
  "rationale": "H4 bullish BOS + H1 unmitigated OB at 2642.50 (fact_ob_12)",
  "payload": {
    "targetInstanceId": "default",
    "symbol": "XAUUSD",
    "side": "BUY",
    "orderKind": "LIMIT",
    "quantity": 0.2,
    "price": 2642.5,
    "stopLoss": 2634.0,
    "takeProfit": 2665.0
  },
  "riskCheck": {
    "passed": true,
    "violations": [],
    "warnings": []
  },
  "expiresAt": "2026-12-14T05:00:00+00:00",
  "createdAt": "2026-12-14T04:45:00+00:00",
  "decidedAt": null,
  "decidedBy": null,
  "decisionNote": null,
  "executionResult": null
}
```

- `kind`: `"live_order" | "portfolio_adjustment"`
- `status`: `"pending" | "approved" | "rejected" | "expired"`
  - Reading or attempting to approve a `pending` proposal whose `expiresAt <= now` automatically transitions it to `"expired"` and rejects approval with `409 proposal_expired`.
- `payload` for `kind == "portfolio_adjustment"` (supported `action` values: `"close_partial" | "close_full" | "modify_sl_tp" | "cancel_order" | "update_copy_route"`):
  ```json
  {
    "targetAccount": "paper",
    "changes": [
      {
        "action": "close_partial",
        "symbol": "XAUUSD",
        "ticket": "12",
        "quantity": 0.1,
        "stopLoss": 2645.0,
        "takeProfit": 2670.0,
        "note": "Trim 50% at 1R and move SL to breakeven"
      },
      {
        "action": "update_copy_route",
        "sourceInstanceId": "default",
        "targetInstanceIds": ["acc1", "acc2"],
        "lotMultiplier": 0.5,
        "enabled": true,
        "note": "Reduce copy sizing to 0.5x on secondary accounts"
      }
    ]
  }
  ```

### 3.3 Proposal Endpoints

| Method & Path | Auth | Description |
| --- | --- | --- |
| `GET /api/agent/proposals` | Human JWT or `read:portfolio` | List proposals (filterable by `?status=pending`) |
| `GET /api/agent/proposals/{proposalId}` | Human JWT or `read:portfolio` | Fetch single proposal |
| `POST /api/agent/proposals` | Agent Token (`propose:live`) or Human JWT | Create proposal (runs `agent_risk.evaluate(...)`; returns `422 agent_risk_rejected` if hard risk gate fails) |
| `POST /api/agent/proposals/{proposalId}/approve` | **Human JWT Only** | Approve pending proposal (`{ "note"?: string }`). Re-runs Risk Gate; records `decidedBy`, `decidedAt`, audit entry. Does **not** touch real MT5 unless `allow_live_execution=true` and an explicit executor is wired. |
| `POST /api/agent/proposals/{proposalId}/reject` | **Human JWT Only** | Reject pending proposal (`{ "note"?: string }`) |

### 3.4 Audit Trail Schema (`agent_audit_log` + `trade_journal` Tagging)

Every agent action and proposal decision writes an append-only row in `agent_audit_log` (and trade journal entries created by agents carry `"actor_type": "agent"` and `"actor_id": tokenId`):

```json
{
  "id": "aud_...",
  "ownerId": "user-uuid",
  "actor_type": "agent",
  "actor_id": "zt_tok_abc123",
  "action": "proposal.create",
  "resourceId": "prop_0194f...",
  "status": "ok",
  "requestSummary": { "kind": "live_order", "symbol": "XAUUSD", "quantity": 0.2 },
  "responseSummary": { "proposalStatus": "pending", "riskPassed": true },
  "createdAt": "2026-12-14T04:45:00+00:00"
}
```

---

## 4. MCP Tool Catalog & FastAPI `/api/agent/*` Mapping

The MCP server (`mcp/zonetrading-mcp/`) exposes **11 tools** over `stdio` (compatible with Codex, Claude Code, and Claude Desktop) configured via `ZONETRADING_API_URL` (default `http://127.0.0.1:3000`) and `ZONETRADING_AGENT_TOKEN` (`zt_pat_...`).

| # | MCP Tool Name | Required Scope | Backend REST Endpoint | Input Summary | Output Summary |
| :-: | --- | --- | --- | --- | --- |
| 1 | `whoami` | *(any valid token)* | `GET /api/agent/whoami` | `{}` | `{ userId, displayName, tokenId, tokenName, scopes, expiresAt, mode, liveAllowed, tradeInstances }` |
| 2 | `get_candles` | `read:market` | `GET /api/agent/candles` | `{ symbol, timeframe, limit?, before? }` | `{ symbol, timeframe, source, bars: PineBars, count }` |
| 3 | `get_verified_market_facts` | `read:market` | `POST /api/agent/market-facts` | `{ symbol, timeframe, limit?, paneId? }` *(backend fetches candles, runs `market-facts.ts` via headless runner, then verifies via `BE.chart_assistant_analysis.verify_facts`)* | `{ symbol, timeframe, verifiedFacts, droppedCount, candleCount }` |
| 4 | `validate_pine` | `run:backtest` | `POST /api/agent/pine/validate` | `{ source, symbol?, timeframe?, bars? }` | `{ ok, decl?, diagnostics: { errors, warnings }, durationMs }` |
| 5 | `run_backtest` | `run:backtest` | `POST /api/agent/backtest` | `{ source, symbol?, timeframe?, limit?, bars?, inputs?, capital?, commission?, slippage?, timeoutMs? }` | `BacktestResponse` (Section 2.3) |
| 6 | `save_strategy_to_workspace` | `write:workspace` | `POST /api/agent/workspace/strategies` | `{ workspaceId?, name, source, inputs?, description? }` | `{ workspaceId, strategyId, revision, savedAt }` |
| 7 | `place_paper_order` | `trade:paper` | `POST /api/agent/paper/orders` | `{ requestId, action, symbol?, side?, kind?, quantity?, price?, stopLoss?, takeProfit?, ticket? }` | Paper order receipt + updated paper position/order summary |
| 8 | `get_portfolio_summary` | `read:portfolio` | `GET /api/agent/portfolio/summary` | `{}` | `{ mode, paper: { balance, equity, positions, orders }, liveAccounts: [...], riskPolicy, pendingProposalsCount }` |
| 9 | `propose_portfolio_adjustment` | `propose:live` | `POST /api/agent/proposals` (`kind="portfolio_adjustment"`) | `{ title, rationale, targetAccount?, changes: [...] }` *(supports `close_partial`, `close_full`, `modify_sl_tp`, `cancel_order`, `update_copy_route`)* | `Proposal` (status `"pending"`) |
| 10 | `propose_live_order` | `propose:live` | `POST /api/agent/proposals` (`kind="live_order"`) | `{ title, rationale, targetInstanceId?, symbol, side, orderKind, quantity, price?, stopLoss?, takeProfit? }` | `Proposal` (status `"pending"`) |
| 11 | `get_proposal_status` | `read:portfolio` or `propose:live` | `GET /api/agent/proposals/{proposalId}` | `{ proposalId }` | `Proposal` (`status: pending \| approved \| rejected \| expired`, `riskCheck`, `decidedAt`, `executionResult`) |

---

## 5. Multi-Agent Wave Plan & Disjoint File Ownership

| Wave | Worker | Exclusive Write Scope | Definition of Done |
| :-: | --- | --- | --- |
| **1** | `backend-auth-risk` | `core/BE/agent_auth.py`, `core/BE/agent_risk.py`, `core/BE/agent_proposals.py`, minimal hooks in `core/BE/access_control.py`, `core/BE/user_access.py`, `core/BE/trade_journal.py`, tests `core/BE/test_agent_*.py` | Unit tests pass; missing scope → `403`; revoked token rejected on REST & WS |
| **1** | `pine-backtest-engine` | `web/src/features/pine/headless/**`, parity tests under `web/tests/` | Parity tests prove `0` numeric diff vs browser runtime on ≥3 Pine strategies + timeout guard works |
| **1** | `ui-agent-console` | `web/src/features/agent-console/**`, minimal route/menu hook in settings UI, `*.test.tsx` | Token create/revoke + Codex/Claude MCP config copy + Proposal Approve/Reject inbox; `typecheck`, `lint`, `test` pass |
| **2** | `backend-agent-api` | `core/BE/agent_routes.py`, router registration in `core/BE/app.py`, `core/BE/test_agent_routes.py` | Integration tests pass against `paper_broker` / `fake_broker`; zero MT5 Live calls |
| **2** | `mcp-server-builder` | `mcp/zonetrading-mcp/**` (server, README, Codex/Claude configs, E2E tests) | All 9 MCP tools tested end-to-end against local FastAPI + Paper Broker; clear auth/scope errors |
| **3** | `qa-security-auditor` | **Read-only** (no feature edits) | Full `core` + `web` test/lint/build suites, security audit (0 secret leaks, 0 unapproved live bypass), 100% contract compliance, `0 Blocker` |
