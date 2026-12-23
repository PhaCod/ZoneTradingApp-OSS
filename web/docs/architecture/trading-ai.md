# ZoneTrading AI / OpenMobius integration

Implemented 2026-12-01. This extends the existing lazy Zone AI panel, chart host
registry, Pine compiler, shared HeroUI controls and Core workspace identity.
No database migration, trading execution capability or second service was added.

## Run and configure

In the same PowerShell session used to start the existing Core:

```powershell
cd W:\ZoneTradingCore
python -m pip install -r BE/requirements.txt
$env:GROQ_API_KEY = "your-server-key"
$env:GROQ_BASE_URL = "https://api.groq.com/openai/v1"
$env:GROQ_MODEL = "openai/gpt-oss-120b"
python -m uvicorn BE.app:app --host 127.0.0.1 --port 3000
```

Stop the existing Core process in its original terminal before restarting it;
keep its existing database/origin/MT5 environment. Never start two broker processes.
Alternatively copy Core's `.env.example` to its ignored `.env`, enter the key
there, and add `--env-file .env` to the uvicorn command. Environment files are
not loaded implicitly by the app. Do not put server variables in frontend `.env`
files or use a `VITE_` prefix.

Never put a real credential in `.env.example`; it is a template and is not
loaded automatically. The live key belongs in the Core process environment or
an ignored private `.env` file. Rotate any key previously saved in the example.

```powershell
cd W:\ZoneTrading
npm ci
npm run dev
# Or rebuild the distribution served by Core:
npm run build
```

Open the existing Zone AI toolbar action. **ZoneTrading AI** is selected by
default. It needs no browser key. **Personal AI** contains the existing Claude,
Gemini and OpenAI connection/settings/model controls. Missing server credentials
disable only the primary send action and explain how to use Personal AI.

Core's `.env.example` documents these optional settings:

| Variable                       | Default                          | Purpose                                                                  |
| ------------------------------ | -------------------------------- | ------------------------------------------------------------------------ |
| `GROQ_API_KEY`                 | empty                            | Server-only credential; no key required at startup/build                 |
| `GROQ_BASE_URL`                | `https://api.groq.com/openai/v1` | Fixed official HTTPS destination; other hosts rejected                   |
| `GROQ_MODEL`                   | empty (automatic)                | Explicit override; empty selects from the live model list (see below)    |
| `GROQ_MAX_OUTPUT_TOKENS`       | 2048                             | Completion cap; clamped 256–8192                                         |
| `GROQ_CONTEXT_TOKEN_BUDGET`    | 64000                            | Conservative UTF-8 byte bound including chat framing; clamped 6000–96000 |
| `GROQ_MAX_CONCURRENT_REQUESTS` | 2                                | Primary requests per Core process; clamped 1–8                           |
| `GROQ_MAX_RETRIES`             | 1                                | Bounded pre-stream transient retries; clamped 0–2                        |
| `TRADING_AI_DIAGNOSTIC_TOKEN`  | empty                            | Optional 32+ character token for explicit server-side diagnostics        |
| `OPENMOBIUS_TOP_K`             | 3                                | Maximum deduplicated reference cards; clamped 1–6                        |
| `OPENMOBIUS_CONTEXT_BYTES`     | 3000                             | Total reference text allowance; clamped 800–9000                         |

The input budget deliberately counts serialized UTF-8 bytes, with a 256-byte
framing margin, rather than estimating English-only characters per token.
This is conservative for Vietnamese/Chinese and needs no extra tokenizer/model.
It is an application bound, not a claim about the provider's current free quota.

## Request path

```text
Shared AssistantPanel → ZoneTrading AI session → /api/trading-ai/chat (SSE)
  → existing guest/account identity + bounded request validation
  → intent/follow-up routing
  → actual local OpenMobius Retriever (BM25, explicit lexical mode)
  → actual local OpenMobius OHLCV feature functions on workspace snapshots
  → unchanged Zone AI base prompt + dedicated trading instructions + bounded context
  → Groq Chat Completions → streamed JSON message → strict existing proposal parser
  → explicit user Apply → existing drawing/Pine persistence
```

