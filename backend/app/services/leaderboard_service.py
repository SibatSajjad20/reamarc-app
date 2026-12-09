"""
Leaderboard calculation service.

Ranks every eligible company member on the data already recorded for the period
(week, month, or custom range up to 93 days). People with no finished days stay
on the board at 0% so the list is complete and comparable.
"""
from __future__ import annotations

import time
from collections import OrderedDict
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any, Callable, Dict, List, Optional, Set, Tuple

from fastapi import HTTPException, status

from app.core.tenant import _company_id_clause, get_tenant_context, tenant_scope
from app.database import get_database
from app.schemas.leaderboard import (
    LeaderboardMetric,
    LeaderboardMyRank,
    LeaderboardMyStatus,
    LeaderboardNoActivityMember,
    LeaderboardNotEnoughDaysMember,
    LeaderboardPeriod,
    LeaderboardResponse,
    LeaderboardRow,
    LeaderboardSummary,
    LeaderboardTopDepartment,
)
from app.services.access import canonicalize_departments, effective_access, normalize_role
from app.services.attendance_calculator import derive_expected_work_minutes
from app.services.company_members import company_member_users
from app.services.log_compliance import (
    FULL_DAY_LEAVE_TYPES,
    PKT,
    attendance_is_full_leave,
    compute_time_at_work_hours,
    load_shift_lookup,
    shift_doc_for_user,
)
from app.services.permissions import normalize_dept
from app.services.relaxed_day import policies_from_events, policy_applies
from app.services.workdays import is_first_saturday, is_sunday, load_off_day_index, parse_iso_date

# Match Daily Log's exact tolerance constant (0.02h ~= 1.2m) and Log Variance OVER_LOGGED_MIN (30m = 0.5h).
LOG_GAP_MATCH_HOURS = 0.02
OVER_LOG_TOLERANCE_HOURS = 0.50
MAX_RANGE_DAYS = 93
CACHE_TTL_SECONDS = 300.0
CACHE_MAX_ENTRIES = 256

# Finished-day, grace, eligibility, and rounding constants.
MISSING_CHECKOUT_GRACE_WORKING_DAYS = 2
MIN_SETTLED_DAYS_WEEK = 1
MIN_SETTLED_DAYS_MONTH = 5
MIN_SETTLED_DAYS_CUSTOM_FLOOR = 2
CUSTOM_MIN_SETTLED_FRACTION_NUM = 2
CUSTOM_MIN_SETTLED_FRACTION_DEN = 5
PCT_DECIMALS = 1

DAY_STATE_SETTLED = "SETTLED"
DAY_STATE_PENDING = "PENDING"
DAY_STATE_IN_GRACE = "IN_GRACE"
DAY_STATE_MISSED_CHECKOUT = "MISSED_CHECKOUT"
DAY_STATE_ABSENT = "ABSENT"
DAY_STATE_SKIPPED = "SKIPPED"
_STREAK_SKIP_STATES = frozenset({DAY_STATE_SKIPPED, DAY_STATE_PENDING, DAY_STATE_IN_GRACE})

# Roles that see raw hours across ALL departments and can open every row.
# team_lead and team_member see period hours for themselves + their own department(s),
# and "—" for other departments. Day-by-day expand is narrower: a team member can
# open only their own row; a team lead can open their own row and people in their
# department(s).
FULL_RAW_HOURS_ROLES = frozenset({"admin", "hr", "operations"})

# Cache stores (monotonic_ts, shared_payload_dict) keyed by
# (company_id, period, from, to, dept_norm, today_iso). Ranking metric is applied at read time.
_CACHE: "OrderedDict[Tuple[str, str, str, str, str, str], Tuple[float, Dict[str, Any]]]" = OrderedDict()

SHORT_LEAVE_TYPES = frozenset({"short_leave", "short", "half_day", "half-day", "half_day_leave"})


def _round_pct(value: float) -> float:
    return round(float(value), PCT_DECIMALS)


def _hours_key(hours: float) -> int:
    return int(round(float(hours or 0.0) * 60))


def _tolerance_gap(logged: float, at_work: float) -> Tuple[float, float, float]:
    """Return (abs_gap_for_accuracy, over_hours, under_hours) using Daily Log bands."""
    raw = float(logged or 0.0) - float(at_work or 0.0)
    if -LOG_GAP_MATCH_HOURS <= raw <= OVER_LOG_TOLERANCE_HOURS:
        return 0.0, 0.0, 0.0
    if raw > 0:
        return abs(raw), raw, 0.0
    return abs(raw), 0.0, -raw


def _day_calendar_meta(off_idx: Any, d_date: date) -> Tuple[str, Optional[str]]:
    classify = getattr(off_idx, "classify", None)
    if callable(classify):
        classified = classify(d_date)
        kind = str(getattr(classified, "kind", "") or "workday")
        title = getattr(classified, "holiday_title", None)
        if not title and kind == "holiday":
            title = getattr(classified, "label", None)
        return kind, title
    if off_idx.is_workday(d_date):
        return "workday", None
    if is_sunday(d_date):
        return "sunday", None
    if is_first_saturday(d_date):
        return "first_saturday", None
    if d_date.weekday() == 5:
        return "saturday", None
    return "holiday", None


def _day_state_label(
    state: str,
    *,
    is_wfh: bool = False,
    is_short_leave: bool = False,
    on_leave: bool = False,
    calendar_kind: str = "workday",
    is_relaxed: bool = False,
    holiday_title: Optional[str] = None,
    is_pre_join: bool = False,
) -> str:
    kind = (calendar_kind or "workday").strip().lower()

    if is_pre_join:
        return "Before joining"

    if state in (DAY_STATE_MISSED_CHECKOUT, DAY_STATE_IN_GRACE):
        return "No checkout"

    if state == DAY_STATE_SKIPPED:
        if kind == "sunday":
            return "Sunday"
        if kind == "first_saturday":
            return "1st Saturday"
        if kind == "saturday":
            return "Saturday"
        if kind == "holiday":
            title = (holiday_title or "").strip()
            if title and title.lower() not in {"public holiday", "holiday", "working day"}:
                return title
            return "Holiday"
        if is_short_leave:
            return "Short leave"
        if on_leave:
            return "Leave"
        if is_relaxed:
            return "Relaxed day"
        return "Not counted"

    if is_short_leave:
        return "Short leave"
    if on_leave:
        return "Leave"
    if is_relaxed:
        return "Relaxed day"
    if is_wfh and state == DAY_STATE_SETTLED:
        return "WFH"
    if state == DAY_STATE_SETTLED:
        return "Finished day"
    if state == DAY_STATE_PENDING:
        return "In progress"
    if state == DAY_STATE_ABSENT:
        return "No punch"
    return state


@dataclass(frozen=True)
class DayLedgerEntry:
    day: date
    iso: str
    state: str
    expected_hours: float
    logged_hours: float
    at_work_hours: float
    scheduled: bool
    on_leave: bool
    missing_checkout: bool
    is_wfh: bool = False
    is_short_leave: bool = False
    calendar_kind: str = "workday"
    is_relaxed: bool = False
    holiday_title: Optional[str] = None
    is_pre_join: bool = False


