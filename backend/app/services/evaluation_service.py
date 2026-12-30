"""Evaluation drafts, submit, visibility, comments, and inbox."""
from __future__ import annotations

import calendar
import logging
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import HTTPException, status

from app.database import get_database
from app.services.access import normalize_role
from app.services.company_members import company_member_user, company_member_users
from app.services.evaluation_forms import (
    FILLER_ROLES,
    FORM_SELF,
    FORM_TEAM,
    REVIEWER_ROLES,
    empty_self_answers,
    empty_team_answers,
    merge_answers,
    validate_self_answers,
    validate_team_answers,
)
from app.services.evaluation_window import PK_TZ, window_for_today

logger = logging.getLogger("app.evaluations")


def _uid(user: Dict[str, Any]) -> str:
    return str(user.get("id") or user.get("_id") or "")


def _role(user: Dict[str, Any]) -> str:
    return normalize_role(user.get("role"))


def can_fill(user: Dict[str, Any]) -> bool:
    role = _role(user)
    if role in ("admin", "client"):
        return False
    return role in FILLER_ROLES


def can_review(user: Dict[str, Any]) -> bool:
    return _role(user) in REVIEWER_ROLES


def dept_set(user: Optional[Dict[str, Any]]) -> set:
    if not user:
        return set()
    vals = []
    for k in ("department", "primary_department"):
        v = user.get(k)
        if v:
            vals.append(str(v).strip().lower())
    for d in user.get("departments") or []:
        if d:
            vals.append(str(d).strip().lower())
    return {v for v in vals if v}


def _public_user(user: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": _uid(user),
        "full_name": user.get("full_name") or user.get("name") or "",
        "email": user.get("email"),
        "role": _role(user),
        "department": user.get("department") or user.get("primary_department"),
        "designation": user.get("designation") or user.get("job_title"),
        "joining_date": user.get("joining_date"),
        "employee_id": user.get("employee_id") or _uid(user),
    }


EVALUATION_TEAM_SETTINGS_KEY = "evaluation_team_settings"


def _normalize_team_lead_entries(raw_entries: Any) -> List[Dict[str, Any]]:
    seen_leads: set = set()
    cleaned: List[Dict[str, Any]] = []
    for entry in raw_entries or []:
        if hasattr(entry, "model_dump"):
            entry = entry.model_dump()
        if not isinstance(entry, dict):
            continue
        lead_id = str(entry.get("lead_user_id") or "").strip()
        if not lead_id or lead_id in seen_leads:
            continue
        seen_leads.add(lead_id)
        seen_members: set = set()
        member_ids: List[str] = []
        for mid in entry.get("member_ids") or []:
            ms = str(mid or "").strip()
            if not ms or ms == lead_id or ms in seen_members:
                continue
            seen_members.add(ms)
            member_ids.append(ms)
        cleaned.append({"lead_user_id": lead_id, "member_ids": member_ids})
    return cleaned


async def get_team_settings(db=None) -> Dict[str, Any]:
    db = db if db is not None else get_database()
    if db is None:
        return {"configured": False, "team_leads": [], "updated_at": None, "updated_by": None}
    doc = await db.system_config.find_one({"key": EVALUATION_TEAM_SETTINGS_KEY}, {"_id": 0})
    if not doc:
        return {"configured": False, "team_leads": [], "updated_at": None, "updated_by": None}
    return {
        "configured": True,
        "team_leads": _normalize_team_lead_entries(doc.get("team_leads")),
        "updated_at": doc.get("updated_at"),
        "updated_by": doc.get("updated_by"),
    }


