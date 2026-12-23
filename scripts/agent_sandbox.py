#!/usr/bin/env python3
"""Ephemeral E2E Sandbox for ZoneTradingApp (Issue #79).

Spawns an isolated local FastAPI/uvicorn instance backed strictly by temporary
SQLite databases and directories inside ``tempfile.TemporaryDirectory`` so zero
writes occur to production/repo SQLite files.

Provides both:
- Reusable ``EphemeralSandbox`` context manager Python API
- CLI supporting ``--port``, ``--ready-file``, ``--check-only``, ``--timeout``,
  ``--mock-exchange``, and ``--allow-fallback-ui``.
"""

from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import tempfile
import time
from typing import Any
import urllib.error
import urllib.request

_DEFAULT_TIMEOUT_SEC = 15.0

_FALLBACK_INDEX_HTML = """<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>ZoneTrading Ephemeral Sandbox</title>
  </head>
  <body>
    <main id="root" data-sandbox="ephemeral">
      <h1>ZoneTrading Ephemeral Sandbox</h1>
      <p>Fallback UI served when web/dist is not built.</p>
    </main>
  </body>
</html>
"""

_MT5_STUB_SOURCE = """\"\"\"Minimal cross-platform MetaTrader5 stub for EphemeralSandbox.\"\"\"
TIMEFRAME_M1 = 1
TIMEFRAME_M2 = 2
TIMEFRAME_M3 = 3
TIMEFRAME_M4 = 4
TIMEFRAME_M5 = 5
TIMEFRAME_M6 = 6
TIMEFRAME_M10 = 10
TIMEFRAME_M12 = 12
TIMEFRAME_M15 = 15
TIMEFRAME_M20 = 20
TIMEFRAME_M30 = 30
TIMEFRAME_H1 = 16385
TIMEFRAME_H2 = 16386
TIMEFRAME_H3 = 16387
TIMEFRAME_H4 = 16388
TIMEFRAME_H6 = 16390
TIMEFRAME_H8 = 16392
TIMEFRAME_H12 = 16396
TIMEFRAME_D1 = 16408
TIMEFRAME_W1 = 32769
TIMEFRAME_MN1 = 49153
COPY_TICKS_ALL = -1
COPY_TICKS_INFO = 1
COPY_TICKS_TRADE = 2
ORDER_TYPE_BUY = 0
ORDER_TYPE_SELL = 1
ORDER_TYPE_BUY_LIMIT = 2
ORDER_TYPE_SELL_LIMIT = 3
ORDER_TYPE_BUY_STOP = 4
ORDER_TYPE_SELL_STOP = 5
ORDER_TYPE_BUY_STOP_LIMIT = 6
ORDER_TYPE_SELL_STOP_LIMIT = 7
ORDER_TYPE_CLOSE_BY = 8
ORDER_TIME_GTC = 0
ORDER_TIME_DAY = 1
ORDER_TIME_SPECIFIED = 2
ORDER_TIME_SPECIFIED_DAY = 3
ORDER_FILLING_FOK = 0
ORDER_FILLING_IOC = 1
ORDER_FILLING_RETURN = 2
ORDER_FILLING_BOC = 3
POSITION_TYPE_BUY = 0
POSITION_TYPE_SELL = 1
DEAL_TYPE_BUY = 0
DEAL_TYPE_SELL = 1
DEAL_TYPE_BALANCE = 2
DEAL_TYPE_CREDIT = 3

def initialize(*_args, **_kwargs):
    return False

def shutdown():
    return True

def terminal_info():
    return None

def last_error():
    return (-1, "MT5 disabled in EphemeralSandbox")

def symbol_info(_symbol):
    return None

def symbol_info_tick(_symbol):
    return None

def symbols_get(*_args, **_kwargs):
    return ()
"""


def _find_git_main_worktree(repo_root: Path) -> Path | None:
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
    """Resolve ``core/.venv`` Python (macOS/Linux/Windows) with worktree & sys fallback."""
    roots = [repo_root]
    main_wt = _find_git_main_worktree(repo_root)
    if main_wt is not None and main_wt != repo_root:
        roots.append(main_wt)

    candidates: list[Path] = []
    for root in roots:
        if os.name == "nt":
            candidates.append(root / "core" / ".venv" / "Scripts" / "python.exe")
        else:
            candidates.append(root / "core" / ".venv" / "bin" / "python")
            candidates.append(root / "core" / ".venv" / "bin" / "python3")

    for cand in candidates:
        if cand.is_file():
            return str(cand)
    return sys.executable


