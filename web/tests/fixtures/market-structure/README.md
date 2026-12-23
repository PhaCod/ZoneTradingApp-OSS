# Gold and NAS structure samples

Read-only captures of the user's existing Core `/api/mt5/candles` endpoint on
2026-11-27 and 2026-11-29. Symbols resolve through its symbol list: `XAUUSD`,
`US100.cash` and the current broker's `USTEC` (Tech 100 CFD). The user confirmed
using USTEC for NAS checks; no NQ futures feed is claimed.
No account, authentication or execution data is included.
Prices and tick volumes are unmodified broker observations; these are not
centralized exchange-volume or NASDAQ futures data.

`gold-nas.csv` contains only closed candles, with 256 recent rows per native
timeframe and up to 2,000 rows for M1/H1, which also supply the derived watch
frames. `manifest.json` records capture times, downloaded counts and retained
counts. Native frames are 1s/5s/15s/30s/1m/5m/15m/30m/1h/4h/1d/1w. Tests derive
M2/M3/M4/M6/M10/M12/M20/H2/H3/H6/H8/H12 using the application's OHLC aggregator, omitting partial
edge buckets. Derived H frames use H1 to avoid splitting a broker H4 candle.

Intervals differ by timeframe and available broker history. In particular, the
captured US100.cash 1-second tick history ends on November 26 while several other
frames extend into November 27. Tests validate that historical sample; they do not
claim every feed was current. Full local downloads remain under `.cache`.

Run `npm run test:structure:market` for reproducible fixture checks, or append
`-- --live http://127.0.0.1:3000 --symbols XAUUSD,USTEC` to fetch a fresh read-only market snapshot. The
JSON report includes each interval, count, settings and filtered/labelled totals.
Passing means the documented external-structure rules hold for those samples.
It does not prove that every discretionary MSS interpretation or future trade
outcome agrees. Small targeted synthetic cases separately reproduce each fixed bug.