def _department_members_for_lead(lead: Dict[str, Any], people: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    lead_depts = dept_set(lead)
    lead_id = _uid(lead)
    if not lead_depts:
        return []
    out = []
    for p in people:
        if _uid(p) == lead_id:
            continue
        if _role(p) in ("admin", "client"):
            continue
        if dept_set(p) & lead_depts:
            out.append(p)
    return out


async def is_evaluation_team_lead(
    user: Dict[str, Any],
    *,
    settings: Optional[Dict[str, Any]] = None,
    db=None,
) -> bool:
    if not can_fill(user):
        return False
    cfg = settings if settings is not None else await get_team_settings(db=db)
    if cfg.get("configured"):
        uid = _uid(user)
        return any(entry.get("lead_user_id") == uid for entry in (cfg.get("team_leads") or []))
    return _role(user) == "team_lead"


async def team_members_for_lead(
    lead: Dict[str, Any],
    db=None,
    *,
    settings: Optional[Dict[str, Any]] = None,
    people: Optional[List[Dict[str, Any]]] = None,
) -> List[Dict[str, Any]]:
    cfg = settings if settings is not None else await get_team_settings(db=db)
    if people is None:
        people = await company_member_users(
            {"is_active": {"$ne": False}},
            db=db,
            projection={"hashed_password": 0},
            limit=2000,
        )
    if cfg.get("configured"):
        lead_id = _uid(lead)
        entry = next((e for e in (cfg.get("team_leads") or []) if e.get("lead_user_id") == lead_id), None)
        if not entry:
            return []
        by_id = {
            _uid(p): p
            for p in people
            if _uid(p) and _uid(p) != lead_id and _role(p) not in ("admin", "client")
        }
        return [by_id[mid] for mid in (entry.get("member_ids") or []) if mid in by_id]
    return _department_members_for_lead(lead, people)


async def get_evaluation_settings_payload(db=None) -> Dict[str, Any]:
    db = db if db is not None else get_database()
    people = await company_member_users(
        {"is_active": {"$ne": False}},
        db=db,
        projection={"hashed_password": 0},
        limit=2000,
    )
    eligible = [p for p in people if can_fill(p) and _role(p) not in ("admin", "client")]
    eligible.sort(key=lambda p: (p.get("full_name") or p.get("name") or "").lower())
    eligible_ids = {_uid(p) for p in eligible}

    cfg = await get_team_settings(db=db)
    if cfg.get("configured"):
        team_leads = [
            {
                "lead_user_id": e["lead_user_id"],
                "member_ids": [mid for mid in e.get("member_ids") or [] if mid in eligible_ids and mid != e["lead_user_id"]],
            }
            for e in (cfg.get("team_leads") or [])
            if e.get("lead_user_id") in eligible_ids
        ]
    else:
        team_leads = [
            {
                "lead_user_id": _uid(p),
                "member_ids": [_uid(m) for m in _department_members_for_lead(p, eligible)],
            }
            for p in eligible
            if _role(p) == "team_lead"
        ]

    return {
        "configured": bool(cfg.get("configured")),
        "team_leads": team_leads,
        "people": [_public_user(p) for p in eligible],
        "updated_at": cfg.get("updated_at"),
        "updated_by": cfg.get("updated_by"),
    }


async def save_evaluation_settings(
    current_user: Dict[str, Any],
    team_leads: List[Any],
    db=None,
) -> Dict[str, Any]:
    if _role(current_user) != "admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="Admin privileges required.")
    db = db if db is not None else get_database()
    if db is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="Database unavailable.")

    people = await company_member_users(
        {"is_active": {"$ne": False}},
        db=db,
        projection={"hashed_password": 0},
        limit=2000,
    )
    eligible_ids = {_uid(p) for p in people if can_fill(p) and _role(p) not in ("admin", "client")}

    normalized = _normalize_team_lead_entries(team_leads)
    validated: List[Dict[str, Any]] = []
    for entry in normalized:
        lid = entry["lead_user_id"]
        if lid not in eligible_ids:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                detail=f"Selected team lead ({lid}) is not an active eligible employee.",
            )
        mids = [mid for mid in entry["member_ids"] if mid in eligible_ids and mid != lid]
        validated.append({"lead_user_id": lid, "member_ids": mids})

    now = datetime.now(timezone.utc).isoformat()
    await db.system_config.update_one(
        {"key": EVALUATION_TEAM_SETTINGS_KEY},
        {
            "$set": {
                "key": EVALUATION_TEAM_SETTINGS_KEY,
                "team_leads": validated,
                "updated_at": now,
                "updated_by": current_user.get("full_name") or current_user.get("name") or _uid(current_user),
            }
        },
        upsert=True,
    )
    return await get_evaluation_settings_payload(db=db)


