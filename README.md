<p align="center">
  <img src="web/public/branding/zonet-logo.png" width="96" alt="ZoneTrading Logo"/>
</p>

<h1 align="center">ZoneTrading (Open-Source Edition)</h1>

<p align="center">
  <b>Local-First Multi-Asset Trading Workstation, Event-Driven Quant Runtime & AI Trading Assistant</b>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-blue.svg?style=flat" alt="License: Apache-2.0"/></a>
  <img src="https://img.shields.io/badge/Python-3.11%2B-3776AB?style=flat&logo=python&logoColor=white" alt="Python 3.11+"/>
  <img src="https://img.shields.io/badge/Backend-FastAPI-009688?style=flat&logo=fastapi&logoColor=white" alt="FastAPI"/>
  <img src="https://img.shields.io/badge/Frontend-React_19-61DAFB?style=flat&logo=react&logoColor=black" alt="React 19"/>
  <img src="https://img.shields.io/badge/TypeScript-5.x-3178C6?style=flat&logo=typescript&logoColor=white" alt="TypeScript"/>
  <img src="https://img.shields.io/badge/Protocol-MCP-6E40C9?style=flat" alt="MCP Server"/>
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#supported-markets--connectors">Markets & Connectors</a> ·
  <a href="#security-architecture">Security</a> ·
  <a href="guides/quickstart.md">Guides</a> ·
  <a href="#authors--contributors">Contributors & Hiring</a>
</p>

---

**ZoneTrading** is a local-first, non-custodial trading workstation and quantitative systems platform built for traders, quant researchers, and AI agent developers. It combines a multi-pane charting & Pine-compatible script frontend, an institutional event-driven Python runtime (**100% Backtest = Paper = Live parity**), multi-broker execution connectors, and a risk-gated AI Chart Assistant + MCP server.

## Key Capabilities

- **Multi-Pane Charting & Order Flow (`web/`)**: React 19 + TypeScript + HeroUI 3 + Tailwind 4 + Lightweight Charts, drawing tools, Pine-compatible v6 script engine with AST sandbox, and direct multi-broker Paper/Live chart order tickets.
- **Unified Portfolio & Pro UX (`/portfolio`)**: Real vs Paper NAV equity & drawdown curves, per-position Quick Close (`50%` / `100%`, `reduceOnly=true`), Liquidation Proximity & Broker Ping alerts, formula-safe CSV export, and `.ztvault` encrypted backup/restore.
- **Strategy Registry & Quant Lab (`/strategies`)**: One-click Backtest, Walk-Forward / Monte Carlo anti-overfit diagnostics, Lookahead-Bias detector, version Promote/Rollback lifecycle, isolated `AlgoRuntime` worker controls, and side-by-side strategy comparison.
- **Institutional Event-Driven Runtime (`core/zonetrading_sdk`)**: Deterministic `TestClock`/`LiveClock` + typed `MessageBus` + `ActorBase`, same-code `StrategyBase`/`TradingNode` parity, L2 Orderbook & `LatencyModel` simulator, Strict OMS + SQLite WAL Crash Recovery, TWAP/VWAP/Iceberg slicing, Triple-Barrier exits, Alpha-Insight scoring, and Continuous Futures Rollover / Margin / FND Guard.
- **AI Chart Assistant & MCP Server (`/agent-console`, `mcp/zonetrading-mcp`)**: Interactive SSE Strategy Interview (`event: question` clarification cards), Grounded Trade Q&A, 1-click `StrategySpec → Pine v6` compilation, Proposal Inbox with Chart Preview, and stdio / Streamable HTTP MCP server for Claude Desktop, Cursor, and Codex.

---

## Architecture

