"""Shift-aware assignment rules, atomic claim, and lead alerts."""
from __future__ import annotations

import asyncio
import html as html_module
import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

from fastapi import HTTPException, status
from pymongo import ReturnDocument

from app.database import get_database
from app.models.attendance import LeaveType
from app.services.attendance_calculator import parse_time_to_minutes
from app.services.attendance_service import (
    get_approved_leave_for_date,
    get_now_pkt,
    get_shift_for_user,
)
from app.services.crm_access import can_assign_leads, is_crm_user, lead_visible_to
from app.services.crm_form_fields import sources_equivalent
from app.services.workdays import classify_date
from app.services.company_members import company_member_users

logger = logging.getLogger("app.crm.assignment")

METHODS = ("round_robin", "claim", "manual")
CONDITION_FIELDS = ("source", "campaign", "city", "service", "department")
BLOCKING_LEAVE = {
    LeaveType.SICK.value,
    LeaveType.CASUAL.value,
    LeaveType.ANNUAL.value,
    LeaveType.UNPAID.value,
    "sick",
    "casual",
    "annual",
    "unpaid",
}
ENGINE_ACTOR = {"id": "crm_engine", "full_name": "Assignment engine"}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _db():
    db = get_database()
    if db is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Database unavailable.")
    return db


def serialize_rule(doc: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": doc.get("id"),
        "name": doc.get("name") or "Rule",
        "enabled": bool(doc.get("enabled", True)),
        "priority": int(doc.get("priority") or 100),
        "method": doc.get("method") or "round_robin",
        "pool": list(doc.get("pool") or []),
        "fallback_user_id": doc.get("fallback_user_id"),
        "after_hours": doc.get("after_hours") or "claim",
        "conditions": list(doc.get("conditions") or []),
        "cursor": int(doc.get("cursor") or 0),
        "updated_at": doc.get("updated_at"),
    }


def _in_shift_window(shift: Any, now_pkt: datetime) -> bool:
    if shift is None:
        return False
    start = parse_time_to_minutes(getattr(shift, "start_time", None) or "09:30")
    end = parse_time_to_minutes(getattr(shift, "end_time", None) or "18:30")
    now_m = now_pkt.hour * 60 + now_pkt.minute
    night = bool(getattr(shift, "is_night_shift", False)) or end <= start
    if night:
        return now_m >= start or now_m < end
    return start <= now_m < end


async def is_crm_assignable(user: Dict[str, Any]) -> Tuple[bool, str]:
    """Eligible for new lead ownership right now. Punch status is not a hard skip."""
    if not user or not user.get("is_active", True):
        return False, "inactive"
    if user.get("crm_paused") is True or user.get("crm_enabled") is False:
        return False, "paused"
    if not is_crm_user(user):
        return False, "not_crm"

    now = get_now_pkt()
    today = now.strftime("%Y-%m-%d")
    yesterday = (now.date() - timedelta(days=1)).strftime("%Y-%m-%d")
    uid = user.get("id")
    dept = user.get("department")

    leave = await get_approved_leave_for_date(uid, today)
    if leave:
        lt = str(leave.get("leave_type") or "").lower()
        if lt in BLOCKING_LEAVE:
            return False, "on_leave"

    shift_today = await get_shift_for_user(uid, dept, today)
    if _in_shift_window(shift_today, now):
        return True, "in_shift"

    shift_yday = await get_shift_for_user(uid, dept, yesterday)
    if bool(getattr(shift_yday, "is_night_shift", False)) and _in_shift_window(shift_yday, now):
        return True, "night_shift"

    day = await classify_date(today)
    if day.is_off:
        return False, "off_day"
    return False, "off_shift"


async def _load_users(ids: List[str]) -> Dict[str, Dict[str, Any]]:
    if not ids:
        return {}
    docs = await company_member_users(
        {"id": {"$in": ids}},
        db=_db(),
        projection={"_id": 0, "hashed_password": 0},
        include_needs_setup=True,
        limit=400,
    )
    return {d.get("id"): d for d in docs if d.get("id")}


async def eligible_from_pool(pool: List[str]) -> List[Dict[str, Any]]:
    users = await _load_users(pool)
    out: List[Dict[str, Any]] = []
    for uid in pool:
        u = users.get(uid)
        if not u:
            continue
        ok, _reason = await is_crm_assignable(u)
        if ok:
            out.append(u)
    return out


