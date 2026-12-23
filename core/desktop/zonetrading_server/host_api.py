"""Launcher operations for the app panel inside the chart window (no Tk).

Every method takes a JSON object and returns JSON. Work that can take longer
than a request (tests, installs, backups, deletions) runs as a job the panel
polls. Messages are translation keys with values; the panel formats them with
the launcher's own dictionaries (``i18n``).
"""

from __future__ import annotations

import base64
import io
import json
import logging
import os
import threading
import uuid
from pathlib import Path
from typing import Any, Callable

from zonetrading_server import __version__, app_settings, data_tools
from zonetrading_server.desktop_actions import open_folder, open_url
from zonetrading_server.host_rpc import RpcError
from zonetrading_server.i18n import LANGUAGES, STRINGS, Translator

logger = logging.getLogger("zonetrading_server")

HOST_ACCOUNT_KEY = "hostAccount"
ARRANGE_KEY = "arrangeWindows"
ROLE_KEYS = ("data", "trade", "both")
LOG_LINES = 4000
_JOB_LIMIT = 64


def message(key: str, **values: Any) -> dict[str, Any]:
    return {"key": key, "values": values}


def human_size(value: int | None) -> str:
    if value is None:
        return "—"
    size = float(value)
    for unit in ("B", "KB", "MB", "GB"):
        if size < 1024 or unit == "GB":
            return f"{size:.0f} {unit}" if unit == "B" else f"{size:.1f} {unit}"
        size /= 1024
    return str(value)


class Job:
    def __init__(self, job_id: str) -> None:
        self.id = job_id
        self.state = "running"
        self.progress: float | None = None
        self.status: dict[str, Any] | None = None
        self.result: Any = None
        self.error: dict[str, Any] | None = None
        self.cancel = threading.Event()

    def report(self, key: str, progress: float | None = None, **values: Any) -> None:
        self.status = message(key, **values)
        if progress is not None:
            self.progress = progress

    def to_json(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "state": self.state,
            "progress": self.progress,
            "status": self.status,
            "result": self.result,
            "error": self.error,
        }


class Jobs:
    def __init__(self) -> None:
        self._jobs: dict[str, Job] = {}
        self._lock = threading.Lock()

    def start(self, work: Callable[[Job], Any]) -> dict[str, Any]:
        job = Job(uuid.uuid4().hex)
        with self._lock:
            self._jobs[job.id] = job
            for stale in list(self._jobs)[:-_JOB_LIMIT]:
                del self._jobs[stale]

        def run() -> None:
            try:
                job.result = work(job)
                job.state = "done"
            except RpcError as error:
                job.error = message(error.key, **error.values)
                job.state = "error"
            except Exception as error:  # noqa: BLE001 - reported to the panel
                logger.exception("Panel job failed")
                job.error = message("host.error.failed", error=type(error).__name__)
                job.state = "error"

        threading.Thread(target=run, daemon=True).start()
        return {"job": job.id}

    def get(self, job_id: str) -> Job:
        job = self._jobs.get(job_id)
        if job is None:
            raise RpcError("host.error.job")
        return job


def _text(params: dict[str, Any], name: str, default: str = "") -> str:
    value = params.get(name, default)
    return value.strip() if isinstance(value, str) else default


def _flag(params: dict[str, Any], name: str, default: bool = False) -> bool:
    value = params.get(name, default)
    return value if isinstance(value, bool) else default


def _path(params: dict[str, Any], name: str = "path") -> Path:
    text = _text(params, name)
    if not text:
        raise RpcError("host.error.path")
    return Path(text)


