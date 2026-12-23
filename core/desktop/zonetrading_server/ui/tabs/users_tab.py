"""Users tab: accounts and web access policy (logic in ``zonetrading_server.users``)."""

from __future__ import annotations

import tkinter as tk
from tkinter import messagebox, ttk

from zonetrading_server.users import (
    PASSWORD_MIN_LENGTH,
    AccessPolicy,
    UserForm,
    error_text,
)


class UsersTab(ttk.Frame):
    COLUMNS = ("email", "display_name", "enabled", "live", "trade", "data")

    def __init__(self, notebook: ttk.Notebook, context) -> None:
        super().__init__(notebook, padding=12)
        self.context = context
        self.service = context.users
        t = self.t = context.translate
        if self.service is None:
            ttk.Label(self, text=t("users.unavailable")).pack(anchor="w")
            return
        self.hint = ttk.Label(self, text="", foreground="#b45309")
        self.hint.pack(anchor="w")
        self.tree = ttk.Treeview(self, columns=self.COLUMNS, show="headings", height=8)
        for column, width in zip(self.COLUMNS, (200, 130, 80, 90, 180, 130)):
            self.tree.heading(column, text=t(f"users.col.{column}"))
            self.tree.column(column, width=width)
        self.tree.pack(fill="both", expand=True)
        self.tree.bind("<Double-1>", lambda _event: self._edit())
        bar = ttk.Frame(self)
        bar.pack(fill="x", pady=(6, 0))
        for key, command in (
            ("users.button.create", self._create),
            ("users.button.edit", self._edit),
            ("users.button.reset_password", self._reset),
            ("users.button.lock", lambda: self._lock(True)),
            ("users.button.unlock", lambda: self._lock(False)),
            ("users.button.delete", self._delete),
            ("users.button.refresh", self.refresh),
        ):
            ttk.Button(bar, text=t(key), command=command).pack(side="left", padx=(0, 6))
        self._build_policy()
        ttk.Label(self, text=t("users.help"), wraplength=780, justify="left").pack(
            anchor="w", pady=(8, 0)
        )
        self.refresh()

    def _build_policy(self) -> None:
        t = self.t
        box = ttk.LabelFrame(self, text=t("users.policy.title"), padding=8)
        box.pack(fill="x", pady=(10, 0))
        policy = self.service.policy()
        self.registration = tk.BooleanVar(value=policy.registration_enabled)
        self.guest = tk.BooleanVar(value=policy.guest_access)
        self.data_choices = self.service.guest_choices()
        self.guest_source = tk.StringVar(
            value=self._choice_label(policy.guest_data_source)
        )
        ttk.Checkbutton(
            box, text=t("users.policy.registration"), variable=self.registration
        ).grid(row=0, column=0, sticky="w")
        ttk.Checkbutton(box, text=t("users.policy.guest"), variable=self.guest).grid(
            row=1, column=0, sticky="w"
        )
        ttk.Label(box, text=t("users.policy.guest_source")).grid(
            row=2, column=0, sticky="w"
        )
        ttk.Combobox(
            box,
            textvariable=self.guest_source,
            values=[self._choice_label(c.id) for c in self.data_choices],
            state="readonly",
            width=28,
        ).grid(row=2, column=1, sticky="w", padx=(6, 0))
        ttk.Button(
            box, text=t("users.button.save_policy"), command=self._save_policy
        ).grid(row=2, column=2, padx=(6, 0))

    def _choice_label(self, instance_id: str) -> str:
        if instance_id == "default":
            return self.t("users.default_terminal")
        if instance_id == "none":
            return self.t("users.no_mt5")
        return f"{self.service.instance_name(instance_id)} ({instance_id})"

    def _choice_id(self, label: str, choices) -> str:
        for choice in choices:
            if self._choice_label(choice.id) == label:
                return choice.id
        return "default"

    def refresh(self) -> None:
        if not self.winfo_exists():
            return
        self.tree.delete(*self.tree.get_children())
        users = self.service.users()
        for user in users:
            self.tree.insert(
                "", "end", iid=user.user_id, values=self.service.row(user, self.t)
            )
        self.hint.configure(text="" if users else self.t("users.hint.empty"))

    def _selected(self):
        selection = self.tree.selection()
        if not selection:
            messagebox.showinfo(self.t("tab.users"), self.t("users.select_first"))
            return None
        return selection[0]

    def _run(self, action) -> bool:
        try:
            action()
        except Exception as error:  # UserAdminError and unexpected failures
            messagebox.showerror(self.t("tab.users"), error_text(self.t, error))
            return False
        self.refresh()
        return True

    def _create(self) -> None:
        UserDialog(self, self.context, UserForm(), None)

    def _edit(self) -> None:
        user_id = self._selected()
        if user_id:
            try:
                user = next(u for u in self.service.users() if u.user_id == user_id)
            except StopIteration:
                return self.refresh()
            UserDialog(self, self.context, UserForm.from_user(user), user_id)

    def _reset(self) -> None:
        user_id = self._selected()
        if user_id:
            PasswordDialog(self, self.context, user_id)

    def _lock(self, locked: bool) -> None:
        user_id = self._selected()
        if not user_id:
            return
        email = self.tree.item(user_id, "values")[0]
        if locked and not messagebox.askyesno(
            self.t("tab.users"), self.t("users.confirm.lock", email=email)
        ):
            return
        self._run(lambda: self.service.set_locked(user_id, locked))

    def _delete(self) -> None:
        user_id = self._selected()
        if not user_id:
            return
        email = self.tree.item(user_id, "values")[0]
        if messagebox.askyesno(
            self.t("tab.users"),
            self.t("users.confirm.delete", email=email),
            icon="warning",
            default="no",
        ):
            self._run(lambda: self.service.delete(user_id))

    def _save_policy(self) -> None:
        policy = AccessPolicy(
            self.registration.get(),
            self.guest.get(),
            self._choice_id(self.guest_source.get(), self.data_choices),
        )
        if self._run(lambda: self.service.save_policy(policy)):
            messagebox.showinfo(self.t("tab.users"), self.t("users.policy.saved"))