def invalidate_leaderboard_cache(company_id: Optional[str] = None) -> None:
    if company_id is None:
        _CACHE.clear()
        return
    cid = str(company_id)
    for key in [k for k in _CACHE.keys() if k[0] == cid]:
        _CACHE.pop(key, None)


def _today_karachi() -> date:
    try:
        from zoneinfo import ZoneInfo

        return datetime.now(ZoneInfo("Asia/Karachi")).date()
    except Exception:
        return datetime.now(PKT).date()


def resolve_period_bounds(
    period: LeaderboardPeriod,
    from_date: Optional[str] = None,
    to_date: Optional[str] = None,
    *,
    today_override: Optional[date] = None,
) -> Tuple[date, date, date, date]:
    """Return (start_d, end_d, prev_start_d, prev_end_d) in Asia/Karachi."""
    today = today_override or _today_karachi()

    if period == "week":
        start_d = today - timedelta(days=today.weekday())
        end_d = today
    elif period == "month":
        start_d = today.replace(day=1)
        end_d = today
    elif period == "custom":
        if not from_date or not to_date:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Both 'from' and 'to' dates are required for custom range.",
            )
        try:
            start_d = datetime.strptime(from_date.strip(), "%Y-%m-%d").date()
            end_d = datetime.strptime(to_date.strip(), "%Y-%m-%d").date()
        except ValueError:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Dates must be in YYYY-MM-DD format.",
            )
        if start_d > end_d:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="'from' date cannot be after 'to' date.",
            )
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid period. Expected 'week', 'month', or 'custom'.",
        )

    span_days = (end_d - start_d).days + 1
    if span_days > MAX_RANGE_DAYS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Date range cannot exceed {MAX_RANGE_DAYS} days.",
        )

    if period == "week":
        prev_start_d = start_d - timedelta(days=7)
        prev_end_d = end_d - timedelta(days=7)
    elif period == "month":
        if start_d.month == 1:
            prev_month_start = start_d.replace(year=start_d.year - 1, month=12, day=1)
        else:
            prev_month_start = start_d.replace(month=start_d.month - 1, day=1)
        prev_month_end = start_d - timedelta(days=1)
        prev_start_d = prev_month_start
        try:
            prev_end_d = prev_month_start.replace(day=end_d.day)
        except ValueError:
            prev_end_d = prev_month_end
        if prev_end_d > prev_month_end:
            prev_end_d = prev_month_end
    else:
        prev_end_d = start_d - timedelta(days=1)
        prev_start_d = prev_end_d - timedelta(days=span_days - 1)
    return start_d, end_d, prev_start_d, prev_end_d


def _resolve_company_id(current_user: Dict[str, Any]) -> str:
    ctx = get_tenant_context()
    if ctx and ctx.company_id:
        return str(ctx.company_id)
    cid = current_user.get("company_id")
    if not cid and isinstance(current_user.get("company"), dict):
        cid = current_user["company"].get("id")
    if not cid:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Company context is required for the leaderboard.",
        )
    return str(cid)


def _company_matches_user(user: Dict[str, Any], company_id: str) -> bool:
    u_cid = user.get("company_id")
    if u_cid is None:
        return company_id == "company_reamarc"
    return str(u_cid) == company_id


_IGNORED_DEPT_VALUES = frozenset({"all", "unassigned", "general", "none", ""})


def _clean_dept_label(raw: Any) -> Optional[str]:
    if not raw:
        return None
    s = str(raw).strip()
    if s.lower() in _IGNORED_DEPT_VALUES:
        return None
    return s


def _user_department(user: Dict[str, Any]) -> str:
    packed = canonicalize_departments(
        departments=user.get("departments") if isinstance(user.get("departments"), list) else None,
        primary=user.get("primary_department"),
        department=user.get("department"),
    )
    primary = _clean_dept_label(packed.get("primary_department"))
    if primary:
        return primary
    for cand in (user.get("primary_department"), user.get("department")):
        cleaned = _clean_dept_label(cand)
        if cleaned:
            return cleaned
    for d in (user.get("departments") or []):
        cleaned = _clean_dept_label(d)
        if cleaned:
            return cleaned
    return "—"


def _user_matches_department(user: Dict[str, Any], dept_norm: str) -> bool:
    if not dept_norm:
        return True
    primary = _user_department(user)
    if normalize_dept(primary) == dept_norm:
        return True
    raw_dept = user.get("department")
    if raw_dept and normalize_dept(str(raw_dept)) == dept_norm:
        return True
    depts = user.get("departments") or []
    return any(normalize_dept(str(d)) == dept_norm for d in depts if d)


def _day_at_work_hours(rec: Optional[Dict[str, Any]], date_str: str) -> Tuple[float, bool]:
    """
    Compute settled net work hours for a single attendance record.
    Days with no checkout count 0 and return missing_checkout=True if checked in.
    """
    if not rec:
        return 0.0, False
    has_checkin = bool(rec.get("check_in") or rec.get("punch_in"))
    has_checkout = bool(rec.get("check_out") or rec.get("punch_out"))
    if not has_checkout:
        return 0.0, has_checkin

    stored_mins = rec.get("working_hours_minutes")
    if stored_mins is not None:
        try:
            mins = max(0, int(stored_mins))
            return round(mins / 60.0, 2), False
        except (TypeError, ValueError):
            pass

    hours = compute_time_at_work_hours(
        date_str=date_str,
        check_in=rec.get("check_in") or rec.get("punch_in"),
        check_out=rec.get("check_out") or rec.get("punch_out"),
        work_hours=float(rec.get("work_hours") or 0.0),
        has_checkin=has_checkin,
        has_checkout=True,
        is_wfh=bool(rec.get("is_wfh")),
        expected_hours=0.0,
        pending_overtime_minutes=0,
    )
    return round(max(0.0, float(hours or 0.0)), 2), False


def _rank_key(row: Dict[str, Any], metric: LeaderboardMetric) -> Tuple[Any, ...]:
    shift_pct = _round_pct(float(row.get("shift_completion_pct") or 0.0))
    acc_pct = _round_pct(float(row.get("accuracy_pct") or 0.0))
    settled = int(row.get("settled_days") or 0)
    streak = int(row.get("streak") or 0)
    if metric == "shift_completion":
        return (shift_pct, acc_pct, settled, streak)
    if metric == "accuracy":
        return (acc_pct, shift_pct, settled, streak)
    if metric == "time_at_work":
        return (_hours_key(float(row.get("time_at_work") or 0.0)), shift_pct, acc_pct, streak)
    return (_hours_key(float(row.get("logged_hours") or 0.0)), shift_pct, acc_pct, streak)