`GET /api/trading-ai/status` returns only availability, public model/revision and
capability metadata. `POST /api/trading-ai/chat` accepts `{messages, context}`;
caller-supplied keys, model/provider overrides and destinations are rejected.
SSE events are `context`, `delta`, `done`, `error`, plus keepalive comments.
No credential, raw retrieved document or reasoning field is sent back to clients.
Source cards contain their title, school, ID and pinned upstream URL.

`POST /api/trading-ai/diagnostics` is disabled unless Core has a
`TRADING_AI_DIAGNOSTIC_TOKEN` of at least 32 characters. It requires that token in
the `X-ZoneTrading-Diagnostic-Token` header, uses the server Groq key only inside
Core, and reports metadata-only checks for configuration, `/models`
authentication, configured-model availability, a minimal streaming completion,
local OpenMobius retrieval/market tools and backend reachability. It never returns
the key, provider bodies, prompts, retrieved documents or completion text. The
diagnostic performs a real Groq completion only when explicitly invoked by the
token holder; it is not called by page load or normal chat.

Generate and set a private diagnostic token in the same shell/environment used
to start Core, then invoke the endpoint locally or through the HTTPS tunnel:

```powershell
python -c "import secrets; print(secrets.token_hex(32))"
$env:TRADING_AI_DIAGNOSTIC_TOKEN = "paste-the-generated-token-here"
Invoke-RestMethod -Method Post `
  -Uri "http://127.0.0.1:3000/api/trading-ai/diagnostics" `
  -Headers @{ "X-ZoneTrading-Diagnostic-Token" = $env:TRADING_AI_DIAGNOSTIC_TOKEN }
```

Do not pass the token in a URL, frontend bundle, or logs. For tunnel comparison,
change only the URI host to the current HTTPS tunnel hostname.

The existing `/api/assistant/*` Personal AI contracts and its base `SYSTEM`
prompt remain unchanged. The new prompt imports that base verbatim and extends
it, including the original language, broker-price coordinates, selected-pane
proposal and no-execution rules. Final edits still use `parseProposal`, native
drawing validation and the bounded Pine Worker. Since 2026-12-03 both tabs share
the Pine loop in `chart-assistant/model/pine-repair.ts`: deterministic pre-repair,
a Worker validate check and at most two automatic repair calls (each a normal,
complete SSE request that never applies partial proposals), followed by the
explicit repair action. For Pine requests the prompt adds Core's fixed Pine guide
(`BE/chart_assistant_pine.py`) after editor source/feedback, within the context
budget; see chart-assistant.md "Pine generation reliability".

## What is actually reused from OpenMobius

