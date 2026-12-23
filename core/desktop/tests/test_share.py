"""Quick tunnel URL parsing, process lifecycle (fake binary) and sharing policy."""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from tests.fake_cloudflared import SAMPLE_FAIL, SAMPLE_OK
from zonetrading_server import tunnel
from zonetrading_server.i18n import STRINGS
from zonetrading_server.share import ShareService, qr_image
from zonetrading_server.tunnel import TunnelController, TunnelState, TunnelStatus

FAKE = Path(__file__).with_name("fake_cloudflared.py")


def fake_popen(mode):
    def popen(args, **kwargs):
        return subprocess.Popen([sys.executable, str(FAKE), mode, *args[1:]], **kwargs)

    return popen


class UrlParsingTests(unittest.TestCase):
    def test_sample_logs(self):
        found = [tunnel.parse_tunnel_url(line) for line in SAMPLE_OK]
        self.assertEqual(
            [url for url in found if url],
            ["https://hotels-toolbar-times-drives.trycloudflare.com"],
        )
        self.assertEqual([tunnel.parse_tunnel_url(x) for x in SAMPLE_FAIL], [None] * 2)
        self.assertIsNone(tunnel.parse_tunnel_url("https://example.com"))
        self.assertIsNone(tunnel.parse_tunnel_url(""))

    def test_command_and_lookup(self):
        self.assertEqual(
            tunnel.tunnel_command(Path("cf.exe"), 3005)[1:],
            [
                "tunnel",
                "--no-autoupdate",
                "--protocol",
                "http2",
                "--edge-ip-version",
                "4",
                "--url",
                "http://127.0.0.1:3005",
            ],
        )
        with tempfile.TemporaryDirectory() as directory:
            native = Path(directory) / "cloudflared"
            native.write_bytes(b"x")
            found = tunnel.find_cloudflared({tunnel.CLOUDFLARED_ENV: str(native)})
            self.assertEqual(found, native)


class LifecycleTests(unittest.TestCase):
    def controller(self, mode):
        return TunnelController(lambda: FAKE, fake_popen(mode))

    def test_start_online_restart_and_stop(self):
        control = self.controller("ok")
        seen = []
        control.subscribe(seen.append)
        self.assertTrue(control.start(3005))
        status = control.wait_for({TunnelState.ONLINE, TunnelState.ERROR}, 20)
        self.assertEqual(status.state, TunnelState.ONLINE)
        self.assertEqual(
            status.url, "https://hotels-toolbar-times-drives.trycloudflare.com"
        )
        self.assertEqual(status.port, 3005)
        self.assertIn("url argument: http://127.0.0.1:3005", "\n".join(control.recent))
        first = control._process
        control.restart(3010)
        status = control.wait_for({TunnelState.ONLINE}, 20)
        self.assertEqual(status.port, 3010)
        self.assertIsNotNone(first.poll())  # the old process was stopped
        process = control._process
        control.stop()
        self.assertEqual(control.status.state, TunnelState.STOPPED)
        self.assertIsNotNone(process.poll())
        self.assertIn(TunnelState.STARTING, [item.state for item in seen])

    def test_failure_reports_error_detail(self):
        control = self.controller("fail")
        control.start(3005)
        status = control.wait_for({TunnelState.ERROR}, 20)
        self.assertEqual(status.state, TunnelState.ERROR)
        self.assertIn("failed to request quick Tunnel", status.detail)

    def test_missing_binary(self):
        control = TunnelController(lambda: None)
        self.assertFalse(control.start(3005))
        self.assertEqual(
            control.status, TunnelStatus(TunnelState.ERROR, "", 3005, "missing")
        )


class FakeTunnel:
    def __init__(self):
        self.status = TunnelStatus(TunnelState.STOPPED)
        self.calls = []
        self.listeners = []

    @property
    def active(self):
        return self.status.state in (TunnelState.STARTING, TunnelState.ONLINE)

    def subscribe(self, listener):
        self.listeners.append(listener)

    def start(self, port):
        self.calls.append(("start", port))
        self.status = TunnelStatus(
            TunnelState.ONLINE, "https://a.trycloudflare.com", port
        )
        return True

    def restart(self, port):
        self.calls.append(("restart", port))
        self.status = TunnelStatus(
            TunnelState.ONLINE, "https://b.trycloudflare.com", port
        )
        return True

    def stop(self):
        self.calls.append(("stop",))
        self.status = TunnelStatus(TunnelState.STOPPED)


