#!/usr/bin/env python3
"""Unified Agent Verification Gate CLI for ZoneTradingApp (Issue #79).

Runs targeted or full verification suites across ``sdk``, ``be``, ``mcp``, and ``web``
scopes using pure Python stdlib, emitting a structured JSON scorecard and/or a
readable Markdown summary.
"""

from __future__ import annotations

import argparse
from dataclasses import asdict, dataclass
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import time
from typing import Any

VALID_SCOPES = ("sdk", "be", "mcp", "web")
DEFAULT_TIMEOUT_SEC = 180.0

_ANSI_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
_UNITTEST_RAN_RE = re.compile(r"Ran\s+(\d+)\s+tests?\s+in\b")
_NODE_TEST_RE = re.compile(r"^[ℹ#]\s+tests\s+(\d+)\b", re.MULTILINE)
_VITEST_TESTS_RE = re.compile(r"Tests\s+(?:(\d+)\s+failed\s*\|\s*)?(\d+)\s+passed\b")


@dataclass(frozen=True)
class StepSpec:
    name: str
    scope: str
    cmd: list[str]
    cwd: Path
    is_test_step: bool = False
    note: str = ""


@dataclass
class StepResult:
    name: str
    scope: str
    passed: bool
    returncode: int
    duration_ms: float
    tests_ran: int | None
    command: str
    cwd: str
    timed_out: bool = False
    note: str = ""
    output_tail: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _find_git_main_worktree(repo_root: Path) -> Path | None:
    """If ``repo_root`` is a linked git worktree, resolve the main worktree root."""
    git_entry = repo_root / ".git"
    if git_entry.is_file():
        try:
            proc = subprocess.run(
                ["git", "-C", str(repo_root), "rev-parse", "--git-common-dir"],
                capture_output=True,
                text=True,
                timeout=3.0,
                check=False,
            )
            if proc.returncode == 0 and proc.stdout.strip():
                common_dir = Path(proc.stdout.strip())
                if not common_dir.is_absolute():
                    common_dir = (repo_root / common_dir).resolve()
                return common_dir.parent
        except Exception:
            return None
    return None


def resolve_python_executable(repo_root: Path) -> str:
    """Auto-detect ``core/.venv`` Python (macOS/Linux/Windows), with worktree & sys fallback."""
    candidates: list[Path] = []
    roots = [repo_root]
    main_wt = _find_git_main_worktree(repo_root)
    if main_wt is not None and main_wt != repo_root:
        roots.append(main_wt)

    is_win = os.name == "nt"
    for root in roots:
        if is_win:
            candidates.append(root / "core" / ".venv" / "Scripts" / "python.exe")
        else:
            candidates.append(root / "core" / ".venv" / "bin" / "python")
            candidates.append(root / "core" / ".venv" / "bin" / "python3")

    for cand in candidates:
        if cand.is_file():
            return str(cand)

    return sys.executable


def resolve_node_toolchain() -> tuple[str | None, str | None, dict[str, str]]:
    """Locate ``node`` and ``npm`` checking ``PATH`` and ``~/.local/bin``."""
    env = dict(os.environ)
    extra_dirs: list[str] = []
    if os.name != "nt":
        for p in (
            Path.home() / ".local" / "bin",
            Path("/opt/homebrew/bin"),
            Path("/usr/local/bin"),
        ):
            if p.is_dir():
                extra_dirs.append(str(p))
    else:
        for p in (
            Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "nodejs",
            Path(os.environ.get("APPDATA", "")) / "npm",
        ):
            if str(p) and p.is_dir():
                extra_dirs.append(str(p))

    current_path = env.get("PATH", "")
    path_parts = [part for part in current_path.split(os.pathsep) if part]
    for d in extra_dirs:
        if d not in path_parts:
            path_parts.append(d)
    merged_path = os.pathsep.join(path_parts)
    env["PATH"] = merged_path

    node_bin = shutil.which("node", path=merged_path)
    npm_name = "npm.cmd" if os.name == "nt" else "npm"
    npm_bin = shutil.which(npm_name, path=merged_path) or shutil.which("npm", path=merged_path)
    return node_bin, npm_bin, env


