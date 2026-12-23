"""Pure-stdlib data models for the Macro, News & Economic Calendar Event Hub."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Literal, Mapping

EventKind = Literal["macro", "corporate", "news"]
EventImpact = Literal["LOW", "MEDIUM", "HIGH"]

VALID_EVENT_KINDS: frozenset[str] = frozenset({"macro", "corporate", "news"})
VALID_EVENT_IMPACTS: frozenset[str] = frozenset({"LOW", "MEDIUM", "HIGH"})
IMPACT_RANK: dict[str, int] = {"LOW": 1, "MEDIUM": 2, "HIGH": 3}


def normalize_event_kind(value: str) -> EventKind:
    clean = str(value or "").strip().lower()
    if clean not in VALID_EVENT_KINDS:
        raise ValueError(
            f"Invalid EventKind {value!r}; expected one of {sorted(VALID_EVENT_KINDS)}."
        )
    return clean  # type: ignore[return-value]


def normalize_event_impact(value: str) -> EventImpact:
    clean = str(value or "").strip().upper()
    aliases = {
        "LO": "LOW",
        "LOW": "LOW",
        "HOLIDAY": "LOW",
        "NON-ECONOMIC": "LOW",
        "NONE": "LOW",
        "MED": "MEDIUM",
        "MEDIUM": "MEDIUM",
        "MODERATE": "MEDIUM",
        "HI": "HIGH",
        "HIGH": "HIGH",
    }
    normalized = aliases.get(clean, clean)
    if normalized not in VALID_EVENT_IMPACTS:
        raise ValueError(
            f"Invalid EventImpact {value!r}; expected one of {sorted(VALID_EVENT_IMPACTS)}."
        )
    return normalized  # type: ignore[return-value]


@dataclass(frozen=True)
class MarketEvent:
    """Canonical macro, corporate, or news calendar event."""

    event_id: str
    kind: EventKind
    title: str
    impact: EventImpact
    currency_or_symbol: str
    scheduled_at_sec: int
    actual: str | None = None
    forecast: str | None = None
    previous: str | None = None
    source: str = ""

    def __post_init__(self) -> None:
        eid = str(self.event_id or "").strip()
        if not eid:
            raise ValueError("MarketEvent.event_id must be a non-empty string.")
        title = str(self.title or "").strip()
        if not title:
            raise ValueError("MarketEvent.title must be a non-empty string.")
        kind = normalize_event_kind(self.kind)
        impact = normalize_event_impact(self.impact)
        ccy = str(self.currency_or_symbol or "").strip().upper()
        if not ccy:
            raise ValueError("MarketEvent.currency_or_symbol must be non-empty.")
        if isinstance(self.scheduled_at_sec, bool):
            raise ValueError("MarketEvent.scheduled_at_sec must be an integer epoch second.")
        sched = int(self.scheduled_at_sec)
        actual = str(self.actual) if self.actual is not None and str(self.actual) != "" else None
        forecast = (
            str(self.forecast) if self.forecast is not None and str(self.forecast) != "" else None
        )
        previous = (
            str(self.previous) if self.previous is not None and str(self.previous) != "" else None
        )
        source = str(self.source or "").strip()

        object.__setattr__(self, "event_id", eid)
        object.__setattr__(self, "kind", kind)
        object.__setattr__(self, "title", title)
        object.__setattr__(self, "impact", impact)
        object.__setattr__(self, "currency_or_symbol", ccy)
        object.__setattr__(self, "scheduled_at_sec", sched)
        object.__setattr__(self, "actual", actual)
        object.__setattr__(self, "forecast", forecast)
        object.__setattr__(self, "previous", previous)
        object.__setattr__(self, "source", source)

    def payload(self) -> dict[str, Any]:
        return {
            "eventId": self.event_id,
            "kind": self.kind,
            "title": self.title,
            "impact": self.impact,
            "currencyOrSymbol": self.currency_or_symbol,
            "scheduledAtSec": self.scheduled_at_sec,
            "actual": self.actual,
            "forecast": self.forecast,
            "previous": self.previous,
            "source": self.source,
        }

    @classmethod
    def from_payload(cls, data: Mapping[str, Any]) -> MarketEvent:
        return cls(
            event_id=str(data.get("eventId") or data.get("event_id") or ""),
            kind=data.get("kind", "macro"),  # type: ignore[arg-type]
            title=str(data.get("title") or ""),
            impact=data.get("impact", "LOW"),  # type: ignore[arg-type]
            currency_or_symbol=str(
                data.get("currencyOrSymbol") or data.get("currency_or_symbol") or ""
            ),
            scheduled_at_sec=int(
                data.get("scheduledAtSec")
                if data.get("scheduledAtSec") is not None
                else data.get("scheduled_at_sec", 0)
            ),
            actual=data.get("actual"),
            forecast=data.get("forecast"),
            previous=data.get("previous"),
            source=str(data.get("source") or ""),
        )
