"""One in-flight tick read per source/lane, without cross-terminal blocking."""

from __future__ import annotations

import asyncio
from time import monotonic
from dataclasses import dataclass, field
from typing import Any, Callable

from BE.monitor_retry import MonitorRetry


@dataclass
class SourceRead:
    retry: MonitorRetry
    task: asyncio.Task | None = None
    retry_at: float = 0
    snapshots: dict[str, dict[str, Any]] = field(default_factory=dict)


class SourceTickPoller:
    def __init__(self, source: Callable, snapshot: Callable, label: str):
        self.source = source
        self.snapshot = snapshot
        self.label = label
        self.reads: dict[str, SourceRead] = {}

    def poll(self, active: set[str], due: set[str]) -> dict[str, dict[str, Any]]:
        """Collect completed work and queue due sources; never await native IPC.

        Busy sources retain a single task even after unsubscribe, until that
        task finishes. Rapid symbol changes cannot grow a queue of native reads.
        Results are filtered against current subscriptions before publication.
        """
        grouped: dict[str, set[str]] = {}
        active_sources = {self.source(symbol) for symbol in active}
        for symbol in due & active:
            grouped.setdefault(self.source(symbol), set()).add(symbol)
        for source in set(self.reads) | set(grouped):
            state = self.reads.setdefault(
                source, SourceRead(MonitorRetry(f"{self.label} {source}"))
            )
            if state.task is not None and state.task.done():
                try:
                    state.snapshots.update(state.task.result())
                    state.retry.success()
                    state.retry_at = 0
                except Exception as error:
                    state.snapshots.clear()
                    state.retry_at = monotonic() + state.retry.fail(error)
                state.task = None
            state.snapshots = {
                symbol: event
                for symbol, event in state.snapshots.items()
                if symbol in active
            }
            symbols = grouped.get(source)
            if symbols and state.task is None and monotonic() >= state.retry_at:
                state.task = asyncio.create_task(
                    asyncio.to_thread(self.snapshot, symbols)
                )
            if source not in active_sources and state.task is None:
                self.reads.pop(source, None)
        return {
            symbol: event
            for state in self.reads.values()
            for symbol, event in state.snapshots.items()
        }

    def changed(self):
        # A configured terminal reconnect/role change should wake cooldowns.
        for state in self.reads.values():
            state.retry_at = 0

    async def close(self):
        tasks = [state.task for state in self.reads.values() if state.task is not None]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        self.reads.clear()