def _assign_ranks(rows: List[Dict[str, Any]], metric: LeaderboardMetric) -> List[Dict[str, Any]]:
    """Sort by rounded metric + tie-breakers descending, then name/id ascending; assign dense ranks."""
    ordered = sorted(
        rows,
        key=lambda r: (
            tuple(-x for x in _rank_key(r, metric)),
            str(r.get("name") or "").lower(),
            str(r.get("user_id") or ""),
        ),
    )
    last_key: Optional[Tuple[Any, ...]] = None
    current_rank = 0
    for row in ordered:
        key = _rank_key(row, metric)
        if last_key is None or key != last_key:
            current_rank += 1
            last_key = key
        row["rank"] = current_rank
    return ordered


def compute_min_settled_days(
    period: LeaderboardPeriod,
    start_d: date,
    end_d: date,
    today_d: date,
    off_idx: Any,
) -> Tuple[int, bool, int]:
    """Return (effective_min, provisional, elapsed_company_workdays) for [start_d, min(end_d, today_d - 1 day)]."""
    cap_end = min(end_d, today_d - timedelta(days=1))
    workdays = 0
    cur = start_d
    while cur <= cap_end:
        if off_idx.is_workday(cur):
            workdays += 1
        cur += timedelta(days=1)

    if period == "week":
        base_min = MIN_SETTLED_DAYS_WEEK
    elif period == "month":
        base_min = MIN_SETTLED_DAYS_MONTH
    else:
        ceil_frac = (
            CUSTOM_MIN_SETTLED_FRACTION_NUM * workdays + CUSTOM_MIN_SETTLED_FRACTION_DEN - 1
        ) // CUSTOM_MIN_SETTLED_FRACTION_DEN
        base_min = max(MIN_SETTLED_DAYS_CUSTOM_FLOOR, ceil_frac)

    effective_min = min(base_min, max(1, workdays))
    provisional = effective_min < base_min
    return effective_min, provisional, workdays


def build_day_ledger(
    *,
    member_ids: List[str],
    start_d: date,
    end_d: date,
    today_d: date,
    off_idx: Any,
    logged_by_day: Dict[Tuple[str, str], float],
    att_hours_by_day: Dict[Tuple[str, str], float],
    att_rec_by_day: Dict[Tuple[str, str], Dict[str, Any]],
    leave_dates_by_user: Dict[str, Set[str]],
    wfh_dates_by_user: Dict[str, Set[str]],
    assign_map: Dict[str, Dict[str, Any]],
    expected_minutes: Callable[[str, str], int],
    short_leave_dates_by_user: Optional[Dict[str, Set[str]]] = None,
    relaxed_policies: Optional[Dict[str, Any]] = None,
    joining_dates_by_user: Optional[Dict[str, date]] = None,
) -> Dict[str, Dict[date, DayLedgerEntry]]:
    """
    Pure day-ledger builder over [start_d .. min(end_d, today_d)] (days after today are never loaded).
    Classifies each (user, day) into SETTLED, PENDING, IN_GRACE, MISSED_CHECKOUT, ABSENT, or SKIPPED.
    """
    cap_end = min(end_d, today_d)
    if cap_end < start_d:
        return {uid: {} for uid in member_ids}

    # Precompute elapsed company working days in half-open (d, today_d] for every date d in [start_d, today_d].
    elapsed_after: Dict[date, int] = {}
    workdays_seen = 0
    cur_rev = today_d
    while cur_rev >= start_d:
        elapsed_after[cur_rev] = workdays_seen
        if off_idx.is_workday(cur_rev):
            workdays_seen += 1
        cur_rev -= timedelta(days=1)

    dates: List[date] = []
    cur = start_d
    while cur <= cap_end:
        dates.append(cur)
        cur += timedelta(days=1)

    ledger: Dict[str, Dict[date, DayLedgerEntry]] = {}
    for uid in member_ids:
        u_leaves = leave_dates_by_user.get(uid, set())
        u_wfh = wfh_dates_by_user.get(uid, set())
        u_short = (short_leave_dates_by_user or {}).get(uid, set())
        u_assign = assign_map.get(uid)
        joined_on = (joining_dates_by_user or {}).get(uid)
        u_days: Dict[date, DayLedgerEntry] = {}

        for d_date in dates:
            iso = d_date.isoformat()
            rec = att_rec_by_day.get((uid, iso))
            has_in = bool(rec and (rec.get("check_in") or rec.get("punch_in")))
            has_out = bool(rec and (rec.get("check_out") or rec.get("punch_out")))
            is_wfh = bool(rec and rec.get("is_wfh")) or (iso in u_wfh)
            is_pre_join = joined_on is not None and d_date < joined_on
            scheduled = (not is_pre_join) and (
                bool(off_idx.is_workday(d_date))
                or _has_personal_working_override(u_assign, iso)
            )
            on_leave = (iso in u_leaves) or attendance_is_full_leave(rec)
            is_short_leave = iso in u_short
            calendar_kind, holiday_title = _day_calendar_meta(off_idx, d_date)
            relaxed_policy = (relaxed_policies or {}).get(iso)
            is_relaxed = policy_applies(relaxed_policy, uid, is_wfh)

            if is_pre_join:
                u_days[d_date] = DayLedgerEntry(
                    day=d_date,
                    iso=iso,
                    state=DAY_STATE_SKIPPED,
                    expected_hours=0.0,
                    logged_hours=0.0,
                    at_work_hours=0.0,
                    scheduled=False,
                    on_leave=False,
                    missing_checkout=False,
                    calendar_kind=calendar_kind,
                    holiday_title=holiday_title,
                    is_pre_join=True,
                )
                continue

            if scheduled and not on_leave and not is_short_leave:
                e_mins = max(0, int(expected_minutes(uid, iso) or 0))
                e_hours = round(e_mins / 60.0, 2)
            else:
                e_hours = 0.0

            present = has_in or (is_wfh and scheduled)

            if d_date == today_d:
                if present and has_out:
                    state = DAY_STATE_SETTLED
                    l_hours = max(0.0, float(logged_by_day.get((uid, iso), 0.0)))
                    w_hours = max(0.0, float(att_hours_by_day.get((uid, iso), 0.0)))
                    if is_short_leave:
                        e_hours = w_hours
                    missing_co = False
                else:
                    state = DAY_STATE_PENDING
                    l_hours = 0.0
                    w_hours = 0.0
                    missing_co = False
            else:
                if present and (has_out or (is_wfh and not has_in)):
                    state = DAY_STATE_SETTLED
                    l_hours = max(0.0, float(logged_by_day.get((uid, iso), 0.0)))
                    if has_out:
                        w_hours = max(0.0, float(att_hours_by_day.get((uid, iso), 0.0)))
                    else:
                        # Unpunched WFH: do not invent a full shift. Rank on hours they actually logged.
                        w_hours = max(0.0, float(logged_by_day.get((uid, iso), 0.0)))
                    if is_short_leave:
                        e_hours = w_hours
                    missing_co = False
                elif has_in and not has_out:
                    elapsed = elapsed_after.get(d_date, 0)
                    if elapsed <= MISSING_CHECKOUT_GRACE_WORKING_DAYS:
                        state = DAY_STATE_IN_GRACE
                    else:
                        state = DAY_STATE_MISSED_CHECKOUT
                    l_hours = 0.0
                    w_hours = 0.0
                    missing_co = True
                elif e_hours > 0.0:
                    state = DAY_STATE_ABSENT
                    l_hours = 0.0
                    w_hours = 0.0
                    missing_co = False
                else:
                    state = DAY_STATE_SKIPPED
                    l_hours = 0.0
                    w_hours = 0.0
                    missing_co = False

            u_days[d_date] = DayLedgerEntry(
                day=d_date,
                iso=iso,
                state=state,
                expected_hours=e_hours,
                logged_hours=l_hours,
                at_work_hours=w_hours,
                scheduled=scheduled,
                on_leave=on_leave or is_short_leave,
                missing_checkout=missing_co,
                is_wfh=is_wfh,
                is_short_leave=is_short_leave,
                calendar_kind=calendar_kind,
                is_relaxed=is_relaxed,
                holiday_title=holiday_title,
                is_pre_join=is_pre_join,
            )

        ledger[uid] = u_days

    return ledger


