import json
import tempfile
import unittest
from pathlib import Path

from BE import runtime_config
from BE.runtime_config import BE_DIR, load


class RuntimeConfigTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)

    def test_defaults_keep_the_legacy_development_layout(self):
        config = load(environ={})
        self.assertIsNone(config.data_dir)
        self.assertEqual(
            (config.host, config.port, config.log_level), ("127.0.0.1", 3000, "INFO")
        )
        self.assertEqual(config.users_db, BE_DIR / "opencharts-users.sqlite3")
        self.assertEqual(config.news_archive_dir, BE_DIR / ".forex_factory_archive")
        self.assertEqual(config.breakeven_file, BE_DIR / ".breakeven_triggers.json")
        self.assertIsNone(config.frontend_dir)
        self.assertIsNone(config.config_path)

    def test_data_dir_default_derives_every_runtime_path(self):
        config = load(environ={}, default_data_dir=self.root)
        self.assertEqual(config.users_db, self.root / "opencharts-users.sqlite3")
        self.assertEqual(config.news_archive_dir, self.root / "news-archive")
        self.assertEqual(config.logs_dir, self.root / "logs")
        self.assertEqual(config.backups_dir, self.root / "backups")
        self.assertEqual(config.config_path, self.root / "config.json")

    def test_environment_wins_over_config_file_over_defaults(self):
        (self.root / "config.json").write_text(
            json.dumps({"port": 4100, "host": "0.0.0.0", "logLevel": "debug"}),
            encoding="utf-8",
        )
        from_file = load(environ={}, default_data_dir=self.root)
        self.assertEqual(
            (from_file.host, from_file.port, from_file.log_level),
            ("0.0.0.0", 4100, "DEBUG"),
        )
        overridden = load(
            environ={
                "ZONETRADING_PORT": "4200",
                "OPENCHARTS_USERS_DB": str(self.root / "legacy.sqlite3"),
            },
            default_data_dir=self.root,
        )
        self.assertEqual(overridden.port, 4200)
        self.assertEqual(overridden.host, "0.0.0.0")
        self.assertEqual(overridden.users_db, self.root / "legacy.sqlite3")

    def test_invalid_values_and_files_fall_back_to_defaults(self):
        (self.root / "config.json").write_text("{broken", encoding="utf-8")
        config = load(
            environ={"ZONETRADING_PORT": "99999", "ZONETRADING_LOG_LEVEL": "loud"},
            default_data_dir=self.root,
        )
        self.assertEqual((config.port, config.log_level), (3000, "INFO"))

    def test_apply_environment_exports_backwards_compatible_names(self):
        config = load(
            environ={"ZONETRADING_FRONTEND_DIST": str(self.root / "dist")},
            default_data_dir=self.root / "data",
        )
        environ: dict[str, str] = {}
        runtime_config.apply_environment(config, environ)
        self.assertTrue((self.root / "data").is_dir())
        self.assertEqual(
            environ["OPENCHARTS_USERS_DB"],
            str(self.root / "data" / "opencharts-users.sqlite3"),
        )
        self.assertEqual(
            environ["ZONETRADING_NEWS_ARCHIVE_DIR"],
            str(self.root / "data" / "news-archive"),
        )
        self.assertEqual(environ["ZONETRADING_FRONTEND_DIST"], str(self.root / "dist"))
        self.assertNotIn("MT5_PATH", environ)

    def test_write_config_file_round_trips_unknown_keys(self):
        path = self.root / "nested" / "config.json"
        runtime_config.write_config_file(
            path, {"port": 3005, "launcher": {"language": "vi"}}
        )
        self.assertEqual(
            runtime_config.read_config_file(path)["launcher"], {"language": "vi"}
        )


if __name__ == "__main__":
    unittest.main()
