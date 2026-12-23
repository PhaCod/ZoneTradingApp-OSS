"""Native Windows message boxes, shown even while every app window is hidden."""

from __future__ import annotations

import sys

MB_YESNO = 0x04
MB_ICONWARNING = 0x30
MB_SETFOREGROUND = 0x10000
MB_TOPMOST = 0x40000
IDYES = 6


def ask_yes_no(title: str, body: str) -> bool:
    """A topmost Yes/No warning; Tk's dialog elsewhere."""

    if sys.platform == "win32":
        import ctypes

        flags = MB_YESNO | MB_ICONWARNING | MB_SETFOREGROUND | MB_TOPMOST
        return ctypes.windll.user32.MessageBoxW(None, body, title, flags) == IDYES
    from tkinter import messagebox

    return bool(messagebox.askyesno(title, body))
