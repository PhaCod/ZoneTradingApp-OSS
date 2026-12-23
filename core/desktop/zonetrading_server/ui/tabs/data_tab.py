"""Data / Backup tab: backups, schedule, restore, export and import."""

from __future__ import annotations

import tkinter as tk
from pathlib import Path
from tkinter import filedialog, messagebox, ttk

from zonetrading_server import data_tools
from zonetrading_server.desktop_actions import open_folder


class DataTab(ttk.Frame):
    def __init__(self, notebook: ttk.Notebook, context) -> None:
        super().__init__(notebook, padding=12)
        self.context = context
        self.scheduler = context.backups
        t = self.t = context.translate
        runtime = context.settings.runtime
        self.data_dir = Path(runtime.data_dir or context.settings.config_path.parent)
        self.db_path = Path(runtime.users_db)
        self.news_dir = Path(runtime.news_archive_dir)

        backup = ttk.LabelFrame(self, text=t("data.backup.title"), padding=8)
        backup.pack(fill="x")
        ttk.Label(backup, text=t("data.backup.note"), wraplength=780).pack(anchor="w")
        row = ttk.Frame(backup)
        row.pack(fill="x", pady=(6, 0))
        self.backup_button = ttk.Button(
            row, text=t("data.backup.now"), command=self._backup_now
        )
        self.backup_button.pack(side="left")
        ttk.Button(
            row,
            text=t("data.backup.open_folder"),
            command=lambda: open_folder(self._settings().folder_path(self.data_dir)),
        ).pack(side="left", padx=6)
        ttk.Button(row, text=t("data.restore.choose"), command=self._restore).pack(
            side="left"
        )

        schedule = ttk.LabelFrame(self, text=t("data.schedule.title"), padding=8)
        schedule.pack(fill="x", pady=(8, 0))
        value = self._settings()
        self.enabled = tk.BooleanVar(value=value.enabled)
        self.mode = tk.StringVar(value=value.mode)
        self.time = tk.StringVar(value=value.time)
        self.retention = tk.IntVar(value=value.retention)
        self.folder = tk.StringVar(value=str(value.folder_path(self.data_dir)))
        ttk.Checkbutton(
            schedule, text=t("data.schedule.enabled"), variable=self.enabled
        ).grid(row=0, column=0, columnspan=4, sticky="w")
        ttk.Radiobutton(
            schedule, text=t("data.schedule.daily"), variable=self.mode, value="daily"
        ).grid(row=1, column=0, sticky="w")
        ttk.Entry(schedule, textvariable=self.time, width=6).grid(
            row=1, column=1, sticky="w"
        )
        ttk.Radiobutton(
            schedule,
            text=t("data.schedule.startup"),
            variable=self.mode,
            value="startup",
        ).grid(row=1, column=2, sticky="w", padx=(12, 0))
        ttk.Label(schedule, text=t("data.schedule.retention")).grid(
            row=2, column=0, sticky="w", pady=4
        )
        ttk.Spinbox(
            schedule, from_=1, to=365, textvariable=self.retention, width=6
        ).grid(row=2, column=1, sticky="w")
        ttk.Label(schedule, text=t("data.schedule.folder")).grid(
            row=3, column=0, sticky="w"
        )
        ttk.Entry(schedule, textvariable=self.folder, width=60).grid(
            row=3, column=1, columnspan=2, sticky="ew"
        )
        ttk.Button(
            schedule, text=t("data.schedule.browse"), command=self._browse_folder
        ).grid(row=3, column=3, padx=4)
        ttk.Button(
            schedule, text=t("data.schedule.save"), command=self._save_schedule
        ).grid(row=4, column=0, sticky="w", pady=(6, 0))
        self.last_var = tk.StringVar()
        ttk.Label(schedule, textvariable=self.last_var).grid(
            row=4, column=1, columnspan=3, sticky="w", pady=(6, 0)
        )

        export = ttk.LabelFrame(self, text=t("data.export.title"), padding=8)
        export.pack(fill="x", pady=(8, 0))
        top = ttk.Frame(export)
        top.pack(fill="x")
        ttk.Label(top, text=t("data.export.user")).pack(side="left")
        self.user = ttk.Combobox(top, state="readonly", width=36)
        self.user.pack(side="left", padx=6)
        ttk.Button(top, text=t("data.import.choose"), command=self._import).pack(
            side="right"
        )
        buttons = ttk.Frame(export)
        buttons.pack(fill="x", pady=(6, 0))
        for key, command in (
            ("data.export.documents", self._export_documents),
            ("data.export.journal", self._export_journal),
            ("data.export.history", self._export_history),
            ("data.export.news_csv", lambda: self._export_news(True)),
            ("data.export.news_json", lambda: self._export_news(False)),
        ):
            ttk.Button(buttons, text=t(key), command=command).pack(
                side="left", padx=(0, 4)
            )
        ttk.Label(
            export, text=t("data.export.history_note"), foreground="#57606a"
        ).pack(anchor="w", pady=(4, 0))

        self.status = ttk.Label(self, text="", wraplength=780, justify="left")
        self.status.pack(anchor="w", pady=(8, 0))
        self._refresh_users()
        self._render_last()

    # -- helpers -------------------------------------------------------------
    def _settings(self) -> data_tools.BackupSettings:
        return self.scheduler.current()

    def _render_last(self) -> None:
        last = self._settings().lastRun or self.t("data.schedule.never")
        self.last_var.set(self.t("data.schedule.last", when=last))

    def _refresh_users(self) -> None:
        emails = [user["email"] for user in data_tools.list_users(self.db_path)]
        self.user.configure(values=[self.t("data.export.all"), *emails])
        self.user.current(0)

    def _selected_emails(self) -> list[str] | None:
        index = self.user.current()
        return None if index <= 0 else [self.user.get()]

    def _error_text(self, error: Exception) -> str:
        if isinstance(error, data_tools.DataError):
            return self.t(error.key)
        return self.t("data.error.generic", error=f"{type(error).__name__}: {error}")

    def _background(self, work, done) -> None:
        """Run ``work`` off the Tk thread; ``done(result, error)`` on the Tk thread."""

        def run() -> None:
            try:
                result, error = work(), None
            except Exception as failure:  # noqa: BLE001 - shown in a dialog
                result, error = None, failure
            self.context.on_ui(lambda: self.winfo_exists() and done(result, error))

        self.context.run_async(run)

    def _show_error(self, error: Exception) -> None:
        self.status.configure(text=self._error_text(error))
        messagebox.showerror(self.t("tab.data"), self._error_text(error), parent=self)

    # -- backup / schedule -----------------------------------------------------
    def _backup_now(self) -> None:
        self.backup_button.state(["disabled"])
        self.status.configure(text=self.t("data.backup.working"))

        def done(path, error) -> None:
            self.backup_button.state(["!disabled"])
            if error is not None:
                self._show_error(error)
            else:
                self.status.configure(text=self.t("data.backup.done", path=path))

        self._background(lambda: self.scheduler.run_now(data_tools.MANUAL_PREFIX), done)

    def _browse_folder(self) -> None:
        chosen = filedialog.askdirectory(parent=self, initialdir=self.folder.get())
        if chosen:
            self.folder.set(chosen)

    def _save_schedule(self) -> None:
        if not data_tools.valid_time(self.time.get().strip()):
            messagebox.showerror(
                self.t("tab.data"), self.t("data.schedule.bad_time"), parent=self
            )
            return
        value = self._settings()
        value.enabled = self.enabled.get()
        value.mode = self.mode.get()
        value.time = self.time.get().strip()
        try:
            value.retention = max(1, min(365, int(self.retention.get())))
        except (tk.TclError, ValueError):
            value.retention = data_tools.DEFAULT_RETENTION
        folder = self.folder.get().strip()
        default = str(Path(self.data_dir) / "backups")
        value.folder = "" if folder in ("", default) else folder
        self.scheduler.save(value)
        self.retention.set(value.retention)
        self.status.configure(text=self.t("data.schedule.saved"))

    # -- restore -----------------------------------------------------------------
    def _restore(self) -> None:
        chosen = filedialog.askopenfilename(
            parent=self,
            initialdir=str(self._settings().folder_path(self.data_dir)),
            filetypes=[("ZoneTrading backup", "*.zip")],
        )
        if not chosen:
            return
        try:
            preview = data_tools.read_backup(Path(chosen))
        except data_tools.DataError as error:
            self._show_error(error)
            return
        lines = [
            self.t(
                "data.restore.db_line",
                name=name,
                tables=", ".join(
                    f"{table} {count}" for table, count in tables.items() if count
                )
                or "-",
            )
            for name, tables in preview.databases.items()
        ]
        paths = [entry["path"] for entry in preview.entries]
        lines.append(
            self.t(
                "data.restore.files_line",
                count=sum(1 for p in paths if p.startswith("news-archive/")),
                extra=sum(1 for p in paths if p.startswith("files/")),
            )
        )
        if not messagebox.askyesno(
            self.t("data.restore.title"),
            self.t(
                "data.restore.preview",
                created=preview.created_at,
                version=preview.app_version,
                contents="\n".join(lines),
            ),
            icon="warning",
            parent=self,
        ):
            return
        self.status.configure(text=self.t("data.restore.working"))
        controller = self.context.controller

        def work():
            from BE import runtime_config, user_access

            safety = data_tools.restore_backup(
                preview.path,
                self.data_dir,
                self.context.settings.config_path,
                self._settings().folder_path(self.data_dir),
                stop_server=controller.stop,
                start_server=controller.start,
                news_dir=self.news_dir,
            )
            user_access.invalidate_cache()
            runtime_config.reset_access_policy_cache()
            return safety

        def done(safety, error) -> None:
            if error is not None:
                self._show_error(error)
                return
            message = self.t("data.restore.done", path=safety)
            self.status.configure(text=message)
            messagebox.showinfo(self.t("data.restore.title"), message, parent=self)
            self._refresh_users()

        self._background(work, done)

    # -- export ----------------------------------------------------------------------
    def _save_as(self, stem: str, extension: str) -> Path | None:
        chosen = filedialog.asksaveasfilename(
            parent=self,
            defaultextension=extension,
            initialfile=f"{stem}-{data_tools.timestamp()}{extension}",
            filetypes=[(extension.upper().lstrip("."), f"*{extension}")],
        )
        return Path(chosen) if chosen else None

    def _export(self, stem: str, extension: str, produce) -> None:
        path = self._save_as(stem, extension)
        if path is None:
            return

        def work():
            return data_tools.write_text(path, produce())

        def done(written, error) -> None:
            if error is not None:
                self._show_error(error)
            else:
                self.status.configure(text=self.t("data.export.done", path=written))

        self._background(work, done)

    def _export_documents(self) -> None:
        import json

        emails = self._selected_emails()
        self._export(
            "zonetrading-documents",
            ".json",
            lambda: json.dumps(
                data_tools.export_documents(self.db_path, emails),
                indent=2,
                ensure_ascii=False,
            ),
        )

    def _export_journal(self) -> None:
        emails = self._selected_emails()
        self._export(
            "zonetrading-journal",
            ".csv",
            lambda: data_tools.export_journal_csv(self.db_path, emails),
        )

    def _export_history(self) -> None:
        emails = self._selected_emails()
        self._export(
            "zonetrading-paper-history",
            ".csv",
            lambda: data_tools.export_trade_history_csv(self.db_path, emails),
        )

    def _export_news(self, as_csv: bool) -> None:
        self._export(
            "zonetrading-news",
            ".csv" if as_csv else ".json",
            lambda: data_tools.export_news(self.news_dir, as_csv),
        )

    # -- import ------------------------------------------------------------------------
    def _import(self) -> None:
        chosen = filedialog.askopenfilename(
            parent=self, filetypes=[("ZoneTrading export", "*.json")]
        )
        if not chosen:
            return
        try:
            plan = data_tools.read_export(Path(chosen), self.db_path)
        except data_tools.DataError as error:
            self._show_error(error)
            return
        lines = []
        for user in plan.users:
            if user.user_id:
                lines.append(
                    self.t(
                        "data.import.line",
                        email=user.email,
                        workspaces=user.workspaces,
                        templates=user.templates,
                        drawings=user.drawings,
                        symbols=user.drawing_symbols,
                    )
                )
            else:
                lines.append(self.t("data.import.no_user", email=user.email))
        if not plan.importable:
            messagebox.showinfo(
                self.t("data.import.title"),
                "\n".join(lines + ["", self.t("data.import.nothing")]),
                parent=self,
            )
            return
        if not messagebox.askyesno(
            self.t("data.import.title"),
            self.t(
                "data.import.preview",
                date=plan.data.get("exportedAt", "?"),
                lines="\n".join(lines),
            ),
            parent=self,
        ):
            return

        def done(result, error) -> None:
            if error is not None:
                self._show_error(error)
                return
            message = self.t(
                "data.import.done",
                workspaces=result.workspaces,
                templates=result.templates,
                added=result.drawings_added,
                skipped=result.drawings_skipped,
            )
            if result.errors:
                message += "\n\n" + self.t(
                    "data.import.errors", errors="\n".join(result.errors[:10])
                )
            self.status.configure(text=message)
            messagebox.showinfo(self.t("data.import.title"), message, parent=self)

        self._background(lambda: data_tools.apply_import(plan), done)
