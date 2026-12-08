"""
Attendance REST API Router.
Provides endpoints for Check-In, Check-Out, Today's Punch Status, Personal Timesheets,
HR Daily Attendance Matrix, Monthly Punctuality Command Center, and Security Settings.
"""
from typing import Optional, List, Dict, Any, Union
from datetime import datetime, timezone
from pydantic import BaseModel, Field
from fastapi import APIRouter, Depends, HTTPException, status, Request, Query
from fastapi.responses import StreamingResponse

from app.schemas.attendance import (
    CheckInRequest,
    CheckOutRequest,
    BreakActionRequest,
    AttendanceRecordResponse,
    TodayAttendanceResponse,
    DailyMatrixResponse,
    MonthlyPunctualityResponse,
    MonthlyTimesheetResponse,
    SecuritySettingsSchema,
    SecuritySettingsResponse,
    PublicSecuritySettingsSchema,
    OverrideAttendanceRequest,
    MissedPunchInquiryCreate,
    MissedPunchInquiryRespond,
    MissedPunchInquiryResponse,
)
from app.models.attendance import AttendanceStatus
from app.schemas.error import ErrorResponse
from app.core.security import (
    require_internal_user,
    require_hr_or_admin,
    require_management_role,
)
from app.core.limiter import limiter
from app.core.rate_limit_store import enforce_shared_rate_limit
from app.services.attendance_security import (
    is_loopback_ip,
    is_public_ip,
    trusted_proxy_client_ip,
)
from app.constants.office_location import get_built_in_office_ips
from app.services import attendance_service
from app.services.access import is_tracked

router = APIRouter(
    prefix="/attendance",
    tags=["Attendance & Timesheets"],
    responses={
        400: {"model": ErrorResponse, "description": "Bad Request"},
        401: {"model": ErrorResponse, "description": "Unauthorized"},
        403: {"model": ErrorResponse, "description": "Forbidden"},
        404: {"model": ErrorResponse, "description": "Not Found"},
        500: {"model": ErrorResponse, "description": "Internal Server Error"},
    }
)


from app.core.hot_cache import clear_matrix_cache

def _bust_matrix_cache(user: dict) -> None:
    clear_matrix_cache(user.get("company_id"))
    try:
        from app.services.leaderboard_service import invalidate_leaderboard_cache

        invalidate_leaderboard_cache(user.get("company_id"))
    except Exception:
        pass

class ManualAttendanceEntryRequest(BaseModel):
    user_id: str = Field(..., description="Target user ID")
    date: str = Field(..., description="Date in YYYY-MM-DD format")
    check_in: Optional[str] = Field(default=None, description="Check-in time (HH:MM)")
    check_out: Optional[str] = Field(default=None, description="Check-out time (HH:MM)")
    status: Optional[AttendanceStatus] = Field(default=None, description="Attendance status override")
    notes: Optional[str] = Field(default=None, description="Administrative override notes")


def extract_client_ip(request: Request, body_ip: Optional[str] = None) -> str:
    """
    Resolve the connecting client IP using one trusted reverse proxy (Render).

    Render documents X-Forwarded-For as: original client first, then proxies.
    trusted_proxy_client_ip uses the right-most public hop (the address the
    proxy appended), not the left-most spoofable hop.
    """
    socket_ip = request.client.host if request.client and request.client.host else None
    trusted = trusted_proxy_client_ip(socket_ip, request.headers.get("x-forwarded-for"))
    if trusted and is_public_ip(trusted):
        return trusted

    if is_loopback_ip(socket_ip) and body_ip and is_public_ip(str(body_ip).strip()):
        return str(body_ip).strip()

    if socket_ip:
        return socket_ip

    return "127.0.0.1"


def extract_detected_public_ip(request: Request, body_ip: Optional[str] = None) -> Optional[str]:
    socket_ip = request.client.host if request.client and request.client.host else None
    if not is_loopback_ip(socket_ip):
        return None
    header_ip = (request.headers.get("x-detected-public-ip") or "").strip()
    if header_ip and is_public_ip(header_ip):
        return header_ip
    if body_ip and is_public_ip(str(body_ip).strip()):
        return str(body_ip).strip()
    return None


