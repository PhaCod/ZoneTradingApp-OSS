"""A user's own PC linked to their account on a host: ``--service`` in member mode.

The same program as the admin's manages the MT5 accounts here. Each of them that is
switched on gets its own connection to the host (``connector/agent.py``), which passes only
what ``BE/user_connector/rules.py`` lists to the Core in this process, over loopback.
"""

from __future__ import annotations

import asyncio
import http.client
import json
import logging
import secrets
import ssl
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlencode, urlsplit

from connector.agent import Agent, PairingError, pair, tls_for
from connector.config import CodeError, clean_server, split_code
from zonetrading_server.host_rpc import RpcError
from zonetrading_server.mt5.secret_store import SecretError, SecretStore

logger = logging.getLogger("zonetrading_server")
MODE_ENV = "ZONETRADING_MEMBER"
SERVER_ENV = "ZONETRADING_MEMBER_SERVER"
OWNER = "owner@connector.local"
FILE = "member.json"
LOOK_SECONDS = 3
TOKEN_SECONDS = 10 * 60
DATA_ROLES, TRADE_ROLES = ("data", "both"), ("trade", "both")


class HostProblem(Exception):
    """``code`` is the host's own reason, or ``server_unreachable``."""

    def __init__(self, code: str, status: int = 0) -> None:
        super().__init__(code)
        self.code, self.status = code, status


