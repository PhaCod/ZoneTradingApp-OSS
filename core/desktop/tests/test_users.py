"""Users service (no Tk): CRUD, validation, instance choices and access policy."""

import os
import re
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from zonetrading_server.i18n import STRINGS, Translator
from zonetrading_server.users import AccessPolicy, UserForm, UserService, error_text

from BE import runtime_config, user_access
from BE.user_access import UserAdminError

PACKAGE = Path(__file__).resolve().parents[1] / "zonetrading_server"
PASSWORD = "long-enough-1"


def instance(instance_id, role, name=None):
    return SimpleNamespace(id=instance_id, name=name or instance_id.upper(), role=role)


class UserServiceTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        env = patch.dict(
            os.environ, {"OPENCHARTS_USERS_DB": str(self.root / "u.sqlite3")}
        )
        env.start()
        self.addCleanup(env.stop)
        user_access.invalidate_cache()
        self.instances = [instance("t1", "trade"), instance("d1", "data")]
        self.environ = {}
        self.service = UserService(
            self.root / "config.json", lambda: self.instances, self.environ
        )

    def form(self, **changes):
        values = dict(email="Ann@Example.test", password=PASSWORD, confirm=PASSWORD)
        values.update(changes)
        return UserForm(**values)

    def assert_code(self, code, action):
        with self.assertRaises(UserAdminError) as error:
            action()
        self.assertEqual(error.exception.code, code)

    def test_choices_follow_instance_roles(self):
        self.assertEqual(
            [c.id for c in self.service.trade_choices()], ["default", "t1"]
        )
        self.assertEqual([c.id for c in self.service.data_choices()], ["default", "d1"])

    def test_create_validates_and_hashes_with_core(self):
        self.assertFalse(self.service.has_users())
        for code, form in (
            ("invalid_email", self.form(email="nope")),
            ("password_too_short", self.form(password="short", confirm="short")),
            ("password_mismatch", self.form(confirm="something-else")),
            ("unknown_instance", self.form(trade_instances=["d1"])),
            ("unknown_instance", self.form(data_source="t1")),
            ("invalid_display_name", self.form(display_name="x" * 65)),
        ):
            self.assert_code(code, lambda: self.service.create(form))
        user = self.service.create(
            self.form(
                display_name="  Ann  ",
                trade_instances=["t1", "default"],
                data_source="d1",
                live_trading=True,
            )
        )
        self.assertEqual(user.email, "ann@example.test")
        self.assertEqual(user.display_name, "Ann")
        self.assertEqual(user.trade_instances, ("t1", "default"))
        self.assertTrue(user.live_allowed and user.managed)
        self.assertTrue(self.service.has_users())
        self.assert_code("email_exists", lambda: self.service.create(self.form()))
        db = user_access.user_sync._connect()
        try:
            row = db.execute("SELECT * FROM users").fetchone()
        finally:
            db.close()
        self.assertNotIn(PASSWORD.encode(), bytes(row["password_hash"]))
        self.assertEqual(
            user_access.hash_password(PASSWORD, bytes(row["password_salt"])),
            bytes(row["password_hash"]),
        )
        t = Translator("en")
        self.assertEqual(
            self.service.row(user, t),
            ("ann@example.test", "Ann", "Yes", "Yes", "T1, Default terminal", "D1"),
        )

    def test_multiple_data_sources(self):
        self.instances.append(instance("d2", "both"))
        created = self.service.create(
            self.form(data_source="d1", data_sources=["d1", "d2", "default"])
        )
        self.assertEqual(created.sources, ("d1", "d2", "default"))
        self.assertEqual(UserForm.from_user(created).sources(), ["d1", "d2", "default"])
        self.assertIn("*", self.service.row(created, Translator("en"))[5])
        updated = self.service.update(
            created.user_id,
            UserForm.from_user(created).__class__(
                **{
                    **UserForm.from_user(created).__dict__,
                    "data_source": "d2",
                    "data_sources": ["d2"],
                }
            ),
        )
        self.assertEqual(updated.sources, ("d2",))
        self.assert_code(
            "unknown_instance",
            lambda: self.service.update(
                created.user_id,
                UserForm(email=created.email, data_source="d2", data_sources=["t1"]),
            ),
        )

    def test_update_lock_reset_delete(self):
        user = self.service.create(self.form(trade_instances=["t1"]))
        # A grant to an instance later removed from the config may be kept.
        self.instances = [instance("d1", "data")]
        form = UserForm.from_user(user)
        form.live_trading = True
        updated = self.service.update(user.user_id, form)
        self.assertEqual(updated.trade_instances, ("t1",))
        self.assertTrue(updated.live_allowed)
        self.assert_code(
            "unknown_instance",
            lambda: self.service.update(
                user.user_id, UserForm(email=user.email, trade_instances=["zz"])
            ),
        )
        self.assertTrue(self.service.set_locked(user.user_id, True).locked)
        self.assertFalse(self.service.set_locked(user.user_id, False).locked)
        self.assert_code(
            "password_mismatch",
            lambda: self.service.reset_password(user.user_id, PASSWORD, "other-pass-1"),
        )
        reset = self.service.reset_password(
            user.user_id, "new-password-9", "new-password-9"
        )
        self.assertGreater(reset.sessions_revoked_after, 0)
        self.service.delete(user.user_id)
        self.assertEqual(self.service.users(), [])
        self.assert_code("unknown_user", lambda: self.service.delete(user.user_id))

    def test_policy_persists_and_applies_to_core(self):
        self.addCleanup(runtime_config.reset_access_policy_cache)
        self.environ[runtime_config.REGISTRATION_ENV] = "disabled"
        self.assertFalse(self.service.policy().registration_enabled)
        self.assertTrue(self.service.policy().guest_access)
        saved = self.service.save_policy(AccessPolicy(False, False, "d1"))
        self.assertEqual(saved, AccessPolicy(False, False, "d1"))
        raw = runtime_config.read_config_file(self.root / "config.json")
        self.assertEqual(
            (raw["registration"], raw["guestAccess"], raw["guestDataSource"]),
            ("disabled", False, "d1"),
        )
        self.assertEqual(self.environ[runtime_config.GUEST_ACCESS_ENV], "false")
        self.assert_code(
            "unknown_instance",
            lambda: self.service.save_policy(AccessPolicy(False, True, "t1")),
        )

    def test_strings_and_errors(self):
        self.assertEqual(set(STRINGS["vi"]), set(STRINGS["en"]))
        sources = (PACKAGE / "users.py").read_text("utf-8") + (
            PACKAGE / "ui" / "tabs" / "users_tab.py"
        ).read_text("utf-8")
        used = set(re.findall(r'"(users\.[a-z0-9_.]+[a-z0-9_])"', sources))
        self.assertEqual(sorted(k for k in used if k not in STRINGS["en"]), [])
        for column in ("email", "display_name", "enabled", "live", "trade", "data"):
            self.assertIn(f"users.col.{column}", STRINGS["en"])
        t = Translator("en")
        self.assertIn("10", error_text(t, UserAdminError("password_too_short")))
        self.assertIn("weird", error_text(t, UserAdminError("weird")))
        self.assertIn("RuntimeError", error_text(t, RuntimeError("x")))


if __name__ == "__main__":
    unittest.main()
