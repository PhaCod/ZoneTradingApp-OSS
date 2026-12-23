"""Tk dialogs for MT5 instances. Logic lives in ``zonetrading_server.mt5``."""

from __future__ import annotations

import threading
import tkinter as tk
from pathlib import Path
from tkinter import filedialog, messagebox, simpledialog, ttk
from typing import Any, Callable

from zonetrading_server.mt5 import (
    brokers,
    discovery,
    installer,
    registry_cleanup,
    uninstaller,
    terminal_windows,
)
from zonetrading_server.mt5.instances import InstanceError, Mt5Instance, validate

ROLE_KEYS = ("data", "trade", "both")


def human_size(value: int | None) -> str:
    if value is None:
        return "—"
    size = float(value)
    for unit in ("B", "KB", "MB", "GB"):
        if size < 1024 or unit == "GB":
            return f"{size:.0f} {unit}" if unit == "B" else f"{size:.1f} {unit}"
        size /= 1024
    return str(value)


def save_instance(parent: tk.Misc, context, result) -> Mt5Instance | None:
    """Wait for save with Tk still pumping events, never join a worker on Tk.

    Editing a running instance can stop/restart a worker blocked in initialize.
    Keep that IPC wait and secret encryption off the interface thread.
    """

    busy = tk.Toplevel(parent)
    busy.title(context.translate("tab.mt5"))
    busy.transient(parent.winfo_toplevel())
    busy.protocol("WM_DELETE_WINDOW", lambda: None)
    ttk.Label(busy, text=context.translate("mt5.save.running"), padding=20).pack()
    busy.grab_set()
    saved: list[Mt5Instance] = []

    def finish(value, error) -> None:
        busy.destroy()
        if error is None:
            saved.append(value)
        elif isinstance(error, InstanceError):
            messagebox.showerror(
                context.translate("tab.mt5"),
                context.translate(error.key),
                parent=parent,
            )
        else:
            context.report_error(error)

    def run() -> None:
        try:
            value = context.mt5.save(*result)
        except Exception as error:
            context.on_ui(lambda error=error: finish(None, error))
        else:
            context.on_ui(lambda: finish(value, None))

    context.run_async(run)
    if busy.winfo_exists():
        parent.wait_window(busy)
    return saved[0] if saved else None


def owner_hwnd(widget: tk.Misc) -> int | None:
    """Top-level window handle (Windows) so UAC prompts come to the front."""

    try:
        return int(widget.winfo_toplevel().wm_frame(), 16) or None
    except (tk.TclError, ValueError):
        return None


def ask_password(parent: tk.Misc, t, instance: Mt5Instance) -> str | None:
    return simpledialog.askstring(
        t("mt5.password.title"),
        t("mt5.password.prompt", name=instance.name, login=instance.login),
        show="*",
        parent=parent,
    )


def error_text(t, code: str, message: str = "") -> str:
    key = f"mt5.error.{code}"
    text = t(key)
    if text == key:
        text = t("mt5.error.generic", code=code)
    hint = t(f"mt5.hint.{code}")
    if hint != f"mt5.hint.{code}":
        text = f"{text}\n\n{hint}"
    return f"{text}\n\n({message})" if message else text


