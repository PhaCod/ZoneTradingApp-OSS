"""Zero-dependency portfolio allocation optimizers (stdlib only).

Implements Equal Weight, Inverse Volatility, Risk Parity (ERC), Minimum Variance,
and Maximum Sharpe Ratio allocators with exact Euclidean simplex/box projection.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal

AllocationMethod = Literal[
    "equal_weight",
    "inverse_volatility",
    "risk_parity",
    "min_variance",
    "max_sharpe",
]


@dataclass(frozen=True)
class AllocationPlan:
    method: AllocationMethod
    weights: dict[str, float]
    expected_return_annual: float | None
    expected_volatility_annual: float | None
    expected_sharpe: float | None
    risk_contributions: dict[str, float]
    iterations: int = 0
    converged: bool = True

    def payload(self) -> dict[str, Any]:
        return {
            "method": self.method,
            "weights": dict(self.weights),
            "expectedReturnAnnual": self.expected_return_annual,
            "expectedVolatilityAnnual": self.expected_volatility_annual,
            "expectedSharpe": self.expected_sharpe,
            "riskContributions": dict(self.risk_contributions),
            "iterations": self.iterations,
            "converged": self.converged,
        }


def _finite_or_none(value: float | None) -> float | None:
    if value is None:
        return None
    val = float(value)
    return val if math.isfinite(val) else None


def project_weights(
    weights: Sequence[float],
    min_weight: float = 0.0,
    max_weight: float = 1.0,
) -> list[float]:
    """Euclidean projection onto the bounded simplex ``{x : sum(x) == 1, min_weight <= x_i <= max_weight}``."""

    n = len(weights)
    if n == 0:
        return []

    low = float(min_weight)
    high = float(max_weight)
    if not math.isfinite(low) or not math.isfinite(high):
        raise ValueError("min_weight and max_weight must be finite numbers.")
    if low > high + 1e-12:
        raise ValueError(f"min_weight ({low}) cannot exceed max_weight ({high}).")
    if low * n > 1.0 + 1e-9:
        raise ValueError(
            f"Infeasible bounds: min_weight ({low}) * n ({n}) > 1.0."
        )
    if high * n < 1.0 - 1e-9:
        raise ValueError(
            f"Infeasible bounds: max_weight ({high}) * n ({n}) < 1.0."
        )

    if abs(low * n - 1.0) <= 1e-12:
        return [1.0 / n for _ in range(n)]
    if abs(high * n - 1.0) <= 1e-12:
        return [1.0 / n for _ in range(n)]

    w = [float(x) if math.isfinite(float(x)) else 0.0 for x in weights]
    if n == 1:
        return [1.0]

    # Solve sum_i clip(w_i - lam, low, high) == 1.0 via bisection.
    lam_lo = min(val - high for val in w) - 1.0
    lam_hi = max(val - low for val in w) + 1.0

    for _ in range(100):
        lam_mid = 0.5 * (lam_lo + lam_hi)
        total = 0.0
        for val in w:
            x = val - lam_mid
            if x < low:
                x = low
            elif x > high:
                x = high
            total += x
        if abs(total - 1.0) <= 1e-13:
            lam_lo = lam_hi = lam_mid
            break
        if total > 1.0:
            lam_lo = lam_mid
        else:
            lam_hi = lam_mid

    lam = 0.5 * (lam_lo + lam_hi)
    projected = [min(high, max(low, val - lam)) for val in w]

    # Distribute any residual floating-point error across slack coordinates.
    residual = 1.0 - sum(projected)
    if abs(residual) > 1e-15:
        for _ in range(5):
            if residual > 0.0:
                slack_indices = [i for i, x in enumerate(projected) if high - x > 1e-14]
            else:
                slack_indices = [i for i, x in enumerate(projected) if x - low > 1e-14]
            if not slack_indices:
                break
            step = residual / len(slack_indices)
            for idx in slack_indices:
                projected[idx] = min(high, max(low, projected[idx] + step))
            residual = 1.0 - sum(projected)
            if abs(residual) <= 1e-15:
                break

    return projected


def _align_return_series(
    return_series: Mapping[str, Sequence[float]],
) -> tuple[list[str], list[list[float]]]:
    """Align return series to a common tail length and drop any timestamps with non-finite values."""

    symbols = [str(sym) for sym in return_series.keys() if str(sym).strip()]
    if not symbols:
        return [], []

    raw_lists: list[list[float]] = []
    for sym in symbols:
        seq = return_series[sym]
        raw_lists.append([float(v) for v in seq])

    min_len = min((len(seq) for seq in raw_lists), default=0)
    if min_len == 0:
        return symbols, [[] for _ in symbols]

    tails = [seq[-min_len:] for seq in raw_lists]
    aligned: list[list[float]] = [[] for _ in symbols]
    for t in range(min_len):
        if all(math.isfinite(tails[i][t]) for i in range(len(symbols))):
            for i in range(len(symbols)):
                aligned[i].append(tails[i][t])

    return symbols, aligned


def _compute_mean_and_cov(
    aligned: list[list[float]],
) -> tuple[list[float] | None, list[list[float]] | None]:
    """Compute per-period sample means and sample covariance matrix (ddof=1)."""

    n = len(aligned)
    if n == 0:
        return None, None
    t_len = len(aligned[0])
    if t_len == 0:
        return None, None

    means = [sum(series) / t_len for series in aligned]
    if t_len < 2:
        return means, None

    denom = float(t_len - 1)
    cov = [[0.0] * n for _ in range(n)]
    for i in range(n):
        mi = means[i]
        si = aligned[i]
        for j in range(i, n):
            mj = means[j]
            sj = aligned[j]
            total = 0.0
            for t in range(t_len):
                total += (si[t] - mi) * (sj[t] - mj)
            c_ij = total / denom
            if not math.isfinite(c_ij):
                c_ij = 0.0
            cov[i][j] = c_ij
            cov[j][i] = c_ij
    return means, cov


def _mat_vec(mat: list[list[float]], vec: list[float]) -> list[float]:
    n = len(vec)
    out = [0.0] * n
    for i in range(n):
        row = mat[i]
        s = 0.0
        for j in range(n):
            s += row[j] * vec[j]
        out[i] = s
    return out


def _dot(a: Sequence[float], b: Sequence[float]) -> float:
    return sum(x * y for x, y in zip(a, b))


def _quad_form(vec: list[float], mat: list[list[float]]) -> float:
    val = _dot(vec, _mat_vec(mat, vec))
    if val < 0.0 and val > -1e-14:
        return 0.0
    return max(0.0, val)


def _max_eigenvalue_estimate(mat: list[list[float]], iters: int = 20) -> float:
    n = len(mat)
    if n == 0:
        return 1.0
    v = [1.0 / math.sqrt(n)] * n
    lam = 0.0
    for _ in range(iters):
        mv = _mat_vec(mat, v)
        norm = math.sqrt(sum(x * x for x in mv))
        if norm <= 1e-18 or not math.isfinite(norm):
            break
        v = [x / norm for x in mv]
        lam = _dot(v, _mat_vec(mat, v))
    if not math.isfinite(lam) or lam <= 1e-15:
        frob = math.sqrt(sum(c * c for row in mat for c in row))
        return max(frob, 1e-12)
    return lam


def _build_plan(
    method: AllocationMethod,
    symbols: list[str],
    weights_vec: list[float],
    means: list[float] | None,
    cov: list[list[float]] | None,
    *,
    periods_per_year: float = 252.0,
    risk_free_rate_annual: float = 0.0,
    iterations: int = 0,
    converged: bool = True,
) -> AllocationPlan:
    if not symbols:
        return AllocationPlan(
            method=method,
            weights={},
            expected_return_annual=None,
            expected_volatility_annual=None,
            expected_sharpe=None,
            risk_contributions={},
            iterations=iterations,
            converged=converged,
        )

    weights_dict = {sym: float(w) for sym, w in zip(symbols, weights_vec)}
    ppy = float(periods_per_year) if math.isfinite(periods_per_year) and periods_per_year > 0 else 252.0
    rf = float(risk_free_rate_annual) if math.isfinite(risk_free_rate_annual) else 0.0

    exp_ret_ann: float | None = None
    if means is not None:
        exp_ret_ann = _finite_or_none(_dot(weights_vec, means) * ppy)

    exp_vol_ann: float | None = None
    exp_sharpe: float | None = None
    risk_contribs: dict[str, float] = {sym: 0.0 for sym in symbols}

    if cov is not None:
        sigma_w = _mat_vec(cov, weights_vec)
        port_var = _dot(weights_vec, sigma_w)
        if port_var < 0.0 and port_var > -1e-14:
            port_var = 0.0
        if port_var > 1e-24 and math.isfinite(port_var):
            exp_vol_ann = _finite_or_none(math.sqrt(port_var * ppy))
            risk_contribs = {
                sym: float((weights_vec[i] * sigma_w[i]) / port_var)
                for i, sym in enumerate(symbols)
            }
            if exp_ret_ann is not None and exp_vol_ann is not None and exp_vol_ann > 1e-15:
                exp_sharpe = _finite_or_none((exp_ret_ann - rf) / exp_vol_ann)
        else:
            exp_vol_ann = 0.0

    return AllocationPlan(
        method=method,
        weights=weights_dict,
        expected_return_annual=exp_ret_ann,
        expected_volatility_annual=exp_vol_ann,
        expected_sharpe=exp_sharpe,
        risk_contributions=risk_contribs,
        iterations=iterations,
        converged=converged,
    )


def equal_weight(
    symbols: Sequence[str],
    *,
    return_series: Mapping[str, Sequence[float]] | None = None,
    periods_per_year: float = 252.0,
    risk_free_rate_annual: float = 0.0,
) -> AllocationPlan:
    """Allocate equal ``1 / N`` weights across ``symbols``."""

    unique_symbols: list[str] = []
    seen: set[str] = set()
    for sym in symbols:
        key = str(sym).strip()
        if key and key not in seen:
            seen.add(key)
            unique_symbols.append(key)

    if not unique_symbols:
        return _build_plan("equal_weight", [], [], None, None, iterations=0, converged=True)

    n = len(unique_symbols)
    w = project_weights([1.0 / n] * n, 0.0, 1.0)

    means: list[float] | None = None
    cov: list[list[float]] | None = None
    if return_series is not None and all(sym in return_series for sym in unique_symbols):
        ordered_series = {sym: return_series[sym] for sym in unique_symbols}
        _, aligned = _align_return_series(ordered_series)
        means, cov = _compute_mean_and_cov(aligned)

    return _build_plan(
        "equal_weight",
        unique_symbols,
        w,
        means,
        cov,
        periods_per_year=periods_per_year,
        risk_free_rate_annual=risk_free_rate_annual,
        iterations=1,
        converged=True,
    )


def inverse_volatility(
    return_series: Mapping[str, Sequence[float]],
    *,
    min_weight: float = 0.0,
    max_weight: float = 1.0,
    periods_per_year: float = 252.0,
    risk_free_rate_annual: float = 0.0,
) -> AllocationPlan:
    """Allocate weights inversely proportional to each asset's return volatility."""

    symbols, aligned = _align_return_series(return_series)
    n = len(symbols)
    if n == 0:
        return _build_plan("inverse_volatility", [], [], None, None, iterations=0, converged=True)

    means, cov = _compute_mean_and_cov(aligned)
    if cov is None:
        w = project_weights([1.0 / n] * n, min_weight, max_weight)
        return _build_plan(
            "inverse_volatility",
            symbols,
            w,
            means,
            cov,
            periods_per_year=periods_per_year,
            risk_free_rate_annual=risk_free_rate_annual,
            iterations=1,
            converged=True,
        )

    vols = [math.sqrt(max(0.0, cov[i][i])) for i in range(n)]
    positive_vols = [v for v in vols if v > 1e-12]
    if not positive_vols:
        raw = [1.0 / n] * n
    else:
        floor_vol = min(positive_vols) * 0.1
        inv = [1.0 / max(v, floor_vol) for v in vols]
        total_inv = sum(inv)
        raw = [x / total_inv for x in inv] if total_inv > 0.0 else [1.0 / n] * n

    w = project_weights(raw, min_weight, max_weight)
    return _build_plan(
        "inverse_volatility",
        symbols,
        w,
        means,
        cov,
        periods_per_year=periods_per_year,
        risk_free_rate_annual=risk_free_rate_annual,
        iterations=1,
        converged=True,
    )


