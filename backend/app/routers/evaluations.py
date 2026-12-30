from __future__ import annotations

from calendar import monthrange
from datetime import date as dtdate
from typing import Optional

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, status
from fastapi.responses import Response
import uuid

from app.core.security import get_current_user
from app.core.uploads import open_upload_response, save_upload_bytes
from app.database import get_database
from app.schemas.evaluation import (
    EvaluationCommentRequest,
    EvaluationDraftRequest,
    EvaluationGenerateRequest,
    EvaluationSettingsUpdateRequest,
)
from app.services.access import normalize_role
from app.services.company_members import company_member_users
from app.services.company_modules import module_disabled_http_detail, module_enabled, modules_from_user
from app.services.email_service import EmailService
from app.services.evaluation_ai import generate_summary
from app.services.evaluation_attendance import month_snapshots
from app.services.evaluation_autofill import autofill_from_work
from app.services.evaluation_pdf import form_pdf_bytes, summary_pdf_bytes
from app.services.evaluation_pdf_import import extract_pdf_tables, extract_pdf_text, parse_pdf_to_answers
from app.services.evaluation_reminders import send_reminder_to_user
from app.services.evaluation_service import (
    add_comment,
    attach_imported_pdf,
    can_fill,
    can_review,
    get_cycle,
    get_evaluation_settings_payload,
    get_or_create_draft,
    get_submission,
    inbox,
    is_evaluation_team_lead,
    list_available_cycles,
    load_user,
    outstanding_for_user,
    remove_imported_pdf,
    save_draft,
    save_evaluation_settings,
    submit_form,
    team_members_for_lead,
)
from app.services.evaluation_window import window_for_today
from app.services.workdays import load_off_day_index

router = APIRouter(prefix="/evaluations", tags=["Evaluations"])


def _require_module(user: dict) -> None:
    if not module_enabled(modules_from_user(user), "evaluations"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail=module_disabled_http_detail("evaluations"))
    role = str(user.get("role") or "").lower()
    if role == "client":
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="Evaluations are internal only.")


def _require_reviewer(current_user: dict = Depends(get_current_user)) -> dict:
    if not can_review(current_user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="HR, admin, or operations privileges required.")
    return current_user


def _require_admin(current_user: dict = Depends(get_current_user)) -> dict:
    if normalize_role(current_user.get("role")) != "admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="Admin privileges required.")
    return current_user


@router.get("/settings")
async def read_settings(
    current_user: dict = Depends(_require_admin),
):
    _require_module(current_user)
    return await get_evaluation_settings_payload()


@router.put("/settings")
async def update_settings(
    body: EvaluationSettingsUpdateRequest,
    current_user: dict = Depends(_require_admin),
):
    _require_module(current_user)
    return await save_evaluation_settings(current_user, body.team_leads)


@router.get("/cycle")
async def read_cycle(
    cycle_key: Optional[str] = Query(None),
    current_user: dict = Depends(get_current_user),
):
    _require_module(current_user)
    return await get_cycle(current_user, cycle_key=cycle_key)


@router.get("/cycles")
async def read_cycles(
    current_user: dict = Depends(_require_reviewer),
):
    _require_module(current_user)
    return await list_available_cycles(current_user)


@router.get("/me")
async def read_mine(
    form_type: str = Query("self"),
    cycle_key: Optional[str] = Query(None),
    current_user: dict = Depends(get_current_user),
):
    _require_module(current_user)
    return await get_or_create_draft(current_user, form_type, cycle_key=cycle_key)


@router.put("/me")
async def put_mine(
    body: EvaluationDraftRequest,
    current_user: dict = Depends(get_current_user),
):
    _require_module(current_user)
    return await save_draft(current_user, body.form_type, body.answers, cycle_key=body.cycle_key)


@router.post("/me/submit")
async def post_submit(
    body: EvaluationDraftRequest,
    current_user: dict = Depends(get_current_user),
):
    _require_module(current_user)
    return await submit_form(current_user, body.form_type, body.answers, cycle_key=body.cycle_key)


@router.get("/me/export")
async def export_mine(
    form_type: str = Query("self"),
    cycle_key: Optional[str] = Query(None),
    current_user: dict = Depends(get_current_user),
):
    _require_module(current_user)
    payload = await get_or_create_draft(current_user, form_type, cycle_key=cycle_key)
    answers = payload.get("answers") or {}
    pdf = form_pdf_bytes(payload["form_type"], answers, meta=payload)
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="evaluation-{payload["form_type"]}.pdf"'},
    )


_MAX_PDF_BYTES = 15 * 1024 * 1024


