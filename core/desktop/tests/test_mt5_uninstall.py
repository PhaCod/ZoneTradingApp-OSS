"""Detection, safe delete/uninstall and installer flows on fake trees only.

No real MetaTrader folder, registry entry or installer is touched: the registry
reader, process list, subprocess runner and HTTP opener are all fakes.
"""

import io
import os
import re
import subprocess
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import Mock

from zonetrading_server.i18n import STRINGS
from zonetrading_server.mt5 import discovery, installer, uninstaller
from zonetrading_server.mt5.instances import Mt5Instance
from zonetrading_server.mt5.uninstaller import TerminalRunning, UnsafePath

HASH_A = "A" * 32
HASH_ORPHAN = "B" * 32


def touch(path: Path, data: bytes = b"x") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)
    return path


def junction(link: Path, target: Path) -> bool:
    if os.name != "nt":
        try:
            os.symlink(target, link, target_is_directory=True)
            return True
        except OSError:
            return False
    result = subprocess.run(
        ["cmd", "/c", "mklink", "/J", str(link), str(target)],
        capture_output=True,
        check=False,
    )
    return result.returncode == 0 and link.exists()


class FakeMachine:
    def __init__(self, root: Path) -> None:
        self.root = root
        self.program_files = root / "Program Files"
        self.home = root / "Users" / "u"
        self.appdata = self.home / "AppData" / "Roaming"
        self.app_data_dir = self.appdata / "ZoneTrading"
        self.env = {
            "ProgramFiles": str(self.program_files),
            "APPDATA": str(self.appdata),
            "LOCALAPPDATA": str(self.home / "AppData" / "Local"),
            "USERPROFILE": str(self.home),
        }
        self.official = self.program_files / "MetaTrader 5"
        touch(self.official / "terminal64.exe")
        self.uninstall_exe = touch(self.official / "uninstall.exe")
        self.broker = self.program_files / "Broker MT5"
        touch(self.broker / "terminal64.exe")
        touch(self.program_files / "Not MT5" / "readme.txt")
        self.portable = self.app_data_dir / "mt5" / "portable1"
        touch(self.portable / "terminal64.exe")
        touch(self.portable / "MQL5" / "Experts" / "bot.mq5", b"// expert")
        self.data_root = self.appdata / "MetaQuotes" / "Terminal"
        self.data = self.data_root / HASH_A
        touch(self.data / "origin.txt", str(self.official).encode("utf-16"))
        touch(self.data / "MQL5" / "Indicators" / "ind.mq5", b"// indicator")
        orphan = self.data_root / HASH_ORPHAN
        touch(orphan / "origin.txt", str(root / "gone" / "MT5").encode("utf-16"))
        touch(self.data_root / "Common" / "origin.txt", b"ignored")
        self.registry = [
            {
                "_key": "HKLM\\...\\MetaTrader 5",
                "DisplayName": "MetaTrader 5",
                "InstallLocation": str(self.official),
                "UninstallString": f'"{self.uninstall_exe}"',
            },
            {"DisplayName": "MetaTrader 4", "InstallLocation": str(root / "mt4")},
            {
                "DisplayName": "Some other app",
                "InstallLocation": str(self.broker.parent),
            },
        ]
        self.instances = [
            Mt5Instance(
                id="port1",
                name="Portable",
                terminalPath=str(self.portable / "terminal64.exe"),
                portable=True,
            )
        ]

    def discover(self, processes=None):
        return discovery.discover(
            self.instances,
            self.app_data_dir,
            registry_reader=lambda: self.registry,
            environ=self.env,
            process_lister=lambda: processes or {},
            with_sizes=True,
        )

    def context(self, items):
        return uninstaller.safety_context(self.app_data_dir, items, self.env)


