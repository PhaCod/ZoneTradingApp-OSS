import asyncio
import os
import unittest
from unittest.mock import Mock, patch

from fastapi import HTTPException

from BE.live_trading import LiveTrading
from BE.monitor_retry import MonitorRetry


class MonitorRetryTests(unittest.TestCase):
    def test_backoff_and_transition_logging(self):
        retry = MonitorRetry()
        error = HTTPException(503, {"code": "not_configured"})
        with patch("BE.monitor_retry.logger") as logger:
            self.assertEqual(
                [retry.fail(error) for _ in range(6)], [5, 10, 30, 60, 60, 60]
            )
            logger.warning.assert_called_once()
            logger.exception.assert_not_called()
            retry.success()
            self.assertEqual(retry.fail(error), 5)
            self.assertEqual(logger.warning.call_count, 2)

    def monitor(self, *, pending, enabled=True):
        trading = object.__new__(LiveTrading)
        trading.targets = {"fake": []} if pending else {}
        trading.pending_targets, trading.break_even_triggers = {}, {}
        trading.check_targets = Mock(side_effect=HTTPException(503, "fake offline"))
        delays = []

        async def wait(awaitable, timeout):
            awaitable.close()
            delays.append(timeout)
            if len(delays) == 4:
                raise asyncio.CancelledError()
            raise asyncio.TimeoutError()

        async def run():
            with self.assertRaises(asyncio.CancelledError):
                await trading.watch_targets()

        with patch.dict(
            os.environ, {"ZONETRADING_DEFAULT_MT5_ENABLED": str(enabled).lower()}
        ), patch("BE.live_trading.asyncio.wait_for", wait), patch(
            "BE.monitor_retry.logger"
        ) as logger:
            asyncio.run(run())
        return trading, delays, logger

    def test_watch_loop_waits_instead_of_spinning_or_repeating_tracebacks(self):
        trading, delays, logger = self.monitor(pending=True)
        self.assertEqual(delays, [5, 10, 30, 60])
        self.assertEqual(trading.check_targets.call_count, 4)
        logger.warning.assert_called_once()
        logger.exception.assert_not_called()

    def test_idle_and_unconfigured_monitor_never_touches_a_terminal(self):
        for pending, enabled in ((False, True), (True, False)):
            trading, _, _ = self.monitor(pending=pending, enabled=enabled)
            trading.check_targets.assert_not_called()


if __name__ == "__main__":
    unittest.main()
