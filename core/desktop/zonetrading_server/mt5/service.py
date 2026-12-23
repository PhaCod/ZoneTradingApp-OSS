"""Facade used by the UI and main: config store + secrets + worker manager."""

from __future__ import annotations

import logging
import os
import threading
import time
from pathlib import Path
from typing import Any, Callable

from zonetrading_server.mt5.instances import (
    InstanceError,
    InstanceStore,
    Mt5Instance,
    new_instance_id,
    terminal_key,
    validate,
)
from zonetrading_server.mt5.manager import WorkerManager, check_credentials
from zonetrading_server.mt5.python_journal import PythonTradingJournal
from zonetrading_server.mt5.secret_store import SecretError, SecretStore
from zonetrading_server.mt5 import installer
from zonetrading_server.mt5.terminal_windows import (
    TerminalWindowError,
    allow_interactive_terminal,
    exact_pids,
)

logger = logging.getLogger("zonetrading_server")


class Mt5Service:
    def __init__(
        self,
        config_path: Path,
        data_dir: Path,
        manager: WorkerManager | None = None,
        secrets: SecretStore | None = None,
    ) -> None:
        self.data_dir = Path(data_dir)
        self.store = InstanceStore(config_path)
        self.secrets = secrets or SecretStore(self.data_dir)
        self._session: dict[str, str] = {}
        self._config_lock = threading.RLock()
        self._listeners: list = []
        # One source of truth (config.json); repair rows duplicated by earlier
        # versions (same terminal saved twice) before any worker starts.
        self.store.deduplicate()
        self.journal = PythonTradingJournal(self.data_dir)
        self.manager = manager or WorkerManager(self.password_for)
        self.manager.sync(self.store.load())
        self.manager.subscribe(self._status_changed)

    def _status_changed(self, handle) -> None:
        self.journal.observe_algo(
            handle.id,
            handle.instance.name,
            handle.state.connected,
            handle.state.trade_allowed,
        )
        account = handle.state.account or {}
        if (
            handle.state.connected
            and handle.instance.login is None
            and account.get("login")
            and account.get("server")
        ):
            # Never make the supervisor wait on a save that may be stopping it.
            threading.Thread(
                target=self._persist_identity, args=(handle,), daemon=True
            ).start()

    def _persist_identity(self, handle) -> None:
        with self._config_lock:
            account = dict(handle.state.account or {})
            current = next(
                (item for item in self.instances() if item.id == handle.id), None
            )
            if (
                current is None
                or current.login is not None
                or not account.get("login")
                or not account.get("server")
            ):
                return
            if self.manager.get(handle.id) is not handle or terminal_key(
                current.terminalPath
            ) != terminal_key(handle.instance.terminalPath):
                return
            current.login, current.server = int(account["login"]), str(
                account["server"]
            )
            validate(current)
            self.store.upsert(current)
            # Keep the connected worker; only enrich the formerly blank identity.
            handle.instance.login, handle.instance.server = (
                current.login,
                current.server,
            )
        self._changed()

    def subscribe(self, listener) -> None:
        """``listener()`` after every add/edit/remove (any thread)."""

        self._listeners.append(listener)

    def _changed(self) -> None:
        for listener in list(self._listeners):
            try:
                listener()
            except Exception:  # noqa: BLE001 - a stale UI must not break saving
                logger.exception("MT5 instance listener failed")

    def _resolve_duplicates(self, instance: Mt5Instance) -> Mt5Instance:
        """Idempotent create: same terminal -> update that instance instead."""

        stored = self.instances()
        ids = {item.id for item in stored}
        key = terminal_key(instance.terminalPath)
        same_path = next(
            (
                item
                for item in stored
                if item.id != instance.id and terminal_key(item.terminalPath) == key
            ),
            None,
        )
        if same_path is not None:
            if instance.id in ids:
                # Editing A to point at B's terminal would make two rows for it.
                raise InstanceError("mt5.error.duplicate_path")
            logger.info(
                "MT5 instance for %s already exists as %s; updating it",
                instance.terminalPath,
                same_path.id,
            )
            if not instance.passwordSecret:
                instance.passwordSecret = same_path.passwordSecret
            instance.id = same_path.id
        names = {item.name.strip().lower() for item in stored if item.id != instance.id}
        base, number = instance.name.strip(), 2
        while instance.name.strip().lower() in names:
            instance.name = f"{base[:54]} ({number})"
            number += 1
        return instance

    def password_for(self, instance: Mt5Instance) -> str | None:
        if instance.id in self._session:
            return self._session[instance.id]
        if instance.passwordSecret and not instance.askPassword:
            try:
                return self.secrets.decrypt(instance.passwordSecret)
            except SecretError:
                logger.warning(
                    "Stored password for MT5 instance %s unreadable", instance.id
                )
        return None

    def instances(self) -> list[Mt5Instance]:
        return self.store.load()

    def new_id(self) -> str:
        return new_instance_id({item.id for item in self.instances()})

    def save(self, instance: Mt5Instance, password: str | None) -> Mt5Instance:
        """``password``: None keeps the stored secret, "" clears it."""

        with self._config_lock:
            return self._save(instance, password)

    def _save(self, instance: Mt5Instance, password: str | None) -> Mt5Instance:

        instance = self._resolve_duplicates(instance)
        if instance.askPassword or instance.login is None:
            instance.passwordSecret = ""
            if password:
                self._session[instance.id] = password
        elif password is not None:
            instance.passwordSecret = self.secrets.encrypt(password) if password else ""
            self._session.pop(instance.id, None)
        validate(instance)
        items = [item for item in self.instances() if item.id != instance.id]
        if instance.defaultData:
            for item in items:
                item.defaultData = False
        items.append(instance)
        self.store.save(items)
        self.manager.sync(items)
        self._changed()
        return instance

    def remove_from_app(self, instance_id: str) -> None:
        """Config only: stop the worker and forget the instance."""

        with self._config_lock:
            self._session.pop(instance_id, None)
            self.manager.sync(self.store.remove(instance_id))
            logger.info("MT5 instance %s removed from the app", instance_id)
            self._changed()

    def start(self, instance_id: str, password: str | None = None) -> None:
        if password:
            self._session[instance_id] = password
        handle = self.manager.get(instance_id)
        if handle is not None:
            handle.start(password)

    def stop(self, instance_id: str) -> None:
        handle = self.manager.get(instance_id)
        if handle is not None:
            handle.stop()

    def show_terminal(self, instance_id: str) -> None:
        handle = self.manager.get(instance_id)
        if handle is None:
            raise TerminalWindowError("mt5.select")
        account = handle.state.account or {}
        handle.windows.identify(
            account.get("login") or handle.instance.login,
            account.get("server") or handle.instance.server,
        )
        if handle.windows.show():
            return
        if handle.state.connected or handle.windows.current_pids():
            # An existing process may still be creating its main window. Do not relaunch.
            raise TerminalWindowError(
                "mt5.window.not_found"
                if handle.state.connected
                else "mt5.window.not_ready"
            )
        installer.start_terminal(
            Path(handle.instance.terminalPath), handle.instance.portable
        )

    def hide_terminal(self, instance_id: str) -> None:
        handle = self.manager.get(instance_id)
        if handle is None:
            raise TerminalWindowError("mt5.select")
        account = handle.state.account or {}
        handle.windows.identify(
            account.get("login") or handle.instance.login,
            account.get("server") or handle.instance.server,
        )
        if not handle.windows.current_pids():
            raise TerminalWindowError(
                "mt5.window.not_found"
                if handle.state.connected
                else "mt5.window.not_running"
            )
        handle.windows.hide()

    # -- Algo Trading (best-effort, this instance's terminal only) ----------------
    def algo_state(self, instance_id: str) -> bool | None:
        handle = self.manager.get(instance_id)
        if handle is None or not handle.state.connected:
            return None
        return handle.state.trade_allowed

    def toggle_algo(self, instance_id: str, enable: bool) -> dict[str, Any]:
        from zonetrading_server.mt5 import algo_trading

        handle = self.manager.get(instance_id)
        if handle is None:
            raise algo_trading.AlgoTradingError("mt5.select")

        def read() -> bool | None:
            try:
                status = handle.refresh_status()
            except Exception:  # noqa: BLE001 - reported as unknown state
                return None
            if not status.get("connected"):
                return None
            return bool(status.get("tradeAllowed"))

        account = handle.state.account or {}
        handle.windows.identify(
            account.get("login") or handle.instance.login,
            account.get("server") or handle.instance.server,
        )
        result = algo_trading.toggle(
            handle.instance.terminalPath,
            enable,
            read,
            lister=lambda _path: handle.windows.matching_windows(),
            pid_check=lambda _path: handle.windows.current_pids(),
        )
        logger.info(
            "Algo Trading toggle for %s: ok=%s state=%s",
            instance_id,
            result["ok"],
            result["state"],
        )
        return result

    def python_trading_state(self, instance_id: str) -> bool | None:
        """Whether the terminal's saved settings allow Python trading."""

        from zonetrading_server.mt5 import algo_trading

        instance = next(
            (item for item in self.instances() if item.id == instance_id), None
        )
        if instance is None:
            return None
        return algo_trading.python_allowed(
            algo_trading.read_experts(instance.terminalPath, instance.portable)
        )

    def python_trading(
        self,
        instance_id: str,
        allow: bool,
        report: Callable[[str], None] = lambda _key: None,
        connect_timeout: float = 90.0,
    ) -> dict[str, Any]:
        """Allow (or disallow) trading through the MetaTrader5 Python API.

        MT5 has no API for these options. Its ``[Experts]`` settings are read at
        start and written back on exit, so a running terminal is closed (like
        closing its window), the settings are saved after a backup and the
        terminal is started again through its worker. Algo Trading itself is then
        switched on with the terminal's toolbar command (the same as the user
        pressing the button). Every step is journaled.
        """

        from zonetrading_server.mt5 import algo_trading, bridge_launch

        instance = next(
            (item for item in self.instances() if item.id == instance_id), None
        )
        handle = self.manager.get(instance_id)
        if instance is None or handle is None:
            raise algo_trading.AlgoTradingError("mt5.select")
        name = instance.name

        def note(action: str, ok: bool = True, detail: str = "") -> None:
            self.journal.add(instance_id, name, action, ok, detail)

        note("request_on" if allow else "request_off")
        values = algo_trading.PYTHON_ON if allow else algo_trading.PYTHON_OFF
        current = algo_trading.read_experts(instance.terminalPath, instance.portable)
        needs_config = any(current.get(key.lower()) != v for key, v in values.items())
        restarted = False
        if needs_config:
            running = (
                bool(exact_pids(instance.terminalPath)) if os.name == "nt" else False
            )
            worker = handle.running
            if running or worker:
                report("mt5.python.closing")
                handle.stop()
                closed = bridge_launch.close_terminal(Path(instance.terminalPath))
                note("terminal_closed", closed)
                if not closed:
                    raise algo_trading.AlgoTradingError("mt5.python.close_failed")
            try:
                result = algo_trading.write_experts(
                    instance.terminalPath, instance.portable, values
                )
            except algo_trading.AlgoTradingError as error:
                note("config_saved", False, error.key)
                raise
            note("config_saved", True, f"{result['path']} ({result['backup']})")
            if running or worker:
                report("mt5.python.starting")
                handle.start()
                note("terminal_started")
                restarted = True
        else:
            note("config_saved", True, "unchanged")
        algo: bool | None = (
            handle.state.trade_allowed if handle.state.connected else None
        )
        if allow:
            deadline = time.monotonic() + connect_timeout
            while not handle.state.connected and time.monotonic() < deadline:
                if not handle.running:
                    break
                time.sleep(0.5)
            if handle.state.connected:
                report("mt5.algo.working")
                try:
                    toggled = self.toggle_algo(instance_id, True)
                    algo = toggled["state"]
                    note(
                        "algo_command",
                        bool(toggled["ok"]),
                        toggled.get("method") or "already on",
                    )
                except algo_trading.AlgoTradingError as error:
                    note("algo_command", False, error.key)
            else:
                note("algo_command", False, "mt5.algo.not_connected")
        return {
            "allowed": algo_trading.python_allowed(
                algo_trading.read_experts(instance.terminalPath, instance.portable)
            ),
            "algo": algo,
            "restarted": restarted,
        }

    def python_journal(self, instance_id: str | None = None) -> list[dict[str, Any]]:
        return self.journal.entries(instance_id)

    def algo_startup(self, instance_id: str, enable: bool) -> dict[str, Any]:
        from zonetrading_server.mt5 import algo_trading

        instance = next(
            (item for item in self.instances() if item.id == instance_id), None
        )
        if instance is None:
            raise algo_trading.AlgoTradingError("mt5.select")
        return algo_trading.set_startup(
            instance.terminalPath, instance.portable, enable
        )

    def algo_startup_state(self, instance_id: str) -> bool | None:
        from zonetrading_server.mt5 import algo_trading

        instance = next(
            (item for item in self.instances() if item.id == instance_id), None
        )
        if instance is None:
            return None
        return algo_trading.read_startup(instance.terminalPath, instance.portable)

    # -- Symbol mapping (instance defaults; users add overrides on the web) -------
    def symbol_mapping(self, instance_id: str) -> dict[str, Any]:
        from BE import symbol_mapping

        return symbol_mapping.load_rules(instance_id)

    def save_symbol_mapping(self, instance_id: str, rules: dict[str, Any]):
        from BE import symbol_mapping

        return symbol_mapping.save_rules(instance_id, rules)

    def suggest_symbols(self, instance_id: str, symbols: list[str]) -> list[dict]:
        from BE import symbol_mapping

        handle = self.manager.get(instance_id)
        if handle is None or not handle.state.connected:
            raise TerminalWindowError("mt5.window.not_running")
        names = symbol_mapping.trade_symbols(handle)
        return [
            {"symbol": item, **symbol_mapping.suggest(item, names)} for item in symbols
        ]

    def stop_ids(self, instance_ids: list[str]) -> None:
        for instance_id in instance_ids:
            self.stop(instance_id)

    def test(self, instance: Mt5Instance, password: str | None) -> dict[str, Any]:
        if password is None:
            password = self.password_for(instance)
        return check_credentials(instance, password)

    def shutdown(self) -> None:
        self.manager.stop_all()
