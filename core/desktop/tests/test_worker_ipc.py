"""Slow or oversized worker replies must not tear down the MT5 worker."""

import itertools
import json
import unittest
from unittest.mock import patch

from BE.priority_lock import PriorityLock
from zonetrading_server.mt5 import manager, protocol


class FakeConnection:
    """Replies arrive only when the test queues them."""

    def __init__(self):
        self.replies = []

    def poll(self, timeout):
        return bool(self.replies)

    def close(self):
        pass


def worker_with(connection):
    worker = manager.WorkerConnection.__new__(manager.WorkerConnection)
    worker._lock = PriorityLock()
    worker._ids = itertools.count(1)
    worker._abandoned = set()
    worker._silent_since = None
    worker._connection = connection
    worker.killed = 0

    def kill():
        worker.killed += 1

    worker.kill = kill
    return worker


class WorkerIpcTests(unittest.TestCase):
    def setUp(self):
        self.connection = FakeConnection()
        self.worker = worker_with(self.connection)
        self.sent = []
        patches = [
            patch.object(
                manager.protocol,
                "send",
                side_effect=lambda _, message: self.sent.append(message["id"]),
            ),
            patch.object(
                manager.protocol,
                "receive",
                side_effect=lambda _: self.connection.replies.pop(0),
            ),
        ]
        for item in patches:
            item.start()
            self.addCleanup(item.stop)

    def test_a_timed_out_request_keeps_the_worker_and_drops_its_late_reply(self):
        with self.assertRaises(Exception) as error:
            self.worker.call("market_read", {}, 0.01)
        self.assertEqual(error.exception.code, "ipc_timeout")
        self.assertEqual(self.worker.killed, 0)
        self.assertIsNotNone(self.worker._connection)
        # The slow history read finishes, then the next request is answered.
        self.connection.replies = [
            {"id": 1, "ok": True, "result": "late"},
            {"id": 2, "ok": True, "result": "status"},
        ]
        self.assertEqual(self.worker.call("status", None, 1), "status")
        self.assertEqual(self.worker._abandoned, set())

    def test_a_worker_silent_for_too_long_is_restarted(self):
        with self.assertRaises(Exception):
            self.worker.call("market_read", {}, 0.01)
        self.worker._silent_since -= manager.HUNG_SECONDS
        with self.assertRaises(Exception) as error:
            self.worker.call("status", None, 0.01)
        self.assertEqual(error.exception.code, "ipc_hung")
        self.assertEqual(self.worker.killed, 1)
        self.assertIsNone(self.worker._connection)

    def test_an_unknown_reply_id_still_breaks_the_connection(self):
        self.connection.replies = [{"id": 99, "ok": True, "result": None}]
        with self.assertRaises(Exception) as error:
            self.worker.call("status", None, 1)
        self.assertEqual(error.exception.code, "ipc_failed")
        self.assertEqual(self.worker.killed, 1)


class OversizedReplyTests(unittest.TestCase):
    def test_an_oversized_result_is_sent_as_an_error(self):
        sent = []

        class Connection:
            def send_bytes(self, payload):
                sent.append(payload)

        with patch.object(protocol, "MAX_MESSAGE", 200):
            protocol.send_reply(
                Connection(), {"id": 7, "ok": True, "result": "x" * 500}
            )
        reply = json.loads(sent[0])
        self.assertEqual(reply["id"], 7)
        self.assertEqual(reply["error"]["code"], "result_too_large")


if __name__ == "__main__":
    unittest.main()
