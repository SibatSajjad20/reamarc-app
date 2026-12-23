"""Attendance ranking for the leaderboard (separate board, same module).

Score = 40% presence + 35% punctuality + 25% hours at work vs expected.

WFH, short leave, and night shift are working days, never absences.
Approved full-day leave, holidays, weekends, and pre-join days are out of the
denominator. Missed checkout is present (flagged) and does not count as absent.
Arrival within the shift grace window is on time.
"""
from __future__ import annotations

from datetime import date, timedelta
from typing import Any, Callable, Dict, List, Optional, Tuple

from app.services.attendance_calculator import calculate_daily_attendance
from app.services.relaxed_day import checkout_at_or_after

DAY_STATE_SETTLED = "SETTLED"
DAY_STATE_PENDING = "PENDING"
DAY_STATE_IN_GRACE = "IN_GRACE"
DAY_STATE_MISSED_CHECKOUT = "MISSED_CHECKOUT"
DAY_STATE_ABSENT = "ABSENT"
DAY_STATE_SKIPPED = "SKIPPED"
_STREAK_SKIP_STATES = frozenset({DAY_STATE_SKIPPED, DAY_STATE_PENDING, DAY_STATE_IN_GRACE})
DayLedgerEntry = Any


def _round_pct(value: float) -> float:
    return round(float(value), 1)

ATT_PRESENCE_WEIGHT = 0.40
ATT_PUNCTUALITY_WEIGHT = 0.35
ATT_SHIFT_WEIGHT = 0.25
DEFAULT_GRACE_MINUTES = 30

ShiftLookup = Callable[[str], Dict[str, Any]]


def is_expected_attendance_day(entry: DayLedgerEntry) -> bool:
    """Days the person was supposed to work. Leave/holiday/weekend/pre-join are out."""
    if entry.is_pre_join:
        return False
    if entry.state == DAY_STATE_PENDING:
        return False
    if not entry.scheduled:
        return False
    if entry.on_leave and not entry.is_short_leave:
        return False
    if entry.is_short_leave:
        return True
    if entry.is_wfh and entry.scheduled and not entry.on_leave:
        return True
    if entry.state in (
        DAY_STATE_SETTLED,
        DAY_STATE_IN_GRACE,
        DAY_STATE_MISSED_CHECKOUT,
        DAY_STATE_ABSENT,
    ):
        return True
    return False


def is_present_attendance_day(entry: DayLedgerEntry) -> bool:
    """Punched, WFH, or short leave. Never treats those as absent."""
    if not is_expected_attendance_day(entry):
        return False
    if entry.is_wfh or entry.is_short_leave:
        return True
    return entry.state in (
        DAY_STATE_SETTLED,
        DAY_STATE_IN_GRACE,
        DAY_STATE_MISSED_CHECKOUT,
    )


def _check_in(rec: Optional[Dict[str, Any]]) -> Any:
    if not rec:
        return None
    return rec.get("check_in") or rec.get("punch_in")


def _check_out(rec: Optional[Dict[str, Any]]) -> Any:
    if not rec:
        return None
    return rec.get("check_out") or rec.get("punch_out")


def punctuality_for_day(
    entry: DayLedgerEntry,
    rec: Optional[Dict[str, Any]],
    shift: Optional[Dict[str, Any]] = None,
) -> Tuple[Optional[bool], int]:
    """Return (is_late, late_minutes). None is_late means the day is not scored."""
    if not is_present_attendance_day(entry):
        return None, 0
    if entry.is_short_leave:
        # Approved short leave / half-day alters arrival or departure window; never mark late.
        return False, 0
    check_in = _check_in(rec)
    if not check_in:
        # Approved WFH without a punch is on time, not late.
        return False, 0
    if rec:
        if rec.get("late_excused") or rec.get("late_waived") or rec.get("is_late") is False:
            return False, 0
        if rec.get("is_late") is True and rec.get("late_minutes") is not None:
            try:
                return True, max(0, int(rec["late_minutes"]))
            except (TypeError, ValueError):
                pass
    shift = shift or {}
    raw_break = shift.get("break_duration_minutes")
    break_mins = 60 if raw_break is None else max(0, int(raw_break))
    raw_grace = shift.get("grace_period_minutes")
    grace_mins = DEFAULT_GRACE_MINUTES if raw_grace is None else max(0, int(raw_grace))
    result = calculate_daily_attendance(
        check_in_time=check_in,
        check_out_time=_check_out(rec),
        shift_start=shift.get("start_time") or "09:30",
        shift_end=shift.get("end_time") or "18:30",
        break_duration_minutes=break_mins,
        grace_period_minutes=grace_mins,
        is_night_shift=bool(shift.get("is_night_shift") or shift.get("is_cross_midnight")),
        is_wfh=entry.is_wfh,
        is_short_leave=entry.is_short_leave,
        count_from_actual_check_in=entry.is_relaxed,
    )
    return bool(result.is_late), int(result.late_minutes or 0)


def attendance_shift_pct(expected_hours: float, at_work_hours: float) -> float:
    if expected_hours <= 0.0:
        return 0.0
    return _round_pct(min(1.0, max(0.0, at_work_hours / expected_hours)) * 100.0)


def attendance_score(
    presence_pct: float,
    punctuality_pct: float,
    shift_pct: float,
) -> float:
    return _round_pct(
        ATT_PRESENCE_WEIGHT * float(presence_pct)
        + ATT_PUNCTUALITY_WEIGHT * float(punctuality_pct)
        + ATT_SHIFT_WEIGHT * float(shift_pct)
    )


