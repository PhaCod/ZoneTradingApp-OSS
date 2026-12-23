"""Workspace and reusable layout template endpoints."""

from fastapi import APIRouter, Depends, Header

from BE.workspace_identity import WorkspaceOwner, workspace_owner
from BE.workspace_models import WorkspaceDocument, WorkspaceWrite, TemplateWrite
from BE.workspace_storage import list_records, save_record, delete_record
from BE.legacy_library import router as legacy_library_router
from BE.market_depth import router as market_depth_router
from BE.liquidity_heatmap import router as liquidity_router
from BE.trading_sessions import router as trading_router
from BE.trade_journal import router as journal_router
from BE.chart_assistant import router as assistant_router
from BE.trading_ai.router import router as trading_ai_router

router = APIRouter(prefix="/api", tags=["workspaces"])
router.include_router(legacy_library_router)
router.include_router(market_depth_router)
router.include_router(liquidity_router)
router.include_router(trading_router)
router.include_router(journal_router)
router.include_router(assistant_router)
router.include_router(trading_ai_router)


@router.get("/workspaces/session")
def workspace_session(owner: WorkspaceOwner = Depends(workspace_owner)):
    return {"ownerId": owner.id, "authenticated": owner.authenticated}


@router.get("/workspaces")
def list_workspaces(owner: WorkspaceOwner = Depends(workspace_owner)):
    records = list_records("workspace_records", owner.id)
    for record in records:
        record["document"] = WorkspaceDocument.model_validate(
            record["document"]
        ).model_dump()
    return records


@router.put("/workspaces/{workspace_id}")
def save_workspace(
    workspace_id: str,
    body: WorkspaceWrite,
    owner: WorkspaceOwner = Depends(workspace_owner),
):
    return save_record(
        "workspace_records",
        owner.id,
        workspace_id,
        body.revision,
        body.document.model_dump(),
    )


@router.delete("/workspaces/{workspace_id}")
def delete_workspace(
    workspace_id: str,
    if_match: str = Header(alias="If-Match"),
    owner: WorkspaceOwner = Depends(workspace_owner),
):
    return delete_record("workspace_records", owner.id, workspace_id, if_match)


@router.get("/layout-templates")
def list_templates(owner: WorkspaceOwner = Depends(workspace_owner)):
    return list_records("layout_templates", owner.id)


@router.put("/layout-templates/{template_id}")
def save_template(
    template_id: str,
    body: TemplateWrite,
    owner: WorkspaceOwner = Depends(workspace_owner),
):
    return save_record(
        "layout_templates",
        owner.id,
        template_id,
        body.revision,
        body.document.model_dump(),
    )


@router.delete("/layout-templates/{template_id}")
def delete_template(
    template_id: str,
    if_match: str = Header(alias="If-Match"),
    owner: WorkspaceOwner = Depends(workspace_owner),
):
    return delete_record("layout_templates", owner.id, template_id, if_match)