def risk_parity(
    return_series: Mapping[str, Sequence[float]],
    *,
    min_weight: float = 0.0,
    max_weight: float = 1.0,
    max_iter: int = 500,
    tol: float = 1e-8,
    periods_per_year: float = 252.0,
    risk_free_rate_annual: float = 0.0,
) -> AllocationPlan:
    """Equal Risk Contribution (ERC) portfolio via cyclical coordinate descent with box projection."""

    symbols, aligned = _align_return_series(return_series)
    n = len(symbols)
    if n == 0:
        return _build_plan("risk_parity", [], [], None, None, iterations=0, converged=True)

    means, cov = _compute_mean_and_cov(aligned)
    if cov is None or n == 1:
        w = project_weights([1.0 / n] * n, min_weight, max_weight)
        return _build_plan(
            "risk_parity",
            symbols,
            w,
            means,
            cov,
            periods_per_year=periods_per_year,
            risk_free_rate_annual=risk_free_rate_annual,
            iterations=1,
            converged=True,
        )

    # Regularize slightly for numerical stability if any variance is near zero.
    avg_var = sum(max(0.0, cov[i][i]) for i in range(n)) / n
    ridge = max(avg_var * 1e-10, 1e-14)
    reg_cov = [
        [cov[i][j] + (ridge if i == j else 0.0) for j in range(n)]
        for i in range(n)
    ]

    budget = 1.0 / n
    y = [1.0 / math.sqrt(max(reg_cov[i][i], 1e-14)) for i in range(n)]
    sigma_y = _mat_vec(reg_cov, y)

    iters_used = 0
    converged = False
    limit = max(1, int(max_iter))

    # Phase 1: Exact Cyclical Coordinate Descent for unconstrained ERC.
    for it in range(1, limit + 1):
        iters_used = it
        max_diff = 0.0
        for i in range(n):
            a_i = reg_cov[i][i]
            if a_i <= 1e-18:
                continue
            c_i = sigma_y[i] - a_i * y[i]
            disc = c_i * c_i + 4.0 * a_i * budget
            y_new = (-c_i + math.sqrt(max(0.0, disc))) / (2.0 * a_i)
            y_new = max(y_new, 1e-15)
            delta = y_new - y[i]
            if abs(delta) > 0.0:
                y[i] = y_new
                for k in range(n):
                    sigma_y[k] += reg_cov[k][i] * delta
            if abs(delta) / max(1.0, abs(y_new)) > max_diff:
                max_diff = abs(delta) / max(1.0, abs(y_new))
        if max_diff < tol:
            converged = True
            break

    sum_y = sum(y)
    w_unconstrained = [v / sum_y for v in y] if sum_y > 0.0 else [1.0 / n] * n

    within_bounds = all(
        min_weight - 1e-10 <= x <= max_weight + 1e-10 for x in w_unconstrained
    )
    if within_bounds:
        w = project_weights(w_unconstrained, min_weight, max_weight)
    else:
        # Phase 2: Box-constrained damped multiplicative risk-budget updates.
        w = project_weights(w_unconstrained, min_weight, max_weight)
        converged = False
        for it in range(1, limit + 1):
            iters_used = it
            sw = _mat_vec(reg_cov, w)
            pvar = _dot(w, sw)
            if pvar <= 1e-24:
                break
            w_candidate = [0.0] * n
            for i in range(n):
                rc_i = (w[i] * sw[i]) / pvar
                if rc_i > 1e-12:
                    factor = (budget / rc_i) ** 0.5
                    w_candidate[i] = w[i] * min(2.0, max(0.5, factor))
                else:
                    w_candidate[i] = max(w[i], budget * 0.5)
            w_next = project_weights(w_candidate, min_weight, max_weight)
            max_diff = max(abs(a - b) for a, b in zip(w_next, w))
            w = w_next
            if max_diff < tol:
                converged = True
                break

    return _build_plan(
        "risk_parity",
        symbols,
        w,
        means,
        cov,
        periods_per_year=periods_per_year,
        risk_free_rate_annual=risk_free_rate_annual,
        iterations=iters_used,
        converged=converged,
    )


