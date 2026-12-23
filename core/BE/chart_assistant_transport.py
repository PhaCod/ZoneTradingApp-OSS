"""Provider-local IPv4 preference; TLS still authenticates the original hostname."""

import http.client
import socket
import ssl
from time import monotonic
from urllib.request import HTTPSHandler, build_opener


def connect_provider(
    address, timeout=socket._GLOBAL_DEFAULT_TIMEOUT, source_address=None
):
    host, port = address
    effective_timeout = 10 if timeout is socket._GLOBAL_DEFAULT_TIMEOUT else timeout
    deadline = monotonic() + min(10, effective_timeout)
    addresses = socket.getaddrinfo(host, port, 0, socket.SOCK_STREAM)
    # Broken IPv6 routes otherwise cost one socket timeout for each AAAA address
    # before urllib ever tries a working A address. Do not alter global DNS/socket state.
    addresses.sort(key=lambda item: item[0] != socket.AF_INET)
    # If IPv4 itself is broken, give the first IPv6 route a turn before spending
    # the whole connect budget on every A record.
    first_v6 = next(
        (index for index, item in enumerate(addresses) if item[0] == socket.AF_INET6),
        None,
    )
    if first_v6 is not None and first_v6 > 1:
        addresses.insert(1, addresses.pop(first_v6))
    failure = None
    seen = set()
    for family, kind, protocol, _canonical, destination in addresses:
        if (family, destination) in seen:
            continue
        seen.add((family, destination))
        remaining = deadline - monotonic()
        if remaining <= 0:
            break
        connection = socket.socket(family, kind, protocol)
        try:
            connection.settimeout(min(3, remaining))
            if source_address:
                connection.bind(source_address)
            connection.connect(destination)
            connection.settimeout(effective_timeout)
            return connection
        except OSError as error:
            failure = error
            connection.close()
    if failure:
        raise failure
    raise TimeoutError("AI provider connection timed out")


class ProviderHTTPSConnection(http.client.HTTPSConnection):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._create_connection = connect_provider


class ProviderHTTPSHandler(HTTPSHandler):
    def https_open(self, request):
        return self.do_open(
            ProviderHTTPSConnection,
            request,
            context=self._context,
        )


def provider_ssl_context():
    """Windows store plus certifi's Mozilla roots, still verifying every hostname.

    A fresh Windows (Sandbox, VPS) downloads missing roots only for CryptoAPI
    callers, so Python's TLS rejects chains such as GlobalSign R46 (DNSE,
    VNDirect) until something else on the machine fetched that root.
    """
    context = ssl.create_default_context()
    try:
        import certifi

        context.load_verify_locations(cafile=certifi.where())
    except (ImportError, OSError, ssl.SSLError):
        pass
    return context


# Openers do not retain API keys, cookies or response bodies. Connection pooling
# and process-wide network overrides are intentionally absent.
_opener = build_opener(ProviderHTTPSHandler(context=provider_ssl_context()))


def provider_urlopen(request, timeout):
    return _opener.open(request, timeout=timeout)