Source: [MobiusQuant/OpenMobius-skill](https://github.com/MobiusQuant/OpenMobius-skill),
pinned revision **`6b060a5658c024e5b79d529c1d05bc9bf97f072e`**, Apache-2.0.
The preserved source, license, attribution and privacy texts are under
`W:/ZoneTradingCore/BE/vendor/openmobius`. `upstream.json` records source SHA-256
hashes. `MODIFIED.md` describes the packaging and separate adapter boundary.

The original `build_v2_records` + `encode_compact_v2` generated the bundled
`knowledge_v2.compact.json`: **2,144 school projection records and 18,645 source
evidence records**. These are attributable projections, not 20,789 distinct
trading concepts. The compact representation reconstructs the upstream retrieval
records and excludes vectors, model weights and original video material.

The adapter invokes the actual `Retriever.from_source(..., layer="school")`,
`search(..., search_mode="lexical", strict_scope=True, max_per_canonical=1)`.
This is OpenMobius's supported **BM25/exact-alias lexical retrieval**, not a
replacement search algorithm or simulated RAG. Retrieval results are cached
locally in a bounded 128-entry LRU. Greetings and unrelated messages skip it.
Short follow-ups inherit attributable prior topics/schools. Vietnamese trading
aliases expand to the English terms present in the corpus; explicit schools
and upstream scope rules control retrieval.

**Semantic/hybrid embeddings are not enabled.** The upstream hybrid path needs
Chroma, sentence-transformers and local Nomic model weights. The chosen lexical
path fits the existing Python runtime with no additional dependency, download,
paid embedding API or extra process. Its retrieval quality for paraphrases and
Vietnamese remains below a multilingual semantic index; ambiguous queries can
return no useful references. This limitation is explicit rather than silently
claiming semantic retrieval. No upstream installer/remote execution is invoked.

The adapter calls upstream `_analyze_one_dict` directly with validated, sorted,
deduplicated workspace OHLCV. It computes the supplied ATR/range/trend, swing,
structure-event, FVG, order-block and sweep heuristics. It never calls upstream's
Mobius market-data API, renderer or trading executor.

Knowledge lenses/categories include ICT, SMC, Price Action, Market Structure,
Order Flow, Volume Analysis, Elliott Wave, Wyckoff, Indicator Based, Risk
Management, General, The Strat, ChanLun, On-chain and Scalping. Fibonacci,
candlestick/chart patterns and psychology have reference material within those
lenses, not new certified detectors. Coverage is uneven: this pinned corpus has
no dedicated Harmonic reference, so related/general explanations must not be
presented as sourced OpenMobius Harmonic analysis. Only **ICT/SMC** are
marked as having OpenMobius's native market analyzer. Other methods are knowledge
and interpretation unless an actual numerical tool is supplied. No guarantee
of correct BOS/CHoCH labels or predictive trading performance is implied.

Apache-2.0 notices are preserved. This integration does not change the separate
Pine engine's existing custom/private-use redistribution restrictions.

## Context, history and safety boundaries

- Reuses `captureWorkspace` and the registered active/inactive chart hosts;
  up to four panes and the last 180 visible/replay-bounded bars per pane.
  No duplicate market pipeline, screenshot assumption or paid feed.
- Every captured pane's complete bounded OHLCV history is losslessly compacted
  into a columns/rows table and sent with chart settings, indicators and drawing
  summaries when it fits. The primary 64 KB default prompt budget accommodates
  four panes of 180 bars and the complete local OpenMobius feature results in the
  focused regression. Oversized sections are explicitly marked omitted; missing
  or unloaded data has no fabricated price. Large editor source is explicitly
  marked truncated. These are visible/replay-bounded snapshots, not independently
  fetched/current broker observations; the last candle may still be forming.
- The model receives a bounded inventory of the read-only local tools and their
  actual supplied results: all captured pane candles, OpenMobius OHLCV features,
  and relevant pinned BM25 references. No arbitrary function-calling, external
  data fetch, broker, or order tool is available.
- Primary sends up to nine previous complete turns. Server keeps a sliding
  window of six messages as budget allows and bounded, extractive earlier user
  topic excerpts. This is local compression, not an invented LLM summary or
  an extra paid call. Retrieved rules are untrusted references with numbered
  citations. Only references actually included in the prompt are published.
- Separate conversation state by owner/chart scope/editor surface/mode/personal provider;
  switching tabs retains both chats and draft/connection UI. New chat archives
  up to three recent chats per scope; ten turns per chat, eight scopes in an
  in-memory LRU. Closing/reopening the panel restores them within this page.
  Refresh clears them. No server history table or database migration was added.
  Owner changes clear caches and personal credentials. Existing keys/settings
  are not copied into history or workspace documents.
- Streaming renders only JSON's message text, using safe Markdown/GFM. Raw HTML
  and remote images are disabled. Drawing/Pine payloads become actionable only
  after a complete valid proposal. Copy, regenerate-last-response, suggestions,
  new chat, history and stop use existing shared controls and popup tokens.
- Applying drawings/Pine still requires user action and an unchanged selected
  target. There is no autonomous order execution or access to trading tools.

New AI drawings default to a 0.5 CSS-pixel line, semantic chart colors, matching
translucent zone fills, and a 15-bar extension on new rectangles/trendlines.
Visibility is limited to the creation timeframe and lower intervals. Existing
drawings retain their saved styling/visibility when edited. Time anchors on new
proposals are checked against the selected pane's captured candle timestamps;
trendline points and rectangle prices are bounded by their supporting candles.
Invalid anchors are rejected before chart changes. The chat mode tabs match the
chart navbar's 35px active-tab height, while repeated provider-status and
send-time disclosure text is omitted from the visible panel.

## Transport, limits and errors

Groq uses Core's verified, fixed-host, IPv4-preferred HTTPS opener. The key is
only in the Authorization header, never URLs, prompts, responses, persistent
storage or diagnostic logs. GPT-OSS uses `include_reasoning: false`, LOW effort
and streaming JSON-object mode; final proposals are validated locally. Strict
`json_schema` streaming is not assumed supported.

One primary request per existing owner plus configurable process concurrency
prevents duplicate sends. A separate application abuse bound is 20 starts per
owner per minute; this is **not a Groq free-tier quota**. Owners are bounded to
512 throttle windows. Cross-process coordination/distributed quotas are not
implemented; deploy one Core process or add shared coordination before scaling.

429 Retry-After and sanitized provider codes are preserved. A transient rate
limit/unavailable response can retry only before any content is emitted, up to
the configured cap, with exponential backoff/jitter. Retry-After delays above
five seconds are returned to the UI instead of keeping a long request alive.
Quota/billing, invalid key/access/model, partial-stream errors and client cancel
never trigger paid fallback or model switching.

Groq SSE socket read timeout is 60 seconds, upstream total deadline 70 seconds,
server stream deadline 75 seconds, browser 85 seconds and route-specific Vite
proxy 90 seconds. The read timeout leaves room for GPT-OSS's initial reasoning
before the total deadline. A heartbeat every two seconds keeps an idle local
proxy alive.
Cancel/disconnect immediately stops UI consumption; an in-flight bounded socket
read may take up to its timeout to finish, after which results are discarded and
the concurrency slot released. No automatic rerun follows cancellation.

## Created and modified files

Core additions: `BE/trading_ai/{config,knowledge,market,prompt,groq,router}.py`,
package init, `BE/vendor/openmobius/**`, `BE/test_trading_ai.py`, `.env.example`.
Core wiring/docs: `BE/workspaces.py`, `README.md`, `AGENTS.md`.

Frontend additions: `chart-assistant/model/{trading-api,conversations}.ts`,
`components/assistant-message/*`, `components/trading-connection/*`.
Existing shared chat changes: `AssistantPanel.tsx`/CSS,
`AssistantResult.tsx`/CSS, `model/{types,errors}.ts`, assistant en/vi dictionaries.
Configuration: `vite.config.ts`, npm manifests (pinned `react-markdown@10.1.0`,
`remark-gfm@4.0.1`). Notices/docs: root README/THIRD_PARTY_NOTICES, this document,
agent-memory context/status and migration verification.
Tests: `tests/terminal/pine/trading-ai.test.tsx`, `trading-ai-stream-errors.test.ts`,
`tests/browser/trading-ai.spec.ts`; existing assistant browser helper now
explicitly selects Personal AI when testing its original behavior.

## Validation and remaining limits

Run Core checks against temporary databases with mocked provider traffic:

```powershell
cd W:\ZoneTradingCore
python -m pip install -r requirements-dev.txt
python -m unittest BE.test_trading_ai -q
python -m unittest discover -s BE -p "test_*.py" -q
```

```powershell
cd W:\ZoneTrading
npm run typecheck
npm run build
npm run test:terminal -- tests/terminal/pine
$env:PLAYWRIGHT_USE_PREVIEW = "1"
npm run test:ui -- tests/browser/trading-ai.spec.ts tests/browser/chart-assistant.spec.ts tests/browser/pine-indicators.spec.ts
npm run audit:verify
```

Actual results and unrelated pre-existing whole-repository lint/format/test
issues are recorded in [verification](../migration/verification.md).
No Groq key was supplied for this task: **live Groq inference, account quota,
model access and real response quality remain unverified**. Tests exercise the
real retrieval/calculate/prompt path with mocked provider streams, not a shipped
mock AI implementation. Production always calls Groq when configured.

Primary source references: [Groq OpenAI compatibility](https://console.groq.com/docs/openai),
[GPT-OSS 120B](https://console.groq.com/docs/model/openai/gpt-oss-120b),
[reasoning fields](https://console.groq.com/docs/reasoning),
[structured output constraints](https://console.groq.com/docs/structured-outputs),
[rate limits](https://console.groq.com/docs/rate-limits).

## Analysis quality, AI drawing style and model selection (2026-12-03)

**Candle-verified facts.** On Send, `chart-assistant/model/market-facts.ts`
computes `context.analysisFacts` for every captured pane from closed candles
only (the last captured, possibly forming, bar is excluded; replay snapshots are
already cursor-bounded). It reuses `market-studies` `analyzeStructure`,
`confirmedPivot` and `atrSeries`: external (pivot 5) and internal (pivot 2)
BOS/CHoCH with close confirmation, order blocks (last opposite candle of the
breaking leg, invalidated on a far-edge close), FVGs (>= 0.15 ATR, filled ones
dropped), unswept BSL/SSL and EQH/EQL (0.1 ATR), dealing range with EQ and
premium/discount, PDH/PDL, PWH/PWL and UTC Asia/London/New York session levels,
plus ATR14. Every fact has an ID and exact candle prices/times.

Core (`BE/chart_assistant_analysis.py`) re-verifies facts against the same
request's candles (times must exist, prices inside the pane range) before they
reach either prompt, and appends `ANALYSIS_GUIDE` as an additive section after
the unchanged base `SYSTEM` (Personal AI) or `SYSTEM + TRADING_LAYER`
(ZoneTrading AI). The guide asks for HTF-to-LTF reasoning, one bias with an
exact invalidation fact, liquidity target, alternative scenario, concise
Markdown in the user's language and at most 8 drawings each citing `factId`.
In the primary route the verified facts are appended before the candle tables.
After the stream completes, Core drops new drawings whose times are not target
candles, prices are far outside the pane range or `factId` is unknown, and
reports `rejectedDrawings` in the `done` event (shown as a short note).

**Client validation and style.** `drawingProposal` gains optional `factId`.
`prepareDrawingEdits` uses the cited fact's geometry (zones become rectangles
to the last candle, BOS/CHoCH a level segment, liquidity/levels horizontals),
rejects unknown facts, still requires exact candle times, snaps free points to
a candle OHLC within 15% of the median candle range. A horizontal level near a
candle value or fact snaps to it, unless it is already within 5% of that
tolerance (the model's exact value, e.g. a round number, is kept). Explicit
levels away from candle values are kept inside a band of one snapshot range
above/below the data; far-off levels are rejected. Stale/locked target rejection is
unchanged. `drawing-style.ts` applies one style: account candle colours for
bull/bear (default chart colours otherwise), gold for liquidity/levels, 0.5px
lines, dashed liquidity/CHoCH, dotted internal/EQ, 12% zone fill (8% FVG),
10px right-aligned labels (`OB 4H`, `FVG 1H`, `BSL`/`EQH`, `CHoCH`, `EQ 50%`),
duplicate removal, merged labels at the same price, and at most 12 new objects.
Fact drawings always use this style. Free drawings keep colour, width, line style
and fill only when the model sets them explicitly, for example because the user
asked for them; the analysis guide tells the model to omit them otherwise.
Fresh zones extend 10 bars past the current bar; mitigated zones do not. New AI
drawings use the `zone-ai:` ID prefix; the panel's eraser removes unlocked AI
drawings through the normal drawing callbacks.

**Server model.** `BE/trading_ai/models.py` reads Groq `GET /models` (metadata,
never inference) with a 5-second bound (it runs inside the 75 s SSE deadline), filters speech/guard/agentic models,
inactive models and context windows under 32k, ranks by
`GROQ_MODEL_PREFERENCE` (default order starts with `openai/gpt-oss-120b`,
then Kimi K2, Qwen3 32B, Llama 4 Maverick, Llama 3.3 70B) and then by
reasoning capability and parameter size, and caches the list for
`GROQ_MODEL_CACHE_SECONDS` (default 900; failures retry after 60 s). A non-empty
`GROQ_MODEL` is an override. List failures fall back to `openai/gpt-oss-120b`
without blocking chat. `/status` reports the cached model and
`modelSelection`; `done` reports the model used, which is shown on the turn.
Trading-analysis requests use temperature 0.2 (`GROQ_ANALYSIS_TEMPERATURE_PERCENT`)
and `GROQ_REASONING_EFFORT` (default medium) for GPT-OSS with
`include_reasoning: false`. Qwen3, QwQ and DeepSeek-R1 get `reasoning_format: hidden`,
so raw `<think>` text never reaches SSE deltas. Other models
receive no reasoning fields. Default output cap is now 4096 tokens.

**Personal AI.** The request contract and base prompt are unchanged. When no
model is chosen, the picker defaults to the strongest listed model per provider
(`modelStrength`: Claude opus > sonnet > haiku by version, Gemini pro > flash >
flash-lite by version, OpenAI by GPT/o-series version with mini/nano penalties).
An existing choice is never replaced and quota errors are never retried.

Not verified: live Groq/provider quality, as no key was authorized. Session
levels use fixed UTC hours without DST. Facts cover the bounded 180-bar snapshot only.