def parse_scopes(raw_scope: str) -> list[str]:
    tokens = [tok.strip().lower() for tok in raw_scope.split(",") if tok.strip()]
    if not tokens:
        raise ValueError("At least one scope must be provided.")
    expanded: list[str] = []
    for tok in tokens:
        if tok == "all":
            for s in VALID_SCOPES:
                if s not in expanded:
                    expanded.append(s)
        elif tok in VALID_SCOPES:
            if tok not in expanded:
                expanded.append(tok)
        else:
            raise ValueError(
                f"Unknown scope {tok!r}. Expected one of: all, {', '.join(VALID_SCOPES)}."
            )
    return expanded


def _extract_tests_ran(text: str) -> int | None:
    clean = _ANSI_RE.sub("", text)
    m_unit = list(_UNITTEST_RAN_RE.finditer(clean))
    if m_unit:
        return sum(int(m.group(1)) for m in m_unit)
    m_node = list(_NODE_TEST_RE.finditer(clean))
    if m_node:
        return sum(int(m.group(1)) for m in m_node)
    m_vitest = list(_VITEST_TESTS_RE.finditer(clean))
    if m_vitest:
        total = 0
        for m in m_vitest:
            failed = int(m.group(1) or 0)
            passed = int(m.group(2) or 0)
            total += failed + passed
        return total
    return None


def _tail_text(text: str, max_lines: int = 25, max_chars: int = 2000) -> str:
    lines = text.strip().splitlines()
    if len(lines) > max_lines:
        lines = lines[-max_lines:]
    joined = "\n".join(lines)
    if len(joined) > max_chars:
        joined = joined[-max_chars:]
    return joined


def build_steps(
    scopes: list[str],
    *,
    repo_root: Path,
    python_exe: str,
    npm_exe: str | None,
    be_pattern: str,
    fast: bool,
    skip_vitest: bool,
    skip_build: bool,
) -> list[StepSpec]:
    core_dir = repo_root / "core"
    npm_cmd = npm_exe or "npm"
    steps: list[StepSpec] = []

    for scope in scopes:
        if scope == "sdk":
            steps.append(
                StepSpec(
                    name="sdk:unittest",
                    scope="sdk",
                    cmd=[
                        python_exe,
                        "-m",
                        "unittest",
                        "discover",
                        "-s",
                        "zonetrading_sdk/tests",
                        "-p",
                        "test_*.py",
                    ],
                    cwd=core_dir,
                    is_test_step=True,
                )
            )
        elif scope == "be":
            steps.append(
                StepSpec(
                    name="be:unittest",
                    scope="be",
                    cmd=[
                        python_exe,
                        "-m",
                        "unittest",
                        "discover",
                        "-s",
                        "BE",
                        "-p",
                        be_pattern,
                    ],
                    cwd=core_dir,
                    is_test_step=True,
                    note="Use --be-pattern or --timeout if isolating baseline suites (e.g., test_access_control.py).",
                )
            )
        elif scope == "mcp":
            steps.append(
                StepSpec(
                    name="mcp:test",
                    scope="mcp",
                    cmd=[npm_cmd, "--prefix", "mcp/zonetrading-mcp", "test"],
                    cwd=repo_root,
                    is_test_step=True,
                )
            )
        elif scope == "web":
            steps.append(
                StepSpec(
                    name="web:test",
                    scope="web",
                    cmd=[npm_cmd, "--prefix", "web", "run", "test"],
                    cwd=repo_root,
                    is_test_step=True,
                    note="Includes architecture.test.ts and license-compliance.test.ts.",
                )
            )
            steps.append(
                StepSpec(
                    name="web:lint",
                    scope="web",
                    cmd=[npm_cmd, "--prefix", "web", "run", "lint"],
                    cwd=repo_root,
                )
            )
            steps.append(
                StepSpec(
                    name="web:typecheck",
                    scope="web",
                    cmd=[npm_cmd, "--prefix", "web", "run", "typecheck"],
                    cwd=repo_root,
                )
            )
            if not (fast or skip_vitest):
                steps.append(
                    StepSpec(
                        name="web:test:terminal",
                        scope="web",
                        cmd=[npm_cmd, "--prefix", "web", "run", "test:terminal"],
                        cwd=repo_root,
                        is_test_step=True,
                    )
                )
            if not (fast or skip_build):
                steps.append(
                    StepSpec(
                        name="web:build",
                        scope="web",
                        cmd=[npm_cmd, "--prefix", "web", "run", "build"],
                        cwd=repo_root,
                        note="Builds web/dist for verification only; never stage web/dist/.",
                    )
                )
    return steps


