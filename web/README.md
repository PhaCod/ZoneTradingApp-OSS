# ZoneTrading

React 19 · TypeScript · HeroUI 3 · Tailwind 4 · Inter Variable · Lightweight Charts 4.2.

Zone AI now opens **ZoneTrading AI** (local OpenMobius knowledge + server-side
Groq GPT-OSS 120B) by default. **Personal AI** retains Claude/Gemini/OpenAI with
your own key. Set `GROQ_API_KEY` in the existing Core process environment and
restart Core; without it, Personal AI and the rest of the app continue working.
See [configuration, architecture and limits](docs/architecture/trading-ai.md).

Run the shared Core and frontend in separate terminals:

```powershell
cd W:\ZoneTradingCore
python -m pip install -r BE/requirements.txt
python -m uvicorn BE.app:app --host 127.0.0.1 --port 3000
```

```powershell
cd W:\ZoneTrading
npm ci
npm run dev
```

- http://localhost:5173/chart — market chart, drawing toolbar and saved workspace tabs. / opens this route. Market data requires the existing MT5 connection in Core; errors have retry controls.
- The former /ui-lab component preview has been removed; /ui-lab now redirects to /chart. Shared components are edited at their source in src/shared/ui.

To share the production build through Core on port 3000, run `npm run build`,
restart Core after backend changes, then use:

```powershell
& "$env:USERPROFILE\Downloads\cloudflared-windows-amd64.exe" tunnel --edge-ip-version 4 --protocol http2 --url http://127.0.0.1:3000
```

IPv4/HTTP2 avoids the failing IPv6/QUIC route seen on this Windows network. A new
quick tunnel receives a new URL. Keep the usual protocol if your network already
handles it reliably. Core's AI transport independently prefers IPv4 while keeping
normal TLS validation; model-list and inference errors have separate guidance.

When the legacy OpenCharts frontend already occupies port 5173, run `npm run dev -- --port 5175` from ZoneTrading. The current migration session uses http://localhost:5175/chart for the new app and leaves the legacy frontend on 5173.

The compact chart navbar has logo-only branding, workspace tabs, symbol-search popup and guest settings/login. Signed-in settings are grouped under the account avatar. All controls use the same shared Button/Input/Select/Popover/ColorPicker wrappers. Shared overlay styling lives in src/shared/ui/popover/popover.css; all overlay variants use that surface class. Wrappers accept className and relevant slot classes for Tailwind overrides.

A workspace owns one versioned layout: single/multiple charts, active pane, symbols/timeframes, view types, per-chart settings, indicator instances/inputs/styles, viewport and extension data. Signed-in accounts share one drawing set per symbol across every workspace and device; Core stores it separately with revisions. Existing owned workspace/legacy drawings are copied once without rewriting the originals. Guest drawings remain in their workspace. Workspaces and saved layout templates live in Core, including guests identified by an opaque HttpOnly cookie. Local drawing drafts survive reload during interrupted saves; concurrent changes are merged or require a choice. Closing a tab does not delete its saved workspace. The workspace menu opens saved layouts and saves/imports/exports JSON layout templates; exports capture current account drawings, while imports add drawings without replacing the existing account set.

**Workspace menu → From previous app** browses the signed-in account's existing OpenCharts templates and analysis metadata. Select a record to preview its conversion, then open it as a new workspace or save a new ZoneTrading template. Guests can use an exported OpenCharts JSON file through the same preview. Known chart/indicator/drawing state is adapted; unavailable definitions, plugins, views and original settings remain in layout extensions with explicit notices. Importing uses current global colors, preserving the original colors without applying symbol-specific overrides. The old records and old app storage are never rewritten by this flow.

Basic candle bodies/wicks/borders/background are shared across charts and symbols. Guests keep these colors locally; accounts store them in Core. The compact settings/account menu exposes theme, language and application appearance. The separate chart-appearance entry and UI Lab link have been removed from that menu at the user's request. Bid/ask lines remain independent per chart. Global colors are excluded from layout templates.

Eight built-in indicator definitions support independent instances and configurable parameters/styles. Add trusted project definitions in src/features/indicators/registry/custom.ts. Unknown indicator IDs, future versions and extension inputs remain saved until their definitions are available. This is not an arbitrary-script runtime. Drawing tools retain the existing geometry/interaction engine. Execution uses persistent Core paper accounts by default; live mode requires an explicit server grant and user selection.

Bubble is a separate chart type with its own settings under Chart Settings. Footprint keeps two zoom layouts: bid/ask pairs and delta columns. The catalog also includes Volume Watch, Trendline Architect and ICT Market Structure (MSS/MSB); each saves its inputs in the workspace/template. Bubble draws liquidity raids only, with no OB/BRK blocks. See [native market studies](docs/architecture/market-studies.md) for signal rules, replay behavior and source attribution. Restart Core after updating its chart-type model so Bubble workspaces can be saved.

