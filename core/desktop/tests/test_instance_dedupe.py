"""One source of truth for MT5 instances: no duplicates, listeners refresh."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock

from zonetrading_server.mt5.instances import (
    InstanceError,
    Mt5Instance,
    merge_duplicates,
)
from zonetrading_server.mt5.secret_store import SecretStore
from zonetrading_server.mt5.service import Mt5Service


class InstanceDedupeTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name).resolve()
        self.config = self.root / "config.json"
        self.terminal = self.root / "MT5 A" / "terminal64.exe"
        self.terminal.parent.mkdir()
        self.terminal.write_bytes(b"dummy")
        self.config.write_text(json.dumps({"port": 3000}), "utf-8")

    def service(self):
        return Mt5Service(
            self.config,
            self.root,
            manager=Mock(),
            secrets=SecretStore(self.root, use_dpapi=False),
        )

    def instance(self, instance_id, name="MT5", path=None, **extra):
        return Mt5Instance(
            id=instance_id, name=name, terminalPath=str(path or self.terminal), **extra
        )

    def test_wizard_then_tab_create_updates_instead_of_duplicating(self):
        service = self.service()
        seen = []
        service.subscribe(lambda: seen.append(len(service.instances())))
        first = service.save(
            self.instance("wiz1", login=5, server="Broker-Demo"), "secret-pass"
        )
        # The same terminal added again from the MT5 tab (new id, other case).
        again = self.instance(
            "tab2",
            name="MT5",
            path=str(self.terminal).upper(),
            login=5,
            server="Broker-Demo",
        )
        saved = service.save(again, None)
        self.assertEqual(saved.id, first.id)
        rows = service.instances()
        self.assertEqual([row.id for row in rows], ["wiz1"])
        self.assertTrue(rows[0].passwordSecret)  # stored secret kept
        self.assertEqual(seen, [1, 1])  # every save notified the tab

    def test_names_are_unique_and_editing_onto_another_path_is_refused(self):
        service = self.service()
        other = self.root / "MT5 B" / "terminal64.exe"
        other.parent.mkdir()
        other.write_bytes(b"dummy")
        service.save(self.instance("aaa"), None)
        second = service.save(self.instance("bbb", path=other), None)
        self.assertEqual(second.name, "MT5 (2)")
        with self.assertRaises(InstanceError) as caught:
            service.save(self.instance("bbb", name="B", path=self.terminal), None)
        self.assertEqual(caught.exception.key, "mt5.error.duplicate_path")

    def test_existing_duplicates_are_merged_on_load_keeping_secrets(self):
        rows = [
            self.instance("first", autostart=False).to_json(),
            self.instance(
                "second",
                name="MT5 copy",
                login=7,
                server="S-1",
                passwordSecret="TOKEN",
                autostart=True,
            ).to_json(),
        ]
        self.config.write_text(json.dumps({"mt5Instances": rows}), "utf-8")
        service = self.service()
        kept = service.instances()
        self.assertEqual(len(kept), 1)
        self.assertEqual(kept[0].id, "first")
        self.assertEqual((kept[0].login, kept[0].server), (7, "S-1"))
        self.assertEqual(kept[0].passwordSecret, "TOKEN")
        self.assertTrue(kept[0].autostart)
        saved = json.loads(self.config.read_text("utf-8"))["mt5Instances"]
        self.assertEqual(len(saved), 1)

    def test_merge_keeps_distinct_terminals(self):
        a = self.instance("a")
        b = self.instance("b", path=self.root / "Other" / "terminal64.exe")
        items, merged = merge_duplicates([a, b])
        self.assertEqual([item.id for item in items], ["a", "b"])
        self.assertEqual(merged, {})


if __name__ == "__main__":
    unittest.main()
