"""Center every Toplevel popup over its parent window (or the screen)."""

from __future__ import annotations

import tkinter as tk

_installed = False


def center_window(window: tk.Toplevel) -> None:
    try:
        window.update_idletasks()
        width = max(window.winfo_width(), window.winfo_reqwidth())
        height = max(window.winfo_height(), window.winfo_reqheight())
        parent = window.master.winfo_toplevel() if window.master else None
        if parent is not None and parent.winfo_ismapped():
            cx = parent.winfo_rootx() + parent.winfo_width() // 2
            cy = parent.winfo_rooty() + parent.winfo_height() // 2
        else:
            cx = window.winfo_screenwidth() // 2
            cy = window.winfo_screenheight() // 2
        x = max(0, min(cx - width // 2, window.winfo_screenwidth() - width))
        y = max(0, min(cy - height // 2, window.winfo_screenheight() - height))
        window.geometry(f"+{x}+{y}")
    except tk.TclError:
        pass


def install_toplevel_centering() -> None:
    """Patch tk.Toplevel so each popup centers itself once it is built."""

    global _installed
    if _installed:
        return
    _installed = True
    original_init = tk.Toplevel.__init__

    def init(self: tk.Toplevel, *args: object, **kwargs: object) -> None:
        original_init(self, *args, **kwargs)
        self.after_idle(center_window, self)

    tk.Toplevel.__init__ = init  # type: ignore[method-assign]
