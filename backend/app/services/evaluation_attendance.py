"""Read-only monthly attendance snapshot for evaluation summaries.

Does not import or modify attendance_service.
"""
from __future__ import annotations

from collections import defaultdict
from datetime import date
from typing import Any, Dict

from app.models.attendance import AttendanceStatus
from app.services.workdays import OffDayIndex, parse_iso_date

PRESENT_STATUSES = {
    AttendanceStatus.PRESENT.value,
    AttendanceStatus.LATE.value,
    AttendanceStatus.HALF_DAY.value,
    AttendanceStatus.WFH.value,
    AttendanceStatus.SHORT_LEAVE.value,
    "present",
    "late",
    "half_day",
    "wfh",
    "short_leave",
    "night_shift",
}

LEAVE_STATUSES = {
    AttendanceStatus.ON_LEAVE.value,
    AttendanceStatus.SICK_LEAVE.value,
    AttendanceStatus.CASUAL_LEAVE.value,
    AttendanceStatus.ANNUAL_LEAVE.value,
    AttendanceStatus.UNPAID_LEAVE.value,
    "on_leave",
    "sick_leave",
    "casual_leave",
    "annual_leave",
    "unpaid_leave",
}


def _workdays_in_month(year: int, month: int, index: OffDayIndex) -> int:
    start = date(year, month, 1)
    n = 0
    d = start
    while d.month == month:
        if index.is_workday(d):
            n += 1
        d = d.fromordinal(d.toordinal() + 1)
    return n


async def month_snapshots(db, user_ids: list, year: int, month: int, index: OffDayIndex) -> Dict[str, Dict[str, Any]]:
    out: Dict[str, Dict[str, Any]] = {
        uid: {
            "working_days": _workdays_in_month(year, month, index),
            "days_present": 0,
            "late_arrivals": 0,
            "leave_taken": 0,
        }
        for uid in user_ids
    }
    if db is None or not user_ids:
        return out
    start = f"{year:04d}-{month:02d}-01"
    if month == 12:
        end = f"{year + 1:04d}-01-01"
    else:
        end = f"{year:04d}-{month + 1:02d}-01"
    try:
        cursor = db.attendance_records.find(
            {"user_id": {"$in": list(user_ids)}, "date": {"$gte": start, "$lt": end}},
            {"_id": 0, "user_id": 1, "date": 1, "status": 1, "is_late": 1, "late": 1},
        )
        docs = await cursor.to_list(length=20000)
    except Exception:
        return out

    seen = defaultdict(set)
    for doc in docs:
        uid = str(doc.get("user_id") or "")
        if uid not in out:
            continue
        day = str(doc.get("date") or "")[:10]
        if day in seen[uid]:
            continue
        seen[uid].add(day)
        st = str(doc.get("status") or "").lower()
        if st in PRESENT_STATUSES:
            out[uid]["days_present"] += 1
        if st in LEAVE_STATUSES or st == AttendanceStatus.ON_LEAVE.value:
            out[uid]["leave_taken"] += 1
        if st == AttendanceStatus.LATE.value or doc.get("is_late") or doc.get("late"):
            out[uid]["late_arrivals"] += 1
    return out
