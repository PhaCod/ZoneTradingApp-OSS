"""Translate upstream failures without exposing upstream bodies, headers or secrets."""

import json
from fastapi import HTTPException

QUOTA_CODES = {
    "insufficient_quota",
    "billing_hard_limit_reached",
    "billing_not_active",
    "billing_error",
    "usage_limit_reached",
    "credits_exhausted",
    "organization_usage_limit_exceeded",
    "project_spend_limit_exceeded",
    "organization_spend_limit_exceeded",
    "credit_balance_too_low",
    "credit_balance_exhausted",
}


def provider_error(error):
    status = error.code
    try:
        # Inspect ONLY bounded machine-readable codes. Never forward error.message.
        raw = error.read(8193)
        value = json.loads(raw) if len(raw) <= 8192 else {}
        detail = value.get("error", {}) if isinstance(value, dict) else {}
        detail = detail if isinstance(detail, dict) else {}
        codes = {str(detail.get("code", "")), str(detail.get("type", ""))}
        retry = error.headers.get("Retry-After", "") if error.headers else ""
    except (ValueError, OSError):
        codes, retry = set(), ""
    finally:
        error.close()
    if status in (408, 504, 524):
        return provider_timeout()
    if status == 413:
        return HTTPException(
            413,
            {
                "code": "provider_context_limit",
                "message": "The AI request exceeds the provider's current input/token limit. Reduce the captured chart range or use an API account with a higher limit.",
            },
        )
    if status in (500, 502, 503):
        return HTTPException(
            503,
            {
                "code": "provider_unavailable",
                "message": "The AI provider is temporarily unavailable. Try later or choose another model; your API key may still be valid.",
            },
        )
    if codes & QUOTA_CODES:
        return HTTPException(
            429,
            {
                "code": "provider_quota_exceeded",
                "message": "AI API credits or spending quota are exhausted. Check API billing and project limits; switching models may not resolve this.",
            },
        )
    if status == 429:
        payload = {
            "code": "provider_rate_limit",
            "message": "The AI provider is limiting requests. Wait before trying again; check provider usage limits if this persists.",
        }
        if retry.isdigit():
            payload["retryAfterSeconds"] = min(300, max(1, int(retry[:6])))
        return HTTPException(429, payload)
    if status == 401:
        return HTTPException(
            401,
            {
                "code": "provider_key_rejected",
                "message": "AI provider rejected the API key",
            },
        )
    if status == 404 or "model_not_found" in codes:
        return HTTPException(
            404,
            {
                "code": "provider_model_unavailable",
                "message": "This model is unavailable to the API key. Choose another model.",
            },
        )
    if status == 403:
        return HTTPException(
            403,
            {
                "code": "provider_access_denied",
                "message": "AI provider denied access. Check project, key permissions and region restrictions.",
            },
        )
    return HTTPException(
        502,
        {
            "code": "provider_request_rejected",
            "message": "AI provider rejected the request. Check the selected model and its API compatibility.",
        },
    )


def provider_timeout(operation="chat"):
    if operation == "models":
        return HTTPException(
            504,
            {
                "code": "provider_models_timeout",
                "message": "Loading models timed out. Check the connection from Core to the provider and retry loading the list.",
            },
        )
    return HTTPException(
        504,
        {
            "code": "provider_timeout",
            "message": "The AI provider timed out. Try later, another model or a smaller request.",
        },
    )
