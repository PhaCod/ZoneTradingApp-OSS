# ZoneTrading Server (desktop)

A one-click Windows app that runs ZoneTrading Core (`BE.app`) in-process and serves the
built frontend from the same origin. One Windows build also runs on Linux Mint through
Wine, in the MetaTrader 5 prefix.

The app imports Core as a library; it does not fork it. The frontend is not part of
this source tree: `build.ps1` bundles the latest frontend build at build time.

## Layout

```
desktop/
  launcher.py                PyInstaller entry script
  zonetrading_server/        launcher package
    main.py                  CLI (--headless, --port, --host, --data-dir, --frontend-dir)
    settings.py              config.json in the data dir (Core keys + "launcher" section)
    server.py                uvicorn control (start/stop/restart, port checks) - no UI
    log_setup.py             rotating log file, secret masking, UI ring buffer
    single_instance.py       loopback lock + "show window" ping (port 47613)
    desktop_actions.py       open URL/folder (winebrowser first under Wine)
    i18n*.py                 Vietnamese (default) / English strings per area
    app_settings.py          wizard/Settings logic: Groq key, providers, autostart
    tunnel.py, share.py      cloudflared quick tunnel + Share tab service
    data_tools.py            backup/restore/schedule, export/import (no Tk)
    users.py                 Users tab logic (no Tk) over Core's BE/user_access.py
    mt5/                     MT5 instances (no Tk): instances.py model/store,
                             secret_store.py (DPAPI/key file), protocol.py IPC,
                             worker.py, manager.py supervision, service.py facade,
                             installer.py, discovery.py, uninstaller.py, processes.py,
                             registry_cleanup.py (stale uninstall keys),
                             brokers.py + brokers.json (broker/server search)
    ui/app.py                Tk main window, tray, UiContext for tabs
    ui/errors.py             global Tk/thread error handler (log + dialog)
    ui/wizard.py             first-run wizard
    ui/tabs/                 server, MT5, users, share, data, settings, logs tabs
  assets/                    app icon (.ico/.png) from tools/make_icon.py
  installer/zonetrading.iss  Inno Setup 6 script (build.ps1 -Installer)
  zonetrading_server.spec    PyInstaller spec (onedir, windowed)
  build.ps1                  build script (Windows PowerShell 5.1)
  requirements-desktop.txt   pinned build/launcher dependencies
  linux/zonetrading.sh       run the exe under Wine
  linux/zonetrading.desktop  desktop entry for Mint
  tests/                     launcher unit tests
```

## Build

```powershell
powershell -ExecutionPolicy Bypass -File desktop\build.ps1
```

The script:

1. Builds the frontend (`npm run build` in `..\..\ZoneTrading`) when `dist` is missing or
   older than its sources. `-BuildFrontend` forces it; `-SkipFrontendBuild` with
   `-FrontendDist <dir>` uses an existing build; `-FrontendRepo <dir>` changes the repo.
2. Uses `py -3.11` when installed (target runtime; Windows 8.1 / Server 2012 R2), else
   the current `python` with a warning. `-Python <exe>` chooses explicitly. A venv is
   kept in `desktop\.venv\py<version>`; `-Clean` recreates it.
3. Downloads cloudflared 2026.12.0 once into `desktop\.cache\cloudflared` (SHA256
   verified) and bundles it.
4. Installs `BE\requirements.txt` and `requirements-desktop.txt`, compiles `BE` and
   `zonetrading_server` to native `.pyd` modules with Cython (`tools\compile_sources.py`,
   needs the Visual Studio C++ build tools; about 2 minutes), then runs PyInstaller on
   the compiled copy. The app ships no Python source or bytecode of ours, only the
   one-line package `__init__` files and the unmodified `BE\vendor` files.
   `-ReadableSources` skips compilation for quick local debugging builds.
   If `ZoneTradingServer.exe` from the target dist folder is running, it stops with
   "Quit ZoneTrading Server from the tray menu, then rerun" (exit 3).
   `-DistPath`/`-WorkPath` build elsewhere.
