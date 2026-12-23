"""Journal of Python (algorithmic) trading permission per MT5 instance.

Records what the app did for "Allow Python trading" (config edits with their
backup, terminal close/start, the Algo Trading window command) and Algo Trading
changes observed on connected terminals, such as MT5 switching it off after an
account change. JSON lines in the app data folder; never stores passwords.
"""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from typing import Any

FILE_NAME = "python-trading-journal.jsonl"
LIMIT = 500


class PythonTradingJournal:
    def __init__(self, data_dir: Path, limit: int = LIMIT) -> None:
        self.path = Path(data_dir) / FILE_NAME
        self.limit = limit
        self._lock = threading.Lock()
        self._algo: dict[str, bool | None] = {}

    def add(
        self,
        instance_id: str,
        name: str,
        action: str,
        ok: bool = True,
        detail: str = "",
    ) -> dict[str, Any]:
        entry = {
            "at": time.time(),
            "id": instance_id,
            "name": name,
            "action": action,
            "ok": bool(ok),
            "detail": detail,
        }
        line = json.dumps(entry, ensure_ascii=False)
        with self._lock:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with self.path.open("a", encoding="utf-8", newline="\n") as file:
                file.write(line + "\n")
            self._trim()
        return entry

    def _trim(self) -> None:
        lines = self._lines()
        if len(lines) > self.limit * 2:
            text = "\n".join(lines[-self.limit :]) + "\n"
            temporary = self.path.with_name(self.path.name + ".tmp")
            temporary.write_text(text, encoding="utf-8", newline="\n")
            temporary.replace(self.path)

    def _lines(self) -> list[str]:
        try:
            text = self.path.read_text(encoding="utf-8")
        except OSError:
            return []
        return [line for line in text.splitlines() if line.strip()]

    def entries(
        self, instance_id: str | None = None, limit: int = 200
    ) -> list[dict[str, Any]]:
        """Newest first."""

        with self._lock:
            lines = self._lines()
        result = []
        for line in reversed(lines):
            try:
                entry = json.loads(line)
            except ValueError:
                continue
            if not isinstance(entry, dict):
                continue
            if instance_id is None or entry.get("id") == instance_id:
                result.append(entry)
                if len(result) >= limit:
                    break
        return result

    def observe_algo(
        self, instance_id: str, name: str, connected: bool, allowed: bool | None
    ) -> None:
        """Record Algo Trading turning on/off on a connected terminal."""

        if not connected or allowed is None:
            self._algo.pop(instance_id, None)
            return
        before = self._algo.get(instance_id)
        self._algo[instance_id] = allowed
        if before is not None and before != allowed:
            self.add(instance_id, name, "algo_on" if allowed else "algo_off")
