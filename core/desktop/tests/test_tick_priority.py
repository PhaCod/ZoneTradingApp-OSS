"""No broker or worker process: exercise IPC ordering with a fake connection."""

import itertools
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

from zonetrading_server.mt5 import manager
from BE.priority_lock import PriorityLock


class TickPriorityTests(unittest.TestCase):
    def test_quote_passes_queued_history_without_overlapping_ipc(self):
        worker = manager.WorkerConnection.__new__(manager.WorkerConnection)
        worker._lock = PriorityLock()
        worker._ids = itertools.count(1)
        worker._abandoned = set()
        worker._silent_since = None

        class Connection:
            def poll(self, timeout):
                return True

        worker._connection = Connection()
        requests = []
        reply = {}

        def send(connection, request):
            requests.append(request["method"])
            reply.update(id=request["id"], ok=True, result=request["method"])

        worker._lock.acquire()
        with patch.object(manager.protocol, "send", side_effect=send), patch.object(
            manager.protocol, "receive", side_effect=lambda _: reply.copy()
        ), ThreadPoolExecutor(max_workers=3) as executor:
            futures = [executor.submit(worker.call, "candles", {}, 1) for _ in range(2)]
            futures.append(executor.submit(worker.call, "ticks", {}, 1))
            with worker._lock._condition:
                queued = worker._lock._condition.wait_for(
                    lambda: len(worker._lock._waiters) == 3, timeout=2
                )
            worker._lock.release()
            self.assertTrue(queued)
            self.assertEqual(
                [f.result(2) for f in futures], ["candles", "candles", "ticks"]
            )
        self.assertEqual(requests, ["ticks", "candles", "candles"])
