"""Global error reporting: no Tk callback or worker thread may fail silently.

The windowed exe has no console (stderr goes to ``os.devnull``), so Tk's default
``report_callback_exception`` (which prints to stderr) would hide every error.
Here every unexpected exception is logged with its traceback and shown in an
error dialog on the Tk thread.
"""

from __future__ import annotations

import logging
import threading
import traceback
from collections.abc import Callable
from tkinter import messagebox
from typing import Any

from zonetrading_server.log_setup import mask_secrets

logger = logging.getLogger("zonetrading_server")


def describe(error: BaseException) -> str:
    text = f"{type(error).__name__}: {error}".strip().rstrip(":")
    return mask_secrets(text)[:600]


class ErrorReporter:
    """Shows at most one error dialog at a time; logs everything."""

    def __init__(
        self,
        root: Any,
        translate: Callable[[], Callable[..., str]],
        on_ui: Callable[[Callable[[], None]], None],
    ) -> None:
        self.root = root
        self.translate = translate
        self.on_ui = on_ui
        self._showing = False

    def install(self) -> None:
        self.root.report_callback_exception = self.report_callback_exception
        previous = threading.excepthook

        def thread_hook(args: threading.ExceptHookArgs) -> None:
            if args.exc_type is SystemExit:
                return previous(args)
            self.report(args.exc_value or args.exc_type(), args.exc_traceback)

        threading.excepthook = thread_hook

    def report_callback_exception(self, exc_type, value, tb) -> None:
        """Tk calls this for exceptions in button/after/bind callbacks."""

        self.report(value if value is not None else exc_type(), tb)

    def report(self, error: BaseException, tb=None) -> None:
        """Thread-safe: log now, show the dialog on the Tk thread."""

        logger.error(
            "Unhandled error: %s\n%s",
            describe(error),
            "".join(traceback.format_exception(type(error), error, tb)).rstrip(),
        )
        message = describe(error)
        if threading.current_thread() is threading.main_thread():
            self._show(message)
        else:
            self.on_ui(lambda: self._show(message))

    def _show(self, message: str) -> None:
        if self._showing:
            return
        self._showing = True
        try:
            t = self.translate()
            try:
                parent = (self.root.focus_get() or self.root).winfo_toplevel()
            except Exception:  # noqa: BLE001 - e.g. a combobox popdown has focus
                parent = self.root
            messagebox.showerror(
                t("error.title"), t("error.unexpected", error=message), parent=parent
            )
        except Exception:  # pragma: no cover - the dialog itself failed
            logger.exception("Could not show the error dialog")
        finally:
            self._showing = False

    def guard(self, action: Callable[[], object]) -> Callable[[], None]:
        """Wrap a background action so its exception is reported, not lost."""

        def run() -> None:
            try:
                action()
            except Exception as error:  # noqa: BLE001
                self.report(error, error.__traceback__)

        return run
