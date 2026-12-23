"""Portable frontend discovery with no running server, MT5 or account database."""

import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from BE import frontend_paths
from BE import app


class FrontendPathTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.app = self.root / "Moved app with spaces"
        self.bundle = self.app / "_internal"
        self.fake_sys = SimpleNamespace(
            frozen=True,
            _MEIPASS=str(self.bundle),
            executable=str(self.app / "ZoneTradingServer.exe"),
        )
        self.patch_sys = patch.object(frontend_paths, "sys", self.fake_sys)
        self.patch_sys.start()
        self.addCleanup(self.patch_sys.stop)

    def site(self, folder):
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "index.html").write_text("<html>built app</html>", encoding="utf-8")
        return folder

    def test_stale_override_recovers_to_this_apps_bundle(self):
        bundled = self.site(self.bundle / "frontend")
        stale = self.root / "Deleted old install" / "frontend"
        self.assertEqual(frontend_paths.resolve_frontend_dir(stale), bundled)
        self.assertEqual(frontend_paths.resolve_frontend_dir(), bundled)

    def test_valid_explicit_custom_site_is_preserved(self):
        self.site(self.bundle / "frontend")
        custom = self.site(self.root / "Custom web build")
        self.assertEqual(frontend_paths.resolve_frontend_dir(custom), custom)

    def test_executable_relative_fallback_works_without_meipass(self):
        bundled = self.site(self.bundle / "frontend")
        del self.fake_sys._MEIPASS
        self.assertEqual(frontend_paths.resolve_frontend_dir(), bundled)
        legacy = self.site(self.app / "frontend")
        (bundled / "index.html").unlink()
        self.assertEqual(frontend_paths.resolve_frontend_dir(), legacy)

    def test_missing_bundle_is_not_replaced_by_an_unrelated_site(self):
        unrelated = self.site(self.root / "frontend")
        self.assertNotEqual(frontend_paths.resolve_frontend_dir(), unrelated)
        message = frontend_paths.missing_frontend_detail()
        self.assertIn("_internal/frontend", message)
        self.assertNotIn("npm", message)
        self.assertNotIn(str(self.root), message)

    def test_source_mode_preserves_explicit_failure_and_sibling_default(self):
        self.fake_sys.frozen = False
        source = self.site(self.root / "ZoneTrading" / "dist")
        missing = self.root / "Incorrect explicit site"
        with patch.object(frontend_paths, "DEFAULT_FRONTEND_DIR", source):
            self.assertEqual(frontend_paths.resolve_frontend_dir(), source)
            self.assertEqual(frontend_paths.resolve_frontend_dir(missing), missing)
        self.assertIn(
            "npm run build in ZoneTrading", frontend_paths.missing_frontend_detail()
        )

    def test_actual_route_does_not_turn_api_or_ws_misses_into_frontend_errors(self):
        from fastapi import HTTPException

        missing = self.root / "Missing frontend"
        with patch.object(app, "_frontend_dist", missing):
            for path in ("api/missing", "ws/missing"):
                with self.assertRaises(HTTPException) as error:
                    app.frontend(path)
                self.assertEqual(error.exception.detail, "Not Found")
            with self.assertRaises(HTTPException) as error:
                app.frontend("chart")
            self.assertIn("_internal/frontend", error.exception.detail)
        bundled = self.site(self.bundle / "frontend")
        with patch.object(app, "_frontend_dist", bundled):
            response = app.frontend("chart")
            self.assertEqual(response.path, bundled / "index.html")


if __name__ == "__main__":
    unittest.main()