class HostApi:
    """Methods the panel may call. ``window`` is the launcher's window object."""

    def __init__(self, window: Any) -> None:
        self.window = window
        self.context = window.context
        self.jobs = Jobs()
        self.panel_requests = 0
        self.pending_passwords: list[str] = []
        self._installations: list[Any] = []
        self._install: dict[str, Any] = {}

    # -- helpers -------------------------------------------------------------
    @property
    def settings(self):
        return self.context.settings

    @property
    def data_dir(self) -> Path:
        runtime = self.settings.runtime
        return Path(runtime.data_dir or self.settings.config_path.parent)

    def _t(self) -> Translator:
        return self.context.translate

    def _mt5(self):
        if self.context.mt5 is None:
            raise RpcError("mt5.unavailable")
        return self.context.mt5

    def _users(self):
        if self.context.users is None:
            raise RpcError("users.unavailable")
        return self.context.users

    def _instance(self, instance_id: str):
        for item in self._mt5().instances():
            if item.id == instance_id:
                return item
        raise RpcError("mt5.select")

    def request_panel(self) -> None:
        self.panel_requests += 1

    def handlers(self) -> dict[str, Callable[[dict[str, Any]], Any]]:
        names = [name for name in dir(self) if name.startswith("rpc_")]
        return {name[4:]: getattr(self, name) for name in names}

    # -- general -------------------------------------------------------------
    def rpc_i18n(self, _params) -> dict[str, Any]:
        language = self._t().language
        return {
            "language": language,
            # Changes after an interactive Setup run: the chart UI adopts it once.
            "installerRun": str(self.context.settings.launcher.get("installerRun", "")),
            "languages": LANGUAGES,
            "strings": {**STRINGS["en"], **STRINGS[language]},
        }

    def rpc_set_language(self, params) -> dict[str, Any]:
        language = _text(params, "language")
        if language not in LANGUAGES:
            raise RpcError("host.error.value")
        self.context.on_ui(lambda: self.context.set_language(language))
        self.settings.update(language=language)
        self.context.translate = Translator(language)
        return self.rpc_i18n({})

    def rpc_snapshot(self, _params) -> dict[str, Any]:
        controller = self.context.controller
        status = controller.status
        share = self.context.share
        tunnel = share.tunnel.status if share is not None else None
        pending = []
        for instance_id in self.pending_passwords:
            try:
                item = self._instance(instance_id)
            except RpcError:
                continue
            pending.append({"id": item.id, "name": item.name, "login": item.login})
        return {
            "version": __version__,
            "panelRequests": self.panel_requests,
            "server": {
                "state": status.state.value,
                "reason": status.reason,
                "suggestedPort": status.suggested_port,
                "url": controller.url,
                "port": controller.port,
            },
            "dataDir": str(self.data_dir),
            "share": (
                {"state": tunnel.state.value, "url": tunnel.url}
                if tunnel is not None
                else None
            ),
            "wizard": bool(getattr(self.window, "wizard_pending", False)),
            "pendingPasswords": pending,
            "arrange": bool(self.settings.launcher.get(ARRANGE_KEY, True)),
        }

    def rpc_job(self, params) -> dict[str, Any]:
        return self.jobs.get(_text(params, "id")).to_json()

    def rpc_job_cancel(self, params) -> bool:
        self.jobs.get(_text(params, "id")).cancel.set()
        return True

    def rpc_log_tail(self, params) -> dict[str, Any]:
        sequence = params.get("sequence")
        sequence = sequence if isinstance(sequence, int) else 0
        sequence, lines = self.context.log_buffer.snapshot(sequence)
        return {"sequence": sequence, "lines": lines}

    def rpc_open_folder(self, params) -> bool:
        kind = _text(params, "kind", "data")
        runtime = self.settings.runtime
        folders = {
            "data": self.data_dir,
            "logs": Path(runtime.logs_dir),
            "backups": self._backup_settings().folder_path(self.data_dir),
        }
        if kind not in folders:
            raise RpcError("host.error.value")
        open_folder(folders[kind])
        return True

    def rpc_open_url(self, params) -> bool:
        url = _text(params, "url")
        if not url.startswith(("https://", "http://127.0.0.1:", "http://localhost:")):
            raise RpcError("host.error.value")
        open_url(url)
        return True

    def rpc_quit(self, _params) -> bool:
        self.context.on_ui(self.context.quit_app)
        return True

    # -- host account (no sign-in inside the host's own window) --------------
    def _host_user(self):
        users = [user for user in self._users().users() if not user.locked]
        chosen = self.settings.launcher.get(HOST_ACCOUNT_KEY)
        for user in users:
            if user.user_id == chosen:
                return user
        return users[0] if users else None

    def rpc_host_session(self, _params) -> dict[str, Any] | None:
        user = self._host_user()
        if user is None:
            return None
        from BE import user_sync

        connection = user_sync._connect()
        try:
            row = connection.execute(
                "SELECT * FROM users WHERE id=?", (user.user_id,)
            ).fetchone()
            if row is None:
                return None
            session = user_sync._issue_session(connection, row)
            connection.commit()
        finally:
            connection.close()
        return session

    # -- server ----------------------------------------------------------------
    def rpc_server_start(self, _params) -> bool:
        self.context.run_async(self.context.controller.start)
        return True

    def rpc_server_stop(self, _params) -> bool:
        self.context.run_async(self.context.controller.stop)
        return True

    def rpc_server_use_port(self, params) -> bool:
        port = params.get("port")
        if not isinstance(port, int) or not 1024 <= port <= 65535:
            raise RpcError("settings.bad_port")
        self.settings.update({"port": port})
        self.context.run_async(lambda: self.context.controller.start(port))
        return True

    # -- MT5 -------------------------------------------------------------------
    def _instance_json(self, item) -> dict[str, Any]:
        value = item.to_json()
        value["passwordKept"] = bool(value.pop("passwordSecret", ""))
        return value

    def rpc_mt5_list(self, _params) -> dict[str, Any]:
        if self.context.mt5 is None:
            return {"available": False, "items": []}
        service = self.context.mt5
        rows = []
        for item in service.instances():
            handle = service.manager.get(item.id)
            state = handle.state if handle else None
            rows.append(
                {
                    "instance": self._instance_json(item),
                    "status": state.status if state else None,
                    "connected": bool(state and state.connected),
                    "account": (state.account if state else None) or None,
                    "ping": state.ping if state else None,
                    "algo": state.trade_allowed if state else None,
                    "python": service.python_trading_state(item.id),
                    "errorText": (
                        mt5_error_text(self._t(), state.error_code)
                        if state and state.error_code
                        else ""
                    ),
                }
            )
        return {"available": True, "items": rows}

    def rpc_mt5_new(self, params) -> dict[str, Any]:
        from zonetrading_server.mt5.instances import Mt5Instance

        service = self._mt5()
        path = _text(params, "terminalPath")
        item = Mt5Instance(
            id=service.new_id(),
            name=_text(params, "name") or "MT5",
            terminalPath=path,
        )
        if path:
            from zonetrading_server.mt5 import discovery

            root = (service.data_dir / discovery.PORTABLE_DIR).resolve()
            inside = Path(path).resolve().is_relative_to(root)
            item.portable = inside or path == self._install.get("created")
            item.managedFolder = inside
        return self._instance_json(item)

    def _collect_instance(self, params):
        from zonetrading_server.mt5.instances import (
            InstanceError,
            Mt5Instance,
            validate,
        )

        raw = params.get("instance")
        if not isinstance(raw, dict):
            raise RpcError("host.error.value")
        service = self._mt5()
        existing = next(
            (item for item in service.instances() if item.id == raw.get("id")), None
        )
        login = raw.get("login")
        if isinstance(login, str):
            login = login.strip()
            if login and not login.isdigit():
                raise RpcError("mt5.error.login")
            login = int(login) if login else None
        role = raw.get("role") if raw.get("role") in ROLE_KEYS else "data"
        item = Mt5Instance(
            id=str(raw.get("id") or service.new_id()),
            name=str(raw.get("name") or "").strip(),
            terminalPath=str(raw.get("terminalPath") or "").strip(),
            portable=bool(raw.get("portable")),
            role=role,
            autostart=bool(raw.get("autostart")),
            startHidden=bool(raw.get("startHidden")),
            defaultData=bool(raw.get("defaultData")),
            login=login if isinstance(login, int) else None,
            server=str(raw.get("server") or "").strip(),
            passwordSecret=existing.passwordSecret if existing else "",
            askPassword=bool(raw.get("askPassword")),
            investorPassword=bool(raw.get("investorPassword")),
            managedFolder=(
                existing.managedFolder if existing else bool(raw.get("managedFolder"))
            ),
        )
        try:
            validate(item)
        except InstanceError as error:
            raise RpcError(error.key) from error
        password = params.get("password")
        return item, (password if isinstance(password, str) and password else None)

    def rpc_mt5_save(self, params) -> dict[str, Any]:
        from zonetrading_server.mt5.instances import InstanceError

        item, password = self._collect_instance(params)
        service = self._mt5()

        def work(job: Job):
            job.report("mt5.save.running")
            try:
                return self._instance_json(service.save(item, password))
            except InstanceError as error:
                raise RpcError(error.key) from error

        return self.jobs.start(work)

    def rpc_mt5_test(self, params) -> dict[str, Any]:
        if params.get("instance") is not None:
            item, password = self._collect_instance(params)
        else:
            item = self._instance(_text(params, "id"))
            password = params.get("password") or None
        service = self._mt5()

        def work(job: Job):
            job.report("mt5.test.running")
            return self.test_text(service.test(item, password))

        return self.jobs.start(work)

    def test_text(self, result: dict[str, Any]) -> dict[str, Any]:
        t = self._t()
        if result.get("ok"):
            account = (result.get("status") or {}).get("account") or {}
            text = t(
                "mt5.test.ok",
                login=account.get("login", "?"),
                server=account.get("server", "?"),
                company=account.get("company", ""),
                balance=account.get("balance", ""),
                currency=account.get("currency", ""),
            )
        else:
            text = mt5_error_text(t, result.get("code", ""), result.get("message", ""))
        return {"ok": bool(result.get("ok")), "text": text}

    def rpc_mt5_remove(self, params) -> bool:
        instance_id = self._instance(_text(params, "id")).id
        self.context.run_async(lambda: self._mt5().remove_from_app(instance_id))
        return True

    def rpc_mt5_start(self, params) -> bool:
        item = self._instance(_text(params, "id"))
        password = params.get("password")
        password = password if isinstance(password, str) and password else None
        if item.askPassword and item.login is not None and not password:
            raise RpcError("mt5.password.title")
        self._mt5().start(item.id, password)
        if item.id in self.pending_passwords:
            self.pending_passwords.remove(item.id)
        return True

    def rpc_mt5_skip_password(self, params) -> bool:
        instance_id = _text(params, "id")
        if instance_id in self.pending_passwords:
            self.pending_passwords.remove(instance_id)
        return True

    def rpc_mt5_stop(self, params) -> bool:
        instance_id = self._instance(_text(params, "id")).id
        self.context.run_async(lambda: self._mt5().stop(instance_id))
        return True

    def rpc_mt5_window(self, params) -> dict[str, Any]:
        item = self._instance(_text(params, "id"))
        show = _flag(params, "show", True)
        service = self._mt5()

        def work(job: Job):
            try:
                if show:
                    service.show_terminal(item.id)
                else:
                    service.hide_terminal(item.id)
            except Exception as error:  # noqa: BLE001 - keyed window errors
                raise RpcError(getattr(error, "key", "mt5.window.unavailable"))
            return message("mt5.window.shown" if show else "mt5.window.hidden")

        return self.jobs.start(work)

    def rpc_mt5_algo_toggle(self, params) -> dict[str, Any]:
        item = self._instance(_text(params, "id"))
        service = self._mt5()
        current = service.algo_state(item.id)
        if current is None:
            raise RpcError("mt5.algo.not_connected")

        def work(job: Job):
            job.report("mt5.algo.working")
            try:
                result = service.toggle_algo(item.id, not current)
            except Exception as error:  # noqa: BLE001
                raise RpcError(getattr(error, "key", "mt5.algo.failed"), state="—")
            key = "mt5.algo.toggled" if result["ok"] else "mt5.algo.failed"
            on = bool(result.get("state"))
            return message(
                key, state=self._t()("mt5.algo.on" if on else "mt5.algo.off")
            )

        return self.jobs.start(work)

    def rpc_mt5_python_trading(self, params) -> dict[str, Any]:
        item = self._instance(_text(params, "id"))
        allow = _flag(params, "allow")
        service = self._mt5()

        def work(job: Job):
            try:
                result = service.python_trading(item.id, allow, job.report)
            except Exception as error:  # noqa: BLE001
                raise RpcError(getattr(error, "key", "mt5.python.failed"))
            if not allow:
                return message("mt5.python.saved_off")
            if result.get("algo"):
                return message("mt5.python.ready")
            return message("mt5.python.saved_on_algo_off")

        return self.jobs.start(work)

    def rpc_mt5_python_journal(self, params) -> list[dict[str, Any]]:
        instance_id = params.get("id") if isinstance(params, dict) else None
        return self._mt5().python_journal(
            instance_id if isinstance(instance_id, str) and instance_id else None
        )

    def rpc_mt5_algo_startup(self, params) -> dict[str, Any]:
        item = self._instance(_text(params, "id"))
        enable = _flag(params, "enable")
        try:
            result = self._mt5().algo_startup(item.id, enable)
        except Exception as error:  # noqa: BLE001
            raise RpcError(getattr(error, "key", "mt5.algo.no_config"))
        return {
            "message": message(
                "mt5.algo.startup_saved_on" if enable else "mt5.algo.startup_saved_off",
                path=str(result["path"]),
            ),
            "running": bool(result.get("terminalRunning")),
        }

    def rpc_mt5_mapping(self, params) -> dict[str, Any]:
        return self._mt5().symbol_mapping(self._instance(_text(params, "id")).id)

    def rpc_mt5_mapping_save(self, params) -> bool:
        item = self._instance(_text(params, "id"))
        rules = params.get("rules")
        if not isinstance(rules, dict):
            raise RpcError("mt5.mapping.invalid")
        try:
            self._mt5().save_symbol_mapping(item.id, rules)
        except Exception as error:  # noqa: BLE001 - validation error
            raise RpcError("mt5.mapping.invalid") from error
        return True

    def rpc_mt5_mapping_suggest(self, params) -> dict[str, Any]:
        item = self._instance(_text(params, "id"))
        symbols = [s for s in params.get("symbols") or [] if isinstance(s, str)]
        service = self._mt5()

        def work(job: Job):
            try:
                return service.suggest_symbols(item.id, symbols)
            except Exception as error:  # noqa: BLE001
                raise RpcError(getattr(error, "key", "mt5.mapping.invalid"))

        return self.jobs.start(work)

    # -- brokers ---------------------------------------------------------------
    def _catalog(self):
        from zonetrading_server.mt5 import brokers

        service = self._mt5()
        try:
            return brokers.load_catalog(service.data_dir, service.instances())
        except Exception:  # noqa: BLE001 - the picker is optional
            return brokers.BrokerCatalog()

    def rpc_brokers(self, params) -> dict[str, Any]:
        catalog = self._catalog()
        query = _text(params, "query")
        server = _text(params, "server")
        found = catalog.find(query) if query else None
        if found is None and server and not query:
            found = catalog.broker_for_server(server)
        return {
            "names": [broker.name for broker in catalog.search(query)][:200],
            "broker": found.name if found else None,
            "servers": (
                [
                    {"name": entry.name, "local": entry.local}
                    for entry in found.ordered_servers()
                ]
                if found
                else []
            ),
            "local": catalog.local_servers(),
        }

    def rpc_broker_add_server(self, params) -> bool:
        from zonetrading_server.mt5 import brokers

        try:
            brokers.add_user_server(
                self._mt5().data_dir, _text(params, "broker"), _text(params, "server")
            )
        except (brokers.BrokerInputError, OSError) as error:
            raise RpcError(getattr(error, "key", "mt5.broker.error.server"))
        return True

    def rpc_mt5_open_terminal(self, params) -> bool:
        from zonetrading_server.mt5 import installer

        path = _path(params)
        if not path.is_file():
            raise RpcError("host.error.path")
        try:
            installer.start_terminal(path, _flag(params, "portable"))
        except installer.InstallerError as error:
            raise RpcError(error.key) from error
        except OSError as error:
            raise RpcError("mt5.broker.start_failed", error=str(error)) from error
        return True

    # -- installing MT5 ----------------------------------------------------------
    def rpc_install_defaults(self, params) -> dict[str, str]:
        from zonetrading_server.mt5 import installer

        name = _text(params, "name") or "MT5"
        return {
            "target": str(installer.default_target(self._mt5().data_dir, name)),
            "url": installer.OFFICIAL_INSTALLER_URL,
        }

    def rpc_install_start(self, params) -> dict[str, Any]:
        from zonetrading_server.mt5 import discovery, installer, terminal_windows

        service = self._mt5()
        source = _text(params, "source", "official")
        url, file = _text(params, "url"), _text(params, "file")
        target = Path(_text(params, "target")) if _text(params, "target") else None
        if target is None:
            raise RpcError("mt5.install.error.target")
        if (target / "terminal64.exe").is_file():
            raise RpcError("mt5.install.existing_target")
        try:
            installer.validate_install_target(target)
        except installer.InstallerError as error:
            raise RpcError(error.key) from error
        data_dir = service.data_dir
        roots = [*discovery.program_folders(), data_dir / discovery.PORTABLE_DIR]
        roots.append(target.parent)
        state = self._install = {"roots": roots, "target": target, "before": None}

        def found_json(found: list[Path]) -> dict[str, Any]:
            wanted = (target / "terminal64.exe").resolve()
            paths = [str(path) for path in found if path.resolve() == wanted]
            return {"found": paths}

        def work(job: Job):
            scope = terminal_windows.interactive_setup()
            scope.__enter__()
            try:
                before = installer.known_terminals(roots)
                state["before"] = before
                template = (
                    installer.portable_source(roots) if source == "official" else None
                )
                if template is not None:
                    job.report(
                        "mt5.install.copying", source=str(template), target=str(target)
                    )
                    terminal = installer.create_portable(template, target, job.cancel)
                    state["created"] = str(terminal)
                    job.progress = 100
                    return {"found": [str(terminal)]}
                if source == "file":
                    path = Path(file)
                else:

                    def progress(done: int, total: int | None) -> None:
                        job.report(
                            "mt5.install.downloading",
                            (done * 100 / total) if total else None,
                            size=human_size(done),
                        )

                    path = installer.download(
                        (
                            installer.OFFICIAL_INSTALLER_URL
                            if source == "official"
                            else url
                        ),
                        data_dir,
                        progress,
                        job.cancel,
                    )
                if job.cancel.is_set():
                    return {"found": []}
                target.mkdir(parents=True, exist_ok=True)
                job.report("mt5.install.running", target=str(target))
                if installer.run_installer(path, target=target) != 0:
                    raise installer.InstallerError("mt5.install.error.exit")
                job.progress = 100
                return found_json(installer.detect_new_terminals(before, roots, target))
            except installer.InstallerError as error:
                raise RpcError(error.key, status=error.status) from error
            finally:
                scope.__exit__(None, None, None)

        return self.jobs.start(work)

    def rpc_install_rescan(self, _params) -> dict[str, Any]:
        from zonetrading_server.mt5 import installer

        state = self._install
        if not state.get("before"):
            return {"found": []}
        target = state["target"]
        found = installer.detect_new_terminals(state["before"], state["roots"], target)
        wanted = (target / "terminal64.exe").resolve()
        return {"found": [str(p) for p in found if p.resolve() == wanted]}

    # -- installations (detect, remove, uninstall) ---------------------------------
    def _installation_json(self, index: int, item) -> dict[str, Any]:
        return {
            "index": index,
            "name": item.name,
            "path": str(item.install_dir or ""),
            "size": human_size(item.size),
            "missing": bool(getattr(item, "missing", False)),
            "configured": list(item.configured_ids),
            "running": item.running,
            "stale": item.stale,
            "registryKey": item.registry_key or "",
            "uninstaller": bool("registry" in item.sources and item.uninstall_string),
            "portableData": item.portable_data,
            "data": [
                {
                    "name": folder.path.name,
                    "contents": list(folder.contents),
                    "size": human_size(folder.size),
                }
                for folder in item.data_folders
            ],
        }

    def rpc_installations(self, _params) -> dict[str, Any]:
        from zonetrading_server.mt5 import discovery
        from zonetrading_server.mt5.processes import running_executables

        service = self._mt5()

        def work(job: Job):
            found = discovery.discover(
                service.instances(),
                service.data_dir,
                process_lister=running_executables,
                with_sizes=True,
            )
            self._installations = found
            return [self._installation_json(i, item) for i, item in enumerate(found)]

        return self.jobs.start(work)

    def _installation(self, params):
        index = params.get("index")
        if not isinstance(index, int) or not 0 <= index < len(self._installations):
            raise RpcError("mt5.manage.select")
        return self._installations[index]

    def rpc_installation_remove_app(self, params) -> bool:
        item = self._installation(params)
        for instance_id in item.configured_ids:
            self._mt5().remove_from_app(instance_id)
        return True

    def rpc_installation_close(self, params) -> bool:
        from zonetrading_server.mt5 import processes

        item = self._installation(params)
        if item.running:
            processes.request_close(item.running_pids)
        return True

    def _plan(self, params):
        from zonetrading_server.mt5 import uninstaller

        item = self._installation(params)
        if item.running:
            raise RpcError("mt5.manage.running_close")
        service = self._mt5()
        context = uninstaller.safety_context(service.data_dir, self._installations)
        delete_folder = _flag(params, "deleteFolder") and item.install_dir is not None
        try:
            plan = uninstaller.build_plan(
                item,
                context,
                delete_folder=delete_folder,
                delete_data=_flag(params, "deleteData"),
                backup_mql5=_flag(params, "backup", True),
                backup_dir=service.data_dir / "backups" / "mt5",
            )
        except uninstaller.UnsafePath as error:
            raise RpcError(
                "mt5.delete.refused",
                reason=self._t()(f"mt5.unsafe.{error.reason}"),
                path=str(error.path),
            ) from error
        return item, context, plan, delete_folder

    def rpc_installation_plan(self, params) -> dict[str, Any]:
        item, _context, plan, _folder = self._plan(params)
        lines = [f"{p.path}  ({human_size(p.size)})" for p in plan.paths]
        if plan.backup_target is not None:
            lines.append(
                self._t()("mt5.delete.backup_to", path=str(plan.backup_target))
            )
        return {
            "name": item.name,
            "lines": lines,
            "total": human_size(plan.total_size),
            "empty": not plan.paths,
        }

    def rpc_installation_delete(self, params) -> dict[str, Any]:
        from zonetrading_server.mt5 import uninstaller
        from zonetrading_server.mt5.processes import running_executables

        item, context, plan, delete_folder = self._plan(params)
        if _text(params, "confirmName") != item.name.strip():
            raise RpcError("host.error.confirm")
        service = self._mt5()

        def work(job: Job):
            job.report("mt5.delete.working")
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
                return message("mt5.delete.done")
            except uninstaller.TerminalRunning as error:
                raise RpcError("mt5.manage.running_close") from error
            except uninstaller.UnsafePath as error:
                raise RpcError(
                    "mt5.delete.refused",
                    reason=self._t()(f"mt5.unsafe.{error.reason}"),
                    path=str(error.path),
                ) from error
            except OSError as error:
                raise RpcError("mt5.delete.partial", error=type(error).__name__)

        return self.jobs.start(work)

    def rpc_installation_uninstall(self, params) -> dict[str, Any]:
        from zonetrading_server.mt5 import uninstaller
        from zonetrading_server.mt5.processes import running_executables

        item = self._installation(params)
        if item.stale:
            raise RpcError("mt5.manage.stale_use_clean")
        if "registry" not in item.sources or not item.uninstall_string:
            raise RpcError("mt5.manage.no_uninstaller")
        if item.running:
            raise RpcError("mt5.manage.running_close")
        if _text(params, "confirmName") != item.name.strip():
            raise RpcError("host.error.confirm")
        service = self._mt5()
        silent = _flag(params, "silent")

        def work(job: Job):
            job.report("mt5.manage.uninstalling")
            try:
                code = uninstaller.run_uninstaller(
                    item,
                    silent=silent,
                    confirmed=True,
                    stop_workers=service.stop_ids,
                    process_lister=running_executables,
                )
            except uninstaller.TerminalRunning as error:
                raise RpcError("mt5.manage.running_close") from error
            except (uninstaller.UnsafePath, OSError) as error:
                raise RpcError("mt5.delete.partial", error=str(error)) from error
            for instance_id in item.configured_ids:
                service.remove_from_app(instance_id)
            return message("mt5.manage.uninstalled", code=code)

        return self.jobs.start(work)

    def rpc_installation_clean_registry(self, params) -> dict[str, Any]:
        from zonetrading_server.mt5 import registry_cleanup

        item = self._installation(params)
        if not item.stale or not item.registry_key:
            raise RpcError("mt5.manage.clean_not_stale")
        key = item.registry_key
        t = self._t()

        def work(job: Job):
            job.report("mt5.registry.working")
            try:
                registry_cleanup.clean_registry_key(key, hwnd=None)
            except registry_cleanup.CleanupError as error:
                text = t(f"mt5.registry.error.{error.reason}")
                if text == f"mt5.registry.error.{error.reason}":
                    text = t("mt5.registry.error.failed")
                if error.reason in ("failed", "elevation_failed") and error.detail:
                    text += "\n\n" + t("mt5.registry.detail", detail=error.detail)
                raise RpcError("host.text", text=text) from error
            return message("mt5.registry.done", key=key)

        return self.jobs.start(work)

    # -- users -------------------------------------------------------------------
    def _choice_json(self, choices) -> list[dict[str, str]]:
        return [{"id": c.id, "name": c.name, "role": c.role} for c in choices]

    def rpc_users(self, _params) -> dict[str, Any]:
        if self.context.users is None:
            return {"available": False}
        service = self.context.users
        policy = service.policy()
        users = service.users()
        host = self._host_user()
        return {
            "available": True,
            "passwordMin": _password_min(),
            "users": [
                {
                    "id": user.user_id,
                    "email": user.email,
                    "displayName": user.display_name or "",
                    "enabled": not user.locked,
                    "live": user.live_allowed,
                    "mt5Indicators": user.mt5_indicators,
                    "trade": list(user.trade_instances),
                    "dataSource": user.data_source,
                    "sources": list(user.sources),
                }
                for user in users
            ],
            "host": host.user_id if host else None,
            "choices": {
                "trade": self._choice_json(service.trade_choices()),
                "data": self._choice_json(service.data_choices()),
                "guest": self._choice_json(service.guest_choices()),
            },
            "policy": {
                "registration": policy.registration_enabled,
                "guest": policy.guest_access,
                "guestSource": policy.guest_data_source,
            },
        }

    def _user_form(self, params):
        from zonetrading_server.users import UserForm

        def ids(name: str) -> list[str]:
            return [item for item in params.get(name) or [] if isinstance(item, str)]

        return UserForm(
            email=_text(params, "email"),
            display_name=_text(params, "displayName"),
            enabled=_flag(params, "enabled", True),
            live_trading=_flag(params, "live"),
            mt5_indicators=_flag(params, "mt5Indicators"),
            trade_instances=ids("trade"),
            data_source=_text(params, "dataSource", "default") or "default",
            data_sources=ids("sources"),
            password=str(params.get("password") or ""),
            confirm=str(params.get("confirm") or ""),
        )

    def _user_call(self, action: Callable[[], Any]) -> Any:
        try:
            return action()
        except RpcError:
            raise
        except Exception as error:  # noqa: BLE001 - UserAdminError and others
            from zonetrading_server.users import error_text

            raise RpcError("host.text", text=error_text(self._t(), error)) from error

    def rpc_user_create(self, params) -> bool:
        form = self._user_form(params)
        self._user_call(lambda: self._users().create(form))
        return True

    def rpc_user_update(self, params) -> bool:
        form = self._user_form(params)
        user_id = _text(params, "id")
        self._user_call(lambda: self._users().update(user_id, form))
        return True

    def rpc_user_password(self, params) -> bool:
        user_id = _text(params, "id")
        password, confirm = str(params.get("password") or ""), str(
            params.get("confirm") or ""
        )
        self._user_call(
            lambda: self._users().reset_password(user_id, password, confirm)
        )
        return True

    def rpc_user_lock(self, params) -> bool:
        user_id, locked = _text(params, "id"), _flag(params, "locked")
        self._user_call(lambda: self._users().set_locked(user_id, locked))
        return True

    def rpc_user_delete(self, params) -> bool:
        user_id = _text(params, "id")
        self._user_call(lambda: self._users().delete(user_id))
        return True

    def rpc_users_policy(self, params) -> bool:
        from zonetrading_server.users import AccessPolicy

        policy = AccessPolicy(
            _flag(params, "registration"),
            _flag(params, "guest"),
            _text(params, "guestSource", "default") or "default",
        )
        self._user_call(lambda: self._users().save_policy(policy))
        return True

    def rpc_host_account(self, params) -> bool:
        self.settings.update(**{HOST_ACCOUNT_KEY: _text(params, "id")})
        return True

    # -- share ---------------------------------------------------------------------
    def _share(self):
        if self.context.share is None:
            raise RpcError("host.error.unavailable")
        return self.context.share

    def rpc_share(self, _params) -> dict[str, Any]:
        share = self._share()
        status = share.tunnel.status
        active = status.state.value in ("starting", "online")
        detail = None
        if status.state.value == "error":
            code = status.detail.split(":", 1)[0]
            known = {
                "missing",
                "session_invalid",
                "port_changed",
                "borrowed_stopped",
                "process_stopped",
                "session_owned",
            }
            detail = (
                message(f"share.error.{code}")
                if code in known
                else message("host.text", text=status.detail)
            )
        elif active and self.context.controller.status.state.value != "running":
            detail = message(
                "share.server_not_running", port=self.context.controller.port
            )
        if share.guest_overridden:
            guest = "share.guest_overridden"
        elif share.guest_access_effective():
            guest = "share.guest_warning"
        else:
            guest = None
        return {
            "state": status.state.value,
            "url": status.url if active else "",
            "detail": detail,
            "guest": guest,
            "autoStart": share.auto_start,
            "disableGuest": share.disable_guest,
            "keepRunning": share.keep_running,
            "borrowed": bool(getattr(share.tunnel, "borrowed", False)),
        }

    def rpc_share_enable(self, _params) -> bool:
        self.context.run_async(self._share().enable)
        return True

    def rpc_share_disable(self, _params) -> bool:
        self.context.run_async(self._share().disable)
        return True

    def rpc_share_preferences(self, params) -> bool:
        values = {
            name: params[key]
            for key, name in (
                ("autoStart", "auto_start"),
                ("disableGuest", "disable_guest"),
                ("keepRunning", "keep_running"),
            )
            if isinstance(params.get(key), bool)
        }
        self._share().set_preferences(**values)
        return True

    def rpc_share_qr(self, params) -> str:
        from zonetrading_server.share import qr_image

        url = _text(params, "url")
        if not url.startswith("https://"):
            raise RpcError("host.error.value")
        buffer = io.BytesIO()
        qr_image(url, box=5).save(buffer, format="PNG")
        return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode()

    # -- data / backup --------------------------------------------------------------
    def _backups(self):
        if self.context.backups is None:
            raise RpcError("host.error.unavailable")
        return self.context.backups

    def _backup_settings(self) -> data_tools.BackupSettings:
        return self._backups().current()

    def rpc_data(self, _params) -> dict[str, Any]:
        value = self._backup_settings()
        runtime = self.settings.runtime
        return {
            "schedule": value.to_dict(),
            "folder": str(value.folder_path(self.data_dir)),
            "defaultFolder": str(self.data_dir / "backups"),
            "users": [
                user["email"] for user in data_tools.list_users(Path(runtime.users_db))
            ],
        }

    def rpc_backup_now(self, _params) -> dict[str, Any]:
        scheduler = self._backups()

        def work(job: Job):
            job.report("data.backup.working")
            return message(
                "data.backup.done",
                path=str(scheduler.run_now(data_tools.MANUAL_PREFIX)),
            )

        return self.jobs.start(self._data_job(work))

    def _data_job(self, work: Callable[[Job], Any]) -> Callable[[Job], Any]:
        def run(job: Job):
            try:
                return work(job)
            except data_tools.DataError as error:
                raise RpcError(error.key) from error

        return run

    def rpc_backup_schedule(self, params) -> bool:
        time_text = _text(params, "time")
        if not data_tools.valid_time(time_text):
            raise RpcError("data.schedule.bad_time")
        value = self._backup_settings()
        value.enabled = _flag(params, "enabled")
        value.mode = "startup" if params.get("mode") == "startup" else "daily"
        value.time = time_text
        retention = params.get("retention")
        value.retention = (
            max(1, min(365, retention))
            if isinstance(retention, int)
            else data_tools.DEFAULT_RETENTION
        )
        folder = _text(params, "folder")
        default = str(self.data_dir / "backups")
        value.folder = "" if folder in ("", default) else folder
        self._backups().save(value)
        return True

    def rpc_restore_preview(self, params) -> dict[str, Any]:
        try:
            preview = data_tools.read_backup(_path(params))
        except data_tools.DataError as error:
            raise RpcError(error.key) from error
        t = self._t()
        lines = [
            t(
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
            t(
                "data.restore.files_line",
                count=sum(1 for p in paths if p.startswith("news-archive/")),
                extra=sum(1 for p in paths if p.startswith("files/")),
            )
        )
        return message(
            "data.restore.preview",
            created=preview.created_at,
            version=preview.app_version,
            contents="\n".join(lines),
        )

    def rpc_restore_apply(self, params) -> dict[str, Any]:
        path = _path(params)
        controller = self.context.controller
        runtime = self.settings.runtime

        def work(job: Job):
            from BE import runtime_config, user_access

            job.report("data.restore.working")
            preview = data_tools.read_backup(path)
            safety = data_tools.restore_backup(
                preview.path,
                self.data_dir,
                self.settings.config_path,
                self._backup_settings().folder_path(self.data_dir),
                stop_server=controller.stop,
                start_server=controller.start,
                news_dir=Path(runtime.news_archive_dir),
            )
            user_access.invalidate_cache()
            runtime_config.reset_access_policy_cache()
            return message("data.restore.done", path=str(safety))

        return self.jobs.start(self._data_job(work))

    def rpc_export(self, params) -> dict[str, Any]:
        runtime = self.settings.runtime
        db_path = Path(runtime.users_db)
        news_dir = Path(runtime.news_archive_dir)
        kind = _text(params, "kind")
        target = _path(params)
        email = _text(params, "email")
        emails = [email] if email else None
        producers: dict[str, Callable[[], str]] = {
            "documents": lambda: json.dumps(
                data_tools.export_documents(db_path, emails),
                indent=2,
                ensure_ascii=False,
            ),
            "journal": lambda: data_tools.export_journal_csv(db_path, emails),
            "history": lambda: data_tools.export_trade_history_csv(db_path, emails),
            "news_csv": lambda: data_tools.export_news(news_dir, True),
            "news_json": lambda: data_tools.export_news(news_dir, False),
        }
        produce = producers.get(kind)
        if produce is None:
            raise RpcError("host.error.value")

        def work(job: Job):
            written = data_tools.write_text(target, produce())
            return message("data.export.done", path=str(written))

        return self.jobs.start(self._data_job(work))

    def rpc_export_name(self, params) -> str:
        stems = {
            "documents": ("zonetrading-documents", ".json"),
            "journal": ("zonetrading-journal", ".csv"),
            "history": ("zonetrading-paper-history", ".csv"),
            "news_csv": ("zonetrading-news", ".csv"),
            "news_json": ("zonetrading-news", ".json"),
        }
        stem, extension = stems.get(_text(params, "kind"), ("zonetrading", ".json"))
        return f"{stem}-{data_tools.timestamp()}{extension}"

    def rpc_import_preview(self, params) -> dict[str, Any]:
        runtime = self.settings.runtime
        try:
            plan = data_tools.read_export(_path(params), Path(runtime.users_db))
        except data_tools.DataError as error:
            raise RpcError(error.key) from error
        t = self._t()
        lines = []
        for user in plan.users:
            if user.user_id:
                lines.append(
                    t(
                        "data.import.line",
                        email=user.email,
                        workspaces=user.workspaces,
                        templates=user.templates,
                        drawings=user.drawings,
                        symbols=user.drawing_symbols,
                    )
                )
            else:
                lines.append(t("data.import.no_user", email=user.email))
        return {
            "importable": bool(plan.importable),
            "text": (
                t(
                    "data.import.preview",
                    date=plan.data.get("exportedAt", "?"),
                    lines="\n".join(lines),
                )
                if plan.importable
                else "\n".join(lines + ["", t("data.import.nothing")])
            ),
        }

    def rpc_import_apply(self, params) -> dict[str, Any]:
        runtime = self.settings.runtime
        path = _path(params)
        t = self._t()

        def work(job: Job):
            plan = data_tools.read_export(path, Path(runtime.users_db))
            result = data_tools.apply_import(plan)
            text = t(
                "data.import.done",
                workspaces=result.workspaces,
                templates=result.templates,
                added=result.drawings_added,
                skipped=result.drawings_skipped,
            )
            if result.errors:
                text += "\n\n" + t(
                    "data.import.errors", errors="\n".join(result.errors[:10])
                )
            return message("host.text", text=text)

        return self.jobs.start(self._data_job(work))

    # -- settings -----------------------------------------------------------------
    def _secrets(self):
        if self.context.mt5 is not None:
            return self.context.mt5.secrets
        from zonetrading_server.mt5.secret_store import SecretStore

        return SecretStore(self.settings.config_path.parent)

    def rpc_settings(self, _params) -> dict[str, Any]:
        raw, launcher, runtime = (
            self.settings.raw,
            self.settings.launcher,
            self.settings.runtime,
        )
        level = str(raw.get("logLevel", runtime.log_level)).upper()
        return {
            "language": self._t().language,
            "autostartSupported": app_settings.autostart_supported(),
            "autostart": app_settings.autostart_enabled(),
            "wineGuide": app_settings.WINE_AUTOSTART_GUIDE,
            "openChart": bool(launcher.get("openBrowserOnStart")),
            "closeToTray": bool(launcher.get("closeToTray", True)),
            "arrange": bool(launcher.get(ARRANGE_KEY, True)),
            "port": int(raw.get("port", runtime.port)),
            "host": "0.0.0.0" if raw.get("host") == "0.0.0.0" else "127.0.0.1",
            "groqStored": bool(raw.get(app_settings.GROQ_SECRET_KEY)),
            "models": app_settings.models_from(
                raw.get(app_settings.GROQ_PREFERENCE_KEY)
            ),
            "providers": app_settings.enabled_providers(raw),
            "knownProviders": list(app_settings.KNOWN_PROVIDERS),
            "logLevel": level if level in app_settings.LOG_LEVELS else "INFO",
            "logLevels": list(app_settings.LOG_LEVELS),
        }

    def rpc_settings_save(self, params) -> dict[str, Any]:
        settings = self.settings
        port = params.get("port")
        if not isinstance(port, int) or not 1024 <= port <= 65535:
            raise RpcError("settings.bad_port")
        host = "0.0.0.0" if params.get("host") == "0.0.0.0" else "127.0.0.1"
        level = _text(params, "logLevel", "INFO").upper()
        if level not in app_settings.LOG_LEVELS:
            level = "INFO"
        known = set(app_settings.KNOWN_PROVIDERS)
        providers = [p for p in params.get("providers") or [] if p in known]
        before = dict(settings.raw)
        autostart = _flag(params, "autostart")
        settings.update(
            {
                "port": port,
                "host": host,
                "logLevel": level,
                app_settings.PROVIDERS_KEY: providers,
                app_settings.PROVIDERS_VERSION_KEY: app_settings.PROVIDERS_VERSION,
            },
            openBrowserOnStart=_flag(params, "openChart"),
            closeToTray=_flag(params, "closeToTray", True),
            autostart=autostart,
            **{ARRANGE_KEY: _flag(params, "arrange", True)},
        )
        if app_settings.autostart_supported():
            if autostart != app_settings.autostart_enabled():
                app_settings.set_autostart(autostart)
        key = params.get("groqKey")
        if isinstance(key, str) and key.strip():
            app_settings.set_groq_key(settings, self._secrets(), key)
        models = [m.strip() for m in params.get("models") or [] if isinstance(m, str)]
        app_settings.set_model_preference(settings, [m for m in models if m])
        logging.getLogger().setLevel(level)
        language = _text(params, "language")
        if language in LANGUAGES and language != self._t().language:
            self.rpc_set_language({"language": language})
        return {
            "restartApp": app_settings.enabled_providers(before) != providers,
            "serverChanged": int(before.get("port", 0) or 0) != port
            or (before.get("host") or "127.0.0.1") != host,
        }

    def rpc_restart_server(self, _params) -> bool:
        controller = self.context.controller
        raw = self.settings.raw
        controller.host = "0.0.0.0" if raw.get("host") == "0.0.0.0" else "127.0.0.1"
        port = int(raw.get("port", controller.port))
        self.context.run_async(lambda: controller.restart(port))
        return True

    def rpc_restart_app(self, _params) -> bool:
        app_settings.restart_app()
        self.context.on_ui(self.context.quit_app)
        return True

    def rpc_settings_reset(self, _params) -> bool:
        app_settings.reset_to_defaults(self.settings)
        return True

    def rpc_groq_test(self, params) -> dict[str, Any]:
        key = params.get("key") if isinstance(params.get("key"), str) else ""
        if not key.strip():
            key = os.environ.get("GROQ_API_KEY", "")

        def work(job: Job):
            result = app_settings.check_groq_key(key)
            t = self._t()
            if result["ok"]:
                return message("settings.groq_ok", count=len(result["models"]))
            fail_key = f"settings.groq_fail.{result['code']}"
            text = t(fail_key)
            if text == fail_key:
                text = t("settings.groq_fail.other", code=result["code"])
            return message("host.text", text=text)

        return self.jobs.start(work)

    def rpc_groq_remove(self, _params) -> bool:
        app_settings.set_groq_key(self.settings, self._secrets(), "")
        return True

    def rpc_arrange(self, params) -> bool:
        self.settings.update(**{ARRANGE_KEY: _flag(params, "enabled", True)})
        return True

    # -- logs ------------------------------------------------------------------------
    def rpc_logs(self, params) -> dict[str, Any]:
        from zonetrading_server.log_setup import LOG_FILE_NAME
        from zonetrading_server.ui.tabs.logs_tab import filter_lines, read_log_lines

        path = Path(self.settings.runtime.logs_dir) / LOG_FILE_NAME
        level = _text(params, "level") or None
        lines = filter_lines(read_log_lines(path), level, _text(params, "query"))
        return {"lines": lines[-LOG_LINES:], "total": len(lines)}

    def rpc_logs_open(self, _params) -> bool:
        from zonetrading_server.environment import is_wine
        from zonetrading_server.log_setup import LOG_FILE_NAME

        path = Path(self.settings.runtime.logs_dir) / LOG_FILE_NAME
        if path.is_file() and hasattr(os, "startfile") and not is_wine():
            os.startfile(str(path))  # noqa: S606 - the app's own log
        else:
            open_folder(path.parent)
        return True

    # -- first-run wizard ------------------------------------------------------------
    def rpc_wizard(self, _params) -> dict[str, Any]:
        users = self.context.users
        return {
            "dataDir": str(self.data_dir),
            "mt5Count": len(self.context.mt5.instances()) if self.context.mt5 else 0,
            "userCount": len(users.users()) if users is not None else 0,
            "autostartSupported": app_settings.autostart_supported(),
            "openChart": bool(self.settings.launcher.get("openBrowserOnStart")),
            "passwordMin": _password_min(),
        }

    def rpc_wizard_user(self, params) -> dict[str, Any]:
        from zonetrading_server.users import UserForm

        form = UserForm(
            email=_text(params, "email"),
            display_name=_text(params, "displayName"),
            live_trading=_flag(params, "live"),
            trade_instances=["default"],
            password=str(params.get("password") or ""),
            confirm=str(params.get("confirm") or ""),
        )
        created = self._user_call(lambda: self._users().create(form))
        return message("wizard.s3.created", email=created.email)

    def rpc_wizard_finish(self, params) -> dict[str, Any]:
        settings = self.settings
        autostart = _flag(params, "autostart")
        if app_settings.autostart_supported() and autostart:
            try:
                app_settings.set_autostart(True)
            except OSError:
                logger.exception("Autostart could not be enabled")
        settings.update(
            openBrowserOnStart=_flag(params, "openChart"),
            autostart=autostart,
            firstRun="done",
        )
        self.window.wizard_pending = False
        chosen = _text(params, "dataDir")
        if chosen and Path(chosen) != self.data_dir:
            settings.update({"dataDir": chosen})
            return {"restart": True}
        return {"restart": False}

    def rpc_wizard_later(self, _params) -> bool:
        self.window.wizard_pending = False
        return True

    # -- update ------------------------------------------------------------------------
    def rpc_update_check(self, params) -> dict[str, Any]:
        from zonetrading_server.environment import is_frozen
        from zonetrading_server.updater import is_zonetrading_installer

        if not is_frozen():
            raise RpcError("update.error.source")
        if not is_zonetrading_installer(_path(params)):
            raise RpcError("update.error.installer")
        share = self.context.share
        return {
            "sharing": bool(
                share is not None and getattr(share.tunnel, "exposing", False)
            )
        }

    def rpc_update_apply(self, params) -> bool:
        path = _path(params)
        self.context.on_ui(lambda: self.window.apply_update(path))
        return True


def mt5_error_text(t: Translator, code: str, detail: str = "") -> str:
    key = f"mt5.error.{code}"
    text = t(key)
    if text == key:
        text = t("mt5.error.generic", code=code)
    hint = t(f"mt5.hint.{code}")
    if hint != f"mt5.hint.{code}":
        text = f"{text}\n\n{hint}"
    return f"{text}\n\n({detail})" if detail else text


def _password_min() -> int:
    from zonetrading_server.users import PASSWORD_MIN_LENGTH

    return PASSWORD_MIN_LENGTH
