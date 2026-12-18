"""
API Router for Content Calendar module.
Provides endpoints for viewing, managing, creating, updating, and transitioning content items.
"""
from typing import Optional, List, Dict, Any
from datetime import datetime, timezone
from pydantic import BaseModel, Field
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status, File, Form, UploadFile, Path
from app.core.limiter import limiter
from app.services.content_calendar_access import (
    require_content_calendar_reader,
    require_content_calendar_user,
)
from app.database import get_database
from app.schemas.content_calendar import (
    ContentCalendarItemCreate,
    ContentCalendarItemUpdate,
    ContentCalendarItemResponse,
    ContentCalendarListResponse,
    ContentCalendarConstantsResponse,
    ContentCalendarConstantsUpdate,
    StageMoveRequest,
    BatchUpdateRequest,
    BulkDeleteRequest,
    BulkDeleteResponse,
    BulkUpdateRequest,
    BulkUpdateResponse,
    BulkImportRequest,
    BulkImportResponse,
    ImportPreviewRequest,
    ImportJobResponse,
    ImportApplyRequest,
    AssetReorderRequest,
    LinkAssetCreate,
    DriveAssetAttachRequest,
    DrivePickerConfigResponse,
    ClientExpectationsUpdate,
)
from app.services import content_calendar_service
from app.services import content_calendar_import as content_import
from app.services.content_calendar_workflow import (
    WorkflowError,
    can_create,
    is_admin,
    is_content_lead,
    is_creative_lead,
    is_performance,
)


def can_edit_client_expectations(user: Optional[Dict[str, Any]]) -> bool:
    if not user:
        return False
    if is_performance(user):
        return False
    return is_admin(user) or is_content_lead(user) or is_creative_lead(user)


router = APIRouter(prefix="/content-calendar", tags=["Content Calendar"])


@router.get("", response_model=ContentCalendarListResponse)
@limiter.limit("120/minute")
async def list_content_items(
    request: Request,
    workspace_id: Optional[str] = Query(None, description="Filter by workspace ID"),
    client_name: Optional[str] = Query(None, description="Filter by client name"),
    stage: Optional[str] = Query(None, description="Filter by pipeline stage"),
    creative_type: Optional[str] = Query(None, description="Filter by creative type"),
    approval_status: Optional[str] = Query(None, description="Filter by approval status"),
    search: Optional[str] = Query(None, description="Search term for serial, concept, copy, hashtags"),
    start_date: Optional[str] = Query(None, description="Start date for calendar range YYYY-MM-DD"),
    end_date: Optional[str] = Query(None, description="End date for calendar range YYYY-MM-DD"),
    skip: int = Query(0, ge=0),
    limit: int = Query(500, ge=1, le=1000),
    current_user: dict = Depends(require_content_calendar_reader),
):
    """Lists content calendar items with filtering, search, pagination, and stage breakdown."""
    db = get_database()
    res = await content_calendar_service.get_items(
        db,
        workspace_id=workspace_id,
        client_name=client_name,
        stage=stage,
        creative_type=creative_type,
        approval_status=approval_status,
        search=search,
        start_date=start_date,
        end_date=end_date,
        skip=skip,
        limit=limit,
        viewer=current_user,
    )
    return res


@router.get("/constants", response_model=ContentCalendarConstantsResponse)
@limiter.limit("120/minute")
async def get_content_constants(
    request: Request,
    current_user: dict = Depends(require_content_calendar_user),
):
    """Returns all allowed dropdown options and pipeline stages matching the Excel workbook or custom settings."""
    db = get_database()
    constants = await content_calendar_service.get_constants_from_db(db)
    from app.services.content_calendar_workflow import visible_stages
    allowed = visible_stages(current_user)
    if allowed is not None:
        constants = dict(constants)
        constants["pipeline_stages"] = allowed
    return constants


