"""Detached lifecycle tests use a local fake child, never Cloudflare or MT5."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from zonetrading_server.environment import ensure_core_importable

ensure_core_importable()

from zonetrading_server.tunnel import TunnelState
from zonetrading_server.tunnel_session import (
    PersistentTunnelController,
    process_identity,
)
from tests.test_share import FAKE, fake_popen, FakeController, FakeSettings
from zonetrading_server.share import ShareService


class PersistentTunnelTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.folder = Path(self.temp.name)
        self.control = PersistentTunnelController(
            self.folder, lambda: FAKE, fake_popen("ok")
        )
        self.addCleanup(self.cleanup)

    def cleanup(self):
        if not self.control._detached:
            self.control.stop()
        process = self.control._process
        if process is not None and process.poll() is None:
            process.terminate()
            process.wait(5)

    def start(self):
        self.assertTrue(self.control.start(3109))
        self.assertEqual(
            self.control.wait_for({TunnelState.ONLINE, TunnelState.ERROR}, 8).state,
            TunnelState.ONLINE,
        )

    def test_detach_reopen_preserves_pid_url_and_stop_removes_saved_session(self):
        self.start()
        pid = self.control._session["pid"]
        url = self.control.status.url
        self.control.detach()
        again = PersistentTunnelController(self.folder, lambda: None)
        self.addCleanup(again.stop)
        self.assertEqual(again.status.url, url)
        self.assertEqual(again._session["pid"], pid)
        self.assertTrue(again.start(3109))
        again.stop()
        self.control._process.wait(5)
        self.assertFalse(again.file.exists())
        self.assertIsNotNone(self.control._process.poll())

    def test_another_live_launcher_cannot_stop_or_replace_the_session(self):
        self.start()
        other = PersistentTunnelController(self.folder, lambda: None)
        self.assertTrue(other.observer)
        self.assertFalse(other.start(3109))
        other.stop()
        self.assertTrue(self.control.exposing)
        self.assertTrue(self.control.file.exists())

    def test_port_change_does_not_replace_url_or_relax_guest_policy(self):
        self.start()
        first = self.control.status.url
        settings = FakeSettings(self.folder / "config.json", {"shareKeepRunning": True})
        settings.config_path.write_text('{"guestAccess":true}')
        env = {"ZONETRADING_GUEST_ACCESS": "true"}
        service = ShareService(self.control, FakeController(), settings, env)
        self.assertEqual(env["ZONETRADING_GUEST_ACCESS"], "false")
        self.assertFalse(self.control.restart(3110))
        self.assertEqual(self.control.status.detail, "port_changed")
        self.assertEqual(self.control.status.url, first)
        self.assertTrue(self.control.exposing)
        self.assertEqual(env["ZONETRADING_GUEST_ACCESS"], "false")
        self.assertTrue(self.control.start(3109))
        service.shutdown()
        self.assertTrue(self.control.exposing)
        self.assertTrue(self.control._detached)

    def test_explicit_disable_stops_even_when_keep_running_is_checked(self):
        self.start()
        settings = FakeSettings(self.folder / "config.json", {"shareKeepRunning": True})
        settings.config_path.write_text('{"guestAccess":true}')
        service = ShareService(self.control, FakeController(), settings, {})
        service.disable()
        self.assertFalse(self.control.exposing)
        self.assertEqual(self.control.status.state, TunnelState.STOPPED)

    def test_stale_pid_or_malformed_state_never_kills_an_unrelated_process(self):
        self.start()
        self.control.detach()
        saved = json.loads(self.control.file.read_text())
        saved["stamp"] = "wrong-creation-time"
        self.control.file.write_text(json.dumps(saved))
        other = PersistentTunnelController(self.folder, lambda: None)
        other.stop()
        self.assertIsNone(self.control._process.poll())
        self.control.file.write_text("not json")
        other = PersistentTunnelController(self.folder, lambda: None)
        self.assertEqual(other.status.detail, "session_invalid")
        self.assertFalse(other.start(3109))
        self.assertIsNone(self.control._process.poll())

    def test_borrowed_session_never_stops_legacy_process_on_disable_or_shutdown(self):
        self.start()
        saved = {**self.control._session, "parent": process_identity(os.getpid())}
        other = PersistentTunnelController(self.folder / "borrowed", borrowed=saved)
        other.stop()
        self.assertTrue(self.control.exposing)
        self.assertTrue(other.start(3109))
        other.detach()
        self.assertTrue(self.control.exposing)

    def test_actual_parent_exit_keeps_fake_tunnel_alive_and_recoverable(self):
        session = self.folder / "parent-exit"
        code = """
from pathlib import Path
import sys
from tests.test_share import FAKE, fake_popen
from zonetrading_server.tunnel_session import PersistentTunnelController
from zonetrading_server.tunnel import TunnelState
c = PersistentTunnelController(Path(sys.argv[1]), lambda: FAKE, fake_popen("ok"))
assert c.start(3109)
assert c.wait_for({TunnelState.ONLINE, TunnelState.ERROR}, 8).state == TunnelState.ONLINE
c.detach()
"""
        # Standalone launcher process exits while its fake cloudflared child lives.
        result = subprocess.run(
            [sys.executable, "-c", code, str(session)],
            capture_output=True,
            text=True,
            timeout=15,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        other = PersistentTunnelController(session, lambda: None)
        self.addCleanup(other.stop)
        self.assertTrue(other.exposing)
        self.assertEqual(other.status.state, TunnelState.ONLINE)
        other.stop()
