# Brokers, Multi-Market Connectors & Encrypted Vault Guide

ZoneTrading uses a **local-first, non-custodial** credential model. Broker API keys are encrypted locally and never leave your machine.

## 1. Supported Connectors

| Provider | Canonical Prefix | Notes |
| --- | --- | --- |
| **Binance** | `binance:spot:*`, `binance-futures:perp:*` | Keyless public market data; Testnet & Live execution |
| **OKX / Bybit (CCXT)** | `okx:spot:*`, `bybit:spot:*` | Keyless public candles into Local OHLCV Cache |
| **Alpaca** | `alpaca:stock:*` | Free Paper (`paper-api.alpaca.markets`) & Live US Equities/ETFs |
| **DNSE / SSI (VN)** | `dnse:stock:*`, `dnse:vn_derivatives:*` | VN equities (T+2.5) & VN30F futures (ATO/ATC/±7% limits) |
| **CQG (MXV / Global)** | `cqg:futures:*` | Binary Protobuf WS for MXV & CME/COMEX/NYMEX/CBOT |
| **IBKR** | `ibkr:futures:*`, `ibkr:stock:*` | Optional `ib_async` client for global Futures & Equities |
| **MetaTrader 5** | `mt5:cfd:*` | Native Windows MT5 terminal bridge |

## 2. Connecting a Broker via `/portfolio`

1. Open **http://127.0.0.1:3000/portfolio** and unlock your **Local Vault**.
2. Click **Add Connection** to open the `AddConnectionWizard`.
3. Choose your broker (e.g. **Alpaca Paper**, **Binance Testnet**, **OKX**, **Bybit**, **DNSE**) and enter your API Key / Secret.
4. Use **Testnet / Paper** endpoints first. Live execution always requires explicit opt-in and a Human JWT session.

## 3. Encrypted `.ztvault` Backup & Restore

- In the **Vault Status Bar** on `/portfolio`, click **Export `.ztvault`** and provide a strong passphrase (`>= 8` characters).
- The backend exports a PBKDF2 + AEAD encrypted `.ztvault` file — zero plaintext secrets are ever written to `localStorage` or logs.
- To restore on a new machine, click **Import `.ztvault`** and provide the file and passphrase.
