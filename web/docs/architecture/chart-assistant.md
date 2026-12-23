# Chart and Pine assistant

The panel now wraps two independent sessions: default **ZoneTrading AI** and
**Personal AI**. Provider details below describe Personal AI. The unchanged
personal relay and prompt are reused; see [OpenMobius/Groq integration](trading-ai.md)
for the primary session, streaming, memory-only history and server configuration.

Zone AI is a separate, lazy-loaded assistant panel available after Pine, between
the layout and fullscreen controls in the second chart toolbar, and inside PineEditor.
The chart panel stays interactive on
desktop; narrow viewports use an inset panel with a close action. Its header,
connection controls, composer and proposal actions use shared HeroUI components
and popup tokens. The visible Pine attribution footer was removed at the user's
request; legal notices and preserved vendor sources remain unchanged.

## Provider connection

Each provider has independent API key/model values in an in-memory frontend
store. They survive opening/closing panels and workspace changes in that page,
but do not enter localStorage, sessionStorage, workspace documents or Core's
database. Refresh clears the store; changing account ownership also clears it.
Entering a key automatically discovers its provider models after a 700 ms typing
pause. Pending requests abort on key/provider changes and unmount. Catalogs are
page-memory only, independent for each provider/key, and clear with ownership.
The searchable picker shows provider display names and IDs, supports keyboard
navigation, empty/error/loading states, refresh and an advanced manual-ID fallback.
An initial returned model is selected only if the user has not entered one.
Opening settings again reuses its catalog instead of issuing another request.
Settings collapse when a valid chat request starts to keep the conversation compact.

Model discovery returns one page immediately after one upstream GET, with a
20-second socket timeout and no automatic retry or inference probes. More
pages use an explicit Load more models action and encoded Claude after_id/Gemini
pageToken cursors; repeated cursors stop pagination and the page-memory catalog
is capped at 500 models. Chart/Pine settings share in-flight discovery requests;
closing one subscriber does not cancel the other, and losing the last subscriber
or changing owner aborts the upstream fetch. Known non-text endpoints, OpenAI
Responses-only pro variants, unsupported older reasoning variants, fine-tunes and
retired models are omitted. Dated OpenAI copies are removed when an alias exists,
and mini variants are ordered first without inventing any available model ID.
The response retains the older string models list and adds a named catalog,
truncated flag and optional nextCursor. Older Core string lists remain readable.

Model-list access does not prove remaining credit, inference permission or quota.
Only a valid normal assistant reply marks a model successfully used in this page
session. The picker can filter to those models; until one succeeds, that view is
explicitly empty. A model_not_found response hides only that model for this key;
quota and rate failures do not remove models or trigger fallback calls. No paid
test prompts run while connecting or loading models. Statuses, like keys, clear
when the key/account changes and never enter storage/workspace records.

Core inspects at most 8 KB of an upstream HTTP error for allowlisted machine codes.
It returns static structured errors that distinguish exhausted credits/spending/
usage quota from rate limiting, key rejection, access denial and unavailable
models. Raw provider error messages, request headers and keys are never relayed.
Numeric Retry-After is bounded to 1–300 seconds. The shared ApiError preserves the
safe code and retry value while retaining older string-detail API behavior;
assistant messages are localized in English/Vietnamese. The models endpoint is
independent from chat and never checks billing by issuing inference requests.

Core's POST `/api/assistant/chat` and `/api/assistant/models` share the existing
workspace guest/account identity boundary. The relay uses only fixed HTTPS hosts:
OpenAI Chat Completions, Anthropic Messages and Gemini generateContent, with each
provider's native authentication/request/response format. OpenAI requests set
`store: false`. There is no custom destination URL, stored credential table or
application-owned provider key. Limits cover request/context/message/output size
and provider timeout. Validation and upstream errors do not echo key or provider
error bodies. Core must restart to register new routes if already running.

### Deadline and gateway handling

Normal API proxy requests retain 15 seconds, while `/api/assistant/chat` has a
specific 98-second proxy allowance before the general rule. Core allows at most
90 seconds for one chat attempt; provider socket I/O uses 85 seconds, and the
browser bounds chat attempts to 95 seconds. Model lists have a 50-second browser
deadline and a separate 55-second proxy allowance. Core bounds each model-list
request to a total of 25 seconds, shorter than the browser deadline; its
20-second upstream socket timeout alone is not a total-response deadline. These
chat limits leave a small margin below the usual 100-second tunnel read timeout
without extending every API route or silently retrying a generation.
A timed-out thread's result is discarded; urllib work already executing in a
thread cannot be forcibly terminated and remains subject to its socket timeout
and response cap.

Provider/socket/deadline and non-JSON gateway 408/504/524 failures produce a safe,
localized timeout instead of `Request failed (524)`. User cancellation remains
distinct. No proposal is applied or model changed by error recovery. Gemini 3.x
generateContent uses the supported `thinkingConfig.thinkingLevel: LOW` to favor
interactive response time, retaining its 8,192 output-token allowance. Older
models do not receive that unsupported field.

