"""Stands in for cloudflared in tests: prints real-looking log lines.

Usage: ``python fake_cloudflared.py <mode> tunnel --no-autoupdate --url URL``
Modes: ``ok`` (URL, registration, then wait), ``fail`` (error, exit 1).
"""

import sys
import time

SAMPLE_OK = [
    "2026-12-05T06:26:20Z INF Thank you for trying Cloudflare Tunnel. Doing so, "
    "without a Cloudflare account, is a quick way to experiment and try it out.",
    "2026-12-05T06:26:20Z INF Requesting new quick Tunnel on trycloudflare.com...",
    "2026-12-05T06:26:22Z INF +--------------------------------------------------"
    "------------------------+",
    "2026-12-05T06:26:22Z INF |  Your quick Tunnel has been created! Visit it at "
    "(it may take some time to be reachable):  |",
    "2026-12-05T06:26:22Z INF |  https://hotels-toolbar-times-drives.trycloudflare"
    ".com                                 |",
    "2026-12-05T06:26:22Z INF Version 2026.12.0",
    "2026-12-05T06:26:26Z INF Registered tunnel connection connIndex=0 "
    "connection=b54e3e28 event=0 ip=198.41.192.37 location=sin08 protocol=quic",
]
SAMPLE_FAIL = [
    "2026-12-05T06:26:20Z INF Requesting new quick Tunnel on trycloudflare.com...",
    "2026-12-05T06:26:21Z ERR failed to request quick Tunnel: Post "
    '"https://api.trycloudflare.com/tunnel": dial tcp: lookup api.trycloudflare.com: '
    "no such host",
]


def main() -> int:
    mode = sys.argv[1]
    print("url argument:", sys.argv[-1], flush=True)
    for line in SAMPLE_OK if mode == "ok" else SAMPLE_FAIL:
        print(line, flush=True)
    if mode != "ok":
        return 1
    time.sleep(120)
    return 0


if __name__ == "__main__":
    sys.exit(main())