def _lead_field(lead: Dict[str, Any], field: str) -> str:
    val = lead.get(field)
    if val is None:
        val = (lead.get("custom_fields") or {}).get(field)
    return str(val or "").strip().lower()


def rule_matches(rule: Dict[str, Any], lead: Dict[str, Any]) -> bool:
    conditions = rule.get("conditions") or []
    if not conditions:
        return True
    for cond in conditions:
        field = str(cond.get("field") or "").strip().lower()
        if field not in CONDITION_FIELDS:
            continue
        op = str(cond.get("op") or "eq").strip().lower()
        raw = cond.get("value")
        actual = _lead_field(lead, field)
        if op == "contains":
            needle = str(raw or "").strip().lower()
            if needle and needle not in actual:
                return False
        elif op == "in":
            if isinstance(raw, list):
                options = [str(v).strip().lower() for v in raw if str(v).strip()]
            else:
                options = [p.strip().lower() for p in str(raw or "").split(",") if p.strip()]
            if field == "source":
                if not any(sources_equivalent(actual, option) for option in options):
                    return False
            elif actual not in options:
                return False
        else:
            expected = str(raw or "").strip().lower()
            matched = sources_equivalent(actual, expected) if field == "source" else actual == expected
            if not matched:
                return False
    return True


async def list_rules() -> List[Dict[str, Any]]:
    db = _db()
    docs = await db.crm_assignment_rules.find({}, {"_id": 0}).sort([("priority", 1), ("name", 1)]).to_list(200)
    return [serialize_rule(d) for d in docs]


async def get_rule(rule_id: str) -> Dict[str, Any]:
    db = _db()
    doc = await db.crm_assignment_rules.find_one({"id": rule_id}, {"_id": 0})
    if not doc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assignment rule not found.")
    return serialize_rule(doc)


async def _validate_pool_members(pool: List[str]) -> List[str]:
    """Keep only CRM-eligible active users in assignment pools."""
    cleaned = [str(x) for x in pool if x]
    if not cleaned:
        return []
    users = await _load_users(cleaned)
    return [uid for uid in cleaned if users.get(uid) and is_crm_user(users[uid])]


async def create_rule(payload: Dict[str, Any], user: Dict[str, Any]) -> Dict[str, Any]:
    if not can_assign_leads(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="You cannot manage assignment rules.")
    method = str(payload.get("method") or "round_robin")
    if method not in METHODS:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid assignment method.")
    now = _now()
    pool = await _validate_pool_members([str(x) for x in (payload.get("pool") or []) if x])
    fallback = payload.get("fallback_user_id") or None
    if fallback:
        fb_users = await _load_users([str(fallback)])
        fb = fb_users.get(str(fallback))
        if not fb or not is_crm_user(fb):
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Fallback user is not CRM-eligible.")
    doc = {
        "id": f"rule_{uuid.uuid4().hex[:10]}",
        "name": str(payload.get("name") or "Rule").strip()[:80],
        "enabled": bool(payload.get("enabled", True)),
        "priority": int(payload.get("priority") or 100),
        "method": method,
        "pool": pool,
        "fallback_user_id": str(fallback) if fallback else None,
        "after_hours": payload.get("after_hours") or "claim",
        "conditions": [
            c if isinstance(c, dict) else dict(c)
            for c in (payload.get("conditions") or [])
        ],
        "cursor": 0,
        "created_by": user.get("id"),
        "created_at": now,
        "updated_at": now,
    }
    await _db().crm_assignment_rules.insert_one(doc)
    return serialize_rule(doc)