class InstanceDialog(tk.Toplevel):
    """Add/edit an instance. ``result`` is ``(instance, password|None)``."""

    def __init__(self, parent, context, instance: Mt5Instance) -> None:
        super().__init__(parent)
        self.context = context
        t = self.t = context.translate
        self.instance = instance
        self.result: tuple[Mt5Instance, str | None] | None = None
        self.title(t("mt5.dialog.edit"))
        self.transient(parent)
        self.resizable(True, False)
        frame = ttk.Frame(self, padding=12)
        frame.pack(fill="both", expand=True)
        frame.columnconfigure(1, weight=1)
        self.name = tk.StringVar(value=instance.name)
        self.path = tk.StringVar(value=instance.terminalPath)
        self.portable = tk.BooleanVar(value=instance.portable)
        self.role = tk.StringVar(value=t(f"mt5.role.{instance.role}"))
        self.autostart = tk.BooleanVar(value=instance.autostart)
        self.start_hidden = tk.BooleanVar(value=instance.startHidden)
        self.default_data = tk.BooleanVar(value=instance.defaultData)
        self.login = tk.StringVar(value=str(instance.login or ""))
        self.server = tk.StringVar(value=instance.server)
        self.password = tk.StringVar()
        self.ask = tk.BooleanVar(value=instance.askPassword)
        self.investor = tk.BooleanVar(value=instance.investorPassword)
        row = 0

        def label(key: str) -> None:
            ttk.Label(frame, text=t(key)).grid(row=row, column=0, sticky="w", pady=2)

        label("mt5.field.name")
        ttk.Entry(frame, textvariable=self.name).grid(row=row, column=1, sticky="ew")
        row += 1
        label("mt5.field.path")
        ttk.Entry(frame, textvariable=self.path, width=48).grid(
            row=row, column=1, sticky="ew"
        )
        ttk.Button(frame, text=t("mt5.button.browse"), command=self._browse).grid(
            row=row, column=2, padx=(4, 0)
        )
        row += 1
        ttk.Checkbutton(
            frame, text=t("mt5.field.portable"), variable=self.portable
        ).grid(row=row, column=1, sticky="w")
        row += 1
        label("mt5.field.role")
        ttk.Combobox(
            frame,
            textvariable=self.role,
            state="readonly",
            values=[t(f"mt5.role.{key}") for key in ROLE_KEYS],
        ).grid(row=row, column=1, sticky="w")
        row += 1
        ttk.Checkbutton(
            frame, text=t("mt5.field.autostart"), variable=self.autostart
        ).grid(row=row, column=1, sticky="w")
        row += 1
        ttk.Checkbutton(
            frame, text=t("mt5.field.start_hidden"), variable=self.start_hidden
        ).grid(row=row, column=1, sticky="w")
        row += 1
        ttk.Checkbutton(
            frame, text=t("mt5.field.default_data"), variable=self.default_data
        ).grid(row=row, column=1, sticky="w")
        row += 1
        ttk.Separator(frame).grid(row=row, column=0, columnspan=3, sticky="ew", pady=6)
        row += 1
        ttk.Label(frame, text=t("mt5.field.login_optional")).grid(
            row=row, column=0, columnspan=3, sticky="w"
        )
        row += 1
        label("mt5.field.login")
        ttk.Entry(frame, textvariable=self.login).grid(row=row, column=1, sticky="ew")
        row += 1
        # Broker search -> server dropdown; free text always allowed.
        self.catalog = self._load_catalog()
        self.broker = tk.StringVar()
        self._server_labels: dict[str, str] = {}
        label("mt5.broker.label")
        self.broker_box = ttk.Combobox(frame, textvariable=self.broker)
        self.broker_box.grid(row=row, column=1, sticky="ew")
        self.broker_box.bind("<KeyRelease>", self._broker_typed)
        self.broker_box.bind("<<ComboboxSelected>>", lambda _e: self._broker_chosen())
        self.broker_box.configure(values=[b.name for b in self.catalog.search("")])
        row += 1
        label("mt5.field.server")
        self.server_box = ttk.Combobox(frame, textvariable=self.server)
        self.server_box.grid(row=row, column=1, sticky="ew")
        self.server_box.bind(
            "<<ComboboxSelected>>",
            lambda _e: self.server.set(self._server_value()),
        )
        ttk.Button(
            frame, text=t("mt5.broker.add_server"), command=self._add_server
        ).grid(row=row, column=2, padx=(4, 0))
        row += 1
        search_row = ttk.Frame(frame)
        search_row.grid(row=row, column=1, columnspan=2, sticky="w", pady=(4, 0))
        ttk.Button(
            search_row,
            text=t("mt5.broker.find_with_mt5"),
            command=self._find_broker_with_mt5,
        ).pack(side="left")
        ttk.Button(
            search_row,
            text=t("mt5.broker.refresh_servers"),
            command=self._refresh_servers,
        ).pack(side="left", padx=(6, 0))
        row += 1
        ttk.Label(
            frame,
            text=t("mt5.broker.hint"),
            wraplength=440,
            justify="left",
            foreground="#666666",
        ).grid(row=row, column=1, columnspan=2, sticky="w")
        row += 1
        if instance.server:
            found = self.catalog.broker_for_server(instance.server)
            if found is not None:
                self.broker.set(found.name)
                self._fill_servers(found, keep=True)
        label("mt5.field.password")
        ttk.Entry(frame, textvariable=self.password, show="*").grid(
            row=row, column=1, sticky="ew"
        )
        row += 1
        if instance.passwordSecret:
            ttk.Label(frame, text=t("mt5.field.password_kept")).grid(
                row=row, column=1, sticky="w"
            )
            row += 1
        ttk.Checkbutton(
            frame, text=t("mt5.field.ask_password"), variable=self.ask
        ).grid(row=row, column=1, sticky="w")
        row += 1
        ttk.Checkbutton(
            frame, text=t("mt5.field.investor"), variable=self.investor
        ).grid(row=row, column=1, sticky="w")
        row += 1
        self.feedback = ttk.Label(frame, text="", wraplength=440, justify="left")
        self.feedback.grid(row=row, column=0, columnspan=3, sticky="w", pady=(8, 0))
        row += 1
        buttons = ttk.Frame(frame)
        buttons.grid(row=row, column=0, columnspan=3, sticky="e", pady=(10, 0))
        self.test_button = ttk.Button(
            buttons, text=t("mt5.button.test"), command=self._test
        )
        self.test_button.pack(side="left", padx=4)
        ttk.Button(buttons, text=t("button.cancel"), command=self.destroy).pack(
            side="left", padx=4
        )
        ttk.Button(buttons, text=t("button.save"), command=self._save).pack(side="left")
        self.grab_set()

    def _load_catalog(self) -> brokers.BrokerCatalog:
        service = self.context.mt5
        try:
            return brokers.load_catalog(service.data_dir, service.instances())
        except Exception:  # noqa: BLE001 - the picker is optional; free text works
            return brokers.BrokerCatalog()

    def _broker_typed(self, event) -> None:
        if event.keysym in ("Up", "Down", "Return", "Escape", "Tab"):
            return
        text = self.broker.get()
        self.broker_box.configure(values=[b.name for b in self.catalog.search(text)])
        found = self.catalog.find(text)
        if found is not None:
            self._fill_servers(found, keep=True)

    def _broker_chosen(self) -> None:
        found = self.catalog.find(self.broker.get())
        if found is not None:
            self._fill_servers(found, keep=False)

    def _fill_servers(self, broker: brokers.Broker, keep: bool) -> None:
        mark = self.t("mt5.broker.local_mark")
        self._server_labels = {}
        values = []
        for entry in broker.ordered_servers():
            text = f"{entry.name}  ({mark})" if entry.local else entry.name
            self._server_labels[text] = entry.name
            values.append(text)
        self.server_box.configure(values=values)
        current = self._server_value()
        if values and (not keep or not current):
            if current.lower() not in broker.servers:
                self.server.set(self._server_labels[values[0]])

    def _server_value(self) -> str:
        text = self.server.get().strip()
        return self._server_labels.get(text, text)

    def _add_server(self) -> None:
        broker_name = simpledialog.askstring(
            self.t("mt5.broker.add_server"),
            self.t("mt5.broker.add_broker_prompt"),
            initialvalue=self.broker.get().strip(),
            parent=self,
        )
        if not broker_name:
            return
        server = simpledialog.askstring(
            self.t("mt5.broker.add_server"),
            self.t("mt5.broker.add_server_prompt"),
            initialvalue=self._server_value(),
            parent=self,
        )
        if not server:
            return
        try:
            brokers.add_user_server(self.context.mt5.data_dir, broker_name, server)
        except (brokers.BrokerInputError, OSError) as error:
            key = getattr(error, "key", "mt5.broker.error.server")
            messagebox.showerror(
                self.t("mt5.broker.add_server"), self.t(key), parent=self
            )
            return
        self.catalog = self._load_catalog()
        found = self.catalog.find(broker_name.strip())
        if found is not None:
            self.broker.set(found.name)
            self._fill_servers(found, keep=True)
        self.server.set(server.strip())
        self.feedback.configure(
            text=self.t("mt5.broker.added", server=server.strip(), broker=broker_name)
        )

    def _find_broker_with_mt5(self) -> None:
        """Start the chosen terminal so the user can search in MT5's own dialog.

        MT5 has no documented switch that opens "Open an Account", so the
        terminal is started (``/portable`` when set) and a short guide is shown.
        """

        path = self.path.get().strip()
        if not path or not Path(path).is_file():
            self._browse()
            path = self.path.get().strip()
            if not path:
                return
        try:
            installer.start_terminal(Path(path), self.portable.get())
        except installer.InstallerError as error:
            messagebox.showerror(
                self.t("mt5.broker.find_with_mt5"), self.t(error.key), parent=self
            )
            return
        except OSError as error:
            messagebox.showerror(
                self.t("mt5.broker.find_with_mt5"),
                self.t("mt5.broker.start_failed", error=str(error)),
                parent=self,
            )
            return
        self.feedback.configure(text=self.t("mt5.broker.find_started_short"))
        messagebox.showinfo(
            self.t("mt5.broker.find_with_mt5"),
            self.t("mt5.broker.find_started"),
            parent=self,
        )

    def _refresh_servers(self) -> None:
        """Rescan Bases/ and common.ini (servers the terminal just downloaded)."""

        self.catalog = self._load_catalog()
        self.broker_box.configure(
            values=[b.name for b in self.catalog.search(self.broker.get())]
        )
        found = self.catalog.find(self.broker.get())
        if found is None and self._server_value():
            found = self.catalog.broker_for_server(self._server_value())
            if found is not None:
                self.broker.set(found.name)
        if found is not None:
            self._fill_servers(found, keep=True)
        local = self.catalog.local_servers()
        self.feedback.configure(
            text=self.t(
                "mt5.broker.refreshed",
                count=len(local),
                servers=", ".join(local[:8]) + (" …" if len(local) > 8 else ""),
            )
        )

    def _browse(self) -> None:
        chosen = filedialog.askopenfilename(
            parent=self,
            title=self.t("mt5.field.path"),
            filetypes=[("terminal64.exe", "terminal64.exe"), ("*.exe", "*.exe")],
        )
        if chosen:
            self.path.set(chosen)

    def _collect(self) -> tuple[Mt5Instance, str | None]:
        role_labels = {self.t(f"mt5.role.{key}"): key for key in ROLE_KEYS}
        login_text = self.login.get().strip()
        if login_text and not login_text.isdigit():
            raise InstanceError("mt5.error.login")
        instance = Mt5Instance(
            id=self.instance.id,
            name=self.name.get().strip(),
            terminalPath=self.path.get().strip(),
            portable=self.portable.get(),
            role=role_labels.get(self.role.get(), "data"),
            autostart=self.autostart.get(),
            startHidden=self.start_hidden.get(),
            defaultData=self.default_data.get(),
            login=int(login_text) if login_text else None,
            server=self._server_value(),
            passwordSecret=self.instance.passwordSecret,
            askPassword=self.ask.get(),
            investorPassword=self.investor.get(),
            managedFolder=self.instance.managedFolder,
        )
        validate(instance)
        password = self.password.get()
        return instance, (password if password else None)

    def _test(self) -> None:
        try:
            instance, password = self._collect()
        except InstanceError as error:
            self.feedback.configure(text=self.t(error.key))
            return
        self.test_button.state(["disabled"])
        self.feedback.configure(text=self.t("mt5.test.running"))

        def run() -> None:
            result = self.context.mt5.test(instance, password)
            self.context.on_ui(lambda: self._show_test(result))

        self.context.run_async(run)

    def _show_test(self, result: dict[str, Any]) -> None:
        if not self.winfo_exists():
            return
        self.test_button.state(["!disabled"])
        if result.get("ok"):
            account = (result.get("status") or {}).get("account") or {}
            self.feedback.configure(
                text=self.t(
                    "mt5.test.ok",
                    login=account.get("login", "?"),
                    server=account.get("server", "?"),
                    company=account.get("company", ""),
                    balance=account.get("balance", ""),
                    currency=account.get("currency", ""),
                )
            )
        else:
            self.feedback.configure(
                text=error_text(
                    self.t, result.get("code", ""), result.get("message", "")
                )
            )

    def _save(self) -> None:
        try:
            self.result = self._collect()
        except InstanceError as error:
            messagebox.showerror(
                self.t("mt5.dialog.edit"), self.t(error.key), parent=self
            )
            return
        self.destroy()


