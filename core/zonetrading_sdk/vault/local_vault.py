"""Local encrypted credential vault using stdlib crypto + Windows DPAPI."""

from __future__ import annotations

import base64
import ctypes
import hashlib
import hmac
import json
import os
import secrets
import sqlite3
import subprocess
import threading
import time
from contextlib import closing
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from zonetrading_sdk.errors import AuthExpiredError
from zonetrading_sdk.fallback import is_vault_enabled

_PBKDF2_ITERATIONS = 120_000
_AEAD_NONCE_SIZE = 16
_AEAD_TAG_SIZE = 32
_MASTER_KEY_SIZE = 32
_CRYPTPROTECT_UI_FORBIDDEN = 0x1
_DPAPI_ENTROPY = b"ZoneTrading.LocalCredentialVault.v1"
_LOCAL_ENVELOPE_DOMAIN = b"ZoneTrading.LocalEnvelope.v1"


class VaultError(AuthExpiredError):
    """Base error for local credential vault operations."""

    status_code = 401
    code = "VAULT_ERROR"


class VaultLockedError(VaultError):
    """Raised when an operation requires an unlocked vault."""

    status_code = 423
    code = "VAULT_LOCKED"


class VaultAuthError(VaultError):
    """Raised when PIN verification or ciphertext integrity verification fails."""

    status_code = 401
    code = "VAULT_AUTH_FAILED"


def mask_api_key(api_key: str) -> str:
    """Return a non-sensitive preview of an API key."""

    key = (api_key or "").strip()
    if not key:
        return ""
    if len(key) <= 4:
        return "****"
    if len(key) <= 8:
        return f"{key[:2]}****{key[-2:]}"
    return f"{key[:4]}...{key[-4:]}"


def _zeroize_bytearray(buf: bytearray | None) -> None:
    """Overwrite a mutable bytearray in place with zero bytes."""

    if buf is None:
        return
    for idx in range(len(buf)):
        buf[idx] = 0


def _derive_subkeys(key: bytes, nonce: bytes) -> tuple[bytes, bytes]:
    enc_key = hmac.new(key, b"zt-vault-enc-v1" + nonce, hashlib.sha256).digest()
    mac_key = hmac.new(key, b"zt-vault-mac-v1" + nonce, hashlib.sha256).digest()
    return enc_key, mac_key


def _sha256_ctr_xor(enc_key: bytes, nonce: bytes, data: bytes) -> bytes:
    """XOR data with a deterministic SHA-256 CTR keystream."""

    out = bytearray(len(data))
    offset = 0
    counter = 0
    total = len(data)
    while offset < total:
        block = hashlib.sha256(
            enc_key + nonce + counter.to_bytes(8, "big")
        ).digest()
        chunk_len = min(32, total - offset)
        for i in range(chunk_len):
            out[offset + i] = data[offset + i] ^ block[i]
        offset += chunk_len
        counter += 1
    result = bytes(out)
    _zeroize_bytearray(out)
    return result


def _aead_encrypt(key: bytes, plaintext: bytes, *, aad: bytes = b"") -> bytes:
    """Encrypt-then-MAC using SHA-256 CTR + HMAC-SHA256."""

    if len(key) != _MASTER_KEY_SIZE:
        raise VaultError("Invalid vault encryption key length.")
    nonce = secrets.token_bytes(_AEAD_NONCE_SIZE)
    enc_key, mac_key = _derive_subkeys(key, nonce)
    ciphertext = _sha256_ctr_xor(enc_key, nonce, plaintext)
    tag = hmac.new(
        mac_key,
        b"zt-vault-aead-v1" + len(aad).to_bytes(4, "big") + aad + nonce + ciphertext,
        hashlib.sha256,
    ).digest()
    return nonce + tag + ciphertext


