"""Multi-department Team Lead -> HR two-stage leave approval workflow.

Policy:
- Leave-family requests (sick, casual, annual, unpaid, short_leave, wfh) submitted by a
  `team_member` must be approved by EVERY active `team_lead` across ALL of that member's
  departments before appearing in the HR/Operations approval inbox.
- If a `team_member` has 0 active Team Leads across their departments, the request routes
  directly to HR (no deadlock).
- Requests submitted by a `team_lead` (or non-leave-family types like punch correction,
  overtime, shift_change) skip the Team Lead stage and go straight to HR.
- Team Leads may only Approve or Reject (never Ask for Info / needs_info, never Edit Status).
- If any single required Team Lead rejects, the entire request is immediately rejected
  and never reaches HR.
- Only when ALL required Team Leads approve does the request promote to `approval_stage="hr"`
  and notify HR/Operations.
- Admin has read-only visibility into `approval_stage="team_lead"` and Team-Lead-rejected
  requests (progress + timeline) and CANNOT approve, reject, clarify, or override them.
- Legacy documents without `approval_stage` default seamlessly to `"hr"` (or `"completed"`
  when already resolved).
"""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timezone
from typing import Any, Dict, List, Mapping, Optional, Set, Tuple

from fastapi import HTTPException, status

from app.database import get_database
from app.models.attendance import LeaveStatus, LeaveType
from app.services import push_service
from app.services.access import normalize_role, parse_user_departments
from app.services.company_members import company_member_user, company_member_users

logger = logging.getLogger(__name__)

STAGE_TEAM_LEAD = "team_lead"
STAGE_HR = "hr"
STAGE_COMPLETED = "completed"

LEAVE_FAMILY_TYPES = frozenset({
    LeaveType.SICK.value,
    LeaveType.CASUAL.value,
    LeaveType.ANNUAL.value,
    LeaveType.UNPAID.value,
    LeaveType.SHORT_LEAVE.value,
    LeaveType.WFH.value,
    "leave",
})

IGNORED_DEPARTMENT_LABELS = frozenset({"", "all", "unassigned", "hr", "none", "general"})


def is_leave_family_type(leave_type: Any) -> bool:
    if isinstance(leave_type, LeaveType):
        val = leave_type.value
    else:
        val = str(leave_type or "").strip().lower()
    return val in LEAVE_FAMILY_TYPES


def extract_canonical_departments(user: Optional[Mapping[str, Any]]) -> List[str]:
    """Return deduplicated canonical department names for a user (excluding company-wide placeholders)."""
    if not user:
        return []
    raw_list = parse_user_departments(dict(user))
    out: List[str] = []
    seen: Set[str] = set()
    for dept in raw_list:
        clean = str(dept or "").strip()
        key = clean.lower()
        if not key or key in IGNORED_DEPARTMENT_LABELS or key in seen:
            continue
        seen.add(key)
        out.append(clean)
    return out


def get_approval_stage(doc: Mapping[str, Any]) -> str:
    """Resolve authoritative approval stage with safe fallback for legacy records."""
    raw = str(doc.get("approval_stage") or "").strip().lower()
    if raw in (STAGE_TEAM_LEAD, STAGE_HR, STAGE_COMPLETED):
        return raw
    st = str(doc.get("status") or LeaveStatus.PENDING.value).strip().lower()
    if st in (LeaveStatus.APPROVED.value, LeaveStatus.REJECTED.value, LeaveStatus.CANCELLED.value):
        return STAGE_COMPLETED
    return STAGE_HR


def was_rejected_by_team_lead(doc: Mapping[str, Any]) -> bool:
    if str(doc.get("rejected_at_stage") or "").strip().lower() == STAGE_TEAM_LEAD:
        return True
    approvals = doc.get("lead_approvals")
    if isinstance(approvals, list) and not doc.get("lead_approval_completed_at"):
        if any(str(a.get("status") or "").lower() == "rejected" for a in approvals if isinstance(a, dict)):
            return True
    return False


