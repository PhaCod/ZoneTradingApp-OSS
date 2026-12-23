"""Rotating log file in the data directory, secret masking and a UI ring buffer."""

from __future__ import annotations

import logging
import re
import threading
from collections import deque
from logging.handlers import RotatingFileHandler
from pathlib import Path

LOG_FILE_NAME = "zonetrading-server.log"
FORMAT = "%(asctime)s [%(levelname)s] %(name)s: %(message)s"

_SECRET_PATTERNS = [
    # key=value / "key": "value" pairs whose names imply a secret.
    (
        re.compile(
            r"(?i)((?:api[_-]?key|apikey|token|secret|password|passwd|authorization|"
            r"refresh[_-]?token|access[_-]?token|cookie)[\"']?\s*[:=]\s*[\"']?)"
            r"(?:bearer\s+)?[^\s\"'&,;}]+"
        ),
        r"\1***",
    ),
    (re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]+"), "Bearer ***"),
    # Provider key shapes (OpenAI/Anthropic/Groq/Google) and JWTs.
    (re.compile(r"\b(?:sk|gsk|xai|pk)[-_][A-Za-z0-9_-]{12,}"), "***"),
    (re.compile(r"\bAIza[0-9A-Za-z_-]{20,}"), "***"),
    (
        re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}"),
        "***",
    ),
]


def mask_secrets(text: str) -> str:
    for pattern, replacement in _SECRET_PATTERNS:
        text = pattern.sub(replacement, text)
    return text


class MaskingFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        return mask_secrets(super().format(record))


class RecentLogBuffer(logging.Handler):
    """Keeps the latest formatted lines in memory for the UI (thread-safe)."""

    def __init__(self, capacity: int = 500) -> None:
        super().__init__()
        self._lines: deque[str] = deque(maxlen=capacity)
        self._sequence = 0
        self._guard = threading.Lock()

    def emit(self, record: logging.LogRecord) -> None:
        try:
            line = self.format(record)
        except Exception:  # pragma: no cover - logging must never raise
            return
        with self._guard:
            self._lines.append(line)
            self._sequence += 1

    def snapshot(self, after: int = 0) -> tuple[int, list[str]]:
        """Return (sequence, lines newer than ``after``)."""

        with self._guard:
            fresh = min(self._sequence - after, len(self._lines))
            lines = list(self._lines)[-fresh:] if fresh > 0 else []
            return self._sequence, lines


def configure_logging(
    logs_dir: Path, level: str, console: bool = False
) -> RecentLogBuffer:
    """Install root handlers before Core is imported (its basicConfig then no-ops)."""

    logs_dir.mkdir(parents=True, exist_ok=True)
    formatter = MaskingFormatter(FORMAT, datefmt="%Y-%m-%d %H:%M:%S")
    root = logging.getLogger()
    for handler in list(root.handlers):
        root.removeHandler(handler)
    root.setLevel(level)

    file_handler = RotatingFileHandler(
        logs_dir / LOG_FILE_NAME, maxBytes=2_000_000, backupCount=5, encoding="utf-8"
    )
    buffer = RecentLogBuffer()
    handlers: list[logging.Handler] = [file_handler, buffer]
    if console:
        handlers.append(logging.StreamHandler())
    for handler in handlers:
        handler.setFormatter(formatter)
        root.addHandler(handler)
    logging.captureWarnings(True)
    return buffer
