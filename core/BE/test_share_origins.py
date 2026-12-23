"""Share origins are lifecycle-scoped and do not grant broker permissions."""

import unittest
import os
from unittest.mock import patch
from fastapi import HTTPException
from BE.live_trading import check_origin
from BE.share_origins import set_share_origin


class ShareOriginTests(unittest.TestCase):
    def setUp(self):
        self.owner = object()
        self.url = "https://my-active-share.trycloudflare.com"
        self.addCleanup(set_share_origin, self.owner, None)

    def test_only_exact_registered_origin_is_accepted(self):
        with self.assertRaises(HTTPException):
            check_origin(self.url)
        set_share_origin(self.owner, self.url)
        check_origin(self.url)
        check_origin("https://MY-ACTIVE-SHARE.trycloudflare.com:443")
        for url in (
            "https://unrelated.trycloudflare.com",
            self.url + ".attacker.example",
            self.url.replace("https:", "http:"),
            self.url + ":444",
            self.url + "/trade",
            self.url + "?bad=1",
            self.url + "#bad",
            "https://user@my-active-share.trycloudflare.com",
            "null",
        ):
            with self.subTest(url=url), self.assertRaises(HTTPException):
                check_origin(url)

    def test_replacing_and_revoking_share_does_not_keep_old_origins(self):
        next_url = "https://new-share.trycloudflare.com"
        set_share_origin(self.owner, self.url)
        set_share_origin(self.owner, next_url)
        with self.assertRaises(HTTPException):
            check_origin(self.url)
        check_origin(next_url)
        set_share_origin(self.owner, None)
        with self.assertRaises(HTTPException):
            check_origin(next_url)

    def test_independent_shares_do_not_revoke_each_other(self):
        other = object()
        self.addCleanup(set_share_origin, other, None)
        set_share_origin(self.owner, self.url)
        set_share_origin(other, "https://other-share.trycloudflare.com")
        set_share_origin(self.owner, None)
        check_origin("https://other-share.trycloudflare.com")
        with self.assertRaises(HTTPException):
            check_origin(self.url)

    def test_operator_configured_custom_tunnel_origin_is_exact(self):
        with patch.dict(
            os.environ, {"ZONETRADING_ALLOWED_ORIGINS": "https://charts.example.test"}
        ):
            check_origin("https://charts.example.test")
            with self.assertRaises(HTTPException):
                check_origin("https://charts.example.test.attacker.test")