def aggregate_period(
    user_ledger: Dict[date, DayLedgerEntry],
    period_start: date,
    period_end: date,
    today_d: date,
) -> Dict[str, Any]:
    """Compute per-period aggregates from a single user's day ledger."""
    cap_end = min(period_end, today_d)
    settled_days = 0
    counted_days = 0
    pending_days = 0
    missed_days = 0
    missing_checkout_days = 0

    expected_sum = 0.0
    capped_logged_sum = 0.0
    logged_sum = 0.0
    at_work_sum = 0.0
    abs_gap_sum = 0.0
    over_sum = 0.0
    under_sum = 0.0

    cur = period_start
    while cur <= cap_end:
        entry = user_ledger.get(cur)
        cur += timedelta(days=1)
        if entry is None:
            continue

        st = entry.state
        e_d = entry.expected_hours

        if st == DAY_STATE_SETTLED:
            l_d = entry.logged_hours
            w_d = entry.at_work_hours
            gap_abs, over_d, under_d = _tolerance_gap(l_d, w_d)
            if e_d > 0.0 or w_d > 0.0 or l_d > 0.0:
                logged_sum += l_d
                at_work_sum += w_d
                abs_gap_sum += gap_abs
                over_sum += over_d
                under_sum += under_d
            if e_d > 0.0:
                settled_days += 1
                counted_days += 1
                expected_sum += e_d
                capped_logged_sum += min(max(l_d, 0.0), e_d)
        elif st == DAY_STATE_PENDING:
            if e_d > 0.0:
                pending_days += 1
        elif st == DAY_STATE_IN_GRACE:
            pending_days += 1
            missing_checkout_days += 1
        elif st == DAY_STATE_MISSED_CHECKOUT:
            missing_checkout_days += 1
            if e_d > 0.0:
                counted_days += 1
                missed_days += 1
                expected_sum += e_d
        elif st == DAY_STATE_ABSENT:
            if e_d > 0.0:
                counted_days += 1
                missed_days += 1
                expected_sum += e_d

    shift_completion_pct = (
        _round_pct((capped_logged_sum / expected_sum) * 100.0) if expected_sum > 0.0 else 0.0
    )
    accuracy_pct = (
        _round_pct(max(0.0, 1.0 - (abs_gap_sum / at_work_sum)) * 100.0)
        if at_work_sum > 0.0
        else 0.0
    )

    return {
        "settled_days": settled_days,
        "counted_days": counted_days,
        "pending_days": pending_days,
        "missed_days": missed_days,
        "missing_checkout_days": missing_checkout_days,
        "expected_hours": round(expected_sum, 2),
        "logged_hours": round(logged_sum, 2),
        "time_at_work": round(at_work_sum, 2),
        "shift_completion_pct": shift_completion_pct,
        "accuracy_pct": accuracy_pct,
        "over_logged_hours": round(over_sum, 2),
        "under_logged_hours": round(under_sum, 2),
        "days": _period_day_breakdown(user_ledger, period_start, cap_end),
    }


def _period_day_breakdown(
    user_ledger: Dict[date, DayLedgerEntry],
    period_start: date,
    cap_end: date,
) -> List[Dict[str, Any]]:
    days: List[Dict[str, Any]] = []
    cur = period_start
    while cur <= cap_end:
        entry = user_ledger.get(cur)
        cur += timedelta(days=1)
        if entry is None:
            continue
        l_d = float(entry.logged_hours or 0.0)
        w_d = float(entry.at_work_hours or 0.0)
        e_d = float(entry.expected_hours or 0.0)
        gap_abs, _, _ = _tolerance_gap(l_d, w_d)
        counts_shift = entry.state in (
            DAY_STATE_SETTLED,
            DAY_STATE_MISSED_CHECKOUT,
            DAY_STATE_ABSENT,
        ) and e_d > 0.0
        counts_acc = entry.state == DAY_STATE_SETTLED and (w_d > 0.0 or l_d > 0.0)
        days.append(
            {
                "date": entry.iso,
                "state": entry.state,
                "label": _day_state_label(
                    entry.state,
                    is_wfh=entry.is_wfh,
                    is_short_leave=entry.is_short_leave,
                    on_leave=entry.on_leave,
                    calendar_kind=entry.calendar_kind,
                    is_relaxed=entry.is_relaxed,
                    holiday_title=entry.holiday_title,
                    is_pre_join=entry.is_pre_join,
                ),
                "scheduled": entry.scheduled,
                "on_leave": entry.on_leave,
                "expected_hours": round(e_d, 2),
                "logged_hours": round(l_d, 2),
                "at_work_hours": round(w_d, 2),
                "capped_logged_hours": round(min(max(l_d, 0.0), e_d), 2) if counts_shift else 0.0,
                "gap_hours": round(gap_abs, 2) if counts_acc else 0.0,
                "counts_toward_shift": counts_shift,
                "counts_toward_accuracy": counts_acc,
            }
        )
    return days


def _caller_department_norms(user: Dict[str, Any]) -> Set[str]:
    """Return normalized department keys belonging to the caller."""
    norms: Set[str] = set()
    primary = _user_department(user)
    if primary and primary != "—":
        norms.add(normalize_dept(primary))
    for cand in (user.get("primary_department"), user.get("department")):
        cleaned = _clean_dept_label(cand)
        if cleaned:
            norms.add(normalize_dept(cleaned))
    for d in (user.get("departments") or []):
        cleaned = _clean_dept_label(d)
        if cleaned:
            norms.add(normalize_dept(cleaned))
    norms.discard("")
    return norms


def _has_personal_working_override(
    assignment: Optional[Dict[str, Any]], date_str: str
) -> bool:
    """Match log_variance._has_personal_working_override for compare_ready parity."""
    if not assignment:
        return False
    for ov in assignment.get("date_overrides") or []:
        if isinstance(ov, dict) and str(ov.get("date") or "") == date_str:
            if (
                ov.get("working_day") is True
                or ov.get("source") == "shift_change"
                or ov.get("shift_id")
                or ov.get("is_working")
            ):
                return True
    return False