def _aead_decrypt(key: bytes, blob: bytes, *, aad: bytes = b"") -> bytes:
    """Verify HMAC-SHA256 tag and decrypt SHA-256 CTR ciphertext."""

    if len(key) != _MASTER_KEY_SIZE:
        raise VaultError("Invalid vault decryption key length.")
    min_len = _AEAD_NONCE_SIZE + _AEAD_TAG_SIZE
    if len(blob) < min_len:
        raise VaultAuthError("Corrupted vault ciphertext.")
    nonce = blob[:_AEAD_NONCE_SIZE]
    tag = blob[_AEAD_NONCE_SIZE:min_len]
    ciphertext = blob[min_len:]
    enc_key, mac_key = _derive_subkeys(key, nonce)
    expected_tag = hmac.new(
        mac_key,
        b"zt-vault-aead-v1" + len(aad).to_bytes(4, "big") + aad + nonce + ciphertext,
        hashlib.sha256,
    ).digest()
    if not hmac.compare_digest(tag, expected_tag):
        raise VaultAuthError("Vault ciphertext integrity check failed.")
    return _sha256_ctr_xor(enc_key, nonce, ciphertext)


def _is_windows() -> bool:
    return os.name == "nt"


def _dpapi_protect(plaintext: bytes, entropy: bytes = _DPAPI_ENTROPY) -> bytes:
    """Protect bytes using Windows DPAPI (CryptProtectData)."""

    if not _is_windows():
        raise VaultError("Windows DPAPI is only available on Windows.")

    from ctypes import wintypes

    class _DATA_BLOB(ctypes.Structure):
        _fields_ = [
            ("cbData", wintypes.DWORD),
            ("pbData", ctypes.POINTER(ctypes.c_char)),
        ]

    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32

    crypt32.CryptProtectData.argtypes = [
        ctypes.POINTER(_DATA_BLOB),
        wintypes.LPCWSTR,
        ctypes.POINTER(_DATA_BLOB),
        ctypes.c_void_p,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.POINTER(_DATA_BLOB),
    ]
    crypt32.CryptProtectData.restype = wintypes.BOOL
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    kernel32.LocalFree.restype = ctypes.c_void_p

    in_buf = ctypes.create_string_buffer(plaintext, len(plaintext))
    in_blob = _DATA_BLOB(len(plaintext), in_buf)

    ent_buf = ctypes.create_string_buffer(entropy, len(entropy))
    ent_blob = _DATA_BLOB(len(entropy), ent_buf)

    out_blob = _DATA_BLOB()
    ok = crypt32.CryptProtectData(
        ctypes.byref(in_blob),
        "ZoneTradingVaultKey",
        ctypes.byref(ent_blob),
        None,
        None,
        _CRYPTPROTECT_UI_FORBIDDEN,
        ctypes.byref(out_blob),
    )
    if not ok:
        raise VaultError("Windows DPAPI CryptProtectData failed.")
    try:
        return ctypes.string_at(out_blob.pbData, out_blob.cbData)
    finally:
        if out_blob.pbData:
            kernel32.LocalFree(out_blob.pbData)


def _dpapi_unprotect(ciphertext: bytes, entropy: bytes = _DPAPI_ENTROPY) -> bytes:
    """Unprotect bytes using Windows DPAPI (CryptUnprotectData)."""

    if not _is_windows():
        raise VaultError("Windows DPAPI is only available on Windows.")

    from ctypes import wintypes

    class _DATA_BLOB(ctypes.Structure):
        _fields_ = [
            ("cbData", wintypes.DWORD),
            ("pbData", ctypes.POINTER(ctypes.c_char)),
        ]

    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32

    crypt32.CryptUnprotectData.argtypes = [
        ctypes.POINTER(_DATA_BLOB),
        ctypes.c_void_p,
        ctypes.POINTER(_DATA_BLOB),
        ctypes.c_void_p,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.POINTER(_DATA_BLOB),
    ]
    crypt32.CryptUnprotectData.restype = wintypes.BOOL
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    kernel32.LocalFree.restype = ctypes.c_void_p

    in_buf = ctypes.create_string_buffer(ciphertext, len(ciphertext))
    in_blob = _DATA_BLOB(len(ciphertext), in_buf)

    ent_buf = ctypes.create_string_buffer(entropy, len(entropy))
    ent_blob = _DATA_BLOB(len(entropy), ent_buf)

    out_blob = _DATA_BLOB()
    ok = crypt32.CryptUnprotectData(
        ctypes.byref(in_blob),
        None,
        ctypes.byref(ent_blob),
        None,
        None,
        _CRYPTPROTECT_UI_FORBIDDEN,
        ctypes.byref(out_blob),
    )
    if not ok:
        raise VaultAuthError("Windows DPAPI CryptUnprotectData failed.")
    try:
        return ctypes.string_at(out_blob.pbData, out_blob.cbData)
    finally:
        if out_blob.pbData:
            kernel32.LocalFree(out_blob.pbData)