def min_variance(
    return_series: Mapping[str, Sequence[float]],
    *,
    min_weight: float = 0.0,
    max_weight: float = 1.0,
    max_iter: int = 500,
    tol: float = 1e-8,
    periods_per_year: float = 252.0,
    risk_free_rate_annual: float = 0.0,
) -> AllocationPlan:
    """Global Minimum Variance portfolio via accelerated projected gradient descent."""

    symbols, aligned = _align_return_series(return_series)
    n = len(symbols)
    if n == 0:
        return _build_plan("min_variance", [], [], None, None, iterations=0, converged=True)

    means, cov = _compute_mean_and_cov(aligned)
    if cov is None or n == 1:
        w = project_weights([1.0 / n] * n, min_weight, max_weight)
        return _build_plan(
            "min_variance",
            symbols,
            w,
            means,
            cov,
            periods_per_year=periods_per_year,
            risk_free_rate_annual=risk_free_rate_annual,
            iterations=1,
            converged=True,
        )

    # Start from inverse-volatility weights (and compare against equal-weight).
    w_eq = project_weights([1.0 / n] * n, min_weight, max_weight)
    vols = [math.sqrt(max(0.0, cov[i][i])) for i in range(n)]
    pos_vols = [v for v in vols if v > 1e-12]
    if pos_vols:
        floor_v = min(pos_vols) * 0.1
        inv = [1.0 / max(v, floor_v) for v in vols]
        s_inv = sum(inv)
        w0 = project_weights([x / s_inv for x in inv], min_weight, max_weight)
    else:
        w0 = list(w_eq)

    best_w = w0 if _quad_form(w0, cov) <= _quad_form(w_eq, cov) else w_eq
    best_var = _quad_form(best_w, cov)

    lip = _max_eigenvalue_estimate(cov)
    step = 1.0 / max(lip, 1e-12)

    w = list(best_w)
    y = list(best_w)
    t_mom = 1.0
    iters_used = 0
    converged = False
    limit = max(1, int(max_iter))

    for it in range(1, limit + 1):
        iters_used = it
        grad = _mat_vec(cov, y)
        w_next = project_weights(
            [y[i] - step * grad[i] for i in range(n)],
            min_weight,
            max_weight,
        )
        var_next = _quad_form(w_next, cov)
        if var_next < best_var:
            best_var = var_next
            best_w = list(w_next)

        diff = max(abs(a - b) for a, b in zip(w_next, w))
        if diff < tol:
            w = w_next
            converged = True
            break

        # Adaptive restart if momentum overshoots.
        if _dot([y[i] - w_next[i] for i in range(n)], [w_next[i] - w[i] for i in range(n)]) > 0.0:
            t_mom = 1.0
            y = list(w_next)
        else:
            t_next = 0.5 * (1.0 + math.sqrt(1.0 + 4.0 * t_mom * t_mom))
            beta = (t_mom - 1.0) / t_next
            y = [w_next[i] + beta * (w_next[i] - w[i]) for i in range(n)]
            t_mom = t_next

        w = w_next

    return _build_plan(
        "min_variance",
        symbols,
        best_w,
        means,
        cov,
        periods_per_year=periods_per_year,
        risk_free_rate_annual=risk_free_rate_annual,
        iterations=iters_used,
        converged=converged,
    )


