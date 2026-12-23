# Quickstart Guide

Get **ZoneTrading** running locally in under 2 minutes — **zero broker API keys required** to start charting, backtesting, and Paper trading.

## 1. Prerequisites

- **Docker option**: Docker Desktop / Docker Engine with `docker compose`
- **Local option**: Python `3.11+` and Node.js `22+`

## 2. Run with Docker Compose (Fastest)

```bash
cp .env.example .env
docker compose up --build
```

Open **http://127.0.0.1:3000/chart**. Persistent SQLite databases and the Local OHLCV Cache are stored in the `zonetrading_data` Docker volume.

## 3. Run Locally with One Command

```bash
# macOS / Linux
bash scripts/quickstart.sh
```

```powershell
# Windows PowerShell
.\scripts\quickstart.ps1
```

The script creates `core/.venv`, installs backend & frontend dependencies, builds `web/dist` if missing, and launches FastAPI at `http://127.0.0.1:3000/chart` with public market feeds (`binance,binance-futures,vn-stock`) enabled.

## 4. Paper Mode Walkthrough (No API Keys)

1. Open **http://127.0.0.1:3000/chart** and select a public symbol such as `binance:BTCUSDT` or `vn-stock:HPG`.
2. Open the **Order Ticket** — it defaults to **`Paper (Virtual)`** so you can place, modify, and close simulated orders using live public quotes.
3. Visit **`/strategies`** to run Backtests, Walk-Forward, and Lookahead-Bias checks.
4. Visit **`/portfolio`** to inspect your Paper NAV equity curve and holdings.