async def update_rule(rule_id: str, payload: Dict[str, Any], user: Dict[str, Any]) -> Dict[str, Any]:
    if not can_assign_leads(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="You cannot manage assignment rules.")
    await get_rule(rule_id)
    fields: Dict[str, Any] = {"updated_at": _now()}
    if "name" in payload and payload["name"] is not None:
        fields["name"] = str(payload["name"]).strip()[:80]
    if "enabled" in payload and payload["enabled"] is not None:
        fields["enabled"] = bool(payload["enabled"])
    if "priority" in payload and payload["priority"] is not None:
        fields["priority"] = int(payload["priority"])
    if "method" in payload and payload["method"] is not None:
        if payload["method"] not in METHODS:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid assignment method.")
        fields["method"] = payload["method"]
    if "pool" in payload and payload["pool"] is not None:
        fields["pool"] = await _validate_pool_members([str(x) for x in payload["pool"] if x])
    if "fallback_user_id" in payload:
        fallback = payload.get("fallback_user_id") or None
        if fallback:
            fb_users = await _load_users([str(fallback)])
            fb = fb_users.get(str(fallback))
            if not fb or not is_crm_user(fb):
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Fallback user is not CRM-eligible.")
            fields["fallback_user_id"] = str(fallback)
        else:
            fields["fallback_user_id"] = None
    if "after_hours" in payload and payload["after_hours"] is not None:
        fields["after_hours"] = payload["after_hours"]
    if "conditions" in payload and payload["conditions"] is not None:
        fields["conditions"] = payload["conditions"]
    await _db().crm_assignment_rules.update_one({"id": rule_id}, {"$set": fields})
    return await get_rule(rule_id)


async def delete_rule(rule_id: str, user: Dict[str, Any]) -> None:
    if not can_assign_leads(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="You cannot manage assignment rules.")
    res = await _db().crm_assignment_rules.delete_one({"id": rule_id})
    if not res.deleted_count:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Assignment rule not found.")


async def _require_crm_assignee(user_id: str) -> Tuple[str, str]:
    """Resolve assignee and enforce CRM eligibility (no client/hr/disabled)."""
    docs = await _load_users([user_id])
    doc = docs.get(user_id)
    if not doc or doc.get("needs_setup") or not is_crm_user(doc):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Assignee is not an active, set-up member of this company.",
        )
    name = str(doc.get("full_name") or doc.get("name") or doc.get("email") or user_id)
    return user_id, name


async def _email_html(body: str, crm_url: str) -> str:
    from app.services.email_service import branded_message_html, resolve_sender_identity

    identity = await resolve_sender_identity()
    safe_body = html_module.escape(body or "")
    safe_url = html_module.escape(crm_url, quote=True)
    return branded_message_html(
        f"<p>{safe_body}</p>",
        identity=identity,
        cta_url=safe_url,
        cta_label="Open CRM",
    )


async def notify_users(
    user_ids: List[str],
    title: str,
    body: str,
    data: Optional[Dict[str, Any]] = None,
    kind: str = "crm_lead",
) -> None:
    ids = [u for u in dict.fromkeys(user_ids) if u]
    if not ids:
        return
    try:
        from app.services.push_service import dispatch_to_users, filter_allowed_recipients

        ids = await filter_allowed_recipients(ids, kind)
        if not ids:
            return
        await dispatch_to_users(ids, title, body, kind=kind, data=data)
    except Exception as err:
        logger.warning("CRM push failed: %s", err)
    try:
        from app.config import settings
        from app.services.email_service import EmailService

        users = await _load_users(ids)
        from app.core.origins import effective_frontend_url
        crm_url = f"{effective_frontend_url(settings)}/crm"
        html = await _email_html(body, crm_url)
        for uid in ids:
            email = (users.get(uid) or {}).get("email")
            name = (users.get(uid) or {}).get("full_name") or "there"
            if email:
                await EmailService.send_html_email(email, title, html, recipient_name=name)
    except Exception as err:
        logger.warning("CRM email failed: %s", err)


def recipient_should_get_new_lead_alert(
    user: Dict[str, Any],
    lead: Dict[str, Any],
    assignee: Optional[Dict[str, Any]] = None,
) -> bool:
    """Same rule as pipeline visibility, for phone, browser, inbox, and email.

    Admin and operations are alerted for every lead.
    Sales team leads are alerted for unassigned leads and leads owned by the sales team.
    They are not alerted when the lead is assigned to admin or operations.
    Sales members are alerted only for unassigned leads and leads assigned to themselves.
    """
    return lead_visible_to(user, lead, assignee)


