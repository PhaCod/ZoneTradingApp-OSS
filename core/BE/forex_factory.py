"""Date-aware Forex Factory calendars, cached by source week rather than UI filters."""
from __future__ import annotations

import http.client
import ipaddress
import json
import logging
import re
import socket
import threading
import time
import xml.etree.ElementTree as ET
from collections import OrderedDict
from datetime import date, datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from html.parser import HTMLParser
from typing import Any, Callable, Literal
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

from fastapi import HTTPException

from BE import forex_factory_archive as archive

SOURCE_ZONE = ZoneInfo("America/New_York")
logger = logging.getLogger("MT5_Bridge")
_weeks: OrderedDict[date, tuple[float, list[dict[str, Any]]]] = OrderedDict()
_failures: dict[date, tuple[float, str, str]] = {}
_lock = threading.Lock()

FEED_URL = "https://nfs.faireconomy.media/ff_calendar_thisweek.json"
XML_FEED_URL = "https://nfs.faireconomy.media/ff_calendar_thisweek.xml"
CALENDAR_HOST = "www.forexfactory.com"
FEED_FRESH_SECONDS = 15 * 60
FEED_FAILURE_BACKOFF_SECONDS = 2 * 60
FEED_RATE_LIMIT_BACKOFF_SECONDS = 5 * 60
MAX_BACKOFF_SECONDS = 6 * 60 * 60
WEEK_BACKOFF_SECONDS = {"unreachable": 10 * 60, "http": 30, "invalid": 60}
_FEED_HEADERS = {
    "Accept": "application/json, application/xml, text/xml",
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36",
    "Referer": "https://www.forexfactory.com/",
}
UnavailableReason = Literal["future", "unreachable", "http", "invalid"]
_feed_lock = threading.Lock()
_feed_cache: tuple[float, date, list[dict[str, Any]]] | None = None
_feed_retry_at = 0.0
_feed_rate_limits = 0
_feed_error = ""
_host_unreachable: tuple[float, str] | None = None


def calendar_week(value: date) -> date:
    return value - timedelta(days=(value.weekday() + 1) % 7)


def current_calendar_week() -> date:
    return calendar_week(datetime.now(SOURCE_ZONE).date())


def feed_datetime(value: Any) -> datetime | None:
    text = str(value or "").strip()
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        parsed = None
        for pattern in ("%m-%d-%Y %I:%M%p", "%m-%d-%Y"):
            try:
                parsed = datetime.strptime(re.sub(r"\s+(All Day|Tentative)$", "", text, flags=re.I), pattern)
                break
            except ValueError:
                pass
    return parsed.replace(tzinfo=SOURCE_ZONE) if parsed and parsed.tzinfo is None else parsed


class CalendarParser(HTMLParser):
    """Read published calendar rows, preserving inherited date/time cells."""
    def __init__(self, week: date):
        super().__init__(convert_charrefs=True)
        self.week = week
        self.rows: list[dict[str, str]] = []
        self.row: dict[str, str] | None = None
        self.cell: str | None = None
        self.text: list[str] = []
        self.is_calendar = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]):
        values = dict(attrs)
        classes = str(values.get("class", "")).split()
        if any(name in classes for name in ("calendar__table", "calendar__row", "calendar__header")):
            self.is_calendar = True
        if tag == "tr":
            self.row = {} if "calendar__row" in classes else None
            if self.row is not None:
                self.row["id"] = str(values.get("data-event-id") or values.get("data-eventid") or "")
                self.row["timestamp"] = str(values.get("data-timestamp") or "")
        if self.row is not None:
            if tag == "td":
                self.cell = next((name for name in ("date", "time", "currency", "impact", "event", "forecast", "previous") if f"calendar__{name}" in classes), None)
            if self.cell == "impact" and values.get("title"):
                self.row["impact"] = str(values["title"])

    def handle_data(self, value: str):
        self.text.append(value)
        if self.row is not None and self.cell:
            self.row[self.cell] = self.row.get(self.cell, "") + " " + value

    def handle_endtag(self, tag: str):
        if tag == "td":
            self.cell = None
        elif tag == "tr":
            if self.row is not None:
                self.rows.append({key: " ".join(value.split()) for key, value in self.row.items()})
            self.row = None
            self.cell = None

    def events(self) -> list[dict[str, Any]]:
        if not self.is_calendar:
            raise ValueError("Forex Factory returned an invalid calendar page")
        zone_match = re.search(r"Calendar Time Zone:\s*([\w/+.-]+)\s*\(GMT\s*([+-]?\d+(?::\d{2}|\.\d+)?)\)", " ".join(self.text))
        if not zone_match:
            raise ValueError("Forex Factory calendar timezone could not be read")
        try:
            zone = ZoneInfo(zone_match[1])
        except (KeyError, ValueError):
            offset = zone_match[2]
            hours, _, minutes = offset.partition(":")
            zone = timezone(timedelta(hours=float(hours), minutes=(-1 if offset.startswith("-") else 1) * int(minutes or 0)))
        day, clock = self.week, "12:00am"
        result = []
        for row in self.rows:
            match = re.search(r"([A-Z][a-z]{2})\s*(\d{1,2})", row.get("date", ""))
            if match:
                month = datetime.strptime(match[1], "%b").month
                year = self.week.year + (1 if self.week.month == 12 and month == 1 else -1 if self.week.month == 1 and month == 12 else 0)
                day = date(year, month, int(match[2]))
                clock = "12:00am"
            if row.get("time"):
                clock = row["time"]
            title, country = row.get("event", ""), row.get("currency", "")
            if not title or not re.fullmatch(r"[A-Z]{3}", country):
                continue
            if row.get("timestamp", "").isdigit():
                when = datetime.fromtimestamp(int(row["timestamp"]), timezone.utc)
            else:
                match_time = re.search(r"(\d{1,2}):(\d{2})\s*(am|pm)", clock, re.I)
                hour = (int(match_time[1]) % 12 + (12 if match_time[3].lower() == "pm" else 0)) if match_time else 0
                minute = int(match_time[2]) if match_time else 0
                when = datetime(day.year, day.month, day.day, hour, minute, tzinfo=zone)
            impact = row.get("impact", "").lower()
            impact = "Holiday" if "holiday" in title.lower() or "non-economic" in impact else "High" if "high" in impact else "Medium" if "med" in impact else "Low"
            result.append({"title": title, "country": country, "date": when.isoformat(), "impact": impact,
                           "forecast": row.get("forecast", ""), "previous": row.get("previous", ""),
                           "url": f"https://www.forexfactory.com/calendar?day={day.strftime('%b').lower()}{day.day}.{day.year}#{row.get('id', '')}"})
        return result