def is_awaiting_team_leads(doc: Mapping[str, Any]) -> bool:
    if get_approval_stage(doc) != STAGE_TEAM_LEAD:
        return False
    st = str(doc.get("status") or LeaveStatus.PENDING.value).strip().lower()
    return st in (LeaveStatus.PENDING.value, LeaveStatus.APPEALED.value)


def is_visible_to_hr_or_ops(doc: Mapping[str, Any]) -> bool:
    """HR and Operations only see requests after all required Team Leads approve (or non-lead-gated requests)."""
    if get_approval_stage(doc) == STAGE_TEAM_LEAD:
        return False
    if was_rejected_by_team_lead(doc):
        return False
    return True


def hr_visibility_filter() -> Dict[str, Any]:
    """MongoDB filter excluding requests still awaiting Team Leads or rejected at Team Lead stage."""
    return {
        "approval_stage": {"$ne": STAGE_TEAM_LEAD},
        "rejected_at_stage": {"$ne": STAGE_TEAM_LEAD},
    }


def team_lead_pending_filter(lead_id: str) -> Dict[str, Any]:
    """MongoDB filter for requests currently awaiting THIS Team Lead's approval."""
    return {
        "approval_stage": STAGE_TEAM_LEAD,
        "status": {"$in": [LeaveStatus.PENDING.value, LeaveStatus.APPEALED.value]},
        "required_lead_ids": lead_id,
        "approved_lead_ids": {"$ne": lead_id},
    }


def team_lead_inbox_filter(lead_id: str, include_history: bool = True) -> Dict[str, Any]:
    """MongoDB filter for a Team Lead's Team Approvals inbox."""
    if include_history:
        return {
            "required_lead_ids": lead_id,
            "hidden_from_user_ids": {"$ne": lead_id},
        }
    return team_lead_pending_filter(lead_id)


async def resolve_required_leads_for_applicant(
    applicant_user: Mapping[str, Any],
    db=None,
) -> Tuple[List[str], List[str], List[Dict[str, Any]]]:
    """Resolve (applicant_departments, required_lead_ids, initial_lead_approvals) for a team member.

    Uses `company_member_users` so multi-company role/department overlays are respected.
    Matches strictly on canonical department names (preserving distinct departments such as
    Website vs Software development).
    """
    if db is None:
        db = get_database()

    applicant_id = str(applicant_user.get("id") or applicant_user.get("_id") or "")
    enriched: Dict[str, Any] = dict(applicant_user)

    # Refresh from company_member_user when departments list may not be present on JWT payload
    if db is not None and applicant_id:
        try:
            fresh = await company_member_user(applicant_id, db=db)
            if isinstance(fresh, dict):
                for key in ("role", "department", "departments", "primary_department"):
                    if fresh.get(key) is not None:
                        enriched[key] = fresh[key]
        except Exception as exc:
            logger.warning("Could not refresh applicant %s for lead resolution: %s", applicant_id, exc)

    applicant_role = normalize_role(enriched.get("role"))
    app_depts = extract_canonical_departments(enriched)

    # Only regular team members require Team Lead pre-approval
    if applicant_role != "team_member" or not app_depts or db is None:
        return app_depts, [], []

    app_dept_keys = {d.lower() for d in app_depts}

    try:
        leads = await company_member_users(
            {
                "role": {"$in": ["team_lead", "lead", "TEAM_LEAD"]},
                "is_active": {"$ne": False},
            },
            db=db,
            projection={"_id": 0, "hashed_password": 0},
            limit=500,
        )
    except Exception as exc:
        logger.warning("Failed to query active team leads for applicant %s: %s", applicant_id, exc)
        return app_depts, [], []

    approvals: List[Dict[str, Any]] = []
    seen_lead_ids: Set[str] = set()

    for lead in leads:
        if not isinstance(lead, dict):
            continue
        if lead.get("is_active") is False:
            continue
        if normalize_role(lead.get("role")) != "team_lead":
            continue
        lead_id = str(lead.get("id") or lead.get("_id") or "")
        if not lead_id or lead_id == applicant_id or lead_id in seen_lead_ids:
            continue

        lead_depts = extract_canonical_departments(lead)
        lead_dept_keys = {d.lower() for d in lead_depts}
        overlap = [d for d in app_depts if d.lower() in lead_dept_keys]
        if not overlap:
            continue

        seen_lead_ids.add(lead_id)
        approvals.append(
            {
                "lead_id": lead_id,
                "lead_name": lead.get("full_name") or lead.get("name") or "Team Lead",
                "departments": overlap,
                "status": "pending",
                "decided_at": None,
                "comments": None,
            }
        )

    approvals.sort(key=lambda item: (str(item["lead_name"]).lower(), str(item["lead_id"])))
    required_lead_ids = [item["lead_id"] for item in approvals]
    return app_depts, required_lead_ids, approvals


