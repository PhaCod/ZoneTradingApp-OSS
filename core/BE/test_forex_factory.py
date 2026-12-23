import io
import json
import os
import ssl
import tempfile
import threading
import unittest
from datetime import date, datetime, timezone
from unittest.mock import Mock, patch
from urllib.error import HTTPError, URLError

from fastapi import HTTPException
from BE import forex_factory as news
from BE import forex_factory_archive as archive


def ms(value):
    return int(datetime.fromisoformat(value).replace(tzinfo=timezone.utc).timestamp() * 1000)


def release(title, when):
    return {"title": title, "country": "USD", "date": datetime.fromisoformat(when).isoformat(), "impact": "High"}


HTML = """<table class="calendar__table">
<tr class="calendar__row" data-event-id="first"><td class="calendar__date">Mon <span>Nov 16</span></td>
<td class="calendar__time">8:30am</td><td class="calendar__currency">USD</td><td class="calendar__impact"><span title="High Impact Expected"></span></td>
<td class="calendar__event"><span>Retail &amp; Sales</span></td><td class="calendar__forecast">1.0%</td><td class="calendar__previous">0.5%</td></tr>
<tr class="calendar__row" data-eventid="second"><td class="calendar__date"></td><td class="calendar__time"></td><td class="calendar__currency">CAD</td>
<td class="calendar__impact"><span title="Med Impact Expected"></span></td><td class="calendar__event">CPI</td></tr>
<tr class="calendar__row"><td class="calendar__date">Tue Nov 17</td><td class="calendar__time">All Day</td><td class="calendar__currency">JPY</td>
<td class="calendar__impact"><span title="Non-Economic"></span></td><td class="calendar__event">Bank Holiday</td></tr></table>
<footer>Calendar Time Zone: <a>America/New_York (GMT -5)</a></footer>"""


def reset_feed_state():
    news._feed_cache = None
    news._feed_retry_at = 0.0
    news._feed_rate_limits = 0
    news._feed_error = ""
    news._host_unreachable = None