@router.post("/check-in", response_model=AttendanceRecordResponse, status_code=status.HTTP_200_OK)
@limiter.limit("10/minute")
async def check_in(
    request: Request,
    check_in_req: CheckInRequest,
    current_user: dict = Depends(require_internal_user),
):
    """
    Punch In for the day.
    Enforces IP Whitelist (Tier 1) and GPS Geofencing (Tier 3), unless user has approved WFH.
    """
    if not is_tracked(current_user, "attendance"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Attendance is off for this account.",
        )
    await enforce_shared_rate_limit(f"punch:{current_user.get('id')}", 10, 60)
    client_ip = extract_client_ip(
        request,
        check_in_req.detected_public_ip or check_in_req.client_ip,
    )
    if not check_in_req.detected_public_ip:
        check_in_req.detected_public_ip = extract_detected_public_ip(
            request,
            check_in_req.client_ip,
        )
    result = await attendance_service.process_check_in(
        user=current_user,
        check_in_req=check_in_req,
        client_ip=client_ip,
    )
    _bust_matrix_cache(current_user)
    return result


@router.post("/check-out", response_model=AttendanceRecordResponse, status_code=status.HTTP_200_OK)
@limiter.limit("10/minute")
async def check_out(
    request: Request,
    check_out_req: CheckOutRequest,
    current_user: dict = Depends(require_internal_user),
):
    """
    Punch Out for the day.
    Same office Wi-Fi / GPS proof as check-in (WFH bypasses). Calculates hours, OT, undertime.
    """
    if not is_tracked(current_user, "attendance"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Attendance is off for this account.",
        )
    await enforce_shared_rate_limit(f"punch:{current_user.get('id')}", 10, 60)
    client_ip = extract_client_ip(
        request,
        check_out_req.detected_public_ip,
    )
    if not check_out_req.detected_public_ip:
        check_out_req.detected_public_ip = extract_detected_public_ip(
            request,
        )
    result = await attendance_service.process_check_out(
        user=current_user,
        check_out_req=check_out_req,
        client_ip=client_ip,
    )
    _bust_matrix_cache(current_user)
    return result


@router.post("/break", response_model=AttendanceRecordResponse, status_code=status.HTTP_200_OK)
async def toggle_break(
    break_req: BreakActionRequest,
    current_user: dict = Depends(require_internal_user),
):
    """Start or end a live break on today's open attendance record."""
    if not is_tracked(current_user, "attendance"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Attendance is off for this account.",
        )
    return await attendance_service.process_break_toggle(
        user=current_user,
        break_req=break_req,
    )


@router.get("/my-attendance")
async def get_my_attendance(
    request: Request,
    current_user: dict = Depends(require_internal_user),
):
    """Current user's punch status and shift for today."""
    if not is_tracked(current_user, "attendance"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Attendance is off for this account.",
        )
    client_ip = extract_client_ip(request)
    detected_public_ip = extract_detected_public_ip(request)
    return await attendance_service.get_today_status(
        user=current_user,
        client_ip=client_ip,
        detected_public_ip=detected_public_ip,
    )


@router.get("/today", response_model=TodayAttendanceResponse)
async def get_today_attendance(
    request: Request,
    current_user: dict = Depends(require_internal_user),
):
    """
    Returns today's punch status, active timer metrics, and assigned shift for the current user.
    """
    if not is_tracked(current_user, "attendance"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Attendance is off for this account.",
        )
    client_ip = extract_client_ip(request)
    detected_public_ip = extract_detected_public_ip(request)
    return await attendance_service.get_today_status(
        user=current_user,
        client_ip=client_ip,
        detected_public_ip=detected_public_ip,
    )