class FakeController:
    def __init__(self):
        self.port = 3000
        self.listeners = []

    def subscribe(self, listener):
        self.listeners.append(listener)


class FakeSettings:
    def __init__(self, path, launcher):
        self.config_path = path
        self._launcher = launcher

    @property
    def launcher(self):
        return dict(self._launcher)

    def update(self, **values):
        self._launcher.update(values)


class Running:
    class state:
        value = "running"


class ShareServiceTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.config = Path(self.directory.name) / "config.json"
        self.config.write_text(json.dumps({"guestAccess": True}), "utf-8")
        self.env = {"ZONETRADING_GUEST_ACCESS": "true"}
        self.tunnel = FakeTunnel()
        self.controller = FakeController()
        self.settings = FakeSettings(self.config, {})
        self.share = ShareService(self.tunnel, self.controller, self.settings, self.env)

    def tearDown(self):
        self.share.shutdown()
        self.directory.cleanup()

    def test_defaults(self):
        self.assertFalse(self.share.auto_start)
        self.assertTrue(self.share.disable_guest)

    def test_guest_disabled_while_sharing_and_restored(self):
        self.share.enable()
        self.assertEqual(self.env["ZONETRADING_GUEST_ACCESS"], "false")
        self.assertFalse(self.share.guest_access_effective())
        self.share.disable()
        self.assertEqual(self.env["ZONETRADING_GUEST_ACCESS"], "true")
        self.assertEqual(
            json.loads(self.config.read_text("utf-8")), {"guestAccess": True}
        )

    def test_keep_guest_when_option_off_and_error_restores(self):
        self.share.set_preferences(disable_guest=False)
        self.share.enable()
        self.assertEqual(self.env["ZONETRADING_GUEST_ACCESS"], "true")
        self.share.set_preferences(disable_guest=True)  # toggled while sharing
        self.assertEqual(self.env["ZONETRADING_GUEST_ACCESS"], "false")
        for listener in self.tunnel.listeners:
            listener(TunnelStatus(TunnelState.ERROR, detail="x"))
        self.assertEqual(self.env["ZONETRADING_GUEST_ACCESS"], "true")

    def test_tunnel_follows_server_port(self):
        self.share.enable()
        self.controller.port = 3007
        for listener in self.controller.listeners:
            listener(Running())
        self.assertEqual(self.tunnel.calls[-1], ("restart", 3007))
        self.share.disable()
        self.controller.port = 3008
        for listener in self.controller.listeners:
            listener(Running())
        self.assertEqual(self.tunnel.calls[-1], ("stop",))

    def test_live_origin_tracks_only_the_online_share_and_is_revoked(self):
        from BE.live_trading import check_origin
        from fastapi import HTTPException

        first, second = "https://a.trycloudflare.com", "https://b.trycloudflare.com"
        with self.assertRaises(HTTPException):
            check_origin(first)
        self.share.enable()
        check_origin(first)
        with self.assertRaises(HTTPException):
            check_origin("https://unrelated.trycloudflare.com")
        self.controller.port = 3007
        self.share._on_server_status(Running())
        check_origin(second)
        with self.assertRaises(HTTPException):
            check_origin(first)
        self.share.disable()
        with self.assertRaises(HTTPException):
            check_origin(second)

    def test_origin_is_removed_on_starting_error_and_stopped(self):
        from BE.live_trading import check_origin
        from fastapi import HTTPException

        for state in (TunnelState.STARTING, TunnelState.ERROR, TunnelState.STOPPED):
            self.share.enable()
            check_origin("https://a.trycloudflare.com")
            self.share._on_tunnel_status(TunnelStatus(state))
            with self.assertRaises(HTTPException):
                check_origin("https://a.trycloudflare.com")

    def test_qr_and_strings(self):
        image = qr_image("https://hotels-toolbar-times-drives.trycloudflare.com", box=2)
        self.assertGreater(image.width, 40)
        self.assertEqual(image.getpixel((0, 0)), 255)  # quiet zone is white
        for language in ("vi", "en"):
            self.assertIn("share.enable", STRINGS[language])
            self.assertIn("share.disable_guest", STRINGS[language])


if __name__ == "__main__":
    unittest.main()
