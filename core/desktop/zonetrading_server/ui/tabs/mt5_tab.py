"""MT5 accounts tab: instance list and actions (logic in ``zonetrading_server.mt5``)."""

from __future__ import annotations

import tkinter as tk
from tkinter import messagebox, ttk

from zonetrading_server.mt5.instances import Mt5Instance
from zonetrading_server.ui.tabs.mt5_dialogs import (
    InstallDialog,
    InstallationsDialog,
    InstanceDialog,
    ask_password,
    error_text,
    save_instance,
)


class Mt5Tab(ttk.Frame):
    COLUMNS = ("name", "role", "account", "status", "algo")

    def __init__(self, notebook: ttk.Notebook, context) -> None:
        super().__init__(notebook, padding=12)
        self.context = context
        t = self.t = context.translate
        if context.mt5 is None:
            ttk.Label(self, text=t("mt5.unavailable")).pack(anchor="w")
            return
        self.tree = ttk.Treeview(self, columns=self.COLUMNS, show="headings", height=8)
        for column, width in zip(self.COLUMNS, (170, 100, 250, 180, 90)):
            self.tree.heading(column, text=t(f"mt5.col.{column}"))
            self.tree.column(column, width=width, stretch=column != "role")
        self.tree.pack(fill="both", expand=True)
        rows = [
            (
                ("mt5.button.add", self._add),
                ("mt5.button.edit", self._edit),
                ("mt5.button.remove", self._remove),
                ("mt5.button.start", self._start),
                ("mt5.button.stop", self._stop),
                ("mt5.button.test", self._test),
            ),
            (
                ("mt5.button.open_terminal", self._open_terminal),
                ("mt5.button.hide_terminal", self._hide_terminal),
                ("mt5.button.install", self._install),
                ("mt5.button.manage", self._manage),
            ),
            (
                ("mt5.algo.button.toggle", self._toggle_algo),
                ("mt5.algo.button.startup_on", lambda: self._algo_startup(True)),
                ("mt5.algo.button.startup_off", lambda: self._algo_startup(False)),
                ("mt5.mapping.button", self._mapping),
            ),
        ]
        for row in rows:
            bar = ttk.Frame(self)
            bar.pack(fill="x", pady=(6, 0))
            for key, command in row:
                ttk.Button(bar, text=t(key), command=command).pack(
                    side="left", padx=(0, 6)
                )
        self.detail = ttk.Label(
            self, text=t("mt5.help"), wraplength=780, justify="left"
        )
        self.detail.pack(anchor="w", pady=(8, 0))
        context.mt5.manager.subscribe(lambda _handle: context.on_ui(self.refresh))
        # Saves from anywhere (wizard, install dialog, other tabs) refresh the list.
        context.mt5.subscribe(lambda: context.on_ui(self.refresh))
        self.tree.bind("<<TreeviewSelect>>", lambda _event: self._show_detail())
        self.refresh()

    def refresh(self) -> None:
        if not self.winfo_exists():
            return
        selected = self.tree.selection()
        self.tree.delete(*self.tree.get_children())
        manager = self.context.mt5.manager
        for instance in self.context.mt5.instances():
            handle = manager.get(instance.id)
            state = handle.state if handle else None
            account = (state.account if state else None) or {}
            who = (
                f"{account.get('company', '')} · {account.get('login')}@{account.get('server')}"
                if account
                else (f"{instance.login}@{instance.server}" if instance.login else "—")
            )
            status = self.t(f"mt5.status.{state.status}") if state else "—"
            if state and state.ping:
                status += f" · {int(state.ping) / 1000:.0f} ms"
            algo = "—"
            allowed = getattr(state, "trade_allowed", None)
            if state and getattr(state, "connected", False) and allowed is not None:
                algo = self.t("mt5.algo.on" if allowed else "mt5.algo.off")
            self.tree.insert(
                "",
                "end",
                iid=instance.id,
                values=(
                    instance.name,
                    self.t(f"mt5.role.{instance.role}"),
                    who,
                    status,
                    algo,
                ),
            )
        keep = [item for item in selected if self.tree.exists(item)]
        if keep:
            self.tree.selection_set(keep)

    def _selected(self) -> Mt5Instance | None:
        selection = self.tree.selection()
        if not selection:
            messagebox.showinfo(self.t("tab.mt5"), self.t("mt5.select"), parent=self)
            return None
        return next(
            (item for item in self.context.mt5.instances() if item.id == selection[0]),
            None,
        )

    def _show_detail(self) -> None:
        selection = self.tree.selection()
        handle = self.context.mt5.manager.get(selection[0]) if selection else None
        if handle is None:
            return
        state = handle.state
        text = f"{handle.instance.terminalPath}"
        if state.error_code:
            text += "\n" + error_text(self.t, state.error_code)
        self.detail.configure(text=text)

    def _edit_dialog(self, instance: Mt5Instance) -> None:
        dialog = InstanceDialog(self, self.context, instance)
        self.wait_window(dialog)
        if dialog.result is not None:
            save_instance(self, self.context, dialog.result)
            self.refresh()

    def _add(self) -> None:
        service = self.context.mt5
        self._edit_dialog(Mt5Instance(id=service.new_id(), name="MT5", terminalPath=""))

    def _edit(self) -> None:
        instance = self._selected()
        if instance is not None:
            self._edit_dialog(instance)

    def _remove(self) -> None:
        instance = self._selected()
        if instance is not None and messagebox.askyesno(
            self.t("tab.mt5"),
            self.t("mt5.manage.remove_app_confirm", name=instance.name),
            parent=self,
        ):
            self.context.run_async(
                lambda: self.context.mt5.remove_from_app(instance.id)
            )
            self.after(300, self.refresh)

    def _start(self) -> None:
        instance = self._selected()
        if instance is None:
            return
        password = None
        if instance.askPassword and instance.login is not None:
            password = ask_password(self, self.t, instance)
            if not password:
                return
        self.context.mt5.start(instance.id, password)

    def _stop(self) -> None:
        instance = self._selected()
        if instance is not None:
            self.context.run_async(lambda: self.context.mt5.stop(instance.id))

    def _test(self) -> None:
        instance = self._selected()
        if instance is None:
            return
        password = None
        if instance.askPassword and instance.login is not None:
            password = ask_password(self, self.t, instance)
            if not password:
                return
        self.detail.configure(text=self.t("mt5.test.running"))

        def run() -> None:
            result = self.context.mt5.test(instance, password)
            self.context.on_ui(lambda: self._show_test(result))

        self.context.run_async(run)

    def _show_test(self, result) -> None:
        if result.get("ok"):
            account = (result.get("status") or {}).get("account") or {}
            text = self.t(
                "mt5.test.ok",
                login=account.get("login", "?"),
                server=account.get("server", "?"),
                company=account.get("company", ""),
                balance=account.get("balance", ""),
                currency=account.get("currency", ""),
            )
        else:
            text = error_text(self.t, result.get("code", ""), result.get("message", ""))
        self.detail.configure(text=text)

    def _open_terminal(self) -> None:
        self._terminal_visibility(True)

    def _hide_terminal(self) -> None:
        self._terminal_visibility(False)

    def _terminal_visibility(self, show: bool) -> None:
        instance = self._selected()
        if instance is None:
            return

        def run():
            try:
                service = self.context.mt5
                if show:
                    service.show_terminal(instance.id)
                else:
                    service.hide_terminal(instance.id)
                self.context.on_ui(
                    lambda: self.detail.configure(
                        text=self.t("mt5.window.shown" if show else "mt5.window.hidden")
                    )
                )
            except Exception as error:
                key = getattr(error, "key", "mt5.window.unavailable")
                self.context.on_ui(
                    lambda: messagebox.showerror(
                        self.t("tab.mt5"), self.t(key), parent=self
                    )
                )

        self.context.run_async(run)

    def _install(self) -> None:
        InstallDialog(self, self.context, self.refresh)

    def _manage(self) -> None:
        InstallationsDialog(self, self.context, self.refresh)

    # -- Algo Trading ------------------------------------------------------------
    def _toggle_algo(self) -> None:
        instance = self._selected()
        if instance is None:
            return
        current = self.context.mt5.algo_state(instance.id)
        if current is None:
            messagebox.showinfo(
                self.t("tab.mt5"), self.t("mt5.algo.not_connected"), parent=self
            )
            return
        want = not current
        self.detail.configure(text=self.t("mt5.algo.working"))

        def run() -> None:
            try:
                result = self.context.mt5.toggle_algo(instance.id, want)
                key = "mt5.algo.toggled" if result["ok"] else "mt5.algo.failed"
                state = result.get("state")
                text = self.t(
                    key,
                    state=self.t("mt5.algo.on" if state else "mt5.algo.off"),
                )
            except Exception as error:  # noqa: BLE001 - shown to the user
                text = self.t(getattr(error, "key", "mt5.algo.failed"), state="—")
            self.context.on_ui(
                lambda: (self.detail.configure(text=text), self.refresh())
            )

        self.context.run_async(run)

    def _algo_startup(self, enable: bool) -> None:
        instance = self._selected()
        if instance is None:
            return
        try:
            result = self.context.mt5.algo_startup(instance.id, enable)
        except Exception as error:  # noqa: BLE001
            messagebox.showerror(
                self.t("tab.mt5"),
                self.t(getattr(error, "key", "mt5.algo.no_config")),
                parent=self,
            )
            return
        text = self.t(
            "mt5.algo.startup_saved_on" if enable else "mt5.algo.startup_saved_off",
            path=result["path"],
        )
        if result.get("terminalRunning"):
            text += "\n" + self.t("mt5.algo.startup_running")
        self.detail.configure(text=text)

    def _mapping(self) -> None:
        instance = self._selected()
        if instance is not None:
            SymbolMappingDialog(self, self.context, instance)