@router.get("/my-working-overrides", response_model=List[str])
async def get_my_working_overrides(
    current_user: dict = Depends(require_internal_user),
):
    """Returns list of ISO dates where the current user has an approved working-day override."""
    from app.database import get_database
    db = get_database()
    if db is None:
        return []
    assign = await db.user_shift_assignments.find_one({"user_id": current_user["id"]}, {"_id": 0})
    if not assign:
        return []
    working_dates = []
    for ov in (assign.get("date_overrides") or []):
        if ov.get("working_day") is True or ov.get("source") == "shift_change":
            if ov.get("date"):
                working_dates.append(ov["date"])
    return sorted(list(set(working_dates)))


class AttendanceConfigResponse(BaseModel):
    go_live_date: str
    test_start_date: str
    effective_start_date: str
    timezone: str = "Asia/Karachi"
    go_live_reached: bool


@router.get("/config", response_model=AttendanceConfigResponse)
async def get_attendance_config(
    current_user: dict = Depends(require_internal_user),
):
    """Go-live cutoff used by date pickers and the midnight purge."""
    from app.services.attendance_golive import (
        ATTENDANCE_GO_LIVE_DATE,
        ATTENDANCE_TEST_START_DATE,
        get_effective_start_date,
        is_go_live_reached,
        pkt_today_str,
    )
    today = pkt_today_str()
    return AttendanceConfigResponse(
        go_live_date=ATTENDANCE_GO_LIVE_DATE,
        test_start_date=ATTENDANCE_TEST_START_DATE,
        effective_start_date=get_effective_start_date(today),
        go_live_reached=is_go_live_reached(today),
    )


@router.get("/bootstrap")
async def get_attendance_bootstrap(
    current_user: dict = Depends(require_internal_user),
):
    """First-paint attendance data in one request; deeper tabs remain lazy."""
    from app.services.attendance_golive import (
        ATTENDANCE_GO_LIVE_DATE,
        ATTENDANCE_TEST_START_DATE,
        get_effective_start_date,
        is_go_live_reached,
        pkt_today_str,
    )

    today = pkt_today_str()
    now = datetime.now(timezone.utc)
    role = str(current_user.get("role") or "").lower()
    is_management = role in ("admin", "hr", "operations")

    config = {
        "go_live_date": ATTENDANCE_GO_LIVE_DATE,
        "test_start_date": ATTENDANCE_TEST_START_DATE,
        "effective_start_date": get_effective_start_date(today),
        "timezone": "Asia/Karachi",
        "go_live_reached": is_go_live_reached(today),
    }
    if is_management:
        return {
            "kind": "management",
            "matrix": None,
            "timesheet": None,
            "config": config,
            "kpis": None,
            "meta": {"company_id": current_user.get("company_id"), "date": today},
        }

    if not is_tracked(current_user, "attendance"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Attendance is off for this account.",
        )
    timesheet = await attendance_service.get_my_timesheet(
        user=current_user, year=now.year, month=now.month
    )
    return {
        "kind": "employee",
        "matrix": None,
        "timesheet": timesheet,
        "config": config,
        "meta": {"company_id": current_user.get("company_id"), "date": today},
    }


@router.get("/my-timesheet", response_model=MonthlyTimesheetResponse)
async def get_my_monthly_timesheet(
    year: Optional[int] = Query(default=None, description="Year (e.g. 2026)"),
    month: Optional[int] = Query(default=None, description="Month (1 - 12)"),
    current_user: dict = Depends(require_internal_user),
):
    """
    Returns the current user's monthly attendance logs and punctuality summary metrics.
    """
    if not is_tracked(current_user, "attendance"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Attendance is off for this account.",
        )
    now = datetime.now(timezone.utc)
    target_year = year or now.year
    target_month = month or now.month
    return await attendance_service.get_my_timesheet(
        user=current_user,
        year=target_year,
        month=target_month,
    )


@router.get("/timesheet/{user_id}", response_model=MonthlyTimesheetResponse)
async def get_employee_monthly_timesheet(
    user_id: str,
    year: Optional[int] = Query(default=None, description="Year (e.g. 2026)"),
    month: Optional[int] = Query(default=None, description="Month (1 - 12)"),
    current_user: dict = Depends(require_management_role),
):
    """
    Admin / HR / Operations view of an individual employee's monthly attendance timesheet.
    Employees cannot reach this route; they use /my-timesheet.
    """
    now = datetime.now(timezone.utc)
    target_year = year or now.year
    target_month = month or now.month
    return await attendance_service.get_timesheet_for_user_id(
        user_id=user_id,
        year=target_year,
        month=target_month,
    )


