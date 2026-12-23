"""Launcher strings. Vietnamese is the default; English is the fallback."""

from __future__ import annotations

DEFAULT_LANGUAGE = "vi"

STRINGS: dict[str, dict[str, str]] = {
    "vi": {
        "app.title": "ZoneTrading Server",
        "tab.server": "Máy chủ",
        "tab.mt5": "Tài khoản MT5",
        "tab.users": "Người dùng",
        "tab.share": "Chia sẻ / Tunnel",
        "tab.settings": "Cài đặt",
        "tab.data": "Dữ liệu / Sao lưu",
        "tab.logs": "Nhật ký",
        "status.label": "Trạng thái",
        "status.stopped": "Đã dừng",
        "status.starting": "Đang khởi động…",
        "status.running": "Đang chạy",
        "status.stopping": "Đang dừng…",
        "status.error": "Lỗi",
        "url.label": "Địa chỉ",
        "button.start": "Khởi động",
        "button.stop": "Dừng",
        "button.open_chart": "Mở biểu đồ",
        "button.open_data": "Mở thư mục dữ liệu",
        "button.use_port": "Dùng cổng {port}",
        "log.recent": "Nhật ký gần đây",
        "language.label": "Ngôn ngữ",
        "port.in_use": "Cổng {port} đang được sử dụng.",
        "port.suggest": "Cổng trống gợi ý: {port}",
        "tray.show": "Hiện cửa sổ",
        "tray.quit": "Thoát",
        "data.folder": "Thư mục dữ liệu",
        "error.title": "Lỗi",
        "error.unexpected": "Đã xảy ra lỗi không mong muốn:\n\n{error}\n\nChi tiết đã được ghi vào nhật ký.",
    },
    "en": {
        "app.title": "ZoneTrading Server",
        "tab.server": "Server",
        "tab.mt5": "MT5 accounts",
        "tab.users": "Users",
        "tab.share": "Share / Tunnel",
        "tab.settings": "Settings",
        "tab.data": "Data / Backup",
        "tab.logs": "Logs",
        "status.label": "Status",
        "status.stopped": "Stopped",
        "status.starting": "Starting…",
        "status.running": "Running",
        "status.stopping": "Stopping…",
        "status.error": "Error",
        "url.label": "Address",
        "button.start": "Start",
        "button.stop": "Stop",
        "button.open_chart": "Open chart",
        "button.open_data": "Open data folder",
        "button.use_port": "Use port {port}",
        "log.recent": "Recent log",
        "language.label": "Language",
        "port.in_use": "Port {port} is in use.",
        "port.suggest": "Suggested free port: {port}",
        "tray.show": "Show window",
        "tray.quit": "Quit",
        "data.folder": "Data folder",
        "error.title": "Error",
        "error.unexpected": "An unexpected error occurred:\n\n{error}\n\nDetails were written to the log.",
    },
}

from zonetrading_server.i18n_mt5 import MT5_STRINGS  # noqa: E402

for _language, _values in MT5_STRINGS.items():
    STRINGS[_language].update(_values)

from zonetrading_server.i18n_users import USERS_STRINGS  # noqa: E402

for _language, _values in USERS_STRINGS.items():
    STRINGS[_language].update(_values)

from zonetrading_server.i18n_data import DATA_STRINGS  # noqa: E402
from zonetrading_server.i18n_settings import SETTINGS_STRINGS  # noqa: E402
from zonetrading_server.i18n_share import SHARE_STRINGS  # noqa: E402

from zonetrading_server.i18n_copy import COPY_STRINGS  # noqa: E402
from zonetrading_server.i18n_host import HOST_STRINGS  # noqa: E402
from zonetrading_server.i18n_update import UPDATE_STRINGS  # noqa: E402

for _table in (
    SHARE_STRINGS,
    DATA_STRINGS,
    SETTINGS_STRINGS,
    COPY_STRINGS,
    UPDATE_STRINGS,
    HOST_STRINGS,
):
    for _language, _values in _table.items():
        STRINGS[_language].update(_values)

LANGUAGES = {"vi": "Tiếng Việt", "en": "English"}


class Translator:
    def __init__(self, language: str = DEFAULT_LANGUAGE) -> None:
        self.language = language if language in STRINGS else DEFAULT_LANGUAGE

    def __call__(self, key: str, /, **values: object) -> str:
        # Positional-only: placeholders such as {key} must not clash with ``key``.
        text = STRINGS[self.language].get(key) or STRINGS["en"].get(key, key)
        return text.format(**values) if values else text
