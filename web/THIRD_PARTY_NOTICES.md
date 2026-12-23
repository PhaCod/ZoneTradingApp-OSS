# Third-party notices

OpenMobius-skill by MobiusQuant is used in Core under Apache-2.0, pinned to
`6b060a5658c024e5b79d529c1d05bc9bf97f072e`. Original Python sources, LICENSE,
ATTRIBUTION and PRIVACY are preserved under `ZoneTradingCore/BE/vendor/openmobius`.
Its compact school/evidence corpus is generated with the original packer; hashes
and integration notes are included there. Adapters are separate; semantic model
weights and upstream runtime dependencies are not redistributed.

AI Markdown rendering uses react-markdown 10.1.0 and remark-gfm 4.0.1 under MIT
(Titus Wormer and contributors); their license texts are preserved at
`public/licenses/react-markdown-MIT.txt` and `public/licenses/remark-gfm-MIT.txt`.
The dependency graph is pinned by package-lock.json.

The browser code editor uses CodeMirror 6 and Lezer under MIT, copyright Marijn
Haverbeke and contributors. Their licence texts are preserved at
`public/licenses/CodeMirror-MIT.txt` and `public/licenses/Lezer-MIT.txt`. This editor
is separate from ZoneTrading's own Pine interpreter.

The Pine-compatible script compiler, interpreter, and chart primitives are
ZoneTrading's own clean-room proprietary implementation (see root `LICENSE` and
`EULA.md`). Legacy non-commercial (`CC BY-NC-SA 4.0`) reference Pine scripts
have been removed prior to commercial release. Certain isolated ICT/HTF port
files (`web/src/features/terminal/lib/ict/*`, `htfCandles.ts`, and reference
`ICT.pine`/`htf-candles.pine`) remain governed by Mozilla Public License 2.0
(`public/licenses/MPL-2.0.txt`) on a file-level basis. "Pine Script" is a
trademark of TradingView, Inc.; ZoneTrading is an independent product and uses
"Pine-compatible script" to denote syntax compatibility only.

OverlayScrollbars and its official React wrapper are used under MIT (Rene Haas / KingSora). The upstream license is preserved at `public/licenses/OverlayScrollbars-MIT.txt`.

HeroUI React and its styles are used under Apache-2.0. The distributed license is preserved at `public/licenses/HeroUI-Apache-2.0.txt`. Inter Variable is self-hosted from Fontsource under SIL Open Font License 1.1; its full copyright and license are preserved at `public/licenses/Inter-OFL.txt`. Installed dependency versions and their own notices remain recorded in the lockfile/package distributions.

The indicator calculations, candle normalization, tail-update decision, timeframe parser, drawing geometry/rendering/interaction engine, canvas-binding repair, and selected UI behaviors are adapted from OpenCharts. The original frontend remains a separate project. The backend is relocated to the sibling ZoneTradingCore folder with a compatibility import package in the legacy project.

MIT License

Copyright (c) 2024 OpenCharts Contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