def _serialize_submission(doc: Dict[str, Any], *, include_answers: bool = True) -> Dict[str, Any]:
    out = {
        "id": doc.get("id"),
        "cycle_key": doc.get("cycle_key"),
        "user_id": doc.get("user_id"),
        "form_type": doc.get("form_type"),
        "status": doc.get("status"),
        "full_name": doc.get("full_name"),
        "role": doc.get("role"),
        "department": doc.get("department"),
        "updated_at": doc.get("updated_at"),
        "submitted_at": doc.get("submitted_at"),
        "uploaded_pdf_path": doc.get("uploaded_pdf_path"),
        "uploaded_pdf_name": doc.get("uploaded_pdf_name"),
        "uploaded_pdf_at": doc.get("uploaded_pdf_at"),
    }
    if include_answers:
        out["answers"] = merge_answers(doc.get("form_type") or FORM_SELF, doc.get("answers") or {}, doc)
    return out


async def get_cycle(current_user: Dict[str, Any], cycle_key: Optional[str] = None, db=None) -> Dict[str, Any]:
    window = await window_for_today(cycle_key=cycle_key)
    role = _role(current_user)
    cfg = await get_team_settings(db=db)
    is_lead = await is_evaluation_team_lead(current_user, settings=cfg, db=db)
    team_members = await team_members_for_lead(current_user, db=db, settings=cfg) if is_lead else []
    need_team = is_lead and len(team_members) > 0
    outstanding = []
    if can_fill(current_user):
        mine = await list_user_submissions(_uid(current_user), window["cycle_key"], db=db)
        has_self = any(s.get("form_type") == FORM_SELF and s.get("status") == "submitted" for s in mine)
        if not has_self:
            outstanding.append(FORM_SELF)
        if need_team:
            has_team = any(s.get("form_type") == FORM_TEAM and s.get("status") == "submitted" for s in mine)
            if not has_team:
                outstanding.append(FORM_TEAM)
    return {
        **window,
        "can_fill": can_fill(current_user),
        "can_review": can_review(current_user),
        "is_team_lead": is_lead,
        "team_member_count": len(team_members),
        "team_form_optional": is_lead and len(team_members) == 0,
        "outstanding": outstanding if window["is_open"] else [],
        "role": role,
    }


async def list_available_cycles(current_user: Dict[str, Any], db=None) -> Dict[str, Any]:
    """Return current cycle plus previous cycles for HR/admin history browsing."""
    current = await window_for_today()
    cur_key = current["cycle_key"]
    keys = {cur_key}

    # Include last 6 calendar months so previous months are always selectable
    y, m = current["year"], current["month"]
    for _ in range(6):
        m -= 1
        if m == 0:
            m = 12
            y -= 1
        keys.add(f"{y:04d}-{m:02d}")

    db = db if db is not None else get_database()
    if db is not None:
        try:
            sub_keys = await db.evaluation_submissions.distinct("cycle_key")
            for k in sub_keys or []:
                if k:
                    keys.add(str(k))
            rep_keys = await db.evaluation_reports.distinct("cycle_key")
            for k in rep_keys or []:
                if k:
                    keys.add(str(k))
        except Exception:
            pass

    return {"current": cur_key, "cycles": sorted(keys, reverse=True)}


async def list_user_submissions(user_id: str, cycle_key: str, db=None) -> List[Dict[str, Any]]:
    db = db if db is not None else get_database()
    if db is None:
        return []
    cursor = db.evaluation_submissions.find({"user_id": user_id, "cycle_key": cycle_key}, {"_id": 0})
    return await cursor.to_list(length=20)


