"""
Who may approve, reject, clarify, edit, or delete leave / WFH / punch-correction / overtime requests.

HR: anyone except their own (including Operations). HR's own requests go to Admin.
Operations: team members and team leads only (not own, not HR, not Admin).
Admin: everyone except their own row.
Nobody reviews their own request.
Delete: the applicant (pending only) or Admin (pending only).
"""
from typing import Any, Mapping, Optional

from fastapi import HTTPException, status

from app.models.attendance import LeaveStatus
from app.services.attendance_permissions import (
    HR_REVIEWABLE,
    OPS_REVIEWABLE,
    SELF_REQUEST_MESSAGE,
    actor_id,
    can_review_request,
    is_request_review_allowed,
    normalize_role,
)

ADMIN_REVIEWABLE = HR_REVIEWABLE

REVIEWABLE_BY_ROLE = {
    "hr": HR_REVIEWABLE,
    "operations": OPS_REVIEWABLE,
    "admin": ADMIN_REVIEWABLE,
}


def can_review_leave_request(
    reviewer: Mapping[str, Any],
    applicant_id: Optional[str],
    applicant_role: Optional[str],
) -> bool:
    return is_request_review_allowed(
        reviewer,
        {"id": applicant_id, "role": applicant_role},
    )


def can_delete_leave_request(
    actor: Mapping[str, Any],
    applicant_id: Optional[str],
    request_status: Optional[str] = None,
    allow_scoped_hide: bool = False,
) -> bool:
    actor_role = normalize_role(actor.get("role"))
    st = str(request_status or "").strip().lower()
    is_in_flight = st in ("pending", "appealed", "needs_info", "")

    if is_in_flight:
        if actor_role == "admin":
            return True
        return bool(actor_id(actor) and applicant_id and actor_id(actor) == str(applicant_id))

    if allow_scoped_hide:
        if actor_role in ("admin", "hr", "operations"):
            return True
        return bool(actor_id(actor) and applicant_id and actor_id(actor) == str(applicant_id))

    return False


def assert_can_review_leave_request(
    reviewer: Mapping[str, Any],
    applicant_id: Optional[str],
    applicant_role: Optional[str],
) -> None:
    can_review_request(reviewer, {"id": applicant_id, "role": applicant_role})


def can_edit_leave_status(
    actor: Mapping[str, Any],
    applicant_id: Optional[str],
    applicant_role: Optional[str],
) -> bool:
    """Same scope as request review: nobody edits their own; HR can edit anyone except self."""
    return can_review_leave_request(actor, applicant_id, applicant_role)


def assert_can_edit_leave_status(
    actor: Mapping[str, Any],
    applicant_id: Optional[str],
    applicant_role: Optional[str],
) -> None:
    can_review_request(actor, {"id": applicant_id, "role": applicant_role})


def assert_can_delete_leave_request(
    actor: Mapping[str, Any],
    applicant_id: Optional[str],
    request_status: Optional[str] = None,
    allow_scoped_hide: bool = False,
) -> None:
    st = str(request_status or "").strip().lower()
    is_in_flight = st in ("pending", "appealed", "needs_info", "")

    if not is_in_flight and not allow_scoped_hide:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only pending requests can be deleted.",
        )
    if not can_delete_leave_request(actor, applicant_id, request_status, allow_scoped_hide=allow_scoped_hide):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You do not have permission to delete this request.",
        )


# Aliases for backward/forward compatibility
can_review_leave = can_review_leave_request
assert_can_review_leave = assert_can_review_leave_request


def can_review_leave_request_doc(
    reviewer: Mapping[str, Any],
    request_doc: Mapping[str, Any],
    requested_status: Optional[Any] = None,
    applicant_role: Optional[str] = None,
) -> bool:
    """Stage-aware check for whether `reviewer` may act on `request_doc` right now."""
    try:
        assert_can_review_leave_request_doc(
            reviewer,
            request_doc,
            requested_status=requested_status,
            applicant_role=applicant_role,
        )
        return True
    except HTTPException:
        return False


