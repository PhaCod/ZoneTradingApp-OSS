"""Restricted, metadata-only checks for the server-owned Groq integration."""

import json
import socket
from dataclasses import replace
from threading import Event
from urllib.error import HTTPError, URLError
from urllib.request import Request

from fastapi import HTTPException
from BE.chart_assistant_errors import provider_error
from BE.chart_assistant_transport import provider_urlopen
from .config import Settings
from .groq import stream_tokens
from .knowledge import REVISION, intent, inventory, retrieve
from .market import market_context


def _failure(error):
    if isinstance(error, HTTPError):
        safe = provider_error(error)
        detail = safe.detail if isinstance(safe.detail, dict) else {}
        status = "failed" if error.code in (401, 403, 404) else "inconclusive"
        return {
            "status": status,
            "http_status": error.code,
            "code": detail.get("code", "provider_request_rejected"),
        }
    if isinstance(error, URLError):
        reason = error.reason
        code = (
            "provider_timeout"
            if isinstance(reason, (TimeoutError, socket.timeout))
            else "provider_unavailable"
        )
    elif isinstance(error, (TimeoutError, socket.timeout)):
        code = "provider_timeout"
    else:
        code = "diagnostic_failed"
    return {"status": "inconclusive", "code": code}


def _groq_models(config):
    request = Request(
        config.base_url + "/models",
        headers={
            "Authorization": "Bearer " + config.key,
            "Accept": "application/json",
            "User-Agent": "ZoneTrading/1.0",
        },
    )
    try:
        with provider_urlopen(request, timeout=10) as response:
            raw = response.read(1_000_001)
        if len(raw) > 1_000_000:
            return (
                {"status": "passed", "http_status": 200},
                {"status": "failed", "code": "model_list_too_large"},
            )
        value = json.loads(raw)
    except HTTPError as error:
        failure = _failure(error)
        return failure, {"status": "skipped", "code": failure["code"]}
    except (URLError, TimeoutError, OSError) as error:
        failure = _failure(error)
        return failure, {"status": "skipped", "code": failure["code"]}
    except (ValueError, TypeError):
        return (
            {"status": "passed", "http_status": 200},
            {"status": "failed", "code": "invalid_model_list"},
        )

    if not isinstance(value, dict) or not isinstance(value.get("data"), list):
        return (
            {"status": "passed", "http_status": 200},
            {"status": "failed", "code": "invalid_model_list"},
        )
    ids = {
        item.get("id")
        for item in value["data"]
        if isinstance(item, dict) and isinstance(item.get("id"), str)
    }
    available = config.model in ids
    return (
        {"status": "passed", "http_status": 200},
        {
            "status": "passed" if available else "failed",
            "model": config.model,
            "code": None if available else "model_not_listed",
        },
    )


def _chat_completion(config):
    probe = replace(
        config,
        output_tokens=min(config.output_tokens, 512),
        retries=0,
    )
    messages = [
        {
            "role": "system",
            "content": 'Return only a JSON object with a string field named "message".',
        },
        {
            "role": "user",
            "content": 'Reply with {"message":"diagnostic-ok"}.',
        },
    ]
    try:
        text = "".join(stream_tokens(probe, messages, Event()))
        value = json.loads(text)
        valid = isinstance(value, dict) and isinstance(value.get("message"), str)
        return {
            "status": "passed" if valid else "failed",
            "code": None if valid else "invalid_chat_response",
        }
    except HTTPException as error:
        detail = error.detail if isinstance(error.detail, dict) else {}
        return {
            "status": (
                "failed" if error.status_code in (401, 403, 404) else "inconclusive"
            ),
            "http_status": error.status_code,
            "code": detail.get("code", "provider_request_rejected"),
        }
    except (URLError, TimeoutError, OSError) as error:
        return _failure(error)
    except (ValueError, TypeError, KeyError, IndexError):
        return {"status": "failed", "code": "invalid_chat_response"}


def _openmobius():
    try:
        cards = retrieve(intent("Explain ICT fair value gap and order block", []), 3)
        bars = [
            {
                "time": 1_700_000_000 + index * 900,
                "open": 2600 + index,
                "high": 2603 + index,
                "low": 2599 + index,
                "close": 2602 + index,
                "volume": 100 + index,
            }
            for index in range(30)
        ]
        features = market_context(
            {
                "targetPaneId": "diagnostic",
                "workspace": {
                    "panes": [
                        {
                            "paneId": "diagnostic",
                            "symbol": "XAUUSD",
                            "timeframe": "15m",
                            "candles": bars,
                        }
                    ]
                },
            }
        )
        pane = features["panes"][0] if features["panes"] else {}
        ready = bool(inventory()) and bool(cards) and pane.get("barCount") == len(bars)
        return {
            "status": "passed" if ready else "failed",
            "mode": "local-bm25",
            "revision": REVISION,
            "knowledge_hits": len(cards),
            "market_features_ready": pane.get("barCount") == len(bars),
            "code": None if ready else "openmobius_not_ready",
        }
    except (
        ImportError,
        OSError,
        ValueError,
        TypeError,
        KeyError,
        IndexError,
        RuntimeError,
    ):
        return {
            "status": "failed",
            "mode": "local-bm25",
            "revision": REVISION,
            "code": "openmobius_probe_failed",
        }


def run_diagnostics(config: Settings):
    configured = bool(config.key)
    checks = {
        "backend": {"status": "passed"},
        "groq_configuration": {
            "status": "passed" if configured else "failed",
            "model": config.model,
            "code": None if configured else "groq_key_not_configured",
        },
        "openmobius": _openmobius(),
    }
    if not configured:
        checks["groq_authentication"] = {
            "status": "skipped",
            "code": "groq_key_not_configured",
        }
        checks["model_availability"] = {
            "status": "skipped",
            "code": "groq_key_not_configured",
        }
        checks["chat_completion"] = {
            "status": "skipped",
            "code": "groq_key_not_configured",
        }
        return {"checks": checks}

    authentication, model = _groq_models(config)
    checks["groq_authentication"] = authentication
    checks["model_availability"] = model
    if model["status"] == "passed":
        checks["chat_completion"] = _chat_completion(config)
    else:
        checks["chat_completion"] = {
            "status": "skipped",
            "code": model.get("code", "model_not_available"),
        }
    return {"checks": checks}
