"""Exercise stale config/env/CLI and missing frontend in an isolated package.

No real app data, MT5 initialization, broker or GUI is used. Run with an EXE;
--missing checks an intentionally incomplete staging copy supplied by the caller.
"""

from __future__ import annotations

import json
import os
import re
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
    missing = "--missing" in sys.argv[2:]
    desktop = Path(__file__).resolve().parents[1]
    cases = ("missing",) if missing else ("config", "environment", "cli", "custom")
    for case in cases:
        with tempfile.TemporaryDirectory(
            prefix="frontend-path-", dir=desktop / ".cache"
        ) as folder:
            root = Path(folder)
            data = root / "persistent-data"
            data.mkdir()
            stale = root / "Deleted old application" / "_internal" / "frontend"
            config_path = data / "config.json"
            original = {"frontendDir": str(stale), "customSection": {"keep": True}}
            config_path.write_text(json.dumps(original), encoding="utf-8")
            env = dict(os.environ)
            for key in (
                "MT5_PATH",
                "ZONETRADING_FRONTEND_DIST",
                "ZONETRADING_BREAKEVEN_FILE",
            ):
                env.pop(key, None)
            env.update(
                APPDATA=str(root),
                ZONETRADING_DATA_DIR=str(data),
                ZONETRADING_CONFIG=str(config_path),
                OPENCHARTS_USERS_DB=str(data / "users.sqlite3"),
                ZONETRADING_NEWS_ARCHIVE_DIR=str(data / "news"),
                ZONETRADING_GUEST_ACCESS="true",
                ZONETRADING_GUEST_DATA_SOURCE="default",
            )
            if case == "environment":
                env["ZONETRADING_FRONTEND_DIST"] = str(root / "Deleted env override")
            with socket.socket() as sock:
                sock.bind(("127.0.0.1", 0))
                port = sock.getsockname()[1]
            args = [
                str(executable),
                "--headless",
                "--data-dir",
                str(data),
                "--host",
                "127.0.0.1",
                "--port",
                str(port),
            ]
            if case == "cli":
                args.extend(("--frontend-dir", str(root / "Deleted CLI override")))
            if case == "custom":
                custom = root / "Explicit valid custom frontend"
                custom.mkdir()
                (custom / "index.html").write_text(
                    "<html>explicit-custom-frontend</html>"
                )
                args.extend(("--frontend-dir", str(custom)))
            # Wrong cwd contains a decoy site which must never be selected.
            (root / "frontend").mkdir()
            (root / "frontend" / "index.html").write_text("<html>wrong-cwd-site</html>")
            output = root / "process.log"
            opener = build_opener(ProxyHandler({}))
            base = f"http://127.0.0.1:{port}"
            flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
            with output.open("wb") as stream:
                process = subprocess.Popen(
                    args,
                    cwd=root,
                    env=env,
                    stdout=stream,
                    stderr=stream,
                    creationflags=flags,
                )
                try:
                    deadline = time.monotonic() + 45
                    while True:
                        try:
                            response = opener.open(base + "/chart", timeout=2)
                            status, body = response.status, response.read().decode(
                                "utf-8"
                            )
                            break
                        except HTTPError as error:
                            status, body = error.code, error.read().decode("utf-8")
                            break
                        except (URLError, TimeoutError):
                            if (
                                process.poll() is not None
                                or time.monotonic() > deadline
                            ):
                                raise RuntimeError("Packaged app did not start")
                            time.sleep(0.2)
                    if missing:
                        assert status == 404, (status, body)
                        assert "_internal/frontend" in body and "npm" not in body, body
                        assert str(stale) not in body
                    else:
                        assert status == 200 and "<html" in body, (status, body)
                        assert "wrong-cwd-site" not in body
                        if case == "custom":
                            assert "explicit-custom-frontend" in body
                        else:
                            assert "explicit-custom-frontend" not in body
                            assets = set(
                                re.findall(r'(?:src|href)="(/assets/[^\"]+)"', body)
                            )
                            assert assets, "Built entry assets were not found"
                            for asset in assets:
                                with opener.open(base + asset, timeout=3) as response:
                                    assert response.status == 200
                                    assert "text/html" not in response.headers.get(
                                        "Content-Type", ""
                                    )
                    for path in ("/api/nonexistent", "/ws/nonexistent"):
                        try:
                            opener.open(base + path, timeout=2)
                            raise AssertionError("Unknown API fell back to HTML")
                        except HTTPError as error:
                            assert error.code == 404
                            assert json.load(error)["detail"] == "Not Found"
                    try:
                        opener.open(base + "/api/mt5/health", timeout=2)
                        raise AssertionError("Empty config connected to MT5")
                    except HTTPError as error:
                        assert error.code == 503
                    saved = json.loads(config_path.read_text("utf-8"))
                    assert saved["frontendDir"] == original["frontendDir"]
                    assert saved["customSection"] == original["customSection"]
                    assert not saved.get("mt5Instances") and not saved.get("mt5Path")
                finally:
                    process.terminate()
                    process.wait(timeout=10)
            log = output.read_text("utf-8", errors="replace")
            assert "Initializing connection to MT5" not in log
            assert "restart in" not in log
            print(
                f"PASS: {case}; frontend, entry assets, API guards, unchanged config, no broker"
            )


if __name__ == "__main__":
    main()
