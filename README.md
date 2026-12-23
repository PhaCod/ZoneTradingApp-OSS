# ZoneTrading (Open-Source Edition)

[![License](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

An open-source, local-first multi-asset trading workstation and quantitative research platform combining:

- **Multi-Pane Charting & Order Flow (`web/`)**: React 19 + TypeScript + HeroUI 3 + Tailwind 4 + Lightweight Charts, drawing tools, Pine-compatible script engine, and multi-broker Paper/Live order tickets.
- **Unified Portfolio & Multi-Broker Vault (`core/BE`, `core/zonetrading_sdk`)**: Local encrypted credential vault (`.ztvault` backup), Binance Spot/Futures, OKX & Bybit (CCXT), Alpaca US Equities, VN-Stock/VN30F (DNSE/SSI), CQG Protobuf WS, IBKR (`ib_async`), and MetaTrader 5.
- **Quantitative & Institutional Runtime (`core/zonetrading_sdk`)**: Deterministic `TestClock`/`LiveClock` Event Bus (`MessageBus`), Same-Code `StrategyBase` & `TradingNode` (Backtest = Paper = Live parity), L2 Orderbook + `LatencyModel` simulator, Strict OMS + SQLite WAL Crash Recovery, Anti-Overfit Walk-Forward/Monte Carlo, Lookahead-Bias Detector, Triple-Barrier Executor, and Continuous Futures Rollover / Margin / FND Guard.
- **AI Chart Assistant & MCP Server (`mcp/zonetrading-mcp`)**: Interactive SSE Strategy Interview, Grounded Trade Q&A, Risk-gated Proposal Inbox, and Model Context Protocol (MCP) server for AI coding/trading agents.

## Repository Layout

| Folder | Description |
| --- | --- |
| `web/` | React 19 + TypeScript frontend (Chart, Portfolio, Strategies, AI Agent Console) |
| `core/BE/` | FastAPI backend API, WebSocket feeds, Local OHLCV Cache, Vault & Auth |
| `core/zonetrading_sdk/` | Python Quant SDK, Broker Connectors, Event-Driven Runtime, OMS & Backtester |
| `mcp/zonetrading-mcp/` | MCP Server (stdio & Streamable HTTP) for external AI agents |
| `scripts/` | Agent verification gate (`agent_verify.py`) and ephemeral E2E sandbox (`agent_sandbox.py`) |

## Quick Start

```bash
# 1. Start Core API (http://127.0.0.1:3000)
cd core
python3 -m venv .venv
source .venv/bin/activate
pip install -r BE/requirements.txt
ZONETRADING_DEFAULT_MT5_ENABLED=false \
ZONETRADING_MARKET_PROVIDERS="binance,binance-futures,vn-stock" \
python -m uvicorn BE.app:app --host 127.0.0.1 --port 3000

# 2. Start Frontend Dev Server (http://localhost:5173/chart)
cd ../web
npm ci
npm run dev
```

## Verification Gate

```bash
python scripts/agent_verify.py --scope sdk,mcp,web --fast --json
```

## License & Disclaimer

Licensed under the [Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE) and [web/THIRD_PARTY_NOTICES.md](web/THIRD_PARTY_NOTICES.md) for third-party attributions.

> **Disclaimer**: ZoneTrading is a non-custodial technical analysis and trading automation toolkit. It is **not** financial or investment advice. Use Paper/Sandbox mode when developing and testing strategies.
