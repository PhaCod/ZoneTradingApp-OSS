"""Update and chart-window strings (Vietnamese default, English fallback)."""

UPDATE_STRINGS: dict[str, dict[str, str]] = {
    "vi": {
        "update.button": "Cập nhật…",
        "update.title": "Cập nhật ZoneTrading",
        "update.pick": "Chọn file cài đặt ZoneTrading mới",
        "update.filetype": "Bộ cài ZoneTrading (Setup .exe)",
        "update.confirm": "Ứng dụng sẽ đóng, cài bản mới vào thư mục hiện tại rồi tự mở lại (khoảng 1 phút). Dữ liệu, tài khoản và cài đặt được giữ nguyên.",
        "update.confirm.share": "Link chia sẻ đang chạy được giữ nguyên; người đang xem chỉ mất kết nối trong lúc cài.",
        "update.error.installer": "File này không phải bộ cài ZoneTrading Server. Hãy chọn file ZoneTradingServer-Setup-x.y.z.exe.",
        "update.error.source": "Chỉ cập nhật được bản đã đóng gói (ZoneTradingServer.exe), không phải khi chạy từ mã nguồn.",
        "update.error.path": 'Đường dẫn chứa ký tự không hỗ trợ (" hoặc %). Hãy chép file cài đặt sang thư mục khác.',
        "chart.webview2.title": "Mở biểu đồ trong trình duyệt",
        "chart.webview2.body": "Máy này chưa có Microsoft Edge WebView2 Runtime (hoặc không hiển thị được), nên biểu đồ đã mở trong trình duyệt. Cài WebView2 Runtime miễn phí của Microsoft để dùng cửa sổ ứng dụng riêng, rồi mở lại ZoneTrading Server.\n\nMở trang tải WebView2 Runtime?",
    },
    "en": {
        "update.button": "Update…",
        "update.title": "Update ZoneTrading",
        "update.pick": "Choose the new ZoneTrading installer",
        "update.filetype": "ZoneTrading installer (Setup .exe)",
        "update.confirm": "The app will close, install the new version into this folder and reopen (about a minute). Data, accounts and settings are kept.",
        "update.confirm.share": "The running Share link is kept; viewers only lose the connection while it installs.",
        "update.error.installer": "This file is not a ZoneTrading Server installer. Choose ZoneTradingServer-Setup-x.y.z.exe.",
        "update.error.source": "Only the packaged app (ZoneTradingServer.exe) can update itself, not a source run.",
        "update.error.path": 'The path contains an unsupported character (" or %). Copy the installer to another folder.',
        "chart.webview2.title": "Chart opened in the browser",
        "chart.webview2.body": "This computer has no working Microsoft Edge WebView2 Runtime, so the chart opened in the browser. Install Microsoft's free WebView2 Runtime to use the app window, then restart ZoneTrading Server.\n\nOpen the WebView2 Runtime download page?",
    },
}
