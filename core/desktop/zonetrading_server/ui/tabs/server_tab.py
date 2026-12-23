"""Server tab: status, URL, start/stop, open chart/data folder and recent log."""

from __future__ import annotations

import tkinter as tk
from tkinter import ttk

from zonetrading_server.desktop_actions import open_folder
from zonetrading_server.i18n import LANGUAGES
from zonetrading_server.server import ServerState, ServerStatus

STATUS_COLOURS = {
    ServerState.RUNNING: "#1a7f37",
    ServerState.ERROR: "#c62828",
    ServerState.STARTING: "#9a6700",
    ServerState.STOPPING: "#9a6700",
    ServerState.STOPPED: "#57606a",
}


class ServerTab(ttk.Frame):
    def __init__(self, notebook: ttk.Notebook, context) -> None:
        super().__init__(notebook, padding=12)
        self.context = context
        t = context.translate
        controller = context.controller

        header = ttk.Frame(self)
        header.pack(fill="x")
        ttk.Label(header, text=f"{t('status.label')}:").grid(
            row=0, column=0, sticky="w"
        )
        self.status_label = tk.Label(header, font=("Segoe UI", 10, "bold"), anchor="w")
        self.status_label.grid(row=0, column=1, sticky="w", padx=6)
        ttk.Label(header, text=f"{t('url.label')}:").grid(row=1, column=0, sticky="w")
        self.url_var = tk.StringVar(value=controller.url)
        ttk.Entry(header, textvariable=self.url_var, state="readonly", width=42).grid(
            row=1, column=1, sticky="w", padx=6, pady=4
        )
        ttk.Label(header, text=f"{t('data.folder')}:").grid(row=2, column=0, sticky="w")
        ttk.Label(header, text=str(context.settings.runtime.data_dir)).grid(
            row=2, column=1, sticky="w", padx=6
        )
        ttk.Label(header, text=f"{t('language.label')}:").grid(
            row=0, column=2, padx=(24, 4)
        )
        self.language = ttk.Combobox(
            header, values=list(LANGUAGES.values()), state="readonly", width=12
        )
        self.language.set(LANGUAGES[context.translate.language])
        self.language.bind("<<ComboboxSelected>>", self._change_language)
        self.language.grid(row=0, column=3)

        buttons = ttk.Frame(self)
        buttons.pack(fill="x", pady=8)
        self.start_button = ttk.Button(
            buttons, text=t("button.start"), command=self._start
        )
        self.stop_button = ttk.Button(
            buttons, text=t("button.stop"), command=self._stop
        )
        self.chart_button = ttk.Button(
            buttons,
            text=t("button.open_chart"),
            command=context.open_chart,
        )
        update_button = ttk.Button(
            buttons, text=t("update.button"), command=context.request_update
        )
        data_button = ttk.Button(
            buttons,
            text=t("button.open_data"),
            command=lambda: open_folder(context.settings.runtime.data_dir),
        )
        self.port_button = ttk.Button(buttons, command=self._use_suggested_port)
        for widget in (
            self.start_button,
            self.stop_button,
            self.chart_button,
            data_button,
            update_button,
        ):
            widget.pack(side="left", padx=(0, 6))
        self.reason_var = tk.StringVar()
        ttk.Label(self, textvariable=self.reason_var, foreground="#c62828").pack(
            anchor="w"
        )

        ttk.Label(self, text=t("log.recent")).pack(anchor="w", pady=(8, 2))
        log_frame = ttk.Frame(self)
        log_frame.pack(fill="both", expand=True)
        self.log = tk.Text(
            log_frame, height=16, wrap="none", state="disabled", font=("Consolas", 9)
        )
        scroll = ttk.Scrollbar(log_frame, command=self.log.yview)
        self.log.configure(yscrollcommand=scroll.set)
        scroll.pack(side="right", fill="y")
        self.log.pack(side="left", fill="both", expand=True)
        self._log_sequence = 0
        self._suggested: int | None = None
        self.render(controller.status)
        self.after(500, self._poll_log)

    # -- actions -------------------------------------------------------------
    def _start(self) -> None:
        self.context.run_async(self.context.controller.start)

    def _stop(self) -> None:
        self.context.run_async(self.context.controller.stop)

    def _use_suggested_port(self) -> None:
        if self._suggested:
            self.context.settings.update({"port": self._suggested})
            port = self._suggested
            self.context.run_async(lambda: self.context.controller.start(port))

    def _change_language(self, _event=None) -> None:
        chosen = next(k for k, v in LANGUAGES.items() if v == self.language.get())
        self.context.set_language(chosen)

    # -- rendering (UI thread only) -------------------------------------------
    def render(self, status: ServerStatus) -> None:
        t = self.context.translate
        self.status_label.configure(
            text=t(f"status.{status.state.value}"), fg=STATUS_COLOURS[status.state]
        )
        self.url_var.set(self.context.controller.url)
        busy = status.state in (ServerState.STARTING, ServerState.STOPPING)
        running = status.state == ServerState.RUNNING
        self.start_button.state(["disabled"] if busy or running else ["!disabled"])
        self.stop_button.state(["!disabled"] if running or busy else ["disabled"])
        self.chart_button.state(["!disabled"] if running else ["disabled"])
        reason = ""
        self._suggested = status.suggested_port
        if status.state == ServerState.ERROR:
            if status.reason.startswith("port ") and status.reason.endswith("in use"):
                reason = t("port.in_use", port=self.context.controller.port)
            else:
                reason = status.reason
            if status.suggested_port:
                reason += "  " + t("port.suggest", port=status.suggested_port)
        self.reason_var.set(reason)
        if self._suggested:
            self.port_button.configure(text=t("button.use_port", port=self._suggested))
            self.port_button.pack(side="left", padx=(0, 6))
        else:
            self.port_button.pack_forget()

    def _poll_log(self) -> None:
        self._log_sequence, lines = self.context.log_buffer.snapshot(self._log_sequence)
        if lines:
            self.log.configure(state="normal")
            self.log.insert("end", "\n".join(lines) + "\n")
            overflow = int(self.log.index("end-1c").split(".")[0]) - 1000
            if overflow > 0:
                self.log.delete("1.0", f"{overflow}.0")
            self.log.configure(state="disabled")
            self.log.see("end")
        self.after(500, self._poll_log)