5. `-Installer` compiles `installer\zonetrading.iss` with Inno Setup 6 (`ISCC.exe`) into
   `dist\installer\ZoneTradingServer-Setup-<version>.exe`: per-user install, Start
   menu shortcut, optional desktop shortcut and sign-in autostart (HKCU Run). The
   uninstaller keeps `%APPDATA%\ZoneTrading` unless the user answers Yes to deleting it.
   Without Inno Setup it only warns.

Output: `desktop\dist\ZoneTradingServer\ZoneTradingServer.exe`. To give the app to
someone, send only the single installer from `-Installer` (Inno Setup 6, e.g.
`winget install JRSoftware.InnoSetup`). The bundled frontend is minified JavaScript
without source maps.
The icon comes from `ZoneTrading/public/branding/zonet-logo.png`; regenerate with
`python tools/make_icon.py`.

**After a frontend change:** run `build.ps1` again. Nothing else is needed.

## Run

### App window and update

- "Open chart" runs `ZoneTradingServer.exe --chart-window --url ... --storage ...` (pywebview
  on WebView2). It falls back to the browser when WebView2 is missing.
- `--open-chart` opens the chart window once the server is running.
- Running a newer Setup normally detects the installed copy and only asks whether to
  update. It closes the app with the instance `QUIT` command (the Share tunnel is kept),
  installs, then reopens the app and the chart window.
- The chart window has no native caption: the navbar is the title bar (drag, double-click,
  top-edge resize) and ends with Update / Settings / Guide and the window buttons.
- Server tab "Update..." asks for a newer `ZoneTradingServer-Setup-*.exe`, installs it
  silently into the same folder, and restarts. The Share tunnel stays up.
- The build copies `HUONG_DAN_SU_DUNG.pdf` next to the exe for the toolbar's Guide button.

### MT5 visibility

In **MT5 accounts > Edit**, enable **Hide after connecting successfully**
(Vietnamese: **Ẩn sau khi kết nối thành công**) for terminals that should run
without their main window after login. Existing configurations
keep their previous visible startup behavior until this option is enabled. This
option is independent of **portable** and **Start with the app**.

**Show MT5 / Hiện MT5** restores the selected terminal's existing window instead
of relaunching it. If that terminal is not running, it opens it normally.
**Hide MT5 / Ẩn MT5** leaves its process, data feed and trading connection alive;
it never sends a trading request. **Stop** continues to stop the managed worker.
Stopping a worker or exiting the app restores windows it hid so an MT5 process
left running remains accessible.

Window control matches the exact terminal executable path and rechecks the PID.
Automatic hiding starts only after the worker confirms a connected account, binds
to that session's existing PIDs and hides each main window only once. It leaves
visible login/setup dialogs alone and does not capture a later process opened by
an installer at the same executable path.
Different terminal installations are independent; entries pointing to the same
executable share the same Windows terminal window. An explicit Show remains in
effect across worker reconnects; the saved startup choice applies on the next
manual Start or app launch. Windows/Wine must allow both apps to control windows
at the same privilege level. Installer/update dialogs or splash screens created
by MT5 may still appear briefly; this is window hiding, not a headless MT5 build.

Portable (`/portable`) stores the terminal's data beside its executable rather
than the standard MetaQuotes folder under AppData. Use a writable folder for it;
portable does not itself hide the terminal.

### Installing a second MT5

Keep **Install MT5** open through installation and first login. Setup is scoped to
the terminal path being installed: other instances that are hidden stay hidden (setup
never shows or unhides them), and Show/Hide act on one instance matched by executable
path and PID. Auto-hide for the new terminal is suspended for this flow and is not restored when the dialog closes; use Start or
Hide explicitly afterward. **Find broker with MT5**, connection tests and explicit
terminal opening also leave that terminal visible.