async def get_or_create_draft(
    current_user: Dict[str, Any],
    form_type: str,
    cycle_key: Optional[str] = None,
    db=None,
) -> Dict[str, Any]:
    if not can_fill(current_user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="This role does not fill evaluation forms.")
    form_type = (form_type or FORM_SELF).strip().lower()
    if form_type not in (FORM_SELF, FORM_TEAM):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="Unknown form type.")
    if form_type == FORM_TEAM and not await is_evaluation_team_lead(current_user, db=db):
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="Only team leads fill the team evaluation form.")

    window = await window_for_today(cycle_key=cycle_key)
    db = db if db is not None else get_database()
    if db is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="Database unavailable.")

    uid = _uid(current_user)
    existing = await db.evaluation_submissions.find_one(
        {"user_id": uid, "cycle_key": window["cycle_key"], "form_type": form_type},
        {"_id": 0},
    )
    if existing:
        if form_type == FORM_TEAM and existing.get("status") != "submitted":
            members = await team_members_for_lead(current_user, db=db)
            fresh_rows = empty_team_answers(current_user, members).get("members") or []
            existing_answers = dict(existing.get("answers") or {})
            existing_rows = existing_answers.get("members") or []
            existing_ids = [str(r.get("user_id") or "") for r in existing_rows if isinstance(r, dict)]
            expected_ids = [str(r.get("user_id") or "") for r in fresh_rows]
            if existing_ids != expected_ids:
                by_uid = {
                    str(r.get("user_id") or ""): r
                    for r in existing_rows
                    if isinstance(r, dict) and r.get("user_id")
                }
                synced_rows = [by_uid.get(str(r.get("user_id") or ""), r) for r in fresh_rows]
                existing_answers["members"] = synced_rows
                now = datetime.now(timezone.utc).isoformat()
                await db.evaluation_submissions.update_one(
                    {"id": existing["id"]},
                    {"$set": {"answers": existing_answers, "updated_at": now}},
                )
                existing["answers"] = existing_answers
                existing["updated_at"] = now
        comments = []
        if can_review(current_user):
            comments = await list_comments(existing["id"], db=db)
        return {**_serialize_submission(existing), "window": window, "comments": comments}

    year, month = window["year"], window["month"]
    last = calendar.monthrange(year, month)[1]
    period_from = f"{year:04d}-{month:02d}-01"
    period_to = f"{year:04d}-{month:02d}-{last:02d}"
    if form_type == FORM_SELF:
        answers = empty_self_answers(
            {
                **current_user,
                "period_from": period_from,
                "period_to": period_to,
            }
        )
        answers["period_from"] = period_from
        answers["period_to"] = period_to
    else:
        members = await team_members_for_lead(current_user, db=db)
        answers = empty_team_answers(current_user, members)
        answers["period_from"] = period_from
        answers["period_to"] = period_to
        answers["evaluation_ref"] = f"RDS/PE/{year:04d}/{month:02d}"

    now = datetime.now(timezone.utc).isoformat()
    doc = {
        "id": str(uuid.uuid4()),
        "cycle_key": window["cycle_key"],
        "user_id": uid,
        "form_type": form_type,
        "status": "draft",
        "full_name": current_user.get("full_name") or current_user.get("name"),
        "role": _role(current_user),
        "department": current_user.get("department") or current_user.get("primary_department"),
        "answers": answers,
        "created_at": now,
        "updated_at": now,
        "submitted_at": None,
    }
    await db.evaluation_submissions.insert_one(dict(doc))
    doc.pop("_id", None)
    return {**_serialize_submission(doc), "window": window, "comments": []}


async def save_draft(
    current_user: Dict[str, Any],
    form_type: str,
    answers: Dict[str, Any],
    cycle_key: Optional[str] = None,
    db=None,
) -> Dict[str, Any]:
    window = await window_for_today(cycle_key=cycle_key)
    if not window["is_open"]:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="The evaluation window is closed.")
    payload = await get_or_create_draft(current_user, form_type, cycle_key=window["cycle_key"], db=db)
    form_type = payload["form_type"]
    if form_type == FORM_SELF:
        answers = validate_self_answers(answers, submitting=False)
    else:
        answers = validate_team_answers(answers, submitting=False)
    db = db if db is not None else get_database()
    now = datetime.now(timezone.utc).isoformat()
    await db.evaluation_submissions.update_one(
        {"id": payload["id"]},
        {"$set": {"answers": answers, "updated_at": now}},
    )
    payload["answers"] = answers
    payload["updated_at"] = now
    payload["window"] = window
    return payload


