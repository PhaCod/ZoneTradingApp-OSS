"""First-run wizard: language/data folder, MT5 (optional), first user, finish."""

from __future__ import annotations

import tkinter as tk
from pathlib import Path
from tkinter import filedialog, messagebox, ttk
from typing import Callable

from zonetrading_server import app_settings
from zonetrading_server.i18n import LANGUAGES, Translator


class FirstRunWizard(tk.Toplevel):
    """``result``: ``"finished"``, ``"later"`` or ``"restart"`` (data dir changed)."""

    def __init__(self, parent, context, on_done: Callable[[str], None]) -> None:
        super().__init__(parent)
        self.context = context
        self.on_done = on_done
        self.result = "later"
        self.step = 0
        self.geometry("620x440")
        self.resizable(True, False)
        self.protocol("WM_DELETE_WINDOW", self._later)
        runtime = context.settings.runtime
        self.initial_dir = str(runtime.data_dir or context.settings.config_path.parent)
        self.language = tk.StringVar(value=context.translate.language)
        self.data_dir = tk.StringVar(value=self.initial_dir)
        self.autostart = tk.BooleanVar(value=False)
        self.open_chart = tk.BooleanVar(
            value=bool(context.settings.launcher.get("openBrowserOnStart"))
        )
        self.email = tk.StringVar()
        self.display_name = tk.StringVar()
        self.password = tk.StringVar()
        self.confirm = tk.StringVar()
        self.live = tk.BooleanVar(value=False)
        self.body = ttk.Frame(self, padding=14)
        self.body.pack(fill="both", expand=True)
        self.footer = ttk.Frame(self, padding=(14, 0, 14, 12))
        self.footer.pack(fill="x")
        self.render()
        self.transient(parent)
        self.lift()
        self.focus_force()

    @property
    def t(self) -> Translator:
        return Translator(self.language.get())

    # -- rendering -------------------------------------------------------------
    def render(self) -> None:
        t = self.t
        self.title(t("wizard.title"))
        for frame in (self.body, self.footer):
            for child in frame.winfo_children():
                child.destroy()
        ttk.Label(self.body, text=t("wizard.step", n=self.step + 1)).pack(anchor="w")
        title = (
            "wizard.s1.title",
            "wizard.s2.title",
            "wizard.s3.title",
            "wizard.s4.title",
        )[self.step]
        ttk.Label(self.body, text=t(title), font=("Segoe UI", 12, "bold")).pack(
            anchor="w", pady=(2, 10)
        )
        (self._step_language, self._step_mt5, self._step_user, self._step_finish)[
            self.step
        ]()
        ttk.Button(self.footer, text=t("wizard.later"), command=self._later).pack(
            side="left"
        )
        if self.step == 3:
            ttk.Button(self.footer, text=t("wizard.finish"), command=self._finish).pack(
                side="right"
            )
        else:
            ttk.Button(self.footer, text=t("wizard.next"), command=self._next).pack(
                side="right"
            )
        if self.step in (1, 2):
            ttk.Button(self.footer, text=t("wizard.skip"), command=self._skip).pack(
                side="right", padx=6
            )
        if self.step > 0:
            ttk.Button(self.footer, text=t("wizard.back"), command=self._back).pack(
                side="right"
            )

    def _step_language(self) -> None:
        t = self.t
        row = ttk.Frame(self.body)
        row.pack(fill="x")
        for code, name in LANGUAGES.items():
            ttk.Radiobutton(
                row,
                text=name,
                value=code,
                variable=self.language,
                command=self.render,
            ).pack(side="left", padx=(0, 12))
        ttk.Label(self.body, text=t("wizard.s1.folder")).pack(anchor="w", pady=(12, 2))
        folder = ttk.Frame(self.body)
        folder.pack(fill="x")
        ttk.Entry(folder, textvariable=self.data_dir).pack(
            side="left", fill="x", expand=True
        )
        ttk.Button(folder, text=t("data.schedule.browse"), command=self._browse).pack(
            side="left", padx=4
        )
        ttk.Label(
            self.body,
            text=t("wizard.s1.folder_note"),
            foreground="#57606a",
            wraplength=560,
        ).pack(anchor="w", pady=(4, 0))

    def _step_mt5(self) -> None:
        t = self.t
        ttk.Label(self.body, text=t("wizard.s2.body"), wraplength=560).pack(anchor="w")
        row = ttk.Frame(self.body)
        row.pack(anchor="w", pady=10)
        ttk.Button(row, text=t("wizard.s2.add"), command=self._add_mt5).pack(
            side="left"
        )
        ttk.Button(row, text=t("wizard.s2.install"), command=self._install_mt5).pack(
            side="left", padx=6
        )
        count = len(self.context.mt5.instances()) if self.context.mt5 else 0
        ttk.Label(self.body, text=t("wizard.s2.count", count=count)).pack(anchor="w")

    def _step_user(self) -> None:
        t = self.t
        ttk.Label(self.body, text=t("wizard.s3.body"), wraplength=560).pack(anchor="w")
        count = len(self.context.users.users()) if self.context.users else 0
        if count:
            ttk.Label(
                self.body, text=t("wizard.s3.exists", count=count), foreground="#1a7f37"
            ).pack(anchor="w", pady=(4, 0))
        grid = ttk.Frame(self.body)
        grid.pack(fill="x", pady=8)
        grid.columnconfigure(1, weight=1)
        for row, (key, variable, show) in enumerate(
            (
                ("users.field.email", self.email, ""),
                ("users.field.display_name", self.display_name, ""),
                ("users.field.password", self.password, "*"),
                ("users.field.confirm", self.confirm, "*"),
            )
        ):
            ttk.Label(grid, text=t(key)).grid(row=row, column=0, sticky="w", pady=2)
            ttk.Entry(grid, textvariable=variable, show=show).grid(
                row=row, column=1, sticky="ew"
            )
        ttk.Checkbutton(self.body, text=t("wizard.s3.live"), variable=self.live).pack(
            anchor="w"
        )
        ttk.Separator(self.body).pack(fill="x", pady=8)
        if app_settings.autostart_supported():
            ttk.Checkbutton(
                self.body, text=t("settings.autostart"), variable=self.autostart
            ).pack(anchor="w")
        ttk.Checkbutton(
            self.body, text=t("settings.open_chart"), variable=self.open_chart
        ).pack(anchor="w")

    def _step_finish(self) -> None:
        ttk.Label(self.body, text=self.t("wizard.s4.body"), wraplength=560).pack(
            anchor="w"
        )

    # -- actions -----------------------------------------------------------------
    def _browse(self) -> None:
        chosen = filedialog.askdirectory(parent=self, initialdir=self.data_dir.get())
        if chosen:
            self.data_dir.set(chosen)

    def _add_mt5(self) -> None:
        from zonetrading_server.mt5.instances import Mt5Instance
        from zonetrading_server.ui.tabs.mt5_dialogs import InstanceDialog, save_instance

        service = self.context.mt5
        dialog = InstanceDialog(
            self,
            self.context,
            Mt5Instance(id=service.new_id(), name="MT5", terminalPath=""),
        )
        self.wait_window(dialog)
        if dialog.result is not None:
            save_instance(self, self.context, dialog.result)
        self.render()

    def _install_mt5(self) -> None:
        from zonetrading_server.ui.tabs.mt5_dialogs import InstallDialog

        dialog = InstallDialog(self, self.context, self.render)
        self.wait_window(dialog)
        self.render()

    def _next(self) -> None:
        if self.step == 0 and not self._apply_language():
            return
        if self.step == 2 and not self._create_user():
            return
        self.step += 1
        self.render()

    def _skip(self) -> None:
        if self.step == 2 and not (self.context.users and self.context.users.users()):
            messagebox.showinfo(
                self.t("wizard.title"), self.t("wizard.s3.required"), parent=self
            )
            return
        self.step += 1
        self.render()

    def _back(self) -> None:
        self.step = max(0, self.step - 1)
        self.render()

    def _apply_language(self) -> bool:
        language = self.language.get()
        if language != self.context.translate.language:
            self.context.set_language(language)
        return True

    def _create_user(self) -> bool:
        users = self.context.users
        if users is None:
            return True
        if not self.email.get().strip() and users.users():
            return True  # optional when accounts exist
        from zonetrading_server.users import UserForm, error_text

        form = UserForm(
            email=self.email.get().strip(),
            display_name=self.display_name.get().strip(),
            live_trading=self.live.get(),
            trade_instances=["default"],
            password=self.password.get(),
            confirm=self.confirm.get(),
        )
        try:
            created = users.create(form)
        except Exception as error:  # noqa: BLE001 - shown to the user
            messagebox.showerror(
                self.t("wizard.title"), error_text(self.t, error), parent=self
            )
            return False
        self.password.set("")
        self.confirm.set("")
        messagebox.showinfo(
            self.t("wizard.title"),
            self.t("wizard.s3.created", email=created.email),
            parent=self,
        )
        return True

    def _finish(self) -> None:
        settings = self.context.settings
        if app_settings.autostart_supported() and self.autostart.get():
            try:
                app_settings.set_autostart(True)
            except OSError as error:
                self.context.report_error(error)
        settings.update(
            openBrowserOnStart=self.open_chart.get(),
            autostart=self.autostart.get(),
            firstRun="done",
        )
        chosen = self.data_dir.get().strip()
        if chosen and Path(chosen) != Path(self.initial_dir):
            settings.update({"dataDir": chosen})
            self.result = "restart"
        else:
            self.result = "finished"
        self.destroy()
        self.on_done(self.result)

    def _later(self) -> None:
        self.result = "later"
        self.destroy()
        self.on_done(self.result)
