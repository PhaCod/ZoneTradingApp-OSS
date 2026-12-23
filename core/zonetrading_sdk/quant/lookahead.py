"""Issue #46: Automated Lookahead-Bias Detector (Freqtrade-inspired).

Pure Python stdlib (zero heavy dependencies).
Detects future-bar access / repainting both dynamically (by re-running a signal
function on progressively truncated historical slices T1 < T2 < T3 <= N and
verifying historical signals remain invariant) and statically (scanning Pine
Script source for known lookahead traps).
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
import math
import re
from typing import Any


@dataclass(frozen=True)
class LookaheadViolation:
    bar_index: int
    earlier_cutoff: int
    later_cutoff: int
    earlier_signal: Any
    later_signal: Any
    detail: str

    def payload(self) -> dict[str, Any]:
        return {
            "barIndex": self.bar_index,
            "earlierCutoff": self.earlier_cutoff,
            "laterCutoff": self.later_cutoff,
            "earlierSignal": self.earlier_signal,
            "laterSignal": self.later_signal,
            "detail": self.detail,
        }


@dataclass(frozen=True)
class LookaheadReport:
    clean: bool
    has_lookahead_bias: bool
    cut_points: tuple[int, ...]
    checked_bars: int
    violations: tuple[LookaheadViolation, ...] = field(default_factory=tuple)
    static_warnings: tuple[str, ...] = field(default_factory=tuple)

    def payload(self) -> dict[str, Any]:
        return {
            "clean": self.clean,
            "hasLookaheadBias": self.has_lookahead_bias,
            "cutPoints": list(self.cut_points),
            "checkedBars": self.checked_bars,
            "violationCount": len(self.violations),
            "violations": [v.payload() for v in self.violations],
            "staticWarnings": list(self.static_warnings),
        }


def _signals_equal(a: Any, b: Any, tol: float = 1e-9) -> bool:
    if a is None and b is None:
        return True
    if isinstance(a, bool) or isinstance(b, bool):
        return bool(a) is bool(b)
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        fa, fb = float(a), float(b)
        if math.isnan(fa) and math.isnan(fb):
            return True
        return abs(fa - fb) <= tol
    return a == b


_PINE_LOOKAHEAD_PATTERNS: tuple[tuple[re.Pattern[str], str], ...] = (
    (
        re.compile(r"barmerge\.lookahead_on", re.IGNORECASE),
        "request.security uses barmerge.lookahead_on (leaks future HTF bar close).",
    ),
    (
        re.compile(r"\b(?:close|open|high|low|volume)\s*\[\s*-\s*\d+\s*\]", re.IGNORECASE),
        "Negative series offset (future bar indexing) detected.",
    ),
    (
        re.compile(r"\bshift\s*\(\s*-\s*\d+\s*\)", re.IGNORECASE),
        "Negative shift(-k) leaks future bar values.",
    ),
)


def scan_script_for_lookahead_patterns(source: str) -> list[str]:
    """Static regex scan for common Pine / Python lookahead-bias traps."""
    if not source:
        return []
    warnings: list[str] = []
    for pattern, msg in _PINE_LOOKAHEAD_PATTERNS:
        if pattern.search(source):
            warnings.append(msg)
    return warnings


def detect_lookahead_bias(
    bars: Sequence[Any],
    signal_fn: Callable[[Sequence[Any]], Sequence[Any]],
    *,
    cut_points: Sequence[int] | None = None,
    warmup_bars: int = 0,
    max_violations: int = 25,
    source_code: str | None = None,
) -> LookaheadReport:
    """Re-run ``signal_fn`` on truncated slices ``bars[:T1]``, ``bars[:T2]``, ..., ``bars[:N]``
    and flag any historical bar whose signal mutates when future bars are revealed.

    Returns ``LookaheadReport(clean=True, ...)`` iff zero historical signals change
    across cutoffs AND zero static lookahead traps are detected.
    """
    n = len(bars)
    static_warnings = tuple(scan_script_for_lookahead_patterns(source_code or ""))

    if n < 4:
        has_bias = len(static_warnings) > 0
        return LookaheadReport(
            clean=not has_bias,
            has_lookahead_bias=has_bias,
            cut_points=(n,) if n > 0 else (),
            checked_bars=0,
            violations=(),
            static_warnings=static_warnings,
        )

    if cut_points is None:
        raw_cuts = [
            max(2, int(n * 0.4)),
            max(3, int(n * 0.65)),
            max(4, int(n * 0.85)),
            n,
        ]
    else:
        raw_cuts = [int(c) for c in cut_points if 2 <= int(c) <= n]
        if n not in raw_cuts:
            raw_cuts.append(n)

    ordered_cuts = tuple(sorted(set(raw_cuts)))
    if len(ordered_cuts) < 2:
        ordered_cuts = (max(2, n // 2), n)

    runs: list[tuple[int, list[Any]]] = []
    for cut in ordered_cuts:
        sliced = bars[:cut]
        out = list(signal_fn(sliced))
        if len(out) != cut:
            raise ValueError(
                f"signal_fn returned {len(out)} signals for slice length {cut}; expected {cut}."
            )
        runs.append((cut, out))

    violations: list[LookaheadViolation] = []
    checked_bars = 0
    start_idx = max(0, int(warmup_bars))

    for i in range(len(runs) - 1):
        earlier_cut, earlier_sigs = runs[i]
        later_cut, later_sigs = runs[i + 1]
        for bar_idx in range(start_idx, earlier_cut):
            checked_bars += 1
            s_old = earlier_sigs[bar_idx]
            s_new = later_sigs[bar_idx]
            if not _signals_equal(s_old, s_new):
                violations.append(
                    LookaheadViolation(
                        bar_index=bar_idx,
                        earlier_cutoff=earlier_cut,
                        later_cutoff=later_cut,
                        earlier_signal=s_old,
                        later_signal=s_new,
                        detail=(
                            f"Signal at bar {bar_idx} changed from {s_old!r} "
                            f"(cutoff={earlier_cut}) to {s_new!r} (cutoff={later_cut})."
                        ),
                    )
                )
                if len(violations) >= max_violations:
                    break
        if len(violations) >= max_violations:
            break

    has_bias = len(violations) > 0 or len(static_warnings) > 0
    return LookaheadReport(
        clean=not has_bias,
        has_lookahead_bias=has_bias,
        cut_points=ordered_cuts,
        checked_bars=checked_bars,
        violations=tuple(violations),
        static_warnings=static_warnings,
    )
