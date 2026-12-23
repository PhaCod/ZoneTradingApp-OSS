"""Unit tests for UnifiedAccountVaultBridge and Unified OHLC Pipeline (OhlcMerger)."""

from __future__ import annotations

import json
import os
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch
from zoneinfo import ZoneInfo

from zonetrading_sdk.fallback import (
    FLAG_VAULT_ENABLED,
    clear_flag_overrides,
    override_flags,
)
from zonetrading_sdk.ohlc import (
    CanonicalBar,
    OhlcMerger,
    normalize_timeframe,
    timeframe_to_seconds,
)
from zonetrading_sdk.vault.bridge import (
    JWT_SECRET_ACCOUNT_ID,
    MT5_PROVIDER_ID,
    SYSTEM_PROVIDER_ID,
    Mt5AccountCredential,
    UnifiedAccountVaultBridge,
)
from zonetrading_sdk.vault.local_vault import LocalCredentialVault


class _MockLegacySecretStore:
    """Mock legacy secret_store supporting dict, str, and optional decrypt()."""

    def __init__(self, records: dict[str, object]) -> None:
        self.records: dict[str, object] = dict(records)
        self.deleted_keys: list[str] = []

    def get(self, instance_id: str) -> object | None:
        return self.records.get(instance_id)

    def decrypt(self, token: str) -> str:
        if token.startswith("k1:"):
            return token[3:][::-1]
        return token

    def delete(self, instance_id: str) -> None:
        self.deleted_keys.append(instance_id)
        self.records.pop(instance_id, None)


