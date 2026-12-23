# AGENTS.md — ZoneTradingApp Engineering & Agent Contract

This file defines repository boundaries, verification gates, and non-negotiable safety, licensing, and git hygiene invariants for coding agents operating on `ZoneTradingApp`.

## 1. Module Boundaries

| Path | Ownership & Responsibility |
|---|---|
| `core/BE/` | FastAPI backend (`BE.app`), auth/access control (`access_control.py`, `agent_auth.py`), market data routes/registry (`market_data/`), paper/live trading, internal AI agent (`internal_agent/`), strategy store, vaults/connections, and backend tests (`BE/test_*.py`). |
| `core/zonetrading_sdk/` | Broker-agnostic execution & quant SDK: canonical models (`InstrumentId`, `InstrumentRegistry`), `BrokerConnector` protocol (`connectors/`), unified `ExecutionRouter` & `AutonomousExecutionGuard` (`execution/`), key permission preflight (`vault/preflight.py`), OHLC merger/storage, PiT fundamentals (`equities/`), factor diagnostics (`quant/`), event feed & blackout (`events_feed/`), and SDK contract tests (`zonetrading_sdk/tests/`). |
| `web/src/` | React 19 + TypeScript frontend. All UI controls MUST come from `web/src/shared/ui/index.ts` (HeroUI 3 + Tailwind 4). `src/shared/` MUST NEVER import from `src/features/`. `src/features/pine/headless/dist/cli.mjs` is the compiled headless Pine v6 CLI. |
| `mcp/zonetrading-mcp/` | Zero-dependency Node.js MCP stdio/HTTP server bridging agent clients to `BE/agent_routes.py` (`tests/*.test.mjs`). |
| `scripts/` | Developer & agent tooling: `agent_verify.py` (verification gate), `agent_sandbox.py` (ephemeral E2E sandbox), `export-copyright-source.sh`. |

## 2. Verification & Sandbox Commands

Use `core/.venv/bin/python` (Python 3.11) and Node v22 (`PATH="$HOME/.local/bin:$PATH"` on macOS).

```bash
# Unified Verification Gate (targeted or full)
core/.venv/bin/python scripts/agent_verify.py --scope sdk,mcp --json
core/.venv/bin/python scripts/agent_verify.py --scope all --json

# Ephemeral E2E Sandbox (zero writes to repo SQLite files, binds 127.0.0.1:0)
core/.venv/bin/python scripts/agent_sandbox.py --check-only
core/.venv/bin/python scripts/agent_sandbox.py --mock-exchange --port 0

# Internal Agent Safety & Grounding Eval Harness
cd core && .venv/bin/python -m BE.internal_agent.eval_harness --json

# Direct Component Suites
cd core && .venv/bin/python -m unittest discover -s zonetrading_sdk/tests -p "test_*.py"
cd core && .venv/bin/python -m unittest discover -s BE -p "test_*.py"
PATH="$HOME/.local/bin:$PATH" npm --prefix mcp/zonetrading-mcp test
PATH="$HOME/.local/bin:$PATH" npm --prefix web run test        # architecture.test.ts + license-compliance.test.ts
PATH="$HOME/.local/bin:$PATH" npm --prefix web run test:terminal
PATH="$HOME/.local/bin:$PATH" npm --prefix web run typecheck
PATH="$HOME/.local/bin:$PATH" npm --prefix web run lint
PATH="$HOME/.local/bin:$PATH" npm --prefix web run build       # verify only; never stage web/dist/
```

### macOS & Baseline Notes
- Native `MetaTrader5` only runs on Windows; on macOS/Linux tests and `agent_sandbox.py` use the `MetaTrader5` constant stub with `ZONETRADING_DEFAULT_MT5_ENABLED=0` and `ZONETRADING_MT5_AUTO_CONNECT=0`.
- `scripts/agent_verify.py` enforces a per-step `--timeout` (default `180s`) and supports `--be-pattern` so a stalled baseline suite (e.g., if `BE/test_access_control.py` or a socket test blocks) never hangs an agent run indefinitely.
- Never run `agent_sandbox.py` or backend servers against `core/BE/opencharts-users.sqlite3` or `core/BE/zonetrading-trades.sqlite3` during automated checks; always isolate DBs in a `TemporaryDirectory`.