`chart_assistant_transport.py` owns a provider-local HTTPS opener. A verified
Windows network failure returned eight unusable IPv6 addresses before usable
IPv4 addresses; stdlib's per-address timeouts could multiply the wait. The opener
tries IPv4 first, gives IPv6 an early fallback turn if needed, deduplicates
addresses and bounds TCP connect attempts to three seconds each/ten seconds
combined. It keeps DNS names, SNI, normal certificate/hostname verification and
existing provider authentication. No IP is hardcoded, TLS is never disabled,
and no machine-wide DNS/socket settings or unrelated app requests are modified.
DNS lookup runs inside the route's total-deadline worker; its late result is
discarded. Model-list timeout guidance is distinct from chart-analysis guidance.
Provider 500/502/503 errors have a separate temporarily-unavailable message and
do not imply a rejected key, model permission failure or quota exhaustion.

The provider-only snapshot uses lossless candle tables (`columns`/`rows`) and
omits duplicate target candles/indicator inputs already present in workspace
panes. The system prompt defines the format and target lookup. Bar counts,
symbols/TFs, timestamps, exact prices and drawing IDs remain intact; missing
values are null and unknown candle fields retain their original representation.
The original frontend context and saved chart documents are never mutated.

Live provider diagnostics require explicit user authorization. A key is used only
in the diagnostic process, never copied into fixtures/docs/logs/storage. With that
authorization, the fixed Gemini model route returned HTTP 200/33 filtered models
in 0.38 seconds on the affected machine. Inference separately timed out and a
small follow-up returned upstream 503 UNAVAILABLE; list access does not prove
inference availability. Routine suites continue using mocks/isolated fixtures.

## Chart context and proposed actions

Every mounted ChartAnalysisHost registers its capture function, pane identity
and existing native drawing callbacks, including inactive panes. The original
active-host channel still serves the analysis library. Captures occur only when
the user sends a request, without extra history subscriptions or per-tick copies.
Native capture normalizes/deduplicates the visible/replay-bounded observations.
The outgoing context includes all saved workspace panes (at most four), each with
up to 180 candles, symbol, timeframe, chart type, range, broker price basis/display
offset, grid/bid/ask settings, indicator IDs/inputs and a bounded drawing summary.
Unloaded, hidden or stale hosts explicitly produce unavailable snapshots, never
another pane's data. The UI lists all pane symbols/intervals and marks the target.
Large settings/drawing lists are summarized and candle tails shrink to bound the
context, leaving room for Pine source and compiler feedback. Account identity,
balances, trades and auth tokens are not included in the model context. The
primary panel uses compact right-panel spacing and one-line workspace chips
without repeated workspace/provider descriptions. Its mode switch matches the
chart navbar's 35px selected-tab height.

Core losslessly compacts captured OHLCV rows and includes all captured panes plus
the complete local OpenMobius feature results when they fit the configured
64 KB default prompt budget. Oversized sections are explicitly marked as omitted;
the model is told not to infer missing bars or tool results. The bounded prompt
also describes the tools actually supplied: read-only workspace candles,
per-pane ICT/SMC OHLCV calculations and pinned BM25 references. These are
precomputed local results, not arbitrary model tool calls or external feeds.

Model output is a bounded JSON proposal, parsed with a strict schema. Supported
native drawing edits add/update/remove horizontal lines, trendlines, rectangles,
text and vertical lines. The client creates IDs for new drawings, checks required
anchors and validates every existing target before changing any drawing. Unknown,
locked, deleted, duplicate or concurrently edited targets are rejected. Applying
uses the original drawing callbacks, including native editing, undo and the
account-by-symbol or guest-workspace persistence coordinators. It does not write
drawings through a second endpoint or replace an entire drawing set.

New AI drawings default to 0.5 CSS-pixel lines, chart-matched semantic green/red/
gold colors, matching translucent rectangle fills, and a 15-bar current-bar
extension for rectangles/trendlines. Each is visible on its creation timeframe
and lower intervals only (for example H1 through M30 and below, never H4).
Explicit model/user style choices remain supported; edits preserve the existing
drawing's appearance and timeframe visibility.
Temporal anchors in new proposals must exactly match a captured candle time in
the selected pane. Trendline endpoints must lie inside their anchor candles'
high/low; rectangle prices must fit the price envelope between their anchors.
Non-matching times or unsupported geometry are rejected before applying any
drawing; the model is instructed not to estimate anchors or borrow them from
another pane.

Conversations are scoped to the active analysis, provider and workspace layout/
pane-symbol/timeframe/type signature. Changing any of these unmounts the old
request and aborts its fetch/Worker. Drawing/Pine proposals still target only the
selected pane; other panes supply read-only multi-timeframe context. A pane-ID
guard also rejects the transient focus change before active-host publication.
Each proposal carries its chart/pane scope. The panel has no order execution capability. Edits stay as
proposals until the user uses their action button.