class WeekUnavailable(ValueError):
    """A source week that could not be loaded, with a machine-readable reason."""

    def __init__(self, reason: UnavailableReason, detail: str):
        super().__init__(detail)
        self.reason = reason


class FeedRateLimited(Exception):
    def __init__(self, retry_after: float | None):
        super().__init__("Forex Factory feed is rate limited (HTTP 429).")
        self.retry_after = retry_after


def retry_after_seconds(value: Any, now: float | None = None) -> float | None:
    """Read Retry-After as delta seconds or an HTTP date."""
    text = str(value or "").strip()
    if not text:
        return None
    if text.isdigit():
        return float(int(text))
    try:
        when = parsedate_to_datetime(text)
    except (TypeError, ValueError, IndexError):
        return None
    if when.tzinfo is None:
        when = when.replace(tzinfo=timezone.utc)
    return max(0.0, when.timestamp() - (time.time() if now is None else now))


def _header(error: HTTPError, name: str) -> Any:
    headers = getattr(error, "headers", None)
    return headers.get(name) if headers is not None else None


def _download_feed() -> list[dict[str, Any]]:
    # A 429 applies to the whole host, so the XML feed is only tried for other
    # failures; one rate-limited request never turns into two.
    try:
        with urlopen(Request(FEED_URL, headers=_FEED_HEADERS), timeout=12) as response:
            events = json.loads(response.read().decode("utf-8"))
    except HTTPError as error:
        if error.code == 429:
            raise FeedRateLimited(
                retry_after_seconds(_header(error, "Retry-After"))
            ) from error
        logger.info(
            "Forex Factory JSON feed returned HTTP %s; trying XML once", error.code
        )
    except Exception as error:
        logger.info("Forex Factory JSON feed unavailable; trying XML once: %s", error)
    else:
        if not isinstance(events, list):
            raise ValueError("Forex Factory returned an invalid calendar format")
        return events
    try:
        with urlopen(
            Request(XML_FEED_URL, headers=_FEED_HEADERS), timeout=12
        ) as response:
            root = ET.fromstring(response.read())
    except HTTPError as error:
        if error.code == 429:
            raise FeedRateLimited(
                retry_after_seconds(_header(error, "Retry-After"))
            ) from error
        raise
    events = []
    for event in root.findall("./event"):
        values = {child.tag: (child.text or "").strip() for child in event}
        events.append(
            {
                "title": values.get("title", ""),
                "country": values.get("country", ""),
                "date": f"{values.get('date', '')} {values.get('time', '')}".strip(),
                "impact": values.get("impact", ""),
                "forecast": values.get("forecast", ""),
                "previous": values.get("previous", ""),
                "url": values.get("url", ""),
            }
        )
    return events


