import os
import tempfile
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from BE.application_design import router
from BE.trading_access import set_live_access
from BE.user_sync import router as auth_router


class ApplicationDesignTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.env = patch.dict(
            os.environ,
            {"OPENCHARTS_USERS_DB": os.path.join(self.directory.name, "test.sqlite3")},
        )
        self.env.start()
        app = FastAPI()
        app.include_router(auth_router)
        app.include_router(router)
        self.client = TestClient(app)

    def tearDown(self):
        self.client.close()
        self.env.stop()
        self.directory.cleanup()

    def account(self, email, grant=False):
        response = self.client.post(
            "/api/auth/register", json={"email": email, "password": "password12345"}
        )
        self.assertEqual(response.status_code, 200, response.text)
        if grant:
            set_live_access(email, True)
        return {"Authorization": "Bearer " + response.json()["accessToken"]}

    def write(self, headers=None, revision=0, **tokens):
        return self.client.put(
            "/api/application/design",
            headers=headers or {},
            json={
                "revision": revision,
                "document": {"radius": 8, "fontSize": 15, **tokens},
            },
        )

    def test_public_defaults_and_guest_cannot_write(self):
        self.assertEqual(
            self.client.get("/api/application/design").json(),
            {"revision": 0, "document": {"radius": 6, "fontSize": 14}},
        )
        self.assertEqual(self.write().status_code, 401)

    def test_paper_only_account_cannot_write(self):
        self.assertEqual(
            self.write(self.account("paper@example.test")).status_code, 403
        )

    def test_granted_account_changes_global_document_for_every_reader(self):
        headers = self.account("operator@example.test", True)
        response = self.write(headers)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(
            self.client.get("/api/application/design").json(), response.json()
        )

    def test_revocation_is_checked_on_every_write(self):
        headers = self.account("revoked@example.test", True)
        set_live_access("revoked@example.test", False)
        self.assertEqual(self.write(headers).status_code, 403)

    def test_stale_revision_does_not_overwrite(self):
        headers = self.account("conflict@example.test", True)
        self.assertEqual(self.write(headers).status_code, 200)
        self.assertEqual(self.write(headers).status_code, 409)

    def test_invalid_values_are_rejected(self):
        headers = self.account("bounds@example.test", True)
        for tokens in ({"radius": -1}, {"fontSize": 40}, {"radius": 2.5}):
            self.assertEqual(self.write(headers, **tokens).status_code, 422)