async def build_initial_approval_fields(
    applicant_user: Mapping[str, Any],
    leave_type: Any,
    db=None,
) -> Dict[str, Any]:
    """Build server-authoritative stage fields when a new leave/attendance request is created."""
    app_depts = extract_canonical_departments(applicant_user)
    if is_leave_family_type(leave_type) and normalize_role(applicant_user.get("role")) == "team_member":
        resolved_depts, required_lead_ids, lead_approvals = await resolve_required_leads_for_applicant(
            applicant_user, db=db
        )
        if required_lead_ids:
            return {
                "approval_stage": STAGE_TEAM_LEAD,
                "applicant_departments": resolved_depts,
                "required_lead_ids": required_lead_ids,
                "approved_lead_ids": [],
                "lead_approvals": lead_approvals,
                "lead_approval_completed_at": None,
                "rejected_at_stage": None,
            }
        app_depts = resolved_depts or app_depts

    return {
        "approval_stage": STAGE_HR,
        "applicant_departments": app_depts,
        "required_lead_ids": [],
        "approved_lead_ids": [],
        "lead_approvals": [],
        "lead_approval_completed_at": None,
        "rejected_at_stage": None,
    }


def _schedule_push(coro) -> None:
    try:
        asyncio.create_task(coro)
    except RuntimeError:
        pass


def _format_type_and_date(req_doc: Mapping[str, Any]) -> Tuple[str, str]:
    lt = str(req_doc.get("leave_type") or req_doc.get("request_type") or "leave").strip().lower()
    type_map = {
        "sick": "Sick Leave",
        "casual": "Casual Leave",
        "annual": "Annual Leave",
        "unpaid": "Unpaid Leave",
        "wfh": "WFH",
        "short_leave": "Short Leave",
        "missed_punch_regularization": "Punch Correction",
        "regularization": "Punch Correction",
        "overtime": "Overtime",
        "shift_change": "Shift Change",
    }
    type_lbl = type_map.get(lt, lt.replace("_", " ").title())
    start_d = str(req_doc.get("start_date") or req_doc.get("regularization_date") or "")
    end_d = str(req_doc.get("end_date") or start_d)
    date_lbl = start_d if (not end_d or end_d == start_d) else f"{start_d} to {end_d}"
    return type_lbl, date_lbl


