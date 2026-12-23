"""Core serves a built frontend on the same app without shadowing API routes."""

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

from BE import app as bridge

INDEX = "<!doctype html><main>ZoneTrading</main>"


class FrontendHostingTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        root = Path(self.directory.name)
        self.dist = root / "dist"
        (self.dist / "assets").mkdir(parents=True)
        (self.dist / "index.html").write_text(INDEX, encoding="utf-8")
        (self.dist / "assets" / "index-abc123.js").write_text(
            "export {};", encoding="utf-8"
        )
        (self.dist / "favicon.svg").write_text("<svg/>", encoding="utf-8")
        self.empty = root / "missing"
        environment = patch.dict(
            os.environ, {"OPENCHARTS_USERS_DB": str(root / "accounts.sqlite3")}
        )
        environment.start()
        self.addCleanup(environment.stop)
        self.client = TestClient(bridge.app)

    def serve(self, directory: Path):
        patcher = patch.object(bridge, "_frontend_dist", directory)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_root_and_spa_routes_fall_back_to_index_without_cache(self):
        self.serve(self.dist)
        for path in ("/", "/chart", "/chart/XAUUSD/1h", "/ui-lab"):
            response = self.client.get(path)
            self.assertEqual(response.status_code, 200, path)
            self.assertEqual(response.text, INDEX, path)
            self.assertEqual(response.headers["cache-control"], "no-cache", path)

    def test_hashed_assets_are_long_cached_and_root_files_are_not(self):
        self.serve(self.dist)
        asset = self.client.get("/assets/index-abc123.js")
        self.assertEqual(asset.status_code, 200)
        self.assertIn("immutable", asset.headers["cache-control"])
        self.assertIn("javascript", asset.headers["content-type"])
        icon = self.client.get("/favicon.svg")
        self.assertEqual(icon.headers["cache-control"], "no-cache")
        self.assertEqual(self.client.get("/assets/missing.js").status_code, 404)

    def test_api_docs_and_unknown_api_paths_are_not_shadowed(self):
        self.serve(self.dist)
        design = self.client.get("/api/application/design")
        self.assertEqual(design.status_code, 200)
        self.assertIn("application/json", design.headers["content-type"])
        missing = self.client.get("/api/does-not-exist")
        self.assertEqual(missing.status_code, 404)
        self.assertNotIn("ZoneTrading</main>", missing.text)
        self.assertEqual(self.client.get("/ws/unknown").status_code, 404)
        self.assertIn("openapi", self.client.get("/openapi.json").text)
        self.assertNotIn("ZoneTrading</main>", self.client.get("/docs").text)

    def test_hosting_is_disabled_without_a_frontend_build(self):
        self.serve(self.empty)
        self.assertEqual(self.client.get("/").status_code, 404)
        self.assertEqual(self.client.get("/chart").status_code, 404)
        self.assertEqual(self.client.get("/api/application/design").status_code, 200)


if __name__ == "__main__":
    unittest.main()
