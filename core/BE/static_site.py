from pathlib import Path


def resolve_frontend_file(path: str, root: Path) -> Path | None:
    if path.split("/", 1)[0].lower() in {"api", "ws"}:
        return None

    site_root = root.resolve()
    candidate = (site_root / path).resolve()
    try:
        candidate.relative_to(site_root)
    except ValueError:
        return None

    if candidate.is_file():
        return candidate

    if Path(path).suffix:
        return None

    index = site_root / "index.html"
    return index if index.is_file() else None
