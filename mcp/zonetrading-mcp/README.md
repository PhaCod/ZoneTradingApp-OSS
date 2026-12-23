# ZoneTradingApp MCP Server (`zonetrading-mcp`)

Zero-dependency Model Context Protocol (MCP) JSON-RPC 2.0 server over `stdio` for connecting **Codex**, **Claude Code**, and **Claude Desktop** to a local or remote `ZoneTradingApp` backend (`/api/agent/*`).

- **Zero `npm install` required:** pure Node ESM (`node >= 20`, verified on Node `v24`).
- **Dual stdio framing:** automatically supports both newline-delimited JSON and `Content-Length` framed JSON-RPC 2.0.
- **Secret-safe error handling:** formats `401` auth, `403` scope, and `422` Risk Gate violations into actionable messages while redacting bearer tokens and secret patterns.
- **Human-in-the-loop safety:** live orders and portfolio adjustments are submitted as `pending` proposals and require explicit human approval in ZoneTradingApp.

## Quick Start

1. Start your ZoneTradingApp backend (default `http://127.0.0.1:3000`).
2. In ZoneTradingApp, open **Settings -> AI Agents** and generate a scoped Agent Token (`zt_pat_...`).
3. Run the MCP server directly with Node (no install or build step):

```bash
ZONETRADING_API_URL="http://127.0.0.1:3000" \
ZONETRADING_AGENT_TOKEN="zt_pat_REPLACE_WITH_YOUR_TOKEN" \
node mcp/zonetrading-mcp/src/index.mjs
```

## Environment Variables

| Variable | Required | Default | Description |
| --- | :-: | --- | --- |
| `ZONETRADING_AGENT_TOKEN` | Yes | — | Scoped Personal Access Token (`zt_pat_<tokenId>_<secret>`) created in ZoneTradingApp Settings -> AI Agents. |
| `ZONETRADING_API_URL` | No | `http://127.0.0.1:3000` | Base URL of the ZoneTradingApp FastAPI backend. |

## Client Configuration

Ready-to-paste templates are provided in [`configs/`](./configs/):

- **Codex (`~/.codex/config.toml`)**: [`configs/codex.config.toml`](./configs/codex.config.toml)
- **Claude Desktop (`claude_desktop_config.json`)**: [`configs/claude-desktop.json`](./configs/claude-desktop.json)
- **Claude Code (`.mcp.json`)**: [`configs/claude-code.mcp.json`](./configs/claude-code.mcp.json)

Replace `zt_pat_REPLACE_WITH_YOUR_TOKEN` with your scoped token (and adjust the path to `mcp/zonetrading-mcp/src/index.mjs` if running outside the repository root).

## Exposed MCP Tools (15)

| # | Tool Name | Required Scope | Backend Endpoint |
| :-: | --- | --- | --- |
| 1 | `whoami` | *(any valid token)* | `GET /api/agent/whoami` |
| 2 | `get_candles` | `read:market` | `GET /api/agent/candles` |
| 3 | `get_verified_market_facts` | `read:market` | `POST /api/agent/market-facts` |
| 4 | `validate_pine` | `run:backtest` | `POST /api/agent/pine/validate` |
| 5 | `run_backtest` | `run:backtest` | `POST /api/agent/backtest` |
| 6 | `save_strategy_to_workspace` | `write:workspace` | `POST /api/agent/workspace/strategies` |
| 7 | `place_paper_order` | `trade:paper` | `POST /api/agent/paper/orders` |
| 8 | `get_portfolio_summary` | `read:portfolio` | `GET /api/agent/portfolio/summary` |
| 9 | `propose_portfolio_adjustment` | `propose:live` | `POST /api/agent/proposals` (`kind: "portfolio_adjustment"`) |
| 10 | `propose_live_order` | `propose:live` | `POST /api/agent/proposals` (`kind: "live_order"`) |
| 11 | `get_proposal_status` | `read:portfolio` or `propose:live` | `GET /api/agent/proposals/{proposalId}` |
| 12 | `run_walk_forward` | `run:backtest` | `POST /api/agent/quant/walk-forward` |
| 13 | `run_monte_carlo` | `run:backtest` | `POST /api/agent/quant/monte-carlo` |
| 14 | `run_param_sweep` | `run:backtest` | `POST /api/agent/quant/param-sweep` |
| 15 | `get_portfolio_history` | `read:portfolio` | `GET /api/agent/portfolio/history` |

## Running Tests

```bash
cd mcp/zonetrading-mcp
node --test tests/mcp-e2e.test.mjs
```
