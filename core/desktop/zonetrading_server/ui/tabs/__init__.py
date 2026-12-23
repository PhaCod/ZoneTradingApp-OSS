"""Main-window tab registry.

Each later phase adds a module here and appends a :class:`TabSpec` to ``TABS``.
Factories receive ``(notebook, context)`` and return the tab's frame.
"""

from zonetrading_server.ui.tabs.data_tab import DataTab
from zonetrading_server.ui.tabs.logs_tab import LogsTab
from zonetrading_server.ui.tabs.mt5_tab import Mt5Tab
from zonetrading_server.ui.tabs.registry import TabSpec
from zonetrading_server.ui.tabs.server_tab import ServerTab
from zonetrading_server.ui.tabs.settings_tab import SettingsTab
from zonetrading_server.ui.tabs.share_tab import ShareTab
from zonetrading_server.ui.tabs.users_tab import UsersTab

TABS: list[TabSpec] = [
    TabSpec("server", "tab.server", ServerTab),
    TabSpec("mt5", "tab.mt5", Mt5Tab),
    TabSpec("users", "tab.users", UsersTab),
    TabSpec("share", "tab.share", ShareTab),
    TabSpec("data", "tab.data", DataTab),
    TabSpec("settings", "tab.settings", SettingsTab),
    TabSpec("logs", "tab.logs", LogsTab),
]

__all__ = ["TABS", "TabSpec"]
