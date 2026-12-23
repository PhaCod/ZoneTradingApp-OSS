"""What a connection code or a typed server address may be."""

from __future__ import annotations

import ipaddress
import re
from urllib.parse import urlsplit


class CodeError(ValueError):
    """The connection code or the address cannot be used."""


def _is_near(host: str) -> bool:
    """This PC or its own network, where a host without a domain is reached."""

    if host == "localhost":
        return True
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        return False
    return address.is_loopback or address.is_private


def clean_server(text: str) -> str:
    """``https://name``. Plain HTTP only nearby: orders and the token travel over it."""

    text = text.strip()
    if text and "://" not in text:
        text = f"https://{text}"
    try:
        parts = urlsplit(text)
        host = parts.hostname
    except ValueError as error:
        raise CodeError("code_unreadable") from error
    if not host or parts.username or parts.password or parts.query:
        raise CodeError("code_unreadable")
    if parts.scheme != "https" and not (parts.scheme == "http" and _is_near(host)):
        raise CodeError("server_not_secure")
    return f"{parts.scheme}://{parts.netloc}{parts.path.rstrip('/')}"


def split_code(text: str) -> tuple[str, str]:
    """``https://server/#CODE`` as (server, code)."""

    server, _mark, code = text.strip().partition("#")
    if not server or not re.fullmatch(r"[A-Za-z0-9-]{8,20}", code):
        raise CodeError("code_unreadable")
    return clean_server(server), code