def run_step(
    spec: StepSpec,
    *,
    env: dict[str, str],
    timeout_sec: float,
    npm_missing: bool,
) -> StepResult:
    cmd_str = " ".join(spec.cmd)
    if spec.scope in {"mcp", "web"} and npm_missing:
        return StepResult(
            name=spec.name,
            scope=spec.scope,
            passed=False,
            returncode=127,
            duration_ms=0.0,
            tests_ran=None,
            command=cmd_str,
            cwd=str(spec.cwd),
            timed_out=False,
            note=spec.note,
            output_tail="npm executable not found on PATH or ~/.local/bin.",
        )

    step_env = dict(env)
    if spec.scope in {"sdk", "be"}:
        # Ensure tests never accidentally attempt native Windows MT5 auto-connect.
        step_env.setdefault("ZONETRADING_DEFAULT_MT5_ENABLED", "0")
        step_env.setdefault("ZONETRADING_DESKTOP_MT5", "0")

    t0 = time.perf_counter()
    timed_out = False
    try:
        proc = subprocess.run(
            spec.cmd,
            cwd=str(spec.cwd),
            env=step_env,
            capture_output=True,
            text=True,
            timeout=timeout_sec,
            check=False,
        )
        returncode = int(proc.returncode)
        combined = "\n".join(part for part in (proc.stdout, proc.stderr) if part)
    except subprocess.TimeoutExpired as exc:
        timed_out = True
        returncode = 124
        out_s = exc.stdout.decode("utf-8", errors="replace") if isinstance(exc.stdout, bytes) else (exc.stdout or "")
        err_s = exc.stderr.decode("utf-8", errors="replace") if isinstance(exc.stderr, bytes) else (exc.stderr or "")
        combined = f"[TIMEOUT after {timeout_sec:.1f}s]\n{out_s}\n{err_s}"
    except OSError as exc:
        returncode = 127
        combined = f"Failed to execute command: {exc}"

    duration_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    tests_ran = _extract_tests_ran(combined)
    passed = (returncode == 0) and not timed_out
    note = spec.note
    if passed and spec.is_test_step and (tests_ran is None or tests_ran <= 0):
        passed = False
        returncode = 1
        reason = "Zero tests matched/executed."
        note = f"{note} {reason}".strip() if note else reason
        combined = f"{combined.rstrip()}\n{reason}" if combined.strip() else reason

    return StepResult(
        name=spec.name,
        scope=spec.scope,
        passed=passed,
        returncode=returncode,
        duration_ms=duration_ms,
        tests_ran=tests_ran,
        command=cmd_str,
        cwd=str(spec.cwd),
        timed_out=timed_out,
        note=note,
        output_tail=_tail_text(combined),
    )


def render_markdown(scorecard: dict[str, Any]) -> str:
    status_badge = "PASS" if scorecard["ok"] else "FAIL"
    lines = [
        f"## Agent Verification Gate — {status_badge}",
        "",
        f"- **Scopes**: `{', '.join(scorecard['scopes'])}`",
        f"- **Total Duration**: `{scorecard['total_duration_ms']:.1f} ms`",
        f"- **Tests Ran**: `{scorecard['tests_ran_total']}`",
        f"- **Python**: `{scorecard['environment']['python']}`",
        "",
        "| Step | Scope | Status | Tests | Duration (ms) | Return Code |",
        "|---|---|---|---:|---:|---:|",
    ]
    for step in scorecard["steps"]:
        st = "TIMEOUT" if step["timed_out"] else ("PASS" if step["passed"] else "FAIL")
        tests = str(step["tests_ran"]) if step["tests_ran"] is not None else "-"
        lines.append(
            f"| `{step['name']}` | `{step['scope']}` | {st} | {tests} | {step['duration_ms']:.1f} | {step['returncode']} |"
        )
    benchmarks = scorecard.get("benchmarks") or {}
    if benchmarks:
        lines.append("")
        lines.append("### Benchmarks")
        for key, val in benchmarks.items():
            lines.append(f"- `{key}`: `{val}`")
    return "\n".join(lines)