class InstallDialog(tk.Toplevel):
    """Download/run an installer, detect the terminal, offer to add/start it."""

    def __init__(self, parent, context, on_added: Callable[[], None]) -> None:
        super().__init__(parent)
        self.context = context
        self._setup_scope = terminal_windows.interactive_setup()
        self._setup_scope.__enter__()
        self._before: set[str] | None = None
        self._scan_roots: list[Path] = []
        self._scan_target: Path | None = None
        self._install_running = False
        self._created_portable: Path | None = None
        self.on_added = on_added
        t = self.t = context.translate
        self.title(t("mt5.install.title"))
        self.transient(parent)
        frame = ttk.Frame(self, padding=12)
        frame.pack(fill="both", expand=True)
        frame.columnconfigure(1, weight=1)
        data_dir = context.mt5.data_dir
        self.name = tk.StringVar(value="MT5")
        self.source = tk.StringVar(value="official")
        self.url = tk.StringVar(value=installer.OFFICIAL_INSTALLER_URL)
        self.file = tk.StringVar()
        self.target_mode = tk.StringVar(value="portable")
        self.target = tk.StringVar(value=str(installer.default_target(data_dir, "MT5")))
        self.cancel = threading.Event()
        rows = [
            ("mt5.field.name", ttk.Entry(frame, textvariable=self.name)),
        ]
        for index, (key, widget) in enumerate(rows):
            ttk.Label(frame, text=t(key)).grid(row=index, column=0, sticky="w")
            widget.grid(row=index, column=1, sticky="ew")
        ttk.Label(frame, text=t("mt5.install.source")).grid(
            row=1, column=0, sticky="nw"
        )
        source = ttk.Frame(frame)
        source.grid(row=1, column=1, sticky="ew")
        source.columnconfigure(1, weight=1)
        ttk.Radiobutton(
            source,
            text=t("mt5.install.official"),
            variable=self.source,
            value="official",
        ).grid(row=0, column=0, columnspan=2, sticky="w")
        ttk.Radiobutton(
            source, text=t("mt5.install.url"), variable=self.source, value="url"
        ).grid(row=1, column=0, sticky="w")
        ttk.Entry(source, textvariable=self.url).grid(row=1, column=1, sticky="ew")
        ttk.Radiobutton(
            source, text=t("mt5.install.file"), variable=self.source, value="file"
        ).grid(row=2, column=0, sticky="w")
        ttk.Entry(source, textvariable=self.file).grid(row=2, column=1, sticky="ew")
        ttk.Button(source, text=t("mt5.button.browse"), command=self._browse_file).grid(
            row=2, column=2
        )
        ttk.Label(frame, text=t("mt5.install.target")).grid(
            row=2, column=0, sticky="nw"
        )
        target = ttk.Frame(frame)
        target.grid(row=2, column=1, sticky="ew")
        target.columnconfigure(0, weight=1)
        ttk.Radiobutton(
            target,
            text=t("mt5.install.target_portable"),
            variable=self.target_mode,
            value="portable",
            command=self._default_target,
        ).grid(row=0, column=0, sticky="w")
        ttk.Radiobutton(
            target,
            text=t("mt5.install.target_custom"),
            variable=self.target_mode,
            value="custom",
        ).grid(row=1, column=0, sticky="w")
        ttk.Entry(target, textvariable=self.target).grid(row=2, column=0, sticky="ew")
        ttk.Button(
            target, text=t("mt5.button.browse"), command=self._browse_target
        ).grid(row=2, column=1)
        ttk.Label(
            frame, text=t("mt5.install.note"), wraplength=460, justify="left"
        ).grid(row=3, column=0, columnspan=2, sticky="w", pady=6)
        self.progress = ttk.Progressbar(frame, mode="determinate", maximum=100)
        self.progress.grid(row=4, column=0, columnspan=2, sticky="ew")
        self.status = ttk.Label(frame, text="", wraplength=460, justify="left")
        self.status.grid(row=5, column=0, columnspan=2, sticky="w", pady=4)
        self.found = tk.Listbox(frame, height=4)
        self.found.grid(row=6, column=0, columnspan=2, sticky="ew")
        buttons = ttk.Frame(frame)
        buttons.grid(row=7, column=0, columnspan=2, sticky="e", pady=(8, 0))
        self.start_button = ttk.Button(
            buttons, text=t("mt5.install.start"), command=self._start
        )
        self.start_button.pack(side="left", padx=4)
        self.add_button = ttk.Button(
            buttons, text=t("mt5.install.add"), command=self._add
        )
        self.add_button.pack(side="left", padx=4)
        self.add_button.state(["disabled"])
        self.portable_button = ttk.Button(
            buttons, text=t("mt5.install.run_portable"), command=self._run_portable
        )
        self.portable_button.pack(side="left", padx=4)
        self.portable_button.state(["disabled"])
        self.rescan_button = ttk.Button(
            buttons, text=t("mt5.install.rescan"), command=self._rescan
        )
        self.rescan_button.pack(side="left", padx=4)
        self.rescan_button.state(["disabled"])
        ttk.Button(buttons, text=t("button.close"), command=self._close).pack(
            side="left"
        )
        self.candidates: list[Path] = []
        self.protocol("WM_DELETE_WINDOW", self._close)

    def _default_target(self) -> None:
        self.target.set(
            str(installer.default_target(self.context.mt5.data_dir, self.name.get()))
        )

    def _browse_file(self) -> None:
        chosen = filedialog.askopenfilename(parent=self, filetypes=[("*.exe", "*.exe")])
        if chosen:
            self.file.set(chosen)
            self.source.set("file")

    def _browse_target(self) -> None:
        chosen = filedialog.askdirectory(parent=self)
        if chosen:
            self.target.set(chosen)
            self.target_mode.set("custom")

    def _close(self) -> None:
        self.cancel.set()
        self.destroy()

    def destroy(self) -> None:
        scope, self._setup_scope = getattr(self, "_setup_scope", None), None
        if scope is not None:
            scope.__exit__(None, None, None)
        super().destroy()

    def _ui(self, callback: Callable[[], None]) -> None:
        self.context.on_ui(lambda: self.winfo_exists() and callback())

    def _start(self) -> None:
        if self._install_running:
            return
        self._install_running = True
        self.start_button.state(["disabled"])
        self.progress.configure(value=0)
        source, url, file = self.source.get(), self.url.get(), self.file.get()
        target = Path(self.target.get()) if self.target.get().strip() else None
        if target is None:
            self._failed(self.t("mt5.install.error.target"))
            return
        self._scan_target = target
        self._created_portable = None
        data_dir = self.context.mt5.data_dir
        roots = [*discovery.program_folders(), data_dir / discovery.PORTABLE_DIR]
        if target is not None:
            roots.append(target.parent)
            if (target / "terminal64.exe").is_file():
                self._failed(self.t("mt5.install.existing_target"))
                return
        try:
            installer.validate_install_target(target)
        except installer.InstallerError as error:
            self._failed(self.t(error.key))
            return
        self.candidates = []
        self.found.delete(0, "end")
        self.add_button.state(["disabled"])
        self.portable_button.state(["disabled"])
        self._scan_roots = roots
        self.rescan_button.state(["disabled"])

        def progress(done: int, total: int | None) -> None:
            percent = (done * 100 / total) if total else 0
            self._ui(
                lambda: (
                    self.progress.configure(value=percent),
                    self.status.configure(
                        text=self.t("mt5.install.downloading", size=human_size(done))
                    ),
                )
            )

        def run() -> None:
            try:
                before = (
                    self._before
                    if self._before is not None
                    else installer.known_terminals(roots)
                )
                self._before = before
                self._ui(lambda: self.rescan_button.state(["!disabled"]))
                template = (
                    installer.portable_source(roots) if source == "official" else None
                )
                if template is not None:
                    self._ui(
                        lambda: self.status.configure(
                            text=self.t(
                                "mt5.install.copying",
                                source=str(template),
                                target=str(target),
                            )
                        )
                    )
                    terminal = installer.create_portable(template, target, self.cancel)
                    self._created_portable = terminal
                    self._ui(lambda: self._installed([terminal]))
                    return
                if source == "file":
                    path = Path(file)
                else:
                    url_value = (
                        installer.OFFICIAL_INSTALLER_URL
                        if source == "official"
                        else url
                    )
                    path = installer.download(
                        url_value, data_dir, progress, self.cancel
                    )
                if self.cancel.is_set():
                    return
                if target is not None:
                    target.mkdir(parents=True, exist_ok=True)
                self._ui(
                    lambda: self.status.configure(
                        text=self.t("mt5.install.running", target=str(target or ""))
                    )
                )
                code = installer.run_installer(path, target=target)
                if code != 0:
                    raise installer.InstallerError("mt5.install.error.exit")
                found = installer.detect_new_terminals(before, roots, target)
                self._ui(lambda: self._installed(found))
            except installer.InstallerError as error:
                key = error.key
                status = error.status
                self._ui(lambda: self._failed(self.t(key, status=status)))
            except Exception as error:  # network/OS errors
                name = type(error).__name__
                self._ui(
                    lambda: self._failed(
                        self.t("mt5.install.error.generic", error=name)
                    )
                )

        self.context.run_async(run)

    def _failed(self, text: str) -> None:
        self._install_running = False
        self.status.configure(text=text)
        self.start_button.state(["!disabled"])
        if self._before is not None:
            self.rescan_button.state(["!disabled"])

    def _installed(self, found: list[Path]) -> None:
        self._install_running = False
        self.progress.configure(value=100)
        self._show_found(found)

    def _rescan(self) -> None:
        if self._before is None:
            return
        target = self._scan_target or (
            Path(self.target.get()) if self.target.get().strip() else None
        )
        self.rescan_button.state(["disabled"])

        def run():
            try:
                found = installer.detect_new_terminals(
                    self._before, self._scan_roots, target
                )
                self._ui(lambda: self._show_found(found))
            except Exception as error:
                name = type(error).__name__
                self._ui(
                    lambda: (
                        self.status.configure(
                            text=self.t("mt5.install.error.generic", error=name)
                        ),
                        self.rescan_button.state(["!disabled"]),
                    )
                )

        self.context.run_async(run)

    def _show_found(self, found: list[Path]) -> None:
        if self._scan_target is not None:
            wanted = (self._scan_target / "terminal64.exe").resolve()
            found = [path for path in found if path.resolve() == wanted]
        self.candidates = found
        self.found.delete(0, "end")
        for path in found:
            self.found.insert("end", str(path))
        if found:
            self.found.selection_set(0)
            self.status.configure(text=self.t("mt5.install.detected", count=len(found)))
            self.add_button.state(["!disabled"])
            self.portable_button.state(["!disabled"])
        else:
            self.status.configure(
                text=self.t(
                    (
                        "mt5.install.target_missing"
                        if self._scan_target is not None
                        else "mt5.install.none"
                    ),
                    target=str(self._scan_target or self.target.get()),
                )
            )
            self.add_button.state(["disabled"])
            self.portable_button.state(["disabled"])
        self.start_button.state(
            ["disabled"] if self._install_running else ["!disabled"]
        )
        self.rescan_button.state(["!disabled"])

    def _selected(self) -> Path | None:
        selection = self.found.curselection()
        return self.candidates[selection[0]] if selection else None

    def _portable_choice(self, path: Path) -> bool:
        data_root = (self.context.mt5.data_dir / discovery.PORTABLE_DIR).resolve()
        return path == self._created_portable or path.resolve().is_relative_to(
            data_root
        )

    def _run_portable(self) -> None:
        path = self._selected()
        if path is not None:
            try:
                installer.start_terminal(path, True)
            except Exception as error:
                messagebox.showerror(self.title(), str(error), parent=self)

    def _add(self) -> None:
        path = self._selected()
        if path is None:
            return
        service = self.context.mt5
        if any(
            Path(item.terminalPath).resolve() == path.resolve()
            for item in service.instances()
        ):
            self.status.configure(text=self.t("mt5.install.already_added"))
            return
        instance = Mt5Instance(
            id=service.new_id(),
            name=self.name.get().strip() or "MT5",
            terminalPath=str(path),
            portable=self._portable_choice(path),
            managedFolder=path.resolve().is_relative_to(
                (service.data_dir / discovery.PORTABLE_DIR).resolve()
            ),
        )
        dialog = InstanceDialog(self, self.context, instance)
        self.wait_window(dialog)
        if dialog.result is not None and save_instance(
            self, self.context, dialog.result
        ):
            self.on_added()


