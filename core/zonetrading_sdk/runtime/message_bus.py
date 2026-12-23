"""Typed Pub/Sub MessageBus with wildcard topics, causality guard, and fault isolation."""

from __future__ import annotations

import fnmatch
import logging
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from zonetrading_sdk.runtime.clock import Clock
from zonetrading_sdk.runtime.events import LookaheadEventError

logger = logging.getLogger("ZoneTradingSDK.Runtime")

EventHandler = Callable[[Any], None]


@dataclass(frozen=True)
class Subscription:
    """Registered topic pattern subscription."""

    subscription_id: str
    pattern: str
    handler: EventHandler
    seq: int
    owner: Any | None = None


@dataclass(frozen=True)
class SubscriberError:
    """Captured exception raised by a subscriber during event dispatch."""

    topic: str
    subscription_id: str
    pattern: str
    event: Any
    exception: Exception
    ts_ns: int


class MessageBus:
    """Deterministic FIFO Pub/Sub event bus with optional clock look-ahead enforcement.

    Supports dotted topic namespaces (e.g. ``bars.BTCUSDT.1h``, ``ticks.BTCUSDT``,
    ``quotes.BTCUSDT``, ``orders.<strategy_id>``, ``positions.<strategy_id>``,
    ``risk.<account_key>``) and glob wildcard patterns (``*``).
    """

    def __init__(
        self,
        *,
        clock: Clock | None = None,
        strict_causality: bool = True,
        on_error: Callable[[SubscriberError], None] | None = None,
    ) -> None:
        self._clock: Clock | None = clock
        self._strict_causality: bool = bool(strict_causality)
        self._on_error: Callable[[SubscriberError], None] | None = on_error
        self._seq: int = 0
        self._published_count: int = 0
        self._subscriptions: dict[str, Subscription] = {}
        self._ordered_subs: list[Subscription] = []
        self._errors: list[SubscriberError] = []

    @property
    def clock(self) -> Clock | None:
        return self._clock

    @property
    def published_count(self) -> int:
        return self._published_count

    def bind_clock(self, clock: Clock | None) -> None:
        """Bind or replace the clock used for causality checks."""
        self._clock = clock

    def subscribe(
        self,
        pattern: str,
        handler: EventHandler,
        *,
        owner: Any | None = None,
    ) -> str:
        """Subscribe ``handler`` to topic ``pattern`` (supports ``*`` wildcards)."""
        clean_pattern = str(pattern or "").strip()
        if not clean_pattern:
            raise ValueError("Topic pattern must be non-empty.")
        if not callable(handler):
            raise TypeError("Event handler must be callable.")

        self._seq += 1
        sub_id = f"sub-{self._seq}"
        sub = Subscription(
            subscription_id=sub_id,
            pattern=clean_pattern,
            handler=handler,
            seq=self._seq,
            owner=owner,
        )
        self._subscriptions[sub_id] = sub
        self._ordered_subs.append(sub)
        return sub_id

    def unsubscribe(self, subscription_id: str) -> bool:
        """Remove a subscription by its id. Returns True if removed."""
        sub = self._subscriptions.pop(subscription_id, None)
        if sub is None:
            return False
        self._ordered_subs = [s for s in self._ordered_subs if s.subscription_id != subscription_id]
        return True

    def unsubscribe_owner(self, owner: Any) -> int:
        """Remove all subscriptions belonging to ``owner``. Returns count removed."""
        removed = 0
        kept: list[Subscription] = []
        for sub in self._ordered_subs:
            if sub.owner is owner:
                self._subscriptions.pop(sub.subscription_id, None)
                removed += 1
            else:
                kept.append(sub)
        self._ordered_subs = kept
        return removed

    def subscription_count(self) -> int:
        return len(self._subscriptions)

    def errors(self) -> tuple[SubscriberError, ...]:
        return tuple(self._errors)

    def clear_errors(self) -> None:
        self._errors.clear()

    @staticmethod
    def _matches(topic: str, pattern: str) -> bool:
        if pattern == "*" or pattern == topic:
            return True
        return fnmatch.fnmatchcase(topic, pattern)

    def _check_causality(self, topic: str, event: Any) -> None:
        ts_event_ns = getattr(event, "ts_event_ns", None)
        ts_init_ns = getattr(event, "ts_init_ns", None)
        if ts_event_ns is not None and ts_init_ns is not None and ts_event_ns > ts_init_ns:
            raise LookaheadEventError(
                f"Event on '{topic}' violates causality: ts_event_ns={ts_event_ns} > ts_init_ns={ts_init_ns}."
            )
        if self._clock is not None and self._strict_causality and ts_event_ns is not None:
            now_ns = self._clock.timestamp_ns()
            if ts_event_ns > now_ns:
                raise LookaheadEventError(
                    f"Lookahead event rejected on '{topic}': "
                    f"event ts_event_ns={ts_event_ns} > clock={now_ns}."
                )

    def publish(self, topic: str, event: Any) -> int:
        """Publish ``event`` on ``topic`` in deterministic FIFO subscriber order.

        Returns the number of subscribers that handled the event without raising.
        """
        clean_topic = str(topic or "").strip()
        if not clean_topic:
            raise ValueError("Publish topic must be non-empty.")

        self._check_causality(clean_topic, event)
        self._published_count += 1

        # Snapshot matching subscriptions in deterministic FIFO registration order
        matching = [
            sub for sub in self._ordered_subs if self._matches(clean_topic, sub.pattern)
        ]

        delivered = 0
        for sub in matching:
            # Skip if a previous handler unsubscribed this subscription
            if sub.subscription_id not in self._subscriptions:
                continue
            try:
                sub.handler(event)
                delivered += 1
            except Exception as exc:
                err_ts = self._clock.timestamp_ns() if self._clock is not None else 0
                sub_err = SubscriberError(
                    topic=clean_topic,
                    subscription_id=sub.subscription_id,
                    pattern=sub.pattern,
                    event=event,
                    exception=exc,
                    ts_ns=err_ts,
                )
                self._errors.append(sub_err)

                # Isolate actor faults by transitioning the owning actor to FAULTED
                owner = sub.owner
                fault_fn = getattr(owner, "fault", None) if owner is not None else None
                if callable(fault_fn):
                    try:
                        fault_fn(exc)
                    except Exception:  # pragma: no cover - defensive
                        logger.exception("Error while faulting actor owner for %s", sub.subscription_id)

                if self._on_error is not None:
                    try:
                        self._on_error(sub_err)
                    except Exception:  # pragma: no cover - defensive
                        logger.exception("Error in MessageBus on_error callback")
        return delivered


__all__ = [
    "EventHandler",
    "MessageBus",
    "SubscriberError",
    "Subscription",
]