async def attach_imported_pdf(
    current_user: Dict[str, Any],
    form_type: str,
    answers: Dict[str, Any],
    pdf_path: str,
    pdf_name: str,
    pdf_text: str,
    cycle_key: Optional[str] = None,
    db=None,
) -> Dict[str, Any]:
    window = await window_for_today(cycle_key=cycle_key)
    if not window["is_open"]:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="The evaluation window is closed.")
    payload = await get_or_create_draft(current_user, form_type, cycle_key=window["cycle_key"], db=db)
    form_type = payload["form_type"]
    if form_type == FORM_SELF:
        answers = validate_self_answers(answers, submitting=False)
    else:
        answers = validate_team_answers(answers, submitting=False)
    db = db if db is not None else get_database()
    now = datetime.now(timezone.utc).isoformat()
    await db.evaluation_submissions.update_one(
        {"id": payload["id"]},
        {
            "$set": {
                "answers": answers,
                "uploaded_pdf_path": pdf_path,
                "uploaded_pdf_name": pdf_name,
                "uploaded_pdf_at": now,
                "uploaded_pdf_text": (pdf_text or "")[:16000],
                "updated_at": now,
            }
        },
    )
    payload["answers"] = answers
    payload["uploaded_pdf_path"] = pdf_path
    payload["uploaded_pdf_name"] = pdf_name
    payload["uploaded_pdf_at"] = now
    payload["updated_at"] = now
    payload["window"] = window
    return payload


async def remove_imported_pdf(
    current_user: Dict[str, Any],
    form_type: str,
    cycle_key: Optional[str] = None,
    db=None,
) -> Dict[str, Any]:
    window = await window_for_today(cycle_key=cycle_key)
    if not window["is_open"]:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="The evaluation window is closed.")
    payload = await get_or_create_draft(current_user, form_type, cycle_key=window["cycle_key"], db=db)
    db = db if db is not None else get_database()
    now = datetime.now(timezone.utc).isoformat()
    await db.evaluation_submissions.update_one(
        {"id": payload["id"]},
        {
            "$unset": {
                "uploaded_pdf_path": "",
                "uploaded_pdf_name": "",
                "uploaded_pdf_at": "",
                "uploaded_pdf_text": "",
            },
            "$set": {"updated_at": now},
        },
    )
    payload["uploaded_pdf_path"] = None
    payload["uploaded_pdf_name"] = None
    payload["uploaded_pdf_at"] = None
    payload["updated_at"] = now
    payload["window"] = window
    return payload


async def submit_form(
    current_user: Dict[str, Any],
    form_type: str,
    answers: Dict[str, Any],
    cycle_key: Optional[str] = None,
    db=None,
) -> Dict[str, Any]:
    window = await window_for_today(cycle_key=cycle_key)
    if not window["is_open"]:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="The evaluation window is closed.")
    payload = await get_or_create_draft(current_user, form_type, cycle_key=window["cycle_key"], db=db)
    form_type = payload["form_type"]
    if form_type == FORM_SELF:
        answers = validate_self_answers(answers, submitting=True)
    else:
        answers = validate_team_answers(answers, submitting=True)
        existing_team = await (db if db is not None else get_database()).evaluation_submissions.find_one(
            {
                "user_id": _uid(current_user),
                "cycle_key": window["cycle_key"],
                "form_type": FORM_TEAM,
                "status": "submitted",
            }
        )
        if existing_team and existing_team.get("id") != payload["id"]:
            raise HTTPException(status.HTTP_409_CONFLICT, detail="A team evaluation for this month is already submitted.")
    today = datetime.now(PK_TZ).date().isoformat()
    if form_type == FORM_SELF:
        answers["date_of_submission"] = answers.get("date_of_submission") or today
        answers["signoff_date"] = answers.get("signoff_date") or today
    else:
        answers["date_of_evaluation"] = answers.get("date_of_evaluation") or today
    db = db if db is not None else get_database()
    now = datetime.now(timezone.utc).isoformat()
    await db.evaluation_submissions.update_one(
        {"id": payload["id"]},
        {"$set": {"answers": answers, "status": "submitted", "submitted_at": now, "updated_at": now}},
    )
    payload["answers"] = answers
    payload["status"] = "submitted"
    payload["submitted_at"] = now
    payload["window"] = window
    await _notify_hr_of_submission(current_user, payload, db=db)
    return payload


