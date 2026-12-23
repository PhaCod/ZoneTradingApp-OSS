"""Human broker identities over stable legacy MT5 keys; no grant or data rewrite."""

from __future__ import annotations

import hashlib
import re


def metadata(source: str) -> dict:
    from BE import mt5_instances

    iid = mt5_instances.instance_id_from_provider(source)
    handle = mt5_instances.get_handle(iid) if iid else None
    if source == "mt5":
        from BE.managed_market import selected_handle

        handle = selected_handle()
    if handle is None:
        return {}
    descriptor = handle.descriptor()
    account = descriptor.get("account") or {}
    server = str(account.get("server") or descriptor.get("server") or "").strip()
    company = str(account.get("company") or "")
    label = server or str(descriptor.get("name") or "MetaTrader 5")
    slug = re.sub(r"[^a-z0-9]+", "-", server.casefold()).strip("-")
    broker_key = slug or source
    if len(broker_key) > 80:
        broker_key = broker_key[:60] + "-" + hashlib.sha256(server.encode()).hexdigest()[:12]
    from BE.app import broker_logo_url

    return {"server": server, "brokerKey": broker_key, "sourceLabel": label, "company": company, "logoUrl": broker_logo_url(company, server)}


def visible_providers(providers, principal):
    """Choose one granted, connected feed per exact broker server.

    Old provider IDs remain directly addressable. No grants are copied from an
    unselected account; all candidates are filtered before any grouping occurs.
    """
    from BE.access_control import source_allowed

    result = []
    grouped = {}
    for provider in providers:
        if not source_allowed(principal, provider.id):
            continue
        info = metadata(provider.id)
        key = info.get("brokerKey") if info.get("server") else None
        if key is None:
            result.append(provider)
            continue
        previous = grouped.get(key)
        if previous is None or (not previous.available() and provider.available()):
            grouped[key] = provider
    return result + list(grouped.values())


def equivalent(left: str, right: str) -> bool:
    from BE.symbol_mapping import split_symbol

    ls, lc = split_symbol(left)
    rs, rc = split_symbol(right)
    if lc.casefold() != rc.casefold():
        return False
    if left.casefold() == right.casefold():
        return True
    # A legacy bare rule is the old explicit per-account rule for this code.
    if ls is None or rs is None:
        return True
    li, ri = metadata(ls), metadata(rs)
    return bool(li.get("server") and li.get("brokerKey") == ri.get("brokerKey"))
