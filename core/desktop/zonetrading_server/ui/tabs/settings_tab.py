"""Settings tab: general, server, AI, data sources, advanced."""

from __future__ import annotations

import logging
import tkinter as tk
from tkinter import messagebox, ttk

from zonetrading_server import app_settings
from zonetrading_server.i18n import LANGUAGES

LOCAL_HOST = "127.0.0.1"
LAN_HOST = "0.0.0.0"


class SettingsTab(ttk.Frame):
    def __init__(self, notebook: ttk.Notebook, context) -> None:
        super().__init__(notebook, padding=12)
        self.context = context
        t = self.t = context.translate
        settings = context.settings
        launcher = settings.launcher
        raw = settings.raw
        runtime = settings.runtime
        sections = ttk.Notebook(self)
        sections.pack(fill="both", expand=True)

        # General -------------------------------------------------------------
        general = ttk.Frame(sections, padding=10)
        sections.add(general, text=t("settings.general"))
        row = ttk.Frame(general)
        row.pack(anchor="w")
        ttk.Label(row, text=t("language.label")).pack(side="left")
        self.language = ttk.Combobox(
            row, values=list(LANGUAGES.values()), state="readonly", width=14
        )
        self.language.set(LANGUAGES[t.language])
        self.language.pack(side="left", padx=6)
        self.autostart = tk.BooleanVar(value=app_settings.autostart_enabled())
        if app_settings.autostart_supported():
            ttk.Checkbutton(
                general, text=t("settings.autostart"), variable=self.autostart
            ).pack(anchor="w", pady=(8, 0))
        else:
            ttk.Label(general, text=t("settings.autostart_wine"), wraplength=700).pack(
                anchor="w", pady=(8, 0)
            )
            guide = ttk.Entry(general, width=90)
            guide.insert(0, app_settings.WINE_AUTOSTART_GUIDE)
            guide.configure(state="readonly")
            guide.pack(anchor="w")
        self.open_chart = tk.BooleanVar(value=bool(launcher.get("openBrowserOnStart")))
        self.close_to_tray = tk.BooleanVar(
            value=bool(launcher.get("closeToTray", True))
        )
        ttk.Checkbutton(
            general, text=t("settings.open_chart"), variable=self.open_chart
        ).pack(anchor="w")
        ttk.Checkbutton(
            general, text=t("settings.close_to_tray"), variable=self.close_to_tray
        ).pack(anchor="w")

        # Server ----------------------------------------------------------------
        server = ttk.Frame(sections, padding=10)
        sections.add(server, text=t("settings.server"))
        self.port = tk.StringVar(value=str(raw.get("port", runtime.port)))
        self.host = tk.StringVar(
            value=LAN_HOST if raw.get("host") == LAN_HOST else LOCAL_HOST
        )
        line = ttk.Frame(server)
        line.pack(anchor="w")
        ttk.Label(line, text=t("settings.port")).pack(side="left")
        ttk.Entry(line, textvariable=self.port, width=8).pack(side="left", padx=6)
        ttk.Label(server, text=t("settings.access")).pack(anchor="w", pady=(8, 0))
        for value, key in (
            (LOCAL_HOST, "settings.local_only"),
            (LAN_HOST, "settings.lan"),
        ):
            ttk.Radiobutton(
                server,
                text=t(key),
                value=value,
                variable=self.host,
                command=self._render_lan,
            ).pack(anchor="w")
        self.lan_warning = ttk.Label(
            server, text="", foreground="#c62828", wraplength=700
        )
        self.lan_warning.pack(anchor="w", pady=(4, 0))
        self._render_lan()

        # AI -------------------------------------------------------------------------
        ai = ttk.Frame(sections, padding=10)
        sections.add(ai, text=t("settings.ai"))
        line = ttk.Frame(ai)
        line.pack(fill="x")
        ttk.Label(line, text=t("settings.groq_key")).pack(side="left")
        self.groq_key = tk.StringVar()
        self.key_entry = ttk.Entry(line, textvariable=self.groq_key, show="*", width=48)
        self.key_entry.pack(side="left", padx=6)
        self.show_key = tk.BooleanVar(value=False)
        ttk.Checkbutton(
            line,
            text=t("settings.groq_show"),
            variable=self.show_key,
            command=lambda: self.key_entry.configure(
                show="" if self.show_key.get() else "*"
            ),
        ).pack(side="left")
        self.test_button = ttk.Button(
            line, text=t("settings.groq_test"), command=self._test_key
        )
        self.test_button.pack(side="left", padx=4)
        ttk.Button(line, text=t("settings.groq_remove"), command=self._remove_key).pack(
            side="left"
        )
        self.key_state = ttk.Label(ai, text="")
        self.key_state.pack(anchor="w", pady=(4, 0))
        ttk.Label(
            ai, text=t("settings.groq_saved_note"), foreground="#57606a", wraplength=700
        ).pack(anchor="w")
        ttk.Label(ai, text=t("settings.models")).pack(anchor="w", pady=(10, 2))
        self.models = tk.Text(ai, height=6, width=60, font=("Consolas", 9))
        self.models.insert(
            "1.0",
            "\n".join(
                app_settings.models_from(raw.get(app_settings.GROQ_PREFERENCE_KEY))
            ),
        )
        self.models.pack(anchor="w")
        self._render_key_state()

        # Data sources ------------------------------------------------------------------
        sources = ttk.Frame(sections, padding=10)
        sections.add(sources, text=t("settings.sources"))
        enabled = app_settings.enabled_providers(raw)
        self.providers = {
            name: tk.BooleanVar(value=name in enabled)
            for name in app_settings.KNOWN_PROVIDERS
        }
        ttk.Checkbutton(sources, text="MetaTrader 5", state="disabled").pack(anchor="w")
        for name, variable in self.providers.items():
            ttk.Checkbutton(
                sources, text=t(f"settings.provider.{name}"), variable=variable
            ).pack(anchor="w")
        ttk.Label(sources, text=t("settings.sources_note"), foreground="#57606a").pack(
            anchor="w", pady=(6, 0)
        )

        # Advanced ------------------------------------------------------------------------
        advanced = ttk.Frame(sections, padding=10)
        sections.add(advanced, text=t("settings.advanced"))
        line = ttk.Frame(advanced)
        line.pack(anchor="w")
        ttk.Label(line, text=t("settings.log_level")).pack(side="left")
        self.log_level = ttk.Combobox(
            line, state="readonly", width=10, values=list(app_settings.LOG_LEVELS)
        )
        level = str(raw.get("logLevel", runtime.log_level)).upper()
        self.log_level.set(level if level in app_settings.LOG_LEVELS else "INFO")
        self.log_level.pack(side="left", padx=6)
        ttk.Button(advanced, text=t("settings.reset"), command=self._reset).pack(
            anchor="w", pady=(12, 0)
        )

        bottom = ttk.Frame(self)
        bottom.pack(fill="x", pady=(8, 0))
        ttk.Button(bottom, text=t("settings.save"), command=self._save).pack(
            side="right"
        )
        self.status = ttk.Label(bottom, text="", wraplength=640)
        self.status.pack(side="left")

    # -- rendering --------------------------------------------------------------------
    def _render_lan(self) -> None:
        lan = self.host.get() == LAN_HOST
        self.lan_warning.configure(text=self.t("settings.lan_warning") if lan else "")

    def _render_key_state(self) -> None:
        stored = bool(self.context.settings.raw.get(app_settings.GROQ_SECRET_KEY))
        self.key_state.configure(
            text=self.t("settings.groq_stored" if stored else "settings.groq_none")
        )

    def _secrets(self):
        if self.context.mt5 is not None:
            return self.context.mt5.secrets
        from zonetrading_server.mt5.secret_store import SecretStore

        return SecretStore(self.context.settings.config_path.parent)

    # -- actions ------------------------------------------------------------------------
    def _test_key(self) -> None:
        key = self.groq_key.get()
        if not key.strip():
            import os

            key = os.environ.get("GROQ_API_KEY", "")
        self.test_button.state(["disabled"])
        self.key_state.configure(text=self.t("settings.groq_testing"))

        def run() -> None:
            result = app_settings.check_groq_key(key)
            self.context.on_ui(lambda: self._show_test(result))

        self.context.run_async(run)

    def _show_test(self, result: dict) -> None:
        if not self.winfo_exists():
            return
        self.test_button.state(["!disabled"])
        if result["ok"]:
            text = self.t("settings.groq_ok", count=len(result["models"]))
        else:
            key = f"settings.groq_fail.{result['code']}"
            text = self.t(key)
            if text == key:
                text = self.t("settings.groq_fail.other", code=result["code"])
        self.key_state.configure(text=text)

    def _remove_key(self) -> None:
        app_settings.set_groq_key(self.context.settings, self._secrets(), "")
        self.groq_key.set("")
        self._render_key_state()

    def _reset(self) -> None:
        if not messagebox.askyesno(
            self.t("tab.settings"), self.t("settings.reset_confirm"), parent=self
        ):
            return
        app_settings.reset_to_defaults(self.context.settings)
        self._ask_restart_app()

    def _save(self) -> None:
        t = self.t
        settings = self.context.settings
        try:
            port = int(self.port.get().strip())
            if not 1024 <= port <= 65535:
                raise ValueError
        except ValueError:
            messagebox.showerror(t("tab.settings"), t("settings.bad_port"), parent=self)
            return
        before = dict(settings.raw)
        host = self.host.get()
        level = self.log_level.get()
        providers = [name for name, var in self.providers.items() if var.get()]
        settings.update(
            {
                "port": port,
                "host": host,
                "logLevel": level,
                app_settings.PROVIDERS_KEY: providers,
                app_settings.PROVIDERS_VERSION_KEY: app_settings.PROVIDERS_VERSION,
            },
            openBrowserOnStart=self.open_chart.get(),
            closeToTray=self.close_to_tray.get(),
            autostart=self.autostart.get(),
        )
        if app_settings.autostart_supported():
            if self.autostart.get() != app_settings.autostart_enabled():
                app_settings.set_autostart(self.autostart.get())
        if self.groq_key.get().strip():
            app_settings.set_groq_key(settings, self._secrets(), self.groq_key.get())
            self.groq_key.set("")
        models = [
            line for line in self.models.get("1.0", "end").splitlines() if line.strip()
        ]
        app_settings.set_model_preference(settings, models)
        logging.getLogger().setLevel(level)
        self._render_key_state()
        self.status.configure(text=t("settings.saved"))
        language = next(k for k, v in LANGUAGES.items() if v == self.language.get())
        restart_app = (
            app_settings.enabled_providers(before) != providers
        )
        server_changed = (
            int(before.get("port", 0) or 0) != port
            or (before.get("host") or LOCAL_HOST) != host
        )
        if restart_app:
            self._ask_restart_app()
        elif server_changed and messagebox.askyesno(
            t("tab.settings"), t("settings.restart_server"), parent=self
        ):
            controller = self.context.controller
            controller.host = host

            def restart() -> None:
                controller.restart(port)

            self.context.run_async(restart)
        if language != t.language:
            self.context.set_language(language)

    def _ask_restart_app(self) -> None:
        if messagebox.askyesno(
            self.t("tab.settings"), self.t("settings.restart_app"), parent=self
        ):
            app_settings.restart_app()
            self.context.on_ui(self.context.quit_app)