```mermaid
flowchart LR
  subgraph UI["Web Workstation (React 19 + HeroUI 3)"]
    Chart["/chart\nMulti-Pane + Pine v6\n+ Quick Order"]
    Port["/portfolio\nNAV Curve + Holdings\n+ .ztvault"]
    Strat["/strategies\nBacktest + Compare\n+ AlgoRuntime"]
    AI["/agent-console\nPro AI Chatbox\n+ Proposal Inbox"]
  end

  subgraph Core["FastAPI Core (core/BE)"]
    API["REST + WS Gateway\n(HttpOnly Cookie + 15s WS Ticket)"]
    Vault["Local Encrypted Vault\n(0o600 / NTFS ACL / .ztvault)"]
    Cache["Local OHLCV Cache\n(SQLite WAL < 20ms)"]
    Runtime["Isolated AlgoRuntime\n& Kill Switch (< 10ms)"]
  end

  subgraph SDK["Quant SDK (core/zonetrading_sdk)"]
    Bus["TestClock / LiveClock\nMessageBus / StrategyBase"]
    Sim["L2 Orderbook + LatencyModel\n+ Anti-Overfit / Lookahead"]
    OMS["Strict OMS + EventStore\n+ Reconciler + ExecutionRouter"]
    Deriv["ContractMaster + Rollover\n+ Margin / FND Guard"]
  end

  subgraph External["Brokers, Feeds & AI Agents"]
    Brokers["Binance · OKX · Bybit · Alpaca\nDNSE/SSI (VN-Stock & VN30F)\nCQG (MXV) · IBKR · MT5"]
    MCP["MCP Server\n(Claude · Cursor · Codex)"]
  end

  UI <--> API
  API <--> Vault
  API <--> Cache
  API <--> Runtime
  Runtime <--> OMS
  Bus <--> Sim
  Bus <--> OMS
  OMS <--> Deriv
  OMS <--> Brokers
  MCP <--> API
```

---

## Supported Markets & Connectors

| Asset Class | Brokers / Providers | Highlights |
| --- | --- | --- |
| **Crypto Spot & Perp Futures** | **Binance**, **OKX**, **Bybit** (`ccxt`) | Keyless live public feeds (`@bookTicker` WS + OHLCV cache), Spot & Futures execution |
| **US Equities & ETFs** | **Alpaca** (Paper & Live) | Pure-stdlib REST, fractional shares, `last_close` fallback, 0 symbol collision (`alpaca:stock:VNM` vs `dnse:stock:VNM`) |
| **Vietnam Equities** | **DNSE LightSpeed**, **SSI FastConnect** | VND normalization, T+2.5 locked shares tracking, 0.1% sell tax modeling |
| **Vietnam Index Futures (`VN30F`)** | **DNSE / SSI Derivatives** | `ContractMaster` (`VN30F1!`), HNX ATO/lunch/ATC calendar, ±7% daily price-limit guard |
| **Global & MXV Commodities** | **CQG WebAPI** (Protobuf WS) | Pure-stdlib Protobuf framing for `GC`, `CL`, `ZS`, `ZC`, FND delivery risk guard |
| **Global Futures & Equities** | **Interactive Brokers (IBKR)** + **Databento** | Lazy `ib_async` connector, CME/COMEX/NYMEX/ICE, optional historical futures loader |
| **Forex / Gold / CFD** | **MetaTrader 5 (MT5)** | Windows native bridge + safe non-Windows stub on macOS/Linux |
| **Paper / Sandbox** | **Built-in `PaperEngine`** | Default zero-API-key mode with L2 depth walking, `LatencyModel`, Maker/Taker fees |

---

## Quick Start

### Option 1: Docker Compose (1 Command)

```bash
cp .env.example .env
docker compose up --build
# Open http://127.0.0.1:3000/chart
```

### Option 2: Local Quickstart Script (macOS / Linux / Windows)

```bash
# macOS / Linux
bash scripts/quickstart.sh
# or via Makefile:
make dev
```

```powershell
# Windows PowerShell
.\scripts\quickstart.ps1
```

### Option 3: Manual Dev Mode (Hot Reload)