class Mt5UninstallTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.machine = FakeMachine(Path(self.directory.name).resolve())

    def tearDown(self):
        self.directory.cleanup()

    def by_name(self, items, name):
        return next(item for item in items if item.name == name)

    def test_discovery_merges_sources(self):
        items = self.machine.discover()
        names = sorted(item.name for item in items)
        self.assertIn("MetaTrader 5", names)
        self.assertIn("Broker MT5", names)
        self.assertNotIn("Not MT5", names)
        official = self.by_name(items, "MetaTrader 5")
        self.assertEqual(official.sources, {"registry", "folder"})
        self.assertEqual([d.path.name for d in official.data_folders], [HASH_A])
        self.assertIn("MQL5", official.data_folders[0].contents)
        portable = next(item for item in items if item.configured_ids == ["port1"])
        self.assertTrue(portable.managed and portable.portable_data)
        orphan = next(item for item in items if item.orphan)
        self.assertEqual(orphan.data_folders[0].path.name, HASH_ORPHAN)
        self.assertGreater(official.size, 0)

    def test_delete_portable_with_backup_and_worker_stop(self):
        items = self.machine.discover()
        portable = next(item for item in items if item.configured_ids == ["port1"])
        context = self.machine.context(items)
        backups = self.machine.app_data_dir / "backups" / "mt5"
        plan = uninstaller.build_plan(
            portable,
            context,
            delete_folder=True,
            delete_data=False,
            backup_mql5=True,
            backup_dir=backups,
        )
        self.assertEqual([p.path for p in plan.paths], [self.machine.portable])
        self.assertGreater(plan.total_size, 0)
        with self.assertRaises(PermissionError):
            uninstaller.execute_plan(plan, context, confirmed=False)
        stopped = []
        uninstaller.execute_plan(
            plan,
            context,
            confirmed=True,
            stop_workers=stopped.extend,
            process_lister=dict,
        )
        self.assertEqual(stopped, ["port1"])
        self.assertFalse(self.machine.portable.exists())
        with zipfile.ZipFile(plan.backup_target) as archive:
            self.assertTrue(
                any(name.endswith("Experts/bot.mq5") for name in archive.namelist())
            )

    def test_running_terminal_blocks_delete_and_uninstall(self):
        exe = str(self.machine.official / "terminal64.exe")
        items = self.machine.discover({4321: exe})
        official = self.by_name(items, "MetaTrader 5")
        self.assertTrue(official.running)
        context = self.machine.context(items)
        plan = uninstaller.build_plan(
            official,
            context,
            delete_folder=True,
            delete_data=True,
            backup_mql5=False,
            backup_dir=self.machine.root,
        )
        with self.assertRaises(TerminalRunning):
            uninstaller.execute_plan(
                plan, context, confirmed=True, process_lister=lambda: {4321: exe}
            )
        self.assertTrue(self.machine.official.exists())
        self.assertTrue(self.machine.data.exists())
        runner = Mock()
        with self.assertRaises(TerminalRunning):
            uninstaller.run_uninstaller(
                official,
                silent=False,
                confirmed=True,
                process_lister=lambda: {4321: exe},
                runner=runner,
            )
        runner.assert_not_called()

    def test_data_folder_delete_and_uninstaller_command(self):
        items = self.machine.discover()
        official = self.by_name(items, "MetaTrader 5")
        context = self.machine.context(items)
        plan = uninstaller.build_plan(
            official,
            context,
            delete_folder=False,
            delete_data=True,
            backup_mql5=False,
            backup_dir=self.machine.root,
        )
        uninstaller.execute_plan(plan, context, confirmed=True, process_lister=dict)
        self.assertFalse(self.machine.data.exists())
        self.assertTrue(self.machine.official.exists())
        runner = Mock(return_value=subprocess.CompletedProcess([], 0))
        code = uninstaller.run_uninstaller(
            official, silent=True, confirmed=True, process_lister=dict, runner=runner
        )
        self.assertEqual(code, 0)
        args = runner.call_args[0][0]
        self.assertEqual(Path(args[0]), self.machine.uninstall_exe)
        self.assertIn("/S", args)
        broker = self.by_name(items, "Broker MT5")
        with self.assertRaises(UnsafePath):
            uninstaller.run_uninstaller(
                broker, silent=False, confirmed=True, runner=runner
            )

    def assertRefused(self, path, kind, reason, context):
        with self.assertRaises(UnsafePath) as caught:
            uninstaller.validate_target(path, kind, context)
        self.assertEqual(caught.exception.reason, reason, str(path))

    def test_adversarial_paths_are_refused(self):
        machine = self.machine
        items = machine.discover()
        context = machine.context(items)
        self.assertRefused("relative\\MT5", "install", "not_absolute", context)
        self.assertRefused(
            str(machine.program_files)
            + os.sep
            + ".."
            + os.sep
            + "Program Files"
            + os.sep
            + "Broker MT5",
            "install",
            "parent_reference",
            context,
        )
        self.assertRefused(Path(machine.root.anchor), "install", "drive_root", context)
        self.assertRefused(
            machine.program_files, "install", "protected_folder", context
        )
        touch(machine.home / "terminal64.exe")
        self.assertRefused(machine.home, "install", "protected_folder", context)
        touch(machine.root / "Users" / "terminal64.exe")
        self.assertRefused(
            machine.root / "Users", "install", "contains_protected_folder", context
        )
        self.assertRefused(
            machine.program_files / "Not MT5", "install", "no_terminal", context
        )
        elsewhere = machine.root / "elsewhere" / "MT5"
        touch(elsewhere / "terminal64.exe")
        self.assertRefused(elsewhere, "install", "outside_allowed_locations", context)
        self.assertRefused(machine.official, "data", "not_data_folder", context)
        no_origin = machine.data_root / ("C" * 32)
        no_origin.mkdir(parents=True)
        self.assertRefused(no_origin, "data", "no_origin", context)
        self.assertRefused(
            machine.data_root / "Common", "data", "not_data_folder", context
        )
        self.assertRefused(machine.data_root, "data", "protected_folder", context)
        self.assertRefused(machine.official, "other", "unknown_kind", context)
        # Allowed targets still validate.
        self.assertEqual(
            uninstaller.validate_target(machine.broker, "install", context),
            machine.broker,
        )

    def test_junction_escape_is_refused_and_never_followed(self):
        machine = self.machine
        victim = machine.root / "victim"
        touch(victim / "terminal64.exe")
        touch(victim / "precious.txt")
        link = machine.program_files / "Evil MT5"
        if not junction(link, victim):
            self.skipTest("cannot create junctions/symlinks here")
        context = machine.context(machine.discover())
        self.assertRefused(link, "install", "link_in_path", context)
        nested = machine.broker / "MQL5"
        nested.mkdir()
        self.assertTrue(junction(nested / "escape", victim))
        items = machine.discover()
        broker = self.by_name(items, "Broker MT5")
        plan = uninstaller.build_plan(
            broker,
            machine.context(items),
            delete_folder=True,
            delete_data=False,
            backup_mql5=True,
            backup_dir=machine.root / "bk",
        )
        uninstaller.execute_plan(
            plan, machine.context(items), confirmed=True, process_lister=dict
        )
        self.assertFalse(machine.broker.exists())
        self.assertTrue((victim / "precious.txt").exists())
        with zipfile.ZipFile(plan.backup_target) as archive:
            self.assertFalse(any("precious" in name for name in archive.namelist()))

    def test_every_refusal_reason_has_strings(self):
        source = Path(uninstaller.__file__).read_text("utf-8")
        reasons = set(re.findall(r'UnsafePath\("([a-z_]+)"', source))
        self.assertGreater(len(reasons), 10)
        for language in ("vi", "en"):
            for reason in reasons:
                self.assertIn(f"mt5.unsafe.{reason}", STRINGS[language])


