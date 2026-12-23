# Desktop server (ZoneTrading Server)

MT5 native worker boundary (2026-12-09): UTC-normalized native structseq records
can be SimpleNamespace because MT5 exposes _asdict without namedtuple's _replace.
The JSON protocol preserves these fields recursively; it must not stringify ticks,
positions or orders. Native order_check/order_send positional calls omit **kwargs
entirely when empty: the C extension otherwise switches to keyword mode and
rejects the positional request. A None order_check captures last_error in the
worker before identity/account reads can overwrite it. Order-send uncertainty
remains non-retriable. See desktop/tests/test_mt5_protocol_records.py.

Persistent Share (2026-12-09): production GUI uses PersistentTunnelController,
storing session identity/logs and a copied cloudflared binary under data/tunnel.
No launcher-owned stdout pipe can terminate the connector at launcher exit.
The keep-running checkbox opts into detach on quit; explicit Disable stops owned
connectors. Reopening validates PID, creation time and executable before attach;
an alive owner is observed without taking control. Session writes use a process
lock/atomic replacement; unknown/malformed state is never used to kill a process.
A changed backend port fails with guidance rather than silently replacing a link.
Exact live-origin trust and guest restrictions are reapplied before serving.

The one-time pre-upgrade bridge is `--reuse-tunnel-file`: a user-invoked Windows
tool verifies an existing ZoneTrading cloudflared child, its launcher parent,
original port, and stopped old server/workers. It supplies the confirmed old URL
and process creation times; it never starts/stops the old connector. The new GUI
uses guard port 47614 instead of 47613 and does not autostart MT5 workers. The old
launcher must stay alive because it still owns stdout and its shutdown terminates
cloudflared. Borrowed Disable only detaches this app; use Disable in the old app
to actually stop that connector. Live permissions remain enforced by Core.
Server downtime during the switch is expected; preserving a URL is not zero
downtime, and a dead Quick Tunnel cannot be restored from the saved URL.

Tick scheduling (2026-12-09): `BE/market_poll.py` owns one in-flight read per
provider and chart/watchlist lane, collecting ready quotes without awaiting other
providers. Only currently subscribed symbols are published. Subscription churn
does not enqueue more reads behind a busy source; failures use independent
5/10/30/60-second cooldowns and transition-only warnings, woken by handle changes.
Active chart quotes also serve watchlists. Managed default aliases read all ticks
in one identity-checked worker RPC. Second-timeframe candles use the worker's
`tick_candles` RPC: it reads one tick block and aggregates it with Core's
`aggregate_tick_candles`, so only candles cross the IPC instead of raw ticks.
`WorkerConnection` uses Core's priority lock
so quote requests pass queued history; executing native calls remain serialized
and cannot be interrupted. Worker batches select unseen/periodically rechecked
secondary symbols before reading ticks. Terminal/account verification still runs
for every batch, and selection state clears on initialization/reconnect.

`W:/ZoneTradingCore/desktop/` packages ZoneTrading Core and the built frontend as one
Windows app (PyInstaller onedir, windowed). Release builds compile `BE` and
`zonetrading_server` to Cython `.pyd` modules first, so no Python source or bytecode of
ours ships; PyInstaller gets their imports from `external_imports.txt` because it
cannot scan native modules. `build.ps1 -Installer` wraps the folder in one per-user
Setup executable. The same build runs on Linux Mint under
Wine in the MetaTrader 5 prefix (`desktop/linux/zonetrading.sh`). See
`desktop/README.md` for build/run details.

## Separation

- The launcher (`desktop/zonetrading_server`) imports `BE.app`; Core is not forked.
- This frontend is never copied into Core's source. `desktop/build.ps1` builds
  `W:/ZoneTrading/dist` when missing/stale and bundles it as `_internal/frontend`.
  After frontend changes, rerun the build script.
- Development is unchanged: Vite dev server + `uvicorn BE.app:app`, and the browser
  tests' `tests.browser_app` fixture with its temporary DB.

## Runtime config (`BE/runtime_config.py`)

Single source for data dir, host/port, frontend dir, log level and MT5 path.
Precedence: environment, then `config.json`, then defaults equal to the historical
layout (data beside `BE`, `127.0.0.1:3000`). Existing variables keep their names
(`OPENCHARTS_USERS_DB`, `ZONETRADING_NEWS_ARCHIVE_DIR`, `ZONETRADING_FRONTEND_DIST`,
`MT5_PATH`). The launcher calls `apply_environment()` before importing `BE.app` and
defaults the data dir to `%APPDATA%/ZoneTrading`; existing data is never moved.

## Frontend hosting

Core's catch-all in `app.py` (`BE/frontend_paths.py` +
`static_site.resolve_frontend_file`) is registered last, so
`/api/*`, websockets and `/docs`/`/openapi.json` win; `api/` and `ws/` never fall back
to HTML; SPA routes such as `/chart/*` serve `index.html` with `no-cache`, and
`/assets/*` is long-cached/immutable. Without a build, `/` returns 404 while the API
keeps working. The launcher registers web MIME types because Windows/Wine registries
may map `.js` to `text/plain`.

Packaged frontend recovery (2026-12-07): valid CLI/environment/config frontend
overrides retain precedence. An invalid override is recovered using only this
app's `_MEIPASS/frontend`, executable-relative `_internal/frontend`, or legacy
`frontend` folder. The current working directory is never a fallback. This works
after relocating/reinstalling while AppData still contains an old frontendDir.
The launcher exports the selected directory before Core import and logs recovery;
Core uses the same resolver even without launcher configuration. Path selection
does not rewrite config, users or credentials. Source-mode explicit failures remain
explicit; without an override its sibling ZoneTrading/dist default is unchanged.

If packaged frontend files are truly missing, the HTTP response explains restoring
the whole app folder including `_internal/frontend`, rather than asking a recipient
to run npm. Actual expected paths are logged locally, not exposed in that response.
Unknown `/api/*` and `/ws/*` still return ordinary 404s when the frontend is missing.

## Signed-in market transport (2026-12-05)

### Assigned trading terminal

`/api/trading/state` and `/api/trading/history` preserve the default terminal for
users explicitly granted `default`. Without that grant, a sole explicit trading
instance is used. Data-source selection grants no execution authority. An offline,
removed or data-only target returns an error; multiple non-default trade grants
return `trade_target_required` and require an explicit instance endpoint. The web
does not guess between them or widen grants.