@router.post("/me/import-pdf")
async def import_mine_pdf(
    form_type: str = Query("self"),
    cycle_key: Optional[str] = Query(None),
    file: UploadFile = File(...),
    current_user: dict = Depends(get_current_user),
):
    _require_module(current_user)
    filename = (file.filename or "evaluation.pdf").strip()
    if not filename.lower().endswith(".pdf"):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="Please upload a .pdf file.")
    raw = await file.read()
    if len(raw) > _MAX_PDF_BYTES:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="PDF file must be 15 MB or smaller.")

    draft = await get_or_create_draft(current_user, form_type, cycle_key=cycle_key)
    pdf_text = extract_pdf_text(raw)
    pdf_tables = extract_pdf_tables(raw)
    parsed_answers = await parse_pdf_to_answers(
        draft["form_type"],
        pdf_text,
        draft.get("answers") or {},
        pdf_tables=pdf_tables,
    )

    db = get_database()
    if db is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="Database unavailable.")
    uid = str(current_user.get("id") or current_user.get("_id") or "")
    rel_key = f"evaluations/{uid}/{draft['cycle_key']}/{draft['form_type']}-{uuid.uuid4().hex[:10]}.pdf"
    pdf_path = await save_upload_bytes(
        db,
        relative_key=rel_key,
        content=raw,
        original_name=filename,
        content_type="application/pdf",
        extra_metadata={
            "company_id": current_user.get("company_id"),
            "uploaded_by": uid,
            "evaluation_id": draft.get("id"),
        },
    )
    return await attach_imported_pdf(
        current_user,
        draft["form_type"],
        parsed_answers,
        pdf_path=pdf_path,
        pdf_name=filename,
        pdf_text=pdf_text,
        cycle_key=draft["cycle_key"],
        db=db,
    )


@router.get("/me/uploaded-pdf")
async def get_my_uploaded_pdf(
    form_type: str = Query("self"),
    cycle_key: Optional[str] = Query(None),
    download: bool = Query(False),
    current_user: dict = Depends(get_current_user),
):
    _require_module(current_user)
    draft = await get_or_create_draft(current_user, form_type, cycle_key=cycle_key)
    pdf_path = draft.get("uploaded_pdf_path")
    if not pdf_path:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="No uploaded PDF attached to this form.")
    db = get_database()
    return await open_upload_response(db, pdf_path, download=download)


@router.delete("/me/uploaded-pdf")
async def delete_my_uploaded_pdf(
    form_type: str = Query("self"),
    cycle_key: Optional[str] = Query(None),
    current_user: dict = Depends(get_current_user),
):
    _require_module(current_user)
    return await remove_imported_pdf(current_user, form_type, cycle_key=cycle_key)


@router.get("/me/prefill-context")
async def read_prefill_context(
    cycle_key: Optional[str] = Query(None),
    current_user: dict = Depends(get_current_user),
):
    _require_module(current_user)
    window = await window_for_today(cycle_key=cycle_key)
    db = get_database()
    if db is None:
        return {"cycle_key": window["cycle_key"], "attendance": {}, "team_attendance": {}, "daily_log_count": 0, "daily_log_hours": 0.0, "tasks": []}

    uid = str(current_user.get("id") or "")
    year, month = window["year"], window["month"]
    last_day = monthrange(year, month)[1]
    start_iso = f"{year:04d}-{month:02d}-01"
    end_iso = f"{year:04d}-{month:02d}-{last_day:02d}"

    off_index = await load_off_day_index(dtdate(year, month, 1), dtdate(year, month, last_day))
    target_ids = [uid]
    if await is_evaluation_team_lead(current_user, db=db):
        members = await team_members_for_lead(current_user, db=db)
        for m in members:
            mid = str(m.get("id") or "")
            if mid and mid not in target_ids:
                target_ids.append(mid)

    snaps = await month_snapshots(db, target_ids, year, month, off_index)

    log_count = 0
    log_hours = 0.0
    try:
        logs = await db.daily_logs.find(
            {"user_id": uid, "date": {"$gte": start_iso, "$lte": end_iso}},
            {"_id": 0, "hours_utilized": 1},
        ).to_list(length=500)
        log_count = len(logs)
        log_hours = round(sum(float(x.get("hours_utilized") or 0) for x in logs), 1)
    except Exception:
        pass

    task_titles = []
    try:
        tasks = await db.tasks.find(
            {"$or": [{"assignee_id": uid}, {"assignee_ids": uid}]},
            {"_id": 0, "title": 1, "status": 1},
        ).limit(25).to_list(length=25)
        task_titles = [
            {"title": t.get("title") or "", "status": t.get("status") or ""}
            for t in tasks
            if t.get("title")
        ]
    except Exception:
        pass

    return {
        "cycle_key": window["cycle_key"],
        "period_from": start_iso,
        "period_to": end_iso,
        "attendance": snaps.get(uid, {}),
        "team_attendance": {k: v for k, v in snaps.items() if k != uid},
        "daily_log_count": log_count,
        "daily_log_hours": log_hours,
        "tasks": task_titles,
    }


@router.post("/me/autofill")
async def post_autofill_mine(
    cycle_key: Optional[str] = Query(None),
    current_user: dict = Depends(get_current_user),
):
    _require_module(current_user)
    return await autofill_from_work(current_user, cycle_key=cycle_key)


