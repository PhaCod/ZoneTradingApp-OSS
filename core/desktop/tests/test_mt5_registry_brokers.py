"""Stale uninstall entries, registry cleanup and broker search.

The registry is always a fake: nothing here opens or changes the real one.
"""

import json
import re
import tempfile
import unittest
from pathlib import Path

from zonetrading_server.i18n import STRINGS
from zonetrading_server.mt5 import brokers, discovery, registry_cleanup, uninstaller
from zonetrading_server.mt5.registry_cleanup import (
    CleanupCancelled,
    CleanupDenied,
    CleanupRefused,
)

NATIVE = r"Software\Microsoft\Windows\CurrentVersion\Uninstall"
WOW = r"Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"


def touch(path: Path, data: bytes = b"x") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return path


class FakeRegistry:
    """``full key -> values``; records deletes, never touches winreg."""

    def __init__(self, keys: dict[str, dict]) -> None:
        self.keys = {k.lower(): dict(v) for k, v in keys.items()}
        self.deleted: list[str] = []
        self.deny = False

    def read_values(self, key):
        values = self.keys.get(key.full.lower())
        return None if values is None else dict(values)

    def delete(self, key):
        if self.deny:
            raise PermissionError("denied")
        if key.full.lower() not in self.keys:
            raise FileNotFoundError(key.full)
        del self.keys[key.full.lower()]
        self.deleted.append(key.full)

    def entries(self):
        return [{"_key": key, **values} for key, values in self.keys.items()]


class Fixture:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.valid = root / "Program Files" / "MetaTrader 5"
        touch(self.valid / "terminal64.exe")
        self.emptied = root / "MT5 emptied"
        touch(self.emptied / "Config" / "leftover.ini")
        self.gone = root / "D" / "MetaTrader 5 - 4"
        self.stale_key = f"HKLM\\{NATIVE}\\MetaTrader 5 - 4"
        self.stale_wow = f"HKLM\\{WOW}\\MetaTrader 5 - 2"
        self.stale_user = f"HKCU\\{NATIVE}\\MetaTrader 5 - 3"
        self.valid_key = f"HKLM\\{NATIVE}\\MetaTrader 5"
        self.other_key = f"HKLM\\{NATIVE}\\SomeApp"
        self.registry = FakeRegistry(
            {
                self.valid_key: {
                    "DisplayName": "MetaTrader 5",
                    "InstallLocation": str(self.valid),
                },
                self.stale_key: {
                    "DisplayName": "MetaTrader 5 - 4",
                    "InstallLocation": str(self.gone),
                    "UninstallString": f'"{self.gone / "uninstall.exe"}"',
                },
                self.stale_wow: {
                    "DisplayName": "MetaTrader 5 - 2",
                    "InstallLocation": str(self.emptied),
                },
                self.stale_user: {"DisplayName": "MetaTrader 5 - 3"},
                self.other_key: {
                    "DisplayName": "SomeApp",
                    "InstallLocation": str(root / "missing-app"),
                },
                f"HKLM\\{NATIVE}\\MetaTrader 4": {
                    "DisplayName": "MetaTrader 4",
                    "InstallLocation": str(root / "mt4"),
                },
            }
        )
        self.env = {
            "ProgramFiles": str(root / "Program Files"),
            "APPDATA": str(root / "AppData" / "Roaming"),
        }

    def discover(self):
        return discovery.discover(
            [],
            self.root / "AppData" / "Roaming" / "ZoneTrading",
            registry_reader=self.registry.entries,
            environ=self.env,
            process_lister=lambda: {},
            with_sizes=True,
        )


class StaleDiscoveryTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.fx = Fixture(Path(self.directory.name).resolve())

    def tearDown(self):
        self.directory.cleanup()

    def test_stale_entries_are_separate_and_missing_size_is_none(self):
        items = self.fx.discover()
        stale = [item for item in items if item.stale]
        normal = [item for item in items if not item.stale]
        self.assertEqual(
            sorted(item.registry_key.lower() for item in stale),
            sorted(
                key.lower()
                for key in (self.fx.stale_key, self.fx.stale_wow, self.fx.stale_user)
            ),
        )
        self.assertEqual([item.name for item in normal], ["MetaTrader 5"])
        self.assertGreater(normal[0].size, 0)
        for item in stale:
            self.assertIsNone(item.terminal_path)
            self.assertFalse(item.orphan)
            self.assertFalse(item.running)
        gone = next(i for i in stale if i.registry_key.endswith("5 - 4"))
        self.assertTrue(gone.missing)
        self.assertIsNone(gone.size)
        emptied = next(i for i in stale if i.registry_key.endswith("5 - 2"))
        self.assertFalse(emptied.missing)
        self.assertIsNotNone(emptied.size)
        self.assertIsNone(discovery.folder_size(self.fx.gone))
        self.assertIsNone(discovery.folder_size(None))
        # Stale entries come after real installs.
        self.assertFalse(items[0].stale)

    def test_uninstaller_refuses_stale_entries(self):
        stale = next(item for item in self.fx.discover() if item.stale)
        with self.assertRaises(uninstaller.UnsafePath) as caught:
            uninstaller.run_uninstaller(stale, silent=True, confirmed=True)
        self.assertEqual(caught.exception.reason, "stale_entry")


class RegistryCleanupTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.fx = Fixture(Path(self.directory.name).resolve())
        self.reg = self.fx.registry
        self.elevated: list[str] = []

    def tearDown(self):
        self.directory.cleanup()

    def clean(self, key, *, admin=False, wine=False, code=0):
        def elevate(full):
            self.elevated.append(full)
            if code == 0:
                registry_cleanup.helper_main(
                    [registry_cleanup.HELPER_FLAG, full], access=self.reg
                )
            return code

        return registry_cleanup.clean_registry_key(
            key, access=self.reg, admin=admin, wine=wine, elevate=elevate
        )

    def test_parse_key_accepts_only_standard_uninstall_paths(self):
        key = registry_cleanup.parse_key(f"HKEY_LOCAL_MACHINE\\{WOW.upper()}\\X 5")
        self.assertEqual(key.full, f"HKLM\\{WOW}\\X 5")
        for bad in (
            f"HKU\\{NATIVE}\\MetaTrader 5",
            f"HKLM\\Software\\Classes\\MetaTrader 5",
            f"HKLM\\{NATIVE}",
            f"HKLM\\{NATIVE}\\a\\b",
            f"HKLM\\{NATIVE}\\..",
            f'HKLM\\{NATIVE}\\Meta" /f',
            f"HKLM\\{NATIVE}\\a/b",
            f"HKLM\\{NATIVE}\\",
            "",
        ):
            with self.assertRaises(CleanupRefused, msg=bad):
                registry_cleanup.parse_key(bad)

    def test_hkcu_deleted_directly_without_elevation(self):
        self.clean(self.fx.stale_user)
        self.assertEqual(self.reg.deleted, [self.fx.stale_user])
        self.assertEqual(self.elevated, [])

    def test_hklm_elevates_and_helper_reverifies(self):
        self.clean(self.fx.stale_key)
        self.assertEqual(self.elevated, [self.fx.stale_key])
        self.assertEqual(self.reg.deleted, [self.fx.stale_key])

    def test_hklm_direct_when_admin_or_wine(self):
        self.clean(self.fx.stale_key, admin=True)
        self.clean(self.fx.stale_wow, wine=True)
        self.assertEqual(self.elevated, [])
        self.assertEqual(self.reg.deleted, [self.fx.stale_key, self.fx.stale_wow])

    def test_uac_cancel_and_helper_codes(self):
        with self.assertRaises(CleanupCancelled):
            self.clean(self.fx.stale_key, code=registry_cleanup.ERROR_CANCELLED)
        with self.assertRaises(CleanupRefused) as caught:
            self.clean(self.fx.stale_key, code=registry_cleanup.EXIT_NOT_FOUND)
        self.assertEqual(caught.exception.reason, "key_not_found")
        with self.assertRaises(CleanupDenied):
            self.clean(self.fx.stale_key, code=registry_cleanup.EXIT_DENIED)
        self.assertEqual(self.reg.deleted, [])

    def test_valid_non_metatrader_and_missing_keys_are_refused(self):
        cases = {
            self.fx.valid_key: "install_present",
            self.fx.other_key: "not_metatrader",
            f"HKLM\\{NATIVE}\\MetaTrader 4": "not_metatrader",
            f"HKLM\\{NATIVE}\\Nope": "key_not_found",
            f"HKLM\\Software\\Run\\MetaTrader 5": "not_uninstall_key",
        }
        for key, reason in cases.items():
            for admin in (False, True):
                with self.assertRaises(CleanupRefused, msg=key) as caught:
                    self.clean(key, admin=admin)
                self.assertEqual(caught.exception.reason, reason)
        self.assertEqual(self.reg.deleted, [])
        self.assertEqual(self.elevated, [])

    def test_recheck_right_before_delete(self):
        # The folder reappears (terminal reinstalled) after the list was shown.
        touch(self.fx.gone / "terminal64.exe")
        with self.assertRaises(CleanupRefused):
            self.clean(self.fx.stale_key, admin=True)
        argv = [registry_cleanup.HELPER_FLAG, self.fx.stale_key]
        self.assertEqual(
            registry_cleanup.helper_main(argv, access=self.reg),
            registry_cleanup.EXIT_REFUSED,
        )
        self.assertEqual(self.reg.deleted, [])

    def test_helper_exit_codes(self):
        flag = registry_cleanup.HELPER_FLAG
        self.assertEqual(
            registry_cleanup.helper_main([flag], access=self.reg),
            registry_cleanup.EXIT_REFUSED,
        )
        self.reg.deny = True
        self.assertEqual(
            registry_cleanup.helper_main([flag, self.fx.stale_key], access=self.reg),
            registry_cleanup.EXIT_DENIED,
        )
        self.reg.deny = False
        self.assertEqual(
            registry_cleanup.helper_main([flag, self.fx.stale_key], access=self.reg),
            registry_cleanup.EXIT_OK,
        )
        self.assertEqual(
            registry_cleanup.helper_main([flag, self.fx.stale_key], access=self.reg),
            registry_cleanup.EXIT_NOT_FOUND,
        )

    def test_every_reason_has_strings(self):
        source = Path(registry_cleanup.__file__).read_text("utf-8")
        reasons = set(re.findall(r'Cleanup\w+\("([a-z_]+)"', source))
        reasons |= {"refused", "cancelled", "denied", "failed"}
        for language in ("vi", "en"):
            for reason in reasons:
                self.assertIn(f"mt5.registry.error.{reason}", STRINGS[language])
            self.assertIn("mt5.manage.stale", STRINGS[language])
            self.assertIn("mt5.unsafe.stale_entry", STRINGS[language])


class BrokerTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name).resolve()
        self.appdata = self.root / "Roaming"
        data = self.appdata / "MetaQuotes" / "Terminal" / ("C" * 32)
        for name in ("Default", "Custom", "signals", "Exness-MT5Real20", "FTMO-Demo"):
            (data / "Bases" / name).mkdir(parents=True)
        touch(data / "Bases" / "alerts.dat")
        touch(
            data / "Config" / "common.ini",
            "[Common]\r\nLogin=1\r\nServer=ICMarketsSC-Demo\r\n".encode("utf-16"),
        )
        touch(data / "Config" / "servers.dat", b"\x00\x01encrypted")
        portable = self.root / "Program Files" / "Broker"
        touch(portable / "terminal64.exe")
        (portable / "Bases" / "NewBroker-Live3").mkdir(parents=True)
        self.env = {
            "APPDATA": str(self.appdata),
            "ProgramFiles": str(self.root / "Program Files"),
        }
        self.data_dir = self.root / "ZoneTrading"

    def tearDown(self):
        self.directory.cleanup()

    def catalog(self):
        return brokers.load_catalog(self.data_dir, [], self.env)

    def test_company_from_server(self):
        self.assertEqual(brokers.company_from_server("ICMarketsSC-Demo"), "ICMarketsSC")
        self.assertEqual(brokers.company_from_server("Exness-MT5Real8"), "Exness")
        self.assertEqual(brokers.company_from_server("Plain"), "Plain")

    def test_local_scan(self):
        folders = brokers.local_terminal_folders([], self.data_dir, self.env)
        found = brokers.scan_local_servers(folders)
        self.assertEqual(
            sorted(found),
            ["Exness-MT5Real20", "FTMO-Demo", "ICMarketsSC-Demo", "NewBroker-Live3"],
        )

    def test_bundled_list_is_marked_best_effort(self):
        raw = json.loads(brokers.BUNDLED_PATH.read_text("utf-8"))
        self.assertIn("best-effort", raw["_note"].lower())
        names = {item["name"] for item in brokers.load_bundled()}
        for name in ("IC Markets", "Exness", "FTMO", "Deriv", "Pepperstone"):
            self.assertIn(name, names)

    def test_catalog_merges_and_orders_local_first(self):
        catalog = self.catalog()
        exness = catalog.find("exness")
        servers = exness.ordered_servers()
        self.assertEqual(servers[0].name, "Exness-MT5Real20")
        self.assertTrue(servers[0].local)
        self.assertIn("bundled", exness.sources)
        self.assertFalse(servers[1].local)
        ic = catalog.broker_for_server("ICMarketsSC-Demo")
        self.assertEqual(ic.name, "IC Markets")
        self.assertTrue(ic.servers["icmarketssc-demo"].local)
        unknown = catalog.find("NewBroker")
        self.assertEqual(
            [s.name for s in unknown.ordered_servers()], ["NewBroker-Live3"]
        )
        # Natural order: Trial2 before Trial10.
        names = [s.name for s in exness.ordered_servers()]
        self.assertLess(
            names.index("Exness-MT5Trial2"), names.index("Exness-MT5Trial10")
        )

    def test_search_ranking(self):
        catalog = self.catalog()
        self.assertEqual(catalog.search("ic")[0].name, "IC Markets")
        self.assertIn("IC Markets", [b.name for b in catalog.search("markets")])
        self.assertEqual([b.name for b in catalog.search("mt5real20")], ["Exness"])
        self.assertEqual(catalog.search("zzzz-none"), [])
        everything = catalog.search("")
        self.assertTrue(everything[0].has_local)

    def test_user_entries_roundtrip_and_validation(self):
        brokers.add_user_server(self.data_dir, "My Broker", "MyBroker-Live")
        brokers.add_user_server(self.data_dir, "my broker", "MyBroker-Live")
        brokers.add_user_server(self.data_dir, "FTMO", "FTMO-Server9")
        saved = json.loads((self.data_dir / "user-brokers.json").read_text("utf-8"))
        self.assertEqual(saved["brokers"][0]["servers"], ["MyBroker-Live"])
        catalog = self.catalog()
        self.assertIn("user", catalog.find("my broker").sources)
        self.assertIn("ftmo-server9", catalog.find("FTMO").servers)
        for broker, server in (("", "X-1"), ("B", ""), ("B", "bad\nname"), ("B", " x")):
            with self.assertRaises(brokers.BrokerInputError):
                brokers.add_user_server(self.data_dir, broker, server)

    def test_corrupt_user_file_is_ignored(self):
        touch(self.data_dir / "user-brokers.json", b"{not json")
        self.assertIsNotNone(self.catalog().find("Exness"))
        for language in ("vi", "en"):
            for key in ("label", "local_mark", "add_server", "hint"):
                self.assertIn(f"mt5.broker.{key}", STRINGS[language])


if __name__ == "__main__":
    unittest.main()
