"""Zero-dependency pure-Python technical analysis (TA) library.

All 15 functions follow TradingView / Pine Script formulas, accept arbitrary
sequences of numbers (and ``None`` for missing/warmup bars), never crash on
short or empty inputs, and return ``list[float | None]`` (or dicts/bool lists)
aligned 1-to-1 with the input series length.
"""

from __future__ import annotations

import math
from typing import Any, Sequence

NumberLike = float | int | None


def _to_float(value: Any) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    return num if math.isfinite(num) else None


def _clean_series(values: Sequence[NumberLike]) -> list[float | None]:
    return [_to_float(v) for v in values]


def _validate_length(length: int, name: str = "length") -> int:
    if isinstance(length, bool) or not isinstance(length, int) or length < 1:
        raise ValueError(f"{name} must be an integer >= 1, got {length!r}")
    return length


def _validate_non_negative_int(value: int, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError(f"{name} must be an integer >= 0, got {value!r}")
    return value


def sma(values: Sequence[NumberLike], length: int) -> list[float | None]:
    """Simple Moving Average (Pine ``ta.sma``)."""
    n_len = _validate_length(length)
    cleaned = _clean_series(values)
    n = len(cleaned)
    out: list[float | None] = [None] * n
    if n < n_len:
        return out

    running_sum = 0.0
    none_count = 0
    for i, val in enumerate(cleaned):
        if val is None:
            none_count += 1
        else:
            running_sum += val

        if i >= n_len:
            leaving = cleaned[i - n_len]
            if leaving is None:
                none_count -= 1
            else:
                running_sum -= leaving

        if i >= n_len - 1 and none_count == 0:
            out[i] = running_sum / n_len
    return out


def _exp_ma(
    values: Sequence[NumberLike], length: int, alpha: float
) -> list[float | None]:
    """Shared exponential/Wilder moving average with SMA seed on first ``length`` consecutive valid values."""
    n_len = _validate_length(length)
    cleaned = _clean_series(values)
    n = len(cleaned)
    out: list[float | None] = [None] * n
    if n < n_len:
        return out

    prev: float | None = None
    seed_buf: list[float] = []
    one_minus_alpha = 1.0 - alpha

    for i, val in enumerate(cleaned):
        if val is None:
            if prev is None:
                seed_buf.clear()
            out[i] = None
            continue

        if prev is None:
            seed_buf.append(val)
            if len(seed_buf) == n_len:
                prev = sum(seed_buf) / n_len
                out[i] = prev
        else:
            prev = alpha * val + one_minus_alpha * prev
            out[i] = prev
    return out


def ema(values: Sequence[NumberLike], length: int) -> list[float | None]:
    """Exponential Moving Average (Pine ``ta.ema``), seeded by SMA of first ``length`` valid values."""
    n_len = _validate_length(length)
    return _exp_ma(values, n_len, 2.0 / (n_len + 1.0))


def rma(values: Sequence[NumberLike], length: int) -> list[float | None]:
    """Wilder's Moving Average (Pine ``ta.rma``), alpha = 1 / length."""
    n_len = _validate_length(length)
    return _exp_ma(values, n_len, 1.0 / n_len)


def wma(values: Sequence[NumberLike], length: int) -> list[float | None]:
    """Weighted Moving Average (Pine ``ta.wma``) with linear weights 1..length."""
    n_len = _validate_length(length)
    cleaned = _clean_series(values)
    n = len(cleaned)
    out: list[float | None] = [None] * n
    if n < n_len:
        return out

    denom = n_len * (n_len + 1) / 2.0
    for i in range(n_len - 1, n):
        window = cleaned[i - n_len + 1 : i + 1]
        if any(v is None for v in window):
            continue
        weighted_sum = 0.0
        for weight, val in enumerate(window, start=1):
            weighted_sum += val * weight  # type: ignore[operator]
        out[i] = weighted_sum / denom
    return out


def rsi(values: Sequence[NumberLike], length: int = 14) -> list[float | None]:
    """Relative Strength Index (Pine ``ta.rsi``) using Wilder's ``rma``."""
    n_len = _validate_length(length)
    cleaned = _clean_series(values)
    n = len(cleaned)
    out: list[float | None] = [None] * n
    if n <= n_len:
        return out

    gains: list[float | None] = [None] * n
    losses: list[float | None] = [None] * n
    for i in range(1, n):
        cur = cleaned[i]
        prev = cleaned[i - 1]
        if cur is None or prev is None:
            continue
        diff = cur - prev
        gains[i] = diff if diff > 0.0 else 0.0
        losses[i] = -diff if diff < 0.0 else 0.0

    avg_gain = rma(gains, n_len)
    avg_loss = rma(losses, n_len)

    for i in range(n):
        ag = avg_gain[i]
        al = avg_loss[i]
        if ag is None or al is None:
            continue
        if al == 0.0:
            out[i] = 100.0 if ag > 0.0 else 50.0
        elif ag == 0.0:
            out[i] = 0.0
        else:
            rs = ag / al
            out[i] = 100.0 - (100.0 / (1.0 + rs))
    return out


def macd(
    values: Sequence[NumberLike],
    fast: int = 12,
    slow: int = 26,
    signal: int = 9,
) -> dict[str, list[float | None]]:
    """Moving Average Convergence Divergence (Pine ``ta.macd``)."""
    fast_len = _validate_length(fast, "fast")
    slow_len = _validate_length(slow, "slow")
    sig_len = _validate_length(signal, "signal")

    fast_ema = ema(values, fast_len)
    slow_ema = ema(values, slow_len)
    n = len(fast_ema)

    macd_line: list[float | None] = [
        (fast_ema[i] - slow_ema[i])  # type: ignore[operator]
        if (fast_ema[i] is not None and slow_ema[i] is not None)
        else None
        for i in range(n)
    ]
    signal_line = ema(macd_line, sig_len)
    histogram: list[float | None] = [
        (macd_line[i] - signal_line[i])  # type: ignore[operator]
        if (macd_line[i] is not None and signal_line[i] is not None)
        else None
        for i in range(n)
    ]
    return {
        "macd": macd_line,
        "signal": signal_line,
        "histogram": histogram,
    }


def atr(
    highs: Sequence[NumberLike],
    lows: Sequence[NumberLike],
    closes: Sequence[NumberLike],
    length: int = 14,
) -> list[float | None]:
    """Average True Range (Pine ``ta.atr``): True Range smoothed by Wilder ``rma``."""
    n_len = _validate_length(length)
    h_clean = _clean_series(highs)
    l_clean = _clean_series(lows)
    c_clean = _clean_series(closes)
    n = min(len(h_clean), len(l_clean), len(c_clean))
    if n == 0:
        return []

    tr: list[float | None] = [None] * n
    for i in range(n):
        hi = h_clean[i]
        lo = l_clean[i]
        if hi is None or lo is None:
            continue
        hl = hi - lo
        if i == 0 or c_clean[i - 1] is None:
            tr[i] = hl
        else:
            prev_c = c_clean[i - 1]
            tr[i] = max(hl, abs(hi - prev_c), abs(lo - prev_c))  # type: ignore[operator]
    return rma(tr, n_len)


def bollinger(
    values: Sequence[NumberLike],
    length: int = 20,
    mult: float = 2.0,
) -> dict[str, list[float | None]]:
    """Bollinger Bands (Pine ``ta.bb``) using population standard deviation."""
    n_len = _validate_length(length)
    cleaned = _clean_series(values)
    n = len(cleaned)
    basis = sma(cleaned, n_len)
    upper: list[float | None] = [None] * n
    lower: list[float | None] = [None] * n

    if n < n_len:
        return {"basis": basis, "upper": upper, "lower": lower}

    mult_f = float(mult)
    for i in range(n_len - 1, n):
        mean = basis[i]
        if mean is None:
            continue
        window = cleaned[i - n_len + 1 : i + 1]
        variance = sum((v - mean) ** 2 for v in window) / n_len  # type: ignore[operator]
        stdev = math.sqrt(variance)
        dev = mult_f * stdev
        upper[i] = mean + dev
        lower[i] = mean - dev
    return {"basis": basis, "upper": upper, "lower": lower}


def stochastic(
    highs: Sequence[NumberLike],
    lows: Sequence[NumberLike],
    closes: Sequence[NumberLike],
    k_length: int = 14,
    k_smooth: int = 1,
    d_smooth: int = 3,
) -> dict[str, list[float | None]]:
    """Stochastic Oscillator (Pine ``ta.stoch`` + SMA smoothing)."""
    k_len = _validate_length(k_length, "k_length")
    k_sm = _validate_length(k_smooth, "k_smooth")
    d_sm = _validate_length(d_smooth, "d_smooth")

    h_clean = _clean_series(highs)
    l_clean = _clean_series(lows)
    c_clean = _clean_series(closes)
    n = min(len(h_clean), len(l_clean), len(c_clean))
    raw_k: list[float | None] = [None] * n

    for i in range(k_len - 1, n):
        c_val = c_clean[i]
        if c_val is None:
            continue
        h_win = h_clean[i - k_len + 1 : i + 1]
        l_win = l_clean[i - k_len + 1 : i + 1]
        if any(v is None for v in h_win) or any(v is None for v in l_win):
            continue
        hh = max(h_win)  # type: ignore[type-var]
        ll = min(l_win)  # type: ignore[type-var]
        span = hh - ll  # type: ignore[operator]
        if span == 0.0:
            raw_k[i] = 50.0
        else:
            raw_k[i] = 100.0 * (c_val - ll) / span  # type: ignore[operator]

    k_series = sma(raw_k, k_sm) if k_sm > 1 else raw_k
    d_series = sma(k_series, d_sm)
    return {"k": k_series, "d": d_series}


def vwap(
    highs: Sequence[NumberLike],
    lows: Sequence[NumberLike],
    closes: Sequence[NumberLike],
    volumes: Sequence[NumberLike],
    times_sec: Sequence[NumberLike] | None = None,
) -> list[float | None]:
    """Volume Weighted Average Price (Pine ``ta.vwap``).

    Resets cumulatively at each new UTC calendar day when ``times_sec`` is provided.
    """
    h_clean = _clean_series(highs)
    l_clean = _clean_series(lows)
    c_clean = _clean_series(closes)
    v_clean = _clean_series(volumes)
    n = min(len(h_clean), len(l_clean), len(c_clean), len(v_clean))
    if times_sec is not None:
        n = min(n, len(times_sec))

    out: list[float | None] = [None] * n
    cum_pv = 0.0
    cum_vol = 0.0
    current_day: int | None = None

    for i in range(n):
        if times_sec is not None:
            t_raw = _to_float(times_sec[i])
            if t_raw is not None:
                ts = int(t_raw)
                if ts > 10_000_000_000:
                    ts //= 1000
                day = ts // 86400
                if current_day is not None and day != current_day:
                    cum_pv = 0.0
                    cum_vol = 0.0
                current_day = day

        hi = h_clean[i]
        lo = l_clean[i]
        cl = c_clean[i]
        vol = v_clean[i]
        if hi is None or lo is None or cl is None or vol is None:
            out[i] = (cum_pv / cum_vol) if cum_vol > 0.0 else None
            continue

        tp = (hi + lo + cl) / 3.0
        if vol > 0.0:
            cum_pv += tp * vol
            cum_vol += vol
        out[i] = (cum_pv / cum_vol) if cum_vol > 0.0 else None
    return out


def supertrend(
    highs: Sequence[NumberLike],
    lows: Sequence[NumberLike],
    closes: Sequence[NumberLike],
    period: int = 10,
    factor: float = 3.0,
) -> dict[str, list[float | int | None]]:
    """Supertrend indicator returning ``{"supertrend": [...], "direction": [...]}``.

    ``direction`` is ``1`` for bullish (price above lower band) and ``-1`` for
    bearish (price below upper band), with ``None`` during warmup.
    """
    n_len = _validate_length(period, "period")
    factor_f = float(factor)

    h_clean = _clean_series(highs)
    l_clean = _clean_series(lows)
    c_clean = _clean_series(closes)
    n = min(len(h_clean), len(l_clean), len(c_clean))

    st_vals: list[float | None] = [None] * n
    dirs: list[int | None] = [None] * n
    if n == 0:
        return {"supertrend": st_vals, "direction": dirs}  # type: ignore[dict-item]

    atr_vals = atr(h_clean[:n], l_clean[:n], c_clean[:n], n_len)
    prev_final_upper: float | None = None
    prev_final_lower: float | None = None
    prev_dir: int | None = None
    prev_close: float | None = None

    for i in range(n):
        hi = h_clean[i]
        lo = l_clean[i]
        cl = c_clean[i]
        a = atr_vals[i]
        if hi is None or lo is None or cl is None or a is None:
            if cl is not None:
                prev_close = cl
            continue

        hl2 = (hi + lo) / 2.0
        basic_upper = hl2 + factor_f * a
        basic_lower = hl2 - factor_f * a

        if prev_final_upper is None or prev_close is None:
            final_upper = basic_upper
        elif basic_upper < prev_final_upper or prev_close > prev_final_upper:
            final_upper = basic_upper
        else:
            final_upper = prev_final_upper

        if prev_final_lower is None or prev_close is None:
            final_lower = basic_lower
        elif basic_lower > prev_final_lower or prev_close < prev_final_lower:
            final_lower = basic_lower
        else:
            final_lower = prev_final_lower

        if prev_dir is None:
            direction = 1 if cl >= hl2 else -1
        elif prev_dir == 1:
            direction = -1 if cl < final_lower else 1
        else:
            direction = 1 if cl > final_upper else -1

        st_vals[i] = final_lower if direction == 1 else final_upper
        dirs[i] = direction

        prev_final_upper = final_upper
        prev_final_lower = final_lower
        prev_dir = direction
        prev_close = cl

    return {"supertrend": st_vals, "direction": dirs}  # type: ignore[dict-item]


def _normalize_pair(
    a: Sequence[NumberLike], b: Sequence[NumberLike] | float | int
) -> tuple[list[float | None], list[float | None]]:
    a_clean = _clean_series(a)
    if isinstance(b, (int, float)) and not isinstance(b, bool):
        b_val = _to_float(b)
        b_clean: list[float | None] = [b_val] * len(a_clean)
        return a_clean, b_clean
    b_clean = _clean_series(b)  # type: ignore[arg-type]
    n = min(len(a_clean), len(b_clean))
    return a_clean[:n], b_clean[:n]


def crossover(
    a: Sequence[NumberLike], b: Sequence[NumberLike] | float | int
) -> list[bool]:
    """True on bars where series ``a`` crosses strictly above ``b`` (Pine ``ta.crossover``)."""
    a_clean, b_clean = _normalize_pair(a, b)
    n = len(a_clean)
    out = [False] * n
    for i in range(1, n):
        a0, a1 = a_clean[i - 1], a_clean[i]
        b0, b1 = b_clean[i - 1], b_clean[i]
        if a0 is None or a1 is None or b0 is None or b1 is None:
            continue
        if a0 <= b0 and a1 > b1:
            out[i] = True
    return out


def crossunder(
    a: Sequence[NumberLike], b: Sequence[NumberLike] | float | int
) -> list[bool]:
    """True on bars where series ``a`` crosses strictly below ``b`` (Pine ``ta.crossunder``)."""
    a_clean, b_clean = _normalize_pair(a, b)
    n = len(a_clean)
    out = [False] * n
    for i in range(1, n):
        a0, a1 = a_clean[i - 1], a_clean[i]
        b0, b1 = b_clean[i - 1], b_clean[i]
        if a0 is None or a1 is None or b0 is None or b1 is None:
            continue
        if a0 >= b0 and a1 < b1:
            out[i] = True
    return out


def pivothigh(
    values: Sequence[NumberLike], left: int, right: int
) -> list[float | None]:
    """Pivot high confirmed ``right`` bars after the peak (Pine ``ta.pivothigh``)."""
    l_bars = _validate_non_negative_int(left, "left")
    r_bars = _validate_non_negative_int(right, "right")
    cleaned = _clean_series(values)
    n = len(cleaned)
    out: list[float | None] = [None] * n
    if n < l_bars + r_bars + 1:
        return out

    for i in range(l_bars + r_bars, n):
        pivot_idx = i - r_bars
        pivot_val = cleaned[pivot_idx]
        if pivot_val is None:
            continue
        is_pivot = True
        for j in range(pivot_idx - l_bars, pivot_idx):
            other = cleaned[j]
            if other is None or other > pivot_val:
                is_pivot = False
                break
        if not is_pivot:
            continue
        for j in range(pivot_idx + 1, pivot_idx + r_bars + 1):
            other = cleaned[j]
            if other is None or other >= pivot_val:
                is_pivot = False
                break
        if is_pivot:
            out[i] = pivot_val
    return out


def pivotlow(
    values: Sequence[NumberLike], left: int, right: int
) -> list[float | None]:
    """Pivot low confirmed ``right`` bars after the trough (Pine ``ta.pivotlow``)."""
    l_bars = _validate_non_negative_int(left, "left")
    r_bars = _validate_non_negative_int(right, "right")
    cleaned = _clean_series(values)
    n = len(cleaned)
    out: list[float | None] = [None] * n
    if n < l_bars + r_bars + 1:
        return out

    for i in range(l_bars + r_bars, n):
        pivot_idx = i - r_bars
        pivot_val = cleaned[pivot_idx]
        if pivot_val is None:
            continue
        is_pivot = True
        for j in range(pivot_idx - l_bars, pivot_idx):
            other = cleaned[j]
            if other is None or other < pivot_val:
                is_pivot = False
                break
        if not is_pivot:
            continue
        for j in range(pivot_idx + 1, pivot_idx + r_bars + 1):
            other = cleaned[j]
            if other is None or other <= pivot_val:
                is_pivot = False
                break
        if is_pivot:
            out[i] = pivot_val
    return out


__all__ = [
    "sma",
    "ema",
    "rma",
    "wma",
    "rsi",
    "macd",
    "atr",
    "bollinger",
    "stochastic",
    "vwap",
    "supertrend",
    "crossover",
    "crossunder",
    "pivothigh",
    "pivotlow",
]
