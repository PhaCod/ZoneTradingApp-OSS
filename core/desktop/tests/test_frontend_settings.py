"""Old config survives reinstall, but cannot hide the current packaged UI."""

import json
import os
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from zonetrading_server.settings import load_settings
from BE import frontend_paths, runtime_config


class FrontendSettingsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.config = self.root / "config.json"
        self.bundle = self.root / "New app" / "_internal"
        self.site = self.bundle / "frontend"
        self.site.mkdir(parents=True)
        (self.site / "index.html").write_text("<html>new app</html>")
        fake_sys = SimpleNamespace(
            frozen=True,
            _MEIPASS=str(self.bundle),
            executable=str(self.root / "New app" / "ZoneTradingServer.exe"),
        )
        for mock in (
            patch.object(frontend_paths, "sys", fake_sys),
            patch("zonetrading_server.settings.is_frozen", return_value=True),
            patch.dict(
                os.environ,
                {
                    runtime_config.DATA_DIR_ENV: str(self.root),
                    runtime_config.CONFIG_ENV: str(self.config),
                },
                clear=True,
            ),
        ):
            mock.start()
            self.addCleanup(mock.stop)

    def test_stale_config_recovers_without_rewriting_any_user_settings(self):
        original = {
            "frontendDir": str(self.root / "Deleted app" / "frontend"),
            "mt5Instances": [],
            "customSection": {"keep": True},
        }
        self.config.write_text(json.dumps(original))
        before = self.config.read_bytes()
        settings = load_settings(str(self.root))
        self.assertEqual(settings.runtime.frontend_dir, self.site)
        self.assertIn("bundled frontend", settings.frontend_warning)
        self.assertEqual(self.config.read_bytes(), before)
        self.assertEqual(settings.raw, original)
        exported = {}
        runtime_config.apply_environment(settings.runtime, exported)
        self.assertEqual(exported[runtime_config.FRONTEND_ENV], str(self.site))

    def test_environment_and_cli_stale_paths_recover_but_valid_custom_cli_wins(self):
        self.config.write_text("{}")
        with patch.dict(
            os.environ, {runtime_config.FRONTEND_ENV: str(self.root / "old-env")}
        ):
            self.assertEqual(
                load_settings(str(self.root)).runtime.frontend_dir, self.site
            )
        self.assertEqual(
            load_settings(
                str(self.root), frontend_dir=str(self.root / "old-cli")
            ).runtime.frontend_dir,
            self.site,
        )
        custom = self.root / "Custom site"
        custom.mkdir()
        (custom / "index.html").write_text("custom")
        self.assertEqual(
            load_settings(
                str(self.root), frontend_dir=str(custom)
            ).runtime.frontend_dir,
            custom,
        )


if __name__ == "__main__":
    unittest.main()