def _pick_free_port(host: str = "127.0.0.1") -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind((host, 0))
        return int(sock.getsockname()[1])


def _resolve_frontend_dist(
    repo_root: Path,
    temp_root: Path,
    *,
    frontend_dist: Path | str | None,
    allow_fallback_ui: bool,
) -> tuple[Path, bool]:
    if frontend_dist is not None:
        explicit = Path(frontend_dist).resolve()
        if not (explicit / "index.html").is_file():
            raise FileNotFoundError(
                f"Configured frontend dist missing index.html: {explicit}"
            )
        return explicit, False

    repo_dist = (repo_root / "web" / "dist").resolve()
    if (repo_dist / "index.html").is_file():
        return repo_dist, False

    if not allow_fallback_ui:
        raise FileNotFoundError(
            f"Frontend dist not found at {repo_dist} and allow_fallback_ui is disabled."
        )

    fallback_dir = temp_root / "frontend_dist"
    fallback_dir.mkdir(parents=True, exist_ok=True)
    (fallback_dir / "index.html").write_text(_FALLBACK_INDEX_HTML, encoding="utf-8")
    return fallback_dir, True


class EphemeralSandbox:
    """Context manager launching an isolated ZoneTradingApp server on ``127.0.0.1``."""

    def __init__(
        self,
        *,
        repo_root: Path | str | None = None,
        port: int = 0,
        timeout_sec: float = _DEFAULT_TIMEOUT_SEC,
        mock_exchange: bool = False,
        allow_fallback_ui: bool = True,
        frontend_dist: Path | str | None = None,
        market_providers: str = "binance,binance-futures,vn-stock",
        python_executable: str | None = None,
    ) -> None:
        self.repo_root = (
            Path(repo_root).resolve()
            if repo_root is not None
            else Path(__file__).resolve().parents[1]
        )
        self.requested_port = int(port)
        self.timeout_sec = max(1.0, float(timeout_sec))
        self.use_mock_exchange = bool(mock_exchange)
        self.allow_fallback_ui = bool(allow_fallback_ui)
        self.requested_frontend_dist = frontend_dist
        self.market_providers = str(market_providers or "").strip()
        self.python_executable = python_executable or resolve_python_executable(
            self.repo_root
        )

        self._tmp_dir: tempfile.TemporaryDirectory[str] | None = None
        self._proc: subprocess.Popen[str] | None = None
        self._log_file: Any = None
        self._mock_exchange: Any = None

        self.host = "127.0.0.1"
        self.port: int = 0
        self.url: str = ""
        self.chart_url: str = ""
        self.temp_dir: Path | None = None
        self.frontend_dist: Path | None = None
        self.used_fallback_ui: bool = False
        self.ready_ms: float = 0.0
        self.mock_exchange_url: str | None = None

    def _build_env(self, temp_root: Path, frontend_dir: Path) -> dict[str, str]:
        data_dir = temp_root / "data"
        vault_dir = temp_root / "vaults"
        market_cache_dir = temp_root / "market_cache"
        news_dir = temp_root / "news-archive"
        stub_dir = temp_root / "py_stub"

        for d in (data_dir, vault_dir, market_cache_dir, news_dir, stub_dir):
            d.mkdir(parents=True, exist_ok=True)

        # Fallback MetaTrader5 stub appended at end of PYTHONPATH so venv stub/real pkg takes priority
        (stub_dir / "MetaTrader5.py").write_text(_MT5_STUB_SOURCE, encoding="utf-8")

        env = dict(os.environ)
        core_dir = str(self.repo_root / "core")
        existing_pp = env.get("PYTHONPATH", "")
        pp_parts = [core_dir]
        if existing_pp:
            pp_parts.append(existing_pp)
        pp_parts.append(str(stub_dir))
        env["PYTHONPATH"] = os.pathsep.join(pp_parts)

        # Isolate all SQLite DBs & runtime files inside temp_root
        env["OPENCHARTS_USERS_DB"] = str(temp_root / "opencharts-users.sqlite3")
        env["ZONETRADING_DATA_DIR"] = str(data_dir)
        env["ZONETRADING_TRADE_DB"] = str(temp_root / "zonetrading-trades.sqlite3")
        env["ZONETRADING_TRADES_DB"] = str(temp_root / "zonetrading-trades.sqlite3")
        env["ZONETRADING_MARKET_CACHE_DIR"] = str(market_cache_dir)
        env["ZONETRADING_EVENTS_DB"] = str(temp_root / "events_feed.sqlite3")
        env["ZONETRADING_VAULT_DIR"] = str(vault_dir)
        env["ZONETRADING_NEWS_ARCHIVE_DIR"] = str(news_dir)
        env["ZONETRADING_BREAKEVEN_FILE"] = str(temp_root / "breakeven-triggers.json")
        env["ZONETRADING_CONFIG"] = str(temp_root / "config.json")
        env["ZONETRADING_FRONTEND_DIST"] = str(frontend_dir)
        env["ZONETRADING_HOST"] = self.host
        env["ZONETRADING_PORT"] = str(self.port)
        env["ZONETRADING_LOG_LEVEL"] = "WARNING"

        # Disable native MT5 connections; enable Paper + optional external providers
        env["ZONETRADING_MT5_AUTO_CONNECT"] = "0"
        env["ZONETRADING_DEFAULT_MT5_ENABLED"] = "0"
        env["ZONETRADING_DESKTOP_MT5"] = "0"
        env["ZONETRADING_SDK_ENABLED"] = "1"
        env["ZONETRADING_LOCAL_CACHE_ENABLED"] = "0"
        if self.market_providers:
            env["ZONETRADING_MARKET_PROVIDERS"] = self.market_providers

        if self.mock_exchange_url:
            env["ZONETRADING_MOCK_EXCHANGE_URL"] = self.mock_exchange_url

        return env

    def _start_mock_exchange(self) -> None:
        if not self.use_mock_exchange:
            return
        core_path = str(self.repo_root / "core")
        if core_path not in sys.path:
            sys.path.insert(0, core_path)
        from zonetrading_sdk.tests.mock_exchange_harness import MockExchangeHarness

        self._mock_exchange = MockExchangeHarness()
        self._mock_exchange.start()
        self.mock_exchange_url = self._mock_exchange.base_url

    def _wait_ready(self, started_at: float) -> float:
        deadline = time.monotonic() + self.timeout_sec
        target_url = f"{self.url}/chart"
        last_error: str | None = None

        while time.monotonic() < deadline:
            if self._proc is not None and self._proc.poll() is not None:
                log_tail = ""
                log_path = self.temp_dir / "sandbox.log" if self.temp_dir else None
                if log_path and log_path.is_file():
                    log_tail = log_path.read_text(encoding="utf-8", errors="replace")[-1500:]
                raise RuntimeError(
                    f"Sandbox uvicorn exited early with code {self._proc.returncode}.\n{log_tail}"
                )
            try:
                req = urllib.request.Request(target_url, method="GET")
                with urllib.request.urlopen(req, timeout=1.0) as resp:
                    if resp.status == 200:
                        return round((time.perf_counter() - started_at) * 1000.0, 2)
            except (urllib.error.URLError, OSError, ValueError) as exc:
                last_error = str(exc)
            time.sleep(0.025)

        raise TimeoutError(
            f"Sandbox did not return HTTP 200 on {target_url} within {self.timeout_sec:.1f}s "
            f"(last error: {last_error})."
        )

    def start(self) -> EphemeralSandbox:
        if self._proc is not None:
            return self

        started_at = time.perf_counter()
        self._tmp_dir = tempfile.TemporaryDirectory(prefix="zt-sandbox-")
        temp_root = Path(self._tmp_dir.name)
        self.temp_dir = temp_root

        try:
            self._start_mock_exchange()
            frontend_dir, used_fallback = _resolve_frontend_dist(
                self.repo_root,
                temp_root,
                frontend_dist=self.requested_frontend_dist,
                allow_fallback_ui=self.allow_fallback_ui,
            )
            self.frontend_dist = frontend_dir
            self.used_fallback_ui = used_fallback

            self.port = (
                self.requested_port
                if self.requested_port > 0
                else _pick_free_port(self.host)
            )
            self.url = f"http://{self.host}:{self.port}"
            self.chart_url = f"{self.url}/chart"

            env = self._build_env(temp_root, frontend_dir)
            log_path = temp_root / "sandbox.log"
            self._log_file = open(log_path, "w", encoding="utf-8")

            cmd = [
                self.python_executable,
                "-m",
                "uvicorn",
                "BE.app:app",
                "--app-dir",
                str(self.repo_root / "core"),
                "--host",
                self.host,
                "--port",
                str(self.port),
                "--log-level",
                "warning",
                "--no-access-log",
            ]
            self._proc = subprocess.Popen(
                cmd,
                cwd=str(self.repo_root / "core"),
                env=env,
                stdout=self._log_file,
                stderr=subprocess.STDOUT,
                text=True,
            )
            self.ready_ms = self._wait_ready(started_at)
            return self
        except Exception:
            self.stop()
            raise

    def stop(self) -> None:
        if self._proc is not None:
            proc = self._proc
            self._proc = None
            if proc.poll() is None:
                try:
                    proc.terminate()
                    proc.wait(timeout=4.0)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=2.0)
                except Exception:
                    pass

        if self._log_file is not None:
            try:
                self._log_file.close()
            except Exception:
                pass
            self._log_file = None

        if self._mock_exchange is not None:
            try:
                self._mock_exchange.stop()
            except Exception:
                pass
            self._mock_exchange = None

        if self._tmp_dir is not None:
            try:
                self._tmp_dir.cleanup()
            except Exception:
                pass
            self._tmp_dir = None

    def metadata(self) -> dict[str, Any]:
        return {
            "ok": True,
            "url": self.url,
            "chartUrl": self.chart_url,
            "port": self.port,
            "tempDir": str(self.temp_dir) if self.temp_dir else None,
            "frontendDist": str(self.frontend_dist) if self.frontend_dist else None,
            "usedFallbackUi": self.used_fallback_ui,
            "readyMs": self.ready_ms,
            "mockExchangeUrl": self.mock_exchange_url,
            "under3s": self.ready_ms < 3000.0,
        }

    def __enter__(self) -> EphemeralSandbox:
        return self.start()

    def __exit__(self, _exc_type: Any, _exc: Any, _tb: Any) -> None:
        self.stop()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Ephemeral E2E Sandbox for ZoneTradingApp (Issue #79)."
    )
    parser.add_argument(
        "--repo-root",
        type=Path,
        default=Path(__file__).resolve().parents[1],
        help="Repository root directory (defaults to parent of scripts/).",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=0,
        help="Port to bind on 127.0.0.1 (default: 0 for ephemeral free port).",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=_DEFAULT_TIMEOUT_SEC,
        help=f"Startup readiness timeout in seconds (default: {_DEFAULT_TIMEOUT_SEC}).",
    )
    parser.add_argument(
        "--ready-file",
        type=Path,
        default=None,
        help="Optional path to write JSON readiness metadata once /chart returns 200.",
    )
    parser.add_argument(
        "--check-only",
        action="store_true",
        help="Boot sandbox, verify GET /chart == 200, print JSON metadata, and exit cleanly.",
    )
    parser.add_argument(
        "--mock-exchange",
        action="store_true",
        help="Also start MockExchangeHarness and expose ZONETRADING_MOCK_EXCHANGE_URL.",
    )
    parser.add_argument(
        "--allow-fallback-ui",
        dest="allow_fallback_ui",
        action="store_true",
        default=True,
        help="Create temporary fallback HTML if web/dist is missing (default: enabled).",
    )
    parser.add_argument(
        "--no-fallback-ui",
        dest="allow_fallback_ui",
        action="store_false",
        help="Require real web/dist/index.html; fail if missing.",
    )
    parser.add_argument(
        "--frontend-dist",
        type=Path,
        default=None,
        help="Optional explicit frontend dist directory.",
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Emit JSON metadata (always emitted in --check-only and server mode).",
    )

    args = parser.parse_args(argv)
    stop_requested = False

    def _handle_sig(_signum: int, _frame: Any) -> None:
        nonlocal stop_requested
        stop_requested = True

    signal.signal(signal.SIGINT, _handle_sig)
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _handle_sig)

    try:
        with EphemeralSandbox(
            repo_root=args.repo_root,
            port=args.port,
            timeout_sec=args.timeout,
            mock_exchange=args.mock_exchange,
            allow_fallback_ui=args.allow_fallback_ui,
            frontend_dist=args.frontend_dist,
        ) as sandbox:
            meta = sandbox.metadata()
            if args.ready_file is not None:
                args.ready_file.parent.mkdir(parents=True, exist_ok=True)
                args.ready_file.write_text(json.dumps(meta, indent=2), encoding="utf-8")

            print(json.dumps(meta, indent=2), flush=True)
            if args.check_only:
                return 0

            while not stop_requested:
                if sandbox._proc is not None and sandbox._proc.poll() is not None:
                    return int(sandbox._proc.returncode or 1)
                time.sleep(0.1)
            return 0
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, indent=2), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