def _expand_leave_and_wfh_dates(
    leave_docs: List[Dict[str, Any]], start_iso: str, end_iso: str
) -> Tuple[Dict[str, Set[str]], Dict[str, Set[str]], Dict[str, Set[str]]]:
    full_leave_by_user: Dict[str, Set[str]] = {}
    wfh_by_user: Dict[str, Set[str]] = {}
    short_leave_by_user: Dict[str, Set[str]] = {}
    for doc in leave_docs:
        ltype = str(doc.get("leave_type") or "").strip().lower()
        is_full_leave = ltype in FULL_DAY_LEAVE_TYPES
        is_wfh = ltype == "wfh"
        is_short = ltype in SHORT_LEAVE_TYPES
        if not is_full_leave and not is_wfh and not is_short:
            continue
        uid = str(doc.get("user_id") or "")
        if not uid:
            continue
        s_raw = str(doc.get("start_date") or "")[:10]
        e_raw = str(doc.get("end_date") or s_raw)[:10]
        if not s_raw:
            continue
        try:
            s_d = datetime.strptime(max(s_raw, start_iso), "%Y-%m-%d").date()
            e_d = datetime.strptime(min(e_raw, end_iso), "%Y-%m-%d").date()
        except ValueError:
            continue
        if is_full_leave:
            target_map = full_leave_by_user
        elif is_wfh:
            target_map = wfh_by_user
        else:
            target_map = short_leave_by_user
        bucket = target_map.setdefault(uid, set())
        cur = s_d
        while cur <= e_d:
            bucket.add(cur.isoformat())
            cur += timedelta(days=1)
    return full_leave_by_user, wfh_by_user, short_leave_by_user


async def _load_relaxed_policies(start: date, end: date) -> Dict[str, Any]:
    db = get_database()
    if db is None or end < start:
        return {}
    try:
        cursor = db.company_calendar.find(
            {
                "date": {"$gte": start.isoformat(), "$lte": end.isoformat()},
                "event_type": "relaxed_day",
            },
            {"_id": 0},
        )
        docs = await cursor.to_list(length=400)
    except Exception:
        return {}
    return policies_from_events(docs)


def _compute_streak(
    *,
    user_ledger: Dict[date, DayLedgerEntry],
    start_d: date,
    end_d: date,
    today_d: date,
) -> int:
    """
    Consecutive settled working days up to min(end_d, today_d) where
    logged >= at_work - LOG_GAP_MATCH_HOURS and within OVER_LOG_TOLERANCE_HOURS.
    PENDING, IN_GRACE, SKIPPED (off days / leaves), and off-day work (E_d == 0) are skipped;
    ABSENT and MISSED_CHECKOUT break the streak.
    """
    streak = 0
    cur = min(end_d, today_d)
    while cur >= start_d:
        entry = user_ledger.get(cur)
        cur -= timedelta(days=1)
        if entry is None or entry.state in _STREAK_SKIP_STATES:
            continue
        if entry.state in (DAY_STATE_ABSENT, DAY_STATE_MISSED_CHECKOUT):
            break
        if entry.state == DAY_STATE_SETTLED:
            if entry.expected_hours <= 0.0:
                continue
            day_logged = entry.logged_hours
            day_at_work = entry.at_work_hours
            within_over_log_cap = (
                day_at_work <= 0.0 or day_logged <= day_at_work + OVER_LOG_TOLERANCE_HOURS
            )
            if (
                (day_at_work > 0.0 or day_logged > 0.0)
                and (day_logged >= day_at_work - LOG_GAP_MATCH_HOURS)
                and within_over_log_cap
            ):
                streak += 1
            else:
                break
    return streak


def _build_my_rank(
    rows: List[LeaderboardRow],
    caller_id: str,
    metric: LeaderboardMetric,
) -> Optional[LeaderboardMyRank]:
    my_idx = next((i for i, r in enumerate(rows) if r.user_id == caller_id), None)
    if my_idx is None:
        return None
    me_row = rows[my_idx]
    total = len(rows)

    def _val(r: LeaderboardRow) -> float:
        if metric == "shift_completion":
            return r.shift_completion_pct
        if metric == "time_at_work":
            return float(r.time_at_work or 0.0)
        if metric == "accuracy":
            return r.accuracy_pct
        return float(r.logged_hours or 0.0)

    def _primary_key(r: LeaderboardRow) -> Any:
        if metric == "shift_completion":
            return _round_pct(r.shift_completion_pct)
        if metric == "accuracy":
            return _round_pct(r.accuracy_pct)
        if metric == "time_at_work":
            return _hours_key(float(r.time_at_work or 0.0))
        return _hours_key(float(r.logged_hours or 0.0))

    my_val = _val(me_row)
    # Find the closest person strictly ahead in rank.
    ahead: Optional[LeaderboardRow] = None
    for candidate in reversed(rows[:my_idx]):
        if candidate.rank < me_row.rank:
            ahead = candidate
            break

    if ahead is None:
        return LeaderboardMyRank(
            row=me_row,
            total_people=total,
            next_rank=None,
            next_rank_name=None,
            gap_hours=0.0,
            gap_value=0.0,
            progress_pct=100.0,
            tied_on_metric=False,
        )

    ahead_val = _val(ahead)
    is_pct_metric = metric in ("accuracy", "shift_completion")
    tied_on_metric = _primary_key(ahead) == _primary_key(me_row)
    gap = 0.0 if tied_on_metric else round(max(0.0, ahead_val - my_val), 1 if is_pct_metric else 2)
    progress = round((my_val / ahead_val) * 100.0, 1) if ahead_val > 0 else 100.0
    progress = max(0.0, min(100.0, progress))
    return LeaderboardMyRank(
        row=me_row,
        total_people=total,
        next_rank=ahead.rank,
        next_rank_name=ahead.name,
        gap_hours=gap if not is_pct_metric else None,
        gap_value=gap,
        progress_pct=progress,
        tied_on_metric=tied_on_metric,
    )