class ConfirmDeleteDialog(tk.Toplevel):
    """Shows exact paths and total size; requires typing the name."""

    def __init__(
        self, parent, t, title: str, name: str, lines: list[str], total: str
    ) -> None:
        super().__init__(parent)
        self.confirmed = False
        self.title(title)
        self.transient(parent)
        frame = ttk.Frame(self, padding=12)
        frame.pack(fill="both", expand=True)
        ttk.Label(
            frame, text=t("mt5.delete.paths"), font=("Segoe UI", 10, "bold")
        ).pack(anchor="w")
        text = tk.Text(frame, height=min(10, len(lines) + 1), width=80)
        text.insert("1.0", "\n".join(lines))
        text.configure(state="disabled")
        text.pack(fill="both", expand=True, pady=4)
        ttk.Label(frame, text=t("mt5.delete.total", size=total)).pack(anchor="w")
        ttk.Label(
            frame, text=t("mt5.delete.type_name", name=name), wraplength=520
        ).pack(anchor="w", pady=(8, 2))
        self.typed = tk.StringVar()
        ttk.Entry(frame, textvariable=self.typed).pack(fill="x")
        buttons = ttk.Frame(frame)
        buttons.pack(anchor="e", pady=(10, 0))
        confirm = ttk.Button(buttons, text=t("mt5.delete.confirm"), command=self._ok)
        confirm.pack(side="left", padx=4)
        confirm.state(["disabled"])
        ttk.Button(buttons, text=t("button.cancel"), command=self.destroy).pack(
            side="left"
        )
        self.typed.trace_add(
            "write",
            lambda *_: confirm.state(
                ["!disabled"]
                if self.typed.get().strip() == name.strip()
                else ["disabled"]
            ),
        )
        self.grab_set()

    def _ok(self) -> None:
        self.confirmed = True
        self.destroy()


