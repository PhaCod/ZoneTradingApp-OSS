"""Logs tab: full log viewer with level filter, search, copy and open file."""

from __future__ import annotations

import os
import re
import tkinter as tk
from pathlib import Path
from tkinter import ttk

from zonetrading_server.desktop_actions import open_folder
from zonetrading_server.log_setup import LOG_FILE_NAME, mask_secrets

LEVELS = ("DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL")
LEVEL_PATTERN = re.compile(r"\[(DEBUG|INFO|WARNING|ERROR|CRITICAL)\]")
MAX_FILE_BYTES = 4_000_000
MAX_LINES = 20_000


def read_log_lines(path: Path, max_bytes: int = MAX_FILE_BYTES) -> list[str]:
    """Last ``max_bytes`` of the log file as masked lines."""

    try:
        size = path.stat().st_size
        with path.open("rb") as handle:
            if size > max_bytes:
                handle.seek(size - max_bytes)
                handle.readline()  # drop a partial first line
            data = handle.read()
    except OSError:
        return []
    return [mask_secrets(line) for line in data.decode("utf-8", "replace").splitlines()]


def filter_lines(lines: list[str], minimum: str | None, query: str) -> list[str]:
    """Keep lines at ``minimum`` level or above (continuations follow their
    record) and containing ``query`` (case-insensitive)."""

    floor = LEVELS.index(minimum) if minimum in LEVELS else 0
    query = query.strip().lower()
    result = []
    keep = True
    for line in lines:
        match = LEVEL_PATTERN.search(line)
        if match:
            keep = LEVELS.index(match.group(1)) >= floor
        if keep and (not query or query in line.lower()):
            result.append(line)
    return result


class LogsTab(ttk.Frame):
    def __init__(self, notebook: ttk.Notebook, context) -> None:
        super().__init__(notebook, padding=12)
        self.context = context
        t = self.t = context.translate
        self.path = Path(context.settings.runtime.logs_dir) / LOG_FILE_NAME
        bar = ttk.Frame(self)
        bar.pack(fill="x")
        ttk.Label(bar, text=t("logs.level")).pack(side="left")
        self.level = ttk.Combobox(
            bar, state="readonly", width=10, values=[t("logs.all"), *LEVELS[1:]]
        )
        self.level.current(0)
        self.level.bind("<<ComboboxSelected>>", lambda _e: self._render())
        self.level.pack(side="left", padx=(4, 10))
        ttk.Label(bar, text=t("logs.search")).pack(side="left")
        self.query = tk.StringVar()
        self.query.trace_add("write", lambda *_: self._render())
        ttk.Entry(bar, textvariable=self.query, width=28).pack(side="left", padx=4)
        ttk.Button(bar, text=t("logs.reload"), command=self.reload).pack(side="left")
        ttk.Button(bar, text=t("logs.copy"), command=self._copy).pack(
            side="left", padx=4
        )
        ttk.Button(bar, text=t("logs.open_file"), command=self._open_file).pack(
            side="left"
        )
        self.info = ttk.Label(self, text=t("logs.masked"), foreground="#57606a")
        self.info.pack(anchor="w", pady=(4, 2))
        frame = ttk.Frame(self)
        frame.pack(fill="both", expand=True)
        self.text = tk.Text(frame, wrap="none", font=("Consolas", 9), state="disabled")
        yscroll = ttk.Scrollbar(frame, command=self.text.yview)
        xscroll = ttk.Scrollbar(frame, orient="horizontal", command=self.text.xview)
        self.text.configure(yscrollcommand=yscroll.set, xscrollcommand=xscroll.set)
        yscroll.pack(side="right", fill="y")
        xscroll.pack(side="bottom", fill="x")
        self.text.pack(side="left", fill="both", expand=True)
        for level, colour in (("WARNING", "#9a6700"), ("ERROR", "#c62828")):
            self.text.tag_configure(level, foreground=colour)
        self.lines: list[str] = []
        self.visible: list[str] = []
        self._sequence = 0
        self.reload()
        self.after(1000, self._poll)

    def reload(self) -> None:
        self.lines = read_log_lines(self.path)
        self._sequence, _ = self.context.log_buffer.snapshot(0)
        self._render()

    def _minimum(self) -> str | None:
        index = self.level.current()
        return None if index <= 0 else LEVELS[index]

    def _render(self) -> None:
        self.visible = filter_lines(self.lines, self._minimum(), self.query.get())
        at_end = self.text.yview()[1] >= 0.999
        self.text.configure(state="normal")
        self.text.delete("1.0", "end")
        for line in self.visible[-MAX_LINES:]:
            match = LEVEL_PATTERN.search(line)
            tag = match.group(1) if match else ""
            tag = "ERROR" if tag == "CRITICAL" else tag
            self.text.insert("end", line + "\n", (tag,) if tag else ())
        self.text.configure(state="disabled")
        if at_end:
            self.text.see("end")

    def _poll(self) -> None:
        if not self.winfo_exists():
            return
        self._sequence, fresh = self.context.log_buffer.snapshot(self._sequence)
        if fresh:
            for line in fresh:
                self.lines.extend(mask_secrets(line).splitlines())
            del self.lines[: -MAX_LINES * 2]
            self._render()
        self.after(1000, self._poll)

    def _copy(self) -> None:
        self.clipboard_clear()
        self.clipboard_append("\n".join(self.visible))
        self.info.configure(text=self.t("logs.copied", count=len(self.visible)))

    def _open_file(self) -> None:
        if self.path.is_file() and hasattr(os, "startfile"):
            from zonetrading_server.environment import is_wine

            if not is_wine():
                os.startfile(str(self.path))  # noqa: S606 - the app's own log
                return
        open_folder(self.path.parent)