class ForexFactoryCalendarTests(unittest.TestCase):
    def setUp(self):
        news._weeks.clear()
        news._failures.clear()
        reset_feed_state()
        # Never write the real runtime archive from tests.
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.archive_dir = directory.name
        environment = patch.dict(os.environ, {archive.ARCHIVE_ENV: directory.name})
        environment.start()
        self.addCleanup(environment.stop)

    def test_reads_calendar_dates_timezone_impact_and_inherited_times(self):
        parser = news.CalendarParser(date(2026, 11, 15))
        parser.feed(HTML)
        events = parser.events()
        self.assertEqual([event["title"] for event in events], ["Retail & Sales", "CPI", "Bank Holiday"])
        self.assertEqual([event["impact"] for event in events], ["High", "Medium", "Holiday"])
        self.assertEqual(events[0]["date"], "2026-11-16T08:30:00-05:00")
        self.assertEqual(events[1]["date"], events[0]["date"])
        self.assertEqual(events[2]["date"], "2026-11-17T00:00:00-05:00")
        self.assertEqual(events[0]["forecast"], "1.0%")

    def test_invalid_or_challenge_pages_are_not_successful_empty_calendars(self):
        parser = news.CalendarParser(date(2026, 11, 15))
        parser.feed("<html>Access denied</html>")
        with self.assertRaises(ValueError):
            parser.events()

    def test_leap_days_and_new_year_keep_the_requested_calendar_year(self):
        for week, source_day, expected in [(date(2028, 2, 27), "Tue Feb 29", "2028-02-29"), (date(2026, 12, 27), "Fri Jan 1", "2027-01-01")]:
            parser = news.CalendarParser(week)
            parser.feed(HTML.replace("Mon <span>Nov 16</span>", source_day).replace("Tue Nov 17", source_day))
            self.assertTrue(parser.events()[0]["date"].startswith(expected))

    @patch.object(news, "current_calendar_week", return_value=date(2026, 11, 8))
    @patch.object(news, "_fetch_week")
    def test_a_future_range_fetches_that_week_and_reuses_its_cache(self, fetch, _week):
        fetch.return_value = [release("New week", "2026-11-17T13:30:00Z")]
        current = Mock(side_effect=AssertionError("Do not load current-week data for a future range"))
        result = news.calendar_range(ms("2026-11-16"), ms("2026-11-21"), current)
        self.assertEqual([event["title"] for event in result["events"]], ["New week"])
        news.calendar_range(ms("2026-11-17"), ms("2026-11-19"), current)
        fetch.assert_called_once_with(date(2026, 11, 15))

    @patch.object(news, "current_calendar_week", return_value=date(2026, 11, 8))
    @patch.object(news, "_fetch_week")
    def test_range_crossing_weeks_combines_feed_and_requested_weeks(self, fetch, _week):
        first = release("Existing week", "2026-11-13T12:00:00Z")
        second = release("Next week", "2026-11-17T12:00:00Z")
        fetch.return_value = [second, release("Outside range", "2026-11-20T12:00:00Z")]
        result = news.calendar_range(ms("2026-11-12"), ms("2026-11-19"), lambda: [first])
        self.assertEqual(result["events"], [first, second])
        self.assertNotIn("warning", result)
        fetch.assert_called_once_with(date(2026, 11, 15))

    @patch.object(news, "current_calendar_week", return_value=date(2026, 11, 15))
    @patch.object(news, "_fetch_week", side_effect=HTTPError("url", 403, "Forbidden", {}, None))
    def test_blocked_weeks_keep_partial_data_with_an_explicit_warning(self, fetch, _week):
        event = release("Existing week", "2026-11-17T12:00:00Z")
        result = news.calendar_range(ms("2026-11-12"), ms("2026-11-19"), lambda: [event])
        self.assertEqual(result["events"], [event])
        self.assertIn("HTTP 403", result["warning"])
        self.assertEqual(result["unavailableWeeks"], [{"week": "2026-11-08", "reason": "http"}])
        with self.assertRaises(HTTPException) as error:
            news.calendar_range(ms("2026-11-09"), ms("2026-11-13"), Mock())
        self.assertEqual(error.exception.status_code, 502)
        fetch.assert_called_once()  # back off failures instead of retrying every filter edit
        self.assertNotIn(date(2026, 11, 8), news._weeks)

    @patch.object(news, "current_calendar_week", return_value=date(2026, 11, 8))
    @patch.object(news, "_fetch_week")
    def test_range_boundaries_are_exclusive_and_use_actual_instants(self, fetch, _week):
        fetch.return_value = [release("Before", "2026-11-15T16:59:00Z"), release("Start", "2026-11-15T17:00:00Z"), release("End", "2026-11-16T17:00:00Z")]
        result = news.calendar_range(ms("2026-11-15T17:00:00"), ms("2026-11-16T17:00:00"), Mock())
        self.assertEqual([event["title"] for event in result["events"]], ["Start"])

    def test_invalid_ranges_do_not_fetch(self):
        with patch.object(news, "_fetch_week") as fetch:
            for start, end in [(1000, 1000), (2000, 1000), (0, ms("2026-11-08")), (10 ** 30, 10 ** 31)]:
                with self.assertRaises(HTTPException):
                    news.calendar_range(start, end, Mock())
            fetch.assert_not_called()

    @patch.object(news, "_calendar_host_blocked", return_value=None)
    @patch.object(news, "urlopen", return_value=io.BytesIO(HTML.encode()))
    def test_requests_a_published_date_url_not_a_nonexistent_nextweek_feed(self, fetch, _blocked):
        result = news._fetch_week(date(2026, 11, 15))
        self.assertEqual(len(result), 3)
        self.assertEqual(fetch.call_args.args[0].full_url, "https://www.forexfactory.com/calendar?week=nov15.2026")

    def test_route_passes_range_parameters_and_preserves_legacy_feed(self):
        from BE import app as bridge
        with patch.object(bridge, "_forex_factory_current_feed", return_value=[]) as current, patch.object(bridge, "calendar_range", return_value={"events": []}) as calendar:
            self.assertEqual(bridge.forex_factory_calendar(), [])
            self.assertEqual(bridge.forex_factory_calendar(1000, 2000), {"events": []})
            calendar.assert_called_once_with(1000, 2000, current)
            with self.assertRaises(HTTPException) as error:
                bridge.forex_factory_calendar(1000)
            self.assertEqual(error.exception.status_code, 400)

    def test_current_feed_cache_expires_immediately_when_the_source_week_changes(self):
        with patch.object(news, "current_calendar_week", side_effect=[date(2026, 11, 8), date(2026, 11, 15)]),                 patch.object(news, "urlopen", side_effect=[io.BytesIO(b'[{"title":"Old week"}]'), io.BytesIO(b'[{"title":"New week"}]')]) as fetch:
            self.assertEqual(news.current_feed()[0]["title"], "Old week")
            self.assertEqual(news.current_feed()[0]["title"], "New week")
            self.assertEqual(fetch.call_count, 2)



