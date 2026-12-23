"""Give interactive tick reads precedence over waiting history/backfill work."""

from contextlib import contextmanager
from heapq import heapify, heappop, heappush
from itertools import count
from threading import Condition


class PriorityLock:
    def __init__(self, max_fg_streak: int = 8):
        self._condition = Condition()
        self._tickets = count()
        self._waiters = []
        self._busy = False
        self._max_fg_streak = max(1, int(max_fg_streak))
        self._fg_streak = 0

    def _next_ticket(self):
        if not self._waiters:
            return None
        if self._fg_streak >= self._max_fg_streak and any(
            item[0] > 0 for item in self._waiters
        ):
            # Aging: let the oldest non-foreground waiter run to prevent starvation.
            return min((item for item in self._waiters if item[0] > 0), key=lambda x: x[1])
        return self._waiters[0]

    def acquire(self, priority=1, timeout=None):
        with self._condition:
            ticket = (priority, next(self._tickets))
            heappush(self._waiters, ticket)
            self._condition.notify_all()
            ready = self._condition.wait_for(
                lambda: not self._busy and self._next_ticket() == ticket, timeout=timeout
            )
            if not ready:
                self._waiters.remove(ticket)
                heapify(self._waiters)
                self._condition.notify_all()
                return False
            self._waiters.remove(ticket)
            heapify(self._waiters)
            if priority == 0 and any(item[0] > 0 for item in self._waiters):
                self._fg_streak += 1
            elif priority > 0:
                self._fg_streak = 0
            self._busy = True
            return True

    def release(self):
        with self._condition:
            self._busy = False
            self._condition.notify_all()

    def __enter__(self):
        self.acquire()
        return self

    def __exit__(self, *_args):
        self.release()

    @contextmanager
    def foreground(self):
        self.acquire(priority=0)
        try:
            yield self
        finally:
            self.release()

    @contextmanager
    def background(self):
        self.acquire(priority=2)
        try:
            yield self
        finally:
            self.release()
