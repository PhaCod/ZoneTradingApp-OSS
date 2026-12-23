"""Backup/restore, scheduling, export/import on temporary Core databases."""

import json
import os
import sqlite3
import tempfile
import unittest
import zipfile
from datetime import datetime
from pathlib import Path
from unittest import mock

from zonetrading_server import data_tools
from zonetrading_server.environment import ensure_core_importable

ensure_core_importable()

from BE import account_drawings, user_access, workspace_storage  # noqa: E402


def document(name="Research"):
    """A minimal valid WorkspaceDocument (shape from BE/test_workspaces.py)."""

    return {
        "version": 2,
        "name": name,
        "layout": {
            "version": 1,
            "id": "layout-1",
            "name": name,
            "arrangement": "1",
            "activePaneId": "chart-1",
            "panes": [
                {
                    "id": "chart-1",
                    "symbol": "XAUUSD",
                    "timeframe": "15m",
                    "chartType": "candles",
                    "settings": {"showBidLine": True},
                    "indicators": [],
                }
            ],
        },
    }


def template(name="Tpl"):
    layout = document(name)["layout"]
    return {
        "format": "zonetrading.layout-template",
        "version": 1,
        "name": name,
        "layout": layout,
    }


class Fixture:
    def __init__(self, root: Path) -> None:
        self.data = root / "data"
        self.data.mkdir()
        self.db = self.data / "opencharts-users.sqlite3"
        self.config = self.data / "config.json"
        self.config.write_text(
            json.dumps(
                {
                    "port": 3000,
                    "groqApiKey": "gsk_secret_value_123456",
                    "launcher": {"language": "vi"},
                    "mt5Instances": [
                        {"id": "a1", "name": "A", "passwordSecret": "BLOB", "login": 5}
                    ],
                }
            ),
            "utf-8",
        )
        news = self.data / "news-archive"
        news.mkdir()
        (news / "2026-11-29.json").write_text(
            json.dumps(
                {
                    "week": "2026-11-29",
                    "events": [
                        {
                            "title": "CPI",
                            "country": "USD",
                            "date": "2026-12-01",
                            "impact": "High",
                        }
                    ],
                }
            ),
            "utf-8",
        )
        (self.data / "breakeven-triggers.json").write_text("{}", "utf-8")
        (self.data / "mt5-secrets.key").write_bytes(b"secret-key-bytes")

    def seed(self):
        alice = user_access.create_user("alice@example.com", "correct horse 1")
        bob = user_access.create_user("bob@example.com", "correct horse 2")
        workspace_storage.save_record(
            "workspace_records", f"user:{alice.user_id}", "w1", 0, document("Main")
        )
        workspace_storage.save_record(
            "layout_templates", f"user:{alice.user_id}", "t1", 0, template()
        )
        with workspace_storage.connection() as db:
            account_drawings.ensure_table(db)
            db.execute(
                "INSERT INTO account_symbol_drawings VALUES(?,?,?,?,?)",
                (
                    alice.user_id,
                    "XAUUSD",
                    3,
                    json.dumps({"version": 1, "drawings": [{"id": "d1", "type": "x"}]}),
                    "2026-12-01T00:00:00+00:00",
                ),
            )
            db.execute("""CREATE TABLE IF NOT EXISTS trading_journal (
                owner_id TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL,
                created_at TEXT NOT NULL, PRIMARY KEY(owner_id,id))""")
            db.execute(
                "INSERT INTO trading_journal VALUES(?,?,?,?)",
                (
                    f"user:{alice.user_id}",
                    "j1",
                    json.dumps(
                        {
                            "accountId": "paper",
                            "symbolName": "XAUUSD",
                            "pnl": 12.5,
                            "tags": ["a", "b"],
                            "notes": "ok",
                        }
                    ),
                    "2026-12-01",
                ),
            )
            db.execute(
                "CREATE TABLE IF NOT EXISTS paper_trading_accounts "
                "(owner_id TEXT PRIMARY KEY, payload TEXT NOT NULL)"
            )
            db.execute(
                "INSERT INTO paper_trading_accounts VALUES(?,?)",
                (
                    f"user:{bob.user_id}",
                    json.dumps(
                        {
                            "history": [
                                {
                                    "id": 1,
                                    "symbolName": "EURUSD",
                                    "side": "LONG",
                                    "realizedPnl": -3,
                                }
                            ]
                        }
                    ),
                ),
            )
        return alice, bob


class DataToolsTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name).resolve()
        self.fx = Fixture(self.root)
        self.env = mock.patch.dict(
            os.environ,
            {
                "OPENCHARTS_USERS_DB": str(self.fx.db),
                "ZONETRADING_NEWS_ARCHIVE_DIR": str(self.fx.data / "news-archive"),
            },
        )
        self.env.start()
        user_access.invalidate_cache()
        self.alice, self.bob = self.fx.seed()

    def tearDown(self):
        self.env.stop()
        user_access.invalidate_cache()
        self.directory.cleanup()

    def backup(self, name="b.zip"):
        return data_tools.create_backup(
            self.fx.data, self.fx.config, self.root / "out" / name
        )

    def test_backup_contents_and_no_secrets(self):
        path = self.backup()
        with zipfile.ZipFile(path) as archive:
            names = set(archive.namelist())
            config = json.loads(archive.read("config.json"))
            raw = b"".join(archive.read(name) for name in names)
        self.assertIn("db/opencharts-users.sqlite3", names)
        self.assertIn("news-archive/2026-11-29.json", names)
        self.assertIn("files/breakeven-triggers.json", names)
        self.assertNotIn("files/mt5-secrets.key", names)
        self.assertNotIn("groqApiKey", config)
        self.assertNotIn("passwordSecret", config["mt5Instances"][0])
        self.assertEqual(config["mt5Instances"][0]["login"], 5)
        self.assertNotIn(b"gsk_secret_value", raw)
        self.assertNotIn(b"secret-key-bytes", raw)
        preview = data_tools.read_backup(path)
        self.assertEqual(preview.databases["opencharts-users.sqlite3"]["users"], 2)
        self.assertTrue(preview.created_at)

    def test_backup_is_consistent_while_writing(self):
        db = sqlite3.connect(self.fx.db)
        db.execute("BEGIN IMMEDIATE")
        db.execute("UPDATE users SET created_at='x'")  # uncommitted
        try:
            path = self.backup()
        finally:
            db.rollback()
            db.close()
        preview = data_tools.read_backup(path)
        self.assertEqual(preview.databases["opencharts-users.sqlite3"]["users"], 2)

    def test_tampered_or_unsafe_backups_are_refused(self):
        path = self.backup()
        bad = self.root / "bad.zip"
        with zipfile.ZipFile(path) as source, zipfile.ZipFile(bad, "w") as target:
            for name in source.namelist():
                data = source.read(name)
                if name == "config.json":
                    data = b"{}"
                target.writestr(name, data)
        with self.assertRaises(data_tools.DataError) as caught:
            data_tools.read_backup(bad)
        self.assertEqual(caught.exception.key, "data.error.checksum")
        evil = self.root / "evil.zip"
        with zipfile.ZipFile(evil, "w") as target:
            target.writestr(
                "manifest.json",
                json.dumps(
                    {
                        "format": "zonetrading-backup",
                        "formatVersion": 1,
                        "files": [{"path": "../x", "sha256": "", "size": 0}],
                    }
                ),
            )
            target.writestr("../x", b"")
        with self.assertRaises(data_tools.DataError):
            data_tools.read_backup(evil)

    def test_restore_makes_safety_backup_and_restarts(self):
        path = self.backup()
        user_access.delete_user(self.bob.user_id)
        (self.fx.data / "news-archive" / "2026-11-29.json").unlink()
        calls = []
        current = json.loads(self.fx.config.read_text("utf-8"))
        current["port"] = 3999
        self.fx.config.write_text(json.dumps(current), "utf-8")
        safety = data_tools.restore_backup(
            path,
            self.fx.data,
            self.fx.config,
            self.root / "backups",
            stop_server=lambda: calls.append("stop"),
            start_server=lambda: calls.append("start"),
        )
        self.assertEqual(calls, ["stop", "start"])
        self.assertTrue(safety.name.startswith("zonetrading-pre-restore-"))
        user_access.invalidate_cache()
        emails = [u["email"] for u in data_tools.list_users(self.fx.db)]
        self.assertEqual(emails, ["alice@example.com", "bob@example.com"])
        self.assertTrue((self.fx.data / "news-archive" / "2026-11-29.json").is_file())
        restored = json.loads(self.fx.config.read_text("utf-8"))
        self.assertEqual(restored["port"], 3000)
        self.assertEqual(restored["groqApiKey"], "gsk_secret_value_123456")
        self.assertEqual(restored["mt5Instances"][0]["passwordSecret"], "BLOB")
        # The safety copy holds the pre-restore state (bob deleted).
        preview = data_tools.read_backup(safety)
        self.assertEqual(preview.databases["opencharts-users.sqlite3"]["users"], 1)

    def test_restart_happens_even_when_restore_fails(self):
        calls = []
        with self.assertRaises(data_tools.DataError):
            data_tools.restore_backup(
                self.root / "missing.zip",
                self.fx.data,
                self.fx.config,
                self.root / "backups",
                stop_server=lambda: calls.append("stop"),
                start_server=lambda: calls.append("start"),
            )
        self.assertEqual(calls, [])  # refused before stopping anything

    def test_schedule_retention_and_due(self):
        settings = data_tools.BackupSettings(enabled=True, time="03:00")
        self.assertFalse(data_tools.due(settings, datetime(2026, 12, 5, 2, 59)))
        self.assertTrue(data_tools.due(settings, datetime(2026, 12, 5, 3, 0)))
        settings.lastRun = "2026-12-05T03:00:05"
        self.assertFalse(data_tools.due(settings, datetime(2026, 12, 5, 23, 0)))
        self.assertTrue(data_tools.due(settings, datetime(2026, 12, 6, 3, 1)))
        startup = data_tools.BackupSettings(enabled=True, mode="startup")
        self.assertTrue(data_tools.due(startup, datetime.now(), startup=True))
        self.assertFalse(data_tools.due(startup, datetime.now()))
        self.assertFalse(
            data_tools.due(data_tools.BackupSettings(), datetime.now(), True)
        )

        class Settings:
            config_path = self.fx.config
            values = {
                "backup": {
                    "enabled": True,
                    "mode": "startup",
                    "retention": 2,
                    "folder": str(self.root / "auto"),
                }
            }

            @property
            def launcher(inner):
                return dict(inner.values)

            def update(inner, **values):
                inner.values.update(values)

        clock = iter(datetime(2026, 12, day, 4, 0) for day in range(1, 30))
        scheduler = data_tools.BackupScheduler(
            Settings(), self.fx.data, clock=lambda: next(clock)
        )
        for _ in range(4):
            self.assertIsNotNone(scheduler.check(startup=True))
        kept = sorted(p.name for p in (self.root / "auto").glob("*.zip"))
        self.assertEqual(len(kept), 2)
        self.assertTrue(all(name.startswith("zonetrading-auto-") for name in kept))
        self.assertTrue(Settings.values["backup"]["lastRun"])

    def test_exports(self):
        exported = data_tools.export_documents(self.fx.db)
        alice = next(u for u in exported["users"] if u["email"] == "alice@example.com")
        self.assertEqual(len(alice["workspaces"]), 1)
        self.assertEqual(len(alice["templates"]), 1)
        self.assertEqual(alice["drawings"][0]["symbol"], "XAUUSD")
        only_bob = data_tools.export_documents(self.fx.db, ["BOB@example.com"])
        self.assertEqual([u["email"] for u in only_bob["users"]], ["bob@example.com"])
        journal = data_tools.export_journal_csv(self.fx.db).splitlines()
        self.assertTrue(journal[0].startswith("owner,id,createdAt,accountId"))
        self.assertIn("alice@example.com,j1,2026-12-01,paper", journal[1])
        self.assertIn("a;b", journal[1])
        history = data_tools.export_trade_history_csv(self.fx.db).splitlines()
        self.assertIn("bob@example.com,1,EURUSD,LONG", history[1])
        news_csv = data_tools.export_news(self.fx.data / "news-archive", True)
        self.assertIn("2026-11-29,CPI,USD,2026-12-01,High", news_csv)
        news = json.loads(data_tools.export_news(self.fx.data / "news-archive", False))
        self.assertEqual(news["events"][0]["title"], "CPI")

    def test_import_preview_and_creates_new_records_only(self):
        exported = data_tools.export_documents(self.fx.db)
        exported["users"].append({"email": "nobody@example.com", "workspaces": [{}]})
        alice = exported["users"][0]
        alice["drawings"][0]["document"]["drawings"].append({"id": "d2", "type": "y"})
        path = self.root / "export.json"
        path.write_text(json.dumps(exported), "utf-8")
        plan = data_tools.read_export(path, self.fx.db)
        self.assertEqual(
            [(u.email, bool(u.user_id)) for u in plan.users],
            [
                ("alice@example.com", True),
                ("bob@example.com", True),
                ("nobody@example.com", False),
            ],
        )
        result = data_tools.apply_import(plan)
        self.assertEqual((result.workspaces, result.templates), (1, 1))
        self.assertEqual((result.drawings_added, result.drawings_skipped), (1, 1))
        self.assertEqual(result.skipped_users, ["nobody@example.com"])
        owner = f"user:{self.alice.user_id}"
        records = workspace_storage.list_records("workspace_records", owner)
        self.assertEqual(len(records), 2)
        original = next(r for r in records if r["id"] == "w1")
        self.assertEqual(original["revision"], 1)  # untouched
        copy = next(r for r in records if r["id"] != "w1")
        self.assertEqual(copy["revision"], 1)
        self.assertEqual(copy["document"]["name"], "Main (import)")
        with workspace_storage.connection() as db:
            row = db.execute(
                "SELECT * FROM account_symbol_drawings WHERE user_id=?",
                (self.alice.user_id,),
            ).fetchone()
        self.assertEqual(row["revision"], 4)
        ids = [d["id"] for d in json.loads(row["payload"])["drawings"]]
        self.assertEqual(ids, ["d1", "d2"])

    def test_not_an_export(self):
        path = self.root / "x.json"
        path.write_text("{}", "utf-8")
        with self.assertRaises(data_tools.DataError):
            data_tools.read_export(path, self.fx.db)


if __name__ == "__main__":
    unittest.main()