Instance snapshots carry `instanceId`. The frontend retains it with the broker
identity and sends all place/close/modify/cancel/targets/BE actions to
`/api/trading/instances/{id}/trade`; confirmed orders also compare the reviewed
instance ID, including when two workers have the same broker login/server. A
failure is never retried against the default terminal. A chart feed prefixed with
that same instance may use this verified execution target. Other named MT5 feeds
can now use it through Core's permission-checked symbol mapping; the frontend
validates mapping before placement and retains the qualified source ID. Read-only
external feeds stay unavailable in this single-account flow. One-click preferences
include a named instance's identity. See copy-trading.md for cross-feed reviews and
mapping-aware overlays.

`/api/trading/instances/{id}/history` enforces trade grants and live mode, then reads
the worker's bounded `history` method. `BE/instance_history.py` serializes closed
deals with the existing Core envelope using the worker's UTC-aware MT5 adapter.
Paper account state and the legacy default trade endpoint remain unchanged.

### Market authentication

Market HTTP requests use the current ZoneTrading session's bearer token on both
`/api/market/*` and the `/api/mt5/*` compatibility fallback. Both websocket paths
(`/ws/market`, `/ws/mt5`) use Core's existing `access_token` query contract because
browser WebSockets cannot set an Authorization header. URLs are generated for the
current page origin with `ws` locally and `wss` over HTTPS. The desktop masking
formatter redacts the query token in Uvicorn logs.

The terminal bridge and native candle hook replace their market socket when the
session token changes, including login, renewal and logout. Guests send no token;
Core's guest, locked-user and instance permission checks remain enforced. Sharing
disables guests by default for the whole server, including its local URL; signing
in must work without disabling that policy. A handshake rejected before accept
can appear as HTTP 403 in Uvicorn even when the policy's websocket close is 4401.

MT5-only replay ticks, Footprint and depth use the same authenticated request
initializer without changing their endpoints. Forex Factory uses its existing
fixed `/api/market/forex-factory` endpoint with those headers, independently of the
market-provider route fallback.

## MT5 instances (Phase 2)

### Independent portable creation (2026-12-06 correction)

The user's 12:06 installer log confirms the exact raw `/auto /path:"folder"`
command and selected cwd reached the current bootstrapper. It exited 0 without
creating the requested terminal; the reported main-terminal reload persisted.
Earlier quoting-only tests proved the process boundary, not a vendor fix.

The default Add MT5 action now finds installed MT5 program files read-only and
creates an independent portable copy in the selected empty folder. The allow-list
is `terminal64.exe`, `metaeditor64.exe`, `metatester64.exe`, `terminal.ico`.
It copies bytes into new files, never hard links, and never copies Config, accounts,
MQL5, profiles, history or credentials. No setup, existing terminal launch, close,
show or hide is involved. The terminal EXE is published last; cancellation/errors
remove only files created by that attempt, allowing retry. Custom target copies
retain portable mode but do not gain app-managed deletion ownership.

If there is no installed program source, or an explicit URL/file is chosen, setup
remains visible without `/auto`. The user must verify its Settings destination;
`/path:` is a hint, not an installation guarantee. Exact-target result checking
and unsafe/populated/linked destination rejection remain. New terminals are still
opened explicitly for login and retain per-instance visibility behavior.

