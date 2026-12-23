"""Instance model, secret storage, config persistence and strings."""

import json
import re
import tempfile
import unittest
from pathlib import Path

from zonetrading_server.i18n import STRINGS
from zonetrading_server.mt5.instances import (
    InstanceError,
    InstanceStore,
    Mt5Instance,
    new_instance_id,
    validate,
)
from zonetrading_server.mt5.secret_store import (
    SecretError,
    SecretStore,
    dpapi_available,
)
from zonetrading_server.mt5.service import Mt5Service
from zonetrading_server.mt5.manager import WorkerManager

PACKAGE = Path(__file__).resolve().parents[1] / "zonetrading_server"


def sample(**changes):
    values = dict(id="abc123", name="Demo", terminalPath="C:/MT5/terminal64.exe")
    values.update(changes)
    return Mt5Instance(**values)


class SecretStoreTests(unittest.TestCase):
    def test_keyfile_roundtrip_and_tamper_detection(self):
        with tempfile.TemporaryDirectory() as directory:
            store = SecretStore(Path(directory), use_dpapi=False)
            token = store.encrypt("pässwörd-1")
            self.assertTrue(token.startswith("k1:"))
            self.assertNotIn("pässwörd", token)
            self.assertEqual(store.decrypt(token), "pässwörd-1")
            self.assertEqual(
                SecretStore(Path(directory), False).decrypt(token), "pässwörd-1"
            )
            tampered = token[:-4] + ("AAAA" if not token.endswith("AAAA") else "BBBB")
            with self.assertRaises(SecretError):
                store.decrypt(tampered)
        with tempfile.TemporaryDirectory() as other:
            with self.assertRaises(SecretError):
                SecretStore(Path(other), False).decrypt(token)

    @unittest.skipUnless(dpapi_available(), "DPAPI unavailable")
    def test_dpapi_roundtrip(self):
        with tempfile.TemporaryDirectory() as directory:
            store = SecretStore(Path(directory), use_dpapi=True)
            token = store.encrypt("secret-xyz")
            self.assertTrue(token.startswith("dpapi:"))
            self.assertEqual(store.decrypt(token), "secret-xyz")
            self.assertFalse((Path(directory) / "mt5-secrets.key").exists())


class InstanceModelTests(unittest.TestCase):
    def test_validation(self):
        validate(sample())
        validate(sample(login=5, server="Broker-Demo", role="both"))
        for changes, key in (
            ({"id": "Bad-Id"}, "mt5.error.id"),
            ({"name": " "}, "mt5.error.name"),
            ({"terminalPath": "C:/MT5/terminal.exe"}, "mt5.error.path"),
            ({"role": "admin"}, "mt5.error.role"),
            ({"login": -1, "server": "x"}, "mt5.error.login"),
            ({"login": 5}, "mt5.error.server"),
            ({"investorPassword": True, "role": "trade"}, "mt5.error.investor_role"),
        ):
            with self.assertRaises(InstanceError) as caught:
                validate(sample(**changes))
            self.assertEqual(caught.exception.key, key)
        self.assertRegex(new_instance_id(set()), r"^[a-z0-9]{6}$")

    def test_store_keeps_other_keys_and_skips_invalid(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "config.json"
            path.write_text(
                json.dumps({"port": 3001, "launcher": {"language": "en"}}), "utf-8"
            )
            store = InstanceStore(path)
            store.upsert(sample())
            raw = json.loads(path.read_text("utf-8"))
            self.assertEqual(raw["port"], 3001)
            self.assertEqual(raw["launcher"], {"language": "en"})
            raw["mt5Instances"].append({"id": "BAD", "name": "x"})
            path.write_text(json.dumps(raw), "utf-8")
            self.assertEqual([item.id for item in store.load()], ["abc123"])
            self.assertEqual(store.remove("abc123"), [])

    def test_service_encrypts_or_keeps_password_in_memory(self):
        with tempfile.TemporaryDirectory() as directory:
            config = Path(directory) / "config.json"
            service = Mt5Service(
                config,
                Path(directory),
                manager=WorkerManager(lambda _i: None, register_with_core=False),
                secrets=SecretStore(Path(directory), use_dpapi=False),
            )
            stored = service.save(sample(login=7, server="S"), "pw-stored")
            text = config.read_text("utf-8")
            self.assertNotIn("pw-stored", text)
            self.assertEqual(service.password_for(stored), "pw-stored")
            asked = service.save(
                sample(
                    id="ask1",
                    name="Ask",
                    terminalPath="C:/MT5 two/terminal64.exe",
                    login=8,
                    server="S",
                    askPassword=True,
                ),
                "pw-mem",
            )
            self.assertNotIn("pw-mem", config.read_text("utf-8"))
            self.assertEqual(asked.passwordSecret, "")
            self.assertEqual(service.password_for(asked), "pw-mem")
            kept = service.save(service.instances()[0], None)
            self.assertEqual(service.password_for(kept), "pw-stored")
            service.remove_from_app("abc123")
            self.assertEqual([item.id for item in service.instances()], ["ask1"])
            service.shutdown()


class StringTests(unittest.TestCase):
    def test_languages_have_same_keys_and_ui_keys_exist(self):
        self.assertEqual(set(STRINGS["vi"]), set(STRINGS["en"]))
        sources = "".join(
            path.read_text("utf-8")
            for path in [
                *PACKAGE.joinpath("ui").rglob("*.py"),
                *PACKAGE.joinpath("mt5").rglob("*.py"),
            ]
        )
        used = set(re.findall(r'"((?:mt5|button|tab)\.[a-z0-9_.]+[a-z0-9_])"', sources))
        missing = sorted(key for key in used if key not in STRINGS["en"])
        self.assertEqual(missing, [])
        for family, members in (
            ("mt5.role", ("data", "trade", "both")),
            ("mt5.col", ("name", "role", "account", "status")),
            (
                "mt5.status",
                (
                    "stopped",
                    "starting",
                    "connected",
                    "disconnected",
                    "backoff",
                    "error",
                    "needs_password",
                ),
            ),
            (
                "mt5.manage.col",
                ("name", "path", "size", "configured", "running", "data"),
            ),
        ):
            for member in members:
                self.assertIn(f"{family}.{member}", STRINGS["en"])


if __name__ == "__main__":
    unittest.main()