async def dispatch_submission_notifications(
    req_doc: Mapping[str, Any],
    applicant_user: Mapping[str, Any],
) -> None:
    """Route initial submission notifications strictly to Team Leads (if gated) or HR/Ops (otherwise)."""
    user_id = str(req_doc.get("user_id") or applicant_user.get("id") or "")
    user_name = str(req_doc.get("user_name") or applicant_user.get("full_name") or applicant_user.get("name") or "User")
    user_role = str(req_doc.get("user_role") or applicant_user.get("role") or "team_member")
    type_lbl, date_lbl = _format_type_and_date(req_doc)
    stage = get_approval_stage(req_doc)

    if stage == STAGE_TEAM_LEAD:
        lead_ids = [
            str(uid)
            for uid in (req_doc.get("required_lead_ids") or [])
            if uid and str(uid) != user_id
        ]
        if not lead_ids:
            return
        dept_str = ", ".join(req_doc.get("applicant_departments") or []) or str(req_doc.get("department") or "")
        dept_suffix = f" ({dept_str})" if dept_str else ""
        _schedule_push(
            push_service.dispatch_to_users(
                user_ids=lead_ids,
                title=f"Team Leave Approval Needed: {type_lbl}",
                body=f"{user_name}{dept_suffix} requested {type_lbl.lower()} for {date_lbl}. Your approval is required before it goes to HR.",
                kind="leave_lead_requested",
                sender_id=user_id,
                sender_name=user_name,
                sender_role=user_role,
                data={"request_id": req_doc.get("id"), "stage": STAGE_TEAM_LEAD},
            )
        )
        return

    # Direct-to-HR route (Team Lead applicant, non-leave-family type, or member with 0 active leads)
    hr_ops_ids = await push_service.get_hr_and_ops_user_ids()
    notify_ids = [uid for uid in hr_ops_ids if uid != user_id]
    if not notify_ids:
        return
    lt = str(req_doc.get("leave_type") or "").strip().lower()
    if lt == LeaveType.SHIFT_CHANGE.value:
        prefix = "[Needs approval before check-in] " if req_doc.get("same_day") else ""
        title = f"{prefix}Shift change request · {user_name} · {date_lbl}"
    else:
        title = f"New {type_lbl} Request 📥"
    _schedule_push(
        push_service.dispatch_to_users(
            user_ids=notify_ids,
            title=title,
            body=f"{user_name} submitted a {type_lbl.lower()} request for {date_lbl}.",
            kind="leave_submitted",
            sender_id=user_id,
            sender_name=user_name,
            sender_role=user_role,
            data={"request_id": req_doc.get("id"), "stage": STAGE_HR},
        )
    )