Core and both worker connection paths now pass the executable as initialize's
first positional argument. Worker status/read/execute paths verify the returned
installation directory and configured login/server; portable data_path, when
reported, must also match. Mismatch shuts down the worker's API connection, clears
reconnect options, and is a fatal supervisor error rather than a retry against a
default terminal. It never terminates the terminal process. No real order was used
to validate this. References: [native initialize signature](https://www.mql5.com/en/book/advanced/python/python_init),
[portable program-copy example](https://www.mql5.com/en/articles/19852),
[portable startup](https://www.metatrader5.com/en/terminal/help/start_advanced/start).

### Raw installer destination command (2026-12-06 follow-up)

Historical attempt, superseded by independent portable creation above. The
current interactive fallback omits `/auto`; the following raw-command evidence
did not prove that the proprietary installer respected its destination.

The report from the MT5 tab showed that merely checking an argv list did not
prove the external setup applied its destination. Windows `subprocess` converts
an argv sequence into a raw command line, which previously produced either
`/path:C:\...` or `"/path:C:\... ..."`. Windows and Windows Python under Wine now
receive the vendor's documented spelling exactly:
`mt5setup.exe /auto /path:"C:\... ..."`. The command string is sent directly with
`shell=False`; no `cmd`, PowerShell, environment expansion or generated batch
file is involved. Only the executable token uses Python's standard quoting;
the destination is explicitly quoted after the colon. Quote/CR/LF/NUL, root,
linked and populated targets remain rejected. The child working directory is
the selected new folder, and preflight validation runs before download/launch.

Logs record the executable, exact command, requested destination, working
directory, exit code and whether the requested terminal exists. The tab clears
stale candidates at the start of another install and never accepts a terminal
from the default directory as the new instance. Missing-target guidance names
the exact requested folder, distinguishes a still-running setup from a completed
one, and no longer tells users to reinstall into another existing directory.

Native tests now read `GetCommandLineW`, argv and cwd from a real harmless Python
child. A tab-to-child integration test covers official/default-portable, custom
URL and local EXE sources using a fake installer that only writes inside a
temporary tree; an existing default terminal marker stays unchanged. This proves
the launch boundary and regression fix, not the proprietary installer's behavior
on the user's Windows/Wine host. No real setup or broker was launched. The
[MetaTrader command syntax](https://www.metatrader5.com/en/terminal/help/start_advanced/installation)
and [Python's Windows argv conversion](https://docs.python.org/3/library/subprocess.html)
are documented independently. A full real-vendor isolated install remains unverified.

### Installer CDN download (2026-12-06)

The old `download.mql5.com/.../metaquotes.software.corp/mt5/mt5setup.exe`
request timed out during a live check. The current
[MetaTrader download page](https://www.metatrader5.com/en/download) points Windows
downloads at `https://download.terminal.free/cdn/web/metaquotes.ltd/mt5/mt5setup.exe`;
that endpoint returned HTTP 200 and a complete 23,501,768-byte executable in the
same environment. This is now the primary URL. Only the official-download flow
can try the legacy MetaQuotes URL as a bounded fallback; a custom broker URL is
never replaced by a different installer.

Downloads reuse Core's bounded IPv4-first HTTPS handler, including early IPv6
fallback, while retaining system certificate/hostname verification, SNI and
proxy handling. Redirects cannot downgrade to HTTP. Timeout, DNS, TLS, proxy,
HTTP status, incomplete transfer, invalid executable header and local write
errors have separate localized messages; logs record only hostname/category/
status, not raw proxy URLs or credentials. The UI no longer reduces all failures
to `URLError` and offers browser/local-file recovery in its error guidance.

Each attempt streams into a unique temporary file with size/deadline/cancel
bounds. Empty/non-MZ payloads and Content-Length mismatches are rejected before
publishing the download. Failed/cancelled attempts remove their temporary file
and preserve an earlier complete download. These checks do not replace Windows
signature validation and do not execute the downloaded installer during tests.

### Managed data and Wine fixes (2026-12-06)

Demo-window follow-up: account-title matching accepts `:` after the server,
including `ICMarketsSC-Demo: Tài khoản Demo`, while refusing suffixes such as
`Demo2`, `Demo_2`, `Demo-2` and `Demo.2`. A unique executable/process/main-window
fallback is allowed for an unnumbered title, but a conflicting login or server
is still refused. On worker connection, an already-running terminal is attached
using the verified account match (or a unique reported terminal path); its PID,
HWND and process creation time are retained in memory. Subsequent window actions
can use that attachment even when the title is temporarily unnumbered. A changed
account, reused PID/HWND or ambiguous match invalidates it. No PID is persisted
across launcher restarts.

Missing-window diagnostics log `mt5.window.not_found` with the expected
login/server and bounded candidate titles, once per changed missing state.
Show/Hide report that localized error to the UI; a zero hide result succeeds
only when the matched main window is already hidden. Setup/login dialogs still
block hiding. The tests include the exact supplied demo title and safe fallbacks.

When the desktop has no explicit legacy `mt5Path`/`MT5_PATH`, the bare/default
market routes read a connected managed worker. The instance editor's **Use as
the default data source** saves additive `defaultData` (false for older records);
saving one default clears the flag on the other records. Without that flag,
exactly one connected instance with role `data` or `both` is selected. Multiple
eligible workers without a default, or an offline explicit default, remain
unavailable. Trade-only instances are never chosen. A read pins its handle;
native MT5 is not initialized and no terminal is silently switched during it.

The existing health, symbols, candle/tick, replay, Footprint and depth APIs use
read-only `market_read` IPC. The worker rejects execution methods on that channel
and keeps its UTC normalization. Replay/history caches include worker/account
identity. The market stream keeps bare subscriptions while a worker connects and
wakes on changed instance configuration/status. Save/edit/connect notifications
refresh Core's in-process registry immediately; no server restart is required.
Workers with `login: null` and blank server remain valid. A connected worker's
account status fills those two fields without replacing or reconnecting it.
Config updates are serialized against desktop settings/access-policy writes.

An existing **default data** grant follows this data alias, so its selected worker
appears in `/api/trading/instances` and market source listings. Other named-source
grants remain enforced on HTTP and WebSocket data. This adds no trade grant;
the selected data alias cannot authorize orders or change the account's assigned
trade target.

Target monitors skip terminal reads when there are no targets. Connection failures
wait 5, 10, 30, then at most 60 seconds, and emit one warning per error-state
transition without traceback spam. Unconfigured native monitoring never calls
initialize; relevant instance changes wake pending monitors. The market stream
also backs off and wakes when a worker's availability changes. These checks do
not automatically retry an order submission.

Window control now resolves the app's still-live launched PID first, then the
exact login/server prefix on a main window of class
`MetaQuotes::MetaTrader::5.00`. Executable path is only the last fallback when
account identity is unknown and exactly one main window matches. Duplicate
login/server or path matches are refused without showing/hiding/posting messages
to either terminal. A known account mismatch never falls back to another path.
Show/Hide and Algo Trading use the same resolver and recheck HWND/PID before
acting. This supersedes the path-only description below, which fails when Wine
reports one hard-linked executable path for several terminals. Existing hidden
terminals remain hidden while another MT5 is installed; login dialogs stay usable.

**Allow Python trading (0.4.10).** The MT5 tab's "Allow/Block Python trading" edits the
instance's own `config/common.ini` `[Experts]` after a backup: allow sets `Enabled=1`,
`AllowLiveTrading=1`, `Api=0` (the external Python API is not disabled) and `Account=0`
(MT5 otherwise switches Algo Trading off when the app signs in); block sets only `Api=1`.
MT5 offers no API for these options and reads/rewrites the file at start/exit, so a
running terminal is closed through its window (WM_CLOSE, like the user closing it), the
file is saved and the worker starts it again; unchanged settings skip the restart. Allow
then switches Algo Trading on with the toolbar command/Ctrl+E (`algo_trading.toggle`).
Every step, and Algo Trading changes observed on connected terminals, are appended to
`python-trading-journal.jsonl` in the app data folder (bounded, no secrets) and shown by
"Python journal" (`mt5_python_journal`). The list shows the saved setting (Python column).

Quick tunnel now always supplies `--protocol http2 --edge-ip-version 4` to avoid
Wine's unsupported QUIC/UDP and IPv6 connection path. These are documented
[cloudflared run parameters](https://developers.cloudflare.com/tunnel/reference/run-parameters/).
The local DNS-resolver warning alone does not override a registered tunnel's
online state. Real Wine/MT5 and external tunnel connectivity remain unverified.

### Terminal window visibility (2026-12-05)

`Mt5Instance.startHidden` is additive and defaults to false for existing entries.
The instance editor saves it independently of portable/autostart. `TerminalWindows`
in the desktop package resolves exact executable paths to PIDs, enumerates Win32
top-level windows (including hidden windows) and revalidates PID/path before
`ShowWindowAsync`. No global title matching or account/trading request is used.

Auto-hide arms only after a worker status confirms a connected account with a
login. It no longer prelaunches MT5 hidden before authentication. The controller
captures the existing PID cohort once per user Start and only hides each main
window once. New processes at the same executable path are not captured by a
stale monitor. Visible owned dialogs block hiding their main window, preserving
login/setup interaction. Show disables hiding for the session; manual Start
restores the saved preference. Restoring exposes main captioned windows or windows
hidden by the controller, not invisible helpers.

`interactive_setup(path)` spans the complete InstallDialog lifetime, not just the
installer subprocess. It is scoped to the target executable path: only that path's
controller is suspended and nothing else is shown, so terminals that other instances
keep hidden stay hidden while a second MT5 is installed (previously a global setup flag
restored every managed window). Called without a path it touches no terminal. It does
not reenable hiding for the new terminal when setup/login ends. Explicit terminal opening, broker search
and connection tests disable hiding for their executable path too. No workers
are stopped or permissions changed for setup.

The install flow snapshots folder/registry/origin/running-executable paths and
offers a rescan using that original baseline. Existing targets and duplicate
instance executables are refused; reinstalling into a baseline folder is never
reported as a new installation. The UI passes its destination directly through
the officially documented `/auto /path:` interface, as separate subprocess argv
entries with no shell. Only a new or empty absolute directory is accepted; roots,
linked paths and populated folders are refused. Post-install and rescan candidates
must match that exact target. A branded installer that ignores the option cannot
silently substitute another directory. A second copy is not synthesized by
duplicating an existing account/config directory. Source:
[MetaTrader 5 installation help](https://www.metatrader5.com/en/terminal/help/start_advanced/installation).

The tab's Show/Hide actions use the selected handle. Show never relaunches an
existing process while waiting for its window. Hide does not start a stopped
terminal. Window failures return localized guidance without stopping a valid MT5
data connection. Worker stop/app exit restores windows hidden by the controller.
This is local Windows/Wine UI control; it adds no public web administration API,
trade permission or MT5 headless runtime. Separate configured entries using one
identical executable naturally share that executable's windows.

The desktop app can run extra MetaTrader 5 terminals as **instances**. With no
instance configured, Core behaves exactly as before (single `MT5_PATH` terminal in
`BE.app`, dev mode and tests unchanged).

### Ids and Core mapping (`BE/mt5_instances.py`)

- Instance id `[a-z0-9]{1,16}`; market data provider id `mt5-<instanceId>`; symbol id
  `mt5-<instanceId>:<brokerSymbol>`. This follows `BE/market_data/symbols.py`: bare
  ids stay the default MT5 terminal, `provider:CODE` names a registered provider, and
  only registered prefixes are parsed.
- The host registers an `InstanceHandle` (`id`, `descriptor()`, `call()`) per
  instance. `set_active_registry` attaches the app registry, and roles `data`/`both`
  are synced as read-only `Mt5InstanceProvider`s (native M1..W1 candles, ticks,
  symbols; `paperSupported=false`). `MarketDataRegistry.unregister` removes them.
- `GET /api/trading/instances` lists `{id, name, role, providerId, symbolPrefix,
dataSource, tradeTarget, status, connected}`; `account {login, server, company,
currency, balance}` is added only for live-access accounts. No secrets or paths.
- Trade routing: `POST /api/trading/instances/{id}/trade` and
  `GET /api/trading/instances/{id}/state`. Paper mode, the default, delegates to the
  existing paper book. Live mode requires the existing explicit live mode and live
  access, the instance role `trade`/`both`, and a connected worker. It then runs the
  unchanged `LiveTrading.execute` through a `RemoteMt5` proxy, with the same
  validation, request-id dedupe and no automatic retry. A timed-out `order_send` is
  recorded as "result unknown". The symbol can be bare or prefixed with this
  instance; other sources are refused with 409. The default `/api/trading/trade`
  still refuses instance symbols live through the existing source guard.
  Break-even lines use `breakeven-triggers-<id>.json`.
- Core edits are additive and outside the audited baseline: the new
  `BE/mt5_instances.py`, `registry.unregister` plus the attach hook in
  `market_data/registry.py`, and the router include at the end of
  `trading_sessions.py`. `app.py` and `live_trading.py` are unchanged.
  The web UI for choosing an account is intentionally not built yet.

### Workers and IPC (`desktop/zonetrading_server/mt5`)

- One subprocess per instance. Frozen: `ZoneTradingServer.exe --mt5-worker`.
  Source: `python -m zonetrading_server --mt5-worker`.
- The launcher listens on loopback with `multiprocessing.connection` and a random
  authkey for each worker. The key goes in the child's environment, and the child
  removes it at start. Messages are JSON request/response, never pickle.
- Workers call `initialize(path, portable, login, password, server)`. They report
  connected state, account, broker, balance and ping, and expose only an allowlist of
  MT5 functions.
- Supervision restarts a worker with backoff (2-60 s). Authentication, server and
  path errors stop the instance instead of retrying. On shutdown the app sends
  `shutdown` and kills the worker only after a grace period.
- A request that times out is abandoned, not fatal: its late reply is discarded and
  the worker keeps running (MT5 blocks history reads while it downloads older bars,
  e.g. the first replay of a past date). Status polls tolerate that busy period. Only
  a worker silent for `HUNG_SECONDS` (300 s) with requests waiting, or an unknown
  reply id, is restarted. `copy_*` market reads wait up to 150 s. A reply above the
  64 MiB IPC limit is sent as a `result_too_large` error instead of breaking the
  connection.
- Passwords are stored with DPAPI, or with a warned key-file fallback, or kept only
  in memory (`askPassword`). They are never put in arguments, logs or descriptors.

### Install and delete safety

- Installers (official `mt5setup.exe`, or a broker https URL or file) use the
  documented `/auto /path:` arguments for the UI's selected destination. Without
  an explicit target the internal legacy helper retains its interactive contract.
  The app verifies the exact target and does not replace it with a default folder.
- Delete and uninstall run only on a verified install folder (a regular
  `terminal64.exe`) or a verified data folder: `APPDATA/MetaQuotes/Terminal/<32 hex>`
  with `origin.txt`.
- Each path must pass a realpath equality check, which refuses any link or junction
  on the path. It must also sit inside an allowlisted parent and must not be a drive
  root, a protected folder, or an ancestor of one.
- Deletion unlinks links inside the tree and never follows them. A running terminal
  blocks the action, workers stop first, and paths are checked again right before
  deletion.
- The user must type the name to confirm, can make an optional MQL5 zip backup, and
  every action is logged. Tests use fake trees and a mocked registry, process list,
  runner and HTTP.

### Stale registry entries (`mt5/discovery.py`, `mt5/registry_cleanup.py`)

- An uninstall entry named MetaTrader (not MetaTrader 4) whose `InstallLocation`,
  `DisplayIcon` and `UninstallString` folders have no `terminal64.exe` is _stale_:
  the uninstaller left the key. Discovery returns it with `stale=True` after the real
  installs; it is never a normal or orphan install, and `run_uninstaller` refuses it.
  Missing folders have size `None` (shown as "—"), not 0 B.
- The Manage dialog greys stale rows, labels them "Đã gỡ — còn mục registry" /
  "Removed — leftover registry entry", and has a "show leftovers" toggle.
- "Dọn mục registry" / "Clean registry entry" deletes only that key after a
  confirmation that names it. Right before deleting, the key must parse as
  `HKLM|HKCU\<standard Uninstall path, native or WOW6432Node>\<one name>` (no quotes,
  slashes or `..`), still exist, name MetaTrader and still have no terminal64.exe.
  Sub-keys are never deleted recursively (`DeleteKeyEx`, 64-bit view).
- HKCU keys, an elevated process and Wine (no UAC) delete directly. Otherwise the same
  exe runs elevated through `ShellExecuteEx` `runas` with
  `--clean-registry-key "<key>"` (source mode: `python -m zonetrading_server ...`).
  The helper repeats every check. Exit codes: 0 deleted, 2 refused, 3 not found,
  4 denied, 5 failed; a declined UAC prompt (1223) is reported as cancelled with no
  change. Every step is logged. Tests use a fake registry only.

### Broker and server search (`mt5/brokers.py`)

- MetaQuotes has no documented public broker-search API; none is called or scraped.
- Local servers: `Bases/<ServerName>` folders (excluding Default/Custom/signals) and
  `Server=` in `Config/common.ini` of every `%APPDATA%/MetaQuotes/Terminal/<hash>`
  folder, Program Files/app `mt5\` installs and configured instance folders (portable
  data). `servers.dat` and `accounts.dat` are encrypted (only a plaintext header), so
  they are not read.
- `mt5/brokers.json` is a bundled, hand-made best-effort list (it says so and may be
  outdated). `user-brokers.json` in the data dir holds the user's own entries ("Thêm
  server"). Local servers attach to a broker by exact server, else by the server
  name prefix before the first `-` (e.g. `ICMarketsSC-Demo` -> `ICMarketsSC`).
- The account dialog has a type-ahead Broker combobox; choosing a broker fills the
  Server combobox with locally used servers first ("đã dùng trên máy"), then natural
  order. Free text always works; the hint about the broker's installer / File > Open
  an Account stays.

### Wine

- The same registry views and `drive_c` paths are used. DPAPI and `CryptProtectData`
  are provided by Wine.
- Installers and terminals run in the app's prefix. Under Wine, realpath can differ
  for mapped drives, and a mismatch refuses deletion (fail safe).
- `WM_CLOSE` and process enumeration rely on Wine's user32 and kernel32.

## Users and permissions (Phase 3)

Users are managed only in the desktop app's Users tab. The tab calls Core's
in-process service `BE/user_access.py`, so there is no HTTP admin surface; a test
asserts that no route is named `admin` and that no endpoint comes from that module.

### Policy (`BE/runtime_config.py`)

| config.json                                     | environment                     | default                                                |
| ----------------------------------------------- | ------------------------------- | ------------------------------------------------------ |
| `registration` (`enabled`/`disabled`)           | `ZONETRADING_REGISTRATION`      | `disabled` in the packaged app, `enabled` in dev/tests |
| `guestAccess` (bool)                            | `ZONETRADING_GUEST_ACCESS`      | `true`                                                 |
| `guestDataSource` (`default` or an instance id) | `ZONETRADING_GUEST_DATA_SOURCE` | `default`                                              |

The launcher exports these values. Saving in the Users tab updates config.json and
the process environment, and the change takes effect within about 2 s (cached).

### Per-user model

- An additive `user_access` table in the users DB holds `display_name`, `locked`,
  `trade_instances` (a JSON list of instance ids and/or `default`, which is the Core
  default terminal `MT5_PATH`), `data_source` (`default` or an instance id) and
  `sessions_revoked_after`.
- Live trading is the existing exact-email `trading_live_access` grant. The app and
  the `trading_access` CLI edit the same row, so they stay consistent. A locked
  account never has live access.
- Users without a row (dev accounts, web-registered) get the defaults: enabled,
  data source `default`, trade targets `["default"]`, no instances. Old user data is
  not migrated.
- Passwords use Core's PBKDF2-SHA256 with the web login's iteration count. The
  minimum length is 10, the same as web signup.
- Lock deletes refresh tokens and rejects the user's access tokens on every request
  and websocket. Reset password deletes refresh tokens and rejects access tokens
  issued up to that second. Delete removes the user, their documents, sessions,
  policy and live grant. Orphaned `user:<id>` workspace rows remain, and their UUIDs
  are never reused.

### Enforcement points

- **ASGI middleware** (`BE/access_control.py`, installed by two lines in
  `app.py`):
  - Signup is refused when registration is disabled.
  - Login is refused for a locked account, but only when the password is correct,
    so lock state is not leaked.
  - Bearer tokens of locked or revoked sessions are rejected.
  - When guests are off, every `/api/*` request without a session is refused,
    except login, register, refresh, logout, `GET /api/auth/config` and
    `GET /api/application/design`. Bearer tokens are then fully verified.
  - On websockets, an invalid, locked or revoked token is rejected with code 4401.
    `/ws/market` and `/ws/mt5` drop instance symbols the caller may not read from
    `chartSymbols`, `chartSymbol`, `watchlistSymbols` and `symbols`. The caller is
    re-checked on each subscription and every 2 s while sending, and a locked
    socket is closed with 4401.
  - `/ws/mt5/account` also needs the `default` trade grant (otherwise 4403).
- **`GET /api/trading/instances`** lists only the caller's trade instances plus
  their data-source instance. The response adds `tradeAllowed` and `dataAllowed`.
  `account` details appear only with live access and a trade grant. Guests see
  only the guest data instance.
- **`/api/trading/instances/{id}/state|trade`** return 403 if the instance is not
  in the user's trade list. This check comes before the existence check, and
  guests are always refused. Live mode still needs the live grant, a trade role
  and a connected worker.
- **Default-terminal live trading** (`/api/trading/state|trade|history`,
  `/api/mt5/*` aliases) needs the live grant and the `default` trade grant.
- **Market data:** `/api/market/candles|tick|symbols|health` for an `mt5-<id>`
  source need the caller to be granted that instance.
  - A user may read their data-source instance and their trade instances, since
    reading the account you trade is needed.
  - A guest may read only `guestDataSource`.
  - `/api/market/sources` and `/api/market/symbols` hide instances that are not
    granted.
  - The default terminal and external sources such as Binance stay open to every
    allowed caller. The legacy `/api/mt5/*` data routes only serve the default
    terminal.
  - A stale or invalid token on market routes is treated as a guest, as before,
    but not when guests are off.
- **Guests:** always paper only, since live needs a session. They get no instance
  trade routes. Their data comes from `guestDataSource`.

### Public endpoints and error codes (for the future frontend)

- `GET /api/auth/config` returns `{registration, registrationEnabled, guestAccess,
passwordMinLength}`. Hide signup when `registrationEnabled` is false, and require
  login when `guestAccess` is false.
- `GET /api/auth/access` returns `{authenticated, displayName, liveTrading,
tradeInstances, dataSource, dataProviderId, dataSources, dataProviderIds}`.
  `dataProviderId` is `mt5` or `mt5-<id>` (the default source).
- Errors have the form `{"detail": {"code", "message", ...}}`:

  | code                      | status                         | when                                                               |
  | ------------------------- | ------------------------------ | ------------------------------------------------------------------ |
  | `registration_disabled`   | 403                            | signup refused                                                     |
  | `account_locked`          | 403 on login, 401 on a session | the account is locked                                              |
  | `session_revoked`         | 401                            | the password was reset; sign in again                              |
  | `session_invalid`         | 401                            | an invalid token while guests are off                              |
  | `guest_access_disabled`   | 401                            | a request without a session while guests are off                   |
  | `instance_not_granted`    | 403                            | the instance is not granted (`instanceId`, which may be `default`) |
  | `data_source_not_granted` | 403                            | the instance data is not granted (`source`)                        |

- Websocket close codes: `4401` for authentication, locked or revoked sessions;
  `4403` when the account stream is forbidden.
- Browsers cannot set websocket headers, so pass `?access_token=<jwt>` to
  `/ws/market`. Without it the socket is treated as a guest.

## Copy trading, symbol mapping and data sources (2026-12-05)

The full contract is in [copy-trading.md](copy-trading.md). Summary:

- Users have several data sources (`dataSources`, default first);
  `instance_grants`, market routes, websocket filters and `GET /api/auth/access`
  (`dataSources`, `dataProviderIds`) use all of them. The old `dataSource` and
  `dataProviderId` fields remain the default source.
- `GET /api/trading/instances` adds read-only `algoTradingEnabled`
  (`terminal_info().trade_allowed`, null offline). Worker status adds `equity`,
  `margin` and `marginFree` to `account`.
- Instance trades from another granted source are mapped by `BE/symbol_mapping.py`
  (409 `symbol_mapping_ambiguous`, 422 `mapped_symbol_missing`).
- `/api/trading/copy/*` (groups, fan-out orders, group actions, mirror status,
  events, links, mapping) and `/api/trading/summary`; the mirror service runs in
  the server process and is disabled by `ZONETRADING_COPY_SERVICE=off`.
- Desktop: Algo column/toggle/startup config and Symbol mapping in the MT5 tab,
  a Copy trade monitor tab, and data source checkboxes in the Users tab.

## Connection startup (2026-12-06)

The desktop host sets `ZONETRADING_DESKTOP_MT5=1` before Core is imported.
`ZONETRADING_DEFAULT_MT5_ENABLED` is false unless runtime config explicitly
supplies `mt5Path` (or `MT5_PATH`). An empty instance list therefore leaves the
server usable without opening a terminal from Program Files. Named instances
continue to connect only through their own workers and autostart settings;
adding one does not enable the separate default terminal. Default endpoints
return 503 without touching MT5, and its market provider lists as unavailable.
Existing grants and instance routing are unchanged.

For an explicitly configured legacy default, Core schedules native initialize
on `mt5-default-connect`, coalesces concurrent attempts and returns 503 while
pending. Failed attempts have a 15-second cooldown and retry only on a later
request. Plain Core/legacy hosts keep their previous synchronous connection
contract. Named instances still initialize in isolated worker processes.

Saving an instance from the wizard, install dialog or MT5 tab runs persistence,
secret encryption and manager synchronization off Tk. A small modal saving
window pumps Tk events while a previous worker stops; a blocked initialize can
no longer make this save path wait on the UI thread. Saves/removals are
serialized in the MT5 service. Existing per-path Show/Hide behavior and the
service's config-change notifications remain active.

## Instance store (2026-12-05)

`Mt5Service` is the only source of MT5 instances for every tab, the first-run wizard
and the install dialog. Saving an instance whose resolved, case-insensitive terminal
path belongs to another row updates that row (its id and stored password secret are
kept) instead of appending; editing a row onto another row's path raises
`mt5.error.duplicate_path`; names are made unique with ` (2)`. Listeners registered
with `subscribe()` run after every save/remove, so the MT5 tab refreshes when the
wizard creates the first instance. On load, `InstanceStore.deduplicate()` merges rows
sharing a terminal path (first row kept; missing login/server/secret and autostart are
filled from the others) and rewrites `config.json`.

## Error handling

Windowed builds have no stderr, so exceptions in Tk callbacks used to vanish.
`ui/errors.py` installs `report_callback_exception` and `threading.excepthook`: the
traceback is logged (masked) and a localized dialog is shown on the Tk thread. The
silent "Dọn mục registry" failure was such an exception: `Translator.__call__(key,
**values)` received a `key=` placeholder and raised `TypeError` before the confirm
dialog; the key parameter is now positional-only and a test formats every string.
UAC elevation now runs with an owner window and COM initialised, and the helper writes
its result to a `--result-file`; `--dry-run` verifies without deleting.

## Share (quick tunnel)

Trading origins (2026-12-08): the previous live origin guard allowed local/Tailscale
and explicitly configured URLs, but did not register the app's own Share URL.
`ShareService` now registers its exact ONLINE quick-tunnel HTTPS origin through
`BE/share_origins.py`, in memory and owned by that service. Starting/restarting,
stopping or failing revokes the old origin; replacing one service cannot revoke
another active service. No arbitrary `*.trycloudflare.com`, request Host or
forwarded header is trusted. Existing user authentication, live mode, instance
grants and reviewed account/symbol checks still run before broker execution.
Operator-configured custom origins use exact entries in either
`OPENCHARTS_ALLOWED_ORIGINS` or `ZONETRADING_ALLOWED_ORIGINS`. No trust is persisted
in user configuration or inferred from a data-source label.

`tunnel.py` runs the bundled `cloudflared` (2026.12.0, SHA256 pinned in `build.ps1`;
`ZONETRADING_CLOUDFLARED` overrides, e.g. a native Linux binary through Wine) with
`tunnel --url http://127.0.0.1:<port>`, no window, and parses the
`https://*.trycloudflare.com` URL from its output. `share.py` sets
`ZONETRADING_GUEST_ACCESS=false` while sharing (default on), restores it on stop or
tunnel error and restarts the tunnel when the port changes. No account or Cloudflare
credential is involved; the URL is random per start.

Quick tunnels do not support Server-Sent Events: Cloudflare documents it and a real
test delivered every event at the end of the response. `BE/trading_ai/router.py`
therefore has a buffered mode: the chat endpoint collects the same SSE events
(without keepalives) and returns them as one `text/event-stream` response with
`X-ZoneTrading-Stream: buffered`. It is used when the Host ends in
`.trycloudflare.com`, when the request sends `X-ZoneTrading-Stream: buffered`, or when
`ZONETRADING_AI_STREAM_MODE=buffered`; `stream` forces streaming. Event content and
proposal validation are unchanged; the client parser already accepts a complete body.

## App window, edge toolbar and tunnel-preserving update (2026-12-12)

- **Chart window** (`zonetrading_server/chart_window.py`, `chart_launcher.py`). "Open chart"
  (Server tab, tray, `--open-chart`, `openBrowserOnStart`) starts `ZoneTradingServer.exe
--chart-window` as a separate process: pywebview 6 on WebView2 (Tk and WebView both need
  their own main thread). It loads only the local `http://127.0.0.1:<port>/chart`, keeps a
  persistent profile in `<data>/webview`, and its log in `<data>/logs/chart-window.log`. A
  second click focuses the existing window. If WebView2/pywebview is unavailable (exit code
  3, Wine, Windows 8.1) the launcher falls back to the default browser. The window checks
  the WebView2 Runtime registration and its `<location>\<pv>\msedgewebview2.exe` itself
  before creating anything, because pywebview would otherwise fall back to the IE engine
  and show a blank dark window. Windows Sandbox inherits the host's registry entry without
  the runtime files, so the registry alone is not enough (Setup's check does the same). Recovery is
  automatic: runtime missing (exit 5) runs the bundled, Microsoft-signed
  `MicrosoftEdgeWebview2Setup.exe /install` once, then reopens. Windows Sandbox, RDP/VPS
  sessions and machines with only basic/virtual display adapters start with
  `--disable-gpu --disable-gpu-compositing`, because WebView2 renders black there. A page that
  does not finish loading within 45 s exits 4 and is retried once with `--software`. After
  that (exit 3) the chart opens in the browser, with one prompt for the runtime download.
  `build.ps1` downloads the bootstrapper (cached, Authenticode-checked) next to the exe.
  Setup runs it `/silent /install` after copying files when the runtime is missing.
- **JS bridge.** `window.pywebview.api` exposes only `settings()`, `update()`, `guide()` and
  `version()`. Settings/Update forward `SHOW`/`UPDATE` to the running launcher over the
  loopback instance port (47613, `ZONETRADING-<CMD>`); Guide opens the bundled
  `HUONG_DAN_SU_DUNG.pdf`. Since 0.4 the page also gets `desktop`, `pick_path` and
  `window_layout` for the app panel (see "App panel inside the app window"); Settings and
  Update then act in the page instead of the launcher port.
- **Captionless frame** (`zonetrading_server/window_frame.py`). Once shown, the window is
  subclassed and answers `WM_NCCALCSIZE` without the caption (inset by the frame when
  maximised), so side/bottom resize borders, Aero Snap, the shadow and taskbar-aware
  maximising stay native. The page starts moves and top-edge resizes by posting
  `WM_NCLBUTTONDOWN` (caption/top/top-left/top-right) and window buttons by `WM_SYSCOMMAND`.
  Bridge additions: `window_command`, `window_begin`, `window_state` (`framed`,
  `maximized`). If subclassing fails, the native title bar stays and the page hides its
  window buttons.
- **Window controls** (`src/features/desktop-shell`). `DesktopWindowControls` ends the chart
  navbar, VS Code style: Update, Settings, Guide, then minimise/maximise-restore/close (close
  only closes the chart window). `useDesktopTitleBar` makes the navbar's empty space a
  caption (drag; double-click timed in the page because the native move loop swallows the
  mouseup). A fixed 4px strip keeps top-edge resizing. Nothing renders in ordinary browsers
  or Share links.
- **Update** (`zonetrading_server/updater.py`). The user picks a Setup `.exe`; it must carry
  the ZoneTrading Server Setup version strings. The launcher writes a temp cmd script that
  waits for this PID, runs Inno Setup `/VERYSILENT /DIR=<current folder>`, then restarts
  with `--restarted` (and `--open-chart` if the chart was open). The app quits with
  `share.shutdown(keep=True)`, so the detached cloudflared keeps running and the new
  version adopts it: the Share link is unchanged. Source runs refuse to self-update.
- **Running a newer Setup directly** (`installer/zonetrading.iss`, `prepare-update.ps1`).
  Setup reads the existing uninstall entry; if present it only asks "Update X to Y?" and
  skips every wizard page. Before copying it sends `ZONETRADING-QUIT` to the instance port
  (the app quits with the tunnel kept), waits up to 60 s (3 s when unacknowledged, i.e. a
  pre-0.3 app), then ends any copies left. Restart Manager is off. After installing it
  starts `--restarted`, plus `--open-chart` when a chart window was open. Silent runs (the
  in-app Update) skip the prompt and the relaunch.

## App panel inside the app window (0.4.0, 2026-12-12)

The app window is now the whole application; the Tk launcher window is only the fallback
when WebView2 cannot show the chart (Wine, missing runtime after recovery, or a failed
panel channel). Tray "Show window", a second launch and the navbar Settings button open the
panel; the chart window opens at start whenever the panel is available.

- **Channel** (`zonetrading_server/host_rpc.py`). The launcher serves a loopback JSON-line RPC
  on a random port with a per-run `secrets.token_urlsafe(32)`. Only the chart window child
  receives `port:token`, through its environment (`ZONETRADING_HOST_RPC`, never the command
  line). The page reaches it only through `pywebview.api.desktop(method, params)`, so Share
  links, LAN users, other browsers and other local programs cannot call it; nothing is added
  to Core's HTTP API. Errors are translation keys (`host.error.*`) or launcher-translated
  text, never tracebacks.
- **Operations** (`zonetrading_server/host_api.py`, no Tk). Every former tab action: server
  start/stop/port, MT5 instances (draft/save/test/start/stop/show/hide/Algo/mapping, broker
  search and user servers, installer download/copy/run/rescan, installations
  remove/close/delete plan with typed-name confirmation/uninstall/registry clean), users and
  access policy, Share (tunnel, preferences, QR PNG), backups/schedule/restore/export/import,
  settings (including the Groq key, which is write-only), logs (masked), first-run wizard and
  update. Slow work runs as a polled job (`job`, `job_cancel`). Files are chosen with
  `pywebview.api.pick_path(open|save|folder)` in the chart process. Strings come from the
  launcher dictionaries (`i18n`, plus `i18n_host.py`).
- **Host account.** The app window on the host signs in without a password: `host_session`
  mints a normal Core session (`user_sync._issue_session`) for the configured
  `launcher.hostAccount`, else the first unlocked account. Share/LAN users still sign in.
  Signing out in the app window stops this until the next manual sign-in
  (`localStorage['zonetrading.hostSignIn']`).
- **Panel** (`src/features/desktop-shell`). `DesktopHost` loads lazily only when the bridge
  has `desktop`; it polls `snapshot` (server, panel requests, wizard, pending MT5 passwords)
  and `window_layout`. `AppPanel` is a movable floating panel with the seven tabs; dialogs are
  `PanelSheet`s in the panel's own overlay. Autostart MT5 instances that ask for a password
  are prompted in the panel; the first-run wizard runs there too (the server starts first so
  the page can load).
- **MT5 window tiling** (`zonetrading_server/window_layout.py`, chart process). Only while the
  app window is maximised and `launcher.arrangeWindows` is on (Settings > General, default
  on): visible, unowned MT5 terminal windows (`MetaQuotes::MetaTrader::5.00`) and
  MetaTrader setup windows are managed. The screen is split in halves: the shown window
  (the one that appeared or was activated last) takes the left half and the panel the right
  half; every other MT5 window is left alone. A window is placed only when it becomes the
  shown one or the work area changes (never every tick), so manual moves stay. Without MT5
  the panel is centred. Windows are not embedded or re-parented (owner links would let the
  app window destroy or hide a terminal); when the app window is activated a foreground
  hook raises the shown window above it without taking focus, and an activated MT5 window
  becomes the shown one. Since 0.4.9 the panel no longer follows the tiling: it opens
  centred and stays where the user leaves it when MT5 windows are shown or hidden. An
  explicit Hide also hides the terminal's own dialogs (indicator Alert popups); only an
  active install/login flow for that terminal refuses it.
- **Panel resize and guide (0.4.2).** The panel resizes from its sides and bottom corners
  (minimum 360×280) and moves by its header. A first-run guide (`panel-tour`) opens once
  after the setup wizard (`localStorage['zonetrading.panelTour.seen']`): each step selects
  its tab and highlights a `data-tour` control (install MT5, add, test, start, symbol
  mapping, host account, Share) and can press it ("Do it now"); the header's ? button
  replays it. The guide dims the whole window (portal above the panel) and Zoni, a
  project-drawn candle mascot (`tour-mascot`, SVG), changes mood per step. Its strings are
  `host.tour.*` in `i18n_host.py`.
- **Server down / window crash.** The chart process watches the server's port (the URL
  from the host snapshot, so a port change follows). While unreachable it shows a built-in
  page (`chart_offline.py`: state, reason, Start / use suggested port, window buttons) in
  place of WebView2's error page, and returns to the app when the server answers. A
  non-zero exit of a window that had shown raises a native, topmost message box (reopen,
  or the fallback Tk window); the WebView2-missing explanation uses the same native box.
- **First-run setup.** The 4-step wizard opens centred over a full-window dim/blur layer
  (`app-panel__focus`, rendered beside the panel, not inside its container-query box)
  so the user handles it first; the panel guide follows once it closes.
- **Setup language.** The installer asks for Tiếng Việt / English first
  (`installer/Vietnamese.isl` is layered over Inno's English messages) and stores
  `HKCU\Software\ZoneTrading Server\InstallerLanguage` plus an `InstallerRun` stamp
  (interactive runs only; silent in-app updates keep the user's choice). The launcher
  adopts the language once per stamp (`settings.apply_installer_language`), `i18n`
  returns the stamp, and the app window's chart UI adopts it once too
  (`desktop-shell/host/languageSync.ts`, `zonetrading.installerLanguageRun`). After that
  the panel and chart UI languages follow each other in both directions.

## Data, settings and first run

- `data_tools.py`: backups use SQLite's online backup API per database, plus news
  archive, breakeven/broker JSON and `config.json` with secret-like keys removed, and
  a manifest (SHA256, table counts). Restore validates the manifest, stops the server,
  writes a pre-restore safety backup, restores, merges the current secrets back and
  restarts in `finally`. Scheduled backups (daily/startup, retention 1-365) prune only
  `zonetrading-auto-` files.
- Export reads the DB read-only (`mode=ro`) per user: workspaces, templates and
  drawings (JSON), journal and paper trade history (CSV), news. Import previews then
  creates new records through `workspace_storage.save_record` (revision 0) with new
  ids; drawings are only added (`account_drawings`), never replaced.
- `app_settings.py`: the Groq key is stored encrypted (DPAPI or key file) as
  `groqKeySecret` and exported as `GROQ_API_KEY` at startup unless the environment
  already sets it; the key check only lists models. Autostart is the HKCU Run value
  `ZoneTradingServer` (Windows only; Wine gets a `~/.config/autostart` guide).
- The wizard appears for a new config or when there are no users and no Groq key.
- `installer/zonetrading.iss` (Inno Setup 6): per-user install, shortcuts, optional
  Run value; uninstall removes the Run value and keeps `%APPDATA%\ZoneTrading` unless
  the user confirms deletion.
