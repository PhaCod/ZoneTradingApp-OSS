"""Compile ZoneTrading's own Python packages to native extension modules.

The frozen app should not ship readable or easily decompiled Python. This copies
the Core ``BE`` package and the desktop ``zonetrading_server`` package into a
staging folder, compiles every module (tests excluded) to a ``.pyd`` with Cython,
and deletes the Python sources and generated C files from the staging copy.
Package ``__init__.py`` files stay as Python because they only expose names.
The original repositories are never modified.

Usage (run with the build venv's Python, MSVC available):
    python tools/compile_sources.py --out build/compiled [--with-tests]

``--with-tests`` also copies the Core ``test_*.py`` modules (uncompiled) so the
unit tests can run against the compiled package before it is frozen.
"""

from __future__ import annotations

import argparse
import ast
import os
import shutil
import sys
from pathlib import Path

DESKTOP = Path(__file__).resolve().parents[1]
CORE = DESKTOP.parent
PACKAGES = {"BE": CORE / "BE", "zonetrading_server": DESKTOP / "zonetrading_server"}
# Runtime state that may sit beside the sources in a developer checkout.
SKIP_NAMES = {"__pycache__", ".forex_factory_archive", ".breakeven_triggers.json"}
SKIP_SUFFIXES = {".sqlite3", ".log", ".pyc", ".c", ".pyd"}


def is_test(path: Path) -> bool:
    return path.name.startswith("test_") and path.suffix == ".py"


def copy_package(source: Path, target: Path, with_tests: bool) -> None:
    for item in source.rglob("*"):
        relative = item.relative_to(source)
        if any(part in SKIP_NAMES for part in relative.parts):
            continue
        if item.is_dir() or item.suffix in SKIP_SUFFIXES or "-wal" in item.name:
            continue
        if is_test(item) and not with_tests:
            continue
        destination = target / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(item, destination)


def compiled_modules(root: Path) -> list[Path]:
    return sorted(
        path
        for package in PACKAGES
        for path in (root / package).rglob("*.py")
        if path.name != "__init__.py" and not is_test(path)
        # Third-party files ship unmodified (pinned hashes, licenses).
        and "vendor" not in path.relative_to(root).parts
    )


def external_imports(root: Path) -> list[str]:
    """Imports of the compiled modules, for PyInstaller (it cannot read .pyd)."""
    found: set[str] = set()
    for path in compiled_modules(root):
        tree = ast.parse(path.read_text(encoding="utf-8-sig"), str(path))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                found.update(alias.name for alias in node.names)
            elif isinstance(node, ast.ImportFrom) and node.module and not node.level:
                found.add(node.module)
                # "from tkinter import messagebox" may name a submodule.
                found.update(f"{node.module}.{alias.name}" for alias in node.names)
    own = tuple(PACKAGES)
    return sorted(name for name in found if name.split(".")[0] not in own)


def compile_all(root: Path, jobs: int) -> None:
    from Cython.Build import cythonize
    from setuptools import Extension, setup

    modules = compiled_modules(root)
    extensions = [
        Extension(
            ".".join(path.relative_to(root).with_suffix("").parts),
            [str(path.relative_to(root))],
        )
        for path in modules
    ]
    previous = Path.cwd()
    os.chdir(root)
    try:
        setup(
            name="zonetrading-compiled",
            ext_modules=cythonize(
                extensions,
                nthreads=jobs,
                quiet=True,
                compiler_directives={
                    "language_level": 3,
                    # FastAPI and pydantic inspect signatures and annotations.
                    "binding": True,
                    "embedsignature": True,
                    "annotation_typing": False,
                    "always_allow_keywords": True,
                },
            ),
            script_args=[
                "build_ext",
                "--inplace",
                "--build-temp",
                "_temp",
                "-j",
                str(jobs),
            ],
        )
    finally:
        os.chdir(previous)
    missing = [
        path for path in modules if not list(path.parent.glob(f"{path.stem}.*.pyd"))
    ]
    if missing:
        raise SystemExit(f"Not compiled: {', '.join(map(str, missing))}")
    for path in modules:
        path.unlink()
        path.with_suffix(".c").unlink(missing_ok=True)
    shutil.rmtree(root / "_temp", ignore_errors=True)
    shutil.rmtree(root / "build", ignore_errors=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--with-tests", action="store_true")
    parser.add_argument("--jobs", type=int, default=os.cpu_count() or 4)
    args = parser.parse_args()
    root = args.out.resolve()
    if root.exists():
        shutil.rmtree(root)
    for name, source in PACKAGES.items():
        copy_package(source, root / name, args.with_tests)
    imports = external_imports(root)
    (root / "external_imports.txt").write_text(
        "\n".join(imports) + "\n", encoding="utf-8"
    )
    compile_all(root, args.jobs)
    print(f"Compiled {sys.version.split()[0]} packages into {root}")


if __name__ == "__main__":
    main()