async def get_crm_broadcast_recipients(lead: Dict[str, Any]) -> List[str]:
    """CRM users who can see this lead and should receive its new-lead alert."""
    docs = await company_member_users(
        {"is_active": {"$ne": False}, "role": {"$nin": ["client", "hr"]}},
        db=_db(),
        projection={"_id": 0, "id": 1, "role": 1, "department": 1, "crm_enabled": 1, "access": 1, "primary_department": 1, "departments": 1, "needs_setup": 1},
        limit=400,
    )
    by_id = {u.get("id"): u for u in docs if u.get("id")}
    assignee = by_id.get(lead.get("assigned_to"))
    recipients: List[str] = []
    for u in docs:
        if recipient_should_get_new_lead_alert(u, lead, assignee):
            uid = u.get("id")
            if uid:
                recipients.append(uid)
    return list(dict.fromkeys(recipients))


async def notify_new_lead_broadcast(lead_id: str) -> None:
    """Alert everyone who can see this lead.

    Admin and operations always. Sales team leads for unassigned leads and the sales team.
    Sales members only for unassigned leads or their own.
    """
    db = _db()
    now_iso = _now()
    if hasattr(db.crm_leads, "find_one_and_update"):
        lead = await db.crm_leads.find_one_and_update(
            {"id": lead_id, "new_lead_notified_at": None},
            {"$set": {"new_lead_notified_at": now_iso}},
            return_document=ReturnDocument.AFTER,
        )
    else:
        lead = await db.crm_leads.find_one({"id": lead_id})
        if lead and not lead.get("new_lead_notified_at"):
            lead["new_lead_notified_at"] = now_iso
            if hasattr(db.crm_leads, "update_one"):
                await db.crm_leads.update_one({"id": lead_id}, {"$set": {"new_lead_notified_at": now_iso}})
        else:
            lead = None

    if not lead:
        return

    recipients = await get_crm_broadcast_recipients(lead)
    if not recipients:
        return

    lead_name = (lead.get("name") or "New Lead").strip()
    source_raw = str(lead.get("source") or "direct").lower()
    source_label = source_raw.replace("_", " ").title()
    meeting = lead.get("meeting") or {}
    is_meeting = bool(
        meeting
        or source_raw == "website_scheduler"
        or lead.get("stage") == "session_booked"
    )

    assignee_name = lead.get("assigned_to_name")
    assignee_status = f"Assigned to {assignee_name}." if assignee_name else "Unassigned — ready to claim!"

    if is_meeting:
        event_name = meeting.get("event_name") or "Consultancy Session"
        slot_time = meeting.get("start_time") or lead.get("next_follow_up_at") or ""
        time_part = f" for {slot_time}" if slot_time else ""
        title = f"🗓️ Meeting Booked: {lead_name}"
        body = f"{lead_name} booked a {event_name}{time_part}. {assignee_status}"
    else:
        title = f"🎯 New Lead: {lead_name} ({source_label})"
        body = f"New {source_label} lead from {lead_name}. {assignee_status}"

    await notify_users(recipients, title, body, data={"type": "crm_lead", "lead_id": lead_id})


async def _set_owner(
    lead_id: str,
    user_id: str,
    actor: Dict[str, Any],
    *,
    activity_type: str = "assigned",
    require_unassigned: bool = True,
    notify: bool = True,
) -> Dict[str, Any]:
    """Assign ownership. Engine path requires unassigned (claim-safe); managers may reassign."""
    from app.services import crm_leads as crm

    uid, name = await _require_crm_assignee(user_id)
    now = _now()
    db = _db()
    filt: Dict[str, Any] = {"id": lead_id, "outcome": None}
    if require_unassigned:
        filt["assigned_to"] = None
    updated = await db.crm_leads.find_one_and_update(
        filt,
        {
            "$set": {
                "assigned_to": uid,
                "assigned_to_name": name,
                "assigned_at": now,
                "updated_at": now,
            }
        },
        return_document=ReturnDocument.AFTER,
    )
    if not updated:
        existing = await db.crm_leads.find_one({"id": lead_id}, {"_id": 0})
        if not existing:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Lead not found.")
        # Concurrent claim/assign won — do not overwrite.
        return crm.serialize_lead(existing)
    updated.pop("_id", None)
    await crm.append_activity(lead_id, activity_type, f"Assigned to {name}.", actor, {"assigned_to": uid})
    if notify:
        await notify_users([uid], "New CRM lead", f"{name}: a lead was assigned to you.", data={"type": "crm_lead", "lead_id": lead_id})
    return crm.serialize_lead(updated)


