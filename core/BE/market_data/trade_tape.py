"""Recorded footprint volume from real exchange trades (Binance aggTrade streams).

Binance REST cannot replay order flow at chart scale (XAUUSDT prints roughly
1000 aggregated trades every 25 seconds), so footprint history exists only for
periods this server recorded. While a chart asks for a symbol's footprint (and
always for pinned symbols), one WebSocket per provider receives every
aggregated trade. Buyer-maker trades are sell aggression, the others buy
aggression: the exchange's own flag, never a tick-rule guess.

Trades are summed per second and exact price into a separate SQLite database
with bounded retention, keyed by provider and symbol. Coverage intervals record
when the stream was actually connected, so a window the server did not watch is
reported as unrecorded instead of as an empty profile. Short reconnect gaps are
filled by trade id from REST, within a small request-weight budget; a gap that
cannot be filled stays a coverage hole.
"""

from __future__ import annotations

import json
import logging
import math
import os
import sqlite3
import threading
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Callable, Iterable

logger = logging.getLogger("MT5_Bridge")

RETENTION_ENV = "ZONETRADING_TRADE_RETENTION_DAYS"
DATABASE_ENV = "ZONETRADING_TRADE_DB"
PINNED_ENV = "ZONETRADING_TRADE_PINNED"
DEFAULT_PINNED = "binance-futures:XAUUSDT"
DEFAULT_RETENTION_DAYS = 3.0
INTEREST_SECONDS = 6 * 3600.0
MAX_SYMBOLS = 12
BACKFILL_MS = 5 * 60_000
GAP_FILL_MAX_MS = 30 * 60_000
MAX_FILL_PAGES = 15
FLUSH_SECONDS = 1.0
RECONNECT_SECONDS = (2, 5, 15, 30, 60)


def retention_days() -> float:
    try:
        value = float(os.getenv(RETENTION_ENV, DEFAULT_RETENTION_DAYS))
    except ValueError:
        return DEFAULT_RETENTION_DAYS
    return min(30.0, max(0.05, value)) if math.isfinite(value) else DEFAULT_RETENTION_DAYS


def default_database() -> Path:
    configured = os.getenv(DATABASE_ENV)
    if configured:
        return Path(configured)
    users = os.getenv("OPENCHARTS_USERS_DB")
    folder = Path(users).parent if users else Path(__file__).resolve().parent.parent
    return folder / "zonetrading-trades.sqlite3"


def pinned_symbols() -> list[tuple[str, str]]:
    raw = os.getenv(PINNED_ENV, DEFAULT_PINNED)
    result = []
    for item in raw.split(","):
        source, _, code = item.strip().partition(":")
        if source and code:
            result.append((source.lower(), code.upper()))
    return result