def compute_attendance_streak(
    *,
    user_ledger: Dict[date, DayLedgerEntry],
    att_rec_by_day: Dict[Tuple[str, str], Dict[str, Any]],
    uid: str,
    start_d: date,
    end_d: date,
    today_d: date,
    shift_for: Optional[ShiftLookup] = None,
) -> int:
    """Consecutive on-time present days. Off days skipped; late, absent, missed checkout break."""
    streak = 0
    cur = min(end_d, today_d)
    while cur >= start_d:
        entry = user_ledger.get(cur)
        cur -= timedelta(days=1)
        if entry is None:
            continue
        if entry.state == DAY_STATE_IN_GRACE:
            # A late arrival during checkout grace still breaks the on-time streak.
            rec = att_rec_by_day.get((uid, entry.iso))
            shift = shift_for(entry.iso) if shift_for else {}
            is_late, _mins = punctuality_for_day(entry, rec, shift)
            if is_late is True:
                break
            continue
        if entry.state in _STREAK_SKIP_STATES:
            continue
        if entry.state == DAY_STATE_ABSENT:
            break
        if entry.state == DAY_STATE_MISSED_CHECKOUT:
            break
        if not is_expected_attendance_day(entry):
            continue
        rec = att_rec_by_day.get((uid, entry.iso))
        shift = shift_for(entry.iso) if shift_for else {}
        is_late, _mins = punctuality_for_day(entry, rec, shift)
        if is_late is False:
            streak += 1
        else:
            break
    return streak


def aggregate_attendance(
    *,
    uid: str,
    user_ledger: Dict[date, DayLedgerEntry],
    period_start: date,
    period_end: date,
    today_d: date,
    att_rec_by_day: Dict[Tuple[str, str], Dict[str, Any]],
    expected_hours: float,
    at_work_hours: float,
    days: List[Dict[str, Any]],
    shift_for: Optional[ShiftLookup] = None,
    relaxed_policies: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    cap_end = min(period_end, today_d)
    expected_days = 0
    present_days = 0
    late_days = 0
    on_time_days = 0
    scored_punctuality = 0
    att_expected_sum = 0.0
    att_capped_work_sum = 0.0
    had_ledger_entries = False

    cur = period_start
    while cur <= cap_end:
        entry = user_ledger.get(cur)
        cur += timedelta(days=1)
        if entry is None:
            continue
        had_ledger_entries = True
        rec = att_rec_by_day.get((uid, entry.iso))
        shift = shift_for(entry.iso) if shift_for else {}
        is_late, late_mins = punctuality_for_day(entry, rec, shift)
        expected = is_expected_attendance_day(entry)
        present = is_present_attendance_day(entry)
        if expected:
            expected_days += 1
            e_d = max(0.0, float(entry.expected_hours or 0.0))
            if e_d > 0.0:
                has_in = bool(_check_in(rec))
                has_out = bool(_check_out(rec))
                if entry.state == DAY_STATE_SETTLED:
                    if entry.is_wfh and not has_in and not has_out:
                        # Approved unpunched WFH: decouple Attendance board from Daily Log submission.
                        w_d = e_d
                    else:
                        w_d = max(0.0, float(entry.at_work_hours or 0.0))
                    if entry.is_relaxed and has_out:
                        policy = (relaxed_policies or {}).get(entry.iso)
                        leave_from = getattr(policy, "leave_from", None) if policy is not None else None
                        if leave_from and checkout_at_or_after(str(_check_out(rec)), str(leave_from)):
                            w_d = max(w_d, e_d)
                else:
                    w_d = 0.0
                att_expected_sum += e_d
                att_capped_work_sum += min(w_d, e_d)
        if present:
            present_days += 1
            if is_late is not None:
                scored_punctuality += 1
                if is_late:
                    late_days += 1
                else:
                    on_time_days += 1
        for d in days:
            if d.get("date") != entry.iso:
                continue
            d["is_late"] = is_late
            d["late_minutes"] = late_mins if is_late else 0
            d["on_time"] = True if is_late is False else False if is_late is True else None
            d["counts_toward_presence"] = present
            d["counts_toward_punctuality"] = is_late is not None

    presence_pct = _round_pct((present_days / expected_days) * 100.0) if expected_days else 0.0
    punctuality_pct = (
        _round_pct((on_time_days / scored_punctuality) * 100.0) if scored_punctuality else 0.0
    )
    if had_ledger_entries:
        shift_pct = attendance_shift_pct(att_expected_sum, att_capped_work_sum)
    else:
        shift_pct = attendance_shift_pct(expected_hours, at_work_hours)
    score = attendance_score(presence_pct, punctuality_pct, shift_pct)
    streak = compute_attendance_streak(
        user_ledger=user_ledger,
        att_rec_by_day=att_rec_by_day,
        uid=uid,
        start_d=period_start,
        end_d=period_end,
        today_d=today_d,
        shift_for=shift_for,
    )
    return {
        "attendance_score_pct": score,
        "presence_pct": presence_pct,
        "punctuality_pct": punctuality_pct,
        "attendance_shift_pct": shift_pct,
        "expected_workdays": expected_days,
        "present_days": present_days,
        "late_days": late_days,
        "on_time_days": on_time_days,
        "attendance_streak": streak,
        "days": days,
    }