class InstallerTests(unittest.TestCase):
    def test_download_https_only_with_progress(self):
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaises(installer.InstallerError):
                installer.download("http://example.test/mt5setup.exe", Path(directory))
            body = b"MZ" + b"0" * 600000
            response = Mock()
            response.headers = {"Content-Length": str(len(body))}
            response.read = io.BytesIO(body).read
            response.__enter__ = Mock(return_value=response)
            response.__exit__ = Mock(return_value=False)
            seen = []
            path = installer.download(
                installer.OFFICIAL_INSTALLER_URL,
                Path(directory),
                lambda done, total: seen.append((done, total)),
                opener=lambda request, timeout: response,
            )
            self.assertEqual(path.read_bytes(), body)
            self.assertEqual(path.name, "mt5setup.exe")
            self.assertEqual(seen[-1], (len(body), len(body)))
            response.headers = {
                "Content-Length": str(installer.MAX_INSTALLER_BYTES + 1)
            }
            with self.assertRaises(installer.InstallerError):
                installer.download(
                    "https://broker.example/x.exe",
                    Path(directory),
                    opener=lambda request, timeout: response,
                )

    def test_run_detect_and_start_portable(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            program_files = root / "Program Files"
            touch(program_files / "Old MT5" / "terminal64.exe")
            target = installer.default_target(root, "My Broker!")
            self.assertEqual(target.parent, root / "mt5")
            before = installer.known_terminals([program_files, root / "mt5"])
            setup = touch(root / "downloads" / "mt5setup.exe")

            def fake_install(args, **kwargs):
                touch(program_files / "New MT5" / "terminal64.exe")
                touch(target / "terminal64.exe")
                return subprocess.CompletedProcess(args, 0)

            self.assertEqual(installer.run_installer(setup, runner=fake_install), 0)
            found = installer.detect_new_terminals(before, [program_files], target)
            self.assertEqual(found[0], target / "terminal64.exe")
            self.assertIn(program_files / "New MT5" / "terminal64.exe", found)
            self.assertNotIn(program_files / "Old MT5" / "terminal64.exe", found)
            popen = Mock()
            installer.start_terminal(found[0], True, popen=popen)
            self.assertEqual(popen.call_args[0][0][-1], "/portable")
            with self.assertRaises(installer.InstallerError):
                installer.run_installer(root / "missing.exe", runner=Mock())


if __name__ == "__main__":
    unittest.main()