@router.get("/matrix", response_model=DailyMatrixResponse)
async def get_daily_attendance_matrix(
    date: Optional[str] = Query(default=None, description="Target date YYYY-MM-DD"),
    department: Optional[str] = Query(default=None, description="Filter by department"),
    current_user: dict = Depends(require_management_role),
):
    """
    Company-wide live attendance grid for a date (replicates physical register).
    """
    from app.core.hot_cache import get_cached_matrix, set_cached_matrix
    from app.services.attendance_golive import pkt_today_str

    date_str = date or pkt_today_str()
    company_id = current_user.get("company_id")
    cached = get_cached_matrix(company_id, date_str, department)
    if cached is not None:
        return cached
    payload = await attendance_service.get_daily_matrix(
        date_str=date_str,
        department=department,
    )
    set_cached_matrix(company_id, date_str, department, payload)
    return payload


@router.get("/monthly-summary", response_model=MonthlyPunctualityResponse)
async def get_monthly_punctuality_summary(
    year: Optional[int] = Query(default=None, description="Year (e.g. 2026)"),
    month: Optional[int] = Query(default=None, description="Month (1 - 12)"),
    department: Optional[str] = Query(default=None, description="Filter by department"),
    current_user: dict = Depends(require_management_role),
):
    """
    Company-wide Monthly Punctuality Summary aggregating:
    - Working days, Days Present, Leaves, Late Strikes, Short Leaves
    - Overtime, Undertime, Net Variance in HH:MM
    - Punctuality Score & Bonus Recommendation
    """
    now = datetime.now(timezone.utc)
    target_year = year or now.year
    target_month = month or now.month
    return await attendance_service.get_monthly_punctuality_summary(
        year=target_year,
        month=target_month,
        department=department,
    )


@router.get("/export")
@router.get("/export/excel")
@limiter.limit("5/minute")
async def export_attendance_excel(
    request: Request,
    year: Optional[int] = Query(default=None, description="Year (e.g. 2026)"),
    month: Optional[int] = Query(default=None, description="Month (1 - 12)"),
    department: Optional[str] = Query(default=None, description="Filter by department"),
    current_user: dict = Depends(require_management_role),
):
    """
    Exports company-wide attendance and monthly punctuality summary as a styled multi-tab Excel (.xlsx) workbook.
    - Tab 1: Company-wide Punctuality Summary.
    - Tabs 2 to N: Individual Employee Monthly Timesheets with color-coded styling.
    """
    now = datetime.now(timezone.utc)
    target_year = year or now.year
    target_month = month or now.month

    from app.services import attendance_excel

    excel_bytes = await attendance_excel.generate_multi_tab_attendance_workbook(
        year=target_year,
        month=target_month,
        department=department,
    )

    filename = f"Reamarc_Attendance_Summary_{target_year}_{target_month:02d}.xlsx"
    return StreamingResponse(
        excel_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={
            "Content-Disposition": f"attachment; filename={filename}",
            "Access-Control-Expose-Headers": "Content-Disposition",
        },
    )


def _user_is_management(current_user: dict) -> bool:
    role = str(current_user.get("role") or "").lower()
    return role in ("admin", "hr", "operations")


@router.get("/settings", response_model=Union[SecuritySettingsResponse, PublicSecuritySettingsSchema])
async def get_security_settings(
    current_user: dict = Depends(require_internal_user),
):
    """Employees receive geofence settings only; HR/Admin also receive office IP whitelist."""
    full = await attendance_service.get_security_settings()
    if not _user_is_management(current_user):
        safe_dict = full.model_dump()
        safe_dict["office_latitude"] = None
        safe_dict["office_longitude"] = None
        safe_dict["geofence_radius_meters"] = None
        return PublicSecuritySettingsSchema(**safe_dict)
    from app.core.integrations import current_company_id, is_reamarc_company
    locked = get_built_in_office_ips() if is_reamarc_company(current_company_id()) else []
    return SecuritySettingsResponse(
        **full.model_dump(),
        locked_office_ips=locked,
    )