class TestUnifiedAccountVaultBridge(unittest.TestCase):
    def setUp(self) -> None:
        clear_flag_overrides()
        self._tmpdir = tempfile.TemporaryDirectory()
        self.vault_path = Path(self._tmpdir.name) / "vault.sqlite3"
        self.vault = LocalCredentialVault(
            self.vault_path,
            use_dpapi=False,
            pbkdf2_iterations=10_000,
        )
        self.bridge = UnifiedAccountVaultBridge(self.vault)

    def tearDown(self) -> None:
        clear_flag_overrides()
        self._tmpdir.cleanup()

    def test_mt5_migration_from_legacy_store_verifies_without_deleting_legacy(self) -> None:
        secret_pw_1 = "SuperSecretMT5#Pass1!"
        secret_pw_2 = "AnotherMT5$Secret2!"
        secret_pw_3 = "StringOnlyMT5!Pass3"
        legacy = _MockLegacySecretStore(
            {
                "inst-icm-1": {
                    "login": "50123456",
                    "server": "ICMarketsSC-Demo",
                    "password": secret_pw_1,
                    "trade_mode": "DEMO",
                },
                "inst-exness-2": {
                    "login": "88990011",
                    "server": "Exness-MT5Real7",
                    "encrypted_password": "k1:" + secret_pw_2[::-1],
                    "tradeMode": "LIVE",
                },
                "inst-raw-str": secret_pw_3,
            }
        )

        with override_flags(vault=True):
            report = self.bridge.migrate_mt5_secret_store(
                legacy,
                ["inst-icm-1", "inst-exness-2", "inst-raw-str", "inst-missing"],
            )

            self.assertTrue(report["verified"])
            self.assertFalse(report["legacyDeleted"])
            self.assertEqual(
                report["migrated"],
                ["inst-icm-1", "inst-exness-2", "inst-raw-str"],
            )
            self.assertEqual(report["skipped"], ["inst-missing"])
            self.assertEqual(report["failed"], [])

            # Legacy store records MUST remain intact (never deleted).
            self.assertEqual(legacy.deleted_keys, [])
            self.assertIn("inst-icm-1", legacy.records)
            self.assertIn("inst-exness-2", legacy.records)
            self.assertIn("inst-raw-str", legacy.records)

            # Verify round-trip decrypted credentials from vault.
            cred1 = self.bridge.get_mt5_account("inst-icm-1")
            self.assertIsInstance(cred1, Mt5AccountCredential)
            assert cred1 is not None
            self.assertEqual(cred1.login, "50123456")
            self.assertEqual(cred1.server, "ICMarketsSC-Demo")
            self.assertEqual(cred1.password, secret_pw_1)

            cred2 = self.bridge.get_mt5_account("inst-exness-2")
            assert cred2 is not None
            self.assertEqual(cred2.login, "88990011")
            self.assertEqual(cred2.server, "Exness-MT5Real7")
            self.assertEqual(cred2.password, secret_pw_2)
            self.assertEqual(cred2.trade_mode, "LIVE")

            cred3 = self.bridge.get_mt5_account("inst-raw-str")
            assert cred3 is not None
            self.assertEqual(cred3.password, secret_pw_3)

            # Zero secret leakage in report, repr, masked_summary, list_accounts, and raw SQLite file.
            serialized_report = json.dumps(report)
            accounts_json = json.dumps(self.bridge.list_accounts())
            raw_db_bytes = self.vault_path.read_bytes()

            for secret in (secret_pw_1, secret_pw_2, secret_pw_3):
                self.assertNotIn(secret, serialized_report)
                self.assertNotIn(secret, accounts_json)
                self.assertNotIn(secret.encode("utf-8"), raw_db_bytes)

            self.assertNotIn(secret_pw_1, repr(cred1))
            self.assertNotIn(secret_pw_1, json.dumps(cred1.masked_summary()))

    def test_exchange_accounts_binance_and_vn_stock_round_trip_and_zero_leak(self) -> None:
        binance_secret = "BN_SUPER_SECRET_999888777"
        vn_secret = "VN_STOCK_TOKEN_XYZ_123456"

        with override_flags(vault=True):
            self.bridge.put_exchange_account(
                "binance",
                "main-spot",
                api_key="BNKEY1234567890ABCD",
                api_secret=binance_secret,
                trade_mode="LIVE",
                permissions=("read", "trade"),
                metadata={"label": "Binance Main"},
            )
            self.bridge.put_exchange_account(
                "vn-stock",
                "ssi-001",
                api_key="VNKEY_SSI_998877",
                api_secret=vn_secret,
                passphrase="vn-pin-secret",
                trade_mode="DEMO",
                permissions=("read",),
            )

            bn = self.bridge.get_exchange_account("binance", "main-spot")
            assert bn is not None
            self.assertEqual(bn.api_secret, binance_secret)
            self.assertEqual(bn.trade_mode, "LIVE")

            vn = self.bridge.get_exchange_account("vn-stock", "ssi-001")
            assert vn is not None
            self.assertEqual(vn.api_secret, vn_secret)
            self.assertEqual(vn.passphrase, "vn-pin-secret")

            accounts_json = json.dumps(self.bridge.list_accounts())
            raw_db_bytes = self.vault_path.read_bytes()
            for leaked in (binance_secret, vn_secret, "vn-pin-secret"):
                self.assertNotIn(leaked, accounts_json)
                self.assertNotIn(leaked.encode("utf-8"), raw_db_bytes)

    def test_jwt_secret_protected_in_vault_and_fallback_when_disabled(self) -> None:
        # 1. Vault enabled: creates and persists encrypted ("system", "jwt_secret")
        with override_flags(vault=True):
            jwt_secret_1 = self.bridge.get_or_create_jwt_secret(
                fallback_reader=lambda: "legacy-fallback-jwt"
            )
            self.assertGreaterEqual(len(jwt_secret_1), 32)
            self.assertNotEqual(jwt_secret_1, "legacy-fallback-jwt")

            # Second call returns the exact same persisted secret
            jwt_secret_2 = self.bridge.get_or_create_jwt_secret(
                fallback_reader=lambda: "legacy-fallback-jwt"
            )
            self.assertEqual(jwt_secret_1, jwt_secret_2)

            # Stored encrypted under ("system", "jwt_secret")
            raw_record = self.vault.get_credential(
                SYSTEM_PROVIDER_ID, JWT_SECRET_ACCOUNT_ID
            )
            assert raw_record is not None
            self.assertEqual(raw_record.api_secret, jwt_secret_1)

            # Never stored plaintext on disk and never exposed in list_accounts()
            self.assertNotIn(
                jwt_secret_1.encode("utf-8"), self.vault_path.read_bytes()
            )
            accounts_json = json.dumps(self.bridge.list_accounts())
            self.assertNotIn(jwt_secret_1, accounts_json)
            self.assertNotIn(JWT_SECRET_ACCOUNT_ID, accounts_json)

        # 2. Vault disabled (ZONETRADING_SDK_VAULT_ENABLED=0): safe fallback even if vault locked
        self.vault.configure_pin("123456")
        self.vault.lock()
        self.assertTrue(self.vault.is_locked)

        with patch.dict(os.environ, {FLAG_VAULT_ENABLED: "0"}, clear=False):
            fallback_called = False

            def _read_legacy_jwt() -> str:
                nonlocal fallback_called
                fallback_called = True
                return "legacy-env-jwt-secret-value"

            result = self.bridge.get_or_create_jwt_secret(
                fallback_reader=_read_legacy_jwt
            )
            self.assertTrue(fallback_called)
            self.assertEqual(result, "legacy-env-jwt-secret-value")


