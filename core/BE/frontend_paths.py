"""Locate the shipped web UI independently of cwd and old runtime settings.

Valid explicit overrides are preserved. A packaged app can recover from a stale
override using its own frontend; source hosts keep their explicit path semantics.
No config or account data is changed while resolving a path.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

DEFAULT_FRONTEND_DIR = Path(__file__).resolve().parents[2] / "ZoneTrading" / "dist"


def frontend_candidates(preferred: str | Path | None = None) -> tuple[Path, ...]:
    roots: list[Path] = []
    if preferred:
        roots.append(Path(preferred))
    if getattr(sys, "frozen", False):
        bundle = getattr(sys, "_MEIPASS", None)
        if bundle:
            roots.append(Path(bundle) / "frontend")
        app_dir = Path(sys.executable).resolve().parent
        roots.extend((app_dir / "_internal" / "frontend", app_dir / "frontend"))
    elif not roots:
        roots.append(DEFAULT_FRONTEND_DIR)
    unique: dict[str, Path] = {}
    for root in roots:
        unique.setdefault(os.path.normcase(os.path.abspath(root)), root)
    return tuple(unique.values())


def resolve_frontend_dir(preferred: str | Path | None = None) -> Path:
    roots = frontend_candidates(preferred)
    for root in roots:
        if (root / "index.html").is_file():
            return root
    # Retain the intended location for diagnostics; never search arbitrary cwd.
    return roots[0]


def missing_frontend_detail() -> str:
    if getattr(sys, "frozen", False):
        return (
            "Frontend files are missing from this application. Restore the complete "
            "ZoneTradingServer folder (including _internal/frontend), then restart."
        )
    return (
        "Frontend build not found. Run npm run build in ZoneTrading, or set "
        "ZONETRADING_FRONTEND_DIST to the built frontend folder."
    )
