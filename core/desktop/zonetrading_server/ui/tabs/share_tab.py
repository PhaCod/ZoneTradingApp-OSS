"""Share tab: Cloudflare quick tunnel with URL, QR code and guest safety."""

from __future__ import annotations

import tkinter as tk
from tkinter import ttk

from zonetrading_server.desktop_actions import open_url
from zonetrading_server.tunnel import TunnelState, TunnelStatus

STATE_COLOURS = {
    TunnelState.ONLINE: "#1a7f37",
    TunnelState.STARTING: "#9a6700",
    TunnelState.ERROR: "#c62828",
    TunnelState.STOPPED: "#57606a",
}


class ShareTab(ttk.Frame):
    def __init__(self, notebook: ttk.Notebook, context) -> None:
        super().__init__(notebook, padding=12)
        self.context = context
        self.share = context.share
        t = self.t = context.translate
        ttk.Label(self, text=t("share.title"), font=("Segoe UI", 12, "bold")).pack(
            anchor="w"
        )
        ttk.Label(
            self,
            text=t("share.warning"),
            wraplength=780,
            justify="left",
            foreground="#9a3412",
        ).pack(anchor="w", pady=(4, 8))

        body = ttk.Frame(self)
        body.pack(fill="both", expand=True)
        left = ttk.Frame(body)
        left.pack(side="left", fill="both", expand=True)
        right = ttk.Frame(body)
        right.pack(side="right", anchor="n", padx=(12, 0))

        row = ttk.Frame(left)
        row.pack(fill="x")
        ttk.Label(row, text=f"{t('share.status')}:").pack(side="left")
        self.state_label = tk.Label(row, font=("Segoe UI", 10, "bold"))
        self.state_label.pack(side="left", padx=6)

        url_row = ttk.Frame(left)
        url_row.pack(fill="x", pady=6)
        ttk.Label(url_row, text=f"{t('share.url')}:").pack(side="left")
        self.url_var = tk.StringVar()
        ttk.Entry(url_row, textvariable=self.url_var, state="readonly", width=52).pack(
            side="left", padx=6, fill="x", expand=True
        )
        self.copy_button = ttk.Button(url_row, text=t("share.copy"), command=self._copy)
        self.copy_button.pack(side="left")
        self.open_button = ttk.Button(
            url_row, text=t("share.open"), command=lambda: open_url(self.url_var.get())
        )
        self.open_button.pack(side="left", padx=(4, 0))

        buttons = ttk.Frame(left)
        buttons.pack(fill="x", pady=4)
        self.enable_button = ttk.Button(
            buttons, text=t("share.enable"), command=self._enable
        )
        self.enable_button.pack(side="left")
        self.disable_button = ttk.Button(
            buttons, text=t("share.disable"), command=self._disable
        )
        self.disable_button.pack(side="left", padx=6)

        self.detail_var = tk.StringVar()
        ttk.Label(
            left,
            textvariable=self.detail_var,
            wraplength=560,
            justify="left",
            foreground="#c62828",
        ).pack(anchor="w")

        self.auto_start = tk.BooleanVar(value=self.share.auto_start)
        self.disable_guest = tk.BooleanVar(value=self.share.disable_guest)
        self.keep_running = tk.BooleanVar(value=self.share.keep_running)
        ttk.Checkbutton(
            left,
            text=t("share.auto_start"),
            variable=self.auto_start,
            command=lambda: self.share.set_preferences(
                auto_start=self.auto_start.get()
            ),
        ).pack(anchor="w", pady=(8, 0))
        ttk.Checkbutton(
            left,
            text=t("share.disable_guest"),
            variable=self.disable_guest,
            command=self._toggle_guest,
        ).pack(anchor="w")
        ttk.Checkbutton(
            left,
            text=t("share.keep_running"),
            variable=self.keep_running,
            command=lambda: self.share.set_preferences(
                keep_running=self.keep_running.get()
            ),
        ).pack(anchor="w")
        ttk.Label(
            left,
            text=(
                t("share.borrowed_hint")
                if getattr(self.share.tunnel, "borrowed", False)
                else t("share.keep_hint")
            ),
            wraplength=560,
            justify="left",
        ).pack(anchor="w", pady=(3, 0))
        self.guest_var = tk.StringVar()
        self.guest_label = ttk.Label(
            left, textvariable=self.guest_var, wraplength=560, justify="left"
        )
        self.guest_label.pack(anchor="w", pady=(4, 0))
        for key in ("share.live_reminder", "share.limits"):
            ttk.Label(
                left,
                text=t(key),
                wraplength=560,
                justify="left",
                foreground="#57606a",
            ).pack(anchor="w", pady=(6, 0))

        ttk.Label(right, text=t("share.qr")).pack()
        self.qr_label = ttk.Label(right)
        self.qr_label.pack(pady=4)
        self._qr_image = None
        self._qr_url = ""

        self.share.tunnel.subscribe(
            lambda status: context.on_ui(lambda: self._render(status))
        )
        # The "server not running" note depends on the server too, not only the tunnel.
        context.controller.subscribe(
            lambda _status: context.on_ui(
                lambda: self._render(self.share.tunnel.status)
            )
        )
        self._render(self.share.tunnel.status)

    # -- actions -------------------------------------------------------------
    def _enable(self) -> None:
        self.enable_button.state(["disabled"])
        self.context.run_async(self.share.enable)

    def _disable(self) -> None:
        self.context.run_async(self.share.disable)

    def _toggle_guest(self) -> None:
        self.share.set_preferences(disable_guest=self.disable_guest.get())
        self._render(self.share.tunnel.status)

    def _copy(self) -> None:
        url = self.url_var.get()
        if url:
            self.clipboard_clear()
            self.clipboard_append(url)
            self.detail_var.set("")
            self.guest_var.set(self.t("share.copied"))

    # -- rendering (UI thread) ------------------------------------------------
    def _render(self, status: TunnelStatus) -> None:
        if not self.winfo_exists():
            return
        t = self.t
        self.state_label.configure(
            text=t(f"share.state.{status.state.value}"),
            fg=STATE_COLOURS[status.state],
        )
        active = status.state in (TunnelState.STARTING, TunnelState.ONLINE)
        self.enable_button.state(["disabled"] if active else ["!disabled"])
        self.disable_button.state(["!disabled"] if active else ["disabled"])
        self.url_var.set(status.url if active else "")
        has_url = bool(status.url) and active
        for button in (self.copy_button, self.open_button):
            button.state(["!disabled"] if has_url else ["disabled"])
        detail = ""
        if status.state == TunnelState.ERROR:
            code = status.detail.split(":", 1)[0]
            known = {
                "missing",
                "session_invalid",
                "port_changed",
                "borrowed_stopped",
                "process_stopped",
                "session_owned",
            }
            detail = t(f"share.error.{code}") if code in known else status.detail
        elif active and self.context.controller.status.state.value != "running":
            detail = t("share.server_not_running", port=self.context.controller.port)
        self.detail_var.set(detail)
        if self.share.guest_overridden:
            self.guest_var.set(t("share.guest_overridden"))
        elif self.share.guest_access_effective():
            self.guest_var.set(t("share.guest_warning"))
        else:
            self.guest_var.set("")
        self._render_qr(status.url if has_url else "")

    def _render_qr(self, url: str) -> None:
        if url == self._qr_url:
            return
        self._qr_url = url
        if not url:
            self.qr_label.configure(image="")
            self._qr_image = None
            return
        try:
            from PIL import ImageTk

            from zonetrading_server.share import qr_image

            self._qr_image = ImageTk.PhotoImage(qr_image(url, box=5), master=self)
            self.qr_label.configure(image=self._qr_image)
        except Exception as error:  # noqa: BLE001 - the URL is still shown
            self.context.report_error(error)
