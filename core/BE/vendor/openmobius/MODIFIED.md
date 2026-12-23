# ZoneTrading integration

Upstream: MobiusQuant/OpenMobius-skill, revision
`6b060a5658c024e5b79d529c1d05bc9bf97f072e`, Apache-2.0.

The Python sources and notices are unmodified. `upstream.json` records their
SHA-256 hashes. `knowledge_base/knowledge_v2.compact.json` is generated with
upstream `build_v2_records` and `encode_compact_v2`, preserving the attributable
School/evidence projections. Canonical vectors, model weights, original video
material and chart-render assets are not bundled.

ZoneTrading adapters live separately in `BE/trading_ai`. They explicitly use
the upstream supported lexical-only mode (BM25 and exact aliases), and the pure
local OHLCV feature functions in `kb_klines.py`. No upstream installation script,
Mobius market API, remote code, headless browser or trading executor is invoked.
