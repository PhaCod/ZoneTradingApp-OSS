import tempfile
import unittest
from pathlib import Path

from BE.static_site import resolve_frontend_file


class StaticSiteTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        (self.root / "index.html").write_text("<main>OpenCharts</main>", encoding="utf-8")
        (self.root / "assets").mkdir()
        (self.root / "assets" / "app.js").write_text("console.log('app')", encoding="utf-8")

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_serves_existing_files_and_spa_routes(self):
        self.assertEqual(resolve_frontend_file("", self.root), self.root / "index.html")
        self.assertEqual(resolve_frontend_file("assets/app.js", self.root), self.root / "assets" / "app.js")
        self.assertEqual(resolve_frontend_file("trading/chart", self.root), self.root / "index.html")

    def test_unknown_assets_and_api_or_websocket_paths_do_not_fall_back_to_html(self):
        self.assertIsNone(resolve_frontend_file("assets/missing.js", self.root))
        self.assertIsNone(resolve_frontend_file("api/unknown", self.root))
        self.assertIsNone(resolve_frontend_file("ws/unknown", self.root))

    def test_rejects_paths_escaping_the_site_root(self):
        self.assertIsNone(resolve_frontend_file("../outside.txt", self.root))


if __name__ == "__main__":
    unittest.main()