@router.patch("/constants", response_model=ContentCalendarConstantsResponse)
@limiter.limit("60/minute")
async def update_content_constants(
    request: Request,
    payload: ContentCalendarConstantsUpdate,
    current_user: dict = Depends(require_content_calendar_user),
):
    """Updates custom dropdown options such as creative_types."""
    if is_performance(current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Performance Marketing cannot edit field constants.",
        )
    if not (is_admin(current_user) or is_content_lead(current_user) or is_creative_lead(current_user)):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only administrators and team leads can edit field constants.",
        )
    db = get_database()
    return await content_calendar_service.update_constants(
        db, payload.model_dump(exclude_unset=True)
    )


@router.get("/next-serial")
@limiter.limit("120/minute")
async def get_next_serial(
    request: Request,
    client_name: Optional[str] = Query(None, description="Client name to derive prefix from"),
    current_user: dict = Depends(require_content_calendar_user),
):
    """Returns the next sequential serial ID for a client, formatted as C + Client Abbr + Number."""
    db = get_database()
    serial = await content_calendar_service.peek_next_serial(db, client_name)
    return {"serial": serial}


@router.get("/creative-assignees")
@limiter.limit("120/minute")
async def list_creative_assignees(
    request: Request,
    current_user: dict = Depends(require_content_calendar_user),
):
    """Creative people a creative team lead can assign."""
    if not (is_admin(current_user) or is_creative_lead(current_user)):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only a creative team lead can assign creative work.")
    db = get_database()
    return {"assignees": await content_calendar_service.list_creative_assignees(db)}


@router.get("/content-assignees")
@limiter.limit("120/minute")
async def list_content_assignees(
    request: Request,
    current_user: dict = Depends(require_content_calendar_user),
):
    """Content people a content team lead can assign."""
    if not (is_admin(current_user) or is_content_lead(current_user)):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only a content team lead can assign content work.")
    db = get_database()
    return {"assignees": await content_calendar_service.list_content_assignees(db)}



