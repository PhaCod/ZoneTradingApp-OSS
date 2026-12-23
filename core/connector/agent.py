"""Keeps the connection to the server and answers what comes through it."""

from __future__ import annotations

import asyncio
import json
import logging
import ssl
import urllib.error
import urllib.request
from collections.abc import Callable
from typing import Any

import certifi
from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed, InvalidStatus, WebSocketException

from BE.user_connector import rules
from connector import VERSION

logger = logging.getLogger("connector")
STATUS_SECONDS = 4
WAITS = (1, 2, 5, 10, 20)
AT_ONCE = 6
ACCOUNT = ("login", "server", "company", "currency", "tradeMode", "tradingAllowed")
Report = Callable[[str, dict[str, Any] | None], None]


class PairingError(Exception):
    """``code`` says why: a wrong code, too many connections, no server."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def tls_for(server: str) -> ssl.SSLContext | None:
    if not server.startswith("https://"):
        return None
    return ssl.create_default_context(cafile=certifi.where())


def pair(server: str, code: str, name: str, computer: bool = False) -> str:
    """Trades a connection code for this PC's own token."""

    request = urllib.request.Request(
        f"{server}/api/connector/claim",
        json.dumps(
            {"code": code, "name": name[:60] or "MT5", "computer": computer}
        ).encode(),
        {"Content-Type": "application/json", "User-Agent": "ZoneTradingConnector"},
    )
    try:
        with urllib.request.urlopen(
            request, timeout=20, context=tls_for(server)
        ) as got:
            return str(json.loads(got.read(4096))["token"])
    except urllib.error.HTTPError as error:
        try:
            reason = str(json.loads(error.read(4096))["detail"]["code"])
        except (ValueError, KeyError, TypeError):
            reason = "server_unreachable"
        raise PairingError(reason) from error
    except (OSError, ValueError, KeyError, TypeError) as error:
        raise PairingError("server_unreachable") from error


class Agent:
    """``report(state, status)`` hears ``connecting``, ``online``, ``refused`` (tried
    again), ``removed`` and ``replaced`` (both final)."""

    def __init__(
        self,
        server: str,
        token: str,
        core: Any,
        report: Report,
        role: Callable[[], str] = lambda: "both",
    ) -> None:
        self._url = server.replace("http", "ws", 1) + rules.SOCKET
        self._tls = tls_for(server)
        self._token = token
        self._core = core
        self._report = report
        self._role = role
        self._slots = asyncio.Semaphore(AT_ONCE)
        self._failures = 0

    async def run(self) -> None:
        """Returns only when the server ended this connection for good."""

        options = {"ssl": self._tls} if self._tls else {}
        while True:
            state = "connecting"
            try:
                async with connect(
                    self._url,
                    additional_headers={rules.TOKEN_HEADER: self._token},
                    max_size=rules.MAX_REQUEST * 4,
                    open_timeout=20,
                    **options,
                ) as socket:
                    await self._serve(socket)
            except ConnectionClosed as error:
                code = error.rcvd.code if error.rcvd else None
                if code in (rules.REMOVED, rules.REPLACED):
                    self._report(
                        "removed" if code == rules.REMOVED else "replaced", None
                    )
                    return
            except InvalidStatus as error:
                # A proxy can refuse too, so this is not taken as final.
                if error.response.status_code in (401, 403):
                    state = "refused"
            except (OSError, TimeoutError, WebSocketException) as error:
                logger.info("Not connected: %s", type(error).__name__)
            self._report(state, None)
            await asyncio.sleep(WAITS[min(self._failures, len(WAITS) - 1)])
            self._failures += 1

    async def _serve(self, socket: Any) -> None:
        tasks: set[asyncio.Task[None]] = set()
        telling = asyncio.create_task(self._tell_status(socket))
        try:
            while True:
                text = await socket.recv()
                task = asyncio.create_task(self._answer(socket, text))
                tasks.add(task)
                task.add_done_callback(tasks.discard)
        finally:
            telling.cancel()
            # An order that has started must finish and be recorded.
            if tasks:
                await asyncio.wait(tasks, timeout=60)

    async def _answer(self, socket: Any, text: Any) -> None:
        try:
            message = json.loads(text)
            request_id, method = int(message["id"]), str(message["method"])
            path, body = str(message["path"]), str(message.get("body") or "")
            query = rules.clean_query(message.get("query") or [])
        except (ValueError, KeyError, TypeError):
            return
        if rules.allowed(method, path):
            status, answer = await self._ask(method, path, query, body.encode())
        else:
            status, answer = _refusal(403, "not_relayed")
        frame = b""
        if len(answer) <= rules.MAX_ANSWER:
            frame = await asyncio.to_thread(
                rules.pack_answer, request_id, status, answer
            )
        if not frame or len(frame) > rules.MAX_FRAME:
            frame = rules.pack_answer(request_id, *_refusal(413, "answer_too_large"))
        try:
            await socket.send(frame)
        except ConnectionClosed:
            pass

    async def _ask(self, method, path, query, body) -> tuple[int, bytes]:
        try:
            async with self._slots:
                return await self._core.ask(method, path, query, body)
        except Exception as error:
            logger.warning("Request failed: %s", type(error).__name__)
            return _refusal(500, "connector_failed")

    async def _tell_status(self, socket: Any) -> None:
        previous = None
        while True:
            status = await self._status()
            if status != previous:
                previous = status
                try:
                    await socket.send(json.dumps(status))
                except ConnectionClosed:
                    return
                self._failures = 0
                self._report("online", rules.clean_status(status))
            await asyncio.sleep(STATUS_SECONDS)

    async def _status(self) -> dict[str, Any]:
        code, answer = await self._ask("GET", "mt5/state", [], b"")
        try:
            values = json.loads(answer)
            if code == 200:
                account = {key: values["account"].get(key) for key in ACCOUNT}
                return {"version": VERSION, "role": self._role(), "account": account}
            reason = values["detail"]
            if isinstance(reason, dict):
                reason = reason.get("message") or reason.get("code")
        except (ValueError, KeyError, TypeError, AttributeError):
            reason = None
        problem = str(reason or "MT5 is not available")
        return {"version": VERSION, "role": self._role(), "problem": problem}


def _refusal(status: int, code: str) -> tuple[int, bytes]:
    return status, json.dumps({"detail": {"code": code, "message": code}}).encode()
