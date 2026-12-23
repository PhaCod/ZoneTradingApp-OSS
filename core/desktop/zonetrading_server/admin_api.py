"""The launcher's operations plus what only the admin app offers: the host's own domain
and the apps made for this host."""

from __future__ import annotations

import functools
import re
import subprocess
import time
from pathlib import Path
from typing import Any

from BE import app_packages
from zonetrading_server.host_api import HostApi, Job, _flag, _text, human_size, message
from zonetrading_server.host_rpc import RpcError

ADMIN_STRINGS = {
    "vi": {
        "admin.domain.bad_address": "Tên miền chưa đúng, ví dụ: chart.tenmien.com",
        "admin.domain.bad_token": "Chưa có mã tunnel của Cloudflare hoặc mã không đúng.",
        "admin.domain.ended": "Tunnel đã dừng. Kiểm tra mã tunnel và mạng, rồi bật lại.",
        "admin.apps.missing": "Bản admin này chưa kèm app đó.",
        "admin.apps.no_address": "Bật chia sẻ hoặc tên miền trước, để app biết địa chỉ.",
        "admin.apps.making": "Đang tạo app…",
        "admin.apps.done": "Đã tạo: {path}",
        "admin.apps.no_lan": "Không tìm thấy mạng nội bộ trên máy này.",
        "member.code_unreadable": "Địa chỉ hoặc mã kết nối chưa đúng.",
        "member.server_not_secure": "Máy chủ ở ngoài mạng của bạn phải dùng https.",
        "member.server_unreachable": "Không kết nối được máy chủ. Kiểm tra địa chỉ và mạng.",
        "member.wrong_password": "Email hoặc mật khẩu chưa đúng.",
        "member.pairing_code_invalid": "Mã kết nối sai hoặc đã hết hạn. Lấy mã mới trong app.",
        "member.too_many_attempts": "Thử quá nhiều lần. Đợi một phút rồi thử lại.",
        "member.too_many_connectors": "Tài khoản đã đủ số kết nối. Gỡ bớt rồi thử lại.",
        "member.computer_unknown": "Máy này đã bị gỡ khỏi tài khoản. Hãy đăng nhập lại.",
        "member.refused": "Máy chủ từ chối yêu cầu.",
        "member.signing_in": "Đang đăng nhập…",
        "member.signed_in": "Đã nối máy này với tài khoản của bạn.",
    },
    "en": {
        "admin.domain.bad_address": "Enter a domain such as chart.example.com",
        "admin.domain.bad_token": "The Cloudflare tunnel token is missing or wrong.",
        "admin.domain.ended": "The tunnel stopped. Check its token and the network.",
        "admin.apps.missing": "This admin build does not contain that app.",
        "admin.apps.no_address": "Turn on sharing or a domain first.",
        "admin.apps.making": "Making the app…",
        "admin.apps.done": "Made: {path}",
        "admin.apps.no_lan": "This PC is not on a local network.",
        "member.code_unreadable": "The address or connection code is not right.",
        "member.server_not_secure": "A server outside your network must use https.",
        "member.server_unreachable": "No connection to the server. Check its address.",
        "member.wrong_password": "Wrong email or password.",
        "member.pairing_code_invalid": "The code is wrong or too old. Get a new one.",
        "member.too_many_attempts": "Too many attempts. Wait a minute.",
        "member.too_many_connectors": "Too many connections. Remove one first.",
        "member.computer_unknown": "This PC was removed from the account. Sign in again.",
        "member.refused": "The server refused this.",
        "member.signing_in": "Signing in…",
        "member.signed_in": "This PC is linked to your account.",
    },
}


ROUTE = re.compile(r"^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+([\d.]+)\s+([\d.]+)\s+(\d+)", re.M)
LAN_SECONDS = 15


def routed_address(table: str) -> str:
    """The address on the best way out through a router. A VPN has no router there."""

    routes = [(int(metric), own) for _router, own, metric in ROUTE.findall(table)]
    return min(routes)[1] if routes else ""


