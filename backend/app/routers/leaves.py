"""
Leaves & Requests REST API Router.
Handles self-service requests (Full Leaves, Short Leaves, WFH, Regularization)
and HR / Lead approval workflow with Dynamic Synchronization.
"""
from typing import List, Optional
from fastapi import APIRouter, Depends, HTTPException, status, Query

from app.schemas.leave import (
    LeaveCreateRequest,
    LeaveReviewRequest,
    LeaveClarificationRequest,
    LeaveAppealRequest,
    LeaveStatusEditRequest,
    RegularizationUpdateRequest,
    LeaveResponse,
    LeaveBalanceResponse,
    LeaveBalanceUpdateRequest,
    ShiftChangePreviewResponse,
)
from app.schemas.error import ErrorResponse
from app.core.security import (
    get_current_user,
    require_internal_user,
    require_roles,
    require_hr_or_admin,
)
from app.services import attendance_service
from app.services import regularization_requests
from app.services.leave_permissions import can_review_leave_request

router = APIRouter(
    prefix="/leaves",
    tags=["Leaves, WFH & Regularization Requests"],
    responses={
        400: {"model": ErrorResponse, "description": "Bad Request"},
        401: {"model": ErrorResponse, "description": "Unauthorized"},
        403: {"model": ErrorResponse, "description": "Forbidden"},
        404: {"model": ErrorResponse, "description": "Not Found"},
        500: {"model": ErrorResponse, "description": "Internal Server Error"},
    }
)


@router.get("/shift-change/preview", response_model=ShiftChangePreviewResponse)
async def preview_shift_change(
    dates: str = Query(..., description="Comma-separated ISO dates"),
    shift_id: Optional[str] = Query(None),
    location: str = Query("office"),
    custom_start: Optional[str] = Query(None),
    custom_end: Optional[str] = Query(None),
    overnight: bool = Query(False),
    current_user: dict = Depends(require_internal_user),
):
    """
    Preview comparison, cutoff, and conflicts for shift change request dates.
    """
    date_list = [d.strip() for d in dates.split(",") if d.strip()]
    return await attendance_service.preview_shift_change(
        user=current_user,
        dates=date_list,
        shift_id=shift_id,
        location=location,
        custom_start=custom_start,
        custom_end=custom_end,
        overnight=overnight,
    )


@router.post("/requests", response_model=LeaveResponse, status_code=status.HTTP_201_CREATED)
async def submit_leave_or_wfh_request(
    request_in: LeaveCreateRequest,
    current_user: dict = Depends(require_internal_user),
):
    """
    Submit a new leave, WFH, short leave (1-3 hours), or missed punch regularization request.
    """
    await regularization_requests.assert_no_active_regularization_for_date(
        user_id=str(current_user.get("id") or ""),
        req=request_in,
    )
    return await attendance_service.submit_leave_request(
        user=current_user,
        req=request_in,
    )


@router.get("/requests", response_model=List[LeaveResponse])
async def get_all_or_user_requests(
    status: Optional[str] = Query(default=None, description="Filter by status (pending, approved, rejected, all)"),
    department: Optional[str] = Query(default=None, description="Filter requests by department"),
    scope: Optional[str] = Query(default=None, description="Optional scope: 'team' for Team Lead approvals inbox, 'mine' for personal requests"),
    current_user: dict = Depends(require_internal_user),
):
    """
    Get leave/WFH/regularization requests across all statuses.
    - Admin: sees all organization requests (including read-only Team Lead stage).
    - HR / Operations: sees organization requests that have reached HR stage (hidden while awaiting Team Leads).
    - Team Lead: with scope='team', returns team-member requests assigned to this lead; otherwise returns own requests.
    - Team Member: always returns own requests.
    """
    user_role = str(current_user.get("role") or "team_member").strip().lower()
    scope_norm = str(scope or "").strip().lower()
    if user_role in ["admin", "hr", "operations"] and scope_norm != "mine":
        return await attendance_service.get_all_leave_requests(
            status_filter=status,
            department=department,
            viewer_user=current_user,
        )
    if user_role in ("team_lead", "lead") and scope_norm == "team":
        return await attendance_service.get_team_lead_leave_requests(
            lead_user=current_user,
            status_filter=status,
            department=department,
        )
    return await attendance_service.get_all_leave_requests(
        status_filter=status,
        user_id=current_user.get("id"),
        viewer_user=current_user,
    )


@router.get("/my-requests", response_model=List[LeaveResponse])
async def get_my_leave_requests(
    status: Optional[str] = Query(default=None, description="Filter by status"),
    current_user: dict = Depends(require_internal_user),
):
    """
    Get all leave/WFH/regularization requests submitted by the current user across all statuses.
    """
    return await attendance_service.get_all_leave_requests(
        status_filter=status,
        user_id=current_user.get("id"),
        viewer_user=current_user,
    )