## Pine workflow

When invoked inside the editor, the request includes its current source and
available compiler feedback. Generated Pine compiles in the existing bounded
Worker. Failed compilation can receive at most two automatic model repair calls
using the real diagnostic; the UI reports the actual phase. Further repair is an
explicit action. Invalid code cannot be added to a chart.

### Pine generation reliability (2026-12-03)

- **Guide.** `model/pine-guide.ts` builds a compact dialect guide from
  `features/pine/ai/pineCapabilities.ts` (rules, constructs, functions, variables,
  unsupported features with substitutes, v4/C/JS forms to avoid, overlay rules, object
  and Worker limits, house style) plus five verified corpus scripts as few-shot examples
  (`PINE_FEW_SHOT_FILES`). `node scripts/generate-pine-guide.ts` writes it to Core's
  `BE/chart_assistant_pine_guide.json`; `--check` and `assistant-pine-guide.test.ts` fail
  when the copy is stale. Core (`BE/chart_assistant_pine.py`) adds it as a fixed system
  section only for Pine requests: the client sends `context.pineRequest` (editor surface,
  follow-up of a Pine turn, repair calls or Pine wording), and Core also accepts editor
  source/feedback or its own wording match. Context never changes the guide text. The
  Personal relay appends it after `ANALYSIS_GUIDE`. ZoneTrading AI adds it after editor
  source/feedback within the context budget, falling back to the guide without examples.
- **Pre-repair.** `model/pine-pre-repair.ts` is a pure, idempotent pass applied before
  every check: transport artefacts, C-style syntax, a missing `//@version` (v6, or v5 for
  v4-flavoured code), v1-v4 conversion, v4 names (`study`, `security`, bare `ta`/`math`
  names), typed `input()` variants, `transp=`, two-space blocks and wrapped continuation
  lines indented by a multiple of four. Sources using `when=` are left to the Worker. When
  the repaired text fails but the original passes, the original is kept.
- **Loop.** `model/pine-repair.ts` (`runPineProposalLoop`) is used by both tabs: pre-repair,
  then a Worker `validate` request (compile plus one bounded run on the target pane's
  captured candles; `compile` when no candles are available), then at most
  `MAX_PINE_REPAIRS = 2` model calls with the exact diagnostics and numbered line
  excerpts (bounded under the 4000-character Trading AI question limit). The shown and
  applied source is the checked text. The manual Repair button sends the same feedback.
  Repair calls drop the oldest history pairs so a request never exceeds Core's
  20-message cap. A `validate` failure that still carries `decl` (compiled and ran
  cleanly, but drew nothing on the bounded snapshot of at most a few hundred bars) is a
  note, not a failure: long lookbacks and rare signals are legitimate, so it is neither
  repaired nor blocked from Add to chart.
- **UI.** The proposal header shows Checking, Compiled successfully or Needs correction;
  a list states whether the script was test-run on chart candles, which pre-repair passes
  ran and how many automatic repair calls were used. A failing script states that it
  cannot be added; Add to chart stays disabled until the check passes. Apply still targets
  the selected pane and rejects stale scope/pane changes.

Use in editor replaces the editable draft, with a source-before guard against
overwriting newer manual edits. Add to chart creates a normal pine.script
instance through savePineSource and the selected pane's IndicatorContext.
Editing an existing saved Pine instance still uses the normal editor Apply flow,
preserving its identity/inputs/version/extensions. Indicator/account/workspace/
template ownership and revision APIs remain unchanged.

## Reference APIs

- [OpenAI Chat API](https://developers.openai.com/api/reference/resources/chat)
- [OpenAI model list](https://developers.openai.com/api/reference/resources/models/methods/list)
- [Anthropic Messages](https://platform.claude.com/docs/en/api/messages)
- [Claude model pagination and display names](https://platform.claude.com/docs/en/api/models/list)
- [Gemini text generation](https://ai.google.dev/gemini-api/docs/text-generation)
- [Gemini 3.8 Flash](https://aistudio.google.com/docs/models/gemini-3.8-flash)
- [Gemini thinking configuration](https://aistudio.google.com/api-reference/generate-content)
- [Cloudflare 524 timeouts](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-524/)
- [Gemini model pagination](https://aistudio.google.com/api-reference/models/list-models)
- [Vela workflow reference](https://www.luxalgo.com/features/charts/)

This implementation uses ZoneTrading's own UI/runtime and provider adapters;
it does not embed Vela or require a LuxAlgo account. The model's analysis remains
an interpretation of the supplied observations, not an execution or accuracy
guarantee. Live provider calls require a user-supplied key and model with access.

## Zone AI analysis quality, drawing style and model selection (2026-12-03)

See docs/architecture/trading-ai.md, under "Analysis quality, AI drawing style and model selection" (2026-12-03), for details.