@router.post("", response_model=ContentCalendarItemResponse, status_code=status.HTTP_201_CREATED)
@limiter.limit("60/minute")
async def create_content_item(
    request: Request,
    payload: ContentCalendarItemCreate,
    current_user: dict = Depends(require_content_calendar_user),
):
    """Creates a new content item record."""
    if not can_create(current_user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only the content team can create a campaign.")
    db = get_database()
    user_id = current_user.get("id") or str(current_user.get("_id", ""))
    user_name = current_user.get("full_name") or current_user.get("name")
    return await content_calendar_service.create_item(db, payload, user_id=user_id, user_name=user_name)


@router.post("/seed-excel", status_code=status.HTTP_200_OK)
@limiter.limit("10/minute")
async def seed_from_excel(
    request: Request,
    force: bool = Query(False, description="Force overwrite / reload from Excel"),
    current_user: dict = Depends(require_content_calendar_user),
):
    """Seed or re-sync content calendar items directly from 'Apex Campaign Content Plan.xlsx'."""
    if not is_admin(current_user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only an admin can seed the content calendar from the original workbook.")
    db = get_database()
    seeded = await content_calendar_service.seed_from_excel_if_needed(db, force=force)
    return {"message": f"Seeding completed. {seeded} items processed.", "count": seeded}


@router.post("/admin/hydrate-video-thumbs", status_code=status.HTTP_200_OK)
@limiter.limit("10/minute")
async def hydrate_video_thumbs(
    request: Request,
    item_id: Optional[str] = Query(None, description="Optional content item id or serial"),
    limit: int = Query(1, ge=1, le=20),
    current_user: dict = Depends(require_content_calendar_user),
):
    """Admin-only still capture for videos missing a thumbnail. One item at a time by default."""
    if not is_admin(current_user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only an admin can hydrate video thumbnails.")
    db = get_database()
    return await content_calendar_service.hydrate_missing_video_thumbs_job(db, item_id=item_id, limit=limit)


@router.patch("/batch", status_code=status.HTTP_200_OK)
@limiter.limit("180/minute")
async def batch_update_content_items(
    request: Request,
    payload: BatchUpdateRequest,
    current_user: dict = Depends(require_content_calendar_user),
):
    """Batch updates multiple items and fields in a single optimized DB transaction."""
    if is_performance(current_user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Performance Marketing can view the calendar but cannot change it.")
    db = get_database()
    try:
        return await content_calendar_service.batch_update_items(db, payload.updates, viewer=current_user)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc


@router.post("/bulk-update", response_model=BulkUpdateResponse, status_code=status.HTTP_200_OK)
@limiter.limit("20/minute")
async def bulk_update_content_items(
    request: Request,
    payload: BulkUpdateRequest,
    current_user: dict = Depends(require_content_calendar_user),
):
    """Applies the same opted-in fields to many campaigns. Admins only."""
    if not is_admin(current_user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only an administrator can bulk-update campaigns.")
    db = get_database()
    try:
        return await content_calendar_service.bulk_update_items(
            db,
            payload.ids,
            changes=payload.changes,
            clear_fields=payload.clear_fields,
            merge_policy=payload.merge_policy,
            notes_mode=payload.notes_mode,
            channels_mode=payload.channels_mode,
            viewer=current_user,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except WorkflowError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/bulk-update/{job_id}/revert", response_model=BulkUpdateResponse, status_code=status.HTTP_200_OK)
@limiter.limit("20/minute")
async def revert_bulk_update_content_items(
    request: Request,
    job_id: str,
    current_user: dict = Depends(require_content_calendar_user),
):
    """Restores field values captured before the last bulk update job. Admins only."""
    if not is_admin(current_user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only an administrator can revert a bulk update.")
    db = get_database()
    try:
        return await content_calendar_service.revert_bulk_update(db, job_id, viewer=current_user)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except WorkflowError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/bulk-delete", response_model=BulkDeleteResponse, status_code=status.HTTP_200_OK)
@limiter.limit("20/minute")
async def bulk_delete_content_items(
    request: Request,
    payload: BulkDeleteRequest,
    current_user: dict = Depends(require_content_calendar_user),
):
    """Deletes many campaigns. Permission is checked per row."""
    db = get_database()
    try:
        return await content_calendar_service.bulk_delete_items(db, payload.ids, viewer=current_user)
    except WorkflowError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/bulk-import", response_model=BulkImportResponse, status_code=status.HTTP_200_OK)
@limiter.limit("30/minute")
async def bulk_import_content_items(
    request: Request,
    payload: BulkImportRequest,
    current_user: dict = Depends(require_content_calendar_user),
):
    """Bulk imports campaign records from Excel, supporting upsert and client mapping."""
    if not can_create(current_user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only the content team can import campaigns.")
    db = get_database()
    user_id = current_user.get("id") or str(current_user.get("_id", ""))
    user_name = current_user.get("full_name") or current_user.get("name") or current_user.get("email") or "Content Creator"
    return await content_calendar_service.bulk_import_items(
        db,
        items=payload.items,
        upsert_by_serial=payload.upsert_by_serial,
        default_client_name=payload.default_client_name,
        user_id=user_id,
        user_name=user_name,
        viewer=current_user,
    )


@router.post("/import/preview", response_model=ImportJobResponse, status_code=status.HTTP_200_OK)
@limiter.limit("30/minute")
async def preview_content_import(
    request: Request,
    payload: ImportPreviewRequest,
    current_user: dict = Depends(require_content_calendar_user),
):
    if not can_create(current_user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only the content team can import campaigns.")
    db = get_database()
    user_id = current_user.get("id") or str(current_user.get("_id", ""))
    user_name = current_user.get("full_name") or current_user.get("name") or current_user.get("email") or "Content Creator"
    return await content_import.preview_import(
        db,
        payload=payload.model_dump(),
        user_id=user_id,
        user_name=user_name,
        viewer=current_user,
    )


@router.post("/import/apply", response_model=ImportJobResponse, status_code=status.HTTP_200_OK)
@limiter.limit("20/minute")
async def apply_content_import(
    request: Request,
    payload: ImportApplyRequest,
    current_user: dict = Depends(require_content_calendar_user),
):
    if not can_create(current_user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only the content team can import campaigns.")
    db = get_database()
    user_id = current_user.get("id") or str(current_user.get("_id", ""))
    user_name = current_user.get("full_name") or current_user.get("name") or current_user.get("email") or "Content Creator"
    return await content_import.apply_import(
        db,
        job_id=payload.job_id,
        user_id=user_id,
        user_name=user_name,
        viewer=current_user,
    )


@router.get("/import/jobs", response_model=List[ImportJobResponse], status_code=status.HTTP_200_OK)
@limiter.limit("60/minute")
async def list_content_import_jobs(
    request: Request,
    current_user: dict = Depends(require_content_calendar_user),
):
    if not can_create(current_user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only the content team can view import history.")
    db = get_database()
    return await content_import.list_import_jobs(db)


@router.post("/import/jobs/{job_id}/restore", response_model=ImportJobResponse, status_code=status.HTTP_200_OK)
@limiter.limit("20/minute")
async def restore_content_import(
    request: Request,
    job_id: str,
    current_user: dict = Depends(require_content_calendar_user),
):
    if not can_create(current_user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Only the content team can restore an import.")
    db = get_database()
    return await content_import.restore_import(db, job_id=job_id, viewer=current_user)


@router.get("/report")
@limiter.limit("30/minute")
async def get_content_calendar_report(
    request: Request,
    response: Response,
    workspace_id: str = Query(..., min_length=1, max_length=64, pattern=r"^[A-Za-z0-9_-]{1,64}$"),
    month: str = Query(..., min_length=7, max_length=7, pattern=r"^\d{4}-(0[1-9]|1[0-2])$", description="YYYY-MM"),
    audience: str = Query("client", pattern=r"^(client|internal)$"),
    current_user: dict = Depends(require_content_calendar_reader),
):
    """Monthly content calendar report for one client workspace (counting only, no AI).

    Clients only get their own linked workspaces and always the client version.
    Staff get the same stage scope as the calendar list and may choose either version.
    """
    from app.services import content_calendar_report as report_svc
    from app.services.client_logo import sanitize_client_logo_url
    from app.services.content_calendar_workflow import is_client
    from app.core.tenant import company_tz

    try:
        report_svc.parse_month(month)
    except report_svc.ReportError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    db = get_database()
    if db is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Database connection unavailable.")

    client_viewer = is_client(current_user)
    not_found = HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Workspace not found.")
    if client_viewer and workspace_id not in report_svc.client_workspace_ids(current_user):
        raise not_found
    ws = await db.workspaces.find_one(
        {"id": workspace_id},
        {"_id": 0, "id": 1, "name": 1, "initials": 1, "logo_url": 1, "status": 1, "content_expectations": 1},
    )
    if not ws or (client_viewer and str(ws.get("status") or "active") == "inactive"):
        raise not_found

    start, _nxt, after = report_svc.parse_month(month)
    items = await report_svc.fetch_items(db, ws, current_user, start, after)
    result = report_svc.build_report(
        items,
        ws,
        month,
        audience="client" if client_viewer else audience,
        viewer=current_user,
        today=report_svc.local_today(company_tz(None)),
        logo_url=sanitize_client_logo_url(ws.get("logo_url")),
    )
    response.headers["Cache-Control"] = "private, no-store"
    return result


@router.get("/expectations")
@limiter.limit("60/minute")
async def get_client_expectations(
    request: Request,
    response: Response,
    current_user: dict = Depends(require_content_calendar_user),
):
    """Returns all active clients and their monthly post expectations."""
    from app.services.client_logo import sanitize_client_logo_url
    from app.schemas.content_calendar import canonicalize_creative_type

    db = get_database()
    if db is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Database connection unavailable.")

    constants = await content_calendar_service.get_constants_from_db(db)
    raw_types = constants.get("creative_types") or []
    seen = set()
    creative_types = []
    for t in raw_types:
        canon_key = canonicalize_creative_type(t).lower()
        if canon_key != "story" and canon_key not in seen:
            seen.add(canon_key)
            creative_types.append(t)

    projection = {
        "_id": 0,
        "id": 1,
        "name": 1,
        "initials": 1,
        "logo_url": 1,
        "brandColor": 1,
        "proposal_url": 1,
        "proposal_name": 1,
        "content_expectations": 1,
    }
    cursor = db.workspaces.find({"status": {"$ne": "inactive"}}, projection)
    docs = await cursor.to_list(500)
    docs.sort(key=lambda w: (w.get("name") or "").lower())

    clients = [
        {
            "workspace_id": w["id"],
            "name": w.get("name", ""),
            "initials": w.get("initials"),
            "logo_url": sanitize_client_logo_url(w.get("logo_url")),
            "brandColor": w.get("brandColor"),
            "proposal_url": w.get("proposal_url"),
            "proposal_name": w.get("proposal_name"),
            "content_expectations": w.get("content_expectations"),
        }
        for w in docs
    ]

    response.headers["Cache-Control"] = "private, no-store"
    return {
        "creative_types": creative_types,
        "can_edit": can_edit_client_expectations(current_user),
        "clients": clients,
    }


@router.put("/expectations/{workspace_id}")
@limiter.limit("30/minute")
async def update_client_expectations(
    request: Request,
    payload: ClientExpectationsUpdate,
    workspace_id: str = Path(..., pattern=r"^[A-Za-z0-9_-]{1,64}$"),
    current_user: dict = Depends(require_content_calendar_user),
):
    """Updates monthly post expectations for a client workspace."""
    from app.services.client_logo import sanitize_client_logo_url
    from app.schemas.content_calendar import canonicalize_creative_type

    if is_performance(current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Performance Marketing cannot edit client expectations.",
        )
    if not can_edit_client_expectations(current_user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only administrators and content or creative team leads can edit client expectations.",
        )

    db = get_database()
    if db is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Database connection unavailable.")

    projection = {
        "_id": 0,
        "id": 1,
        "name": 1,
        "initials": 1,
        "logo_url": 1,
        "brandColor": 1,
        "proposal_url": 1,
        "proposal_name": 1,
        "status": 1,
        "content_expectations": 1,
    }
    ws = await db.workspaces.find_one({"id": workspace_id}, projection)
    if not ws:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Client not found.")
    if ws.get("status") == "inactive":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This client is inactive. Reactivate it in Active clients to change its plan.",
        )

    # Allowed types: company creative_types (canonical compare) OR already existing in this client's lines
    constants = await content_calendar_service.get_constants_from_db(db)
    raw_types = constants.get("creative_types") or []
    company_types_canon = {
        canonicalize_creative_type(t).lower()
        for t in raw_types
        if canonicalize_creative_type(t).lower() != "story"
    }

    raw_expectations = ws.get("content_expectations")
    existing_expectations = raw_expectations if isinstance(raw_expectations, dict) else {}
    raw_lines = existing_expectations.get("lines")
    existing_lines = raw_lines if isinstance(raw_lines, list) else []
    existing_by_canon: Dict[str, dict] = {}
    for line in existing_lines:
        if not isinstance(line, dict):
            continue
        ctype = line.get("creative_type") or ""
        canon = canonicalize_creative_type(ctype)
        if canon.lower() != "story":
            existing_by_canon[canon.lower()] = dict(line)

    # Validate every submitted type that has a count:
    for line in payload.lines:
        if line.expected is not None:
            c_key = canonicalize_creative_type(line.creative_type).lower()
            if c_key not in company_types_canon and c_key not in existing_by_canon:
                raise HTTPException(
                    status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                    detail=f"Unknown content type '{line.creative_type}'. Add it under Settings → Content calendar → Field values first.",
                )

    # Merge (preserve attributes): build new lines in submitted order
    submitted_canons = set()
    merged_lines: List[dict] = []
    for line in payload.lines:
        canon_label = canonicalize_creative_type(line.creative_type)
        canon_key = canon_label.lower()
        submitted_canons.add(canon_key)
        if line.expected is not None:
            base = existing_by_canon.get(canon_key, {})
            new_line = dict(base)
            new_line["creative_type"] = canon_label
            new_line["expected"] = line.expected
            exp_max = new_line.get("expected_max")
            if type(exp_max) is int and exp_max < line.expected:
                new_line["expected_max"] = None
            merged_lines.append(new_line)

    # Existing lines whose type was NOT submitted at all are KEPT unchanged
    for line in existing_lines:
        if not isinstance(line, dict):
            continue
        ctype = line.get("creative_type") or ""
        canon_key = canonicalize_creative_type(ctype).lower()
        if canon_key not in submitted_canons:
            merged_lines.append(dict(line))

    new_content_expectations = (
        {"period": "month", "lines": merged_lines} if merged_lines else None
    )

    now_iso = datetime.now(timezone.utc).isoformat()
    result = await db.workspaces.update_one(
        {"id": workspace_id, "status": {"$ne": "inactive"}},
        {"$set": {"content_expectations": new_content_expectations, "updated_at": now_iso}},
    )
    if result.matched_count == 0:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Client not found.")

    updated_ws = await db.workspaces.find_one({"id": workspace_id}, projection)
    if not updated_ws:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Client not found.")

    return {
        "workspace_id": updated_ws["id"],
        "name": updated_ws.get("name", ""),
        "initials": updated_ws.get("initials"),
        "logo_url": sanitize_client_logo_url(updated_ws.get("logo_url")),
        "brandColor": updated_ws.get("brandColor"),
        "proposal_url": updated_ws.get("proposal_url"),
        "proposal_name": updated_ws.get("proposal_name"),
        "content_expectations": updated_ws.get("content_expectations"),
    }


@router.get("/{item_id}", response_model=ContentCalendarItemResponse)
@limiter.limit("120/minute")
async def get_content_item(
    request: Request,
    item_id: str,
    current_user: dict = Depends(require_content_calendar_reader),
):
    """Gets details of a single content item."""
    db = get_database()
    item = await content_calendar_service.get_item_by_id(db, item_id, viewer=current_user)
    if not item:
        raise HTTPException(status_code=404, detail="Content calendar item not found")
    return item


@router.patch("/{item_id}", response_model=ContentCalendarItemResponse)
@limiter.limit("180/minute")
async def update_content_item(
    request: Request,
    item_id: str,
    payload: ContentCalendarItemUpdate,
    current_user: dict = Depends(require_content_calendar_user),
):
    """Updates an existing content item."""
    db = get_database()
    try:
        updated = await content_calendar_service.update_item(db, item_id, payload, viewer=current_user)
    except WorkflowError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not updated:
        raise HTTPException(status_code=404, detail="Content calendar item not found")
    return updated


@router.patch("/{item_id}/stage", response_model=ContentCalendarItemResponse)
@limiter.limit("60/minute")
async def move_content_item_stage(
    request: Request,
    item_id: str,
    payload: StageMoveRequest,
    current_user: dict = Depends(require_content_calendar_reader),
):
    """Moves a content item through one legal workflow action."""
    db = get_database()
    try:
        updated = await content_calendar_service.transition_item(
            db,
            item_id,
            current_user,
            payload.action,
            note=payload.note,
            assignee_id=payload.assignee_id,
            assignee_name=payload.assignee_name,
            target_stage=payload.target_stage,
        )
    except WorkflowError as e:
        raise HTTPException(status_code=400, detail=str(e))

    if not updated:
        raise HTTPException(status_code=404, detail="Content calendar item not found")
    return updated


@router.delete("/{item_id}", status_code=status.HTTP_200_OK)
@limiter.limit("30/minute")
async def delete_content_item(
    request: Request,
    item_id: str,
    current_user: dict = Depends(require_content_calendar_user),
):
    """Deletes a content item by ID."""
    db = get_database()
    try:
        success = await content_calendar_service.delete_item(db, item_id, viewer=current_user)
    except WorkflowError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not success:
        raise HTTPException(status_code=404, detail="Content calendar item not found")
    return {"message": "Content item deleted successfully", "id": item_id}


@router.post("/{item_id}/assets", response_model=ContentCalendarItemResponse, status_code=status.HTTP_201_CREATED)
@limiter.limit("60/minute")
async def upload_content_assets(
    request: Request,
    item_id: str,
    files: List[UploadFile] = File(...),
    role: str = Form("primary"),
    current_user: dict = Depends(require_content_calendar_user),
):
    """Uploads media (images, videos, documents) and attaches them to a content calendar item."""
    if not files:
        raise HTTPException(status_code=400, detail="No files provided for upload.")
    db = get_database()
    return await content_calendar_service.attach_assets(
        db,
        item_id=item_id,
        files=files,
        role=role,
        viewer=current_user,
    )


@router.post("/{item_id}/links", response_model=ContentCalendarItemResponse, status_code=status.HTTP_201_CREATED)
@limiter.limit("60/minute")
async def add_content_link(
    request: Request,
    item_id: str,
    payload: LinkAssetCreate,
    current_user: dict = Depends(require_content_calendar_user),
):
    """Adds an external deliverable link (Figma, Canva, Google Drive, Loom, etc.) as an asset."""
    db = get_database()
    return await content_calendar_service.attach_link(
        db,
        item_id=item_id,
        url=payload.url,
        title=payload.title,
        role=payload.role,
        viewer=current_user,
    )


@router.get("/{item_id}/picker-config", response_model=DrivePickerConfigResponse)
@limiter.limit("60/minute")
async def get_drive_picker_config(
    request: Request,
    item_id: str,
    response: Response,
    current_user: dict = Depends(require_content_calendar_user),
):
    """Returns Picker API keys and folder IDs. Org Drive tokens stay server-side."""
    db = get_database()
    item = await content_calendar_service.get_item_by_id(db, item_id, viewer=current_user)
    if not item:
        raw_doc = await db[content_calendar_service.COLLECTION_NAME].find_one({"$or": [{"id": item_id}, {"serial": item_id}]})
        if not raw_doc:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Content item not found.")
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied to this content item.")

    if not content_calendar_service.can_manage_assets(current_user, item):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You are not authorized to manage assets for this content item.",
        )

    from app.services import google_drive_service as gdrive
    if not gdrive.configured():
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Google Drive integration is not configured on this server.",
        )
    response.headers["Cache-Control"] = "no-store"
    return await gdrive.get_picker_config(
        db,
        item_id=item_id,
        category="Content",
        actor=current_user,
        context="content_calendar",
    )


@router.post("/{item_id}/assets/from-drive", response_model=ContentCalendarItemResponse)
@limiter.limit("60/minute")
async def attach_drive_assets_endpoint(
    request: Request,
    item_id: str,
    payload: DriveAssetAttachRequest,
    current_user: dict = Depends(require_content_calendar_user),
):
    """Attaches files picked or uploaded via Google Drive Picker to a content item."""
    db = get_database()
    return await content_calendar_service.attach_drive_assets(
        db,
        item_id=item_id,
        files=payload.files,
        default_role=payload.role or "primary",
        viewer=current_user,
    )


@router.delete("/{item_id}/assets/{asset_id}", response_model=ContentCalendarItemResponse)
@limiter.limit("60/minute")
async def delete_content_asset(
    request: Request,
    item_id: str,
    asset_id: str,
    current_user: dict = Depends(require_content_calendar_user),
):
    """Removes an attached asset from a content item and deletes the stored file."""
    db = get_database()
    return await content_calendar_service.delete_asset(
        db,
        item_id=item_id,
        asset_id=asset_id,
        viewer=current_user,
    )


@router.post("/{item_id}/assets/{asset_id}/poster", response_model=ContentCalendarItemResponse)
@limiter.limit("30/minute")
async def set_content_asset_poster(
    request: Request,
    item_id: str,
    asset_id: str,
    file: UploadFile = File(...),
    current_user: dict = Depends(require_content_calendar_user),
):
    """Sets a video's thumbnail from an image (an uploaded picture or a frame picked in the browser)."""
    db = get_database()
    raw = await file.read(content_calendar_service.POSTER_MAX_BYTES + 1)
    return await content_calendar_service.set_asset_poster(
        db, item_id=item_id, asset_id=asset_id, image_bytes=raw, viewer=current_user
    )


@router.patch("/{item_id}/assets/reorder", response_model=ContentCalendarItemResponse)
@limiter.limit("60/minute")
async def reorder_content_assets(
    request: Request,
    item_id: str,
    payload: AssetReorderRequest,
    current_user: dict = Depends(require_content_calendar_user),
):
    """Reorders the attached assets of a content item (useful for carousel slides)."""
    db = get_database()
    return await content_calendar_service.reorder_assets(
        db,
        item_id=item_id,
        asset_ids=payload.asset_ids,
        viewer=current_user,
    )


class PublicReviewActionPayload(BaseModel):
    action: str  # "approve" | "request_revision"
    reviewer_name: Optional[str] = Field(None, max_length=120)
    note: Optional[str] = Field(None, max_length=2000)


@router.get("/public/review/{token}")
@limiter.limit("60/minute")
async def get_public_campaign_review(
    request: Request,
    token: str,
):
    """Unauthenticated public review endpoint for clients using a magic link."""
    from app.core.tenant import get_global_db, tenant_scope
    clean_tok = str(token or "").strip()
    gdb = get_global_db()
    cid = "company_reamarc"
    if gdb is not None:
        doc = await gdb.content_calendar_items.find_one({"share_token": clean_tok}, {"company_id": 1})
        if not doc:
            raise HTTPException(status_code=404, detail="Campaign review link not found.")
        cid = doc.get("company_id") or "company_reamarc"

    from app.services.company_modules import get_company_modules, module_enabled
    if not module_enabled(await get_company_modules(cid), "content_calendar"):
        raise HTTPException(status_code=404, detail="Campaign review link not found.")

    with tenant_scope(cid):
        db = get_database()
        res = await content_calendar_service.get_public_review_item(db, token=token)
        if gdb is not None and isinstance(res, dict):
            comp = await gdb.companies.find_one({"id": cid})
            if comp:
                res["company_name"] = comp.get("name")
                res["company"] = {
                    "id": comp.get("id"),
                    "name": comp.get("name"),
                    "logo_url": comp.get("logo_url"),
                    "accent_color": comp.get("accent_color", "#6847E0"),
                }
        return res


@router.post("/public/review/{token}/action")
@limiter.limit("30/minute")
async def submit_public_campaign_review(
    request: Request,
    token: str,
    payload: PublicReviewActionPayload,
):
    """Submit approval or revision request from an unauthenticated client review link."""
    from app.core.tenant import get_global_db, tenant_scope
    clean_tok = str(token or "").strip()
    gdb = get_global_db()
    cid = "company_reamarc"
    if gdb is not None:
        doc = await gdb.content_calendar_items.find_one({"share_token": clean_tok}, {"company_id": 1})
        if not doc:
            raise HTTPException(status_code=404, detail="Campaign review link not found.")
        cid = doc.get("company_id") or "company_reamarc"

    from app.services.company_modules import get_company_modules, module_enabled
    if not module_enabled(await get_company_modules(cid), "content_calendar"):
        raise HTTPException(status_code=404, detail="Campaign review link not found.")

    with tenant_scope(cid):
        db = get_database()
        return await content_calendar_service.action_public_review_item(
            db,
            token=token,
            action=payload.action,
            reviewer_name=payload.reviewer_name,
            note=payload.note,
        )


@router.get("/public/review/{token}/assets/{asset_id}")
@limiter.limit("120/minute")
async def get_public_campaign_asset(
    request: Request,
    token: str,
    asset_id: str,
    thumb: bool = Query(False, description="Stream thumbnail if available"),
    download: bool = Query(False, description="Force original-file download (attachment)"),
    w: Optional[int] = Query(None, description="Small WebP preview width (200/400/800); grids use this"),
    og: bool = Query(False, description="JPEG still for link previews (videos)"),
):
    """Streams media assets for unauthenticated clients viewing through a verified magic link."""
    from app.core.tenant import get_global_db, tenant_scope
    clean_tok = str(token or "").strip()
    gdb = get_global_db()
    cid = "company_reamarc"
    if gdb is not None:
        doc = await gdb.content_calendar_items.find_one({"share_token": clean_tok}, {"company_id": 1})
        if not doc:
            raise HTTPException(status_code=404, detail="Campaign review link not found.")
        cid = doc.get("company_id") or "company_reamarc"

    from app.services.company_modules import get_company_modules, module_enabled
    if not module_enabled(await get_company_modules(cid), "content_calendar"):
        raise HTTPException(status_code=404, detail="Campaign review link not found.")

    with tenant_scope(cid):
        db = get_database()
        return await content_calendar_service.stream_public_asset(
            db,
            token=token,
            asset_id=asset_id,
            thumb=thumb,
            download=download,
            request=request,
            thumb_w=w,
            company_id=cid,
            og=og,
        )