class UserDialog(tk.Toplevel):
    def __init__(self, tab: UsersTab, context, form: UserForm, user_id) -> None:
        super().__init__(tab)
        self.tab, self.service, self.user_id = tab, tab.service, user_id
        t = self.t = context.translate
        self.title(t("users.dialog.edit" if user_id else "users.dialog.create"))
        self.transient(tab.winfo_toplevel())
        self.resizable(True, False)
        frame = ttk.Frame(self, padding=12)
        frame.pack(fill="both", expand=True)
        frame.columnconfigure(1, weight=1)
        self.email = tk.StringVar(value=form.email)
        self.name = tk.StringVar(value=form.display_name)
        self.enabled = tk.BooleanVar(value=form.enabled)
        self.live = tk.BooleanVar(value=form.live_trading)
        self.mt5_indicators = tk.BooleanVar(value=form.mt5_indicators)
        self.password = tk.StringVar()
        self.confirm = tk.StringVar()
        self.data_choices = self.service.data_choices()
        self.data = tk.StringVar(value=tab._choice_label(form.data_source))
        row = 0

        def add(key: str, widget) -> None:
            nonlocal row
            ttk.Label(frame, text=t(key)).grid(row=row, column=0, sticky="nw", pady=2)
            widget.grid(row=row, column=1, sticky="ew", pady=2)
            row += 1

        email = ttk.Entry(frame, textvariable=self.email, width=40)
        if user_id:
            email.configure(state="readonly")
        add("users.field.email", email)
        add("users.field.display_name", ttk.Entry(frame, textvariable=self.name))
        if not user_id:
            add(
                "users.field.password",
                ttk.Entry(frame, textvariable=self.password, show="•"),
            )
            add(
                "users.field.confirm",
                ttk.Entry(frame, textvariable=self.confirm, show="•"),
            )
            ttk.Label(frame, text=t("users.password_rule", n=PASSWORD_MIN_LENGTH)).grid(
                row=row, column=1, sticky="w"
            )
            row += 1
        add(
            "users.field.enabled",
            ttk.Checkbutton(frame, variable=self.enabled),
        )
        add("users.field.live", ttk.Checkbutton(frame, variable=self.live))
        add(
            "users.field.mt5_indicators",
            ttk.Checkbutton(frame, variable=self.mt5_indicators),
        )
        trades = ttk.Frame(frame)
        self.trade_vars: dict[str, tk.BooleanVar] = {}
        choices = self.service.trade_choices()
        for choice in choices:
            var = tk.BooleanVar(value=choice.id in form.trade_instances)
            self.trade_vars[choice.id] = var
            ttk.Checkbutton(
                trades, text=tab._choice_label(choice.id), variable=var
            ).pack(anchor="w")
        if len(choices) == 1:
            ttk.Label(trades, text=t("users.no_trade_instances")).pack(anchor="w")
        # Grants of instances removed from the config stay until unticked.
        self.stale = [i for i in form.trade_instances if i not in self.trade_vars]
        add("users.field.trade", trades)
        sources = ttk.Frame(frame)
        self.data_vars: dict[str, tk.BooleanVar] = {}
        granted = form.sources()
        for choice in self.data_choices:
            var = tk.BooleanVar(value=choice.id in granted)
            self.data_vars[choice.id] = var
            ttk.Checkbutton(
                sources, text=tab._choice_label(choice.id), variable=var
            ).pack(anchor="w")
        self.stale_sources = [i for i in granted if i not in self.data_vars]
        add("users.field.data_sources", sources)
        add(
            "users.field.data",
            ttk.Combobox(
                frame,
                textvariable=self.data,
                values=[tab._choice_label(c.id) for c in self.data_choices],
                state="readonly",
            ),
        )
        ttk.Label(frame, text=t("users.data_default_hint"), wraplength=360).grid(
            row=row, column=1, sticky="w"
        )
        row += 1
        self.original_data = form.data_source
        buttons = ttk.Frame(frame)
        buttons.grid(row=row, column=0, columnspan=2, sticky="e", pady=(10, 0))
        ttk.Button(buttons, text=t("button.save"), command=self._save).pack(
            side="right"
        )
        ttk.Button(buttons, text=t("button.cancel"), command=self.destroy).pack(
            side="right", padx=(0, 6)
        )
        self.grab_set()

    def _form(self) -> UserForm:
        label = self.data.get()
        data = (
            self.original_data
            if label == self.tab._choice_label(self.original_data)
            else self.tab._choice_id(label, self.data_choices)
        )
        return UserForm(
            email=self.email.get(),
            display_name=self.name.get(),
            enabled=self.enabled.get(),
            live_trading=self.live.get(),
            mt5_indicators=self.mt5_indicators.get(),
            trade_instances=[k for k, v in self.trade_vars.items() if v.get()]
            + self.stale,
            data_source=data,
            data_sources=[k for k, v in self.data_vars.items() if v.get()]
            + self.stale_sources,
            password=self.password.get(),
            confirm=self.confirm.get(),
        )

    def _save(self) -> None:
        form = self._form()
        if self.user_id:
            action = lambda: self.service.update(self.user_id, form)  # noqa: E731
        else:
            action = lambda: self.service.create(form)  # noqa: E731
        if self.tab._run(action):
            self.destroy()


