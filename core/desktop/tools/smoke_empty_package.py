"""Smoke a packaged server with isolated empty data, never a broker connection.

Usage: python tools/smoke_empty_package.py <ZoneTradingServer.exe>
"""

from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import ProxyHandler, build_opener


def main() -> None:
    executable = Path(sys.argv[1]).resolve(strict=True)
    desktop = Path(__file__).resolve().parents[1]
    with tempfile.TemporaryDirectory(
        prefix="empty-server-", dir=desktop / ".cache"
    ) as directory:
        data = Path(directory)
        env = dict(os.environ)
        for key in (
            "MT5_PATH",
            "ZONETRADING_FRONTEND_DIST",
            "ZONETRADING_BREAKEVEN_FILE",
        ):
            env.pop(key, None)
        env.update(
            APPDATA=str(data),
            ZONETRADING_DATA_DIR=str(data),
            ZONETRADING_CONFIG=str(data / "config.json"),
            OPENCHARTS_USERS_DB=str(data / "users.sqlite3"),
            ZONETRADING_NEWS_ARCHIVE_DIR=str(data / "news"),
            ZONETRADING_GUEST_ACCESS="true",
            ZONETRADING_GUEST_DATA_SOURCE="default",
        )
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
        version = subprocess.run(
            [str(executable), "--version"], env=env, creationflags=flags, timeout=15
        )
        assert version.returncode == 0, "Packaged --version failed"
        opener = build_opener(ProxyHandler({}))
        url = f"http://127.0.0.1:{port}"
        output = data / "process.log"
        with output.open("wb") as stream:
            process = subprocess.Popen(
                [
                    str(executable),
                    "--headless",
                    "--data-dir",
                    str(data),
                    "--host",
                    "127.0.0.1",
                    "--port",
                    str(port),
                ],
                env=env,
                stdout=stream,
                stderr=stream,
                creationflags=flags,
            )
            try:
                deadline = time.monotonic() + 45
                while True:
                    try:
                        with opener.open(url + "/chart", timeout=2) as response:
                            assert response.status == 200
                            assert b"<html" in response.read().lower()
                        break
                    except (URLError, TimeoutError):
                        if process.poll() is not None or time.monotonic() > deadline:
                            raise RuntimeError("Empty server did not become ready")
                        time.sleep(0.2)
                for _ in range(5):
                    try:
                        opener.open(url + "/api/mt5/health", timeout=3)
                        raise AssertionError("Unconfigured MT5 unexpectedly connected")
                    except HTTPError as error:
                        assert error.code == 503, error.code
                with opener.open(url + "/api/market/sources", timeout=3) as response:
                    sources = json.load(response)
                    assert (
                        next(item for item in sources if item["id"] == "mt5")["status"]
                        == "unavailable"
                    )
                config = json.loads((data / "config.json").read_text("utf-8"))
                assert not config.get("mt5Instances")
                assert not config.get("mt5Path")
                time.sleep(1)
            finally:
                process.terminate()
                process.wait(timeout=10)
        log = output.read_text("utf-8", errors="replace")
        assert "Initializing connection to MT5" not in log, log
        assert "restart in" not in log, log
        print(
            "PASS: packaged --version, bundled /chart, empty config, five 503 reads, unavailable default source, zero initialize/retry logs"
        )


if __name__ == "__main__":
    main()