def assert_can_review_leave_request_doc(
    reviewer: Mapping[str, Any],
    request_doc: Mapping[str, Any],
    requested_status: Optional[Any] = None,
    applicant_role: Optional[str] = None,
) -> None:
    """Enforce role + approval_stage rules with zero bypass paths.

    - Nobody reviews their own request.
    - Team Leads may only Approve or Reject requests in `approval_stage == 'team_lead'`
      where they are in `required_lead_ids`, have not already approved, and the request
      is still `pending` or `appealed`. Team Leads CANNOT request `needs_info`.
    - HR, Operations, and Admin CANNOT review or override a request still in
      `approval_stage == 'team_lead'` or rejected at the Team Lead stage.
    """
    from app.services.leave_lead_workflow import (
        STAGE_TEAM_LEAD,
        get_approval_stage,
        was_rejected_by_team_lead,
    )

    aid = actor_id(reviewer)
    uid = str(request_doc.get("user_id") or "")
    if aid and uid and aid == uid:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=SELF_REQUEST_MESSAGE)

    role = normalize_role(reviewer.get("role"))
    stage = get_approval_stage(request_doc)
    req_status = str(request_doc.get("status") or LeaveStatus.PENDING.value).strip().lower()
    req_action = (
        requested_status.value
        if isinstance(requested_status, LeaveStatus)
        else str(requested_status or "").strip().lower()
    )

    if role == "team_lead":
        if stage != STAGE_TEAM_LEAD:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="This request is no longer in the Team Lead approval stage.",
            )
        required_leads = [str(x) for x in (request_doc.get("required_lead_ids") or []) if x]
        if aid not in required_leads:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="You are not an assigned Team Lead for this leave request.",
            )
        if req_status not in (LeaveStatus.PENDING.value, LeaveStatus.APPEALED.value):
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="This request has already been finalized and cannot be reviewed.",
            )
        if req_action == LeaveStatus.NEEDS_INFO.value:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Team Leads can only approve or reject leave requests (cannot request info).",
            )
        if req_action and req_action not in (LeaveStatus.APPROVED.value, LeaveStatus.REJECTED.value):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Team Leads may only approve or reject requests.",
            )
        approved_leads = {str(x) for x in (request_doc.get("approved_lead_ids") or []) if x}
        if aid in approved_leads:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="You have already approved this request.",
            )
        return

    # HR, Operations, Admin path
    eff_applicant_role = applicant_role or request_doc.get("user_role")
    assert_can_review_leave_request(reviewer, uid, eff_applicant_role)

    if stage == STAGE_TEAM_LEAD:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This request is awaiting Team Lead approval and cannot be reviewed or overridden until all required Team Leads approve.",
        )
    if was_rejected_by_team_lead(request_doc):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This request was rejected by a Team Lead and did not advance to HR.",
        )


def assert_can_edit_leave_status_doc(
    actor: Mapping[str, Any],
    request_doc: Mapping[str, Any],
    applicant_role: Optional[str] = None,
) -> None:
    """Enforce that neither Admin nor HR/Ops can override a Team-Lead-gated or Team-Lead-rejected request."""
    from app.services.leave_lead_workflow import (
        STAGE_TEAM_LEAD,
        get_approval_stage,
        was_rejected_by_team_lead,
    )

    uid = str(request_doc.get("user_id") or "")
    eff_applicant_role = applicant_role or request_doc.get("user_role")
    assert_can_edit_leave_status(actor, uid, eff_applicant_role)

    if get_approval_stage(request_doc) == STAGE_TEAM_LEAD:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Cannot override a request awaiting Team Lead approval.",
        )
    if was_rejected_by_team_lead(request_doc):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Cannot override a request rejected at the Team Lead stage.",
        )