def _apply_restrictive_acl(path: Path) -> None:
    """Apply restrictive file permissions (NTFS ACL on Windows, 0600 on POSIX) best-effort."""

    try:
        if _is_windows():
            user = os.environ.get("USERNAME") or os.environ.get("USER")
            if not user:
                return
            subprocess.run(
                [
                    "icacls",
                    str(path),
                    "/inheritance:r",
                    "/grant:r",
                    f"{user}:(F)",
                ],
                capture_output=True,
                check=False,
                timeout=5,
            )
        else:
            os.chmod(path, 0o600)
    except Exception:
        # Best-effort hardening: never crash on restricted CI or non-NTFS mounts.
        pass


@dataclass(frozen=True)
class CredentialRecord:
    """Broker API credential record stored in LocalCredentialVault."""

    provider_id: str
    account_id: str
    api_key: str
    api_secret: str
    passphrase: str | None = None
    trade_mode: str = "DEMO"
    permissions: tuple[str, ...] = ("read",)
    metadata: dict[str, Any] = field(default_factory=dict)

    def __repr__(self) -> str:
        return (
            f"CredentialRecord(provider_id={self.provider_id!r}, "
            f"account_id={self.account_id!r}, "
            f"api_key={mask_api_key(self.api_key)!r}, "
            f"api_secret='***REDACTED***', "
            f"passphrase={'***REDACTED***' if self.passphrase else None!r}, "
            f"trade_mode={self.trade_mode!r}, "
            f"permissions={self.permissions!r})"
        )

    def masked_summary(self) -> dict[str, Any]:
        """Return non-secret account metadata with masked API key preview."""

        return {
            "providerId": self.provider_id,
            "accountId": self.account_id,
            "tradeMode": self.trade_mode,
            "permissions": list(self.permissions),
            "metadata": dict(self.metadata),
            "apiKeyPreview": mask_api_key(self.api_key),
        }


