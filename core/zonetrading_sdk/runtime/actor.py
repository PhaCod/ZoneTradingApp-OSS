"""ActorBase with strict lifecycle state machine and automatic fault isolation."""

from __future__ import annotations

from collections.abc import Callable
from enum import Enum
from typing import Any

from zonetrading_sdk.runtime.clock import Clock, TimerCallback
from zonetrading_sdk.runtime.message_bus import EventHandler, MessageBus


class ActorState(str, Enum):
    """Strict actor lifecycle states."""

    INITIALIZED = "INITIALIZED"
    READY = "READY"
    RUNNING = "RUNNING"
    STOPPING = "STOPPING"
    STOPPED = "STOPPED"
    FAULTED = "FAULTED"


class InvalidStateTransitionError(RuntimeError):
    """Raised when an actor attempts an illegal lifecycle state transition."""


_VALID_TRANSITIONS: dict[ActorState, frozenset[ActorState]] = {
    ActorState.INITIALIZED: frozenset({ActorState.READY, ActorState.FAULTED}),
    ActorState.READY: frozenset({ActorState.RUNNING, ActorState.STOPPED, ActorState.FAULTED}),
    ActorState.RUNNING: frozenset({ActorState.STOPPING, ActorState.FAULTED}),
    ActorState.STOPPING: frozenset({ActorState.STOPPED, ActorState.FAULTED}),
    ActorState.STOPPED: frozenset({ActorState.INITIALIZED, ActorState.READY}),
    ActorState.FAULTED: frozenset({ActorState.INITIALIZED}),
}


