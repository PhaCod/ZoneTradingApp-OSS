"""Live connections of the connectors and the requests waiting on them."""

from __future__ import annotations

import asyncio
import json
from itertools import count
from typing import Any

from fastapi import WebSocket, WebSocketDisconnect

from BE.user_connector import rules

MAX_WAITING = 24


class ConnectorOffline(Exception):
    """Nothing was sent to the connector."""


class ConnectorBusy(Exception):
    """Nothing was sent to the connector."""


class NoAnswer(Exception):
    """The request may have arrived: an order's result is unknown."""


class Link:
    def __init__(self, socket: WebSocket, user_id: str) -> None:
        self.socket = socket
        self.user_id = user_id
        self.status = rules.clean_status(None)
        self.waiting: dict[int, asyncio.Future[tuple[int, bytes] | None]] = {}
        self.ids = count(1)
        self.sending = asyncio.Lock()

    async def ask(self, message: dict[str, Any], timeout: float) -> tuple[int, bytes]:
        if len(self.waiting) >= MAX_WAITING:
            raise ConnectorBusy
        request_id = next(self.ids)
        future = asyncio.get_running_loop().create_future()
        self.waiting[request_id] = future
        try:
            async with asyncio.timeout(timeout):
                async with self.sending:
                    await self.socket.send_text(
                        json.dumps({"id": request_id, **message})
                    )
                answer = await future
        except (TimeoutError, WebSocketDisconnect, RuntimeError, OSError) as error:
            raise NoAnswer from error
        finally:
            self.waiting.pop(request_id, None)
        if answer is None:
            raise NoAnswer
        return answer

    async def listen(self) -> None:
        while True:
            message = await self.socket.receive()
            if message["type"] == "websocket.disconnect":
                return
            if (frame := message.get("bytes")) is not None:
                # Unpacking a long history would hold up every other user.
                request_id, status, body = await asyncio.to_thread(
                    rules.unpack_answer, frame
                )
                self.settle(request_id, (status, body))
            elif (text := message.get("text")) is not None:
                if len(text) > 4096:
                    raise ValueError("Status too long")
                self.status = rules.clean_status(json.loads(text))

    def settle(self, request_id: int, answer: tuple[int, bytes] | None) -> None:
        future = self.waiting.get(request_id)
        if future is not None and not future.done():
            future.set_result(answer)

    def lost(self) -> None:
        for request_id in list(self.waiting):
            self.settle(request_id, None)


class Hub:
    """Used on the server's event loop only."""

    def __init__(self) -> None:
        self._links: dict[str, Link] = {}

    def status(self, connector_id: str, user_id: str) -> dict[str, Any] | None:
        link = self._links.get(connector_id)
        return link.status if link and link.user_id == user_id else None

    async def ask(
        self, connector_id: str, user_id: str, message: dict[str, Any], timeout: float
    ) -> tuple[int, bytes]:
        link = self._links.get(connector_id)
        if link is None or link.user_id != user_id:
            raise ConnectorOffline
        return await link.ask(message, timeout)

    async def serve(self, connector_id: str, user_id: str, socket: WebSocket) -> None:
        await socket.accept()
        await self.close(connector_id, rules.REPLACED)
        link = self._links[connector_id] = Link(socket, user_id)
        try:
            await link.listen()
        except (ValueError, KeyError, TypeError):
            await _close(socket, 1008)
        except (WebSocketDisconnect, RuntimeError, OSError):
            pass
        finally:
            link.lost()
            if self._links.get(connector_id) is link:
                del self._links[connector_id]

    async def close(self, connector_id: str, code: int = rules.REMOVED) -> None:
        link = self._links.pop(connector_id, None)
        if link is not None:
            link.lost()
            await _close(link.socket, code)


async def _close(socket: WebSocket, code: int) -> None:
    try:
        await socket.close(code)
    except (RuntimeError, OSError, WebSocketDisconnect):
        pass


hub = Hub()