class InstallationsDialog(tk.Toplevel):
    """Detection list plus remove/uninstall/delete actions."""

    COLUMNS = ("name", "path", "size", "configured", "running", "data")

    def __init__(self, parent, context, on_changed: Callable[[], None]) -> None:
        super().__init__(parent)
        self.context = context
        self.on_changed = on_changed
        t = self.t = context.translate
        self.title(t("mt5.manage.title"))
        self.geometry("980x460")
        self.items: list[discovery.Installation] = []
        self.found: list[discovery.Installation] = []
        frame = ttk.Frame(self, padding=10)
        frame.pack(fill="both", expand=True)
        ttk.Label(
            frame, text=t("mt5.manage.warning"), wraplength=940, justify="left"
        ).pack(anchor="w")
        self.tree = ttk.Treeview(
            frame, columns=self.COLUMNS, show="headings", height=10
        )
        for column, width in zip(self.COLUMNS, (180, 300, 80, 90, 70, 240)):
            self.tree.heading(column, text=t(f"mt5.manage.col.{column}"))
            self.tree.column(column, width=width, stretch=column in ("path", "data"))
        # Stale registry entries are greyed and labelled, never shown as installs.
        self.tree.tag_configure("stale", foreground="#888888")
        self.tree.pack(fill="both", expand=True, pady=6)
        options = ttk.Frame(frame)
        options.pack(fill="x")
        self.delete_data = tk.BooleanVar(value=False)
        self.backup = tk.BooleanVar(value=True)
        self.silent = tk.BooleanVar(value=False)
        self.show_stale = tk.BooleanVar(value=True)
        ttk.Checkbutton(
            options, text=t("mt5.manage.delete_data"), variable=self.delete_data
        ).pack(side="left")
        ttk.Checkbutton(
            options, text=t("mt5.manage.backup"), variable=self.backup
        ).pack(side="left", padx=8)
        ttk.Checkbutton(
            options, text=t("mt5.manage.silent"), variable=self.silent
        ).pack(side="left")
        ttk.Checkbutton(
            options,
            text=t("mt5.manage.show_stale"),
            variable=self.show_stale,
            command=lambda: self._render(self.found),
        ).pack(side="left", padx=8)
        buttons = ttk.Frame(frame)
        buttons.pack(fill="x", pady=(6, 0))
        for key, command in (
            ("mt5.manage.refresh", self.refresh),
            ("mt5.manage.remove_app", self._remove_from_app),
            ("mt5.manage.close_terminal", self._close_terminal),
            ("mt5.manage.uninstall", self._uninstall),
            ("mt5.manage.delete_folder", self._delete_folder),
            ("mt5.manage.delete_data_only", self._delete_data_only),
            ("mt5.manage.clean_registry", self._clean_registry),
        ):
            ttk.Button(buttons, text=t(key), command=command).pack(side="left", padx=3)
        self.status = ttk.Label(frame, text="")
        self.status.pack(anchor="w", pady=(4, 0))
        self.refresh()

    # -- scanning ---------------------------------------------------------------
    def refresh(self) -> None:
        self.status.configure(text=self.t("mt5.manage.scanning"))
        service = self.context.mt5

        def run() -> None:
            from zonetrading_server.mt5.processes import running_executables

            found = discovery.discover(
                service.instances(),
                service.data_dir,
                process_lister=running_executables,
                with_sizes=True,
            )
            self.context.on_ui(lambda: self.winfo_exists() and self._render(found))

        self.context.run_async(run)

    def _render(self, found: list[discovery.Installation]) -> None:
        self.found = found
        stale_count = sum(1 for item in found if item.stale)
        if not self.show_stale.get():
            found = [item for item in found if not item.stale]
        self.items = found
        self.tree.delete(*self.tree.get_children())
        yes, no = self.t("mt5.yes"), self.t("mt5.no")
        for index, item in enumerate(found):
            if item.stale:
                self.tree.insert(
                    "",
                    "end",
                    iid=str(index),
                    tags=("stale",),
                    values=(
                        f"{item.name} — {self.t('mt5.manage.stale')}",
                        str(item.install_dir or ""),
                        (
                            self.t("mt5.manage.missing")
                            if item.missing
                            else human_size(item.size)
                        ),
                        no,
                        no,
                        item.registry_key or "",
                    ),
                )
                continue
            data = "; ".join(
                f"{folder.path.name} [{', '.join(folder.contents)}] {human_size(folder.size)}"
                for folder in item.data_folders
            )
            if item.portable_data:
                data = f"{self.t('mt5.manage.portable_data')} {data}".strip()
            self.tree.insert(
                "",
                "end",
                iid=str(index),
                values=(
                    item.name,
                    str(item.install_dir or ""),
                    (
                        self.t("mt5.manage.missing")
                        if item.install_dir is not None and item.missing
                        else human_size(item.size)
                    ),
                    ", ".join(item.configured_ids) or no,
                    yes if item.running else no,
                    data,
                ),
            )
        if stale_count:
            text = self.t(
                "mt5.manage.found_stale",
                count=len(self.found) - stale_count,
                stale=stale_count,
            )
        else:
            text = self.t("mt5.manage.found", count=len(found))
        self.status.configure(text=text)

    def _selected(self) -> discovery.Installation | None:
        selection = self.tree.selection()
        if not selection:
            messagebox.showinfo(self.title(), self.t("mt5.manage.select"), parent=self)
            return None
        return self.items[int(selection[0])]

    # -- actions ------------------------------------------------------------------
    def _remove_from_app(self) -> None:
        item = self._selected()
        if item is None or not item.configured_ids:
            return
        if messagebox.askyesno(
            self.title(),
            self.t("mt5.manage.remove_app_confirm", name=item.name),
            parent=self,
        ):
            for instance_id in item.configured_ids:
                self.context.mt5.remove_from_app(instance_id)
            self.on_changed()
            self.refresh()

    def _close_terminal(self) -> None:
        item = self._selected()
        if item is None or not item.running:
            return
        from zonetrading_server.mt5 import processes

        processes.request_close(item.running_pids)
        self.status.configure(text=self.t("mt5.manage.closing"))
        self.after(3000, self.refresh)

    def _guard_running(self, item: discovery.Installation) -> bool:
        if item.running:
            if messagebox.askyesno(
                self.title(), self.t("mt5.manage.running_close"), parent=self
            ):
                self._close_terminal()
            return False
        return True

    def _context(self) -> uninstaller.SafetyContext:
        return uninstaller.safety_context(self.context.mt5.data_dir, self.items)

    def _confirm_and_delete(self, item, delete_folder: bool, delete_data: bool) -> None:
        if not self._guard_running(item):
            return
        context = self._context()
        try:
            plan = uninstaller.build_plan(
                item,
                context,
                delete_folder=delete_folder,
                delete_data=delete_data,
                backup_mql5=self.backup.get(),
                backup_dir=self.context.mt5.data_dir / "backups" / "mt5",
            )
        except uninstaller.UnsafePath as error:
            messagebox.showerror(
                self.title(),
                self.t(
                    "mt5.delete.refused",
                    reason=self.t(f"mt5.unsafe.{error.reason}"),
                    path=error.path,
                ),
                parent=self,
            )
            return
        if not plan.paths:
            return
        lines = [f"{p.path}  ({human_size(p.size)})" for p in plan.paths]
        if plan.backup_target is not None:
            lines.append(self.t("mt5.delete.backup_to", path=str(plan.backup_target)))
        dialog = ConfirmDeleteDialog(
            self,
            self.t,
            self.t("mt5.manage.delete_folder"),
            item.name,
            lines,
            human_size(plan.total_size),
        )
        self.wait_window(dialog)
        if not dialog.confirmed:
            return
        self.status.configure(text=self.t("mt5.delete.working"))
        service = self.context.mt5

        def run() -> None:
            from zonetrading_server.mt5.processes import running_executables

            try:
                uninstaller.execute_plan(
                    plan,
                    context,
                    confirmed=True,
                    stop_workers=service.stop_ids,
                    process_lister=running_executables,
                )
                for instance_id in item.configured_ids if delete_folder else []:
                    service.remove_from_app(instance_id)
                message = self.t("mt5.delete.done")
            except uninstaller.TerminalRunning:
                message = self.t("mt5.manage.running_close")
            except uninstaller.UnsafePath as error:
                message = self.t(
                    "mt5.delete.refused",
                    reason=self.t(f"mt5.unsafe.{error.reason}"),
                    path=error.path,
                )
            except OSError as error:
                message = self.t("mt5.delete.partial", error=type(error).__name__)
            self.context.on_ui(lambda: self._after_action(message))

        self.context.run_async(run)

    def _after_action(self, message: str) -> None:
        self.on_changed()
        if self.winfo_exists():
            self.status.configure(text=message)
            self.refresh()

    def _delete_folder(self) -> None:
        item = self._selected()
        if item is not None:
            self._confirm_and_delete(
                item, item.install_dir is not None, self.delete_data.get()
            )

    def _delete_data_only(self) -> None:
        item = self._selected()
        if item is not None and item.data_folders:
            self._confirm_and_delete(item, False, True)

    def _uninstall(self) -> None:
        item = self._selected()
        if item is None:
            return
        if item.stale:
            messagebox.showinfo(
                self.title(), self.t("mt5.manage.stale_use_clean"), parent=self
            )
            return
        if "registry" not in item.sources or not item.uninstall_string:
            messagebox.showinfo(
                self.title(), self.t("mt5.manage.no_uninstaller"), parent=self
            )
            return
        if not self._guard_running(item):
            return
        dialog = ConfirmDeleteDialog(
            self,
            self.t,
            self.t("mt5.manage.uninstall"),
            item.name,
            [str(item.install_dir), item.uninstall_string],
            human_size(item.size),
        )
        self.wait_window(dialog)
        if not dialog.confirmed:
            return
        service = self.context.mt5
        delete_data = self.delete_data.get()
        self.status.configure(text=self.t("mt5.manage.uninstalling"))

        def run() -> None:
            from zonetrading_server.mt5.processes import running_executables

            try:
                code = uninstaller.run_uninstaller(
                    item,
                    silent=self.silent.get(),
                    confirmed=True,
                    stop_workers=service.stop_ids,
                    process_lister=running_executables,
                )
                message = self.t("mt5.manage.uninstalled", code=code)
                for instance_id in item.configured_ids:
                    service.remove_from_app(instance_id)
            except uninstaller.TerminalRunning:
                message = self.t("mt5.manage.running_close")
            except (uninstaller.UnsafePath, OSError) as error:
                message = self.t("mt5.delete.partial", error=str(error))
            self.context.on_ui(lambda: self._after_action(message))
            if delete_data and item.data_folders:
                self.context.on_ui(
                    lambda: self.winfo_exists()
                    and self._confirm_and_delete(item, False, True)
                )

        self.context.run_async(run)

    def _clean_registry(self) -> None:
        """Confirm -> (UAC) -> success/failure dialog -> refresh. Never silent."""

        item = self._selected()
        if item is None:
            return
        if not item.stale or not item.registry_key:
            messagebox.showinfo(
                self.title(), self.t("mt5.manage.clean_not_stale"), parent=self
            )
            return
        key = item.registry_key
        if not messagebox.askyesno(
            self.t("mt5.manage.clean_registry"),
            self.t(
                "mt5.registry.confirm",
                key=key,
                path=str(item.install_dir or "—"),
            ),
            icon="warning",
            parent=self,
        ):
            return
        self.status.configure(text=self.t("mt5.registry.working"))
        self.configure(cursor="watch")
        hwnd = owner_hwnd(self)

        def run() -> None:
            try:
                registry_cleanup.clean_registry_key(key, hwnd=hwnd)
                ok, message = True, self.t("mt5.registry.done", key=key)
            except registry_cleanup.CleanupError as error:
                ok, message = False, self._cleanup_error_text(error)
            except Exception as error:  # noqa: BLE001 - always report a result
                ok, message = False, self.t(
                    "mt5.registry.detail", detail=type(error).__name__
                )
            self.context.on_ui(lambda: self._clean_finished(ok, message))

        self.context.run_async(run)

    def _cleanup_error_text(self, error: "registry_cleanup.CleanupError") -> str:
        text = self.t(f"mt5.registry.error.{error.reason}")
        if text == f"mt5.registry.error.{error.reason}":
            text = self.t("mt5.registry.error.failed")
        if error.reason in ("failed", "elevation_failed") and error.detail:
            text += "\n\n" + self.t("mt5.registry.detail", detail=error.detail)
        return text

    def _clean_finished(self, ok: bool, message: str) -> None:
        if not self.winfo_exists():
            self.on_changed()
            return
        self.configure(cursor="")
        self._after_action(message)
        if ok:
            messagebox.showinfo(
                self.t("mt5.manage.clean_registry"), message, parent=self
            )
        else:
            messagebox.showerror(
                self.t("mt5.registry.failed_title"), message, parent=self
            )