## 3. Contract Documentation (`docs/`)

Read the relevant contract before modifying interfaces:
- `docs/project-overview.md` — System architecture and component overview
- `docs/agent-integration-contract.md` — Agent PAT scopes, proposals, MCP & internal agent protocol
- `docs/quant-investment-sdk-contract.md` — Canonical `InstrumentId`, `BrokerConnector`, `ExecutionRouter`, portfolio & quant contracts
- `docs/v1-ai-chart-experience-contract.md` — Grounded facts, Pine validation, StrategySpec & trade Q&A
- `docs/v1-broker-reliability-contract.md` — Rate limiter, circuit breaker, key preflight & idempotency
- `docs/COPYRIGHT_FILING_CHECKLIST.md` — Proprietary IP & copyright export checklist

## 4. Non-Negotiable Safety, UI, License & Git Invariants

1. **Real-Money Execution Safety**:
   - Default autonomy mode MUST remain `APPROVAL_REQUIRED` (`DEFAULT_AUTONOMY_MODE` in `core/BE/agent_risk.py` & `core/zonetrading_sdk/execution/autonomous.py`) with `allow_live_execution=False`.
   - **Human JWT only** (`_require_human_principal` returning `403 human_session_required` to Agent PATs) for Kill Switch (`POST /api/execution/kill-switch`), Autonomy (`PUT /api/execution/autonomy`), Circuit Breaker reset (`POST /api/execution/circuit-breaker/reset`), Vault & Connections (`/api/vault/*`, `/api/connections*`), and Emergency Flatten.
   - `reduce_only=True` orders MUST ALWAYS remain allowed even when Kill Switch, Circuit Breaker, or entry Risk Gates are active.
   - Zero live orders in automated tests: always use `PaperConnector`, Testnet, or `MockExchangeHarness` (`127.0.0.1`).
   - API keys with withdrawal permissions MUST fail preflight with `WITHDRAW_PERMISSION_FORBIDDEN` (`403`).
   - Ambiguous bare symbols across multiple providers (e.g., `VNM` across `dnse:stock:VNM` and `alpaca:stock:VNM`) MUST raise `AmbiguousInstrumentError` (`409`).
   - Never log, return, or persist plaintext secrets, API keys/secrets, passphrases, or `zt_pat_*` tokens.

2. **Frontend UI Invariants (`web/tests/architecture.test.ts`)**:
   - 100% HeroUI shared components imported from `web/src/shared/ui/index.ts`.
   - Zero raw HTML `<button>`, `<input>`, `<select>`, or `<textarea>` elements in `web/src/`.
   - Zero direct `@heroui/*` imports outside `web/src/shared/ui/`.
   - `web/src/shared/i18n/locales/en.ts` and `vi.ts` MUST expose identical keys.

3. **Commercial License Compliance (`web/tests/license-compliance.test.ts`)**:
   - Proprietary (*All Rights Reserved* per `LICENSE` and `EULA.md`).
   - New third-party dependencies must be MIT, Apache-2.0, or BSD (alongside existing documented `SIL OFL-1.1` font and file-level `MPL-2.0` notices in `LICENSE` & `web/THIRD_PARTY_NOTICES.md`); zero `CC BY-NC-SA`, `GPL-3.0`, or `AGPL-3.0`.

4. **Git Hygiene**:
   - **NEVER** stage or commit `web/dist/` or `core/BE/vendor/openmobius/knowledge_base/schools.json`.
   - Keep `1 Issue = 1 Branch = 1 PR` with clean diffs scoped to owned files.