async def _notify_hr_of_submission(
    submitter: Dict[str, Any],
    submission: Dict[str, Any],
    db=None,
) -> None:
    try:
        from app.services import push_service

        hr_users = await company_member_users(
            {"role": "hr", "is_active": {"$ne": False}},
            db=db,
            projection={"id": 1, "_id": 1},
            limit=100,
        )
        submitter_id = _uid(submitter)
        hr_ids = [_uid(u) for u in hr_users if _uid(u) and _uid(u) != submitter_id]
        if not hr_ids:
            return
        name = submitter.get("full_name") or submitter.get("name") or submission.get("full_name") or "An employee"
        form_label = "team evaluation" if submission.get("form_type") == FORM_TEAM else "self-evaluation"
        await push_service.dispatch_to_users(
            hr_ids,
            title="Evaluation submitted",
            body=f"{name} submitted their {form_label} ({submission.get('cycle_key')}).",
            kind="evaluation_submitted",
            sender_id=submitter_id,
            sender_name=name,
            sender_role=_role(submitter),
            data={
                "route": "/evaluations",
                "url": "/evaluations",
                "submission_id": submission.get("id"),
                "cycle_key": submission.get("cycle_key"),
                "form_type": submission.get("form_type"),
            },
        )
    except Exception as exc:
        logger.warning("evaluation submission HR notify failed: %s", exc)


def _can_view_submission(viewer: Dict[str, Any], doc: Dict[str, Any]) -> bool:
    if can_review(viewer):
        return True
    if _uid(viewer) == doc.get("user_id"):
        return True
    return False


async def get_submission(current_user: Dict[str, Any], submission_id: str, db=None) -> Dict[str, Any]:
    db = db if db is not None else get_database()
    if db is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="Database unavailable.")
    doc = await db.evaluation_submissions.find_one({"id": submission_id}, {"_id": 0})
    if not doc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Submission not found.")
    if not _can_view_submission(current_user, doc):
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="You cannot view this submission.")
    comments = []
    if can_review(current_user):
        comments = await list_comments(submission_id, db=db)
    return {**_serialize_submission(doc), "comments": comments}