def max_sharpe(
    return_series: Mapping[str, Sequence[float]],
    *,
    risk_free_rate_annual: float = 0.0,
    periods_per_year: float = 252.0,
    min_weight: float = 0.0,
    max_weight: float = 1.0,
    max_iter: int = 500,
    tol: float = 1e-8,
) -> AllocationPlan:
    """Maximum Sharpe Ratio portfolio via multi-start projected gradient ascent with backtracking."""

    symbols, aligned = _align_return_series(return_series)
    n = len(symbols)
    if n == 0:
        return _build_plan("max_sharpe", [], [], None, None, iterations=0, converged=True)

    means, cov = _compute_mean_and_cov(aligned)
    if means is None or cov is None or n == 1:
        w = project_weights([1.0 / n] * n, min_weight, max_weight)
        return _build_plan(
            "max_sharpe",
            symbols,
            w,
            means,
            cov,
            periods_per_year=periods_per_year,
            risk_free_rate_annual=risk_free_rate_annual,
            iterations=1,
            converged=True,
        )

    ppy = float(periods_per_year) if math.isfinite(periods_per_year) and periods_per_year > 0 else 252.0
    rf = float(risk_free_rate_annual) if math.isfinite(risk_free_rate_annual) else 0.0

    excess_ann = [m * ppy - rf for m in means]
    cov_ann = [[cov[i][j] * ppy for j in range(n)] for i in range(n)]

    def _sharpe_and_grad(w_vec: list[float]) -> tuple[float | None, list[float] | None]:
        sw = _mat_vec(cov_ann, w_vec)
        var_ann = _dot(w_vec, sw)
        if var_ann <= 1e-20 or not math.isfinite(var_ann):
            return None, None
        vol_ann = math.sqrt(var_ann)
        num = _dot(excess_ann, w_vec)
        sr = num / vol_ann
        inv_vol = 1.0 / vol_ann
        inv_vol3 = inv_vol / var_ann
        grad = [excess_ann[i] * inv_vol - num * sw[i] * inv_vol3 for i in range(n)]
        return sr, grad

    # Build deterministic multi-start candidates.
    w_eq = project_weights([1.0 / n] * n, min_weight, max_weight)
    candidates: list[list[float]] = [w_eq]

    vols_ann = [math.sqrt(max(0.0, cov_ann[i][i])) for i in range(n)]
    pos_vols = [v for v in vols_ann if v > 1e-12]
    if pos_vols:
        floor_v = min(pos_vols) * 0.1
        inv_v = [1.0 / max(v, floor_v) for v in vols_ann]
        s_inv = sum(inv_v)
        candidates.append(project_weights([x / s_inv for x in inv_v], min_weight, max_weight))

    # Candidate 3: proportional to positive excess return / variance (heuristic unconstrained tangency).
    pos_scores = [
        max(0.0, excess_ann[i]) / max(cov_ann[i][i], 1e-12)
        for i in range(n)
    ]
    if sum(pos_scores) > 1e-12:
        s_pos = sum(pos_scores)
        candidates.append(project_weights([x / s_pos for x in pos_scores], min_weight, max_weight))

    # Candidate 4: concentrated on highest single-asset Sharpe ratio.
    best_asset_idx = 0
    best_asset_sr = -math.inf
    for i in range(n):
        v_i = vols_ann[i]
        sr_i = (excess_ann[i] / v_i) if v_i > 1e-12 else -math.inf
        if sr_i > best_asset_sr:
            best_asset_sr = sr_i
            best_asset_idx = i
    one_hot = [1.0 if i == best_asset_idx else 0.0 for i in range(n)]
    candidates.append(project_weights(one_hot, min_weight, max_weight))

    best_w = list(w_eq)
    best_sr, _ = _sharpe_and_grad(best_w)
    if best_sr is None:
        return _build_plan(
            "max_sharpe",
            symbols,
            best_w,
            means,
            cov,
            periods_per_year=ppy,
            risk_free_rate_annual=rf,
            iterations=1,
            converged=True,
        )

    total_iters = 0
    any_converged = False
    per_start_limit = max(20, int(max_iter))

    for start in candidates:
        w = list(start)
        sr, grad = _sharpe_and_grad(w)
        if sr is None or grad is None:
            continue
        if sr > best_sr:
            best_sr = sr
            best_w = list(w)

        step = 0.5
        for _ in range(per_start_limit):
            total_iters += 1
            grad_norm = math.sqrt(sum(g * g for g in grad))
            if grad_norm <= 1e-14 or not math.isfinite(grad_norm):
                any_converged = True
                break

            # Normalized direction for scale-invariant line search.
            direction = [g / grad_norm for g in grad]
            improved = False
            trial_step = step
            w_next = w
            sr_next = sr

            for _ in range(25):
                cand = project_weights(
                    [w[i] + trial_step * direction[i] for i in range(n)],
                    min_weight,
                    max_weight,
                )
                cand_sr, _ = _sharpe_and_grad(cand)
                if cand_sr is not None and cand_sr > sr + 1e-12:
                    w_next = cand
                    sr_next = cand_sr
                    improved = True
                    break
                trial_step *= 0.5
                if trial_step < 1e-10:
                    break

            if not improved:
                any_converged = True
                break

            diff = max(abs(a - b) for a, b in zip(w_next, w))
            w = w_next
            sr = sr_next
            step = min(1.0, trial_step * 1.5)

            if sr > best_sr:
                best_sr = sr
                best_w = list(w)

            if diff < tol:
                any_converged = True
                break

            _, grad = _sharpe_and_grad(w)
            if grad is None:
                break

    return _build_plan(
        "max_sharpe",
        symbols,
        best_w,
        means,
        cov,
        periods_per_year=ppy,
        risk_free_rate_annual=rf,
        iterations=total_iters,
        converged=any_converged,
    )
