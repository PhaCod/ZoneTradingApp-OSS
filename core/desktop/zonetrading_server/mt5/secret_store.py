"""Encrypt MT5 passwords at rest.

Primary backend: Windows DPAPI (``CryptProtectData``, current-user scope) through
ctypes; Wine implements it as well. Fallback: a random key file in the data dir
with an HMAC-SHA256 keystream and encrypt-then-MAC tag. The fallback only
protects against casual disclosure of ``config.json``; anyone who can read the
data dir can decrypt, so it logs a warning.
"""

from __future__ import annotations

import base64
import ctypes
import hashlib
import hmac
import logging
import os
import secrets
from pathlib import Path

logger = logging.getLogger("zonetrading_server")

ENTROPY = b"ZoneTrading MT5 instance password v1"
KEY_FILE = "mt5-secrets.key"
DPAPI_PREFIX = "dpapi:"
KEYFILE_PREFIX = "k1:"


class SecretError(Exception):
    pass


class _Blob(ctypes.Structure):
    _fields_ = [("cbData", ctypes.c_uint32), ("pbData", ctypes.POINTER(ctypes.c_char))]


def _blob(data: bytes) -> tuple[_Blob, ctypes.Array]:
    buffer = ctypes.create_string_buffer(data, len(data))
    return _Blob(len(data), ctypes.cast(buffer, ctypes.POINTER(ctypes.c_char))), buffer


def _dpapi(data: bytes, protect: bool) -> bytes:
    crypt32 = ctypes.WinDLL("crypt32", use_last_error=True)  # type: ignore[attr-defined]
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)  # type: ignore[attr-defined]
    source, _keep = _blob(data)
    entropy, _keep_entropy = _blob(ENTROPY)
    output = _Blob()
    function = crypt32.CryptProtectData if protect else crypt32.CryptUnprotectData
    ok = function(
        ctypes.byref(source),
        None,
        ctypes.byref(entropy),
        None,
        None,
        0x1,  # CRYPTPROTECT_UI_FORBIDDEN
        ctypes.byref(output),
    )
    if not ok:
        raise SecretError(f"DPAPI failed ({ctypes.get_last_error()})")
    try:
        return ctypes.string_at(output.pbData, output.cbData)
    finally:
        kernel32.LocalFree(output.pbData)


def dpapi_available() -> bool:
    if os.name != "nt":
        return False
    try:
        return _dpapi(_dpapi(b"probe", True), False) == b"probe"
    except (OSError, AttributeError, SecretError):
        return False


def _keystream(key: bytes, nonce: bytes, length: int) -> bytes:
    blocks = []
    for counter in range((length + 31) // 32):
        blocks.append(
            hmac.new(key, nonce + counter.to_bytes(8, "big"), hashlib.sha256).digest()
        )
    return b"".join(blocks)[:length]


def _apply_keyfile_acl(path: Path) -> None:
    """Restrict keyfile permissions to the current user (0o600 POSIX / icacls Windows)."""
    if os.name == "nt":
        try:
            import subprocess

            user = os.environ.get("USERNAME", "")
            if user:
                subprocess.run(
                    ["icacls", str(path), "/inheritance:r", "/grant:r", f"{user}:(R,W)"],
                    check=False,
                    capture_output=True,
                )
        except Exception:
            pass
    else:
        try:
            os.chmod(path, 0o600)
        except OSError:
            pass


class SecretStore:
    def __init__(self, data_dir: Path, use_dpapi: bool | None = None) -> None:
        self.data_dir = Path(data_dir)
        self.use_dpapi = dpapi_available() if use_dpapi is None else use_dpapi
        self._key: bytes | None = None
        if use_dpapi is None and not self.use_dpapi:
            logger.warning(
                "DPAPI unavailable; MT5 passwords use a key file in the data folder"
            )

    @property
    def backend(self) -> str:
        return "dpapi" if self.use_dpapi else "keyfile"

    def _key_bytes(self) -> bytes:
        if self._key is None:
            path = self.data_dir / KEY_FILE
            if path.is_file():
                self._key = path.read_bytes()
            else:
                self.data_dir.mkdir(parents=True, exist_ok=True)
                self._key = secrets.token_bytes(32)
                path.write_bytes(self._key)
                _apply_keyfile_acl(path)
            if len(self._key) != 32:
                raise SecretError("Invalid key file")
        return self._key

    def zeroize(self) -> None:
        """Clear cached symmetric key material from memory."""
        self._key = None

    def encrypt(self, plain: str) -> str:
        data = plain.encode("utf-8")
        if self.use_dpapi:
            return DPAPI_PREFIX + base64.b64encode(_dpapi(data, True)).decode("ascii")
        key = self._key_bytes()
        enc_key = hmac.new(key, b"enc", hashlib.sha256).digest()
        mac_key = hmac.new(key, b"mac", hashlib.sha256).digest()
        nonce = secrets.token_bytes(16)
        cipher = bytes(
            a ^ b for a, b in zip(data, _keystream(enc_key, nonce, len(data)))
        )
        tag = hmac.new(mac_key, nonce + cipher, hashlib.sha256).digest()
        return KEYFILE_PREFIX + base64.b64encode(nonce + cipher + tag).decode("ascii")

    def decrypt(self, token: str) -> str:
        try:
            if token.startswith(DPAPI_PREFIX):
                raw = base64.b64decode(token[len(DPAPI_PREFIX) :])
                return _dpapi(raw, False).decode("utf-8")
            if token.startswith(KEYFILE_PREFIX):
                raw = base64.b64decode(token[len(KEYFILE_PREFIX) :])
                key = self._key_bytes()
                enc_key = hmac.new(key, b"enc", hashlib.sha256).digest()
                mac_key = hmac.new(key, b"mac", hashlib.sha256).digest()
                if len(raw) < 48:
                    raise SecretError("Secret is truncated")
                nonce, cipher, tag = raw[:16], raw[16:-32], raw[-32:]
                expected = hmac.new(mac_key, nonce + cipher, hashlib.sha256).digest()
                if not hmac.compare_digest(tag, expected):
                    raise SecretError("Secret was modified or the key changed")
                stream = _keystream(enc_key, nonce, len(cipher))
                return bytes(a ^ b for a, b in zip(cipher, stream)).decode("utf-8")
        except (OSError, ValueError, AttributeError) as error:
            raise SecretError(type(error).__name__) from error
        raise SecretError("Unknown secret format")