Indicator settings share one frame, aligned parameter rows and compact dropdown spacing. In Chart Settings, Bubble offers Show bubble volume and optional new-signal toast notifications across supported timeframes, including unclosed candles. Existing history and later volume increases do not repeat notifications. Toast monitoring runs while the Bubble chart is open and pauses during replay. Volume Watch can be dragged by its header/grip or moved with arrow keys; its bounded position is saved with the workspace.

System/light/dark mode, eleven presets, custom accent and English/Vietnamese are available app-wide. Initial theme follows the system unless a valid local override exists. Corner radius defaults to 6px and root text size to 14px. These two values are global Core configuration: only accounts granted real MT5 access can edit them, in the Chart settings dialog's Design tab (hidden for everyone else). Previous local sizing overrides are ignored; personal theme/color preferences remain local. Every route waits for actual preparation and chart readiness. The grid loader shows only the ZoneT logo; density is configured in code at src/shared/ui/grid-loader/config.ts (88 columns by default).

ICT is available as eighteen independent indicators, each supporting multiple instances and its own settings, appearance and visibility. Existing version-1 ICT bundles in ZoneTrading workspaces convert automatically, retaining their original settings under pane extensions. Original OpenCharts records are not changed.

The original backend is now W:/ZoneTradingCore/BE. OpenCharts retains a BE import shim: its existing npm run be command and frontend build still work. The existing SQLite account/template/analysis database moved intact. Keep the Core folder beside both projects. Start one Core service on port 3000; Vite proxies /api and /ws to it. ZONETRADING_API_TARGET overrides the proxy destination; ZONETRADING_FRONTEND_DIST overrides static hosting. Starting Core through the legacy shim defaults static hosting to OpenCharts/dist; direct Core startup defaults to ZoneTrading/dist.

```powershell
npm run typecheck
npm run lint
npm test
npm run build
npm run format:check
$env:PLAYWRIGHT_BROWSERS_PATH = 'W:\ZoneTrading\.cache\ms-playwright'
npx playwright install chromium
npm run test:ui
npm run audit:verify
```

Backend tests: install Core/requirements-dev.txt, then run python -m unittest discover -s BE -p "test_*.py" from Core. Browser tests launch an isolated FastAPI fixture on 3001 and Vite on 5174; they never use the real account DB or broker. The actual browser-zoom test uses a test-only Chromium extension, so install full Chromium as shown above. For built output, set PLAYWRIGHT_USE_PREVIEW=1 before npm run test:ui. Node 24 is recommended.

Rename a workspace from its menu or by double-clicking its tab, then choose Save name (or press Enter). The name is saved to Core and the tab regains focus after closing the dialog. Drawing tools use the shared overlay scrollbar; workspace tabs hide the native scrollbar while retaining horizontal navigation. Browser zoom/DPR changes resize and repaint chart axes without replacing the chart or fitting its viewport.

See docs/architecture/workspaces.md for persistence and extension contracts, and docs/migration/verification.md for current evidence and limits.

## Migrated terminal

The chart route now includes the implemented OpenCharts terminal: drawing editors,
analysis library, advanced indicators, footprint, replay, order entry and chart trade
levels, watchlist, depth, calendar, history, statistics and journal. It uses the new
workspace persistence and shared HeroUI components. Application theme and appearance
remain in the account/settings menu. The journal supports persistent guest/account
CRUD in Core. See docs/migration/terminal-parity.md for focused feature coverage.

All accounts start in persistent **paper trading**. Live mode is available only after
an operator grants the exact account email and the user explicitly selects Live:

```powershell
cd W:\ZoneTradingCore
npm run add -- person@gmail.com
npm run access
npm run revoke -- person@gmail.com
```

Run these commands against the same OPENCHARTS_USERS_DB as the backend. A grant does
not place trades or switch modes. Domain-wide grants and wildcard emails are rejected.
Paper supports pending orders, SL/TP, partial TP, BE, partial closing and history;
spread and contract P&L are modeled, commission/swaps/margin reservation are not.

Validation commands:

```powershell
npm run typecheck
npm run lint
npm test
npm run test:terminal
npm run build
npm run format:check
$env:PLAYWRIGHT_USE_PREVIEW = '1'
npm run test:ui
npm run audit:verify
```

Browser tests own ports 5174/3001 and a temporary database. The existing frontend
on 5173 and actual accounts are not test fixtures. External broker fills and embedded
provider widgets are not certified by the isolated checks.
