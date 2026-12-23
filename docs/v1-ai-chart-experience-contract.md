# ZoneTrading V1.0 — AI Chat, OAuth PKCE, MCP Quant & Pine Incremental Contract (Gate 0)

> **Status:** Draft for Gate 0 Review (`feat/v1-ai-chart-experience`, branched from `main` at `93c927b` after merging PR #34)
> **Owner:** Lead Orchestrator (Coordinator)
> **Scope:** Sector 6 (AI Chat UI + OAuth PKCE `/status`/`/disconnect` & Vault storage + 4 MCP Quant Tools) and Sector 1 (Pine Incremental Update + Replay `timenow` fix + Multi-pane Crosshair FPS optimization).

---

## 0. Global Invariants & Constraints (Mandatory for All Workers)

1. **HeroUI Architecture Rule:** All new/edited UI components MUST use shared HeroUI primitives from `web/src/shared/ui/index.ts` (zero raw `<button>`, `<input>`, `<select>`, `<textarea>` outside `web/src/shared/ui/`) so `web/tests/architecture.test.ts` passes 100%.
2. **Secret & Storage Safety:** Never store API keys, OAuth tokens, or PKCE `code_verifier` in `localStorage`/`sessionStorage`; never return plaintext secrets from backend; never commit `.env`.
3. **Zero Parity Drift:** Pine incremental execution MUST produce **bit-for-bit (`0` error)** identical plot/strategy/table/drawing outputs vs full-history execution on at least 5 representative scripts (EMA/RSI/MACD/Supertrend/Strategy).
4. **Disjoint File Ownership:** Workers MUST ONLY edit files inside their assigned Write Scope below.

---

## 1. Worker 1 Contract: `pine-incremental-engine`

### 1.1 Exclusive Write Scope
- `web/src/features/pine/compiler/runtime/interpreter.ts`
- `web/src/features/pine/compiler/runtime/core.ts`
- `web/src/features/pine/compiler/session.ts`
- `web/src/features/pine/runtime/types.ts` (if `replay?: boolean` metadata field is needed)
- `web/src/features/pine/runtime/incremental-cache.ts` (new snapshot/checkpoint manager)
- `web/src/features/chart/hooks/useCrosshairSync.ts` or the multi-pane crosshair sync helper inside `web/src/features/chart/` (ONLY crosshair sync rAF throttling — verify exact file in `web/src/features/chart/` before editing)
- `web/tests/pine-incremental.test.ts` (new parity + Replay `timenow` + performance test suite)

### 1.2 Deliverables
1. **Pine Incremental Update (`IncrementalPineRunner` / `session.ts`):**
   - Cache compiled AST + runtime checkpoint state at bar `N - 1` (series buffers, `var`/`varip` state, TA state, strategy broker state, output store) so when a new tick updates bar `N - 1` (same timestamp, updated H/L/C/V) OR appends bar `N` (new timestamp), execution restores the checkpoint and evaluates ONLY from the changed bar index instead of re-running bars `0..N-2`.
   - Automatic safe fallback to full-history run whenever source, inputs, symbol, timeframe, or historical bars `< checkpointIndex` change.
   - **Parity Test:** Prove `0` numerical error (`===` / `Object.is` for `NaN`) between incremental tick/append updates and full-history execution across at least **5 scripts**: (1) EMA + SMA crossover, (2) RSI(14), (3) MACD(12,26,9), (4) Supertrend / ATR bands, (5) `strategy()` with `strategy.entry`/`strategy.close` + `var` counter.
2. **Replay Mode `timenow` Fix (`interpreter.ts` + `core.ts`):**
   - Add `replay?: boolean` to `RunMeta`. When `meta.replay === true`, `timenow` MUST return the simulated replay bar timestamp (`bars.t[last] ?? NA`), never real wall-clock `Date.now()`.
3. **Multi-Pane Crosshair Sync FPS Optimization:**
   - Coalesce multi-pane crosshair move callbacks via `requestAnimationFrame` + last-timestamp/price dedupe so dragging across 2–4 panes avoids redundant synchronous re-renders.

---

## 2. Worker 2 Contract: `oauth-mcp-quant-backend`

### 2.1 Exclusive Write Scope
- `core/BE/oauth_routes.py`
- `core/BE/test_oauth_routes.py`
- `core/BE/agent_routes.py` (add 4 scoped Quant/Portfolio endpoints for MCP)
- `core/BE/test_agent_routes.py` (add tests for the 4 new endpoints)
- `mcp/zonetrading-mcp/src/tools.mjs` (add 4 new MCP Quant & Portfolio tools: 11 → 15 tools)
- `mcp/zonetrading-mcp/README.md` (document the 4 new tools)
- `mcp/zonetrading-mcp/tests/mcp.test.mjs` (or existing MCP test file — add E2E tests for all 4 new tools)

*(Note: `core/BE/app.py` ALREADY registers `oauth_router` and `agent_router`, so `app.py` needs 0 edits!)*

### 2.2 Deliverables
1. **OAuth2 PKCE Extensible Framework (`core/BE/oauth_routes.py`):**
   - Existing endpoints (`/providers`, `/openrouter/start`, `/openrouter/exchange`, `/{provider}/start`, `/{provider}/callback`) remain 100% backward-compatible.
   - Add `GET /api/oauth/{provider}/status`: returns `{ provider, connected, configured, apiKeyPreview, storage: "vault" | "llm_config" | "none", updatedAt }` (Human JWT only; never returns plaintext keys/tokens).
   - Add `POST /api/oauth/{provider}/disconnect` (and `DELETE /api/oauth/{provider}` alias): revokes/removes stored credentials from `LocalCredentialVault` (when unlocked) and/or `configured_llm` for `owner_id`, returning `{ provider, disconnected: true }`.
   - When OpenRouter exchange succeeds, persist the key into `LocalCredentialVault` (when unlocked, under `provider_id="oauth-openrouter"`, `account_id=owner_id`) in addition to `configured_llm` so secret-at-rest protection is unified, without breaking when vault is unconfigured/locked.
2. **4 New Agent Quant/Portfolio REST Endpoints (`core/BE/agent_routes.py`) + 4 New MCP Tools (`mcp/zonetrading-mcp/src/tools.mjs`):**

| MCP Tool Name | REST Endpoint | Required Scope | SDK Engine Used |
| --- | --- | --- | --- |
| `run_walk_forward` | `POST /api/agent/quant/walk-forward` | `run:backtest` | `zonetrading_sdk.quant.validation.walk_forward_windows` + `assess_overfit_risk` |
| `run_monte_carlo` | `POST /api/agent/quant/monte-carlo` | `run:backtest` | `zonetrading_sdk.quant.validation.monte_carlo_drawdown` |
| `run_param_sweep` | `POST /api/agent/quant/param-sweep` | `run:backtest` | `zonetrading_sdk.quant.sweep.parameter_sweep` (bounded `maxCombinations` & `timeoutSec`) |
| `get_portfolio_history` | `GET /api/agent/portfolio/history` | `read:portfolio` | `PortfolioAggregator.list_snapshots(owner_id, ...)` |

   - All responses guaranteed finite JSON (`allow_nan=False`, 0 `NaN`/`Inf`).

---

## 3. Worker 3 Contract: `ui-ai-chat-integration`

### 3.1 Exclusive Write Scope
- `web/src/features/chart-assistant/components/agent-chat-tab/AgentChatTab.tsx`
- `web/src/features/agent-console/LlmSettingsPanel.tsx`
- `web/src/features/agent-console/oauthApi.ts`
- `web/src/features/agent-console/chatApi.ts`
- `web/src/features/pine/components/pine-editor/PineEditor.tsx` (ONLY adding the "Auto-Fix Pine with AI" button & handler calling `POST /api/chat/fix-pine` — does NOT touch `web/src/features/pine/compiler/` or `runtime/`, so 100% disjoint from Worker 1!)
- `web/src/features/agent-console/AgentChatTab.test.tsx`, `web/src/features/agent-console/OAuthFlow.test.tsx` (+ new `PineAutoFix.test.tsx` if needed)

### 3.2 Deliverables
1. **Unified SSE Streaming Chat (`AgentChatTab.tsx` + `chatApi.ts`):**
   - Polish and verify full SSE event rendering (`status` progress badge, collapsible `trace` tool call log with tool name/result preview, live `chunk` streaming markdown, `complete` summary + persisted SQLite conversation selector/reload across F5).
   - Zero `localStorage` storage of API keys or tokens.
2. **LLM Settings + OpenRouter OAuth Status/Disconnect (`LlmSettingsPanel.tsx` + `oauthApi.ts`):**
   - Wire `GET /api/oauth/openrouter/status` and `POST /api/oauth/openrouter/disconnect` alongside the existing **"Đăng nhập nhanh với OpenRouter (OAuth)"** / **"Sign in with OpenRouter"** button and manual API Key entry (OpenAI / Claude / Gemini / Groq / Ollama).
3. **"Auto-Fix Pine with AI" Button in `PineEditor.tsx`:**
   - When Pine script has compile or runtime error diagnostics, surface a HeroUI `<Button>` **"Auto-Fix Pine với AI"** in the editor error bar.
   - Clicking it calls `POST /api/chat/fix-pine` (`{ source, error, symbol, timeframe }`), displays loading state, and applies the returned fixed Pine source into the editor (with undoable/clear feedback and graceful error message if LLM is not configured `400 LLM_NOT_CONFIGURED`).
   - Strictly uses shared HeroUI components from `web/src/shared/ui/index.ts`.

---

## 4. Wave 2 — Independent QA & Security Auditor (Read-Only)
- Runs full `core` tests (`zonetrading_sdk/tests` + `BE/test_*`), `mcp/zonetrading-mcp` E2E tests (`npm test`), and `web` (`npm run typecheck`, `npm run lint`, `npm test`, `npx vitest run`, `npm run build`).
- Verifies `web/tests/architecture.test.ts` passes (0 raw HTML controls), 0 `localStorage` key/token storage, 0 `.env`/secret leaks, 0 Pine incremental parity error.
- Reports `0 Blocker` before Coordinator commits per module and opens PR to `main`.