@functools.lru_cache(maxsize=1)
def _lan_address(_moment: int) -> str:
    try:
        done = subprocess.run(
            ["route", "print", "-4", "0.0.0.0"],
            capture_output=True,
            text=True,
            errors="replace",
            timeout=5,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except (OSError, subprocess.SubprocessError):
        return ""
    return routed_address(done.stdout)


def lan_address() -> str:
    """This PC's address in its own network, for phones and PCs beside it."""

    return _lan_address(int(time.monotonic() / LAN_SECONDS))


class AdminApi(HostApi):
    def __init__(self, window: Any, domain: Any, member: Any = None) -> None:
        super().__init__(window)
        self.domain = domain
        self.member = member

    def rpc_i18n(self, params) -> dict[str, Any]:
        value = super().rpc_i18n(params)
        value["strings"] |= ADMIN_STRINGS["en"] | ADMIN_STRINGS[value["language"]]
        return value

    def rpc_snapshot(self, params) -> dict[str, Any]:
        return {**super().rpc_snapshot(params), "publicUrl": self.domain.current()}

    def rpc_settings(self, params) -> dict[str, Any]:
        # Starting with Windows is the admin app's own matter, not this process's.
        return {**super().rpc_settings(params), "autostartSupported": False}

    def rpc_settings_save(self, params) -> dict[str, Any]:
        from zonetrading_server import app_settings

        # Never touch the entry another installed launcher made for itself.
        params = {**params, "autostart": app_settings.autostart_enabled()}
        return super().rpc_settings_save(params)

    def rpc_restart_app(self, _params) -> bool:
        self.window.restart_service()
        return True

    # -- the host's own domain -------------------------------------------------
    def rpc_domain(self, _params) -> dict[str, Any]:
        return self.domain.to_json()

    def rpc_domain_save(self, params) -> dict[str, Any]:
        self.domain.save(
            _text(params, "mode"),
            _text(params, "address"),
            str(params.get("token") or ""),
            _flag(params, "autoStart"),
        )
        return self.domain.to_json()

    def rpc_domain_start(self, _params) -> bool:
        self.domain.start()
        return True

    def rpc_domain_stop(self, _params) -> bool:
        self.domain.stop()
        return True

    # -- a user's own PC -------------------------------------------------------
    def rpc_member(self, _params) -> dict[str, Any] | None:
        return self.member.to_json() if self.member else None

    def _joining(self, action: Any) -> dict[str, Any]:
        def work(job: Job):
            job.report("member.signing_in")
            action()
            return message("member.signed_in")

        return self.jobs.start(work)

    def rpc_member_sign_in(self, params) -> dict[str, Any]:
        server, email = _text(params, "server"), _text(params, "email")
        password = str(params.get("password") or "")
        return self._joining(lambda: self.member.sign_in(server, email, password))

    def rpc_member_code(self, params) -> dict[str, Any]:
        code = _text(params, "code")
        return self._joining(lambda: self.member.use_code(code))

    def rpc_member_sign_out(self, _params) -> bool:
        self.member.sign_out()
        return True

    def rpc_member_share(self, params) -> bool:
        self.member.share(_text(params, "id"), _flag(params, "on"))
        return True

    # -- apps for this host ----------------------------------------------------
    def _app_address(self, place: str = "public") -> str:
        """The address written into an app: for everyone, this network, or this PC."""

        controller = self.context.controller
        if place == "here":
            return controller.url
        if place == "lan":
            address = lan_address()
            return f"http://{address}:{controller.port}" if address else ""
        return self.domain.current() or self.domain.address

    def rpc_lan_enable(self, _params) -> bool:
        self.settings.update({"host": "0.0.0.0"})
        return self.rpc_restart_server({})

    def rpc_apps(self, _params) -> dict[str, Any]:
        return {
            "address": self._app_address(),
            "local": self.context.controller.url,
            "lan": self._app_address("lan"),
            "lanOn": self.context.controller.host == "0.0.0.0",
            "apps": {
                name: (
                    human_size(source.stat().st_size)
                    if (source := app_packages.template(name))
                    else None
                )
                for name in app_packages.NAMES
            },
            "folder": str(self.data_dir / "apps"),
        }

    def rpc_app_make(self, params) -> dict[str, Any]:
        platform = _text(params, "platform")
        place = _text(params, "place", "public")
        address = self._app_address(place)
        if not address:
            lan = place == "lan"
            raise RpcError("admin.apps.no_lan" if lan else "admin.apps.no_address")
        folder = Path(self.data_dir) / "apps"
        wanted = ["windows", "android"] if platform == "all" else [platform]

        def work(job: Job):
            job.report("admin.apps.making")
            made = []
            for name in wanted:
                try:
                    content = app_packages.make(name, address)
                except app_packages.PackageError as error:
                    if platform == "all" and app_packages.template(name) is None:
                        continue
                    raise RpcError("admin.apps.missing") from error
                folder.mkdir(parents=True, exist_ok=True)
                path = folder / app_packages.NAMES[name]
                path.write_bytes(content)
                made.append(str(path))
            if not made:
                raise RpcError("admin.apps.missing")
            return message("admin.apps.done", path="  ·  ".join(made))

        return self.jobs.start(work)

    def rpc_open_folder(self, params) -> bool:
        if _text(params, "kind") == "apps":
            from zonetrading_server.desktop_actions import open_folder

            open_folder(Path(self.data_dir) / "apps")
            return True
        return super().rpc_open_folder(params)