def run_verification(
    *,
    repo_root: Path,
    scopes: list[str],
    be_pattern: str = "test_*.py",
    timeout_sec: float = DEFAULT_TIMEOUT_SEC,
    fast: bool = False,
    skip_vitest: bool = False,
    skip_build: bool = False,
) -> dict[str, Any]:
    python_exe = resolve_python_executable(repo_root)
    node_exe, npm_exe, env = resolve_node_toolchain()
    specs = build_steps(
        scopes,
        repo_root=repo_root,
        python_exe=python_exe,
        npm_exe=npm_exe,
        be_pattern=be_pattern,
        fast=fast,
        skip_vitest=skip_vitest,
        skip_build=skip_build,
    )

    t0 = time.perf_counter()
    results = [
        run_step(
            spec,
            env=env,
            timeout_sec=timeout_sec,
            npm_missing=(npm_exe is None),
        )
        for spec in specs
    ]
    total_duration_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    ok = all(r.passed for r in results) and len(results) > 0
    tests_ran_total = sum(r.tests_ran for r in results if r.tests_ran is not None)

    by_scope: dict[str, float] = {}
    for r in results:
        by_scope[r.scope] = round(by_scope.get(r.scope, 0.0) + r.duration_ms, 2)

    benchmarks: dict[str, Any] = {
        "total_duration_ms": total_duration_ms,
        "scope_duration_ms": by_scope,
    }
    if "sdk" in scopes and "mcp" in scopes:
        sdk_mcp_ms = round(by_scope.get("sdk", 0.0) + by_scope.get("mcp", 0.0), 2)
        benchmarks["sdk_mcp_duration_ms"] = sdk_mcp_ms
        benchmarks["sdk_mcp_under_10s"] = sdk_mcp_ms < 10_000.0

    scorecard: dict[str, Any] = {
        "ok": ok,
        "scopes": scopes,
        "repo_root": str(repo_root),
        "total_duration_ms": total_duration_ms,
        "tests_ran_total": tests_ran_total,
        "steps": [r.to_dict() for r in results],
        "benchmarks": benchmarks,
        "environment": {
            "python": python_exe,
            "node": node_exe,
            "npm": npm_exe,
            "platform": platform.platform(),
        },
        "baseline_notes": [
            "On macOS, MetaTrader5 uses the non-Windows stub and ZONETRADING_DEFAULT_MT5_ENABLED=0.",
            "Never stage web/dist/ or core/BE/vendor/openmobius/knowledge_base/schools.json.",
        ],
    }
    scorecard["markdown"] = render_markdown(scorecard)
    return scorecard


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="ZoneTradingApp Agent Verification Gate (Issue #79)."
    )
    parser.add_argument(
        "--scope",
        default="all",
        help="Comma-separated scopes: be, sdk, mcp, web, all (default: all).",
    )
    parser.add_argument(
        "--repo-root",
        type=Path,
        default=Path(__file__).resolve().parents[1],
        help="Repository root directory (defaults to parent of scripts/).",
    )
    parser.add_argument(
        "--be-pattern",
        default="test_*.py",
        help='Unittest file pattern for BE scope (default: "test_*.py").',
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=DEFAULT_TIMEOUT_SEC,
        help=f"Per-step timeout in seconds (default: {DEFAULT_TIMEOUT_SEC}).",
    )
    parser.add_argument(
        "--fast",
        action="store_true",
        help="Skip slower web vitest & vite build steps while keeping architecture/license/lint/typecheck.",
    )
    parser.add_argument(
        "--skip-vitest",
        action="store_true",
        help="Skip web:test:terminal (vitest run).",
    )
    parser.add_argument(
        "--skip-build",
        action="store_true",
        help="Skip web:build (tsc -b && vite build).",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Emit structured JSON scorecard to stdout.",
    )
    parser.add_argument(
        "--markdown",
        action="store_true",
        help="Emit Markdown summary (when --json is not set, prints Markdown to stdout; when --json is set, included in JSON).",
    )

    args = parser.parse_args(argv)
    try:
        scopes = parse_scopes(args.scope)
    except ValueError as exc:
        if args.json:
            print(json.dumps({"ok": False, "error": str(exc)}, indent=2))
        else:
            print(f"Error: {exc}", file=sys.stderr)
        return 2

    repo_root = args.repo_root.resolve()
    scorecard = run_verification(
        repo_root=repo_root,
        scopes=scopes,
        be_pattern=args.be_pattern,
        timeout_sec=max(1.0, float(args.timeout)),
        fast=bool(args.fast),
        skip_vitest=bool(args.skip_vitest),
        skip_build=bool(args.skip_build),
    )

    if args.json:
        print(json.dumps(scorecard, indent=2))
    else:
        print(scorecard["markdown"])
        if not scorecard["ok"]:
            for step in scorecard["steps"]:
                if not step["passed"] and step["output_tail"]:
                    print(f"\n--- Failure tail: {step['name']} ---", file=sys.stderr)
                    print(step["output_tail"], file=sys.stderr)

    return 0 if scorecard["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