class PasswordDialog(tk.Toplevel):
    def __init__(self, tab: UsersTab, context, user_id: str) -> None:
        super().__init__(tab)
        self.tab, self.user_id = tab, user_id
        t = context.translate
        self.title(t("users.dialog.reset"))
        self.transient(tab.winfo_toplevel())
        self.resizable(False, False)
        frame = ttk.Frame(self, padding=12)
        frame.pack(fill="both", expand=True)
        self.password = tk.StringVar()
        self.confirm = tk.StringVar()
        for row, (key, var) in enumerate(
            (
                ("users.field.password", self.password),
                ("users.field.confirm", self.confirm),
            )
        ):
            ttk.Label(frame, text=t(key)).grid(row=row, column=0, sticky="w", pady=2)
            ttk.Entry(frame, textvariable=var, show="•", width=30).grid(
                row=row, column=1, pady=2
            )
        ttk.Label(frame, text=t("users.password_rule", n=PASSWORD_MIN_LENGTH)).grid(
            row=2, column=1, sticky="w"
        )
        buttons = ttk.Frame(frame)
        buttons.grid(row=3, column=0, columnspan=2, sticky="e", pady=(10, 0))
        ttk.Button(buttons, text=t("button.save"), command=self._save).pack(
            side="right"
        )
        ttk.Button(buttons, text=t("button.cancel"), command=self.destroy).pack(
            side="right", padx=(0, 6)
        )
        self.t = t
        self.grab_set()

    def _save(self) -> None:
        if self.tab._run(
            lambda: self.tab.service.reset_password(
                self.user_id, self.password.get(), self.confirm.get()
            )
        ):
            self.destroy()
            messagebox.showinfo(self.t("tab.users"), self.t("users.password_changed"))
