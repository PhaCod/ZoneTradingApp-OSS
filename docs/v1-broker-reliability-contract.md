# ZoneTrading V1.0 — Multi-Broker Reliability & MT5/OHLC Isolation Contract (Gate 0)

> **Status:** Draft for Gate 0 Review (`feat/v1-broker-reliability`, branched from `main` at `5a532b5` after merging PR #33)
> **Owner:** Lead Orchestrator (Coordinator)
> **Scope:** Hardening Sector 3 (Multi-Broker Reliability: Binance/DNSE + Proposal-to-ExecutionRouter wiring) and Sector 2 (MT5 per-terminal lock isolation + Unified `OhlcMerger` pipeline in `BE/market_data/`).

---

## 0. Global Invariants & Constraints (Mandatory for All Workers)

1. **Zero Heavy Dependencies:** Python stdlib + existing FastAPI/Pydantic only (no `ccxt`, `pandas`, `numpy`).
2. **Backward Compatibility & Fallback (`ZONETRADING_SDK_ENABLED=0`):**
   - When `ZONETRADING_SDK_ENABLED=0`, `agent_routes.get_proposal_executor()` falls back to `None` (no auto-execution), and `BE/market_data/` skips `OhlcMerger` normalization transparently without breaking any legacy route or test.
3. **100% Mock / Isolated Tests:** Zero live calls to Binance, DNSE, or MT5; zero `.env` or secret commits; zero secret leaks in logs/error messages.
4. **Disjoint File Ownership:** Each Wave 1 worker edits ONLY its assigned files below.

---

## 1. Worker 1 Contract: `binance-dnse-connectors`

### 1.1 Exclusive Write Scope
- `core/zonetrading_sdk/connectors/binance.py`
- `core/zonetrading_sdk/connectors/vn_stock.py`
- `core/zonetrading_sdk/vault/preflight.py` (canonical module in repo; add thin re-export `core/zonetrading_sdk/vault/permissions.py` so both `vault.preflight` and `vault.permissions` imports work cleanly)
- `core/zonetrading_sdk/tests/test_binance_dnse_connectors.py` (new dedicated reliability test suite; existing `test_binance_dnse_fixes.py` stays green)

### 1.2 Delta vs Current Code
- **Binance Auto Time-Sync (`preflight.py` + `binance.py`):**
  - `verify_binance_key_permissions()` already retries once on `-1021` via `/api/v3/time`; harden it to:
    1. Support optional proactive pre-sync (`pre_sync: bool = False`) and cached offset sharing across calls for the same base URL.
    2. Support both Spot (`/api/v3/time`) and Futures (`/fapi/v1/time`) time endpoints cleanly.
    3. Keep strict `WithdrawPermissionForbiddenError` (`403 WITHDRAW_PERMISSION_FORBIDDEN`) enforcement and secret redaction.
  - `BinanceConnector`:
    1. Ensure `sync_time()` uses `/fapi/v1/time` for Futures and `/api/v3/time` for Spot, automatically retries **at most once** on `-1021` (even when `recvWindow` drift > 5s on Windows), and updates `_time_offset_ms` thread-safely.
    2. Never retry `POST /order` blindly on ambiguous network timeout (keeps `OrderUnknownError` / `clientOrderId` idempotency safety).
- **DNSE LightSpeed OpenAPI (`vn_stock.py`):**
  - Add `VN_DNSE_LIGHTSPEED_URL = "https://openapi.dnse.com.vn"` alongside legacy `VN_DNSE_BASE_URL`.
  - Update `build_dnse_lightspeed_headers(...)` to emit **both** standard DNSE LightSpeed headers:
    - `X-API-Key: <api_key>`
    - `Date: <RFC1123 UTC>`
    - `Authorization: Signature keyId="<api_key>",algorithm="hmac-sha256",headers="(request-target) date",signature="<base64>"`
    - (Keep `X-Signature` header alias for backward compatibility with existing tests unless explicitly disabled.)
  - Add `list_accounts()` (`GET /accounts`) and harden `get_account_snapshot()` + `get_positions()` parsers to handle real DNSE LightSpeed response shapes (`accounts[]` / `subAccounts[]`, `cashBalance` / `availableCash` / `netAssetValue` / `totalAsset`, `securities[]` / `deals[]` / `openQuantity` / `avgPrice` / `costPrice` / `marketPrice`) while preserving 100% compatibility with existing Entrade/SSI shapes.

---

## 2. Worker 2 Contract: `mt5-ohlc-isolation`

### 2.1 Exclusive Write Scope
- `core/BE/mt5_instances.py`
- `core/BE/market_data/ohlc_bridge.py` (new shared helper bridging `zonetrading_sdk.ohlc.OhlcMerger` with `ZONETRADING_SDK_ENABLED=0` fallback)
- `core/BE/market_data/binance_provider.py`, `core/BE/market_data/vn_provider.py`, `core/BE/market_data/mt5_provider.py` (minimal surgical hook into `ohlc_bridge` for candle normalization, deduplication, and gap-free backfill merge)
- `core/BE/test_mt5_ohlc_isolation.py` (new unit/concurrency test suite)

### 2.2 Delta vs Current Code
- **Per-Terminal / Per-Account Lock Isolation (`core/BE/mt5_instances.py`):**
  - Introduce `TerminalLockRegistry` (thread-safe map `instance_id -> PriorityLock`), exposed via `get_terminal_lock(instance_id: str) -> PriorityLock` and `release_terminal_lock(instance_id: str)`.
  - Ensure every registered MT5 instance (`InstanceTradeTarget` / `InstanceMarketDataProvider` / `RemoteMt5`) acquires **only its own per-terminal `PriorityLock`** (never a shared global lock across different terminals).
  - Prove via concurrency test: holding terminal A's lock (simulating a hung/slow MT5 terminal) does **not** block terminal B or Binance/VN-Stock market data calls (< 50ms latency).
- **Unified `OhlcMerger` Pipeline (`core/BE/market_data/`):**
  - Create `BE/market_data/ohlc_bridge.py` exposing `normalize_candles(candles, *, source, timeframe)` and `merge_backfill_candles(existing, incoming, *, source, timeframe)` backed by `zonetrading_sdk.ohlc.OhlcMerger`.
  - Guarantees:
    1. Canonical UTC epoch seconds (`time`), sorted ascending, deduplicated on identical timestamps (incoming/closed bar wins cleanly).
    2. Zero gaps after reconnect backfill (`detect_gaps` helper exposed for diagnostics).
    3. Graceful fallback when `ZONETRADING_SDK_ENABLED=0` (passes candles through unchanged).

---

## 3. Worker 3 Contract: `proposal-execution-wiring`

### 3.1 Exclusive Write Scope
- `core/zonetrading_sdk/execution/router.py`
- `core/BE/agent_routes.py`
- `core/BE/test_agent_routes.py` (add dedicated Proposal → ExecutionRouter integration tests; keep all existing tests green)

### 3.2 Delta vs Current Code
- **Defense-in-Depth Proposal Guards (`execution/router.py` — `make_proposal_executor`):**
  - Before dispatching any order to `ExecutionRouter`:
    1. **Status & Human-Approval Guard:** Verify `proposal` is explicitly human-approved (reject with `403 human_session_required` / `409 proposal_not_approved` if `status != "approved"`, `decidedBy` is missing, or `actorType == "agent"`).
    2. **Expiry Guard:** Reject with `409 proposal_expired` if `expiresAt <= now`.
    3. **Single-Execution / Persistent Idempotency Guard:** Use deterministic `client_order_id = f"prop_{proposal_id}"` (and `f"prop_{proposal_id}_{idx}"` for multi-leg `portfolio_adjustment`) through `ExecutionRouter`'s SQLite `execution_idempotency` table so re-calling the executor on an already-executed proposal NEVER double-sends orders.
    4. **Strict Demo/Live Guard (`TradeModeMismatchError`):** For `live_order` proposals, if `payload.expectedTradeMode` is specified, pass it verbatim (never overwrite with connector's mode!). If `expectedTradeMode` is omitted on a `REAL` connector, require explicit `policy.allow_live_execution == True` AND reject with `TradeModeMismatchError` if `payload.get("tradeMode")` mismatches connector's `trade_mode`.
- **Wired Default Executor (`core/BE/agent_routes.py`):**
  - Update `get_proposal_executor()` + `approve_proposal()`:
    - When `is_sdk_enabled()` is `True` AND an owner-scoped `ExecutionRouter` has registered connectors (from `build_execution_router_for_owner` or DI override), wire `make_proposal_executor(router, owner_id=principal.user_id, default_account_key=...)`.
    - When `ZONETRADING_SDK_ENABLED=0` (fallback) OR when no live connector is explicitly opted-in for a `live_order` proposal, preserve safe non-live default (never accidentally touch live MT5).
    - Ensure `approve_proposal` passes `proposal` state cleanly and records full `order_audit_log` + `agent_audit_log` entries.

---

## 4. Wave 2 — Independent QA & Security Auditor (Read-Only)
- Runs full `core` test suite (`zonetrading_sdk/tests` + `BE/test_*`) AND `web` (`npm run typecheck`, `npm run lint`, `npm test`, `npm run build`).
- Verifies `ZONETRADING_SDK_ENABLED=0` fallback passes without regression.
- Verifies 0 secret leaks, 0 `.env`, 0 heavy deps, 0 live broker calls.
- Reports `0 Blocker` before Coordinator commits per module and opens PR to `main`.