async def process_team_lead_review(
    request_id: str,
    existing: Mapping[str, Any],
    reviewer_user: Mapping[str, Any],
    new_status: LeaveStatus,
    review_comments: Optional[str] = None,
    rejection_reason: Optional[str] = None,
    db=None,
) -> Dict[str, Any]:
    """Atomically apply a Team Lead's approve or reject decision.

    - Approve: records this lead's approval atomically without finalizing `status` or syncing
      attendance. If all required leads have approved, atomically promotes `approval_stage`
      from `"team_lead"` to `"hr"` and notifies HR/Operations exactly once.
    - Reject: immediately rejects the entire request (`status="rejected"`,
      `approval_stage="completed"`, `rejected_at_stage="team_lead"`) and notifies applicant.
    """
    if db is None:
        db = get_database()
    if db is None:
        raise HTTPException(status_code=500, detail="Database unavailable")

    reviewer_id = str(reviewer_user.get("id") or reviewer_user.get("_id") or "")
    reviewer_name = str(reviewer_user.get("full_name") or reviewer_user.get("name") or "Team Lead")
    now_iso = datetime.now(timezone.utc).isoformat()
    prev_status = str(existing.get("status") or LeaveStatus.PENDING.value).lower()
    type_lbl, date_lbl = _format_type_and_date(existing)
    applicant_id = str(existing.get("user_id") or "")
    applicant_name = str(existing.get("user_name") or "Employee")

    if new_status == LeaveStatus.NEEDS_INFO:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Team Leads can only approve or reject leave requests (cannot request info).",
        )
    if new_status not in (LeaveStatus.APPROVED, LeaveStatus.REJECTED):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Team Leads may only set decision to 'approved' or 'rejected'.",
        )

    if new_status == LeaveStatus.REJECTED:
        reason_text = (rejection_reason or review_comments or "").strip()
        if not reason_text:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Rejection reason is required when declining a leave request.",
            )

        history_entry = {
            "from_status": prev_status,
            "to_status": LeaveStatus.REJECTED.value,
            "stage": STAGE_TEAM_LEAD,
            "changed_by_id": reviewer_id,
            "changed_by_name": reviewer_name,
            "changed_by_role": "team_lead",
            "changed_at": now_iso,
            "reason": reason_text,
        }

        updated = await db.leave_requests.find_one_and_update(
            {
                "id": request_id,
                "approval_stage": STAGE_TEAM_LEAD,
                "status": {"$in": [LeaveStatus.PENDING.value, LeaveStatus.APPEALED.value]},
                "required_lead_ids": reviewer_id,
            },
            {
                "$set": {
                    "status": LeaveStatus.REJECTED.value,
                    "approval_stage": STAGE_COMPLETED,
                    "rejected_at_stage": STAGE_TEAM_LEAD,
                    "reviewer_id": reviewer_id,
                    "reviewed_by_id": reviewer_id,
                    "reviewer_name": reviewer_name,
                    "reviewed_by_name": reviewer_name,
                    "reviewed_at": now_iso,
                    "rejection_reason": reason_text,
                    "updated_at": now_iso,
                    "lead_approvals.$[lead].status": "rejected",
                    "lead_approvals.$[lead].decided_at": now_iso,
                    "lead_approvals.$[lead].comments": reason_text,
                },
                "$push": {"status_history": history_entry},
            },
            array_filters=[{"lead.lead_id": reviewer_id}],
            projection={"_id": 0},
            return_document=True,
        )
        if not updated:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="This request has already been processed or finalized.",
            )

        if applicant_id:
            try:
                _schedule_push(
                    push_service.dispatch_to_users(
                        user_ids=[applicant_id],
                        title=f"{type_lbl} Rejected by Team Lead ❌",
                        body=f"Your {type_lbl.lower()} request for {date_lbl} was rejected by {reviewer_name}. Reason: {reason_text}",
                        kind="leave_rejected",
                        sender_id=reviewer_id,
                        sender_name=reviewer_name,
                        sender_role="team_lead",
                        data={"request_id": request_id, "stage": STAGE_TEAM_LEAD},
                    )
                )
            except Exception as exc:
                logger.warning("Failed to dispatch team lead rejection notification for %s: %s", request_id, exc)

        return updated

    # ── Team Lead APPROVAL ───────────────────────────────────────────────
    comment_text = (review_comments or "").strip() or None
    history_entry = {
        "from_status": prev_status,
        "to_status": "lead_approved",
        "stage": STAGE_TEAM_LEAD,
        "changed_by_id": reviewer_id,
        "changed_by_name": reviewer_name,
        "changed_by_role": "team_lead",
        "changed_at": now_iso,
        "reason": comment_text or f"Approved by Team Lead {reviewer_name}",
    }

    updated = await db.leave_requests.find_one_and_update(
        {
            "id": request_id,
            "approval_stage": STAGE_TEAM_LEAD,
            "status": {"$in": [LeaveStatus.PENDING.value, LeaveStatus.APPEALED.value]},
            "required_lead_ids": reviewer_id,
            "approved_lead_ids": {"$ne": reviewer_id},
        },
        {
            "$addToSet": {"approved_lead_ids": reviewer_id},
            "$set": {
                "updated_at": now_iso,
                "lead_approvals.$[lead].status": "approved",
                "lead_approvals.$[lead].decided_at": now_iso,
                "lead_approvals.$[lead].comments": comment_text,
            },
            "$push": {"status_history": history_entry},
        },
        array_filters=[{"lead.lead_id": reviewer_id}],
        projection={"_id": 0},
        return_document=True,
    )
    if not updated:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="You have already approved this request or it has already been finalized.",
        )

    req_ids = [str(x) for x in (updated.get("required_lead_ids") or []) if x]
    app_ids = {str(x) for x in (updated.get("approved_lead_ids") or []) if x}
    all_leads_approved = bool(req_ids) and set(req_ids).issubset(app_ids)

    if all_leads_approved:
        promoted = await db.leave_requests.find_one_and_update(
            {
                "id": request_id,
                "approval_stage": STAGE_TEAM_LEAD,
                "status": {"$in": [LeaveStatus.PENDING.value, LeaveStatus.APPEALED.value]},
            },
            {
                "$set": {
                    "approval_stage": STAGE_HR,
                    "status": LeaveStatus.PENDING.value,
                    "lead_approval_completed_at": now_iso,
                    "updated_at": now_iso,
                },
                "$push": {
                    "status_history": {
                        "from_status": prev_status,
                        "to_status": "forwarded_to_hr",
                        "stage": STAGE_HR,
                        "changed_by_id": reviewer_id,
                        "changed_by_name": reviewer_name,
                        "changed_by_role": "team_lead",
                        "changed_at": now_iso,
                        "reason": f"Approved by all {len(req_ids)} Team Lead(s) — forwarded to HR for final approval.",
                    }
                },
            },
            projection={"_id": 0},
            return_document=True,
        )
        if promoted:
            updated = promoted
            # Notify HR & Operations NOW (exactly once, guarded by atomic promotion)
            try:
                hr_ops_ids = await push_service.get_hr_and_ops_user_ids()
                notify_hr_ids = [uid for uid in hr_ops_ids if uid != applicant_id]
                if notify_hr_ids:
                    _schedule_push(
                        push_service.dispatch_to_users(
                            user_ids=notify_hr_ids,
                            title=f"New {type_lbl} Request (Lead Approved) 📥",
                            body=f"{applicant_name}'s {type_lbl.lower()} request for {date_lbl} was approved by all Team Leads and is ready for HR review.",
                            kind="leave_submitted",
                            sender_id=applicant_id,
                            sender_name=applicant_name,
                            sender_role=existing.get("user_role") or "team_member",
                            data={"request_id": request_id, "stage": STAGE_HR},
                        )
                    )
            except Exception as exc:
                logger.warning("Failed to dispatch HR notification after lead approvals for %s: %s", request_id, exc)

            if applicant_id:
                try:
                    _schedule_push(
                        push_service.dispatch_to_users(
                            user_ids=[applicant_id],
                            title=f"{type_lbl} Forwarded to HR ✅",
                            body=f"All Team Leads approved your {type_lbl.lower()} request for {date_lbl}. It is now awaiting HR approval.",
                            kind="leave_lead_approved",
                            sender_id=reviewer_id,
                            sender_name=reviewer_name,
                            sender_role="team_lead",
                            data={"request_id": request_id, "stage": STAGE_HR},
                        )
                    )
                except Exception as exc:
                    logger.warning("Failed to dispatch applicant promotion notification for %s: %s", request_id, exc)
    else:
        remaining = len(set(req_ids) - app_ids)
        if applicant_id:
            try:
                _schedule_push(
                    push_service.dispatch_to_users(
                        user_ids=[applicant_id],
                        title=f"Team Lead Approved {type_lbl} ({len(app_ids)}/{len(req_ids)})",
                        body=f"{reviewer_name} approved your {type_lbl.lower()} request for {date_lbl}. Waiting on {remaining} more Team Lead(s).",
                        kind="leave_lead_approved",
                        sender_id=reviewer_id,
                        sender_name=reviewer_name,
                        sender_role="team_lead",
                        data={"request_id": request_id, "stage": STAGE_TEAM_LEAD},
                    )
                )
            except Exception as exc:
                logger.warning("Failed to dispatch lead progress notification for %s: %s", request_id, exc)

    return updated