class TradeTapeStore:
    def __init__(self, path: Path | str):
        self.path = str(path)
        self._lock = threading.RLock()
        self._db: sqlite3.Connection | None = None
        self._closed = False
        with self._connect() as db:
            db.executescript(
                """
                CREATE TABLE IF NOT EXISTS trades (
                    source TEXT NOT NULL, symbol TEXT NOT NULL, second INTEGER NOT NULL,
                    price REAL NOT NULL, buy REAL NOT NULL, sell REAL NOT NULL,
                    trades INTEGER NOT NULL,
                    PRIMARY KEY (source, symbol, second, price)
                ) WITHOUT ROWID;
                CREATE INDEX IF NOT EXISTS idx_trades_second
                    ON trades (second);
                CREATE TABLE IF NOT EXISTS coverage (
                    source TEXT NOT NULL, symbol TEXT NOT NULL,
                    start_ms INTEGER NOT NULL, end_ms INTEGER NOT NULL,
                    last_id INTEGER NOT NULL,
                    PRIMARY KEY (source, symbol, start_ms)
                ) WITHOUT ROWID;
                CREATE INDEX IF NOT EXISTS idx_coverage_end_ms
                    ON coverage (end_ms);
                """
            )

    @contextmanager
    def _connect(self):
        with self._lock:
            if self._closed:
                raise sqlite3.ProgrammingError("Cannot operate on a closed TradeTapeStore.")
            if self._db is None:
                Path(self.path).parent.mkdir(parents=True, exist_ok=True)
                self._db = sqlite3.connect(self.path, check_same_thread=False)
                self._db.execute("PRAGMA journal_mode=WAL")
                self._db.execute("PRAGMA synchronous=NORMAL")
                self._db.execute("PRAGMA busy_timeout=5000")
            try:
                yield self._db
                self._db.commit()
            except Exception:
                if self._db is not None and not self._closed:
                    try:
                        self._db.rollback()
                    except sqlite3.Error:
                        pass
                raise

    def close(self) -> None:
        with self._lock:
            self._closed = True
            if self._db is not None:
                try:
                    self._db.close()
                finally:
                    self._db = None

    def write(
        self,
        source: str,
        symbol: str,
        trades: Iterable[tuple[int, float, float, bool]],
        coverage: tuple[int, int, int] | None,
    ) -> None:
        """``trades`` are ``(time_ms, price, qty, buyer_is_maker)``;
        ``coverage`` is ``(start_ms, end_ms, last_id)`` of the open interval."""

        cells: dict[tuple[int, float], list[float]] = {}
        for stamp, price, qty, maker in trades:
            cell = cells.setdefault((stamp // 1000, price), [0.0, 0.0, 0])
            cell[1 if maker else 0] += qty
            cell[2] += 1
        with self._connect() as db:
            if cells:
                db.executemany(
                    """INSERT INTO trades VALUES (?,?,?,?,?,?,?)
                    ON CONFLICT(source, symbol, second, price) DO UPDATE SET
                    buy = buy + excluded.buy, sell = sell + excluded.sell,
                    trades = trades + excluded.trades""",
                    [
                        (source, symbol, second, price, buy, sell, count)
                        for (second, price), (buy, sell, count) in cells.items()
                    ],
                )
            if coverage is not None:
                start, end, last_id = coverage
                db.execute(
                    """INSERT INTO coverage VALUES (?,?,?,?,?)
                    ON CONFLICT(source, symbol, start_ms) DO UPDATE SET
                    end_ms = MAX(end_ms, excluded.end_ms),
                    last_id = MAX(last_id, excluded.last_id)""",
                    (source, symbol, start, end, last_id),
                )

    def last_coverage(self, source: str, symbol: str) -> tuple[int, int, int] | None:
        with self._connect() as db:
            row = db.execute(
                """SELECT start_ms, end_ms, last_id FROM coverage
                WHERE source = ? AND symbol = ? ORDER BY end_ms DESC LIMIT 1""",
                (source, symbol),
            ).fetchone()
        return tuple(row) if row else None

    def covered_ms(self, source: str, symbol: str, start: int, end: int) -> int:
        with self._connect() as db:
            rows = db.execute(
                """SELECT start_ms, end_ms FROM coverage WHERE source = ? AND symbol = ?
                AND end_ms > ? AND start_ms < ? ORDER BY start_ms""",
                (source, symbol, start, end),
            ).fetchall()
        total, cursor = 0, start
        for begin, finish in rows:
            begin, finish = max(begin, cursor), min(finish, end)
            if finish > begin:
                total += finish - begin
                cursor = finish
        return total

    def profile(
        self, source: str, symbol: str, start: int, end: int, step: float
    ) -> tuple[list[dict[str, Any]], int]:
        start_sec = start // 1000
        end_sec = max(start_sec + 1, -(-end // 1000))
        with self._connect() as db:
            rows = db.execute(
                """SELECT CAST(price / ? + 0.5 AS INTEGER) AS level,
                SUM(sell), SUM(buy), SUM(trades) FROM trades
                WHERE source = ? AND symbol = ? AND second >= ? AND second < ?
                GROUP BY level ORDER BY level""",
                (step, source, symbol, start_sec, end_sec),
            ).fetchall()
        return (
            [
                {"price": round(level * step, 10), "sell": sell, "buy": buy, "neutral": 0.0}
                for level, sell, buy, _ in rows
            ],
            sum(int(row[3]) for row in rows),
        )

    def prune(self, now_ms: int, days: float) -> None:
        cutoff = int(now_ms - days * 86_400_000)
        with self._connect() as db:
            db.execute("DELETE FROM trades WHERE second < ?", (cutoff // 1000,))
            db.execute("DELETE FROM coverage WHERE end_ms < ?", (cutoff,))


class _Tape:
    """Pending trades and the open coverage interval of one symbol."""

    def __init__(self, last_id: int | None):
        self.last_id = last_id
        self.pending: list[tuple[int, float, float, bool]] = []
        self.start: int | None = None
        self.end = 0


class SourceRecorder:
    """One aggTrade WebSocket for one provider, subscribed to its active codes."""

    def __init__(self, provider: Any, store: TradeTapeStore, owner: "TradeRecorder"):
        self.provider = provider
        self.store = store
        self.owner = owner
        self._lock = threading.Lock()
        self._tapes: dict[str, _Tape] = {}
        self._thread: threading.Thread | None = None
        self._connected = False
        self._error: str | None = None

    def ensure_running(self) -> None:
        with self._lock:
            if self._thread is None or not self._thread.is_alive():
                self._thread = threading.Thread(
                    target=self._run, name=f"trade-tape-{self.provider.id}", daemon=True
                )
                self._thread.start()

    def status(self) -> dict[str, Any]:
        return {"connected": self._connected, "error": self._error}

    def flush(self) -> None:
        if getattr(self.store, "_closed", False):
            return
        with self._lock:
            work = []
            for code, tape in self._tapes.items():
                if not tape.pending and tape.start is None:
                    continue
                coverage = (
                    (tape.start, tape.end, tape.last_id or 0)
                    if tape.start is not None and tape.end > tape.start
                    else None
                )
                work.append((code, tape.pending, coverage))
                tape.pending = []
        for code, trades, coverage in work:
            try:
                self.store.write(self.provider.id, code, trades, coverage)
            except sqlite3.Error:
                if getattr(self.store, "_closed", False):
                    return
                with self._lock:
                    tape = self._tapes.get(code)
                    if tape is not None and trades:
                        tape.pending = list(trades) + tape.pending
                logger.exception("Trade tape write failed for %s", code)

    # -- stream ------------------------------------------------------------------

    def _run(self) -> None:
        attempt = 0
        while not self.owner.stopped():
            codes = self.owner.active_codes(self.provider.id)
            if not codes:
                self.flush()
                self._connected = False
                return
            resubscribe = False
            try:
                resubscribe = bool(self._session(codes))
                attempt = 0
            except Exception as error:  # network/TLS/protocol: report and retry
                self._error = type(error).__name__
                logger.info(
                    "Trade stream %s disconnected (%s)", self.provider.id, self._error
                )
            finally:
                self._connected = False
                self._close_intervals()
            if resubscribe:
                continue
            delay = RECONNECT_SECONDS[min(attempt, len(RECONNECT_SECONDS) - 1)]
            attempt += 1
            if self.owner.wait(delay):
                return

    def _session(self, codes: frozenset[str]) -> bool:
        from websockets.sync.client import connect

        with connect(
            self.provider.stream_url(sorted(codes)),
            open_timeout=10,
            close_timeout=2,
            max_size=2**20,
        ) as socket:
            self._connected, self._error = True, None
            fresh = set(codes)
            flushed = time.monotonic()
            while not self.owner.stopped():
                try:
                    raw = socket.recv(timeout=FLUSH_SECONDS)
                except TimeoutError:
                    raw = None
                if raw is not None:
                    self._handle(raw, fresh)
                if time.monotonic() - flushed >= FLUSH_SECONDS:
                    flushed = time.monotonic()
                    self.flush()
                    if self.owner.active_codes(self.provider.id) != codes:
                        return True  # resubscribe immediately with the new symbol set
        return False

    def _close_intervals(self) -> None:
        self.flush()
        with self._lock:
            for tape in self._tapes.values():
                tape.start = None

    def _handle(self, raw: str | bytes, fresh: set[str]) -> None:
        try:
            message = json.loads(raw)
        except ValueError:
            return
        data = message.get("data") if isinstance(message, dict) else None
        if not isinstance(data, dict) or data.get("e") != "aggTrade":
            return
        try:
            code = str(data["s"]).upper()
            trade_id, stamp = int(data["a"]), int(data["T"])
            price, qty, maker = float(data["p"]), float(data["q"]), bool(data["m"])
            event = int(data.get("E") or stamp)
        except (KeyError, TypeError, ValueError):
            return
        if not (math.isfinite(price) and math.isfinite(qty)) or price <= 0 or qty <= 0:
            return
        tape = self._tape(code)
        if code in fresh:
            fresh.discard(code)
            threading.Thread(
                target=self._fill_gap,
                args=(code, tape, trade_id, stamp),
                name=f"trade-gap-{self.provider.id}-{code}",
                daemon=True,
            ).start()
        with self._lock:
            if tape.last_id is not None and trade_id <= tape.last_id:
                return
            tape.last_id = trade_id
            tape.pending.append((stamp, price, qty, maker))
            if tape.start is None:
                tape.start = stamp
            tape.end = max(tape.end, event, stamp + 1)

    def _tape(self, code: str) -> _Tape:
        with self._lock:
            tape = self._tapes.get(code)
            if tape is None:
                previous = self.store.last_coverage(self.provider.id, code)
                tape = _Tape(previous[2] if previous else None)
                tape.end = previous[1] if previous else 0
                self._tapes[code] = tape
        return tape

    def _fill_gap(self, code: str, tape: _Tape, first_id: int, first_ms: int) -> None:
        """Fetch trades between the last recorded id (or a short backfill) and the
        first streamed trade; the interval is extended only when it is complete."""

        resume = tape.last_id is not None and first_ms - tape.end <= GAP_FILL_MAX_MS
        start_ms = tape.end if resume else first_ms - BACKFILL_MS
        trades: list[tuple[int, float, float, bool]] = []
        last = tape.last_id if resume else None
        complete = False
        try:
            for page_index in range(MAX_FILL_PAGES):
                if last is not None:
                    page = self.provider.agg_trades(code, from_id=last + 1)
                else:
                    page = self.provider.agg_trades(
                        code, start_ms=start_ms, end_ms=min(first_ms, start_ms + 3_599_000)
                    )
                if not page:
                    complete = last is not None and last + 1 >= first_id
                    break
                for row in page:
                    trade_id = int(row["a"])
                    if trade_id >= first_id:
                        complete = True
                        break
                    trades.append(
                        (int(row["T"]), float(row["p"]), float(row["q"]), bool(row["m"]))
                    )
                    last = trade_id
                if complete or len(page) < 1000:
                    complete = complete or (last is not None and last + 1 >= first_id)
                    break
        except Exception as error:  # budget/rate limit/offline: leave the hole
            logger.info("Trade gap fill for %s skipped (%s)", code, type(error).__name__)
            complete = False
        if not complete:
            with self._lock:
                tape.last_id = None
            return
        with self._lock:
            tape.pending.extend(trades)
            candidate_start = tape.end if resume else (trades[0][0] if trades else first_ms)
            tape.start = (
                min(tape.start, candidate_start)
                if tape.start is not None
                else candidate_start
            )
            if last is not None and (tape.last_id is None or last > tape.last_id):
                tape.last_id = last


class TradeRecorder:
    def __init__(
        self,
        store: TradeTapeStore,
        provider_for: Callable[[str], Any],
        clock: Callable[[], float] = time.time,
    ):
        self.store = store
        self.provider_for = provider_for
        self.clock = clock
        self._lock = threading.Lock()
        self._interest: dict[tuple[str, str], float] = {}
        self._sources: dict[str, SourceRecorder] = {}
        self._stop = threading.Event()
        self._pruned = 0.0

    def stopped(self) -> bool:
        return self._stop.is_set()

    def wait(self, seconds: float) -> bool:
        return self._stop.wait(seconds)

    def stop(self) -> None:
        self._stop.set()
        with self._lock:
            sources = list(self._sources.values())
        for source in sources:
            source.flush()
        self.store.close()

    def pin(self) -> None:
        for source, code in pinned_symbols():
            self.touch(source, code, pinned=True)

    def touch(self, source: str, code: str, *, pinned: bool = False) -> None:
        provider = self.provider_for(source)
        if provider is None or not hasattr(provider, "stream_url"):
            return
        try:
            if not provider.available():
                return
        except Exception:
            return
        now = self.clock()
        with self._lock:
            self._interest[(source, code)] = math.inf if pinned else max(
                self._interest.get((source, code), 0), now + INTEREST_SECONDS
            )
            while len(self._interest) > MAX_SYMBOLS:
                oldest = min(self._interest, key=self._interest.get)
                self._interest.pop(oldest, None)
            recorder = self._sources.get(source)
            if recorder is None:
                recorder = self._sources[source] = SourceRecorder(provider, self.store, self)
        recorder.ensure_running()
        if now - self._pruned > 600:
            self._pruned = now
            try:
                self.store.prune(int(now * 1000), retention_days())
            except sqlite3.Error:
                logger.exception("Trade tape prune failed")

    def active_codes(self, source: str) -> frozenset[str]:
        now = self.clock()
        with self._lock:
            for key in [key for key, until in self._interest.items() if until < now]:
                self._interest.pop(key, None)
            return frozenset(code for (item, code) in self._interest if item == source)

    def footprint(
        self, source: str, code: str, from_ms: int, to_ms: int, step: float
    ) -> dict[str, Any]:
        self.touch(source, code)
        recorder = self._sources.get(source)
        if recorder is not None:
            recorder.flush()
        now_ms = int(self.clock() * 1000)
        end = min(to_ms, now_ms)
        span = max(1, end - from_ms)
        covered = self.store.covered_ms(source, code, from_ms, end) if end > from_ms else 0
        rows, count = (
            self.store.profile(source, code, from_ms, to_ms, step) if covered else ([], 0)
        )
        status = recorder.status() if recorder is not None else {"connected": False}
        return {
            "from": from_ms,
            "to": to_ms,
            "step": step,
            "source": "trades" if rows else "empty",
            "count": count,
            "rows": rows,
            "recorded": covered > 0,
            "coverage": round(min(1.0, covered / span), 4),
            "recording": bool(status.get("connected")),
        }


_recorder: TradeRecorder | None = None
_recorder_lock = threading.Lock()


def trade_recorder() -> TradeRecorder:
    global _recorder
    with _recorder_lock:
        if _recorder is None:
            from BE.market_data.registry import active_registry

            _recorder = TradeRecorder(
                TradeTapeStore(default_database()),
                lambda source: active_registry().get(source),
            )
        return _recorder