async def get_leaderboard(
    *,
    current_user: Dict[str, Any],
    period: LeaderboardPeriod = "week",
    from_date: Optional[str] = None,
    to_date: Optional[str] = None,
    department: Optional[str] = None,
    metric: LeaderboardMetric = "shift_completion",
    db: Any = None,
    today_override: Optional[date] = None,
) -> LeaderboardResponse:
    if db is None:
        db = get_database()

    company_id = _resolve_company_id(current_user)
    caller_id = str(current_user.get("id") or current_user.get("_id") or "")
    caller_role = normalize_role(current_user.get("role"))
    show_raw_hours = caller_role in FULL_RAW_HOURS_ROLES
    caller_dept_norms = set() if show_raw_hours else _caller_department_norms(current_user)
    if not show_raw_hours and metric in ("logged_hours", "time_at_work"):
        metric = "shift_completion"
    today_d = today_override or _today_karachi()
    today_iso = today_d.isoformat()
    start_d, end_d, prev_start_d, prev_end_d = resolve_period_bounds(
        period,
        from_date,
        to_date,
        today_override=today_d,
    )
    start_iso = start_d.isoformat()
    end_iso = end_d.isoformat()
    prev_start_iso = prev_start_d.isoformat()
    prev_end_iso = prev_end_d.isoformat()

    dept_clean = (department or "").strip()
    if dept_clean.lower() == "all":
        dept_clean = ""
    dept_norm = normalize_dept(dept_clean) if dept_clean else ""

    cache_key = (company_id, period, start_iso, end_iso, dept_norm, today_iso)
    now_mono = time.monotonic()
    cached = _CACHE.get(cache_key)
    if cached and (now_mono - cached[0] < CACHE_TTL_SECONDS) and today_override is None:
        _CACHE.move_to_end(cache_key)
        shared = cached[1]
        return _materialize_response(
            shared,
            caller_id,
            metric,
            show_raw_hours=show_raw_hours,
            caller_dept_norms=caller_dept_norms,
            caller_role=caller_role,
        )

    if db is None:
        empty_summary = LeaderboardSummary()
        return LeaderboardResponse(
            period=period,
            metric=metric,
            from_date=start_iso,
            to_date=end_iso,
            prev_from_date=prev_start_iso,
            prev_to_date=prev_end_iso,
            department=dept_clean or None,
            departments=[],
            rows=[],
            not_enough_days=[],
            no_activity=[],
            summary=empty_summary,
            me=None,
            my_status=None,
            min_settled_days=0,
            provisional=False,
            show_raw_hours=show_raw_hours,
        )

    existing_ctx = get_tenant_context()
    if existing_ctx and existing_ctx.company_id:
        shared = await _compute_leaderboard_data(
            db=db,
            company_id=company_id,
            period=period,
            metric=metric,
            start_d=start_d,
            end_d=end_d,
            prev_start_d=prev_start_d,
            prev_end_d=prev_end_d,
            dept_clean=dept_clean,
            dept_norm=dept_norm,
            today_d=today_d,
        )
    else:
        with tenant_scope(company_id=company_id, user_id=caller_id):
            shared = await _compute_leaderboard_data(
                db=db,
                company_id=company_id,
                period=period,
                metric=metric,
                start_d=start_d,
                end_d=end_d,
                prev_start_d=prev_start_d,
                prev_end_d=prev_end_d,
                dept_clean=dept_clean,
                dept_norm=dept_norm,
                today_d=today_d,
            )

    if today_override is None:
        _CACHE[cache_key] = (now_mono, shared)
        _CACHE.move_to_end(cache_key)
        while len(_CACHE) > CACHE_MAX_ENTRIES:
            _CACHE.popitem(last=False)

    return _materialize_response(
        shared,
        caller_id,
        metric,
        show_raw_hours=show_raw_hours,
        caller_dept_norms=caller_dept_norms,
        caller_role=caller_role,
    )


def _apply_metric_ranks(shared: Dict[str, Any], metric: LeaderboardMetric) -> List[Dict[str, Any]]:
    prev = [dict(r) for r in shared.get("prev_rows", [])]
    cur = [dict(r) for r in shared.get("cur_rows", shared.get("rows", []))]
    prev_ranked = _assign_ranks(prev, metric) if prev else []
    prev_map = {r["user_id"]: r for r in prev_ranked}
    cur_ranked = _assign_ranks(cur, metric)
    for row in cur_ranked:
        prev_row = prev_map.get(row["user_id"])
        if prev_row is None or int(prev_row.get("settled_days") or 0) == 0:
            row["trend"] = None
        else:
            row["trend"] = int(prev_row.get("rank") or 0) - int(row.get("rank") or 0)
    return cur_ranked


def _row_can_expand(
    row: LeaderboardRow,
    *,
    show_raw_hours: bool,
    caller_role: str,
    caller_dept_norms: Set[str],
) -> bool:
    """Who may open the day-by-day breakdown for this row."""
    if show_raw_hours:
        return True
    if row.is_current_user:
        return True
    if caller_role == "team_lead":
        dept = normalize_dept(row.department or "")
        return bool(dept) and dept in caller_dept_norms
    return False


def _apply_expand_access(
    rows: List[LeaderboardRow],
    *,
    show_raw_hours: bool,
    caller_role: str,
    caller_dept_norms: Set[str],
) -> List[LeaderboardRow]:
    scoped: List[LeaderboardRow] = []
    for row in rows:
        allowed = _row_can_expand(
            row,
            show_raw_hours=show_raw_hours,
            caller_role=caller_role,
            caller_dept_norms=caller_dept_norms,
        )
        update: Dict[str, Any] = {"can_expand": allowed}
        if not allowed:
            update["days"] = []
        scoped.append(row.model_copy(update=update))
    return scoped


def _redact_day_hours(days: List[Any]) -> List[Dict[str, Any]]:
    redacted: List[Dict[str, Any]] = []
    for raw in days or []:
        d = raw.model_dump() if hasattr(raw, "model_dump") else dict(raw)
        d["logged_hours"] = None
        d["at_work_hours"] = None
        d["expected_hours"] = None
        d["capped_logged_hours"] = None
        d["gap_hours"] = None
        redacted.append(d)
    return redacted


def _materialize_response(
    shared: Dict[str, Any],
    caller_id: str,
    metric: LeaderboardMetric,
    *,
    show_raw_hours: bool = True,
    caller_dept_norms: Optional[Set[str]] = None,
    caller_role: str = "",
) -> LeaderboardResponse:
    ranked = _apply_metric_ranks(shared, metric)
    full_rows = [
        LeaderboardRow(
            **{**r, "is_current_user": r["user_id"] == caller_id}
        )
        for r in ranked
    ]
    me = _build_my_rank(full_rows, caller_id, metric)
    dept_norms = caller_dept_norms or set()
    if not show_raw_hours:
        rows = [
            row
            if (row.is_current_user or (dept_norms and normalize_dept(row.department) in dept_norms))
            else row.model_copy(
                update={
                    "logged_hours": None,
                    "time_at_work": None,
                    "expected_hours": None,
                    "under_logged_hours": None,
                    "days": _redact_day_hours(row.days),
                }
            )
            for row in full_rows
        ]
    else:
        rows = full_rows
    rows = _apply_expand_access(
        rows,
        show_raw_hours=show_raw_hours,
        caller_role=caller_role,
        caller_dept_norms=dept_norms,
    )
    not_enough_days = [
        LeaderboardNotEnoughDaysMember(**m)
        for m in shared.get("not_enough_days", [])
    ]
    no_activity = [
        LeaderboardNoActivityMember(**m)
        for m in shared.get("no_activity", [])
    ]
    min_settled_days = int(shared.get("min_settled_days") or 0)
    provisional = bool(shared.get("provisional", False))

    my_status: LeaderboardMyStatus
    if me is not None:
        my_status = LeaderboardMyStatus(
            state="ranked",
            settled_days=me.row.settled_days,
            min_settled_days=min_settled_days,
            pending_days=me.row.pending_days,
            missing_checkout_days=me.row.missing_checkout_days,
        )
    else:
        ned_match = next((m for m in not_enough_days if m.user_id == caller_id), None)
        na_match = next((m for m in no_activity if m.user_id == caller_id), None)
        if ned_match is not None:
            my_status = LeaderboardMyStatus(
                state="not_enough_days",
                settled_days=ned_match.settled_days,
                min_settled_days=ned_match.min_settled_days,
                pending_days=ned_match.pending_days,
                missing_checkout_days=ned_match.missing_checkout_days,
            )
        elif na_match is not None:
            my_status = LeaderboardMyStatus(
                state="no_activity",
                settled_days=0,
                min_settled_days=min_settled_days,
                pending_days=na_match.pending_days,
                missing_checkout_days=na_match.missing_checkout_days,
            )
        else:
            my_status = LeaderboardMyStatus(
                state="excluded",
                settled_days=0,
                min_settled_days=min_settled_days,
                pending_days=0,
                missing_checkout_days=0,
            )

    return LeaderboardResponse(
        period=shared["period"],
        metric=metric,
        from_date=shared["from_date"],
        to_date=shared["to_date"],
        prev_from_date=shared["prev_from_date"],
        prev_to_date=shared["prev_to_date"],
        department=shared["department"],
        departments=list(shared["departments"]),
        rows=rows,
        not_enough_days=not_enough_days,
        no_activity=no_activity,
        summary=LeaderboardSummary(**shared["summary"]),
        me=me,
        my_status=my_status,
        min_settled_days=min_settled_days,
        provisional=provisional,
        show_raw_hours=show_raw_hours,
    )