class ActorBase:
    """Base runtime actor with deterministic lifecycle, pub/sub helpers, and fault isolation.

    State machine:
        ``INITIALIZED -> READY -> RUNNING -> STOPPING -> STOPPED``
        Any active state may transition to ``FAULTED`` on unhandled exception,
        automatically unsubscribing from the MessageBus and cancelling owned timers
        so sibling actors continue uninterrupted.
    """

    def __init__(
        self,
        actor_id: str,
        *,
        clock: Clock | None = None,
        message_bus: MessageBus | None = None,
    ) -> None:
        clean_id = str(actor_id or "").strip()
        if not clean_id:
            raise ValueError("actor_id must be non-empty.")
        self._actor_id: str = clean_id
        self._clock: Clock | None = clock
        self._message_bus: MessageBus | None = message_bus
        self._state: ActorState = ActorState.INITIALIZED
        self._fault_exception: Exception | None = None
        self._subscription_ids: list[str] = []
        self._timer_names: set[str] = set()

    @property
    def actor_id(self) -> str:
        return self._actor_id

    @property
    def state(self) -> ActorState:
        return self._state

    @property
    def clock(self) -> Clock | None:
        return self._clock

    @property
    def message_bus(self) -> MessageBus | None:
        return self._message_bus

    @property
    def fault_exception(self) -> Exception | None:
        return self._fault_exception

    def attach(self, *, clock: Clock, message_bus: MessageBus) -> None:
        """Bind runtime ``Clock`` and ``MessageBus`` before starting."""
        if self._state == ActorState.RUNNING:
            raise InvalidStateTransitionError(
                f"Cannot re-attach actor '{self._actor_id}' while RUNNING."
            )
        self._clock = clock
        self._message_bus = message_bus

    def _transition(self, target: ActorState) -> None:
        allowed = _VALID_TRANSITIONS.get(self._state, frozenset())
        if target not in allowed:
            raise InvalidStateTransitionError(
                f"Actor '{self._actor_id}' cannot transition from "
                f"{self._state.value} to {target.value}."
            )
        self._state = target

    def initialize(self) -> None:
        """Transition ``INITIALIZED`` (or ``STOPPED``) -> ``READY``."""
        self._transition(ActorState.READY)

    def start(self) -> None:
        """Start the actor: ``INITIALIZED -> READY -> RUNNING`` and invoke ``on_start()``."""
        if self._state == ActorState.INITIALIZED:
            self._transition(ActorState.READY)
        self._transition(ActorState.RUNNING)
        try:
            self.on_start()
        except Exception as exc:
            self.fault(exc)

    def stop(self) -> None:
        """Stop the actor cleanly, unsubscribing all topics and cancelling owned timers."""
        if self._state == ActorState.STOPPED:
            return
        if self._state == ActorState.READY:
            self._cleanup_resources()
            self._transition(ActorState.STOPPED)
            return
        self._transition(ActorState.STOPPING)
        try:
            self.on_stop()
        except Exception as exc:
            self.fault(exc)
            return
        finally:
            self._cleanup_resources()
        self._transition(ActorState.STOPPED)

    def reset(self) -> None:
        """Reset a ``STOPPED`` or ``FAULTED`` actor back to ``INITIALIZED``."""
        if self._state == ActorState.INITIALIZED:
            self._fault_exception = None
            self.on_reset()
            return
        self._transition(ActorState.INITIALIZED)
        self._cleanup_resources()
        self._fault_exception = None
        self.on_reset()

    def fault(self, exc: Exception) -> None:
        """Transition actor into ``FAULTED`` state and isolate it from the bus/clock."""
        if self._state == ActorState.FAULTED:
            return
        self._fault_exception = exc
        self._cleanup_resources()
        if ActorState.FAULTED in _VALID_TRANSITIONS.get(self._state, frozenset()):
            self._state = ActorState.FAULTED
        else:
            self._state = ActorState.FAULTED
        try:
            self.on_fault(exc)
        except Exception:
            # Never allow an error in on_fault to propagate and crash sibling actors
            pass

    def _cleanup_resources(self) -> None:
        if self._message_bus is not None:
            for sub_id in self._subscription_ids:
                self._message_bus.unsubscribe(sub_id)
            self._message_bus.unsubscribe_owner(self)
        self._subscription_ids.clear()

        if self._clock is not None:
            for timer_name in list(self._timer_names):
                self._clock.cancel_timer(timer_name)
        self._timer_names.clear()

    # -- Pub/Sub & Timer Helpers ---------------------------------------------

    def subscribe(self, topic: str, handler: EventHandler) -> str:
        """Subscribe to ``topic`` on the attached ``MessageBus`` (auto-unsubscribed on stop/fault)."""
        if self._message_bus is None:
            raise RuntimeError(f"Actor '{self._actor_id}' has no MessageBus attached.")
        sub_id = self._message_bus.subscribe(topic, handler, owner=self)
        self._subscription_ids.append(sub_id)
        return sub_id

    def unsubscribe(self, subscription_id: str) -> bool:
        if self._message_bus is None:
            return False
        removed = self._message_bus.unsubscribe(subscription_id)
        if subscription_id in self._subscription_ids:
            self._subscription_ids.remove(subscription_id)
        return removed

    def publish(self, topic: str, event: Any) -> int:
        if self._message_bus is None:
            raise RuntimeError(f"Actor '{self._actor_id}' has no MessageBus attached.")
        return self._message_bus.publish(topic, event)

    def set_timer(
        self,
        name: str,
        interval_ns: int,
        callback: TimerCallback,
        *,
        start_time_ns: int | None = None,
        stop_time_ns: int | None = None,
    ) -> None:
        if self._clock is None:
            raise RuntimeError(f"Actor '{self._actor_id}' has no Clock attached.")
        full_name = f"{self._actor_id}:{name}"

        def _guarded(ev: Any) -> None:
            if self._state != ActorState.RUNNING:
                return
            try:
                callback(ev)
            except Exception as exc:
                self.fault(exc)

        self._clock.set_timer(
            full_name,
            interval_ns,
            _guarded,
            start_time_ns=start_time_ns,
            stop_time_ns=stop_time_ns,
        )
        self._timer_names.add(full_name)

    def set_time_alert(
        self,
        name: str,
        alert_time_ns: int,
        callback: TimerCallback,
    ) -> None:
        if self._clock is None:
            raise RuntimeError(f"Actor '{self._actor_id}' has no Clock attached.")
        full_name = f"{self._actor_id}:{name}"

        def _guarded(ev: Any) -> None:
            if self._state != ActorState.RUNNING:
                return
            try:
                callback(ev)
            except Exception as exc:
                self.fault(exc)

        self._clock.set_time_alert(full_name, alert_time_ns, _guarded)
        self._timer_names.add(full_name)

    # -- Overridable Lifecycle Hooks -----------------------------------------

    def on_start(self) -> None:
        """Called when the actor enters ``RUNNING``."""

    def on_stop(self) -> None:
        """Called when the actor enters ``STOPPING``."""

    def on_reset(self) -> None:
        """Called when the actor is reset back to ``INITIALIZED``."""

    def on_fault(self, exc: Exception) -> None:
        """Called after the actor transitions to ``FAULTED`` due to ``exc``."""


__all__ = [
    "ActorBase",
    "ActorState",
    "InvalidStateTransitionError",
]