@router.get("/inbox")
async def read_inbox(
    cycle_key: Optional[str] = Query(None),
    current_user: dict = Depends(_require_reviewer),
):
    _require_module(current_user)
    return await inbox(current_user, cycle_key=cycle_key)


@router.get("/submissions/{submission_id}")
async def read_submission(
    submission_id: str,
    current_user: dict = Depends(get_current_user),
):
    _require_module(current_user)
    return await get_submission(current_user, submission_id)


@router.get("/submissions/{submission_id}/export")
async def export_submission(
    submission_id: str,
    current_user: dict = Depends(get_current_user),
):
    _require_module(current_user)
    payload = await get_submission(current_user, submission_id)
    answers = payload.get("answers") or {}
    pdf = form_pdf_bytes(payload["form_type"], answers, meta=payload)
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="evaluation-{payload["id"]}.pdf"'},
    )


@router.get("/submissions/{submission_id}/uploaded-pdf")
async def get_submission_uploaded_pdf(
    submission_id: str,
    download: bool = Query(False),
    current_user: dict = Depends(get_current_user),
):
    _require_module(current_user)
    payload = await get_submission(current_user, submission_id)
    pdf_path = payload.get("uploaded_pdf_path")
    if not pdf_path:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="No uploaded PDF attached to this submission.")
    db = get_database()
    return await open_upload_response(db, pdf_path, download=download)


@router.post("/submissions/{submission_id}/comments")
async def post_comment(
    submission_id: str,
    body: EvaluationCommentRequest,
    current_user: dict = Depends(_require_reviewer),
):
    _require_module(current_user)
    return await add_comment(current_user, submission_id, body.body, review_score=body.review_score)


@router.post("/remind/{user_id}")
async def remind_user(
    user_id: str,
    cycle_key: Optional[str] = Query(None),
    current_user: dict = Depends(_require_reviewer),
):
    _require_module(current_user)
    window = await window_for_today(cycle_key=cycle_key)
    person = await load_user(user_id)
    if not person:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Member not found.")
    if not can_fill(person):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="This person does not fill evaluation forms.")
    missing = await outstanding_for_user(person, window["cycle_key"])
    if not missing:
        return {"ok": True, "sent": False, "reason": "already_submitted"}
    sent = await send_reminder_to_user(person, missing, window)
    return {"ok": True, "sent": sent, "missing": missing}


@router.post("/reports/generate")
async def post_generate(
    body: EvaluationGenerateRequest,
    current_user: dict = Depends(_require_reviewer),
):
    _require_module(current_user)
    result = await generate_summary(current_user, cycle_key=body.cycle_key)
    pdf = result["pdf"]
    filename = f"Self_Evaluation_Summary_{result['window']['cycle_key']}.pdf"
    admins = await company_member_users({"role": "admin", "is_active": {"$ne": False}}, limit=50)
    html = (
        f"<p>The {result['window']['cycle_key']} employee self-evaluation summary is attached.</p>"
        f"<p>{result['report'].get('employee_count') or 0} employees. Generated by "
        f"{current_user.get('full_name') or current_user.get('role')}.</p>"
    )
    if result.get("pdf_path"):
        html += f"<p>Download in-app: {result['pdf_path']}</p>"
    for admin in admins:
        email = admin.get("email")
        if not email:
            continue
        await EmailService.send_html_email(
            recipient_email=email,
            subject=f"Evaluation summary {result['window']['cycle_key']}",
            html=html,
            recipient_name=admin.get("full_name") or "Admin",
            attachments=[(filename, pdf, "application/pdf")],
        )
    return {
        "ok": True,
        "cycle_key": result["window"]["cycle_key"],
        "pdf_path": result.get("pdf_path"),
        "report": result["report"],
    }


@router.get("/reports/{cycle_key}")
async def get_report(
    cycle_key: str,
    current_user: dict = Depends(_require_reviewer),
):
    _require_module(current_user)
    db = get_database()
    if db is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="Database unavailable.")
    doc = await db.evaluation_reports.find_one({"cycle_key": cycle_key}, {"_id": 0, "pdf_bytes": 0})
    if not doc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="No report for this cycle.")
    return doc


@router.get("/reports/{cycle_key}/pdf")
async def get_report_pdf(
    cycle_key: str,
    current_user: dict = Depends(_require_reviewer),
):
    _require_module(current_user)
    db = get_database()
    stored = None
    if db is not None:
        stored = await db.evaluation_reports.find_one({"cycle_key": cycle_key}, {"_id": 0, "report": 1})
    if stored and stored.get("report"):
        pdf = summary_pdf_bytes(stored["report"])
    else:
        result = await generate_summary(current_user, cycle_key=cycle_key)
        pdf = result["pdf"]
    return Response(
        content=pdf,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="Self_Evaluation_Summary_{cycle_key}.pdf"'},
    )