async def _compute_leaderboard_data(
    *,
    db: Any,
    company_id: str,
    period: LeaderboardPeriod,
    metric: LeaderboardMetric,
    start_d: date,
    end_d: date,
    prev_start_d: date,
    prev_end_d: date,
    dept_clean: str,
    dept_norm: str,
    today_d: date,
) -> Dict[str, Any]:
    start_iso = start_d.isoformat()
    end_iso = end_d.isoformat()
    prev_start_iso = prev_start_d.isoformat()
    prev_end_iso = prev_end_d.isoformat()

    # 1. Load active internal members of the current company only (never deactivated, never clients, never other companies).
    raw_members = await company_member_users(
        {"is_active": {"$ne": False}},
        db=db,
        include_inactive=False,
        limit=2000,
    )
    active_members: List[Dict[str, Any]] = []
    dept_set: Set[str] = set()
    for u in raw_members:
        if u.get("is_active") is False:
            continue
        if bool(u.get("exclude_from_leaderboard", False)):
            continue
        u_role = normalize_role(u.get("role"))
        if u_role in ("client", "admin"):
            continue
        if not effective_access(u)["modules"].get("leaderboard", True):
            continue
        if not _company_matches_user(u, company_id):
            continue
        uid = str(u.get("id") or u.get("_id") or "")
        if not uid:
            continue
        dept = _user_department(u)
        if dept and dept != "—":
            dept_set.add(dept)
        active_members.append(u)

    departments = sorted(dept_set, key=lambda s: s.lower())
    filtered_members = (
        [u for u in active_members if _user_matches_department(u, dept_norm)]
        if dept_norm
        else active_members
    )

    if not filtered_members:
        return {
            "period": period,
            "metric": metric,
            "from_date": start_iso,
            "to_date": end_iso,
            "prev_from_date": prev_start_iso,
            "prev_to_date": prev_end_iso,
            "department": dept_clean or None,
            "departments": departments,
            "cur_rows": [],
            "prev_rows": [],
            "not_enough_days": [],
            "no_activity": [],
            "min_settled_days": 0,
            "provisional": False,
            "summary": {
                "team_total_hours": 0.0,
                "team_total_hours_delta": 0.0,
                "avg_hours_per_person": 0.0,
                "avg_hours_per_person_delta": 0.0,
                "top_department": None,
                "total_people": 0,
            },
        }

    company_clause = _company_id_clause(company_id)
    cap_end_d = min(end_d, today_d)
    cap_end_iso = cap_end_d.isoformat()

    # 2. Single aggregation on daily_log_entries covering [prev_start, min(end_date, today)].
    log_pipeline = [
        {
            "$match": {
                "company_id": company_clause,
                "date": {"$gte": prev_start_iso, "$lte": cap_end_iso},
            }
        },
        {
            "$group": {
                "_id": {"user_id": "$user_id", "date": "$date"},
                "logged_hours": {"$sum": "$hours_utilized"},
            }
        },
    ]
    log_docs = await db.daily_log_entries.aggregate(log_pipeline).to_list(length=None)

    logged_by_day: Dict[Tuple[str, str], float] = {}
    for doc in log_docs:
        key = doc.get("_id") or {}
        uid = str(key.get("user_id") or "")
        d_str = str(key.get("date") or "")[:10]
        if not uid or not d_str:
            continue
        try:
            hrs = float(doc.get("logged_hours") or 0.0)
        except (TypeError, ValueError):
            hrs = 0.0
        logged_by_day[(uid, d_str)] = round(max(0.0, hrs), 2)

    # 3. Single aggregation on attendance_records covering [prev_start, min(end_date, today)].
    att_pipeline = [
        {
            "$match": {
                "company_id": company_clause,
                "date": {"$gte": prev_start_iso, "$lte": cap_end_iso},
            }
        },
        {
            "$project": {
                "_id": 0,
                "user_id": 1,
                "date": 1,
                "status": 1,
                "check_in": 1,
                "punch_in": 1,
                "check_out": 1,
                "punch_out": 1,
                "work_hours": 1,
                "working_hours_minutes": 1,
                "pending_overtime_minutes": 1,
                "is_wfh": 1,
            }
        },
    ]
    att_docs = await db.attendance_records.aggregate(att_pipeline).to_list(length=None)

    att_hours_by_day: Dict[Tuple[str, str], float] = {}
    att_rec_by_day: Dict[Tuple[str, str], Dict[str, Any]] = {}
    for rec in att_docs:
        uid = str(rec.get("user_id") or "")
        d_str = str(rec.get("date") or "")[:10]
        if not uid or not d_str:
            continue
        att_rec_by_day[(uid, d_str)] = rec
        hrs, _ = _day_at_work_hours(rec, d_str)
        att_hours_by_day[(uid, d_str)] = hrs

    # 4. Single aggregation on approved leave_requests overlapping [prev_start, min(end_date, today)].
    leave_pipeline = [
        {
            "$match": {
                "company_id": company_clause,
                "status": {"$in": ["approved", "Approved"]},
                "start_date": {"$lte": cap_end_iso},
                "$or": [
                    {"end_date": {"$gte": prev_start_iso}},
                    {"end_date": {"$in": [None, ""]}},
                ],
            }
        },
        {
            "$project": {
                "_id": 0,
                "user_id": 1,
                "leave_type": 1,
                "start_date": 1,
                "end_date": 1,
            }
        },
    ]
    leave_docs = await db.leave_requests.aggregate(leave_pipeline).to_list(length=None)
    leave_dates_by_user, wfh_dates_by_user, short_leave_dates_by_user = _expand_leave_and_wfh_dates(
        leave_docs, prev_start_iso, cap_end_iso
    )

    # Widen off-day index range through max(end_d, today_d) for grace-day counting on past ranges.
    off_idx = await load_off_day_index(prev_start_d, max(end_d, today_d))
    relaxed_policies = await _load_relaxed_policies(prev_start_d, max(end_d, today_d))

    # Load per-user shift assignments & shifts once (for fair 6h vs 8h shift_completion % & WFH parity).
    try:
        assign_map, shift_map, std_shift, hr_shift = await load_shift_lookup()
    except Exception:
        assign_map, shift_map = {}, {}
        std_shift = {"start_time": "09:30", "end_time": "18:30", "break_duration_minutes": 60}
        hr_shift = std_shift

    # 5. Build day ledger once for [prev_start_d, min(end_d, today_d)] and derive current & previous periods.
    member_meta: List[Tuple[str, Dict[str, Any], str]] = []
    dept_by_uid: Dict[str, str] = {}
    member_ids: List[str] = []
    for u in filtered_members:
        uid = str(u.get("id") or u.get("_id"))
        dept = _user_department(u)
        member_meta.append((uid, u, dept))
        dept_by_uid[uid] = dept
        member_ids.append(uid)

    joining_dates_by_user: Dict[str, date] = {}
    for uid, u, _dept in member_meta:
        joined = parse_iso_date(u.get("joining_date"))
        if joined is not None:
            joining_dates_by_user[uid] = joined

    def _expected_minutes(uid: str, iso: str) -> int:
        shift = shift_doc_for_user(
            uid, dept_by_uid.get(uid, "—"), assign_map, shift_map, std_shift, hr_shift, date_str=iso
        )
        return max(
            0,
            int(
                derive_expected_work_minutes(
                    shift_start=shift.get("start_time") or "09:30",
                    shift_end=shift.get("end_time") or "18:30",
                    break_duration_minutes=shift.get("break_duration_minutes", 60),
                    is_night_shift=bool(
                        shift.get("is_night_shift") or shift.get("is_cross_midnight")
                    ),
                )
                or 0
            ),
        )

    ledger = build_day_ledger(
        member_ids=member_ids,
        start_d=prev_start_d,
        end_d=cap_end_d,
        today_d=today_d,
        off_idx=off_idx,
        logged_by_day=logged_by_day,
        att_hours_by_day=att_hours_by_day,
        att_rec_by_day=att_rec_by_day,
        leave_dates_by_user=leave_dates_by_user,
        wfh_dates_by_user=wfh_dates_by_user,
        assign_map=assign_map,
        expected_minutes=_expected_minutes,
        short_leave_dates_by_user=short_leave_dates_by_user,
        relaxed_policies=relaxed_policies,
        joining_dates_by_user=joining_dates_by_user,
    )

    prev_rows_raw: List[Dict[str, Any]] = []
    cur_rows_raw: List[Dict[str, Any]] = []

    for uid, u, dept in member_meta:
        name = str(u.get("full_name") or u.get("name") or "Unknown").strip() or "Unknown"
        role = str(u.get("role") or "team_member").strip()
        avatar = u.get("avatar_url") or u.get("profile_picture") or None
        u_ledger = ledger.get(uid, {})

        prev_agg = aggregate_period(u_ledger, prev_start_d, prev_end_d, today_d)
        p_streak = _compute_streak(
            user_ledger=u_ledger,
            start_d=prev_start_d,
            end_d=prev_end_d,
            today_d=today_d,
        )
        prev_rows_raw.append({
            "user_id": uid,
            "name": name,
            "logged_hours": prev_agg["logged_hours"],
            "time_at_work": prev_agg["time_at_work"],
            "expected_hours": prev_agg["expected_hours"],
            "shift_completion_pct": prev_agg["shift_completion_pct"],
            "accuracy_pct": prev_agg["accuracy_pct"],
            "settled_days": prev_agg["settled_days"],
            "streak": p_streak,
        })

        cur_agg = aggregate_period(u_ledger, start_d, end_d, today_d)
        streak = _compute_streak(
            user_ledger=u_ledger,
            start_d=start_d,
            end_d=end_d,
            today_d=today_d,
        )
        cur_rows_raw.append({
            "user_id": uid,
            "name": name,
            "avatar_url": avatar,
            "role": role,
            "department": dept,
            "logged_hours": cur_agg["logged_hours"],
            "time_at_work": cur_agg["time_at_work"],
            "expected_hours": cur_agg["expected_hours"],
            "shift_completion_pct": cur_agg["shift_completion_pct"],
            "accuracy_pct": cur_agg["accuracy_pct"],
            "over_logged_hours": cur_agg["over_logged_hours"],
            "under_logged_hours": cur_agg["under_logged_hours"],
            "streak": streak,
            "missing_checkout_days": cur_agg["missing_checkout_days"],
            "settled_days": cur_agg["settled_days"],
            "counted_days": cur_agg["counted_days"],
            "pending_days": cur_agg["pending_days"],
            "missed_days": cur_agg["missed_days"],
            "days": cur_agg.get("days") or [],
        })

    total_people = len(cur_rows_raw)
    team_total_hours = round(sum(r["logged_hours"] for r in cur_rows_raw), 2)
    prev_team_total_hours = round(sum(r["logged_hours"] for r in prev_rows_raw), 2)
    team_total_delta = round(team_total_hours - prev_team_total_hours, 2)

    avg_per_person = round(team_total_hours / total_people, 2) if total_people else 0.0
    prev_people = len(prev_rows_raw)
    prev_avg_per_person = round(prev_team_total_hours / prev_people, 2) if prev_people else 0.0
    avg_delta = round(avg_per_person - prev_avg_per_person, 2)

    dept_totals: Dict[str, float] = {}
    for r in cur_rows_raw:
        d_name = r["department"]
        if not d_name or d_name == "—":
            continue
        dept_totals[d_name] = round(dept_totals.get(d_name, 0.0) + r["logged_hours"], 2)

    top_department = None
    if dept_totals:
        top_name, top_hours = sorted(
            dept_totals.items(),
            key=lambda kv: (-kv[1], kv[0].lower()),
        )[0]
        top_department = {"name": top_name, "hours": top_hours}

    return {
        "period": period,
        "metric": metric,
        "from_date": start_iso,
        "to_date": end_iso,
        "prev_from_date": prev_start_iso,
        "prev_to_date": prev_end_iso,
        "department": dept_clean or None,
        "departments": departments,
        "cur_rows": cur_rows_raw,
        "prev_rows": prev_rows_raw,
        "not_enough_days": [],
        "no_activity": [],
        "min_settled_days": 0,
        "provisional": False,
        "summary": {
            "team_total_hours": team_total_hours,
            "team_total_hours_delta": team_total_delta,
            "avg_hours_per_person": avg_per_person,
            "avg_hours_per_person_delta": avg_delta,
            "top_department": top_department,
            "total_people": total_people,
        },
    }