class TestOhlcModelsAndMerger(unittest.TestCase):
    def test_canonical_bar_payload_and_timeframes(self) -> None:
        bar = CanonicalBar(
            time_sec=1736942400,
            open=100.5,
            high=102.0,
            low=99.25,
            close=101.75,
            volume=42.5,
            source="binance",
            timeframe="1h",
            closed=True,
        )
        self.assertEqual(
            bar.payload(),
            {
                "timeSec": 1736942400,
                "open": 100.5,
                "high": 102.0,
                "low": 99.25,
                "close": 101.75,
                "volume": 42.5,
                "source": "binance",
                "timeframe": "1h",
                "closed": True,
            },
        )

        expected = {
            "1m": 60,
            "M1": 60,
            "3m": 180,
            "5m": 300,
            "M5": 300,
            "15m": 900,
            "M15": 900,
            "30m": 1800,
            "M30": 1800,
            "1h": 3600,
            "H1": 3600,
            "2h": 7200,
            "4h": 14400,
            "H4": 14400,
            "1d": 86400,
            "D1": 86400,
            "1w": 604800,
            "W1": 604800,
        }
        for tf, sec in expected.items():
            self.assertEqual(timeframe_to_seconds(tf), sec, msg=f"tf={tf}")
        self.assertEqual(normalize_timeframe("H4"), "4h")
        with self.assertRaises(ValueError):
            timeframe_to_seconds("7m")

    def test_normalize_broker_timestamp_negative_offsets_and_ms(self) -> None:
        # 2025-01-15 12:00:00 UTC
        utc_ts = int(datetime(2025, 1, 15, 12, 0, 0, tzinfo=timezone.utc).timestamp())

        # Negative offset -5h (EST): broker server clock reads 07:00:00 (utc - 5h)
        raw_est = utc_ts - 5 * 3600
        self.assertEqual(
            OhlcMerger.normalize_broker_timestamp(raw_est, offset_seconds=-5 * 3600),
            utc_ts,
        )

        # Negative offset -4h (EDT): broker server clock reads 08:00:00 (utc - 4h)
        raw_edt = utc_ts - 4 * 3600
        self.assertEqual(
            OhlcMerger.normalize_broker_timestamp(raw_edt, offset_seconds=-4 * 3600),
            utc_ts,
        )

        # Milliseconds auto-normalization
        self.assertEqual(
            OhlcMerger.normalize_broker_timestamp(raw_est * 1000, offset_seconds=-5 * 3600),
            utc_ts,
        )

        # Bounds validation
        with self.assertRaises(ValueError):
            OhlcMerger.normalize_broker_timestamp(utc_ts, offset_seconds=-13 * 3600)
        with self.assertRaises(ValueError):
            OhlcMerger.normalize_broker_timestamp(utc_ts, offset_seconds=15 * 3600)

    def test_normalize_broker_timestamp_dst_ny_close_and_eu(self) -> None:
        # Winter (Jan 15, 2025): NY-close server (e.g., Exness/Pepperstone/Eightcap) is GMT+2
        winter_utc = int(datetime(2025, 1, 15, 12, 0, 0, tzinfo=timezone.utc).timestamp())
        winter_server = winter_utc + 2 * 3600
        self.assertEqual(
            OhlcMerger.normalize_broker_timestamp(winter_server, dst_mode="ny-close"),
            winter_utc,
        )

        # Summer (Jul 15, 2025): NY-close server automatically shifts to GMT+3
        summer_utc = int(datetime(2025, 7, 15, 12, 0, 0, tzinfo=timezone.utc).timestamp())
        summer_server = summer_utc + 3 * 3600
        self.assertEqual(
            OhlcMerger.normalize_broker_timestamp(summer_server, dst_mode="ny-close"),
            summer_utc,
        )

        # Explicit negative US-Eastern base (-5h winter / -4h summer) with ny-close DST
        self.assertEqual(
            OhlcMerger.normalize_broker_timestamp(
                winter_utc - 5 * 3600, offset_seconds=-5 * 3600, dst_mode="ny-close"
            ),
            winter_utc,
        )
        self.assertEqual(
            OhlcMerger.normalize_broker_timestamp(
                summer_utc - 4 * 3600, offset_seconds=-5 * 3600, dst_mode="ny-close"
            ),
            summer_utc,
        )

        # EU DST (Europe/London): GMT+0 winter, GMT+1 summer
        self.assertEqual(
            OhlcMerger.normalize_broker_timestamp(winter_utc, dst_mode="eu"),
            winter_utc,
        )
        self.assertEqual(
            OhlcMerger.normalize_broker_timestamp(summer_utc + 3600, dst_mode="eu"),
            summer_utc,
        )

    def test_bucket_start_sec_vn_stock_ict_vs_crypto_utc(self) -> None:
        ict = ZoneInfo("Asia/Ho_Chi_Minh")
        # Wednesday 2025-01-15 10:35:00 ICT (= 03:35:00 UTC)
        sample_ict = datetime(2025, 1, 15, 10, 35, 0, tzinfo=ict)
        sample_ts = int(sample_ict.timestamp())

        # 2h in ICT -> 10:00 ICT (03:00 UTC); in UTC -> 02:00 UTC (09:00 ICT)
        vn_2h = OhlcMerger.bucket_start_sec(sample_ts, "2h", market="vn-stock")
        dt_vn_2h = datetime.fromtimestamp(vn_2h, tz=ict)
        self.assertEqual((dt_vn_2h.hour, dt_vn_2h.minute), (10, 0))

        crypto_2h = OhlcMerger.bucket_start_sec(sample_ts, "2h", market="crypto")
        self.assertNotEqual(vn_2h, crypto_2h)
        self.assertEqual(
            datetime.fromtimestamp(crypto_2h, tz=timezone.utc).hour, 2
        )

        # 4h in ICT -> 08:00 ICT (01:00 UTC); in UTC -> 00:00 UTC (07:00 ICT)
        vn_4h = OhlcMerger.bucket_start_sec(sample_ts, "4h", market="vn-stock")
        dt_vn_4h = datetime.fromtimestamp(vn_4h, tz=ict)
        self.assertEqual((dt_vn_4h.hour, dt_vn_4h.minute), (8, 0))

        # 1d in ICT -> 00:00 ICT
        vn_1d = OhlcMerger.bucket_start_sec(sample_ts, "1d", market="vn-stock")
        dt_vn_1d = datetime.fromtimestamp(vn_1d, tz=ict)
        self.assertEqual((dt_vn_1d.year, dt_vn_1d.month, dt_vn_1d.day, dt_vn_1d.hour), (2025, 1, 15, 0))

        # 1w in ICT -> Monday 2025-01-13 00:00:00 ICT (= Sunday 2025-01-12 17:00:00 UTC)
        vn_1w = OhlcMerger.bucket_start_sec(sample_ts, "1w", market="vn-stock")
        dt_vn_1w = datetime.fromtimestamp(vn_1w, tz=ict)
        self.assertEqual(dt_vn_1w.weekday(), 0)
        self.assertEqual((dt_vn_1w.year, dt_vn_1w.month, dt_vn_1w.day, dt_vn_1w.hour), (2025, 1, 13, 0))

        # 1w in crypto -> Monday 2025-01-13 00:00:00 UTC
        crypto_1w = OhlcMerger.bucket_start_sec(sample_ts, "1w", market="crypto")
        dt_crypto_1w = datetime.fromtimestamp(crypto_1w, tz=timezone.utc)
        self.assertEqual(dt_crypto_1w.weekday(), 0)
        self.assertEqual((dt_crypto_1w.year, dt_crypto_1w.month, dt_crypto_1w.day, dt_crypto_1w.hour), (2025, 1, 13, 0))

    def test_merge_tick_forming_rolling_and_stale_ignored(self) -> None:
        base = 1736942400  # 12:00:00 UTC
        bars: list[CanonicalBar] = []

        # Tick 1: opens forming bar
        bars = OhlcMerger.merge_tick(
            bars, price=100.0, volume=1.5, time_sec=base + 5, source="binance", timeframe="1m"
        )
        self.assertEqual(len(bars), 1)
        self.assertFalse(bars[0].closed)
        self.assertEqual(bars[0].time_sec, base)

        # Tick 2 & 3: same bucket updates high/low/close/volume
        bars = OhlcMerger.merge_tick(
            bars, price=105.0, volume=2.0, time_sec=base + 20, source="binance", timeframe="1m"
        )
        bars = OhlcMerger.merge_tick(
            bars, price=98.5, volume=0.5, time_sec=base + 45, source="binance", timeframe="1m"
        )
        self.assertEqual(len(bars), 1)
        self.assertEqual((bars[0].open, bars[0].high, bars[0].low, bars[0].close), (100.0, 105.0, 98.5, 98.5))
        self.assertAlmostEqual(bars[0].volume, 4.0)
        self.assertFalse(bars[0].closed)

        # Tick 4: crosses into next 1m bucket -> closes previous bar, appends new forming bar
        bars = OhlcMerger.merge_tick(
            bars, price=99.0, volume=3.0, time_sec=base + 62, source="binance", timeframe="1m"
        )
        self.assertEqual(len(bars), 2)
        self.assertTrue(bars[0].closed)
        self.assertFalse(bars[1].closed)
        self.assertEqual(bars[1].time_sec, base + 60)

        # Tick 5: stale out-of-order tick from previous closed bucket -> ignored
        bars_after_stale = OhlcMerger.merge_tick(
            bars, price=150.0, volume=99.0, time_sec=base + 10, source="binance", timeframe="1m"
        )
        self.assertEqual(bars_after_stale, bars)

    def test_merge_bars_reconnect_backfill_dedup_without_gaps(self) -> None:
        base = 1736942400
        existing = [
            CanonicalBar(base, 100, 101, 99, 100.5, 10, "binance", "1m", closed=True),
            # Partial forming bar before disconnect
            CanonicalBar(base + 60, 100.5, 101.0, 100.0, 100.8, 3, "binance", "1m", closed=False),
            # Reconnected later with new forming bar at base + 180 (missing base + 120)
            CanonicalBar(base + 180, 102.0, 103.0, 101.5, 102.5, 5, "binance", "1m", closed=False),
        ]
        incoming = [
            # Closed backfill for base + 60 should replace partial forming bar
            CanonicalBar(base + 60, 100.5, 102.2, 99.8, 101.5, 18, "binance", "1m", closed=True),
            # Missing bar base + 120 filled in
            CanonicalBar(base + 120, 101.5, 102.4, 101.0, 102.0, 12, "binance", "1m", closed=True),
            # Forming incoming bar for base should NOT overwrite existing closed bar
            CanonicalBar(base, 999, 999, 999, 999, 1, "binance", "1m", closed=False),
        ]

        merged = OhlcMerger.merge_bars(existing, incoming)
        self.assertEqual([b.time_sec for b in merged], [base, base + 60, base + 120, base + 180])
        # Existing closed bar preserved over incoming forming bar
        self.assertEqual(merged[0].close, 100.5)
        self.assertTrue(merged[0].closed)
        # Incoming closed backfill replaced existing partial forming bar
        self.assertEqual(merged[1].close, 101.5)
        self.assertEqual(merged[1].volume, 18)
        self.assertTrue(merged[1].closed)
        # Zero gaps after reconnect backfill
        self.assertEqual(OhlcMerger.detect_gaps(merged, "1m", market="crypto"), [])

    def test_detect_gaps_real_vs_market_closures(self) -> None:
        # 1. Crypto: real 2-bar gap detected
        base = 1736942400  # 2025-01-15 12:00 UTC
        crypto_bars = [
            CanonicalBar(base, 1, 2, 1, 2, 1, "binance", "1h"),
            CanonicalBar(base + 3 * 3600, 2, 3, 2, 3, 1, "binance", "1h"),
        ]
        crypto_gaps = OhlcMerger.detect_gaps(crypto_bars, "1h", market="crypto")
        self.assertEqual(len(crypto_gaps), 1)
        self.assertEqual(
            crypto_gaps[0],
            {"fromSec": base + 3600, "toSec": base + 3 * 3600, "missingBars": 2},
        )

        # 2. FX weekend (winter): Friday 2025-01-17 21:00 UTC (16:00 NY) -> Sunday 2025-01-19 22:00 UTC (17:00 NY)
        fri_last = int(datetime(2025, 1, 17, 21, 0, 0, tzinfo=timezone.utc).timestamp())
        sun_open = int(datetime(2025, 1, 19, 22, 0, 0, tzinfo=timezone.utc).timestamp())
        fx_weekend_bars = [
            CanonicalBar(fri_last, 1.03, 1.04, 1.02, 1.035, 100, "mt5", "1h"),
            CanonicalBar(sun_open, 1.035, 1.04, 1.03, 1.038, 120, "mt5", "1h"),
        ]
        self.assertEqual(OhlcMerger.detect_gaps(fx_weekend_bars, "1h", market="fx"), [])

        # FX mid-week missing bars ARE detected
        wed_10 = int(datetime(2025, 1, 15, 10, 0, 0, tzinfo=timezone.utc).timestamp())
        wed_13 = int(datetime(2025, 1, 15, 13, 0, 0, tzinfo=timezone.utc).timestamp())
        fx_gap = OhlcMerger.detect_gaps(
            [
                CanonicalBar(wed_10, 1.0, 1.1, 0.9, 1.05, 10, "mt5", "1h"),
                CanonicalBar(wed_13, 1.05, 1.1, 1.0, 1.08, 10, "mt5", "1h"),
            ],
            "1h",
            market="fx",
        )
        self.assertEqual(len(fx_gap), 1)
        self.assertEqual(fx_gap[0]["missingBars"], 2)

        # 3. VN-Stock overnight & lunch break NOT flagged as false gaps
        ict = ZoneInfo("Asia/Ho_Chi_Minh")
        mon_1115 = int(datetime(2025, 1, 13, 11, 15, 0, tzinfo=ict).timestamp())
        mon_1300 = int(datetime(2025, 1, 13, 13, 0, 0, tzinfo=ict).timestamp())
        mon_1445 = int(datetime(2025, 1, 13, 14, 45, 0, tzinfo=ict).timestamp())
        tue_0900 = int(datetime(2025, 1, 14, 9, 0, 0, tzinfo=ict).timestamp())

        # Lunch break (11:15 -> 13:00 ICT)
        self.assertEqual(
            OhlcMerger.detect_gaps(
                [
                    CanonicalBar(mon_1115, 10, 11, 9, 10.5, 50, "vn-stock", "15m"),
                    CanonicalBar(mon_1300, 10.5, 11, 10, 10.8, 60, "vn-stock", "15m"),
                ],
                "15m",
                market="vn-stock",
            ),
            [],
        )

        # Overnight (Mon 14:45 -> Tue 09:00 ICT)
        self.assertEqual(
            OhlcMerger.detect_gaps(
                [
                    CanonicalBar(mon_1445, 10, 11, 9, 10.5, 50, "vn-stock", "15m"),
                    CanonicalBar(tue_0900, 10.5, 11, 10, 10.8, 60, "vn-stock", "15m"),
                ],
                "15m",
                market="vn-stock",
            ),
            [],
        )

        # Intraday VN-Stock real gap (09:00 -> 09:45 ICT misses 09:15 and 09:30)
        tue_0945 = int(datetime(2025, 1, 14, 9, 45, 0, tzinfo=ict).timestamp())
        vn_real_gap = OhlcMerger.detect_gaps(
            [
                CanonicalBar(tue_0900, 10, 11, 9, 10.5, 50, "vn-stock", "15m"),
                CanonicalBar(tue_0945, 10.5, 11, 10, 10.8, 60, "vn-stock", "15m"),
            ],
            "15m",
            market="vn-stock",
        )
        self.assertEqual(len(vn_real_gap), 1)
        self.assertEqual(vn_real_gap[0]["missingBars"], 2)


if __name__ == "__main__":
    unittest.main()
