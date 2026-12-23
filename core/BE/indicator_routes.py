"""FastAPI routes for custom indicators (``/api/indicators/*``).

Supports authenticated Human JWTs and scoped Agent PATs:
- ``GET /api/indicators/custom``: Human JWT or Agent PAT with ``read:market`` or ``run:backtest``
- ``POST /api/indicators/custom``: Human JWT or Agent PAT with ``write:workspace``
- ``DELETE /api/indicators/custom/{indicator_id}``: Human JWT or Agent PAT with ``write:workspace``
"""

from __future__ import annotations

from typing import Any, Sequence

from fastapi import APIRouter, Header, HTTPException
from pydantic import BaseModel, Field

from BE import access_control, agent_auth
from zonetrading_sdk.indicators.base import default_registry
from zonetrading_sdk.indicators.store import (
    IndicatorNotFoundError,
    IndicatorValidationError,
    delete_custom_indicator,
    list_custom_indicators,
    save_custom_indicator,
)

router = APIRouter(prefix="/api/indicators", tags=["indicators"])


def _require_authenticated_principal(
    authorization: str | None,
) -> access_control.Principal:
    if not authorization:
        raise access_control.http_error(401, access_control.SESSION_INVALID)
    principal = access_control.principal_for(authorization)
    if not principal.authenticated or not principal.user_id:
        raise access_control.http_error(401, access_control.SESSION_INVALID)
    return principal


def _require_scope(
    authorization: str | None,
    required_scope: str | Sequence[str],
) -> access_control.Principal:
    principal = _require_authenticated_principal(authorization)
    agent_auth.require_agent_scope(principal, required_scope, allow_human=True)
    return principal


def _owner_id(principal: access_control.Principal) -> str:
    return f"user:{principal.user_id}"


class CustomIndicatorCreateRequest(BaseModel):
    id: str | None = None
    name: str
    title: str | None = None
    kind: str = "formula"
    overlay: bool = True
    params: Any = Field(default_factory=dict)
    definition: dict[str, Any]


@router.get("/custom")
def get_custom_indicators(
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    """List owner-isolated custom indicators alongside built-in SDK indicators."""
    principal = _require_scope(authorization, ("read:market", "run:backtest"))
    indicators = list_custom_indicators(_owner_id(principal))
    builtins = default_registry.list_indicators()
    return {
        "indicators": indicators,
        "builtins": builtins,
    }


@router.post("/custom")
def create_or_update_custom_indicator(
    body: CustomIndicatorCreateRequest,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    """Validate and persist a declarative ``formula`` or ``pine`` custom indicator."""
    principal = _require_scope(authorization, "write:workspace")
    try:
        saved = save_custom_indicator(
            _owner_id(principal),
            indicator_id=body.id,
            name=body.name,
            title=body.title,
            kind=body.kind,
            overlay=body.overlay,
            params=body.params,
            definition=body.definition,
        )
    except IndicatorValidationError as exc:
        raise HTTPException(
            422,
            {"code": "invalid_indicator", "message": str(exc)},
        ) from exc
    return {"indicator": saved}


@router.delete("/custom/{indicator_id}")
def remove_custom_indicator(
    indicator_id: str,
    authorization: str | None = Header(default=None),
) -> dict[str, Any]:
    """Delete an owner-isolated custom indicator by ID."""
    principal = _require_scope(authorization, "write:workspace")
    try:
        return delete_custom_indicator(_owner_id(principal), indicator_id)
    except IndicatorNotFoundError as exc:
        raise HTTPException(
            404,
            {"code": "indicator_not_found", "message": str(exc)},
        ) from exc


__all__ = ["CustomIndicatorCreateRequest", "router"]