class LocalCredentialVault:
    """Encrypted local SQLite credential vault with DPAPI, Master PIN lock, and idle auto-lock."""

    def __init__(
        self,
        path: Path | str,
        *,
        use_dpapi: bool | None = None,
        auto_lock_seconds: float = 900.0,
        clock: Callable[[], float] = time.monotonic,
        legacy_reader: Callable[[str, str], CredentialRecord | None] | None = None,
        pbkdf2_iterations: int = _PBKDF2_ITERATIONS,
    ) -> None:
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._use_dpapi = _is_windows() if use_dpapi is None else bool(use_dpapi and _is_windows())
        self._auto_lock_seconds = float(auto_lock_seconds)
        self._clock = clock
        self._legacy_reader = legacy_reader
        self._pbkdf2_iterations = max(10_000, int(pbkdf2_iterations))
        self._lock = threading.RLock()

        self._master_key: bytearray | None = None
        self._decrypted_cache: dict[tuple[str, str], CredentialRecord] = {}
        self._last_activity: float = 0.0

        self._init_storage()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.path))
        conn.row_factory = sqlite3.Row
        return conn

    def _get_meta_unlocked(self, conn: sqlite3.Connection, key: str) -> str | None:
        row = conn.execute(
            "SELECT value FROM vault_meta WHERE key = ?",
            (key,),
        ).fetchone()
        return str(row["value"]) if row is not None else None

    def _set_meta_unlocked(self, conn: sqlite3.Connection, key: str, value: str) -> None:
        conn.execute(
            "INSERT INTO vault_meta (key, value) VALUES (?, ?) "
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, value),
        )

    def _derive_local_envelope_key(self, salt: bytes) -> bytes:
        return hashlib.pbkdf2_hmac(
            "sha256",
            _LOCAL_ENVELOPE_DOMAIN + str(self.path.resolve()).encode("utf-8"),
            salt,
            10_000,
            dklen=_MASTER_KEY_SIZE,
        )

    def _init_storage(self) -> None:
        created = not self.path.exists()
        with self._lock:
            with closing(self._connect()) as conn:
                conn.execute(
                    """
                    CREATE TABLE IF NOT EXISTS vault_meta (
                        key TEXT PRIMARY KEY,
                        value TEXT NOT NULL
                    )
                    """
                )
                conn.execute(
                    """
                    CREATE TABLE IF NOT EXISTS credentials (
                        provider_id TEXT NOT NULL,
                        account_id TEXT NOT NULL,
                        trade_mode TEXT NOT NULL,
                        permissions_json TEXT NOT NULL,
                        metadata_json TEXT NOT NULL,
                        api_key_preview TEXT NOT NULL,
                        ciphertext_b64 TEXT NOT NULL,
                        updated_at_ms INTEGER NOT NULL,
                        PRIMARY KEY (provider_id, account_id)
                    )
                    """
                )
                existing_version = self._get_meta_unlocked(conn, "format_version")
                if existing_version is None:
                    raw_key = secrets.token_bytes(_MASTER_KEY_SIZE)
                    self._set_meta_unlocked(conn, "format_version", "1")
                    self._set_meta_unlocked(conn, "dpapi_enabled", "1" if self._use_dpapi else "0")
                    self._set_meta_unlocked(conn, "pin_configured", "0")
                    if self._use_dpapi:
                        wrapped = _dpapi_protect(raw_key)
                        self._set_meta_unlocked(
                            conn,
                            "master_key_wrapped",
                            base64.b64encode(wrapped).decode("ascii"),
                        )
                    else:
                        salt = secrets.token_bytes(16)
                        env_key = self._derive_local_envelope_key(salt)
                        wrapped = _aead_encrypt(env_key, raw_key, aad=b"local-master-key")
                        self._set_meta_unlocked(
                            conn,
                            "local_key_salt",
                            base64.b64encode(salt).decode("ascii"),
                        )
                        self._set_meta_unlocked(
                            conn,
                            "master_key_wrapped",
                            base64.b64encode(wrapped).decode("ascii"),
                        )
                    conn.commit()
                    self._master_key = bytearray(raw_key)
                    self._last_activity = self._clock()
                else:
                    pin_configured = self._get_meta_unlocked(conn, "pin_configured") == "1"
                    dpapi_enabled = self._get_meta_unlocked(conn, "dpapi_enabled") == "1"
                    self._use_dpapi = dpapi_enabled
                    if pin_configured:
                        # PIN-protected vaults start locked until unlock(pin) is called.
                        self._master_key = None
                        self._last_activity = 0.0
                    else:
                        self._load_unpinned_master_key_unlocked(conn)
        if created:
            _apply_restrictive_acl(self.path)

    def _load_unpinned_master_key_unlocked(self, conn: sqlite3.Connection) -> None:
        wrapped_b64 = self._get_meta_unlocked(conn, "master_key_wrapped")
        if not wrapped_b64:
            raise VaultError("Vault master key metadata is missing.")
        wrapped = base64.b64decode(wrapped_b64.encode("ascii"))
        if self._use_dpapi:
            raw_key = _dpapi_unprotect(wrapped)
        else:
            salt_b64 = self._get_meta_unlocked(conn, "local_key_salt")
            if not salt_b64:
                raise VaultError("Vault local envelope salt is missing.")
            salt = base64.b64decode(salt_b64.encode("ascii"))
            env_key = self._derive_local_envelope_key(salt)
            raw_key = _aead_decrypt(env_key, wrapped, aad=b"local-master-key")
        self._master_key = bytearray(raw_key)
        self._last_activity = self._clock()

    @property
    def dpapi_enabled(self) -> bool:
        return self._use_dpapi

    @property
    def pin_configured(self) -> bool:
        with self._lock:
            with closing(self._connect()) as conn:
                return self._get_meta_unlocked(conn, "pin_configured") == "1"

    @property
    def is_locked(self) -> bool:
        with self._lock:
            if self._master_key is None:
                return True
            if (
                self._auto_lock_seconds > 0
                and (self._clock() - self._last_activity) > self._auto_lock_seconds
            ):
                self._lock_unlocked()
                return True
            return False

    def _lock_unlocked(self) -> None:
        _zeroize_bytearray(self._master_key)
        self._master_key = None
        self._decrypted_cache.clear()
        self._last_activity = 0.0

    def lock(self) -> None:
        """Immediately lock the vault and zeroize in-memory key material and decrypted cache."""

        with self._lock:
            self._lock_unlocked()

    def _require_unlocked(self) -> bytes:
        if self._master_key is None:
            raise VaultLockedError("Credential vault is locked. Unlock with PIN first.")
        now = self._clock()
        if self._auto_lock_seconds > 0 and (now - self._last_activity) > self._auto_lock_seconds:
            self._lock_unlocked()
            raise VaultLockedError("Credential vault auto-locked due to inactivity.")
        self._last_activity = now
        return bytes(self._master_key)

    def configure_pin(self, pin: str) -> None:
        """Configure (or rotate) the vault Master PIN/passphrase. Never stores plaintext PIN."""

        if not isinstance(pin, str) or len(pin) < 4:
            raise VaultAuthError("Vault PIN must be a string of at least 4 characters.")
        with self._lock:
            master_key = self._require_unlocked()
            pin_salt = secrets.token_bytes(16)
            pin_key_salt = secrets.token_bytes(16)
            pin_bytes = pin.encode("utf-8")

            pin_hash = hashlib.pbkdf2_hmac(
                "sha256",
                b"pin-verify:" + pin_bytes,
                pin_salt,
                self._pbkdf2_iterations,
                dklen=32,
            )
            pin_wrap_key = bytearray(
                hashlib.pbkdf2_hmac(
                    "sha256",
                    b"pin-wrap:" + pin_bytes,
                    pin_key_salt,
                    self._pbkdf2_iterations,
                    dklen=_MASTER_KEY_SIZE,
                )
            )
            try:
                wrapped = _aead_encrypt(
                    bytes(pin_wrap_key),
                    master_key,
                    aad=b"pin-master-key",
                )
                if self._use_dpapi:
                    wrapped = _dpapi_protect(wrapped)
            finally:
                _zeroize_bytearray(pin_wrap_key)

            with closing(self._connect()) as conn:
                self._set_meta_unlocked(conn, "pin_configured", "1")
                self._set_meta_unlocked(
                    conn,
                    "pin_salt",
                    base64.b64encode(pin_salt).decode("ascii"),
                )
                self._set_meta_unlocked(
                    conn,
                    "pin_hash",
                    base64.b64encode(pin_hash).decode("ascii"),
                )
                self._set_meta_unlocked(
                    conn,
                    "pin_key_salt",
                    base64.b64encode(pin_key_salt).decode("ascii"),
                )
                self._set_meta_unlocked(
                    conn,
                    "pin_wrapped_master_key",
                    base64.b64encode(wrapped).decode("ascii"),
                )
                # Remove non-PIN master key envelope once PIN protection is active.
                self._set_meta_unlocked(conn, "master_key_wrapped", "")
                conn.commit()
            self._last_activity = self._clock()

    def unlock(self, pin: str) -> None:
        """Verify PIN and decrypt the vault master key into memory."""

        if not isinstance(pin, str) or not pin:
            raise VaultAuthError("Invalid vault PIN.")
        with self._lock:
            with closing(self._connect()) as conn:
                if self._get_meta_unlocked(conn, "pin_configured") != "1":
                    if self._master_key is None:
                        self._load_unpinned_master_key_unlocked(conn)
                    else:
                        self._last_activity = self._clock()
                    return

                pin_salt_b64 = self._get_meta_unlocked(conn, "pin_salt")
                pin_hash_b64 = self._get_meta_unlocked(conn, "pin_hash")
                pin_key_salt_b64 = self._get_meta_unlocked(conn, "pin_key_salt")
                wrapped_b64 = self._get_meta_unlocked(conn, "pin_wrapped_master_key")
                if not (pin_salt_b64 and pin_hash_b64 and pin_key_salt_b64 and wrapped_b64):
                    raise VaultError("Vault PIN metadata is corrupted.")

                pin_salt = base64.b64decode(pin_salt_b64.encode("ascii"))
                expected_hash = base64.b64decode(pin_hash_b64.encode("ascii"))
                pin_bytes = pin.encode("utf-8")
                candidate_hash = hashlib.pbkdf2_hmac(
                    "sha256",
                    b"pin-verify:" + pin_bytes,
                    pin_salt,
                    self._pbkdf2_iterations,
                    dklen=32,
                )
                if not hmac.compare_digest(candidate_hash, expected_hash):
                    raise VaultAuthError("Invalid vault PIN.")

                pin_key_salt = base64.b64decode(pin_key_salt_b64.encode("ascii"))
                pin_wrap_key = bytearray(
                    hashlib.pbkdf2_hmac(
                        "sha256",
                        b"pin-wrap:" + pin_bytes,
                        pin_key_salt,
                        self._pbkdf2_iterations,
                        dklen=_MASTER_KEY_SIZE,
                    )
                )
                try:
                    wrapped = base64.b64decode(wrapped_b64.encode("ascii"))
                    if self._use_dpapi:
                        wrapped = _dpapi_unprotect(wrapped)
                    raw_key = _aead_decrypt(
                        bytes(pin_wrap_key),
                        wrapped,
                        aad=b"pin-master-key",
                    )
                finally:
                    _zeroize_bytearray(pin_wrap_key)

                _zeroize_bytearray(self._master_key)
                self._master_key = bytearray(raw_key)
                self._last_activity = self._clock()

    def put_credential(
        self,
        record: CredentialRecord | None = None,
        *,
        provider_id: str | None = None,
        account_id: str | None = None,
        api_key: str | None = None,
        api_secret: str | None = None,
        passphrase: str | None = None,
        trade_mode: str = "DEMO",
        permissions: tuple[str, ...] = ("read",),
        metadata: dict[str, Any] | None = None,
    ) -> CredentialRecord:
        """Encrypt and store a credential record."""

        if record is None:
            if not (provider_id and account_id and api_key is not None and api_secret is not None):
                raise ValueError(
                    "Provide either a CredentialRecord or provider_id, account_id, api_key, and api_secret."
                )
            record = CredentialRecord(
                provider_id=provider_id,
                account_id=account_id,
                api_key=api_key,
                api_secret=api_secret,
                passphrase=passphrase,
                trade_mode=trade_mode,
                permissions=tuple(permissions),
                metadata=dict(metadata) if metadata else {},
            )

        with self._lock:
            master_key = self._require_unlocked()
            secret_payload = json.dumps(
                {
                    "api_key": record.api_key,
                    "api_secret": record.api_secret,
                    "passphrase": record.passphrase,
                    "trade_mode": record.trade_mode,
                    "permissions": list(record.permissions),
                    "metadata": dict(record.metadata),
                },
                separators=(",", ":"),
                sort_keys=True,
            ).encode("utf-8")
            aad = f"{record.provider_id}:{record.account_id}".encode("utf-8")
            ciphertext = _aead_encrypt(master_key, secret_payload, aad=aad)
            ciphertext_b64 = base64.b64encode(ciphertext).decode("ascii")
            updated_at_ms = int(time.time() * 1000)

            with closing(self._connect()) as conn:
                conn.execute(
                    """
                    INSERT INTO credentials (
                        provider_id, account_id, trade_mode, permissions_json,
                        metadata_json, api_key_preview, ciphertext_b64, updated_at_ms
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(provider_id, account_id) DO UPDATE SET
                        trade_mode = excluded.trade_mode,
                        permissions_json = excluded.permissions_json,
                        metadata_json = excluded.metadata_json,
                        api_key_preview = excluded.api_key_preview,
                        ciphertext_b64 = excluded.ciphertext_b64,
                        updated_at_ms = excluded.updated_at_ms
                    """,
                    (
                        record.provider_id,
                        record.account_id,
                        record.trade_mode,
                        json.dumps(list(record.permissions)),
                        json.dumps(dict(record.metadata), sort_keys=True),
                        mask_api_key(record.api_key),
                        ciphertext_b64,
                        updated_at_ms,
                    ),
                )
                conn.commit()
            self._decrypted_cache[(record.provider_id, record.account_id)] = record
            return record

    def get_credential(
        self, provider_id: str, account_id: str
    ) -> CredentialRecord | None:
        """Decrypt and return a credential record, or delegate to legacy_reader if vault flag is off."""

        if not is_vault_enabled() and self._legacy_reader is not None:
            return self._legacy_reader(provider_id, account_id)

        with self._lock:
            master_key = self._require_unlocked()
            cache_key = (provider_id, account_id)
            cached = self._decrypted_cache.get(cache_key)
            if cached is not None:
                return cached

            with closing(self._connect()) as conn:
                row = conn.execute(
                    """
                    SELECT provider_id, account_id, ciphertext_b64
                    FROM credentials
                    WHERE provider_id = ? AND account_id = ?
                    """,
                    (provider_id, account_id),
                ).fetchone()
            if row is None:
                return None

            aad = f"{provider_id}:{account_id}".encode("utf-8")
            ciphertext = base64.b64decode(str(row["ciphertext_b64"]).encode("ascii"))
            plaintext = _aead_decrypt(master_key, ciphertext, aad=aad)
            data = json.loads(plaintext.decode("utf-8"))
            record = CredentialRecord(
                provider_id=str(row["provider_id"]),
                account_id=str(row["account_id"]),
                api_key=str(data["api_key"]),
                api_secret=str(data["api_secret"]),
                passphrase=data.get("passphrase"),
                trade_mode=str(data.get("trade_mode", "DEMO")),
                permissions=tuple(data.get("permissions", ("read",))),
                metadata=dict(data.get("metadata", {})),
            )
            self._decrypted_cache[cache_key] = record
            return record

    def delete_credential(self, provider_id: str, account_id: str) -> bool:
        """Delete a credential record from the vault."""

        with self._lock:
            self._require_unlocked()
            self._decrypted_cache.pop((provider_id, account_id), None)
            with closing(self._connect()) as conn:
                cur = conn.execute(
                    "DELETE FROM credentials WHERE provider_id = ? AND account_id = ?",
                    (provider_id, account_id),
                )
                conn.commit()
                return cur.rowcount > 0

    def list_accounts(self) -> list[dict[str, Any]]:
        """Return metadata-only summaries of stored accounts (never api_secret or passphrase)."""

        with self._lock:
            self._require_unlocked()
            with closing(self._connect()) as conn:
                rows = conn.execute(
                    """
                    SELECT provider_id, account_id, trade_mode, permissions_json,
                           metadata_json, api_key_preview, updated_at_ms
                    FROM credentials
                    ORDER BY provider_id ASC, account_id ASC
                    """
                ).fetchall()
            results: list[dict[str, Any]] = []
            for row in rows:
                results.append(
                    {
                        "providerId": str(row["provider_id"]),
                        "accountId": str(row["account_id"]),
                        "tradeMode": str(row["trade_mode"]),
                        "permissions": json.loads(str(row["permissions_json"])),
                        "metadata": json.loads(str(row["metadata_json"])),
                        "apiKeyPreview": str(row["api_key_preview"]),
                        "updatedAtMs": int(row["updated_at_ms"]),
                    }
                )
            return results

    # ------------------------------------------------------------------
    # Issue #8: Encrypted .ztvault backup export / import
    # ------------------------------------------------------------------

    def export_ztvault(self, passphrase: str) -> bytes:
        """Export all stored credentials into a passphrase-encrypted ``.ztvault`` blob."""
        clean_pass = str(passphrase or "")
        if len(clean_pass) < 8:
            raise VaultAuthError("Backup passphrase must be at least 8 characters.")
        with self._lock:
            self._require_unlocked()
            accounts = self.list_accounts()
            records: list[dict[str, Any]] = []
            for meta in accounts:
                rec = self.get_credential(meta["providerId"], meta["accountId"])
                if rec is None:
                    continue
                records.append(
                    {
                        "providerId": rec.provider_id,
                        "accountId": rec.account_id,
                        "apiKey": rec.api_key,
                        "apiSecret": rec.api_secret,
                        "passphrase": rec.passphrase,
                        "tradeMode": rec.trade_mode,
                        "permissions": rec.permissions,
                        "metadata": rec.metadata,
                    }
                )
        payload = json.dumps(
            {"version": 1, "exportedAtMs": int(time.time() * 1000), "records": records},
            separators=(",", ":"),
        ).encode("utf-8")
        salt = secrets.token_bytes(16)
        iterations = 310_000
        key = hashlib.pbkdf2_hmac("sha256", clean_pass.encode("utf-8"), salt, iterations, dklen=32)
        aad = b"ZTV1" + salt
        encrypted = _aead_encrypt(key, payload, aad=aad)
        return b"ZTV1" + salt + encrypted

    def import_ztvault(self, blob: bytes, passphrase: str) -> int:
        """Import credentials from an encrypted ``.ztvault`` backup blob; returns count imported."""
        clean_pass = str(passphrase or "")
        if not isinstance(blob, (bytes, bytearray)) or len(blob) < 20 or bytes(blob[:4]) != b"ZTV1":
            raise VaultAuthError("Invalid .ztvault backup header.")
        salt = bytes(blob[4:20])
        encrypted = bytes(blob[20:])
        key = hashlib.pbkdf2_hmac("sha256", clean_pass.encode("utf-8"), salt, 310_000, dklen=32)
        try:
            raw = _aead_decrypt(key, encrypted, aad=b"ZTV1" + salt)
            doc = json.loads(raw.decode("utf-8"))
        except Exception as exc:
            raise VaultAuthError("Failed to decrypt .ztvault backup (wrong passphrase or tampered file).") from exc
        records = doc.get("records") if isinstance(doc, dict) else None
        if not isinstance(records, list):
            raise VaultAuthError("Malformed .ztvault payload.")
        imported = 0
        for item in records:
            if not isinstance(item, dict):
                continue
            raw_perms = item.get("permissions")
            perms = list(raw_perms) if isinstance(raw_perms, (list, tuple)) else []
            self.put_credential(
                provider_id=str(item["providerId"]),
                account_id=str(item["accountId"]),
                api_key=str(item["apiKey"]),
                api_secret=str(item["apiSecret"]),
                passphrase=str(item.get("passphrase") or ""),
                trade_mode=str(item.get("tradeMode") or "PAPER"),
                permissions=perms,
                metadata=dict(item.get("metadata") or {}),
            )
            imported += 1
        return imported


__all__ = [
    "VaultError",
    "VaultLockedError",
    "VaultAuthError",
    "CredentialRecord",
    "LocalCredentialVault",
    "mask_api_key",
]