FEED_WEEK = date(2026, 11, 29)
FEED = [
    {
        "title": "Non-Farm Employment Change",
        "country": "USD",
        "date": "2026-12-04T08:30:00-05:00",
        "impact": "High",
        "forecast": "150K",
        "previous": "120K",
    }
]


def feed_bytes(events=FEED):
    return io.BytesIO(json.dumps(events).encode())


def too_many_requests(retry_after="900"):
    headers = {"Retry-After": retry_after} if retry_after is not None else {}
    return HTTPError("url", 429, "Too Many Requests", headers, None)


class Clock:
    def __init__(self, now=1_000_000.0):
        self.now = now

    def __call__(self):
        return self.now


class ForexFactorySourceTests(unittest.TestCase):
    def setUp(self):
        news._weeks.clear()
        news._failures.clear()
        reset_feed_state()
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.archive_dir = directory.name
        for patcher in (
            patch.dict(os.environ, {archive.ARCHIVE_ENV: directory.name}),
            patch.object(news, "current_calendar_week", return_value=FEED_WEEK),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.clock = Clock()
        clock = patch.object(news.time, "time", self.clock)
        clock.start()
        self.addCleanup(clock.stop)

    def test_retry_after_accepts_seconds_and_http_dates(self):
        self.assertEqual(news.retry_after_seconds("120"), 120)
        self.assertIsNone(news.retry_after_seconds(""))
        self.assertIsNone(news.retry_after_seconds("soon"))
        later = news.retry_after_seconds(
            "Fri, 04 Dec 2026 10:10:00 GMT",
            datetime(2026, 12, 4, 10, 0, tzinfo=timezone.utc).timestamp(),
        )
        self.assertEqual(later, 600)

    def test_current_feed_stays_fresh_for_at_least_ten_minutes(self):
        with patch.object(
            news, "urlopen", side_effect=[feed_bytes(), feed_bytes()]
        ) as fetch:
            self.assertEqual(news.current_feed(), FEED)
            self.clock.now += 10 * 60
            self.assertEqual(news.current_feed(), FEED)
            self.assertEqual(fetch.call_count, 1)
            self.clock.now += news.FEED_FRESH_SECONDS
            news.current_feed()
            self.assertEqual(fetch.call_count, 2)

    def test_rate_limit_respects_retry_after_without_trying_xml(self):
        with patch.object(
            news, "urlopen", side_effect=too_many_requests("3600")
        ) as fetch:
            with self.assertRaises(HTTPException) as error:
                news.current_feed()
            self.assertEqual(error.exception.status_code, 502)
            self.assertEqual(fetch.call_count, 1)  # no immediate XML request
            self.clock.now += 59 * 60
            with self.assertRaises(HTTPException):
                news.current_feed()
            self.assertEqual(fetch.call_count, 1)
        self.clock.now += 2 * 60
        with patch.object(news, "urlopen", return_value=feed_bytes()) as fetch:
            self.assertEqual(news.current_feed(), FEED)
            fetch.assert_called_once()

    def test_rate_limit_backs_off_even_without_retry_after(self):
        with patch.object(
            news, "urlopen", side_effect=too_many_requests(None)
        ) as fetch:
            with self.assertRaises(HTTPException):
                news.current_feed()
            self.clock.now += news.FEED_RATE_LIMIT_BACKOFF_SECONDS - 1
            with self.assertRaises(HTTPException):
                news.current_feed()
            self.assertEqual(fetch.call_count, 1)

    def test_failed_refresh_serves_the_last_good_same_week_feed(self):
        with patch.object(news, "urlopen", return_value=feed_bytes()):
            news.current_feed()
        self.clock.now += news.FEED_FRESH_SECONDS + 1
        with patch.object(news, "urlopen", side_effect=too_many_requests()) as fetch:
            self.assertEqual(news.current_feed(), FEED)
            self.assertEqual(news.current_feed(), FEED)
            fetch.assert_called_once()

    def test_other_feed_failures_try_xml_once(self):
        xml = (
            b"<weeklyevents><event><title>CPI</title><country>USD</country>"
            b"<date>12-02-2026</date><time>8:30am</time><impact>High</impact>"
            b"</event></weeklyevents>"
        )
        failure = HTTPError("url", 503, "Unavailable", {}, None)
        with patch.object(
            news, "urlopen", side_effect=[failure, io.BytesIO(xml)]
        ) as fetch:
            self.assertEqual(news.current_feed()[0]["date"], "12-02-2026 8:30am")
            self.assertEqual(fetch.call_count, 2)

    def test_failed_feed_after_restart_uses_the_archived_current_week(self):
        archive.store_week(FEED_WEEK, FEED, FEED_WEEK)
        with patch.object(
            news, "urlopen", side_effect=URLError(ConnectionResetError())
        ):
            self.assertEqual(news.current_feed()[0]["title"], FEED[0]["title"])

    def test_concurrent_requests_share_one_download(self):
        started, release_download = threading.Event(), threading.Event()

        def slow_download(*_args, **_kwargs):
            started.set()
            release_download.wait(5)
            return feed_bytes()

        results = []
        with patch.object(news, "urlopen", side_effect=slow_download) as fetch:
            threads = [
                threading.Thread(target=lambda: results.append(news.current_feed()))
                for _ in range(4)
            ]
            for thread in threads:
                thread.start()
            started.wait(5)
            release_download.set()
            for thread in threads:
                thread.join(5)
            self.assertEqual(fetch.call_count, 1)
        self.assertEqual(results, [FEED] * 4)

    def test_successful_feed_is_archived_and_serves_the_week_once_it_is_past(self):
        with patch.object(news, "urlopen", return_value=feed_bytes()):
            news.current_feed()
        files = os.listdir(self.archive_dir)
        self.assertEqual(files, ["2026-11-29.json"])
        with open(os.path.join(self.archive_dir, files[0]), encoding="utf-8") as file:
            stored = json.load(file)
        self.assertEqual(stored["week"], "2026-11-29")
        self.assertEqual(stored["events"][0]["forecast"], "150K")
        with patch.object(
            news, "current_calendar_week", return_value=date(2026, 12, 6)
        ), patch.object(news, "_fetch_week") as scrape:
            result = news.calendar_range(ms("2026-12-01"), ms("2026-12-05"), Mock())
        scrape.assert_not_called()
        self.assertEqual(
            [event["title"] for event in result["events"]], [FEED[0]["title"]]
        )
        self.assertNotIn("unavailableWeeks", result)

    def test_archive_merge_keeps_newer_actual_values_and_fills_missing_ones(self):
        first = [{**FEED[0], "actual": "140K"}]
        archive.store_week(FEED_WEEK, first, FEED_WEEK)
        archive.store_week(FEED_WEEK, FEED, FEED_WEEK)
        self.assertEqual(archive.read_week(FEED_WEEK)[0]["actual"], "140K")
        archive.store_week(FEED_WEEK, [{**FEED[0], "actual": "155K"}], FEED_WEEK)
        self.assertEqual(archive.read_week(FEED_WEEK)[0]["actual"], "155K")
        archive.store_week(FEED_WEEK, [], FEED_WEEK)
        self.assertEqual(len(archive.read_week(FEED_WEEK)), 1)

    def test_archive_only_keeps_public_fields_and_about_two_years(self):
        archive.store_week(
            FEED_WEEK, [{**FEED[0], "token": "secret", "owner": "user"}], FEED_WEEK
        )
        self.assertNotIn("token", archive.read_week(FEED_WEEK)[0])
        archive.store_week(date(2020, 1, 5), FEED, FEED_WEEK)  # too old: never written
        self.assertFalse(
            os.path.exists(os.path.join(self.archive_dir, "2020-01-05.json"))
        )
        for name in ("2023-01-01.json", "notes.txt"):
            with open(
                os.path.join(self.archive_dir, name), "w", encoding="utf-8"
            ) as file:
                file.write("{}")
        later = date.fromordinal(FEED_WEEK.toordinal() + 7 * 110)
        archive.store_week(later, FEED, later)
        names = sorted(os.listdir(self.archive_dir))
        self.assertNotIn("2023-01-01.json", names)
        self.assertNotIn("2026-11-29.json", names)  # older than the retention window
        self.assertIn(f"{later.isoformat()}.json", names)

    def test_archive_count_is_bounded(self):
        for offset in range(1, 400):  # unexpected daily files inside the window
            day = date.fromordinal(FEED_WEEK.toordinal() - offset)
            with open(
                os.path.join(self.archive_dir, f"{day.isoformat()}.json"), "w"
            ) as file:
                file.write("{}")
        archive.store_week(FEED_WEEK, FEED, FEED_WEEK)
        files = [
            name for name in os.listdir(self.archive_dir) if name.endswith(".json")
        ]
        self.assertLessEqual(len(files), archive.RETENTION_WEEKS + 1)

    def test_failures_are_classified(self):
        self.assertEqual(
            news.classify_failure(HTTPError("u", 403, "", {}, None)), "http"
        )
        for error in (
            URLError(ConnectionRefusedError()),
            ConnectionResetError(),
            ssl.SSLError("handshake"),
            TimeoutError(),
        ):
            self.assertEqual(news.classify_failure(error), "unreachable")
        self.assertEqual(news.classify_failure(ValueError("bad page")), "invalid")

    def test_loopback_dns_is_unreachable_without_connecting(self):
        addresses = [
            (None, None, None, "", ("127.0.0.1", 443)),
            (None, None, None, "", ("::1", 443, 0, 0)),
        ]
        with patch.object(
            news.socket, "getaddrinfo", return_value=addresses
        ), patch.object(news, "urlopen") as fetch:
            with self.assertRaises(news.WeekUnavailable) as error:
                news._fetch_week(date(2026, 11, 22))
        self.assertEqual(error.exception.reason, "unreachable")
        fetch.assert_not_called()

    def test_unreachable_network_backs_off_every_week_for_longer(self):
        with patch.object(
            news, "_fetch_week", side_effect=URLError(ConnectionResetError())
        ) as scrape:
            result = news.calendar_range(
                ms("2026-11-16"), ms("2026-12-05"), lambda: FEED
            )
            self.assertEqual(scrape.call_count, 1)  # one blocked week stops the others
            self.assertEqual(
                result["unavailableWeeks"],
                [
                    {"week": "2026-11-15", "reason": "unreachable"},
                    {"week": "2026-11-22", "reason": "unreachable"},
                ],
            )
            self.assertIn("unreachable from this network", result["warning"])
            self.assertEqual(len(result["events"]), 1)
            self.clock.now += 9 * 60
            with self.assertRaises(HTTPException) as error:
                news.calendar_range(ms("2026-11-16"), ms("2026-11-20"), Mock())
            self.assertEqual(error.exception.status_code, 502)
            self.assertEqual(scrape.call_count, 1)
        self.assertGreaterEqual(news.WEEK_BACKOFF_SECONDS["unreachable"], 10 * 60)

    def test_next_week_that_is_not_published_is_a_note_not_an_error(self):
        with patch.object(
            news, "_fetch_week", side_effect=URLError(ConnectionResetError())
        ):
            # Friday Dec 4 in Vietnam through the following week.
            result = news.calendar_range(
                ms("2026-12-03T17:00:00"), ms("2026-12-11T17:00:00"), lambda: FEED
            )
            self.assertEqual(
                [event["title"] for event in result["events"]], [FEED[0]["title"]]
            )
            self.assertEqual(
                result["unavailableWeeks"], [{"week": "2026-12-06", "reason": "future"}]
            )
            self.assertNotIn("warning", result)
            only_future = news.calendar_range(
                ms("2026-12-07"), ms("2026-12-09"), Mock()
            )
        self.assertEqual(
            only_future,
            {
                "events": [],
                "unavailableWeeks": [{"week": "2026-12-06", "reason": "future"}],
            },
        )

    def test_current_and_future_unavailable_returns_notes_instead_of_502(self):
        def failed_feed():
            raise HTTPException(502, "Forex Factory calendar is unavailable")

        with patch.object(
            news, "_fetch_week", side_effect=URLError(ConnectionResetError())
        ):
            result = news.calendar_range(
                ms("2026-12-03T17:00:00"), ms("2026-12-11T17:00:00"), failed_feed
            )
        self.assertEqual(result["events"], [])
        self.assertEqual(
            [item["reason"] for item in result["unavailableWeeks"]],
            ["unreachable", "future"],
        )


if __name__ == "__main__":
    unittest.main()