@router.get("/pending", response_model=List[LeaveResponse])
async def get_pending_requests(
    department: Optional[str] = Query(default=None, description="Filter pending requests by department"),
    current_user: dict = Depends(require_roles(["admin", "hr", "operations", "team_lead"])),
):
    """
    Get all pending leave requests for Admin, HR, Operations, and Team Lead review inboxes.
    - Team Lead: only requests awaiting THIS Team Lead's approval.
    - HR / Operations: only HR-stage requests they can review (requests awaiting Team Leads are hidden).
    - Admin: all pending/appealed requests (Team Lead stage items are visible read-only).
    """
    role = str(current_user.get("role") or "").strip().lower()
    if role in ("team_lead", "lead"):
        return await attendance_service.get_team_lead_leave_requests(
            lead_user=current_user,
            pending_only=True,
            department=department,
        )
    items = await attendance_service.get_pending_leave_requests(
        department=department,
        viewer_user=current_user,
    )
    if role in ("hr", "operations"):
        return [
            r
            for r in items
            if can_review_leave_request(
                current_user,
                getattr(r, "user_id", None),
                getattr(r, "user_role", None),
            )
        ]
    return items


@router.patch("/requests/{id}/status", response_model=LeaveResponse)
async def review_leave_request(
    id: str,
    review_in: LeaveReviewRequest,
    current_user: dict = Depends(require_roles(["admin", "hr", "operations", "team_lead"])),
):
    """
    Approve, reject, or request clarification on a request with audit comments and trigger DYNAMIC SYNCHRONIZATION:
    - Team Lead: approve or reject assigned team-member leave-family requests during `team_lead` stage (no `needs_info`).
    - HR / Operations / Admin: final review once request reaches `hr` stage (cannot override `team_lead` stage).
    """
    return await attendance_service.review_leave_request(
        request_id=id,
        reviewer_user=current_user,
        review_data=review_in,
    )


@router.post("/requests/{id}/clarify", response_model=LeaveResponse)
async def clarify_leave_request(
    id: str,
    clarify_in: LeaveClarificationRequest,
    current_user: dict = Depends(require_internal_user),
):
    """
    Applicant submits clarification in response to HR/Admin request,
    reopening the request back to 'pending'.
    """
    return await attendance_service.submit_leave_clarification(
        request_id=id,
        current_user=current_user,
        clarification_response=clarify_in.clarification_response,
    )


@router.post("/requests/{id}/appeal", response_model=LeaveResponse)
async def appeal_leave_request(
    id: str,
    appeal_in: LeaveAppealRequest,
    current_user: dict = Depends(require_internal_user),
):
    """
    Applicant submits a single-use appeal against a rejected request,
    setting status to 'appealed'.
    """
    return await attendance_service.submit_leave_appeal(
        request_id=id,
        current_user=current_user,
        appeal_reason=appeal_in.appeal_reason,
    )


@router.patch("/requests/{id}/regularization", response_model=LeaveResponse)
async def update_pending_regularization_request(
    id: str,
    payload: RegularizationUpdateRequest,
    current_user: dict = Depends(require_internal_user),
):
    """
    Applicant edits correction scope, times, or reason on an active
    (pending, needs_info, or appealed) punch correction request.
    """
    return await regularization_requests.update_pending_regularization_request(
        request_id=id,
        current_user=current_user,
        payload=payload,
    )


@router.post("/requests/{id}/edit-status", response_model=LeaveResponse)
async def edit_leave_request_status(
    id: str,
    edit_in: LeaveStatusEditRequest,
    current_user: dict = Depends(require_roles(["admin", "hr", "operations"])),
):
    """
    Modify/reverse an already approved or rejected request status with mandatory audit reason
    and dynamic timesheet recalculation.
    """
    return await attendance_service.edit_leave_request_status(
        request_id=id,
        reviewer_user=current_user,
        new_status=edit_in.new_status,
        reason=edit_in.reason,
    )


@router.delete("/requests/{id}", response_model=dict)
async def delete_leave_request(
    id: str,
    current_user: dict = Depends(require_internal_user),
):
    """
    Delete a pending request.
    Allowed if the current user is the applicant or an Admin.
    HR and Operations cannot delete someone else's request.
    """
    from app.database import get_database
    db = get_database()
    if db is None:
        raise HTTPException(status_code=500, detail="Database unavailable")
    existing = await db.leave_requests.find_one({"id": id})
    if not existing:
        raise HTTPException(status_code=404, detail="Leave request not found.")
    success = await attendance_service.delete_leave_request(
        request_id=id,
        current_user=current_user,
    )
    return {"success": success, "message": "Request deleted successfully"}


@router.get("/balances/me", response_model=LeaveBalanceResponse)
async def get_my_leave_balance(
    year: Optional[int] = Query(default=None),
    current_user: dict = Depends(require_internal_user),
):
    from app.services import leave_balance
    return await leave_balance.get_balance_for_user(current_user, year)


@router.get("/balances", response_model=List[LeaveBalanceResponse])
async def list_leave_balances(
    year: Optional[int] = Query(default=None),
    current_user: dict = Depends(require_hr_or_admin),
):
    from app.services import leave_balance
    return await leave_balance.list_balances(year)


@router.put("/balances/{user_id}", response_model=LeaveBalanceResponse)
async def update_leave_opening_balance(
    user_id: str,
    payload: LeaveBalanceUpdateRequest,
    current_user: dict = Depends(require_hr_or_admin),
):
    from app.services import leave_balance
    from app.services.attendance_permissions import can_change_attendance
    can_change_attendance(current_user, user_id)
    return await leave_balance.update_opening_balance(user_id, payload)

