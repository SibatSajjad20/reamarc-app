"""Monthly evaluation open/due window using company workdays."""
from __future__ import annotations

import calendar
from datetime import date, datetime, timedelta
from typing import Any, Dict, Optional
from zoneinfo import ZoneInfo

from app.services.workdays import OffDayIndex, load_off_day_index, parse_iso_date

PK_TZ = ZoneInfo("Asia/Karachi")


def last_day_of_month(year: int, month: int) -> date:
    return date(year, month, calendar.monthrange(year, month)[1])


def week_monday(d: date) -> date:
    return d - timedelta(days=d.weekday())


def last_week_span(year: int, month: int) -> tuple[date, date]:
    last = last_day_of_month(year, month)
    monday = week_monday(last)
    return monday, monday + timedelta(days=6)


def first_workday_on_or_after(start: date, end: date, index: OffDayIndex) -> Optional[date]:
    cur = start
    while cur <= end:
        if index.is_workday(cur):
            return cur
        cur += timedelta(days=1)
    return None


def last_workday_on_or_before(end: date, start: date, index: OffDayIndex) -> Optional[date]:
    cur = end
    while cur >= start:
        if index.is_workday(cur):
            return cur
        cur -= timedelta(days=1)
    return None


def compute_cycle_window(year: int, month: int, index: OffDayIndex) -> Dict[str, Any]:
    month_start = date(year, month, 1)
    month_end = last_day_of_month(year, month)
    week_start, _week_end = last_week_span(year, month)
    open_on = first_workday_on_or_after(week_start, month_end, index) or month_end
    due_on = last_workday_on_or_before(month_end, month_start, index) or month_end
    if due_on < open_on:
        due_on = open_on
    cycle_key = f"{year:04d}-{month:02d}"
    return {
        "cycle_key": cycle_key,
        "year": year,
        "month": month,
        "open_on": open_on.isoformat(),
        "due_on": due_on.isoformat(),
        "month_start": month_start.isoformat(),
        "month_end": month_end.isoformat(),
        "last_week_start": week_start.isoformat(),
    }


def is_date_in_window(today: date, open_on: date, due_on: date) -> bool:
    return open_on <= today <= due_on


def parse_cycle_key(cycle_key: Optional[str]) -> tuple[int, int]:
    raw = (cycle_key or "").strip()
    if len(raw) == 7 and raw[4] == "-":
        return int(raw[:4]), int(raw[5:7])
    raise ValueError("cycle_key must be YYYY-MM")


async def cycle_window_for(
    year: int,
    month: int,
    *,
    today: Optional[date] = None,
    index: Optional[OffDayIndex] = None,
) -> Dict[str, Any]:
    month_start = date(year, month, 1)
    month_end = last_day_of_month(year, month)
    week_start, week_end = last_week_span(year, month)
    span_start = min(month_start, week_start)
    span_end = max(month_end, week_end)
    off = index if index is not None else await load_off_day_index(span_start, span_end)
    window = compute_cycle_window(year, month, off)
    today_d = today or datetime.now(PK_TZ).date()
    open_on = parse_iso_date(window["open_on"])
    due_on = parse_iso_date(window["due_on"])
    window["is_open"] = bool(open_on and due_on and is_date_in_window(today_d, open_on, due_on))
    window["today"] = today_d.isoformat()
    return window


async def window_for_today(*, today: Optional[date] = None, cycle_key: Optional[str] = None) -> Dict[str, Any]:
    today_d = today or datetime.now(PK_TZ).date()
    if cycle_key:
        year, month = parse_cycle_key(cycle_key)
    else:
        year, month = today_d.year, today_d.month
    window = await cycle_window_for(year, month, today=today_d)
    # Local/dev stacks can fill outside the last-week window so HR can test the forms.
    try:
        from app.config import settings

        env = str(getattr(settings, "ENVIRONMENT", "") or "").strip().lower()
        if env in ("development", "dev", "test") and not getattr(settings, "IS_PRODUCTION", False):
            window["is_open"] = True
            window["dev_window_override"] = True
    except Exception:
        pass
    return window