def _group_by_week(feed: list[dict[str, Any]]) -> dict[date, list[dict[str, Any]]]:
    weeks: dict[date, list[dict[str, Any]]] = {}
    for event in feed:
        when = feed_datetime(event.get("date")) if isinstance(event, dict) else None
        if when:
            week = calendar_week(when.astimezone(SOURCE_ZONE).date())
            weeks.setdefault(week, []).append({**event, "date": when.isoformat()})
    return weeks


def _archive_feed(feed: list[dict[str, Any]], current_week: date) -> None:
    try:
        for week, events in _group_by_week(feed).items():
            archive.store_week(week, events, current_week)
    except Exception as error:  # the archive is best effort
        logger.warning("Could not archive the Forex Factory feed: %s", error)


def current_feed() -> list[dict[str, Any]]:
    """Current-week feed: cached, rate-limit aware, falling back to the last good copy.

    Concurrent callers share one download through the lock. Fresh data is reused
    for FEED_FRESH_SECONDS; after a failure the last same-week feed (memory, then
    archive) is served until the back-off expires.
    """
    global _feed_cache, _feed_retry_at, _feed_rate_limits, _feed_error
    week = current_calendar_week()
    with _feed_lock:
        now = time.time()
        cached = _feed_cache[2] if _feed_cache and _feed_cache[1] == week else None
        if cached is not None and now - _feed_cache[0] < FEED_FRESH_SECONDS:
            return cached
        if now >= _feed_retry_at:
            try:
                events = _download_feed()
            except FeedRateLimited as error:
                _feed_rate_limits += 1
                delay = FEED_RATE_LIMIT_BACKOFF_SECONDS * 2 ** min(
                    _feed_rate_limits - 1, 4
                )
                delay = min(max(delay, error.retry_after or 0), MAX_BACKOFF_SECONDS)
                _feed_retry_at = now + delay
                _feed_error = "Forex Factory feed is rate limited; try again later."
                logger.warning(
                    "Forex Factory feed rate limited; retrying in %.0f s", delay
                )
            except Exception as error:
                _feed_retry_at = now + FEED_FAILURE_BACKOFF_SECONDS
                _feed_error = "Forex Factory calendar is unavailable"
                logger.warning("Forex Factory calendar fetch failed: %s", error)
            else:
                _feed_rate_limits = 0
                _feed_retry_at = 0.0
                _feed_error = ""
                _feed_cache = (now, week, events)
                _archive_feed(events, week)
                return events
        if cached is not None:
            return cached
        archived = archive.read_week(week)
        if archived:
            return archived
        raise HTTPException(502, _feed_error or "Forex Factory calendar is unavailable")


def _calendar_host_blocked() -> str | None:
    """Detect networks that sinkhole the calendar host before connecting locally."""
    try:
        addresses = {info[4][0] for info in socket.getaddrinfo(CALENDAR_HOST, 443)}
    except (OSError, UnicodeError):
        return "its address could not be resolved"
    try:
        local = [
            ipaddress.ip_address(str(address).split("%")[0]) for address in addresses
        ]
    except ValueError:
        return None
    if local and all(
        address.is_loopback or address.is_unspecified for address in local
    ):
        return "it resolves to this computer"
    return None


def _fetch_week(week: date) -> list[dict[str, Any]]:
    blocked = _calendar_host_blocked()
    if blocked:
        raise WeekUnavailable(
            "unreachable",
            f"{CALENDAR_HOST} is unreachable from this network ({blocked}).",
        )
    slug = f"{week.strftime('%b').lower()}{week.day}.{week.year}"
    request = Request(
        f"https://www.forexfactory.com/calendar?week={slug}",
        headers={
            "Accept": "text/html",
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36",
        },
    )
    with urlopen(request, timeout=12) as response:
        parser = CalendarParser(week)
        parser.feed(response.read().decode("utf-8"))
    return parser.events()


def classify_failure(error: BaseException) -> UnavailableReason:
    if isinstance(error, WeekUnavailable):
        return error.reason
    if isinstance(error, HTTPError):
        return "http"
    # URLError covers DNS failures; OSError covers refused/reset connections, TLS
    # errors and socket timeouts; http.client errors are interrupted responses.
    if isinstance(error, (URLError, OSError, TimeoutError, http.client.HTTPException)):
        return "unreachable"
    return "invalid"


def _failure_detail(week: date, reason: UnavailableReason, error: BaseException) -> str:
    if reason == "unreachable":
        return (
            "Forex Factory is unreachable from this network; only archived and "
            "current-week events are available."
        )
    if reason == "http":
        code = getattr(error, "code", "?")
        return f"Forex Factory did not allow loading week {week.isoformat()} (HTTP {code})."
    return f"Forex Factory returned an unreadable calendar for week {week.isoformat()}."


