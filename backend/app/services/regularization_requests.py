"""
Single-active-request guard and in-flight edit service for punch regularization requests.
Kept separate from core attendance_service business logic for clean scope containment.
"""
from datetime import datetime, timezone
from typing import Any, Optional

from fastapi import HTTPException, status

from app.database import get_database
from app.models.attendance import LeaveStatus, LeaveType
from app.schemas.leave import LeaveCreateRequest, LeaveResponse, RegularizationUpdateRequest
from app.services.attendance_service import is_future_pkt_clock_time

IN_FLIGHT_STATUSES = [
    LeaveStatus.PENDING.value,
    LeaveStatus.NEEDS_INFO.value,
    LeaveStatus.APPEALED.value,
]

REGULARIZATION_TYPES = [
    LeaveType.MISSED_PUNCH_REGULARIZATION.value,
    "regularization",
]


def is_regularization_type(value: Any) -> bool:
    if isinstance(value, LeaveType):
        value = value.value
    return str(value or "").strip().lower() in REGULARIZATION_TYPES


def regularization_target_date(doc: dict) -> Optional[str]:
    return doc.get("regularization_date") or doc.get("start_date")


async def find_active_regularization_for_date(
    user_id: str,
    target_date: Optional[str],
    *,
    db: Any = None,
) -> Optional[dict]:
    """Return an active (pending, needs_info, or appealed) regularization request for user+date, if any."""
    if not user_id or not target_date:
        return None
    database = db if db is not None else get_database()
    if database is None:
        return None

    return await database.leave_requests.find_one(
        {
            "user_id": str(user_id),
            "status": {"$in": IN_FLIGHT_STATUSES},
            "$or": [
                {"leave_type": {"$in": REGULARIZATION_TYPES}},
                {"request_type": {"$in": REGULARIZATION_TYPES}},
            ],
            "$and": [
                {
                    "$or": [
                        {"regularization_date": target_date},
                        {"regularization_date": None, "start_date": target_date},
                        {"regularization_date": {"$exists": False}, "start_date": target_date},
                    ]
                }
            ],
        },
        {"_id": 0},
    )


async def assert_no_active_regularization_for_date(
    user_id: str,
    req: LeaveCreateRequest,
    *,
    db: Any = None,
) -> None:
    """Prevent duplicate active punch-correction requests for the same employee and date."""
    if not is_regularization_type(req.leave_type):
        return

    target_date = req.regularization_date or req.start_date
    if not target_date:
        return

    existing = await find_active_regularization_for_date(user_id, target_date, db=db)
    if existing:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"You already have an active punch correction request for {target_date}. "
                "Edit or cancel the existing request instead."
            ),
        )


async def update_pending_regularization_request(
    request_id: str,
    current_user: dict,
    payload: RegularizationUpdateRequest,
    *,
    db: Any = None,
) -> LeaveResponse:
    """Allow the applicant to update scope, times, or reason on an in-flight regularization request."""
    database = db if db is not None else get_database()
    if database is None:
        raise HTTPException(status_code=500, detail="Database unavailable")

    existing = await database.leave_requests.find_one({"id": request_id}, {"_id": 0})
    if not existing:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Request not found.")

    actor_id = str(current_user.get("id") or current_user.get("_id") or "")
    if not actor_id or str(existing.get("user_id") or "") != actor_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only the applicant can edit this correction request.",
        )

    if not (
        is_regularization_type(existing.get("leave_type"))
        or is_regularization_type(existing.get("request_type"))
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only punch correction requests can be edited here.",
        )

    current_status = str(existing.get("status") or "").strip().lower()
    if current_status not in IN_FLIGHT_STATUSES:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only pending, appealed, or clarification-pending requests can be edited.",
        )

    reg_date = regularization_target_date(existing)
    target = payload.correction_target
    if target in ("time_out", "both") and is_future_pkt_clock_time(reg_date, payload.regularization_check_out):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Time Out cannot be in the future. If you are still working, submit Time In Only so overtime is not lost.",
        )

    next_in = payload.regularization_check_in if target in ("time_in", "both") else None
    next_out = payload.regularization_check_out if target in ("time_out", "both") else None
    now_iso = datetime.now(timezone.utc).isoformat()

    update_fields = {
        "correction_target": target,
        "regularization_check_in": next_in,
        "regularization_punch_in": next_in,
        "regularization_check_out": next_out,
        "regularization_punch_out": next_out,
        "reason": payload.reason.strip(),
        "updated_at": now_iso,
    }

    await database.leave_requests.update_one({"id": request_id}, {"$set": update_fields})
    updated_doc = await database.leave_requests.find_one({"id": request_id}, {"_id": 0})
    if not updated_doc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Request not found.")

    return LeaveResponse(**updated_doc)