async def notify_team_leads_on_appeal(
    existing: Mapping[str, Any],
    applicant_user: Mapping[str, Any],
    appeal_reason: str,
) -> None:
    """Notify required Team Leads who have not yet approved when a Team-Lead-rejected request is appealed."""
    applicant_id = str(existing.get("user_id") or applicant_user.get("id") or "")
    applicant_name = str(applicant_user.get("full_name") or applicant_user.get("name") or "Employee")
    approved_set = {str(x) for x in (existing.get("approved_lead_ids") or []) if x}
    pending_lead_ids = [
        str(uid)
        for uid in (existing.get("required_lead_ids") or [])
        if uid and str(uid) != applicant_id and str(uid) not in approved_set
    ]
    if not pending_lead_ids:
        pending_lead_ids = [
            str(uid)
            for uid in (existing.get("required_lead_ids") or [])
            if uid and str(uid) != applicant_id
        ]
    if not pending_lead_ids:
        return
    type_lbl, date_lbl = _format_type_and_date(existing)
    await push_service.dispatch_to_users(
        user_ids=pending_lead_ids,
        title=f"{type_lbl} Appeal Submitted ⚖️",
        body=f"{applicant_name} appealed the Team Lead decision on their {type_lbl.lower()} request for {date_lbl}: {appeal_reason}",
        kind="leave_appealed",
        sender_id=applicant_id,
        sender_name=applicant_name,
        sender_role=applicant_user.get("role"),
        data={"request_id": existing.get("id"), "stage": STAGE_TEAM_LEAD},
    )