async def _leave_unassigned_claim(
    lead: Dict[str, Any],
    pool: List[str],
    actor: Dict[str, Any],
    notify: bool = True,
) -> Dict[str, Any]:
    from app.services import crm_leads as crm

    eligible = await eligible_from_pool(pool)
    notify_ids = [u.get("id") for u in eligible if u.get("id")]
    if not notify_ids:
        from app.services.push_service import get_admin_user_ids

        ops = await company_member_users(
            {"role": {"$in": ["admin", "operations"]}, "is_active": {"$ne": False}},
            db=_db(),
            projection={"id": 1, "_id": 0},
            limit=100,
        )
        notify_ids = [d.get("id") for d in ops if d.get("id")]
        if not notify_ids:
            notify_ids = await get_admin_user_ids()
    await crm.append_activity(
        lead["id"],
        "claim_opened",
        "Left unassigned for claim (no in-shift round-robin winner).",
        actor,
    )
    if notify:
        await notify_users(
            notify_ids,
            "Unassigned CRM lead",
            f"{lead.get('name') or 'A lead'} is in the claim pool.",
            data={"type": "crm_lead", "lead_id": lead["id"]},
        )
    doc = await _db().crm_leads.find_one({"id": lead["id"]}, {"_id": 0})
    return crm.serialize_lead(doc or lead)


async def _safe_notify_new_lead_broadcast(lead_id: str) -> None:
    try:
        await notify_new_lead_broadcast(lead_id)
    except Exception as err:
        logger.warning("Async CRM lead broadcast failed for %s: %s", lead_id, err)


async def _dispatch_new_lead_broadcast(lead_id: str, *, notify_async: bool = False) -> None:
    if notify_async:
        asyncio.create_task(_safe_notify_new_lead_broadcast(lead_id))
    else:
        await notify_new_lead_broadcast(lead_id)


async def apply_assignment_engine(
    lead_id: str,
    actor: Optional[Dict[str, Any]] = None,
    *,
    notify_async: bool = False,
) -> Dict[str, Any]:
    """First matching enabled rule wins, then alerts only users who can see the lead."""
    from app.services import crm_leads as crm

    actor = actor or ENGINE_ACTOR
    db = _db()
    lead = await db.crm_leads.find_one({"id": lead_id}, {"_id": 0})
    if not lead:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Lead not found.")
    if lead.get("assigned_to") or lead.get("outcome"):
        return crm.serialize_lead(lead)

    rules = await db.crm_assignment_rules.find({"enabled": True}, {"_id": 0}).sort("priority", 1).to_list(200)
    matched = next((r for r in rules if rule_matches(r, lead)), None)
    if not matched:
        await crm.append_activity(
            lead["id"],
            "claim_opened",
            "Left unassigned for claim (no matching assignment rule).",
            actor,
        )
        await _dispatch_new_lead_broadcast(lead_id, notify_async=notify_async)
        doc = await db.crm_leads.find_one({"id": lead["id"]}, {"_id": 0})
        return crm.serialize_lead(doc or lead)

    method = matched.get("method") or "round_robin"
    pool = [p for p in (matched.get("pool") or []) if p]
    after_hours = matched.get("after_hours") or "claim"

    if method == "manual":
        fallback = matched.get("fallback_user_id") or (pool[0] if pool else None)
        if fallback:
            res = await _set_owner(lead_id, fallback, actor, notify=False)
            await _dispatch_new_lead_broadcast(lead_id, notify_async=notify_async)
            return res
        res = await _leave_unassigned_claim(lead, pool, actor, notify=False)
        await _dispatch_new_lead_broadcast(lead_id, notify_async=notify_async)
        return res

    if method == "claim":
        res = await _leave_unassigned_claim(lead, pool, actor, notify=False)
        await _dispatch_new_lead_broadcast(lead_id, notify_async=notify_async)
        return res

    # round_robin
    if not pool:
        fallback = matched.get("fallback_user_id")
        if fallback:
            res = await _set_owner(lead_id, fallback, actor, notify=False)
            await _dispatch_new_lead_broadcast(lead_id, notify_async=notify_async)
            return res
        res = await _leave_unassigned_claim(lead, pool, actor, notify=False)
        await _dispatch_new_lead_broadcast(lead_id, notify_async=notify_async)
        return res

    users = await _load_users(pool)
    n = len(pool)
    # Atomic cursor ticket: each concurrent ingest gets a unique start index.
    before = await db.crm_assignment_rules.find_one_and_update(
        {"id": matched["id"]},
        {"$inc": {"cursor": 1}, "$set": {"updated_at": _now()}},
        return_document=ReturnDocument.BEFORE,
    )
    start = int((before or matched).get("cursor") or 0) % n
    winner: Optional[str] = None
    for i in range(n):
        idx = (start + i) % n
        uid = pool[idx]
        u = users.get(uid)
        if not u:
            continue
        ok, _reason = await is_crm_assignable(u)
        if ok:
            winner = uid
            break

    if winner:
        res = await _set_owner(lead_id, winner, actor, notify=False)
        await _dispatch_new_lead_broadcast(lead_id, notify_async=notify_async)
        return res

    if after_hours == "fallback" and matched.get("fallback_user_id"):
        res = await _set_owner(lead_id, matched["fallback_user_id"], actor, notify=False)
        await _dispatch_new_lead_broadcast(lead_id, notify_async=notify_async)
        return res

    res = await _leave_unassigned_claim(lead, pool, actor, notify=False)
    await _dispatch_new_lead_broadcast(lead_id, notify_async=notify_async)
    return res