def _cached_week(week: date) -> list[dict[str, Any]]:
    # Coalesce requests from panels/users and bound memory. Failed weeks are
    # backed off by failure kind, never stored as a successful empty calendar.
    global _host_unreachable
    with _lock:
        now = time.time()
        if week in _weeks and _weeks[week][0] > now:
            _weeks.move_to_end(week)
            return _weeks[week][1]
        if week in _failures and _failures[week][0] > now:
            _, reason, detail = _failures[week]
            raise WeekUnavailable(reason, detail)  # type: ignore[arg-type]
        if _host_unreachable and _host_unreachable[0] > now:
            raise WeekUnavailable("unreachable", _host_unreachable[1])
        try:
            events = _fetch_week(week)
        except Exception as error:
            reason = classify_failure(error)
            detail = _failure_detail(week, reason, error)
            delay = float(WEEK_BACKOFF_SECONDS[reason])
            if isinstance(error, HTTPError) and error.code == 429:
                retry_after = retry_after_seconds(_header(error, "Retry-After"))
                delay = min(max(delay, retry_after or 5 * 60), MAX_BACKOFF_SECONDS)
            logger.warning("%s %s", detail, error)
            _failures[week] = (now + delay, reason, detail)
            if reason == "unreachable":
                # A blocked network affects every week; do not retry each one.
                _host_unreachable = (now + delay, detail)
            for key, value in list(_failures.items()):
                if value[0] <= now:
                    _failures.pop(key)
            raise WeekUnavailable(reason, detail) from error
        _failures.pop(week, None)
        _host_unreachable = None
        _weeks[week] = (now + 5 * 60, events)
        while len(_weeks) > 64:
            _weeks.popitem(last=False)
        return events


def _week_overlaps(week: date, from_ms: int, to_ms: int) -> bool:
    start = datetime(week.year, week.month, week.day, tzinfo=SOURCE_ZONE)
    end = start + timedelta(days=7)
    return start.timestamp() * 1000 < to_ms and end.timestamp() * 1000 > from_ms


def calendar_range(
    from_ms: int, to_ms: int, current_feed: Callable[[], list[dict[str, Any]]]
) -> dict[str, Any]:
    """Load source weeks: current feed, then the archive, then forexfactory.com.

    Returns {events, warning?, unavailableWeeks?}. Future weeks that are not
    published are a note, not an error; HTTP 502 only when nothing could load.
    """
    try:
        start, end = datetime.fromtimestamp(
            from_ms / 1000, timezone.utc
        ), datetime.fromtimestamp((to_ms - 1) / 1000, timezone.utc)
    except (ValueError, OverflowError, OSError) as error:
        raise HTTPException(400, "Invalid news date range.") from error
    if start > end or end - start > timedelta(days=93):
        raise HTTPException(
            400,
            "Choose a news date range of up to 93 days, with the end after the start.",
        )
    weeks: set[date] = set()
    for zone in (SOURCE_ZONE, timezone.utc):
        week = calendar_week(start.astimezone(zone).date())
        last = calendar_week(end.astimezone(zone).date())
        while week <= last:
            weeks.add(week)
            week += timedelta(days=7)
    this_week = current_calendar_week()
    feed_weeks: dict[date, list[dict[str, Any]]] = {}
    if this_week in weeks:
        try:
            feed = current_feed()
            feed_weeks = _group_by_week(feed)
            if not feed:
                feed_weeks[this_week] = []
        except Exception as error:
            logger.info(
                "Current news feed unavailable; trying archived and requested calendar weeks: %s",
                error,
            )
    events: list[dict[str, Any]] = []
    unavailable: list[dict[str, str]] = []
    details: list[str] = []
    loaded = 0
    for week in sorted(weeks):
        if week in feed_weeks:
            events.extend(feed_weeks[week])
            loaded += 1
            continue
        archived = archive.read_week(week)
        if archived is not None:
            events.extend(archived)
            loaded += 1
            continue
        try:
            events.extend(_cached_week(week))
            loaded += 1
        except ValueError as error:
            if not _week_overlaps(week, from_ms, to_ms):
                continue  # a UTC-only neighbour week that cannot contain range events
            reason = "future" if week > this_week else classify_failure(error)
            unavailable.append({"week": week.isoformat(), "reason": reason})
            if reason != "future" and str(error) not in details:
                details.append(str(error))
    if not loaded and not any(item["reason"] == "future" for item in unavailable):
        raise HTTPException(
            502, " ".join(details) or "Forex Factory calendar is unavailable"
        )
    unique = {}
    for event in events:
        when = feed_datetime(event.get("date"))
        if when and from_ms <= when.timestamp() * 1000 < to_ms:
            unique[(when.timestamp(), event.get("country"), event.get("title"))] = event
    result: dict[str, Any] = {
        "events": sorted(
            unique.values(), key=lambda event: feed_datetime(event["date"]).timestamp()
        )
    }
    if unavailable:
        result["unavailableWeeks"] = unavailable
    if details:
        result["warning"] = "Some dates could not be loaded. " + " ".join(details)
    return result