def call_host(server: str, path: str, body: dict[str, Any], **headers: str) -> Any:
    request = urllib.request.Request(
        f"{server}{path}",
        json.dumps(body).encode(),
        {
            "Content-Type": "application/json",
            "User-Agent": "ZoneTradingConnector",
            **{name.replace("_", "-"): value for name, value in headers.items()},
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(
            request, timeout=20, context=tls_for(server)
        ) as got:
            return json.loads(got.read(65536) or b"null")
    except urllib.error.HTTPError as error:
        try:
            detail = json.loads(error.read(4096))["detail"]
            code = detail["code"] if isinstance(detail, dict) else "refused"
        except (ValueError, KeyError, TypeError):
            code = "server_unreachable"
        raise HostProblem(str(code), error.code) from error
    except (OSError, ValueError, ssl.SSLError) as error:
        raise HostProblem("server_unreachable") from error


class InstanceCore:
    """Answers one connection from one MT5 account of this PC."""

    def __init__(self, member: "Member", instance_id: str) -> None:
        self._member = member
        self._id = instance_id

    def _target(self, path: str) -> str | None:
        source = f"mt5-{self._id}"
        if path in ("market/symbols", "market/health"):
            return f"/api/{path}?source={source}"
        for name in ("market/candles/", "market/tick/"):
            if path.startswith(name):
                symbol = quote(f"{source}:{path[len(name):]}", safe=":")
                return f"/api/{name}{symbol}"
        if path in ("mt5/trade", "mt5/state", "mt5/history"):
            return f"/api/mt5/instances/{self._id}/{path[4:]}"
        return None

    async def ask(
        self, method: str, path: str, query: list[tuple[str, str]], body: bytes
    ) -> tuple[int, bytes]:
        if path == "mt5/state":
            state = self._member.data_only_state(self._id)
            if state is not None:
                return state
        target = self._target(path)
        if target is None:
            reason = {"code": "not_supported", "message": "Not offered here yet."}
            return 501, json.dumps({"detail": reason}).encode()
        if query:
            target += ("&" if "?" in target else "?") + urlencode(query)
        status, answer = await asyncio.to_thread(
            self._member.ask_core, method, target, body
        )
        # Outside this PC the connection itself says which terminal it is.
        return status, answer.replace(f"mt5-{self._id}:".encode(), b"")


class Member:
    def __init__(self, data_dir: Path, controller: Any, mt5: Any, server: str) -> None:
        self._path = Path(data_dir) / FILE
        self._secrets = SecretStore(Path(data_dir))
        self._controller = controller
        self._mt5 = mt5
        self._lock = threading.RLock()
        self._changing = threading.Lock()
        self._wake = threading.Event()
        self._ended = False
        self._bearer: tuple[str, float] | None = None
        self._granted: tuple | None = None
        self._owner = ""
        self.problem = ""
        self._states: dict[str, str] = {}
        self._tasks: dict[str, asyncio.Future] = {}
        self._loop = asyncio.new_event_loop()
        try:
            self._data = json.loads(self._path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            self._data = {}
        try:
            server = clean_server(server) if server else ""
        except CodeError:
            server = ""
        self._data.setdefault("server", server)
        self._data.setdefault("accounts", {})

    def _save(self) -> None:
        draft = self._path.with_suffix(".new")
        draft.write_text(json.dumps(self._data), encoding="utf-8")
        draft.replace(self._path)

    def _secret(self, value: str) -> str:
        try:
            return self._secrets.decrypt(value) if value else ""
        except SecretError:
            return ""

    # -- this PC's Core --------------------------------------------------------
    def _grant(self, instances: list[Any]) -> None:
        """The owner of this PC may use exactly the MT5 accounts added here."""

        from BE import user_access
        from BE.trading_sessions import trading_connection

        trade = tuple(one.id for one in instances if one.role in TRADE_ROLES)
        data = tuple(one.id for one in instances if one.role in DATA_ROLES)
        if self._granted == (trade, data):
            return
        owner = user_access.access_for_email(OWNER)
        if owner is None:
            owner = user_access.create_user(OWNER, secrets.token_urlsafe(24))
        user_access.update_user(
            owner.user_id,
            live_trading=True,
            trade_instances=trade,
            data_source=data[0] if data else "default",
            data_sources=data or None,
        )
        with trading_connection() as modes:
            modes.execute(
                "INSERT OR REPLACE INTO trading_modes(owner_id,mode) VALUES(?,'live')",
                (f"user:{owner.user_id}",),
            )
        self._owner, self._granted = owner.user_id, (trade, data)

    def _token(self) -> str:
        from BE import user_sync

        with self._lock:
            if self._bearer and self._bearer[1] > time.monotonic():
                return self._bearer[0]
            db = user_sync._connect()
            try:
                token = user_sync._issue_access_token(db, self._owner)
            finally:
                db.close()
            self._bearer = (token, time.monotonic() + TOKEN_SECONDS)
            return token

    def ask_core(self, method: str, target: str, body: bytes) -> tuple[int, bytes]:
        place = urlsplit(self._controller.url)
        link = http.client.HTTPConnection("127.0.0.1", place.port, timeout=60)
        try:
            headers = {"Authorization": f"Bearer {self._token()}"}
            if body:
                headers["Content-Type"] = "application/json"
            link.request(method, target, body or None, headers)
            answer = link.getresponse()
            return answer.status, answer.read()
        finally:
            link.close()

    def data_only_state(self, instance_id: str) -> tuple[int, bytes] | None:
        """An account kept for prices only still shows who it is, without its money."""

        from BE.mt5_instances import get_handle

        handle = get_handle(instance_id)
        value = handle.descriptor() if handle else {}
        if not value.get("connected"):
            reason = {"code": "instance_unavailable", "message": "MT5 is not running"}
            return 503, json.dumps({"detail": reason}).encode()
        if value.get("role") in TRADE_ROLES:
            return None
        known = value.get("account") or {}
        names = ("login", "server", "company", "currency")
        account = {name: known.get(name) for name in names}
        account["tradingAllowed"] = False
        state = {"account": account, "positions": [], "orders": []}
        return 200, json.dumps(state).encode()

    def role(self, instance_id: str) -> str:
        for one in self._mt5.instances():
            if one.id == instance_id:
                return one.role
        return "both"

    # -- the connections -------------------------------------------------------
    def start(self) -> None:
        threading.Thread(target=self._loop.run_forever, daemon=True).start()
        threading.Thread(target=self._watch, name="member", daemon=True).start()
        self._mt5.subscribe(self._wake.set)

    def shutdown(self) -> None:
        self._ended = True
        self._wake.set()
        self._stop_all()

    def _stop_all(self) -> None:
        with self._lock:
            for task in self._tasks.values():
                task.cancel()
            self._tasks.clear()
            self._states.clear()

    def _watch(self) -> None:
        while not self._ended:
            try:
                with self._changing:
                    self._sync()
            except Exception as error:  # noqa: BLE001 - tried again
                logger.warning("Member sync failed: %s", type(error).__name__)
            self._wake.wait(LOOK_SECONDS)
            self._wake.clear()

    def _sync(self) -> None:
        if self._controller.status.state.value != "running":
            return
        instances = self._mt5.instances()
        self._grant(instances)
        token = self._secret(self._data.get("token", ""))
        if not token or self._ended:
            return
        here = {one.id: one for one in instances}
        accounts = self._data["accounts"]
        self.problem = ""
        for one in [key for key in accounts if key not in here]:
            self._drop(token, one)
            accounts.pop(one)
            self._save()
        for one in instances:
            kept = accounts.get(one.id) or {}
            if kept.get("off") or one.id in self._tasks:
                continue
            if not kept.get("token"):
                try:
                    added = call_host(
                        self._data["server"],
                        "/api/connector/accounts",
                        {"name": one.name[:60] or "MT5"},
                        X_Connector_Token=token,
                    )
                except HostProblem as problem:
                    self._refused(problem)
                    return
                kept = {
                    "id": added["id"],
                    "token": self._secrets.encrypt(added["token"]),
                }
                accounts[one.id] = kept
                self._save()
            self._run(one.id, self._secret(kept["token"]))

    def _refused(self, problem: HostProblem) -> None:
        if problem.status == 401:
            # The account took this computer away, or was locked.
            self._forget()
        self.problem = problem.code

    def _run(self, instance_id: str, token: str) -> None:
        def report(state: str, _status: Any) -> None:
            self._states[instance_id] = state

        agent = Agent(
            self._data["server"],
            token,
            InstanceCore(self, instance_id),
            report,
            role=lambda: self.role(instance_id),
        )

        async def run() -> None:
            await agent.run()
            # Only the account itself ends a connection for good: do not bring it back.
            with self._lock:
                # Not when this PC itself is leaving.
                if self._tasks.pop(instance_id, None) is not None:
                    self._data["accounts"][instance_id] = {"off": True}
                    self._save()

        self._states[instance_id] = "connecting"
        self._tasks[instance_id] = asyncio.run_coroutine_threadsafe(run(), self._loop)

    def _drop(self, token: str, instance_id: str) -> None:
        task = self._tasks.pop(instance_id, None)
        if task is not None:
            task.cancel()
        self._states.pop(instance_id, None)
        kept = self._data["accounts"].get(instance_id) or {}
        if kept.get("id"):
            try:
                call_host(
                    self._data["server"],
                    "/api/connector/accounts/remove",
                    {"id": kept["id"]},
                    X_Connector_Token=token,
                )
            except HostProblem as problem:
                logger.info("Connection not removed on the host: %s", problem.code)

    def _forget(self) -> None:
        self._stop_all()
        self._data = {
            "server": self._data.get("server", ""),
            "accounts": {
                key: {"off": True}
                for key, kept in self._data["accounts"].items()
                if kept.get("off")
            },
        }
        self._save()

    # -- what the window asks for ----------------------------------------------
    def to_json(self) -> dict[str, Any]:
        signed = bool(self._data.get("token"))
        accounts = {}
        for one in self._mt5.instances():
            on = not (self._data["accounts"].get(one.id) or {}).get("off")
            state = self._states.get(one.id, "waiting") if signed and on else "off"
            accounts[one.id] = {"on": on, "state": state}
        return {
            "server": self._data.get("server", ""),
            "email": self._data.get("email", ""),
            "signedIn": signed,
            "problem": self.problem,
            "accounts": accounts,
        }

    def _join(self, server: str, code: str, email: str) -> None:
        import platform

        try:
            token = pair(server, code, platform.node() or "PC", computer=True)
        except PairingError as error:
            raise RpcError(f"member.{error.code}") from error
        with self._changing:
            # Linked again: what this PC brought before must not stay behind.
            self._leave()
            self._data.update(
                server=server, email=email, token=self._secrets.encrypt(token)
            )
            self._save()
        self._wake.set()

    def use_code(self, text: str) -> None:
        try:
            server, code = split_code(text)
        except CodeError as error:
            raise RpcError(f"member.{error}") from error
        self._join(server, code, "")

    def sign_in(self, server: str, email: str, password: str) -> None:
        """The password and the session are used once here and not kept."""

        try:
            server = clean_server(server)
        except CodeError as error:
            raise RpcError(f"member.{error}") from error
        try:
            session = call_host(
                server, "/api/auth/login", {"email": email, "password": password}
            )
            bearer = f"Bearer {session['accessToken']}"
            try:
                made = call_host(
                    server, "/api/connector/pairing", {}, Authorization=bearer
                )
            finally:
                refresh = {"refreshToken": session["refreshToken"]}
                call_host(server, "/api/auth/logout", refresh)
        except HostProblem as problem:
            wrong = problem.status in (401, 422)
            code = "wrong_password" if wrong else problem.code
            raise RpcError(f"member.{code}") from problem
        except (KeyError, TypeError) as error:
            raise RpcError("member.server_unreachable") from error
        self._join(server, str(made["code"]).rpartition("#")[2], email)

    def _leave(self) -> None:
        token = self._secret(self._data.get("token", ""))
        self._stop_all()
        if token:
            try:
                call_host(
                    self._data["server"],
                    "/api/connector/accounts/remove",
                    {"id": "all"},
                    X_Connector_Token=token,
                )
            except HostProblem as problem:
                logger.info("Computer not removed on the host: %s", problem.code)
        self._forget()
        self.problem = ""

    def sign_out(self) -> None:
        with self._changing:
            self._leave()

    def share(self, instance_id: str, on: bool) -> None:
        with self._changing:
            accounts = self._data["accounts"]
            if on:
                accounts.pop(instance_id, None)
            else:
                self._drop(self._secret(self._data.get("token", "")), instance_id)
                accounts[instance_id] = {"off": True}
            self._save()
        self._wake.set()