async def claim_lead(lead_id: str, user: Dict[str, Any]) -> Dict[str, Any]:
    from app.services import crm_leads as crm

    if not is_crm_user(user):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="CRM access required.")
    uid = user.get("id")
    name = str(user.get("full_name") or user.get("name") or user.get("email") or "User")
    now = _now()
    db = _db()
    updated = await db.crm_leads.find_one_and_update(
        {"id": lead_id, "assigned_to": None, "outcome": None},
        {
            "$set": {
                "assigned_to": uid,
                "assigned_to_name": name,
                "assigned_at": now,
                "updated_at": now,
            }
        },
        return_document=ReturnDocument.AFTER,
    )
    if not updated:
        existing = await db.crm_leads.find_one(
            {"id": lead_id},
            {"_id": 0, "outcome": 1},
        )
        if not existing:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Lead not found.")
        if existing.get("outcome"):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Lead is already closed.",
            )
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Lead is already claimed.",
        )
    updated.pop("_id", None)
    await crm.append_activity(lead_id, "claimed", f"Claimed by {name}.", user, {"assigned_to": uid})
    return crm.serialize_lead(updated)


async def admin_user_ids() -> List[str]:
    docs = await company_member_users(
        {"role": "admin", "is_active": {"$ne": False}},
        db=_db(),
        projection={"id": 1, "_id": 0},
        limit=100,
    )
    return [d["id"] for d in docs if d.get("id")]


async def manager_user_ids() -> List[str]:
    docs = await company_member_users(
        {"role": {"$in": ["admin", "operations"]}, "is_active": {"$ne": False}},
        db=_db(),
        projection={"id": 1, "_id": 0},
        limit=100,
    )
    return [d["id"] for d in docs if d.get("id")]


def _parse_iso(value: Optional[str]) -> Optional[datetime]:
    if not value:
        return None
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None


async def run_sla_tick() -> Dict[str, int]:
    """60-minute uncontacted SLA only. Other sales-pipeline alerts are suppressed.

    Clock stops when WhatsApp was opened OR contacted=true.
    Uncontacted badge stays until mark-contacted.
    """
    db = get_database()
    if db is None:
        return {"checked": 0, "n15": 0, "n60": 0, "follow_ups": 0}
    now = datetime.now(timezone.utc)
    cursor = db.crm_leads.find(
        {
            "outcome": None,
            "contacted": {"$ne": True},
            "whatsapp_opened_at": None,
        },
        {"_id": 0},
    )
    leads = await cursor.to_list(500)
    n15 = 0
    n60 = 0
    for lead in leads:
        start = _parse_iso(lead.get("assigned_at") or lead.get("created_at"))
        if not start:
            continue
        if start.tzinfo is None:
            start = start.replace(tzinfo=timezone.utc)
        age = (now - start).total_seconds()
        lid = lead.get("id")
        name = lead.get("name") or "A lead"
        if age >= 60 * 60 and not lead.get("sla_60_sent_at"):
            targets = list(await manager_user_ids())
            assignee = lead.get("assigned_to")
            if assignee and assignee not in targets:
                targets.append(assignee)
            await notify_users(
                targets,
                "CRM SLA 60m",
                f"{name} has been uncontacted for an hour.",
                data={"type": "crm_lead", "lead_id": lid},
                kind="crm_sla",
            )
            await db.crm_leads.update_one({"id": lid}, {"$set": {"sla_60_sent_at": _now()}})
            n60 += 1

    missing = await run_missing_follow_up_tick(now)
    follow_ups = await run_follow_up_tick(now)
    return {"checked": len(leads), "n15": n15, "n60": n60, "follow_ups": follow_ups, "missing_follow_ups": missing}


