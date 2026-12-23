# ZoneTrading Core

All guests and newly registered accounts start with a persistent paper account.
Quotes come from the market bridge; paper orders, pending entries, SL/TP,
partial targets, break-even triggers and history are stored in the account DB.
The paper monitor processes observed quotes even while the browser is closed.
Paper execution currently uses zero fees and no margin reservation.

Live access is granted only by a local backend operator, for an exact email:

```powershell
cd W:\ZoneTradingCore
npm run add -- person@gmail.com
npm run access
npm run revoke -- person@gmail.com
```

Granting permission does not switch an account to live. The permitted user must
select Live in the profile menu; revoking permission immediately routes subsequent
requests back to paper. Domains and wildcards are rejected. There is no HTTP
endpoint for granting permissions. These commands use `OPENCHARTS_USERS_DB` when
set, so run them with the same DB configuration as the server.

The `/api/trading/session`, `/state`, `/trade` and `/history` routes use the current
authenticated account or opaque guest cookie. Legacy `/api/mt5` account and order
routes forward to the same paper/live gate, preserving the old frontend without
exposing the broker account to unapproved users. Market data remains public.

Small FastAPI backend that reads live market data from a running MetaTrader 5 terminal through the official `MetaTrader5` Python package.

## Run

From the repository root in PowerShell:

```powershell
$py = "$env:LOCALAPPDATA\Programs\Python\Python312\python.exe"
& $py -m pip install -r BE/requirements.txt
& $py -m uvicorn BE.app:app --host 127.0.0.1 --port 3000
```

The default terminal is `C:\Program Files\MetaTrader 5\terminal64.exe`. Override it when needed:

```powershell
$env:MT5_PATH = 'F:\Meta Trader 5 - 2\terminal64.exe'
$env:MT5_SYMBOL = 'XAUUSD'
```

Endpoints:

- `GET /api/mt5/health`
- `GET /api/mt5/account` (includes broker company and a favicon URL for recognized brokers)
- `GET /api/mt5/tick/XAUUSD`
- `GET /api/mt5/candles/XAUUSD?timeframe=1m&limit=100`
- `GET /api/market/forex-factory?from=<UTC epoch-ms>&to=<exclusive UTC epoch-ms>` (up to 93 days). Returns `{events, warning?}`; a partial upstream failure keeps available events and reports missing weeks. Requests without bounds retain the current-week array response. Weekly calendars are cached and shared across users. Forex Factory can reject calendar page requests with HTTP 403; the API reports this instead of caching an empty calendar. Restart the backend after updating this endpoint.
- `GET /api/mt5/replay-ticks/XAUUSD?from=<epoch-ms>&to=<epoch-ms>` (up to one minute, exclusive end)
- `GET /api/mt5/replay-tick/XAUUSD?at=<epoch-ms>&direction=1&start=<epoch-ms>&end=<epoch-ms>` (next/previous historical tick; optional `sequence` disambiguates ticks at the same millisecond)

Replay's **Step** selector is independent of the chart timeframe. **Chart TF**
keeps bar stepping; Tick, subsecond, second, and minute steps use broker tick
history. Charts reconstruct the current candle from closed M1 candles and the
current minute's bid ticks, revealing only events up to the replay cursor.
At 1x, playback advances one selected step per second. Tick history availability
depends on the connected MT5 broker. Missing ticks are never synthesized from OHLC.
Restart the Python backend after updating to enable the replay tick endpoints.

Completed tick windows use a bounded server cache; recent and empty windows
expire quickly. Replay first loads a 5-second window around the cursor, then
fills recent history and future windows progressively in the background.
Interactive steps take priority over queued backfill on both client and MT5
access; superseded seeks stop scheduling more background windows. M1 data starts
loading after nearby ticks are available. Adjacent tick lookup
starts with 256 ticks and grows only when needed for a dense second.

The adapter resolves broker suffixes automatically, so a requested `XAUUSD` can resolve to `XAUUSDc`.

H4 candles are reconstructed from broker H1 candles and aligned to OANDA's daily rollover
(`17:00 America/New_York`, including DST), which keeps the aggregation closer to TradingView/OANDA
than the broker-native MT5 H4 timeframe.
# Broker time and UTC

All market timestamps and history query bounds exposed by the bridge use UTC. `broker_clock.py` normalizes the MT5 server-labelled epochs for candles, ticks, replay, second candles and trade history. IC Markets follows New York + 7 hours (GMT+2/+3 under US DST); historical conversion uses the offset at the date of each record. Data already supplied in UTC is not shifted again. `/api/mt5/clock` reports the detected policy and normalized latest tick.

Restart uvicorn after updating the clock adapter, then reload the frontend to discard the old in-memory market data. `MT5_SERVER_TIMEZONE` can explicitly select `UTC`, `ny-close`, an IANA zone, or `fixed:10800`; its default is `auto`. Automatic detection avoids inferring negative offsets from stale/weekend quotes. Unsupported brokers can use an explicit policy.

Footprint uses `GET /api/mt5/footprint/{symbol}?from=<UTC ms>&to=<exclusive UTC ms>&step=<price tick size>`, with a maximum one-hour window. It returns sparse sell/buy/neutral price levels and labels the source as executed trades or estimated quote tick flow. Trade flags prevent stale last/volume fields on quote events from being counted as trades. Restart the bridge to enable this endpoint; existing running versions remain usable through the frontend's quote-tick fallback.