@router.put("/settings", response_model=SecuritySettingsResponse)
async def update_security_settings(
    settings_in: SecuritySettingsSchema,
    current_user: dict = Depends(require_hr_or_admin),
):
    """Updates IP Whitelist and GPS Geofencing security settings (Admin/HR only)."""
    updated = await attendance_service.update_security_settings(settings_in)
    from app.core.integrations import current_company_id, is_reamarc_company
    locked = get_built_in_office_ips() if is_reamarc_company(current_company_id()) else []
    return SecuritySettingsResponse(
        **updated.model_dump(),
        locked_office_ips=locked,
    )


@router.post("/admin/manual-entry", response_model=AttendanceRecordResponse)
async def admin_manual_entry(
    entry_req: ManualAttendanceEntryRequest,
    current_user: dict = Depends(require_management_role),
):
    """HR / Admin manual attendance record creation or override."""
    result = await attendance_service.admin_manual_attendance_entry(
        user_id=entry_req.user_id,
        date_str=entry_req.date,
        check_in=entry_req.check_in,
        check_out=entry_req.check_out,
        status_override=entry_req.status,
        notes=entry_req.notes,
        admin_user=current_user,
    )
    _bust_matrix_cache(current_user)
    return result


@router.patch("/records/{record_id}/override", response_model=AttendanceRecordResponse)
async def override_attendance(
    record_id: str,
    override_payload: OverrideAttendanceRequest,
    current_user: dict = Depends(require_management_role),
):
    """HR / Admin attendance record override by record ID or employee ID."""
    result = await attendance_service.override_attendance_record(
        target_id=record_id,
        override_data=override_payload.model_dump(),
        admin_user=current_user,
    )
    _bust_matrix_cache(current_user)
    return result


# ==============================================================================
# Missed Punch Inquiries Endpoints
# ==============================================================================

@router.post("/missed-punch-inquiries", response_model=MissedPunchInquiryResponse)
async def create_missed_punch_inquiry(
    inquiry_in: MissedPunchInquiryCreate,
    current_user: dict = Depends(require_management_role),
):
    """HR / Admin creates an inquiry asking an employee for their missed checkout time."""
    return await attendance_service.create_missed_punch_inquiry(
        user_id=inquiry_in.user_id,
        date_str=inquiry_in.date,
        actor=current_user,
        note=inquiry_in.note,
    )


@router.get("/missed-punch-inquiries/pending", response_model=List[MissedPunchInquiryResponse])
async def get_my_pending_inquiries(
    current_user: dict = Depends(require_internal_user),
):
    """Retrieves active pending missed punch inquiries for the authenticated employee."""
    return await attendance_service.get_pending_inquiries_for_user(current_user["id"])


@router.get("/missed-punch-inquiries", response_model=List[MissedPunchInquiryResponse])
async def get_all_missed_punch_inquiries(
    user_id: Optional[str] = Query(None, description="Filter by employee user ID"),
    date: Optional[str] = Query(None, description="Filter by target date (YYYY-MM-DD)"),
    status: Optional[str] = Query(None, description="Filter by status (pending, resolved, cancelled)"),
    current_user: dict = Depends(require_management_role),
):
    """HR / Admin queries all missed punch inquiries across employees."""
    return await attendance_service.get_missed_punch_inquiries(
        user_id=user_id,
        date_str=date,
        status_filter=status,
    )


@router.post("/missed-punch-inquiries/{inquiry_id}/respond")
async def respond_to_missed_punch_inquiry(
    inquiry_id: str,
    payload: MissedPunchInquiryRespond,
    current_user: dict = Depends(require_internal_user),
):
    """Employee provides their checkout time and explanation to resolve a missed punch."""
    return await attendance_service.respond_to_missed_punch_inquiry(
        inquiry_id=inquiry_id,
        user_id=current_user["id"],
        check_out=payload.check_out,
        reason=payload.reason,
    )