def _lead_clock_start(lead: Dict[str, Any]) -> Optional[datetime]:
    start = _parse_iso(lead.get("assigned_at") or lead.get("created_at"))
    if start and start.tzinfo is None:
        start = start.replace(tzinfo=timezone.utc)
    return start


def missing_follow_up_is_due(lead: Dict[str, Any], now: datetime) -> bool:
    """True once an open lead has had no follow-up for 60 minutes and has not been alerted."""
    if lead.get("outcome"):
        return False
    if str(lead.get("next_follow_up_at") or "").strip():
        return False
    if lead.get("follow_up_missing_nagged_at"):
        return False
    start = _lead_clock_start(lead)
    if not start:
        return False
    current = now if now.tzinfo else now.replace(tzinfo=timezone.utc)
    return (current - start).total_seconds() >= 60 * 60


async def run_missing_follow_up_tick(now: Optional[datetime] = None) -> int:
    """One alert to the assignee and admins when no follow-up is set within 60 minutes."""
    db = get_database()
    if db is None:
        return 0
    now = now or datetime.now(timezone.utc)
    cursor = db.crm_leads.find(
        {
            "outcome": None,
            "next_follow_up_at": None,
            "follow_up_missing_nagged_at": None,
        },
        {"_id": 0},
    )
    leads = await cursor.to_list(300)
    admins = await admin_user_ids()
    sent = 0
    for lead in leads:
        if not missing_follow_up_is_due(lead, now):
            continue
        lid = lead.get("id")
        name = lead.get("name") or "A lead"
        targets = list(admins)
        assignee = lead.get("assigned_to")
        if assignee and assignee not in targets:
            targets.append(assignee)
        if not targets:
            continue
        await notify_users(
            targets,
            "No follow-up set",
            f"{name} has no follow-up 60 minutes after assignment.",
            data={"type": "crm_lead", "lead_id": lid},
        )
        await db.crm_leads.update_one(
            {"id": lid, "follow_up_missing_nagged_at": None, "next_follow_up_at": None},
            {"$set": {"follow_up_missing_nagged_at": _now()}},
        )
        sent += 1
    return sent


async def run_follow_up_tick(now: Optional[datetime] = None) -> int:
    """Nag assignee once when next_follow_up_at is due."""
    db = get_database()
    if db is None:
        return 0
    now = now or datetime.now(timezone.utc)
    now_iso = now.isoformat()
    cursor = db.crm_leads.find(
        {
            "outcome": None,
            "next_follow_up_at": {"$ne": None, "$lte": now_iso},
            "$or": [
                {"follow_up_nagged_at": None},
                {"follow_up_nagged_at": {"$exists": False}},
            ],
        },
        {"_id": 0},
    )
    due = await cursor.to_list(200)
    sent = 0
    for lead in due:
        due_at = _parse_iso(lead.get("next_follow_up_at"))
        if not due_at:
            continue
        if due_at.tzinfo is None:
            due_at = due_at.replace(tzinfo=timezone.utc)
        if due_at > now:
            continue
        lid = lead.get("id")
        name = lead.get("name") or "A lead"
        targets = [lead["assigned_to"]] if lead.get("assigned_to") else await manager_user_ids()
        await notify_users(targets, "CRM follow-up due", f"Follow up with {name}.", data={"type": "crm_lead", "lead_id": lid})
        await db.crm_leads.update_one(
            {"id": lid},
            {"$set": {"follow_up_nagged_at": _now(), "updated_at": _now()}},
        )
        sent += 1
    return sent
