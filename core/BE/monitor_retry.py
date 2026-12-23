"""Bounded retry and transition-only diagnostics for background monitors."""

from __future__ import annotations

import logging

logger = logging.getLogger("MT5_Bridge")


class MonitorRetry:
    def __init__(self, label="Live target monitor"):
        self.label = label
        self.attempt = 0
        self.state = None

    def fail(self, error):
        detail = getattr(error, "detail", None)
        code = detail.get("code") if isinstance(detail, dict) else None
        state = (getattr(error, "status_code", None), code or type(error).__name__)
        delay = (5, 10, 30, 60)[min(self.attempt, 3)]
        self.attempt += 1
        if state != self.state:
            logger.warning(
                "%s unavailable (%s); retry in %ss", self.label, state, delay
            )
            self.state = state
        return delay

    def success(self):
        if self.state is not None:
            logger.info("%s recovered", self.label)
        self.attempt, self.state = 0, None
