# Changelog

All notable changes to **ZoneTrading (Open-Source Edition)** are documented in this file.

## [v1.5.0] - 2026-12-23 — Open-Source Initial Release (Apache-2.0)

### Highlights
- **Apache-2.0 Open-Source Packaging**: Added multi-stage `Dockerfile`, `docker-compose.yml`, `.env.example`, `scripts/quickstart.sh` / `quickstart.ps1`, `Makefile`, `guides/`, and GitHub Actions CI.
- **Unified Persistent Top Shell & Multi-Broker Chart UX**:
  - Flicker-free `AppShell` navigation across `/chart`, `/portfolio`, `/strategies`, and `/agent-console` with one-shot boot loader.
  - Direct multi-broker Paper & Live order placement from `/chart` via `MarketDataRegistry` and `ExecutionRouter`.
- **Pro Portfolio, Strategies & AI Chatbox UX**:
  - Portfolio: REAL vs PAPER NAV equity & drawdown curves, per-position Quick Close (`50%`/`100%` with `reduceOnly=true`), Liquidation Proximity & Broker Ping alerts, `.ztvault` Export/Import UI, and formula-safe CSV export.
  - Strategies: 1-Click Backtest / Walk-Forward / Monte Carlo / Lookahead-Bias Runner, Version Promote/Rollback/Clone, live `AlgoRuntime` worker controls, and side-by-side strategy compare.
  - AI Chatbox: Interactive SSE `event: question` Clarification Cards (`toolCallId`), XSS-safe Markdown with Copy/Apply/Save Pine actions, 1-click `StrategySpec → Pine v6` compiler, starter prompt chips, and active Context/Model pill.
- **Multi-Exchange Connectors & Resilience**:
  - Canonical 3-part `InstrumentId` (`{provider}:{market}:{symbol}`) with zero cross-market collisions (`dnse:stock:VNM` vs `alpaca:stock:VNM`).
  - Binance (Spot/Futures + `@bookTicker` WS), OKX & Bybit (CCXT), Alpaca US Equities, VN-Stock & VN30F (DNSE/SSI), MXV/Global Commodities (CQG Protobuf WS), Interactive Brokers (`ib_async`), Databento historical loader, and MT5.
- **Event-Driven Quant Runtime & OMS (V2.0 Core)**:
  - Deterministic `TestClock`/`LiveClock`, typed `MessageBus`, `ActorBase`, Same-Code `StrategyBase`/`TradingNode` (`0.0` Backtest–Paper parity diff).
  - Opt-in L2 Orderbook depth-walking simulator, `LatencyModel`, Maker/Taker + VN-Stock 0.1% sell tax.
  - Strict `OrderStateMachine` (OMS), SQLite WAL `ExecutionEventStore` crash recovery, and `ExecutionReconciler`.
  - Continuous Futures Rollover (Panama/Ratio), `contract_multiplier` Margin/MTM accounting, and Pre-FND physical-delivery Risk Guard.
- **Defense-in-Depth Security**:
  - Local Encrypted Vault (`0o600`/NTFS ACL, `.ztvault` PBKDF2+AEAD), HttpOnly cookies + 15s single-use WS tickets, Human-JWT Kill Switch (`< 10ms`), isolated `AlgoRuntime` worker with module allowlist, and Pine AST sandbox.
