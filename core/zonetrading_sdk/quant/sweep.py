"""Zero-dependency bounded parameter sweep with stability plateau detection."""

from __future__ import annotations

import itertools
import math
import statistics
import time
from collections.abc import Callable
from typing import Any


def _extract_score(metrics: dict[str, Any], score_key: str) -> float | None:
    if not isinstance(metrics, dict):
        return None
    raw = metrics.get(score_key)
    if raw is None:
        return None
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return None
    return val if math.isfinite(val) else None


def _select_stability_plateau(
    evaluated_entries: list[dict[str, Any]],
    coords_by_index: list[tuple[int, ...]],
) -> dict[str, Any] | None:
    """Identify the most stable high-scoring parameter neighborhood (Chebyshev distance <= 1)."""

    valid_indices = [
        idx
        for idx, entry in enumerate(evaluated_entries)
        if entry["score"] is not None
    ]
    if not valid_indices:
        return None

    best_plateau: dict[str, Any] | None = None
    best_stability: float | None = None

    for idx in valid_indices:
        coord = coords_by_index[idx]
        neighbor_entries: list[dict[str, Any]] = []
        for other_idx in valid_indices:
            other_coord = coords_by_index[other_idx]
            if all(abs(a - b) <= 1 for a, b in zip(coord, other_coord)):
                neighbor_entries.append(evaluated_entries[other_idx])

        scores = [float(e["score"]) for e in neighbor_entries]
        mean_score = statistics.fmean(scores)
        min_score = min(scores)
        std_score = statistics.stdev(scores) if len(scores) > 1 else 0.0
        # Reward high neighborhood mean and low variance; penalize isolated spikes.
        stability_score = mean_score - 0.5 * std_score

        if best_stability is None or stability_score > best_stability:
            best_stability = stability_score
            best_plateau = {
                "centerParams": dict(evaluated_entries[idx]["params"]),
                "centerScore": evaluated_entries[idx]["score"],
                "neighborhoodMeanScore": round(mean_score, 6),
                "neighborhoodMinScore": round(min_score, 6),
                "neighborhoodStd": round(std_score, 6),
                "neighborhoodSize": len(neighbor_entries),
                "stabilityScore": round(stability_score, 6),
                "neighbors": [dict(e["params"]) for e in neighbor_entries],
            }

    return best_plateau


def parameter_sweep(
    param_grid: dict[str, list[Any]],
    evaluator: Callable[[dict[str, Any]], dict[str, Any]],
    *,
    max_combinations: int = 100,
    timeout_sec: float = 30.0,
    score_key: str = "sharpe",
) -> dict[str, Any]:
    """Run a grid sweep with hard combination and wall-clock time budgets."""

    if max_combinations < 0:
        raise ValueError("max_combinations must be >= 0.")
    if timeout_sec <= 0.0:
        raise ValueError("timeout_sec must be > 0.")

    keys = list(param_grid.keys())
    value_lists = [list(param_grid[k]) for k in keys]
    if not keys or any(len(vals) == 0 for vals in value_lists):
        return {
            "evaluated": 0,
            "truncated": False,
            "timedOut": False,
            "bestParams": None,
            "bestScore": None,
            "results": [],
            "stabilityPlateau": None,
        }

    total_combos = 1
    for vals in value_lists:
        total_combos *= len(vals)

    truncated = total_combos > max_combinations
    timed_out = False
    started = time.monotonic()

    results: list[dict[str, Any]] = []
    coords: list[tuple[int, ...]] = []
    best_params: dict[str, Any] | None = None
    best_score: float | None = None

    index_ranges = [range(len(vals)) for vals in value_lists]
    for combo_num, coord in enumerate(itertools.product(*index_ranges)):
        if combo_num >= max_combinations:
            break
        if (time.monotonic() - started) >= timeout_sec:
            timed_out = True
            break

        params = {k: value_lists[i][coord[i]] for i, k in enumerate(keys)}
        metrics = evaluator(params)
        score = _extract_score(metrics, score_key)

        results.append(
            {
                "params": params,
                "metrics": metrics,
                "score": score,
            }
        )
        coords.append(coord)

        if score is not None and (best_score is None or score > best_score):
            best_score = score
            best_params = dict(params)

        if (time.monotonic() - started) >= timeout_sec and (combo_num + 1) < min(
            total_combos, max_combinations
        ):
            timed_out = True
            break

    plateau = _select_stability_plateau(results, coords)
    return {
        "evaluated": len(results),
        "truncated": truncated,
        "timedOut": timed_out,
        "bestParams": best_params,
        "bestScore": best_score,
        "results": results,
        "stabilityPlateau": plateau,
    }