```bash
# 1. Start FastAPI Core (http://127.0.0.1:3000)
cd core
python3 -m venv .venv && source .venv/bin/activate
pip install -r BE/requirements.txt
ZONETRADING_DEFAULT_MT5_ENABLED=false \
ZONETRADING_MARKET_PROVIDERS="binance,binance-futures,vn-stock" \
python -m uvicorn BE.app:app --host 127.0.0.1 --port 3000

# 2. Start Vite Frontend (http://localhost:5173/chart)
cd ../web
npm ci && npm run dev
```

More setup details: [guides/quickstart.md](guides/quickstart.md) · [guides/brokers-and-vault.md](guides/brokers-and-vault.md) · [guides/ai-agent-and-mcp.md](guides/ai-agent-and-mcp.md).

---

## Security Architecture

ZoneTrading is engineered around **Local-First, Non-Custodial, Defense-in-Depth** principles:

- **Encrypted Local Vault**: Broker keys & MT5 passwords stay local (`0o600` / NTFS ACL), RAM-zeroized on shutdown, redacted across all logs/errors, and backed up via passphrase-encrypted PBKDF2+AEAD `.ztvault` archives.
- **Browser & WS Hardening**: In-memory JWT sessions + `HttpOnly; SameSite=Lax` cookies (`0` tokens in `localStorage`), single-use 15s WebSocket tickets (`POST /api/auth/ws-ticket`), and strict `Origin` CSRF checks.
- **Human JWT vs Agent PAT Separation**: Autonomous execution defaults to `APPROVAL_REQUIRED` (OFF). Kill Switch (`< 10ms` SQLite WAL persistent, HTTP `423`), Emergency Flatten, and Live controls strictly require Human JWT (`403 human_session_required` for Agent PATs).
- **Protective Exit Invariant**: `reduce_only=True` closing orders (Triple-Barrier TP/SL, Quick Close, Emergency Flatten) are always permitted even when Kill Switch or News Blackout is active.
- **Sandboxed Execution**: Isolated `AlgoRuntime` worker with strict module allowlist (blocks arbitrary imports), Pine AST prototype-pollution guard, and XSS-safe Markdown rendering.

---

## Verification & Quality Gates

```bash
# Run unified verification gate (SDK + MCP + Web lint/typecheck/architecture/license)
make verify
# or:
python scripts/agent_verify.py --scope sdk,mcp,web --fast --json
```

---

## Authors & Contributors

Built and contributed by **MinhNhat (HCMUT)** and **TrungPhat (HCMUT)**.

> **Hiring / Open to Opportunities**: If you are recruiting for **Quant Systems, Trading Infrastructure, Fullstack (Python/FastAPI + React/TypeScript), or Applied AI / Agent Engineering** roles, feel free to contact us directly:

| Contributor | Affiliation | GitHub | LinkedIn | Email | Phone (VN) |
| --- | --- | --- | --- | --- | --- |
| **TrungPhat** | HCMUT | [github.com/PhaCod](https://github.com/PhaCod) | [LinkedIn](https://www.linkedin.com/in/ph%C3%A1t-%C4%91%E1%BA%B7ng-0a1489316/) | `dangtrungphat248@gmail.com` | `0907022677` (`+84 907 022 677`) |
| **MinhNhat** | HCMUT | [github.com/MinzNhat](https://github.com/MinzNhat) | [LinkedIn](https://www.linkedin.com/in/nhat2004cv/) | `nhat.dang2004.cv@gmail.com` | `0862447009` (`+84 862 447 009`) |

See [AUTHORS.md](AUTHORS.md) and [CONTRIBUTING.md](CONTRIBUTING.md) for more details.

## License & Disclaimer

Licensed under the [Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE) and [web/THIRD_PARTY_NOTICES.md](web/THIRD_PARTY_NOTICES.md) for third-party attributions.

> **Disclaimer**: ZoneTrading is a non-custodial technical analysis, backtesting, and trading automation toolkit. It is **not** financial, investment, tax, or legal advice. Always test strategies thoroughly in Paper/Sandbox mode.
