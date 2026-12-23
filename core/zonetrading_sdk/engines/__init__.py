"""Optional external execution engine bridges (pure Python stdlib by default)."""

from zonetrading_sdk.engines.nautilus_bridge import (
    BridgeBackend,
    BridgeConfig,
    NautilusEngineBridge,
    canonical_bar_to_nautilus,
    detect_nautilus_trader,
    detect_rust_hotpath,
    get_bridge_diagnostics,
    nautilus_bar_to_canonical,
    nautilus_event_to_receipt,
    order_request_to_nautilus,
    redact_text,
    redact_value,
)

__all__ = [
    "BridgeBackend",
    "BridgeConfig",
    "NautilusEngineBridge",
    "canonical_bar_to_nautilus",
    "detect_nautilus_trader",
    "detect_rust_hotpath",
    "get_bridge_diagnostics",
    "nautilus_bar_to_canonical",
    "nautilus_event_to_receipt",
    "order_request_to_nautilus",
    "redact_text",
    "redact_value",
]