async def inbox(current_user: Dict[str, Any], cycle_key: Optional[str] = None, db=None) -> Dict[str, Any]:
    if not can_review(current_user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="HR, admin, or operations privileges required.")
    window = await window_for_today(cycle_key=cycle_key)
    db = db if db is not None else get_database()
    people = await company_member_users(
        {"is_active": {"$ne": False}},
        db=db,
        projection={"hashed_password": 0},
        limit=2000,
    )
    submitted_docs = []
    if db is not None:
        submitted_docs = await db.evaluation_submissions.find(
            {"cycle_key": window["cycle_key"]},
            {"_id": 0},
        ).to_list(length=4000)
    by_user: Dict[str, List[Dict[str, Any]]] = {}
    for d in submitted_docs:
        by_user.setdefault(d.get("user_id"), []).append(d)

    cfg = await get_team_settings(db=db)
    rows = []
    missing = []
    for p in people:
        role = _role(p)
        if role in ("admin", "client"):
            continue
        if role not in FILLER_ROLES:
            continue
        uid = _uid(p)
        forms = by_user.get(uid) or []
        self_doc = next((f for f in forms if f.get("form_type") == FORM_SELF), None)
        team_doc = next((f for f in forms if f.get("form_type") == FORM_TEAM), None)
        is_lead = await is_evaluation_team_lead(p, settings=cfg, db=db)
        assigned_members = (
            await team_members_for_lead(p, db=db, settings=cfg, people=people) if is_lead else []
        )
        need_team = is_lead and len(assigned_members) > 0
        self_ok = bool(self_doc and self_doc.get("status") == "submitted")
        team_ok = (not need_team) or bool(team_doc and team_doc.get("status") == "submitted")
        row = {
            "user": _public_user(p),
            "self": _serialize_submission(self_doc, include_answers=False) if self_doc else None,
            "team": _serialize_submission(team_doc, include_answers=False) if team_doc else None,
            "is_team_lead": is_lead,
            "team_member_count": len(assigned_members),
            "team_form_optional": is_lead and len(assigned_members) == 0,
            "complete": self_ok and team_ok,
        }
        rows.append(row)
        if not row["complete"]:
            missing.append(
                {
                    "user": row["user"],
                    "missing_forms": ([FORM_SELF] if not self_ok else []) + ([FORM_TEAM] if need_team and not team_ok else []),
                }
            )
    rows.sort(key=lambda r: (r["user"].get("full_name") or "").lower())
    return {"window": window, "people": rows, "missing": missing}


async def list_comments(submission_id: str, db=None) -> List[Dict[str, Any]]:
    db = db if db is not None else get_database()
    if db is None:
        return []
    cursor = db.evaluation_comments.find({"submission_id": submission_id}, {"_id": 0}).sort("created_at", 1)
    return await cursor.to_list(length=200)


async def add_comment(
    current_user: Dict[str, Any],
    submission_id: str,
    body: str,
    review_score: Optional[float] = None,
    db=None,
) -> Dict[str, Any]:
    if not can_review(current_user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="HR, admin, or operations privileges required.")
    text = (body or "").strip()
    if not text:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="Comment cannot be empty.")
    await get_submission(current_user, submission_id, db=db)
    if review_score is not None:
        try:
            score = float(review_score)
        except (TypeError, ValueError):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="Review score must be 1–5.")
        if score < 1 or score > 5:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="Review score must be 1–5.")
    else:
        score = None
    db = db if db is not None else get_database()
    now = datetime.now(timezone.utc).isoformat()
    doc = {
        "id": str(uuid.uuid4()),
        "submission_id": submission_id,
        "author_id": _uid(current_user),
        "author_name": current_user.get("full_name") or current_user.get("name"),
        "author_role": _role(current_user),
        "body": text,
        "review_score": score,
        "created_at": now,
    }
    await db.evaluation_comments.insert_one(dict(doc))
    doc.pop("_id", None)
    return doc


async def expected_fillers(db=None) -> List[Dict[str, Any]]:
    people = await company_member_users(
        {"is_active": {"$ne": False}},
        db=db,
        projection={"hashed_password": 0},
        limit=2000,
    )
    return [p for p in people if can_fill(p) and _role(p) not in ("admin", "client")]


async def outstanding_for_user(
    user: Dict[str, Any],
    cycle_key: str,
    db=None,
    *,
    settings: Optional[Dict[str, Any]] = None,
) -> List[str]:
    forms = await list_user_submissions(_uid(user), cycle_key, db=db)
    missing = []
    if not any(f.get("form_type") == FORM_SELF and f.get("status") == "submitted" for f in forms):
        missing.append(FORM_SELF)
    cfg = settings if settings is not None else await get_team_settings(db=db)
    if await is_evaluation_team_lead(user, settings=cfg, db=db):
        assigned_members = await team_members_for_lead(user, db=db, settings=cfg)
        if assigned_members and not any(f.get("form_type") == FORM_TEAM and f.get("status") == "submitted" for f in forms):
            missing.append(FORM_TEAM)
    return missing


async def load_user(user_id: str, db=None) -> Optional[Dict[str, Any]]:
    return await company_member_user(user_id, db=db)