Select the new folder once in ZoneTrading. The default option creates a separate
portable MT5 from installed program files when available, without running setup
or affecting the existing terminal. Only terminal/editor/tester/icon programs are
copied into independent files; accounts, passwords, EAs, settings and history are
not copied. Open the new terminal with **Run portable** to log in separately.
See the [MQL5 program-copy example](https://www.mql5.com/en/articles/19852).

With no installed source, or an explicit URL/installer file, setup remains
interactive. Check its Settings destination before continuing: some bootstrappers
ignore `/path:`. The app no longer uses `/auto`, because a real setup returned
success while reinstalling the default terminal instead of the selected folder.
The target must be a new or empty absolute directory. Installing again into the
first terminal's folder does not create another terminal; the app refuses that
target and duplicate additions. It accepts only `terminal64.exe` in the exact
requested directory. A broker-branded installer that ignores the destination is
reported as incomplete, with no fallback to a default installation. Workers pass
the executable positionally to the native API and stop on an installation/account
identity mismatch; they never retry that mismatch against a default terminal.
**Scan MT5 again / Quét lại MT5** can rerun discovery while
setup/login finishes, using folders, registry, MetaQuotes origins and running
executable paths rather than relying on visible windows.

Double-click `ZoneTradingServer.exe`. The window shows status, URL, Start/Stop, Open
chart, Open data folder and the recent log. Closing the window hides it to the tray
(under Wine it minimises instead, because Wine trays are often invisible); quit from
the tray menu. Starting a second copy brings the first window forward.

Data lives in `%APPDATA%\ZoneTrading` (`config.json`, `opencharts-users.sqlite3`,
`news-archive\`, `breakeven-triggers.json`, `logs\zonetrading-server.log`,
`backups\` for the Data tab). Existing development data under `ZoneTradingCore\BE` is not moved.

Headless (for scripts/smoke tests): `ZoneTradingServer.exe --headless --port 3005`.
`--port`/`--host`/`--data-dir` apply to that run only.

`config.json` keys: `host`, `port`, `dataDir`, `frontendDir`, `logLevel`, `mt5Path`,
`launcher` (`language` `vi`|`en`, `closeToTray`, `openBrowserOnStart`),
`mt5Instances` (see below) and the web access policy `registration`
(`enabled`|`disabled`, default `disabled` in the app), `guestAccess` (default `true`)
and `guestDataSource` (`default` or an instance id). Environment
variables override the file (`ZONETRADING_PORT`, `ZONETRADING_DATA_DIR`, `MT5_PATH`,
`OPENCHARTS_USERS_DB`, ...); see `BE/runtime_config.py`.

From source (development): `cd desktop; python -m zonetrading_server --headless`.
Without `--frontend-dir` Core keeps its default (`..\ZoneTrading\dist`).

Packaged frontend discovery is independent of the working directory. Valid custom
frontend overrides still win; a stale `frontendDir`, environment override or CLI
path recovers to the UI shipped with this EXE. Recovery does not rewrite config
or remove any account data. Deleting/reinstalling the app therefore does not require
wiping `%APPDATA%\ZoneTrading` to fix an old frontend path. If files are actually
missing, restore the complete application folder including `_internal\frontend`.

## Linux Mint (Wine)

1. Copy `dist\ZoneTradingServer\` and `linux\zonetrading.sh` to e.g. `/opt/zonetrading/`
   (`zonetrading.sh` also finds `../dist/ZoneTradingServer`, or set `ZONETRADING_EXE`).
2. `chmod +x zonetrading.sh`, then edit `Exec=` in `zonetrading.desktop` and copy it to
   `~/.local/share/applications/`.
3. The script picks the Wine prefix containing `terminal64.exe` (`~/.mt5`, then
   `~/.wine`), or `ZONETRADING_WINEPREFIX` / `WINEPREFIX`. It sets `MT5_PATH` from that
   terminal (via `winepath -w`) unless already set.
4. "Open chart" uses `winebrowser`, so the Linux default browser opens.
5. Icon: copy `linux/zonetrading.png` to `/opt/zonetrading/` (the `.desktop` entry
   points there).
6. Sharing: install the native Linux `cloudflared` (`apt install cloudflared` from
   Cloudflare's repo, or the release binary on `PATH`). `zonetrading.sh` exports it as
   `ZONETRADING_CLOUDFLARED` (a Windows path via `winepath -w`); otherwise the bundled
   `cloudflared.exe` runs under Wine.
7. Autostart: the HKCU Run toggle does nothing outside Windows. Copy
   `zonetrading.desktop` to `~/.config/autostart/` instead (Settings shows this hint).
8. MT5 window hide/show is best-effort under Wine.

## Duplicate MT5 instances

All MT5 rows come from `Mt5Service` (one store). Saving an instance whose terminal path
(case-insensitive, resolved) already belongs to another row updates that row instead of
adding one, keeping its stored password secret; editing a row onto another row's path is
refused (`mt5.error.duplicate_path`); duplicate names get a ` (2)` suffix. The MT5 tab
subscribes to service changes, so instances created by the first-run wizard or install
dialog appear immediately. Duplicates left by older versions are merged on load
(first row kept; login/server/secret/autostart filled from the others).

## Share (Cloudflare quick tunnel)

The Share tab now offers **Keep tunnel running when the app exits**. Check it
before quitting to update. A verified connector/session and file-backed logs live
under the data directory's `tunnel` folder, outside the replaceable application.
Reopen with the same data directory and backend port to reuse its PID/URL.
Disable sharing still stops an owned tunnel. Rebooting/stopping cloudflared loses
the temporary URL; saving its text cannot recreate it.

For a link started by an older launcher, extract the new bundle to another folder
and run `tools/Update-Keep-Current-Link.cmd`. It asks for the current URL and
checks that the old server/MT5 workers have stopped while the old launcher and
cloudflared remain alive. It does not stop those processes for you. Keep the old
launcher in the tray throughout this transition and never Quit/Disable Share
there. The updated server borrows that connector on the same port and does not
autostart MT5 workers; connect the required instances manually. Continue using
the supplied bridge/shortcut to reopen the updated app while retaining this old
link. This is distinct from new persistent connectors whose launcher can exit.

The Share tab starts `cloudflared tunnel --url http://127.0.0.1:<port>` and shows the
`https://*.trycloudflare.com` URL, Copy/Open buttons and a QR code. While sharing,
guest access is turned off by default (box "Disable guest access while sharing"),
restored when sharing stops. "Start sharing when the app starts" is optional. The URL
changes on every start; quick tunnels are for testing, have no uptime guarantee and
anyone with the link reaches the sign-in page.

Quick tunnels do not stream Server-Sent Events (Cloudflare documents this; a test showed
all events arriving together at the end). Core's AI chat therefore returns the same
SSE events as one buffered response when the request Host ends in
`.trycloudflare.com`, when the client sends `X-ZoneTrading-Stream: buffered`, or when
`ZONETRADING_AI_STREAM_MODE=buffered` (`stream` forces streaming). The reply is
identical, only not incremental.

## Data tab

- **Backup now** writes `backups\zonetrading-backup-<time>.zip`: SQLite databases through the
  online backup API, news archive, breakeven/broker files, `config.json` with secrets
  removed, and a manifest (SHA256 + table counts).
- **Restore** previews the manifest, stops the server, takes a `zonetrading-pre-restore-`
  backup, restores, keeps current secrets, then restarts.
- **Schedule**: daily at a time or at startup, retention 1-365 (default 7), optional
  folder. Only `zonetrading-auto-` files are pruned.
- **Export** per user: workspaces/templates/drawings (JSON), trading journal and paper
  trade history (CSV), news (CSV/JSON). **Import** previews and creates new records
  named "(import)"; drawings are added, never replaced.

## Settings, Logs, first run

- First run (new config, or no users and no Groq key) shows a wizard: language, data
  folder, Groq key (checked with a model-list request), first user.
- Settings: General (language, close to tray, open browser, autostart), Server (host,
  port), AI (Groq key stored encrypted with DPAPI/key file, model preference), Data
  sources (market providers), Advanced (log level, reset). Changes that need it prompt
  for a restart.
- Logs: level filter, search, copy, open the log file; secrets are masked.
- The first close to tray shows a one-time notice.
- Unexpected errors in Tk callbacks or threads are logged with a traceback and shown
  in a dialog instead of being lost (windowed apps have no stderr).

## MT5 accounts (Phase 2)

`mt5Path` stays the default terminal used by Core exactly as before. The MT5 accounts
tab adds **instances**, each bound to its own terminal in its own worker process
(the MetaTrader5 package binds one terminal per process).

Instance fields (`config.json` → `mt5Instances[]`): `id` (`[a-z0-9]{1,16}`, generated),
`name`, `terminalPath` (terminal64.exe), `portable`, `role` (`data` | `trade` | `both`),
`autostart`, optional `login`/`server`, `passwordSecret` (encrypted) or `askPassword`
(not stored; prompted at start and kept in memory for the session), `investorPassword`
(read-only password hint; only allowed with role `data`), `managedFolder`.

Passwords: Windows DPAPI (current user, via ctypes; Wine implements it). If DPAPI is
unavailable the app logs a warning and uses `mt5-secrets.key` in the data dir
(HMAC-SHA256 keystream + MAC); that only protects config.json on its own.

Workers: `ZoneTradingServer.exe --mt5-worker --ipc-port N --instance ID` (frozen) or
`python -m zonetrading_server --mt5-worker ...` (source). The launcher listens on
`127.0.0.1:<ephemeral>` with `multiprocessing.connection` and a random 32-byte authkey
per worker (passed in the child's environment and removed at start); messages are
JSON (no pickle). Passwords travel only inside the `initialize` request. A crashed or
unresponsive worker restarts with backoff 2-60 s; login/server/path errors stop the
instance instead (no retry into a broker lockout); a timed-out request is never
repeated.

Tab actions: Add/Edit/Remove (config only)/Start/Stop/Test (temporary worker with the
entered credentials; clear errors, including a server-not-found hint), Open terminal
(`/portable` when set), Install new MT5 (official `mt5setup.exe` or a broker https
URL/file; download with progress, run interactively, then detect new terminal64.exe;
offers Add and Start `/portable`) and Manage installations.

Manage installations lists registry uninstall entries (HKLM/HKCU, native and
WOW6432Node), app instances/portable folders, Program Files sub-folders and
`%APPDATA%\MetaQuotes\Terminal\<hash>` data folders (mapped by `origin.txt`), with
size, configured/running state and data contents. Actions: Remove from app, Close
terminal (WM_CLOSE), Uninstall (registered UninstallString, optional `/S`), Delete
folder, Delete data only, optional "also delete data folder" and "back up MQL5 first"
(zip under `backups\mt5`). Safety (enforced in `mt5/uninstaller.py`): only folders
with a regular terminal64.exe or verified data folders; absolute paths, no `..`, no
symlink/junction anywhere on the path, strictly inside allowlisted parents (Program
Files, `%LOCALAPPDATA%\Programs`, the app's `mt5\` folder, the MetaQuotes data root,
and parents of registry/app-configured installs); never drive roots, home, Program
Files roots, Windows, APPDATA or ancestors of those; links inside a tree are unlinked,
not followed; running terminals block the action; workers stop first; paths are
re-validated right before deletion; a dialog shows every path and the total size and
requires typing the name; every action is logged.

Stale entries: a MetaTrader uninstall key whose folder is gone or has no
terminal64.exe (the uninstaller left the key) is shown greyed as "Đã gỡ — còn mục
registry" / "Removed — leftover registry entry" (toggle "show leftovers"), never as an
install; missing folders show "—", not 0 B. "Dọn mục registry" / "Clean registry
entry" shows the exact key and deletes only that key after re-checking, right before
the delete, that it is a standard Uninstall key (HKLM/HKCU, native or WOW6432Node),
named MetaTrader, with no terminal64.exe. HKCU (and HKLM when already elevated, or
under Wine) is deleted directly; otherwise `ZoneTradingServer.exe --clean-registry-key
"<key>"` runs elevated (UAC `runas`), repeats the checks and returns 0 deleted /
2 refused / 3 not found / 4 denied / 5 failed. A cancelled UAC prompt changes nothing.

Broker/server picker (Add/Edit dialog): type a broker name, then pick its server.
Sources: servers seen locally (`Bases\<Server>` folders and `Server=` in
`Config\common.ini` of every MetaQuotes data folder and portable/configured install;
`servers.dat`/`accounts.dat` are encrypted and not read), the bundled best-effort
`mt5/brokers.json` (hand-made, may be outdated) and `user-brokers.json` in the data
dir ("Thêm server"). Local servers are listed first, marked "đã dùng trên máy".
Any server name can still be typed. No MetaQuotes endpoint is called.

## Users (Phase 3)

Accounts are managed only in the Users tab; web sign-up is disabled by default. The
tab lists email, display name, enabled, live trading, trade accounts and data source,
and offers Create, Edit, Reset password, Lock/Unlock and Delete (confirmed). Passwords
need at least 10 characters and use Core's PBKDF2 hasher. Trade choices are the
default terminal (`mt5Path`) plus instances with role trade/both; data choices are
the default terminal plus data/both instances. The "Web access" box sets
`registration`, `guestAccess` and `guestDataSource` and applies them immediately.

The tab calls `BE/user_access.py` in-process (same users DB); there is no HTTP admin
API. Locking or resetting a password signs the user out at once. Server-side rules,
endpoints and error codes: `ZoneTrading/docs/architecture/desktop-server.md`.

## Symbol mapping, account connections and Algo Trading

The MT5 tab shows each instance's Algo Trading state (read from the worker) and
offers a best-effort toggle for that instance's own terminal window, plus "Algo at
startup" (edits the instance's `config/common.ini` after a backup) and an
instance-level symbol mapping editor. Chart-to-account connections and
multi-account order targets are configured in the frontend under **Accounts &
MT5 > Trade accounts > Connect chart** and in the order ticket. Each account
reports its own connection and order result; an unavailable or unconfigured
account does not hide another account's result. The retired Copy trade monitor
and group/mirror APIs are not part of this app. Contract:
`ZoneTrading/docs/architecture/copy-trading.md`.

## Tests

```powershell
cd desktop; python -m unittest discover -s tests -t .
```

Desktop tests use fake trees, a fake registry reader/writer (never the real
registry) and `tests/fake_mt5.py` (workers
spawn with `ZONETRADING_MT5_MODULE=tests.fake_mt5`, honoured only from source). Core
tests (`python -m unittest discover -s BE -p "test_*.py"`) cover
`BE/runtime_config.py`, frontend hosting, `BE/mt5_instances.py` and
`BE/access_control.py` (`test_access_control.py`). With the pinned
`fastapi==0.115.12`, Core's TestClient needs `httpx<0.29` (the `httpx2` in
requirements-dev.txt only works with newer Starlette).

## Adding a tab

Add a tab module under `ui/tabs/` and register it in `ui/tabs/__init__.py`. Non-UI
controllers sit beside `server.py` and join `UiContext`. The old placeholder tabs were
removed once every planned tab existed.
