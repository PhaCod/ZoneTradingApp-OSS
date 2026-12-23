# MT5 indicators (.ex5 bridge)

Compiled MT5 indicators cannot run outside a MetaTrader 5 terminal. ZoneTrading runs
them inside a managed terminal through a read-only MQL5 **script** and draws the
results with its own chart primitives.

Access: a per-account grant ("Allow MT5 indicators" in the desktop Users tab, table
`mt5_indicator_access` in the users DB, `user_access.mt5_indicators_allowed`) because
each run costs terminal/Core resources. Locked accounts are denied. The frontend
reads `GET /api/mt5-indicators/access` (`useMt5IndicatorAccess`, re-read after a
minute); without the grant no import button, drop zone, menu entry or run appears.
Reading a chart's terminal still needs `principal.may_read_instance`.

## Flow

1. **Library** — `.ex5` files are uploaded (≤16 MiB) to
   `<users DB dir>/mt5-indicators/<sha256[:16]>/` (override:
   `ZONETRADING_MT5_INDICATORS_DIR`). Each item records its owners (case-folded
   emails); deleting removes only the caller's ownership.
2. **Bridge** — `BE/mt5_indicators/ZoneTradingBridge.mq5` is copied to
   `MQL5/Scripts/ZoneTrading`, compiled with the terminal's MetaEditor when it changed,
   and started by the worker (`bridge_start`): the terminal is closed and relaunched
   minimised with `/config:` `[StartUp] Script=…`. Data terminals (role `data`, or the default data
   source even when it also trades) restart automatically; other terminals answer
   `409 restart_required` and the chart offers a
   "Restart terminal" action. The script never calls trade functions.
3. **Subscriptions** — commands are key=value files in
   `MQL5/Files/ZoneTradingBridge/cmd`. The script opens a chart that is
   drawn (`CHART_SHOW=true`, scale 0, autoscroll, trade history/levels off, navigated to the
   end) because many indicators create boxes and labels only for a rendered chart; it
   attaches the indicator, saves its template once (plot styles, levels and input names →
   `default.tpl`), then re-applies a template with the user's inputs set by name. Bool
   inputs whose names mention alert/popup/sound/push/mail/notif are switched off for the
   unattended terminal unless the user sets them; the stored default keeps the
   indicator's own values. Terminal-owned objects (`autotrade #…`) are never forwarded.
   The heartbeat carries `version=`; Core restarts a running bridge older than
   `BRIDGE_VERSION`. Indicators that paint through a canvas bitmap (no chart objects)
   cannot be mirrored. Core always runs an indicator through a template: its first
   run (no stored default) only learns the template and is attached again through it,
   because an indicator loaded by the script's `iCustom` draws its objects on the
   script's own chart, so only its buffers would show. Objects hidden on the chart's
   period (`OBJPROP_TIMEFRAMES`, e.g. collapsed dashboards) are skipped (bridge v3). Each
   instance can hide its pixel-placed panels (`style.screenPanels=false`, "Show
   on-screen panels"). It writes `out/<sub>.dat` (binary times + buffers + optional
   objects JSON) only when the data checksum or objects change, and a heartbeat every
   second. Loop 5 ms: a new tick makes a run "hot" for 300 ms, during which only the
   last 3 values of each buffer are probed (indicators compute asynchronously after
   the tick); a change triggers the full copy. Older repaints are caught by a full
   check every 500 ms. Objects are rescanned when their count changes, 60 ms after
   each data change and every 250 ms.
4. **Delivery** — `GET /api/mt5-indicators/subscriptions/{id}?since=` long-polls up to
   10 s, checking the files with `stat` every 10 ms on the event loop (parsing runs in
   the thread pool; heartbeat checked once a second). Expected latency from the
   indicator's calculation to the response is about 5–20 ms for buffers (plus the
   indicator's own calculation and the HTTP hop), ~60–80 ms for objects. Core keeps 8 snapshots and returns tail deltas
   (`start/first/times/buffers`); objects only when they changed; template only on full
   reads. Broker server times are converted to UTC with the worker's broker clock.

MT5 indexes `MQL5\Indicators` when the terminal starts: an `.ex5` copied while it
runs fails with iCustom 4802. Every stored indicator is therefore installed before
each bridge start (`host.indexed`); subscribing to one uploaded later restarts the
terminal once (data terminals) or asks (`restart_required`). A 4802 seen when the
index is unknown (Core restarted while the bridge ran) triggers the same once per
indicator; a second 4802 is a real load failure (DLLs, newer build, licence).

## Frontend (`src/features/mt5-indicators`)

- Instances use `definitionId: mt5.<libraryId>`, `inputs: {name, values}`; values are
  sent by input name and validated against the indicator's template in Core.
- Buffers become Pine outputs (`PineRenderer` overlay, `PinePane` sub-window) by MT5
  draw type; levels become hlines. Objects of the indicator's window are converted
  (lines, rectangles, channels, Fibonacci, text, arrows, Wingdings glyphs). Corner
  labels/buttons/edits are a pointer-inert DOM layer. Bitmaps are not supported.
- Entry/stop/target object groups (`…_E_…`/`_S_…`/`_T1_…`, `sl…`/`tp…` legs) are shown
  with ZoneTrading's own Position (SL/TP) tool; their source objects are hidden.
- The indicator menu's MT5 button opens the import dialog (shared indicator settings
  frame): supported formats, a drop area and file chooser, a pairing preview
  (indicator + preset, preset-only, unsupported) and the account's library with Add /
  Remove.
- Dropping `.ex5` files on a chart uploads them and adds instances; a `.set` is paired
  with the indicator of the same (or prefix) name, or the only dropped indicator; a
  lone `.set` updates the pane's matching (or only) MT5 instance.
- Text size (Display → Text size %, 50–300) is stored in `instance.style.textScale`
  and scales object texts, price labels, glyphs and corner labels without restarting
  the MT5 run.
- Settings dialog: inputs grouped as in MT5, "Load .set preset", reset; values are
  applied on close because each change restarts the indicator in MT5.
- Only MT5 chart sources (`isMt5ChartSource`) run, list, import (menu button or
  drop) or configure MT5 indicators. On other sources the instances stay saved on
  the pane but are hidden from the indicator menu and not run. Timeframes without an
  MT5 period (seconds) pause them with one notice per chart.
- Replay hides values after the cursor, but MT5 indicators compute on live history
  and may repaint. Second timeframes and non-MT5 sources are unsupported.

## Chart cleanup (bridge v4)

The bridge marks every chart it opens, and its own script host chart, with a hidden `ZoneTradingBridge.owned` label (no periods, not selectable, never published as an indicator object). On start and every 5 seconds it closes marked charts that are neither its host chart nor a current subscription. These are earlier host charts from `[StartUp] Script` restarts and indicator charts the terminal restored from its profile. Unmarked user charts are never closed. Charts left over from bridge v3 carry no mark and have to be closed once by hand.