class SymbolMappingDialog(tk.Toplevel):
    """Instance-level symbol mapping (users add overrides on the web)."""

    def __init__(self, tab: Mt5Tab, context, instance: Mt5Instance) -> None:
        super().__init__(tab)
        self.context, self.instance = context, instance
        t = self.t = context.translate
        self.title(t("mt5.mapping.title", name=instance.name))
        self.transient(tab.winfo_toplevel())
        frame = ttk.Frame(self, padding=12)
        frame.pack(fill="both", expand=True)
        frame.columnconfigure(1, weight=1)
        rules = context.mt5.symbol_mapping(instance.id)
        self.prefix = tk.StringVar(value=rules.get("prefix", ""))
        self.suffix = tk.StringVar(value=rules.get("suffix", ""))
        ttk.Label(frame, text=t("mt5.mapping.prefix")).grid(row=0, column=0, sticky="w")
        ttk.Entry(frame, textvariable=self.prefix, width=12).grid(
            row=0, column=1, sticky="w"
        )
        ttk.Label(frame, text=t("mt5.mapping.suffix")).grid(row=1, column=0, sticky="w")
        ttk.Entry(frame, textvariable=self.suffix, width=12).grid(
            row=1, column=1, sticky="w"
        )
        ttk.Label(frame, text=t("mt5.mapping.pairs")).grid(
            row=2, column=0, sticky="nw", pady=(6, 0)
        )
        self.pairs = tk.Text(frame, width=40, height=10)
        self.pairs.grid(row=2, column=1, sticky="nsew", pady=(6, 0))
        self.pairs.insert(
            "1.0",
            "\n".join(
                f"{key}={value}" for key, value in rules.get("pairs", {}).items()
            ),
        )
        self.result = ttk.Label(frame, text=t("mt5.mapping.help"), wraplength=420)
        self.result.grid(row=3, column=0, columnspan=2, sticky="w", pady=(6, 0))
        buttons = ttk.Frame(frame)
        buttons.grid(row=4, column=0, columnspan=2, sticky="e", pady=(10, 0))
        ttk.Button(buttons, text=t("button.save"), command=self._save).pack(
            side="right"
        )
        ttk.Button(buttons, text=t("mt5.mapping.suggest"), command=self._suggest).pack(
            side="right", padx=(0, 6)
        )
        ttk.Button(buttons, text=t("button.cancel"), command=self.destroy).pack(
            side="right", padx=(0, 6)
        )

    def _rules(self) -> dict:
        pairs = {}
        for line in self.pairs.get("1.0", "end").splitlines():
            if "=" in line:
                key, value = line.split("=", 1)
                if key.strip() and value.strip():
                    pairs[key.strip()] = value.strip()
        return {
            "pairs": pairs,
            "prefix": self.prefix.get(),
            "suffix": self.suffix.get(),
        }

    def _save(self) -> None:
        try:
            self.context.mt5.save_symbol_mapping(self.instance.id, self._rules())
        except Exception:  # noqa: BLE001 - validation error
            messagebox.showerror(
                self.t("tab.mt5"), self.t("mt5.mapping.invalid"), parent=self
            )
            return
        self.destroy()

    def _suggest(self) -> None:
        symbols = [
            line.split("=", 1)[0].strip()
            for line in self.pairs.get("1.0", "end").splitlines()
            if line.split("=", 1)[0].strip()
        ]
        if not symbols:
            self.result.configure(text=self.t("mt5.mapping.suggest_hint"))
            return
        try:
            rows = self.context.mt5.suggest_symbols(self.instance.id, symbols)
        except Exception as error:  # noqa: BLE001
            self.result.configure(
                text=self.t(getattr(error, "key", "mt5.mapping.invalid"))
            )
            return
        lines = []
        for row in rows:
            names = ", ".join(item["symbol"] for item in row["candidates"]) or "—"
            lines.append(
                self.t(
                    f"mt5.mapping.status.{row['status']}",
                    symbol=row["symbol"],
                    names=names,
                )
            )
        self.result.configure(text="\n".join(lines))
