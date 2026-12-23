"""Server model selection from Groq's live model list (metadata only, never inference)."""

import json
import os
import re
import threading
from time import monotonic
from urllib.request import Request

from BE.chart_assistant_transport import provider_urlopen

# Ranked by analytical strength for JSON chart analysis. These are only
# preferences: a model is used only when the live provider list contains it.
DEFAULT_PREFERENCE = (
    "openai/gpt-oss-120b",
    "moonshotai/kimi-k2-instruct-0905",
    "moonshotai/kimi-k2-instruct",
    "qwen/qwen3-32b",
    "meta-llama/llama-4-maverick-17b-128e-instruct",
    "llama-3.3-70b-versatile",
    "openai/gpt-oss-20b",
    "meta-llama/llama-4-scout-17b-16e-instruct",
)
MODEL_ID = re.compile(r"[A-Za-z0-9._/-]{1,160}")
# Speech, safety classifiers and agentic/tool systems cannot answer this route.
EXCLUDED = re.compile(
    r"whisper|guard|tts|playai|orpheus|compound|safeguard|embed|vision-preview|"
    r"allam|saba",
    re.I,
)
REASONING = re.compile(r"gpt-oss|qwen3|deepseek-r1|qwq|reason", re.I)
MIN_CONTEXT_WINDOW = 32_000
# Short: the lookup runs before the 70s stream budget inside the 75s SSE deadline.
LIST_TIMEOUT_SECONDS = 5
FAILURE_RETRY_SECONDS = 60

_lock = threading.Lock()
_cache = {"at": None, "ids": None, "failed_at": None}


def cache_seconds():
    try:
        return max(60, min(86_400, int(os.getenv("GROQ_MODEL_CACHE_SECONDS", "900"))))
    except ValueError:
        return 900


def preference():
    raw = os.getenv("GROQ_MODEL_PREFERENCE", "").strip()
    if not raw:
        return DEFAULT_PREFERENCE
    values = tuple(
        item.strip()
        for item in raw.split(",")
        if item.strip() and MODEL_ID.fullmatch(item.strip())
    )
    return values or DEFAULT_PREFERENCE


def parameter_billions(model_id):
    sizes = [float(size) for size in re.findall(r"(\d+(?:\.\d+)?)b(?![a-z])", model_id)]
    return max(sizes) if sizes else 0.0


def usable(item):
    if not isinstance(item, dict):
        return None
    model_id = item.get("id")
    if not isinstance(model_id, str) or not MODEL_ID.fullmatch(model_id):
        return None
    if EXCLUDED.search(model_id) or item.get("active") is False:
        return None
    window = item.get("context_window")
    if isinstance(window, int) and 0 < window < MIN_CONTEXT_WINDOW:
        return None
    return model_id


def rank_models(items, preferred=None):
    """Return listed chat models ordered strongest first (pure; tested with fakes)."""
    preferred = tuple(preferred or preference())
    ids = []
    for item in items if isinstance(items, list) else []:
        model_id = usable(item)
        if model_id and model_id not in ids:
            ids.append(model_id)

    def score(model_id):
        if model_id in preferred:
            return (0, preferred.index(model_id), 0.0, model_id)
        # Unknown listed models: reasoning-capable and larger first.
        return (
            1,
            0 if REASONING.search(model_id) else 1,
            -parameter_billions(model_id),
            model_id,
        )

    return sorted(ids, key=score)


def fetch_models(config):
    request = Request(
        config.base_url + "/models",
        headers={
            "Authorization": "Bearer " + config.key,
            "Accept": "application/json",
            "User-Agent": "ZoneTrading/1.0",
        },
    )
    with provider_urlopen(request, timeout=LIST_TIMEOUT_SECONDS) as response:
        raw = response.read(1_000_001)
    if len(raw) > 1_000_000:
        raise ValueError("model list too large")
    value = json.loads(raw)
    if not isinstance(value, dict) or not isinstance(value.get("data"), list):
        raise ValueError("invalid model list")
    return value["data"]


def cached_model():
    with _lock:
        ids = _cache["ids"]
    return ids[0] if ids else None


def resolve_model(config, fetch=fetch_models, now=monotonic):
    """Configured override wins; otherwise strongest listed model, else safe fallback."""
    if config.model_override or not config.key:
        return config.model, "override" if config.model_override else "fallback"
    current = now()
    with _lock:
        ids, at, failed = _cache["ids"], _cache["at"], _cache["failed_at"]
        if ids and at is not None and current - at < cache_seconds():
            return ids[0], "auto"
        if failed is not None and current - failed < FAILURE_RETRY_SECONDS:
            return (ids[0], "auto") if ids else (config.model, "fallback")
    try:
        ranked = rank_models(fetch(config))
    except Exception:  # noqa: BLE001 - e.g. http.client.IncompleteRead
        # Metadata failure never blocks chat; keep the last good list or fallback.
        # The exception is deliberately not logged: it may echo provider data.
        with _lock:
            _cache["failed_at"] = current
            ids = _cache["ids"]
        return (ids[0], "auto") if ids else (config.model, "fallback")
    with _lock:
        if ranked:
            _cache.update({"ids": ranked, "at": current, "failed_at": None})
        else:
            _cache["failed_at"] = current
    return (ranked[0], "auto") if ranked else (config.model, "fallback")


def reset_cache():
    with _lock:
        _cache.update({"at": None, "ids": None, "failed_at": None})
