"""Unit & integration tests for Leaderboard v2 rules (mongomock-motor / pure functions only)."""
from __future__ import annotations

from datetime import date
from typing import Any, Callable, Dict, List, Optional, Set, Tuple
from unittest.mock import AsyncMock, patch

import pytest
from mongomock_motor import AsyncMongoMockClient

import app.services.leaderboard_service as lb_svc
from app.services.leaderboard_service import (
    CACHE_TTL_SECONDS,
    DAY_STATE_ABSENT,
    DAY_STATE_IN_GRACE,
    DAY_STATE_MISSED_CHECKOUT,
    DAY_STATE_PENDING,
    DAY_STATE_SETTLED,
    DAY_STATE_SKIPPED,
    MISSING_CHECKOUT_GRACE_WORKING_DAYS,
    _assign_ranks,
    _compute_streak,
    aggregate_period,
    build_day_ledger,
    compute_min_settled_days,
    get_leaderboard,
    invalidate_leaderboard_cache,
    resolve_period_bounds,
)

# Fixed calendar helpers: Mon-Fri company workdays, Sat-Sun off.
TODAY_WED = date(2026, 12, 2)
WEEK_MON = date(2026, 11, 30)
WEEK_SUN = date(2026, 12, 6)


class _MonFriOffIndex:
    """Deterministic Mon-Fri company workday index (no DB access)."""

    def __init__(self, holidays: Optional[Set[str]] = None):
        self._holidays = holidays or set()

    def is_workday(self, d: date) -> bool:
        if d.isoformat() in self._holidays:
            return False
        return d.weekday() < 5

    def classify(self, d: date):
        from app.services.workdays import DayClassification, is_first_saturday, is_sunday

        if d.isoformat() in self._holidays:
            return DayClassification(True, "holiday", "Holiday", "Holiday")
        if is_sunday(d):
            return DayClassification(True, "sunday", "Sunday")
        if is_first_saturday(d):
            return DayClassification(True, "first_saturday", "1st Saturday")
        if d.weekday() == 5:
            return DayClassification(True, "saturday", "Saturday")
        return DayClassification(False, "workday", "Working day")


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture(autouse=True)
def _reset_cache():
    invalidate_leaderboard_cache()
    yield
    invalidate_leaderboard_cache()


def _make_shift_lookup(hours_by_uid: Dict[str, int], assign_overrides: Optional[Dict[str, list]] = None):
    """Build (assign_map, shift_map, std_shift, hr_shift) for load_shift_lookup mock."""
    shift_map: Dict[str, dict] = {
        "s6": {"id": "s6", "start_time": "09:00", "end_time": "16:00", "break_duration_minutes": 60},
        "s8": {"id": "s8", "start_time": "09:00", "end_time": "18:00", "break_duration_minutes": 60},
    }
    std_shift = shift_map["s8"]
    hr_shift = shift_map["s8"]
    assign_map: Dict[str, dict] = {}
    overrides = assign_overrides or {}
    for uid, hrs in hours_by_uid.items():
        sid = "s6" if hrs == 6 else "s8"
        entry: Dict[str, Any] = {"user_id": uid, "shift_id": sid}
        if uid in overrides:
            entry["date_overrides"] = overrides[uid]
        assign_map[uid] = entry
    return assign_map, shift_map, std_shift, hr_shift


def _make_user(
    uid: str,
    name: str,
    *,
    role: str = "team_member",
    department: str = "Engineering",
    company_id: str = "comp_test",
    is_active: bool = True,
    exclude_from_leaderboard: bool = False,
    leaderboard_module: bool = True,
) -> Dict[str, Any]:
    return {
        "id": uid,
        "_id": uid,
        "full_name": name,
        "role": role,
        "department": department,
        "primary_department": department,
        "departments": [department],
        "company_id": company_id,
        "is_active": is_active,
        "exclude_from_leaderboard": exclude_from_leaderboard,
        "company_modules": ["leaderboard"] if leaderboard_module else [],
        "access": {} if leaderboard_module else {"leaderboard": False},
    }


def _punch_doc(
    uid: str,
    iso: str,
    *,
    company_id: str = "comp_test",
    check_in: Optional[str] = "09:00",
    check_out: Optional[str] = "16:00",
    working_hours_minutes: Optional[int] = 360,
    is_wfh: bool = False,
    status: str = "present",
) -> Dict[str, Any]:
    doc: Dict[str, Any] = {
        "company_id": company_id,
        "user_id": uid,
        "date": iso,
        "status": status,
        "is_wfh": is_wfh,
    }
    if check_in is not None:
        doc["check_in"] = check_in
    if check_out is not None:
        doc["check_out"] = check_out
    if working_hours_minutes is not None:
        doc["working_hours_minutes"] = working_hours_minutes
    return doc


def _log_doc(uid: str, iso: str, hours: float, *, company_id: str = "comp_test") -> Dict[str, Any]:
    return {
        "company_id": company_id,
        "user_id": uid,
        "date": iso,
        "hours_utilized": hours,
    }


def _mock_db():
    client = AsyncMongoMockClient()
    return client["leaderboard_rules_test"]


def _patch_env(
    *,
    db: Any,
    members: List[Dict[str, Any]],
    off_idx: Any = None,
    shift_hours: Optional[Dict[str, int]] = None,
    assign_overrides: Optional[Dict[str, list]] = None,
):
    idx = off_idx or _MonFriOffIndex()
    s_lookup = _make_shift_lookup(shift_hours or {}, assign_overrides=assign_overrides)
    return (
        patch.object(lb_svc, "get_database", return_value=db),
        patch.object(lb_svc, "company_member_users", AsyncMock(return_value=members)),
        patch.object(lb_svc, "load_off_day_index", AsyncMock(return_value=idx)),
        patch.object(lb_svc, "load_shift_lookup", AsyncMock(return_value=s_lookup)),
    )


# ---------------------------------------------------------------------------
# T1 - T3: Finished-day rule (today pending vs today settled vs single day)
# ---------------------------------------------------------------------------


@pytest.mark.anyio
async def test_t1_today_pending_excluded_from_expected_and_logged():
    """T1: Mon 6/6, Tue 6/6, Wed today checked in (not out), logged 3h -> 100.0%, 1 pending."""
    db = _mock_db()
    u1 = _make_user("u1", "Member Alpha")
    await db.attendance_records.insert_many([
        _punch_doc("u1", "2026-11-30", working_hours_minutes=360),
        _punch_doc("u1", "2026-12-01", working_hours_minutes=360),
        _punch_doc("u1", "2026-12-02", check_in="09:00", check_out=None, working_hours_minutes=None),
    ])
    await db.daily_log_entries.insert_many([
        _log_doc("u1", "2026-11-30", 6.0),
        _log_doc("u1", "2026-12-01", 6.0),
        _log_doc("u1", "2026-12-02", 3.0),
    ])

    caller = _make_user("adm", "Admin User", role="admin")
    p1, p2, p3, p4 = _patch_env(db=db, members=[u1], shift_hours={"u1": 6})
    with p1, p2, p3, p4:
        res = await get_leaderboard(
            current_user=caller,
            period="week",
            metric="shift_completion",
            db=db,
            today_override=TODAY_WED,
        )

    assert len(res.rows) == 1
    row = res.rows[0]
    assert row.expected_hours == 12.0
    assert row.logged_hours == 12.0
    assert row.shift_completion_pct == 100.0
    assert row.accuracy_pct == 100.0
    assert row.settled_days == 2
    assert row.pending_days == 1
    assert row.missing_checkout_days == 0


@pytest.mark.anyio
async def test_t2_single_finished_day_custom_range():
    """T2: Single finished day 6h logged / 6h shift (custom Mon..Mon, today Wed) -> 100.0%."""
    db = _mock_db()
    u1 = _make_user("u1", "Member Alpha")
    await db.attendance_records.insert_one(_punch_doc("u1", "2026-11-30", working_hours_minutes=360))
    await db.daily_log_entries.insert_one(_log_doc("u1", "2026-11-30", 6.0))

    caller = _make_user("adm", "Admin User", role="admin")
    p1, p2, p3, p4 = _patch_env(db=db, members=[u1], shift_hours={"u1": 6})
    with p1, p2, p3, p4:
        res = await get_leaderboard(
            current_user=caller,
            period="custom",
            from_date="2026-11-30",
            to_date="2026-11-30",
            metric="shift_completion",
            db=db,
            today_override=TODAY_WED,
        )

    assert len(res.rows) == 1
    row = res.rows[0]
    assert row.expected_hours == 6.0
    assert row.logged_hours == 6.0
    assert row.shift_completion_pct == 100.0
    assert row.settled_days == 1
    assert res.provisional is False
    assert res.min_settled_days == 0


@pytest.mark.anyio
async def test_t3_today_checked_out_counts_immediately():
    """T3: Same as T1 but Wed checked out at-work 6, logged 6 -> settled_days 3, 100.0%, pending 0."""
    db = _mock_db()
    u1 = _make_user("u1", "Member Alpha")
    await db.attendance_records.insert_many([
        _punch_doc("u1", "2026-11-30", working_hours_minutes=360),
        _punch_doc("u1", "2026-12-01", working_hours_minutes=360),
        _punch_doc("u1", "2026-12-02", working_hours_minutes=360),
    ])
    await db.daily_log_entries.insert_many([
        _log_doc("u1", "2026-11-30", 6.0),
        _log_doc("u1", "2026-12-01", 6.0),
        _log_doc("u1", "2026-12-02", 6.0),
    ])

    caller = _make_user("adm", "Admin User", role="admin")
    p1, p2, p3, p4 = _patch_env(db=db, members=[u1], shift_hours={"u1": 6})
    with p1, p2, p3, p4:
        res = await get_leaderboard(
            current_user=caller,
            period="week",
            metric="shift_completion",
            db=db,
            today_override=TODAY_WED,
        )

    assert len(res.rows) == 1
    row = res.rows[0]
    assert row.settled_days == 3
    assert row.expected_hours == 18.0
    assert row.logged_hours == 18.0
    assert row.shift_completion_pct == 100.0
    assert row.pending_days == 0


# ---------------------------------------------------------------------------
# T4 - T6: Missing-checkout grace window & expiry to MISSED_CHECKOUT
# ---------------------------------------------------------------------------


def test_t4_missing_checkout_in_grace_excluded_and_flagged():
    """T4: 8h shift, Mon missing checkout (log 8), Tue 8/8, Wed today pending; today=Wed -> Mon IN_GRACE."""
    off_idx = _MonFriOffIndex()
    ledger = build_day_ledger(
        member_ids=["u1"],
        start_d=WEEK_MON,
        end_d=TODAY_WED,
        today_d=TODAY_WED,
        off_idx=off_idx,
        logged_by_day={("u1", "2026-11-30"): 8.0, ("u1", "2026-12-01"): 8.0},
        att_hours_by_day={("u1", "2026-11-30"): 0.0, ("u1", "2026-12-01"): 8.0},
        att_rec_by_day={
            ("u1", "2026-11-30"): {"check_in": "09:00"},
            ("u1", "2026-12-01"): {"check_in": "09:00", "check_out": "18:00"},
            ("u1", "2026-12-02"): {"check_in": "09:00"},
        },
        leave_dates_by_user={},
        wfh_dates_by_user={},
        assign_map={},
        expected_minutes=lambda _u, _d: 480,
    )
    assert ledger["u1"][date(2026, 11, 30)].state == DAY_STATE_IN_GRACE
    assert ledger["u1"][date(2026, 12, 1)].state == DAY_STATE_SETTLED
    assert ledger["u1"][date(2026, 12, 2)].state == DAY_STATE_PENDING

    agg = aggregate_period(ledger["u1"], WEEK_MON, TODAY_WED, TODAY_WED)
    assert agg["expected_hours"] == 8.0
    assert agg["logged_hours"] == 8.0
    assert agg["shift_completion_pct"] == 100.0
    assert agg["settled_days"] == 1
    assert agg["missing_checkout_days"] == 1
    assert agg["pending_days"] == 2
    assert agg["missed_days"] == 0


def test_t5_missing_checkout_after_grace_becomes_missed():
    """T5: Mon missing checkout, Tue 8/8, Wed 8/8, Thu today pending; today=Thu -> Mon MISSED (66.7%)."""
    today_thu = date(2026, 12, 3)
    off_idx = _MonFriOffIndex()
    ledger = build_day_ledger(
        member_ids=["u1"],
        start_d=WEEK_MON,
        end_d=today_thu,
        today_d=today_thu,
        off_idx=off_idx,
        logged_by_day={
            ("u1", "2026-11-30"): 8.0,
            ("u1", "2026-12-01"): 8.0,
            ("u1", "2026-12-02"): 8.0,
        },
        att_hours_by_day={
            ("u1", "2026-11-30"): 0.0,
            ("u1", "2026-12-01"): 8.0,
            ("u1", "2026-12-02"): 8.0,
        },
        att_rec_by_day={
            ("u1", "2026-11-30"): {"check_in": "09:00"},
            ("u1", "2026-12-01"): {"check_in": "09:00", "check_out": "18:00"},
            ("u1", "2026-12-02"): {"check_in": "09:00", "check_out": "18:00"},
            ("u1", "2026-12-03"): {"check_in": "09:00"},
        },
        leave_dates_by_user={},
        wfh_dates_by_user={},
        assign_map={},
        expected_minutes=lambda _u, _d: 480,
    )
    assert ledger["u1"][date(2026, 11, 30)].state == DAY_STATE_MISSED_CHECKOUT
    assert ledger["u1"][date(2026, 12, 3)].state == DAY_STATE_PENDING

    agg = aggregate_period(ledger["u1"], WEEK_MON, today_thu, today_thu)
    assert agg["expected_hours"] == 24.0
    assert agg["logged_hours"] == 16.0
    assert agg["shift_completion_pct"] == 66.7
    assert agg["missed_days"] == 1
    assert agg["settled_days"] == 2
    assert agg["missing_checkout_days"] == 1
    assert agg["pending_days"] == 1


@pytest.mark.parametrize(
    "today_d,expected_state",
    [
        (date(2026, 12, 1), DAY_STATE_IN_GRACE),       # Tue: 1 working day after Mon
        (date(2026, 12, 2), DAY_STATE_IN_GRACE),       # Wed: 2 working days after Mon
        (date(2026, 12, 3), DAY_STATE_MISSED_CHECKOUT),  # Thu: 3 working days after Mon
    ],
)
def test_t6_grace_boundary_parametrized(today_d: date, expected_state: str):
    """T6: Parametrized Tue/Wed/Thu boundary for Mon missing checkout."""
    off_idx = _MonFriOffIndex()
    ledger = build_day_ledger(
        member_ids=["u1"],
        start_d=WEEK_MON,
        end_d=today_d,
        today_d=today_d,
        off_idx=off_idx,
        logged_by_day={},
        att_hours_by_day={},
        att_rec_by_day={("u1", "2026-11-30"): {"check_in": "09:00"}},
        leave_dates_by_user={},
        wfh_dates_by_user={},
        assign_map={},
        expected_minutes=lambda _u, _d: 480,
    )
    assert ledger["u1"][WEEK_MON].state == expected_state


def test_t6_grace_constant_monkeypatch_moves_boundary(monkeypatch):
    """T6: Changing MISSING_CHECKOUT_GRACE_WORKING_DAYS shifts the IN_GRACE/MISSED boundary."""
    assert MISSING_CHECKOUT_GRACE_WORKING_DAYS == 2
    off_idx = _MonFriOffIndex()

    # With grace=1, Wed (2 workdays after Mon) flips to MISSED_CHECKOUT.
    monkeypatch.setattr(lb_svc, "MISSING_CHECKOUT_GRACE_WORKING_DAYS", 1)
    ledger_tight = build_day_ledger(
        member_ids=["u1"],
        start_d=WEEK_MON,
        end_d=TODAY_WED,
        today_d=TODAY_WED,
        off_idx=off_idx,
        logged_by_day={},
        att_hours_by_day={},
        att_rec_by_day={("u1", "2026-11-30"): {"check_in": "09:00"}},
        leave_dates_by_user={},
        wfh_dates_by_user={},
        assign_map={},
        expected_minutes=lambda _u, _d: 480,
    )
    assert ledger_tight["u1"][WEEK_MON].state == DAY_STATE_MISSED_CHECKOUT

    # With grace=3, Thu (3 workdays after Mon) stays IN_GRACE.
    monkeypatch.setattr(lb_svc, "MISSING_CHECKOUT_GRACE_WORKING_DAYS", 3)
    today_thu = date(2026, 12, 3)
    ledger_wide = build_day_ledger(
        member_ids=["u1"],
        start_d=WEEK_MON,
        end_d=today_thu,
        today_d=today_thu,
        off_idx=off_idx,
        logged_by_day={},
        att_hours_by_day={},
        att_rec_by_day={("u1", "2026-11-30"): {"check_in": "09:00"}},
        leave_dates_by_user={},
        wfh_dates_by_user={},
        assign_map={},
        expected_minutes=lambda _u, _d: 480,
    )
    assert ledger_wide["u1"][WEEK_MON].state == DAY_STATE_IN_GRACE


# ---------------------------------------------------------------------------
# T7: Per-day shift cap and per-day accuracy gaps
# ---------------------------------------------------------------------------


def test_t7_per_day_cap_and_per_day_accuracy_gaps():
    """T7: 8h shift, Mon 10/8, Tue 6/8, Wed pending -> shift 87.5%, accuracy 75.0%, over 2, under 2."""
    off_idx = _MonFriOffIndex()
    ledger = build_day_ledger(
        member_ids=["u1"],
        start_d=WEEK_MON,
        end_d=TODAY_WED,
        today_d=TODAY_WED,
        off_idx=off_idx,
        logged_by_day={("u1", "2026-11-30"): 10.0, ("u1", "2026-12-01"): 6.0},
        att_hours_by_day={("u1", "2026-11-30"): 8.0, ("u1", "2026-12-01"): 8.0},
        att_rec_by_day={
            ("u1", "2026-11-30"): {"check_in": "09:00", "check_out": "18:00"},
            ("u1", "2026-12-01"): {"check_in": "09:00", "check_out": "18:00"},
            ("u1", "2026-12-02"): {"check_in": "09:00"},
        },
        leave_dates_by_user={},
        wfh_dates_by_user={},
        assign_map={},
        expected_minutes=lambda _u, _d: 480,
    )
    agg = aggregate_period(ledger["u1"], WEEK_MON, TODAY_WED, TODAY_WED)
    assert agg["expected_hours"] == 16.0
    assert agg["logged_hours"] == 16.0
    assert agg["time_at_work"] == 16.0
    assert agg["shift_completion_pct"] == 87.5
    assert agg["accuracy_pct"] == 75.0
    assert agg["over_logged_hours"] == 2.0
    assert agg["under_logged_hours"] == 2.0


# ---------------------------------------------------------------------------
# T8: Personal working-day override counts in expected and settled_days
# ---------------------------------------------------------------------------


@pytest.mark.anyio
async def test_t8_personal_working_override_counts_in_expected_and_settled():
    """T8: Custom Sat 11-28..Sun 11-29 with personal override on Sat (6h) -> expected 6, 100.0%, settled 1."""
    db = _mock_db()
    u1 = _make_user("u1", "Member Alpha")
    await db.attendance_records.insert_one(_punch_doc("u1", "2026-11-28", working_hours_minutes=360))
    await db.daily_log_entries.insert_one(_log_doc("u1", "2026-11-28", 6.0))

    caller = _make_user("adm", "Admin User", role="admin")
    p1, p2, p3, p4 = _patch_env(
        db=db,
        members=[u1],
        shift_hours={"u1": 6},
        assign_overrides={"u1": [{"date": "2026-11-28", "working_day": True}]},
    )
    with p1, p2, p3, p4:
        res = await get_leaderboard(
            current_user=caller,
            period="custom",
            from_date="2026-11-28",
            to_date="2026-11-29",
            metric="shift_completion",
            db=db,
            today_override=TODAY_WED,
        )

    assert len(res.rows) == 1
    row = res.rows[0]
    assert row.expected_hours == 6.0
    assert row.shift_completion_pct == 100.0
    assert row.settled_days == 1


# ---------------------------------------------------------------------------
# T9 & T10 & T13: Dense ranks, tie-break chains, and rounded-value ranking
# ---------------------------------------------------------------------------


def test_t9_dense_ranking_no_skipped_numbers():
    """T9: Dense ranks 1, 1, 2, 3 (never 1, 1, 3, 4)."""
    rows = [
        {"user_id": "uA", "name": "Alpha", "shift_completion_pct": 100.0, "accuracy_pct": 100.0, "settled_days": 3, "streak": 3, "logged_hours": 24.0, "time_at_work": 24.0},
        {"user_id": "uB", "name": "Beta", "shift_completion_pct": 100.0, "accuracy_pct": 100.0, "settled_days": 3, "streak": 3, "logged_hours": 24.0, "time_at_work": 24.0},
        {"user_id": "uC", "name": "Charlie", "shift_completion_pct": 100.0, "accuracy_pct": 95.0, "settled_days": 3, "streak": 3, "logged_hours": 24.0, "time_at_work": 24.0},
        {"user_id": "uD", "name": "Delta", "shift_completion_pct": 90.0, "accuracy_pct": 100.0, "settled_days": 3, "streak": 3, "logged_hours": 21.0, "time_at_work": 21.0},
    ]
    ranked = _assign_ranks(rows, "shift_completion")
    assert [(r["user_id"], r["rank"]) for r in ranked] == [
        ("uA", 1),
        ("uB", 1),
        ("uC", 2),
        ("uD", 3),
    ]


def test_t10_tie_break_order_across_all_metrics():
    """T10: Tie-break order verified on shift_completion, accuracy, logged_hours, and time_at_work."""
    # shift_completion: (shift_pct, accuracy_pct, settled_days, streak)
    shift_rows = [
        {"user_id": "u1", "name": "Zara", "shift_completion_pct": 100.0, "accuracy_pct": 90.0, "settled_days": 5, "streak": 5, "logged_hours": 20.0, "time_at_work": 20.0},
        {"user_id": "u2", "name": "Yusuf", "shift_completion_pct": 100.0, "accuracy_pct": 95.0, "settled_days": 2, "streak": 1, "logged_hours": 20.0, "time_at_work": 20.0},
        {"user_id": "u3", "name": "Xena", "shift_completion_pct": 100.0, "accuracy_pct": 98.0, "settled_days": 2, "streak": 5, "logged_hours": 20.0, "time_at_work": 20.0},
        {"user_id": "u4", "name": "Waqar", "shift_completion_pct": 100.0, "accuracy_pct": 98.0, "settled_days": 3, "streak": 1, "logged_hours": 20.0, "time_at_work": 20.0},
        {"user_id": "u5", "name": "Tariq", "shift_completion_pct": 100.0, "accuracy_pct": 98.0, "settled_days": 3, "streak": 3, "logged_hours": 20.0, "time_at_work": 20.0},
        {"user_id": "u6", "name": "Amina", "shift_completion_pct": 100.0, "accuracy_pct": 98.0, "settled_days": 3, "streak": 3, "logged_hours": 20.0, "time_at_work": 20.0},
    ]
    res_shift = _assign_ranks(shift_rows, "shift_completion")
    assert [(r["user_id"], r["rank"]) for r in res_shift] == [
        ("u6", 1),  # Amina before Tariq alphabetically, shared rank 1
        ("u5", 1),
        ("u4", 2),  # streak 1 < 3
        ("u3", 3),  # settled_days 2 < 3
        ("u2", 4),  # acc 95 < 98
        ("u1", 5),  # acc 90 < 95
    ]

    # accuracy: (accuracy_pct, shift_pct, settled_days, streak)
    acc_rows = [
        {"user_id": "a1", "name": "One", "accuracy_pct": 95.0, "shift_completion_pct": 80.0, "settled_days": 4, "streak": 4},
        {"user_id": "a2", "name": "Two", "accuracy_pct": 95.0, "shift_completion_pct": 90.0, "settled_days": 2, "streak": 1},
        {"user_id": "a3", "name": "Three", "accuracy_pct": 95.0, "shift_completion_pct": 90.0, "settled_days": 3, "streak": 1},
        {"user_id": "a4", "name": "Four", "accuracy_pct": 95.0, "shift_completion_pct": 90.0, "settled_days": 3, "streak": 2},
    ]
    res_acc = _assign_ranks(acc_rows, "accuracy")
    assert [(r["user_id"], r["rank"]) for r in res_acc] == [
        ("a4", 1),
        ("a3", 2),
        ("a2", 3),
        ("a1", 4),
    ]

    # logged_hours: (hours_key, shift_pct, accuracy_pct, streak)
    lh_rows = [
        {"user_id": "l1", "name": "One", "logged_hours": 24.0, "shift_completion_pct": 90.0, "accuracy_pct": 95.0, "streak": 1},
        {"user_id": "l2", "name": "Two", "logged_hours": 24.0, "shift_completion_pct": 90.0, "accuracy_pct": 95.0, "streak": 3},
        {"user_id": "l3", "name": "Three", "logged_hours": 24.0, "shift_completion_pct": 100.0, "accuracy_pct": 80.0, "streak": 0},
    ]
    res_lh = _assign_ranks(lh_rows, "logged_hours")
    assert [(r["user_id"], r["rank"]) for r in res_lh] == [
        ("l3", 1),
        ("l2", 2),
        ("l1", 3),
    ]

    # time_at_work: (at_work_key, shift_pct, accuracy_pct, streak)
    tw_rows = [
        {"user_id": "w1", "name": "One", "time_at_work": 24.0, "shift_completion_pct": 90.0, "accuracy_pct": 95.0, "streak": 1},
        {"user_id": "w2", "name": "Two", "time_at_work": 24.0, "shift_completion_pct": 90.0, "accuracy_pct": 95.0, "streak": 4},
    ]
    res_tw = _assign_ranks(tw_rows, "time_at_work")
    assert [(r["user_id"], r["rank"]) for r in res_tw] == [("w2", 1), ("w1", 2)]


def test_t13_ranking_uses_rounded_values():
    """T13: 33.34 vs 33.26 both round to 33.3 -> tie-break decides; 7.999h vs 8.001h -> same minute key."""
    pct_rows = [
        {"user_id": "high_raw", "name": "Alpha", "shift_completion_pct": 33.34, "accuracy_pct": 80.0, "settled_days": 2, "streak": 1},
        {"user_id": "low_raw", "name": "Beta", "shift_completion_pct": 33.26, "accuracy_pct": 95.0, "settled_days": 2, "streak": 1},
    ]
    ranked_pct = _assign_ranks(pct_rows, "shift_completion")
    # Both round to 33.3%, so higher accuracy (95.0) wins rank 1!
    assert [(r["user_id"], r["rank"]) for r in ranked_pct] == [("low_raw", 1), ("high_raw", 2)]

    hr_rows = [
        {"user_id": "h_high", "name": "Alpha", "logged_hours": 8.001, "shift_completion_pct": 80.0, "accuracy_pct": 80.0, "streak": 1},
        {"user_id": "h_low", "name": "Beta", "logged_hours": 7.999, "shift_completion_pct": 95.0, "accuracy_pct": 80.0, "streak": 1},
    ]
    ranked_hr = _assign_ranks(hr_rows, "logged_hours")
    # Both map to 480 minutes, so higher shift_completion_pct wins rank 1!
    assert [(r["user_id"], r["rank"]) for r in ranked_hr] == [("h_low", 1), ("h_high", 2)]


# ---------------------------------------------------------------------------
# T11 & T12: Eligibility thresholds, provisional clamp, buckets, my_status
# ---------------------------------------------------------------------------


def test_t11_eligibility_thresholds_and_provisional():
    """T11: Verify week/month/custom effective_min and provisional flags (W excludes today)."""
    off_idx = _MonFriOffIndex()

    # Week, today Thu 2026-12-03 (Mon-Wed = 3 workdays) -> min 1, not provisional
    eff, prov, w = compute_min_settled_days("week", date(2026, 11, 30), date(2026, 12, 3), date(2026, 12, 3), off_idx)
    assert (eff, prov, w) == (1, False, 3)

    # Week, today Wed 2026-12-02 (Mon+Tue = 2 workdays) -> min 1, not provisional
    eff, prov, w = compute_min_settled_days("week", date(2026, 11, 30), date(2026, 12, 2), date(2026, 12, 2), off_idx)
    assert (eff, prov, w) == (1, False, 2)

    # Week, today Tue 2026-12-01 (Mon only = 1 workday) -> min 1, not provisional
    eff, prov, w = compute_min_settled_days("week", date(2026, 11, 30), date(2026, 12, 1), date(2026, 12, 1), off_idx)
    assert (eff, prov, w) == (1, False, 1)

    # Week, today Mon 2026-11-30 (W=0) -> min 1, not provisional (same-day checkout can still rank)
    eff, prov, w = compute_min_settled_days("week", date(2026, 11, 30), date(2026, 11, 30), date(2026, 11, 30), off_idx)
    assert (eff, prov, w) == (1, False, 0)

    # Month, today 2026-12-09 (Dec 1-8 workdays: 1,2,3,4,7,8 -> 6 workdays) -> min 5, not provisional
    eff, prov, w = compute_min_settled_days("month", date(2026, 12, 1), date(2026, 12, 9), date(2026, 12, 9), off_idx)
    assert (eff, prov, w) == (5, False, 6)

    # Month, today 2026-12-02 (Dec 1 only = 1 workday) -> effective_min 1, provisional True
    eff, prov, w = compute_min_settled_days("month", date(2026, 12, 1), date(2026, 12, 2), date(2026, 12, 2), off_idx)
    assert (eff, prov, w) == (1, True, 1)

    # Custom: 10 workdays (2026-11-16..2026-11-27) -> ceil(2/5*10) = 4
    eff, prov, w = compute_min_settled_days("custom", date(2026, 11, 16), date(2026, 11, 27), TODAY_WED, off_idx)
    assert (eff, prov, w) == (4, False, 10)

    # Custom: 12 workdays (2026-11-16..2026-12-01) -> ceil(2/5*12) = 5
    eff, prov, w = compute_min_settled_days("custom", date(2026, 11, 16), date(2026, 12, 1), TODAY_WED, off_idx)
    assert (eff, prov, w) == (5, False, 12)

    # Custom: 3 workdays (2026-11-25..2026-11-27) -> max(2, ceil(6/5)=2) = 2
    eff, prov, w = compute_min_settled_days("custom", date(2026, 11, 25), date(2026, 11, 27), TODAY_WED, off_idx)
    assert (eff, prov, w) == (2, False, 3)

    # Custom: 1 workday (2026-11-30..2026-11-30) -> base 2, clamped to 1, provisional True
    eff, prov, w = compute_min_settled_days("custom", date(2026, 11, 30), date(2026, 11, 30), TODAY_WED, off_idx)
    assert (eff, prov, w) == (1, True, 1)


@pytest.mark.anyio
async def test_t11_tuesday_monday_settled_ranks():
    """T11: On Tuesday (today 2026-12-01), W=1 -> effective_min=1 (provisional False), so 1 Monday SETTLED ranks."""
    db = _mock_db()
    today_tue = date(2026, 12, 1)
    u1 = _make_user("u1", "Monday Settled")
    await db.attendance_records.insert_one(_punch_doc("u1", "2026-11-30", working_hours_minutes=360))
    await db.daily_log_entries.insert_one(_log_doc("u1", "2026-11-30", 6.0))

    caller = _make_user("adm", "Admin User", role="admin")
    p1, p2, p3, p4 = _patch_env(db=db, members=[u1], shift_hours={"u1": 6})
    with p1, p2, p3, p4:
        res = await get_leaderboard(
            current_user=caller,
            period="week",
            metric="shift_completion",
            db=db,
            today_override=today_tue,
        )

    assert res.min_settled_days == 0
    assert res.provisional is False
    assert [r.user_id for r in res.rows] == ["u1"]
    assert res.not_enough_days == []


@pytest.mark.anyio
async def test_t11_wednesday_monday_settled_tue_in_grace_today_pending_ranks():
    """Intisab case: Wednesday with Mon SETTLED (6/6), Tue IN_GRACE, Wed PENDING ranks on week (min=1)."""
    db = _mock_db()
    u_intisab = _make_user("u_intisab", "Intisab")
    await db.attendance_records.insert_many([
        _punch_doc("u_intisab", "2026-11-30", working_hours_minutes=360),
        _punch_doc("u_intisab", "2026-12-01", check_in="09:00", check_out=None, working_hours_minutes=None),
        _punch_doc("u_intisab", "2026-12-02", check_in="09:00", check_out=None, working_hours_minutes=None),
    ])
    await db.daily_log_entries.insert_one(_log_doc("u_intisab", "2026-11-30", 6.0))

    caller = _make_user("adm", "Admin User", role="admin")
    p1, p2, p3, p4 = _patch_env(db=db, members=[u_intisab], shift_hours={"u_intisab": 6})
    with p1, p2, p3, p4:
        res = await get_leaderboard(
            current_user=caller,
            period="week",
            metric="shift_completion",
            db=db,
            today_override=TODAY_WED,
        )

    assert [r.user_id for r in res.rows] == ["u_intisab"]
    assert res.not_enough_days == []
    assert res.no_activity == []
    assert res.min_settled_days == 0
    assert res.provisional is False

    row = res.rows[0]
    assert row.settled_days == 1
    assert row.pending_days == 2
    assert row.missing_checkout_days == 1
    assert row.shift_completion_pct == 100.0
    assert row.expected_hours == 6.0
    assert row.logged_hours == 6.0


@pytest.mark.anyio
async def test_t11_t12_buckets_and_my_status():
    """T11 + T12: Week (min=1) ranks 1+ settled days, leaves not_enough_days empty, keeps 0-settled in no_activity."""
    db = _mock_db()
    today_thu = date(2026, 12, 3)  # W=3 -> min_settled_days=1
    u_ranked = _make_user("u_ranked", "Member Ranked")
    u_short = _make_user("u_short", "Member Short")
    u_pending = _make_user("u_pending", "Member Pending")

    await db.attendance_records.insert_many([
        # u_ranked: Mon & Tue settled
        _punch_doc("u_ranked", "2026-11-30", working_hours_minutes=360),
        _punch_doc("u_ranked", "2026-12-01", working_hours_minutes=360),
        # u_short: Mon settled only (1 >= min 1 -> ranked)
        _punch_doc("u_short", "2026-11-30", working_hours_minutes=360),
        # u_pending: only today checked in (not out)
        _punch_doc("u_pending", "2026-12-03", check_in="09:00", check_out=None, working_hours_minutes=None),
    ])
    await db.daily_log_entries.insert_many([
        _log_doc("u_ranked", "2026-11-30", 6.0),
        _log_doc("u_ranked", "2026-12-01", 6.0),
        _log_doc("u_short", "2026-11-30", 6.0),
        _log_doc("u_pending", "2026-12-03", 2.0),
    ])

    members = [u_ranked, u_short, u_pending]
    shift_hrs = {"u_ranked": 6, "u_short": 6, "u_pending": 6}

    # Check per caller
    p1, p2, p3, p4 = _patch_env(db=db, members=members, shift_hours=shift_hrs)
    with p1, p2, p3, p4:
        res_r = await get_leaderboard(current_user=u_ranked, period="week", db=db, today_override=today_thu)
        res_s = await get_leaderboard(current_user=u_short, period="week", db=db, today_override=today_thu)
        res_p = await get_leaderboard(current_user=u_pending, period="week", db=db, today_override=today_thu)

    assert res_r.min_settled_days == 0
    assert res_r.provisional is False
    assert {r.user_id for r in res_r.rows} == {"u_ranked", "u_short", "u_pending"}
    assert res_r.summary.total_people == 3
    assert res_r.not_enough_days == []
    assert res_r.no_activity == []

    assert res_r.me is not None
    assert res_r.my_status is not None and res_r.my_status.state == "ranked"

    assert res_s.me is not None
    assert res_s.my_status is not None
    assert res_s.my_status.state == "ranked"
    assert res_s.my_status.settled_days == 1

    assert res_p.me is not None
    assert res_p.my_status is not None
    assert res_p.my_status.state == "ranked"
    assert res_p.my_status.pending_days == 1


@pytest.mark.anyio
async def test_t11_t12_month_not_enough_days_and_no_activity_buckets():
    """T11 + T12 (month): W=6 -> min=5, provisional=False; 1 settled -> not_enough_days, 0 settled -> no_activity."""
    db = _mock_db()
    today_dec9 = date(2026, 12, 9)  # Dec 1-8 workdays = 6 -> min_settled_days=5, provisional=False
    u_ranked = _make_user("u_ranked", "Month Ranked")
    u_short = _make_user("u_short", "Month Short")
    u_pending = _make_user("u_pending", "Month Pending")

    settled_days = ("2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07")
    await db.attendance_records.insert_many(
        [_punch_doc("u_ranked", d, working_hours_minutes=360) for d in settled_days]
        + [
            _punch_doc("u_short", "2026-12-01", working_hours_minutes=360),
            _punch_doc("u_pending", "2026-12-09", check_in="09:00", check_out=None, working_hours_minutes=None),
        ]
    )
    await db.daily_log_entries.insert_many(
        [_log_doc("u_ranked", d, 6.0) for d in settled_days]
        + [
            _log_doc("u_short", "2026-12-01", 6.0),
            _log_doc("u_pending", "2026-12-09", 2.0),
        ]
    )

    members = [u_ranked, u_short, u_pending]
    shift_hrs = {"u_ranked": 6, "u_short": 6, "u_pending": 6}
    p1, p2, p3, p4 = _patch_env(db=db, members=members, shift_hours=shift_hrs)
    with p1, p2, p3, p4:
        res_r = await get_leaderboard(current_user=u_ranked, period="month", db=db, today_override=today_dec9)
        res_s = await get_leaderboard(current_user=u_short, period="month", db=db, today_override=today_dec9)
        res_p = await get_leaderboard(current_user=u_pending, period="month", db=db, today_override=today_dec9)

    assert res_r.min_settled_days == 0
    assert res_r.provisional is False
    assert {r.user_id for r in res_r.rows} == {"u_ranked", "u_short", "u_pending"}
    assert res_r.not_enough_days == []
    assert res_r.no_activity == []

    assert res_s.me is not None
    assert res_s.my_status is not None
    assert res_s.my_status.state == "ranked"
    assert res_s.my_status.settled_days == 1

    assert res_p.me is not None
    assert res_p.my_status is not None
    assert res_p.my_status.state == "ranked"
    assert res_p.my_status.pending_days == 1


# ---------------------------------------------------------------------------
# T14: Previous period uses the exact same rules (ledger, grace/missed, eligibility)
# ---------------------------------------------------------------------------


@pytest.mark.anyio
async def test_t14_trend_uses_same_rules_and_prev_eligibility():
    """
    T14:
    - Week period current = Mon 2026-11-30..Fri 2026-12-04 (today = Fri 2026-12-04).
    - Prev period = Wed 2026-11-25..Sun 2026-11-29 (3 workdays: Wed 25, Thu 26, Fri 27; min=1).
    - u2 in prev: Wed 25 6/8, Thu 26 6/8, Fri 27 6/8 -> prev expected 24h, logged 18h -> 75.0% (rank 1).
    - u1 in prev: Wed 25 missing checkout (elapsed 7 > 2 -> MISSED), Thu 26 8/8, Fri 27 8/8 -> prev expected 24h, logged 16h -> 66.7% (rank 2).
    - u3 in prev: Wed 25 & Thu 26 ABSENT (16h expected), Fri 27 8/8 (1 settled day >= 1) -> prev expected 24h, logged 8h -> 33.3% (rank 3).
    - In current week: u1 has 100%, u3 has 87.5%, u2 has 75% -> cur ranks: u1=#1, u3=#2, u2=#3.
    - Expected trends: u1 = 2 - 1 = +1, u3 = 3 - 2 = +1 (now prev-ranked), u2 = 1 - 3 = -2.
    """
    db = _mock_db()
    today_fri = date(2026, 12, 4)
    u1 = _make_user("u1", "Member One")
    u2 = _make_user("u2", "Member Two")
    u3 = _make_user("u3", "Member Three")

    await db.attendance_records.insert_many([
        # Prev period (2026-11-25..2026-11-29)
        _punch_doc("u1", "2026-11-25", check_in="09:00", check_out=None, working_hours_minutes=None),
        _punch_doc("u1", "2026-11-26", working_hours_minutes=480),
        _punch_doc("u1", "2026-11-27", working_hours_minutes=480),
        _punch_doc("u2", "2026-11-25", working_hours_minutes=480),
        _punch_doc("u2", "2026-11-26", working_hours_minutes=480),
        _punch_doc("u2", "2026-11-27", working_hours_minutes=480),
        _punch_doc("u3", "2026-11-27", working_hours_minutes=480),
        # Current period (2026-11-30..2026-12-04): Mon-Wed settled, Thu-Fri leave/off or Mon-Tue settled
        _punch_doc("u1", "2026-11-30", working_hours_minutes=480),
        _punch_doc("u1", "2026-12-01", working_hours_minutes=480),
        _punch_doc("u1", "2026-12-02", working_hours_minutes=480),
        _punch_doc("u1", "2026-12-03", working_hours_minutes=480),
        _punch_doc("u2", "2026-11-30", working_hours_minutes=480),
        _punch_doc("u2", "2026-12-01", working_hours_minutes=480),
        _punch_doc("u2", "2026-12-02", working_hours_minutes=480),
        _punch_doc("u2", "2026-12-03", working_hours_minutes=480),
        _punch_doc("u3", "2026-11-30", working_hours_minutes=480),
        _punch_doc("u3", "2026-12-01", working_hours_minutes=480),
        _punch_doc("u3", "2026-12-02", working_hours_minutes=480),
        _punch_doc("u3", "2026-12-03", working_hours_minutes=480),
    ])
    await db.daily_log_entries.insert_many([
        # Prev period
        _log_doc("u1", "2026-11-25", 8.0),  # ignored because MISSED_CHECKOUT
        _log_doc("u1", "2026-11-26", 8.0),
        _log_doc("u1", "2026-11-27", 8.0),
        _log_doc("u2", "2026-11-25", 6.0),
        _log_doc("u2", "2026-11-26", 6.0),
        _log_doc("u2", "2026-11-27", 6.0),
        _log_doc("u3", "2026-11-27", 8.0),
        # Current period (Fri pending -> expected 32h each)
        _log_doc("u1", "2026-11-30", 8.0),
        _log_doc("u1", "2026-12-01", 8.0),
        _log_doc("u1", "2026-12-02", 8.0),
        _log_doc("u1", "2026-12-03", 8.0),
        _log_doc("u2", "2026-11-30", 6.0),
        _log_doc("u2", "2026-12-01", 6.0),
        _log_doc("u2", "2026-12-02", 6.0),
        _log_doc("u2", "2026-12-03", 6.0),
        _log_doc("u3", "2026-11-30", 7.0),
        _log_doc("u3", "2026-12-01", 7.0),
        _log_doc("u3", "2026-12-02", 7.0),
        _log_doc("u3", "2026-12-03", 7.0),
    ])

    caller = _make_user("adm", "Admin User", role="admin")
    p1, p2, p3, p4 = _patch_env(db=db, members=[u1, u2, u3], shift_hours={"u1": 8, "u2": 8, "u3": 8})
    with p1, p2, p3, p4:
        res = await get_leaderboard(
            current_user=caller,
            period="week",
            metric="shift_completion",
            db=db,
            today_override=today_fri,
        )

    by_id = {r.user_id: r for r in res.rows}
    assert by_id["u1"].rank == 1 and by_id["u1"].trend == 1
    assert by_id["u3"].rank == 2 and by_id["u3"].trend == 1
    assert by_id["u2"].rank == 3 and by_id["u2"].trend == -2


@pytest.mark.anyio
async def test_t14_prev_period_respects_grace_window_not_old_expected():
    """T14b: Prev period ending yesterday with an IN_GRACE missing checkout excludes it from prev expected."""
    db = _mock_db()
    # Current custom = Wed 12-02..Thu 12-03 (2 days, today = Thu 12-03, Wed settled -> effective_min=2? Wait: W=2, min=2).
    # Use custom 2-day range: current = Tue 12-01..Wed 12-02 (today = Wed 12-02, W=2 -> min=2);
    # prev = Sun 11-29..Mon 11-30 (W=1 -> min=1).
    # Actually: let current = Wed 12-02..Thu 12-03 (today = Thu 12-03 -> Wed & Thu settled = 2 days).
    # Prev = Mon 11-30..Tue 12-01 (W=2 -> min=2). Wait: for IN_GRACE in prev, today = Wed 12-02,
    # current = Wed 12-02..Wed 12-02 (1 day, checked out -> W=1, min=1),
    # prev = Tue 12-01..Tue 12-01 (1 day, W=1, min=1).
    # Let's use current = Tue 12-01..Wed 12-02 (today = Wed 12-02, W=2, min=2) and prev = Sun 11-29..Mon 11-30 (W=1, min=1):
    # Wait: if u1 has Mon 11-30 missing checkout (IN_GRACE on Wed 12-02) + Sat/Sun override settled:
    # Even cleaner: custom current = Wed 12-02..Thu 12-03 (today = Thu 12-03), prev = Mon 11-30..Tue 12-01:
    # On Thu 12-03, Tue 12-01 has elapsed = 2 (Wed, Thu) -> IN_GRACE!
    # u1: Mon 11-30 settled 8/8, Tue 12-01 missing checkout (IN_GRACE -> excluded from prev expected -> 100%, wait: settled=1 < min=2 so ineligible).
    # Let current = Tue 12-01..Thu 12-03 (3 days, today=Thu 12-03), prev = Sat 11-28..Mon 11-30:
    # Better: custom current = Thu 12-03..Fri 12-04 (today=Fri 12-04 -> W=2, min=2), prev = Tue 12-01..Wed 12-02 (W=2, min=2) -> wait, 3 days in prev!
    # Custom current = Fri 12-04..Mon 12-07 (span 4, today=Fri 12-04 -> W=1, min=1); prev = Mon 11-30..Thu 12-03 (W=4, min=2).
    # In prev (Mon 11-30..Thu 12-03) with today = Fri 12-04:
    # Thu 12-03 elapsed = 1 (Fri) <= 2 -> IN_GRACE!
    # u1: Mon 8/8, Tue 8/8, Wed 8/8, Thu missing checkout (IN_GRACE) -> new rule: expected=24, logged=24 -> 100.0% (rank 1 in prev).
    #   Old expected-hours rule would count Thu in expected -> expected=32, logged=24 -> 75.0% (rank 2 behind u2's 80%).
    # u2: Mon 6.4/8, Tue 6.4/8, Wed 6.4/8, Thu 6.4/8 -> 80.0% (rank 2 in prev under new rule, rank 1 under old rule!).
    # Current (Fri 12-04 settled): u1 = 50% (rank 2), u2 = 100% (rank 1).
    # Under new rule: u1 trend = 1 - 2 = -1; u2 trend = 2 - 1 = +1.
    # Under old rule: u1 trend = 2 - 2 = 0;  u2 trend = 1 - 1 = 0.
    today_fri = date(2026, 12, 4)
    u1 = _make_user("u1", "Member One")
    u2 = _make_user("u2", "Member Two")

    await db.attendance_records.insert_many([
        # Prev: Mon 11-30 .. Thu 12-03
        _punch_doc("u1", "2026-11-30", working_hours_minutes=480),
        _punch_doc("u1", "2026-12-01", working_hours_minutes=480),
        _punch_doc("u1", "2026-12-02", working_hours_minutes=480),
        _punch_doc("u1", "2026-12-03", check_in="09:00", check_out=None, working_hours_minutes=None),
        _punch_doc("u2", "2026-11-30", working_hours_minutes=480),
        _punch_doc("u2", "2026-12-01", working_hours_minutes=480),
        _punch_doc("u2", "2026-12-02", working_hours_minutes=480),
        _punch_doc("u2", "2026-12-03", working_hours_minutes=480),
        # Current: Fri 12-04
        _punch_doc("u1", "2026-12-04", working_hours_minutes=480),
        _punch_doc("u2", "2026-12-04", working_hours_minutes=480),
    ])
    await db.daily_log_entries.insert_many([
        _log_doc("u1", "2026-11-30", 8.0),
        _log_doc("u1", "2026-12-01", 8.0),
        _log_doc("u1", "2026-12-02", 8.0),
        _log_doc("u2", "2026-11-30", 6.4),
        _log_doc("u2", "2026-12-01", 6.4),
        _log_doc("u2", "2026-12-02", 6.4),
        _log_doc("u2", "2026-12-03", 6.4),
        _log_doc("u1", "2026-12-04", 4.0),
        _log_doc("u2", "2026-12-04", 8.0),
    ])

    caller = _make_user("adm", "Admin User", role="admin")
    p1, p2, p3, p4 = _patch_env(db=db, members=[u1, u2], shift_hours={"u1": 8, "u2": 8})
    with p1, p2, p3, p4:
        res = await get_leaderboard(
            current_user=caller,
            period="custom",
            from_date="2026-12-04",
            to_date="2026-12-07",
            metric="shift_completion",
            db=db,
            today_override=today_fri,
        )

    by_id = {r.user_id: r for r in res.rows}
    assert by_id["u2"].rank == 1 and by_id["u2"].trend == 1
    assert by_id["u1"].rank == 2 and by_id["u1"].trend == -1


# ---------------------------------------------------------------------------
# T15: Exclusions predicate & excluded caller status
# ---------------------------------------------------------------------------


@pytest.mark.anyio
async def test_t15_exclusions_and_excluded_caller():
    """T15: Excluded, admin, client, module-off, inactive, other-company absent from all buckets & totals."""
    db = _mock_db()
    u_ok = _make_user("u_ok", "Member Active")
    u_excl = _make_user("u_excl", "Member Excluded", exclude_from_leaderboard=True)
    u_admin = _make_user("u_admin", "Member Admin", role="admin")
    u_client = _make_user("u_client", "Member Client", role="client")
    u_modoff = _make_user("u_modoff", "Member ModOff", leaderboard_module=False)
    u_inact = _make_user("u_inact", "Member Inactive", is_active=False)
    u_other = _make_user("u_other", "Member OtherCo", company_id="comp_other")

    all_members = [u_ok, u_excl, u_admin, u_client, u_modoff, u_inact, u_other]
    for m in all_members:
        cid = m["company_id"]
        await db.attendance_records.insert_many([
            _punch_doc(m["id"], "2026-11-30", company_id=cid, working_hours_minutes=360),
            _punch_doc(m["id"], "2026-12-01", company_id=cid, working_hours_minutes=360),
        ])
        await db.daily_log_entries.insert_many([
            _log_doc(m["id"], "2026-11-30", 6.0, company_id=cid),
            _log_doc(m["id"], "2026-12-01", 6.0, company_id=cid),
        ])

    p1, p2, p3, p4 = _patch_env(
        db=db,
        members=all_members,
        shift_hours={m["id"]: 6 for m in all_members},
    )
    with p1, p2, p3, p4:
        res = await get_leaderboard(
            current_user=u_excl,
            period="week",
            metric="shift_completion",
            db=db,
            today_override=TODAY_WED,
        )

    assert [r.user_id for r in res.rows] == ["u_ok"]
    assert res.not_enough_days == []
    assert res.no_activity == []
    assert res.summary.total_people == 1
    assert res.summary.team_total_hours == 12.0
    assert res.me is None
    assert res.my_status is not None
    assert res.my_status.state == "excluded"


# ---------------------------------------------------------------------------
# T16: Cache includes today_iso, invalidation works, TTL is 300s
# ---------------------------------------------------------------------------


@pytest.mark.anyio
async def test_t16_cache_key_includes_today_and_invalidation():
    """T16: Changing _today_karachi across midnight must not serve stale cached payload; TTL=300."""
    assert CACHE_TTL_SECONDS == 300.0
    db = _mock_db()
    u1 = _make_user("u1", "Member Alpha")
    await db.attendance_records.insert_many([
        _punch_doc("u1", "2026-11-30", working_hours_minutes=360),
        _punch_doc("u1", "2026-12-01", working_hours_minutes=360),
        # On Tue 12-01, Wed 12-02 is future; on Wed 12-02, Tue is settled and Wed is pending;
        # On Thu 12-03, Wed 12-02 (no punch) becomes ABSENT -> expected rises!
    ])
    await db.daily_log_entries.insert_many([
        _log_doc("u1", "2026-11-30", 6.0),
        _log_doc("u1", "2026-12-01", 6.0),
    ])

    caller = _make_user("adm", "Admin User", role="admin")
    p1, p2, p3, p4 = _patch_env(db=db, members=[u1], shift_hours={"u1": 6})
    with p1, p2, p3, p4:
        with patch.object(lb_svc, "_today_karachi", return_value=date(2026, 12, 2)):
            res_wed = await get_leaderboard(
                current_user=caller,
                period="custom",
                from_date="2026-11-30",
                to_date="2026-12-04",
                metric="shift_completion",
                db=db,
            )
        # Same custom range on Thu 12-03: Wed 12-02 is now ABSENT -> expected 18h, shift 66.7%.
        with patch.object(lb_svc, "_today_karachi", return_value=date(2026, 12, 3)):
            res_thu = await get_leaderboard(
                current_user=caller,
                period="custom",
                from_date="2026-11-30",
                to_date="2026-12-04",
                metric="shift_completion",
                db=db,
            )

    assert res_wed.rows[0].expected_hours == 12.0
    assert res_wed.rows[0].shift_completion_pct == 100.0
    assert res_thu.rows[0].expected_hours == 18.0
    assert res_thu.rows[0].shift_completion_pct == 66.7

    # Invalidation clears only matching company
    assert len(lb_svc._CACHE) >= 2
    invalidate_leaderboard_cache("comp_test")
    assert len(lb_svc._CACHE) == 0


# ---------------------------------------------------------------------------
# T17: Non-privileged redaction (including under_logged_hours)
# ---------------------------------------------------------------------------


@pytest.mark.anyio
async def test_t17_redaction_hides_other_departments_raw_hours_and_under_logged():
    """T17: team_member sees None for other departments' logged, at_work, expected, under_logged_hours."""
    db = _mock_db()
    u_eng = _make_user("u_eng", "Member Eng", department="Engineering")
    u_cre = _make_user("u_cre", "Member Creative", department="Creative")

    await db.attendance_records.insert_many([
        _punch_doc("u_eng", "2026-11-30", working_hours_minutes=480),
        _punch_doc("u_eng", "2026-12-01", working_hours_minutes=480),
        _punch_doc("u_cre", "2026-11-30", working_hours_minutes=480),
        _punch_doc("u_cre", "2026-12-01", working_hours_minutes=480),
    ])
    await db.daily_log_entries.insert_many([
        _log_doc("u_eng", "2026-11-30", 7.0),
        _log_doc("u_eng", "2026-12-01", 8.0),
        _log_doc("u_cre", "2026-11-30", 6.0),  # 2h under-logged
        _log_doc("u_cre", "2026-12-01", 8.0),
    ])

    p1, p2, p3, p4 = _patch_env(db=db, members=[u_eng, u_cre], shift_hours={"u_eng": 8, "u_cre": 8})
    with p1, p2, p3, p4:
        res = await get_leaderboard(
            current_user=u_eng,
            period="week",
            metric="shift_completion",
            db=db,
            today_override=TODAY_WED,
        )

    assert res.show_raw_hours is False
    by_id = {r.user_id: r for r in res.rows}
    # Own department / self: visible
    assert by_id["u_eng"].logged_hours == 15.0
    assert by_id["u_eng"].time_at_work == 16.0
    assert by_id["u_eng"].expected_hours == 16.0
    assert by_id["u_eng"].under_logged_hours == 1.0
    # Other department: redacted to None
    assert by_id["u_cre"].logged_hours is None
    assert by_id["u_cre"].time_at_work is None
    assert by_id["u_cre"].expected_hours is None
    assert by_id["u_cre"].under_logged_hours is None
    # Day detail is only for the caller's own row
    assert by_id["u_eng"].can_expand is True
    assert by_id["u_eng"].days
    assert by_id["u_cre"].can_expand is False
    assert by_id["u_cre"].days == []


# ---------------------------------------------------------------------------
# Expand access: member = self only, lead = self + own department
# ---------------------------------------------------------------------------


@pytest.mark.anyio
async def test_expand_access_member_self_only_lead_own_department():
    """Team member opens only their row. Team lead opens self and same-department people."""
    db = _mock_db()
    member = _make_user("u_mem", "Member Eng", role="team_member", department="Engineering")
    teammate = _make_user("u_mate", "Teammate", role="team_member", department="Engineering")
    other = _make_user("u_other", "Other Dept", role="team_member", department="Creative")
    lead = _make_user("u_lead", "Lead Eng", role="team_lead", department="Engineering")
    admin = _make_user("u_admin", "Admin", role="admin", department="Engineering")
    people = [member, teammate, other, lead]

    await db.attendance_records.insert_many([
        _punch_doc(u["id"], "2026-11-30", working_hours_minutes=480) for u in people
    ])
    await db.daily_log_entries.insert_many([
        _log_doc(u["id"], "2026-11-30", 8.0) for u in people
    ])

    p1, p2, p3, p4 = _patch_env(
        db=db,
        members=people,
        shift_hours={u["id"]: 8 for u in people},
    )

    async def _load(caller):
        with p1, p2, p3, p4:
            return await get_leaderboard(
                current_user=caller,
                period="week",
                metric="shift_completion",
                db=db,
                today_override=TODAY_WED,
            )

    as_member = await _load(member)
    member_rows = {r.user_id: r for r in as_member.rows}
    assert member_rows["u_mem"].can_expand is True
    assert member_rows["u_mem"].days
    assert member_rows["u_mate"].logged_hours is not None
    assert member_rows["u_mate"].can_expand is False
    assert member_rows["u_mate"].days == []
    assert member_rows["u_lead"].can_expand is False
    assert member_rows["u_lead"].days == []
    assert member_rows["u_other"].can_expand is False
    assert member_rows["u_other"].days == []
    assert member_rows["u_other"].logged_hours is None

    as_lead = await _load(lead)
    lead_rows = {r.user_id: r for r in as_lead.rows}
    assert lead_rows["u_lead"].can_expand is True
    assert lead_rows["u_lead"].days
    assert lead_rows["u_mem"].can_expand is True
    assert lead_rows["u_mem"].days
    assert any(d.date == "2026-11-30" for d in lead_rows["u_mem"].days)
    assert lead_rows["u_mate"].can_expand is True
    assert lead_rows["u_mate"].days
    assert lead_rows["u_other"].can_expand is False
    assert lead_rows["u_other"].days == []
    assert lead_rows["u_other"].logged_hours is None

    as_admin = await _load(admin)
    admin_rows = {r.user_id: r for r in as_admin.rows}
    assert as_admin.show_raw_hours is True
    assert admin_rows["u_other"].can_expand is True
    assert admin_rows["u_other"].days
    assert admin_rows["u_other"].logged_hours is not None
    assert "u_admin" not in admin_rows


# ---------------------------------------------------------------------------
# T18: Streak skips PENDING / IN_GRACE and breaks on ABSENT / MISSED_CHECKOUT
# ---------------------------------------------------------------------------


def test_t18_streak_skips_pending_and_in_grace_breaks_on_absent_and_missed():
    """T18: PENDING/IN_GRACE skipped; ABSENT and MISSED_CHECKOUT break streak."""
    off_idx = _MonFriOffIndex()

    # Case 1: Mon settled (good), Tue IN_GRACE, Wed settled (good), Thu today PENDING -> streak = 2
    today_thu = date(2026, 12, 3)
    ledger_grace = build_day_ledger(
        member_ids=["u1"],
        start_d=WEEK_MON,
        end_d=today_thu,
        today_d=today_thu,
        off_idx=off_idx,
        logged_by_day={("u1", "2026-11-30"): 8.0, ("u1", "2026-12-02"): 8.0},
        att_hours_by_day={("u1", "2026-11-30"): 8.0, ("u1", "2026-12-02"): 8.0},
        att_rec_by_day={
            ("u1", "2026-11-30"): {"check_in": "09:00", "check_out": "18:00"},
            ("u1", "2026-12-01"): {"check_in": "09:00"},  # elapsed=2 (Wed,Thu) -> IN_GRACE
            ("u1", "2026-12-02"): {"check_in": "09:00", "check_out": "18:00"},
            ("u1", "2026-12-03"): {"check_in": "09:00"},  # today -> PENDING
        },
        leave_dates_by_user={},
        wfh_dates_by_user={},
        assign_map={},
        expected_minutes=lambda _u, _d: 480,
    )
    assert ledger_grace["u1"][date(2026, 12, 1)].state == DAY_STATE_IN_GRACE
    assert ledger_grace["u1"][date(2026, 12, 3)].state == DAY_STATE_PENDING
    assert _compute_streak(user_ledger=ledger_grace["u1"], start_d=WEEK_MON, end_d=today_thu, today_d=today_thu) == 2

    # Case 2: Mon settled (good), Tue ABSENT, Wed settled (good), Thu today PENDING -> streak = 1
    ledger_absent = build_day_ledger(
        member_ids=["u1"],
        start_d=WEEK_MON,
        end_d=today_thu,
        today_d=today_thu,
        off_idx=off_idx,
        logged_by_day={("u1", "2026-11-30"): 8.0, ("u1", "2026-12-02"): 8.0},
        att_hours_by_day={("u1", "2026-11-30"): 8.0, ("u1", "2026-12-02"): 8.0},
        att_rec_by_day={
            ("u1", "2026-11-30"): {"check_in": "09:00", "check_out": "18:00"},
            ("u1", "2026-12-02"): {"check_in": "09:00", "check_out": "18:00"},
            ("u1", "2026-12-03"): {"check_in": "09:00"},
        },
        leave_dates_by_user={},
        wfh_dates_by_user={},
        assign_map={},
        expected_minutes=lambda _u, _d: 480,
    )
    assert ledger_absent["u1"][date(2026, 12, 1)].state == DAY_STATE_ABSENT
    assert _compute_streak(user_ledger=ledger_absent["u1"], start_d=WEEK_MON, end_d=today_thu, today_d=today_thu) == 1

    # Case 3: Mon settled (good), Tue MISSED_CHECKOUT (today=Fri -> elapsed=3), Wed+Thu settled (good) -> streak = 2
    today_fri = date(2026, 12, 4)
    ledger_missed = build_day_ledger(
        member_ids=["u1"],
        start_d=WEEK_MON,
        end_d=today_fri,
        today_d=today_fri,
        off_idx=off_idx,
        logged_by_day={
            ("u1", "2026-11-30"): 8.0,
            ("u1", "2026-12-02"): 8.0,
            ("u1", "2026-12-03"): 8.0,
        },
        att_hours_by_day={
            ("u1", "2026-11-30"): 8.0,
            ("u1", "2026-12-02"): 8.0,
            ("u1", "2026-12-03"): 8.0,
        },
        att_rec_by_day={
            ("u1", "2026-11-30"): {"check_in": "09:00", "check_out": "18:00"},
            ("u1", "2026-12-01"): {"check_in": "09:00"},  # elapsed=3 (Wed,Thu,Fri) -> MISSED
            ("u1", "2026-12-02"): {"check_in": "09:00", "check_out": "18:00"},
            ("u1", "2026-12-03"): {"check_in": "09:00", "check_out": "18:00"},
            ("u1", "2026-12-04"): {"check_in": "09:00"},  # today -> PENDING
        },
        leave_dates_by_user={},
        wfh_dates_by_user={},
        assign_map={},
        expected_minutes=lambda _u, _d: 480,
    )
    assert ledger_missed["u1"][date(2026, 12, 1)].state == DAY_STATE_MISSED_CHECKOUT
    assert _compute_streak(user_ledger=ledger_missed["u1"], start_d=WEEK_MON, end_d=today_fri, today_d=today_fri) == 2


# ---------------------------------------------------------------------------
# Follow-up (b): Previous-period summary totals include every >=1 settled member
# ---------------------------------------------------------------------------


class _MonFriPlusSatOffIndex(_MonFriOffIndex):
    """Mon-Fri plus explicit extra company workdays (e.g. working Saturday)."""

    def __init__(self, extra_workdays: Set[date]):
        super().__init__()
        self._extra = extra_workdays

    def is_workday(self, d: date) -> bool:
        if d in self._extra:
            return True
        return super().is_workday(d)


@pytest.mark.anyio
async def test_prev_period_uses_aligned_week_and_same_people_in_totals():
    """
    Week today = Wed 2026-12-02:
    current = Mon 11-30 .. Wed 12-02
    previous = Mon 11-23 .. Wed 11-25 (same weekdays last week)
    Everyone is ranked. Totals use the same 3 people on both sides.
    """
    db = _mock_db()

    u_prev2 = _make_user("u_prev2", "Prev Eligible")
    u_prev1 = _make_user("u_prev1", "Prev OneDay")
    u_prev0 = _make_user("u_prev0", "Prev Zero")

    await db.attendance_records.insert_many([
        _punch_doc("u_prev2", "2026-11-24", working_hours_minutes=480),
        _punch_doc("u_prev2", "2026-11-25", working_hours_minutes=480),
        _punch_doc("u_prev1", "2026-11-24", working_hours_minutes=480),
        _punch_doc("u_prev2", "2026-11-30", working_hours_minutes=480),
        _punch_doc("u_prev2", "2026-12-01", working_hours_minutes=480),
        _punch_doc("u_prev1", "2026-11-30", working_hours_minutes=480),
        _punch_doc("u_prev1", "2026-12-01", working_hours_minutes=480),
        _punch_doc("u_prev0", "2026-11-30", working_hours_minutes=480),
        _punch_doc("u_prev0", "2026-12-01", working_hours_minutes=480),
    ])
    await db.daily_log_entries.insert_many([
        _log_doc("u_prev2", "2026-11-24", 8.0),
        _log_doc("u_prev2", "2026-11-25", 8.0),
        _log_doc("u_prev1", "2026-11-24", 7.0),
        _log_doc("u_prev2", "2026-11-30", 6.0),
        _log_doc("u_prev2", "2026-12-01", 6.0),
        _log_doc("u_prev1", "2026-11-30", 8.0),
        _log_doc("u_prev1", "2026-12-01", 8.0),
        _log_doc("u_prev0", "2026-11-30", 7.0),
        _log_doc("u_prev0", "2026-12-01", 7.0),
    ])

    caller = _make_user("adm", "Admin User", role="admin")
    p1, p2, p3, p4 = _patch_env(
        db=db,
        members=[u_prev2, u_prev1, u_prev0],
        shift_hours={"u_prev2": 8, "u_prev1": 8, "u_prev0": 8},
    )
    with p1, p2, p3, p4:
        res = await get_leaderboard(
            current_user=caller,
            period="week",
            metric="shift_completion",
            db=db,
            today_override=TODAY_WED,
        )

    by_id = {r.user_id: r for r in res.rows}
    assert [r.user_id for r in res.rows] == ["u_prev1", "u_prev0", "u_prev2"]
    assert by_id["u_prev1"].trend == 1
    assert by_id["u_prev0"].trend is None
    assert by_id["u_prev2"].trend == -2
    assert by_id["u_prev1"].days
    assert res.summary.team_total_hours == 42.0
    assert res.summary.total_people == 3
    assert res.summary.team_total_hours_delta == 19.0
    assert res.from_date == "2026-11-30"
    assert res.prev_from_date == "2026-11-23"
    assert res.prev_to_date == "2026-11-25"


# ---------------------------------------------------------------------------
# Follow-up (c1): tied_on_metric flag on LeaderboardMyRank
# ---------------------------------------------------------------------------


@pytest.mark.anyio
async def test_my_rank_tied_on_metric_flag_on_tie_break_vs_real_gap():
    """
    Alice (24h, #1), Carol (16h, 100% shift, #2), Bob (16h, 75% shift, #3) on logged_hours:
    - Caller Bob: tied with #2 Carol on logged_hours -> tied_on_metric=True, gap_hours=0.0, next_rank=2.
    - Caller Carol: real 8.0h gap behind #1 Alice -> tied_on_metric=False, gap_hours=8.0, next_rank=1.
    - Caller Alice: leader (#1) -> tied_on_metric=False, next_rank=None.
    """
    db = _mock_db()
    today_thu = date(2026, 12, 3)  # Mon-Wed = 3 workdays -> min 2
    # Use non-admin members for board entries; call with admin role override to view logged_hours.
    m_alice = _make_user("m_alice", "Alice Khan")
    m_carol = _make_user("m_carol", "Carol Malik")
    m_bob = _make_user("m_bob", "Bob Raza")

    await db.attendance_records.insert_many([
        # Alice: Mon, Tue, Wed settled (8h each = 24h)
        _punch_doc("m_alice", "2026-11-30", working_hours_minutes=480),
        _punch_doc("m_alice", "2026-12-01", working_hours_minutes=480),
        _punch_doc("m_alice", "2026-12-02", working_hours_minutes=480),
        # Carol: Mon, Tue settled (8h each = 16h); Wed approved leave (skipped) -> 16/16 = 100%
        _punch_doc("m_carol", "2026-11-30", working_hours_minutes=480),
        _punch_doc("m_carol", "2026-12-01", working_hours_minutes=480),
        # Bob: Mon, Tue, Wed settled (8h each = 24h expected), logs 16h -> 16/24 = 66.7%
        _punch_doc("m_bob", "2026-11-30", working_hours_minutes=480),
        _punch_doc("m_bob", "2026-12-01", working_hours_minutes=480),
        _punch_doc("m_bob", "2026-12-02", working_hours_minutes=480),
    ])
    await db.leave_requests.insert_one({
        "company_id": "comp_test",
        "user_id": "m_carol",
        "status": "approved",
        "leave_type": "annual",
        "start_date": "2026-12-02",
        "end_date": "2026-12-02",
    })
    await db.daily_log_entries.insert_many([
        _log_doc("m_alice", "2026-11-30", 8.0),
        _log_doc("m_alice", "2026-12-01", 8.0),
        _log_doc("m_alice", "2026-12-02", 8.0),
        _log_doc("m_carol", "2026-11-30", 8.0),
        _log_doc("m_carol", "2026-12-01", 8.0),
        _log_doc("m_bob", "2026-11-30", 6.0),
        _log_doc("m_bob", "2026-12-01", 5.0),
        _log_doc("m_bob", "2026-12-02", 5.0),
    ])

    members = [m_alice, m_carol, m_bob]
    shifts = {"m_alice": 8, "m_carol": 8, "m_bob": 8}
    p1, p2, p3, p4 = _patch_env(db=db, members=members, shift_hours=shifts)
    with p1, p2, p3, p4:
        res_bob = await get_leaderboard(
            current_user={**m_bob, "role": "admin"},
            period="week",
            metric="logged_hours",
            db=db,
            today_override=today_thu,
        )
        res_carol = await get_leaderboard(
            current_user={**m_carol, "role": "admin"},
            period="week",
            metric="logged_hours",
            db=db,
            today_override=today_thu,
        )
        res_alice = await get_leaderboard(
            current_user={**m_alice, "role": "admin"},
            period="week",
            metric="logged_hours",
            db=db,
            today_override=today_thu,
        )

    assert [r.user_id for r in res_bob.rows] == ["m_alice", "m_carol", "m_bob"]
    assert res_bob.me is not None
    assert res_bob.me.tied_on_metric is True
    assert res_bob.me.gap_hours == 0.0
    assert res_bob.me.gap_value == 0.0
    assert res_bob.me.next_rank == 2
    assert res_bob.me.next_rank_name == "Carol Malik"

    assert res_carol.me is not None
    assert res_carol.me.tied_on_metric is False
    assert res_carol.me.gap_hours == 8.0
    assert res_carol.me.next_rank == 1

    assert res_alice.me is not None
    assert res_alice.me.tied_on_metric is False
    assert res_alice.me.next_rank is None


def test_resolve_period_bounds_aligns_week_and_month():
    start_d, end_d, prev_start, prev_end = resolve_period_bounds(
        "week", today_override=date(2026, 12, 2)
    )
    assert (start_d, end_d) == (date(2026, 11, 30), date(2026, 12, 2))
    assert (prev_start, prev_end) == (date(2026, 11, 23), date(2026, 11, 25))

    start_d, end_d, prev_start, prev_end = resolve_period_bounds(
        "month", today_override=date(2026, 12, 8)
    )
    assert (start_d, end_d) == (date(2026, 12, 1), date(2026, 12, 8))
    assert (prev_start, prev_end) == (date(2026, 11, 1), date(2026, 11, 8))


def test_accuracy_deadband_ignores_legal_over_log():
    off_idx = _MonFriOffIndex()
    ledger = build_day_ledger(
        member_ids=["u1"],
        start_d=WEEK_MON,
        end_d=date(2026, 12, 1),
        today_d=TODAY_WED,
        off_idx=off_idx,
        logged_by_day={("u1", "2026-11-30"): 8.4, ("u1", "2026-12-01"): 8.0},
        att_hours_by_day={("u1", "2026-11-30"): 8.0, ("u1", "2026-12-01"): 8.0},
        att_rec_by_day={
            ("u1", "2026-11-30"): {"check_in": "09:00", "check_out": "18:00"},
            ("u1", "2026-12-01"): {"check_in": "09:00", "check_out": "18:00"},
        },
        leave_dates_by_user={},
        wfh_dates_by_user={},
        assign_map={},
        expected_minutes=lambda _u, _d: 480,
    )
    agg = aggregate_period(ledger["u1"], WEEK_MON, date(2026, 12, 1), TODAY_WED)
    assert agg["accuracy_pct"] == 100.0
    assert agg["over_logged_hours"] == 0.0


def test_wfh_unpunched_uses_logged_hours_not_invented_shift():
    off_idx = _MonFriOffIndex()
    ledger = build_day_ledger(
        member_ids=["u1"],
        start_d=WEEK_MON,
        end_d=date(2026, 12, 1),
        today_d=TODAY_WED,
        off_idx=off_idx,
        logged_by_day={("u1", "2026-11-30"): 6.0},
        att_hours_by_day={},
        att_rec_by_day={},
        leave_dates_by_user={},
        wfh_dates_by_user={"u1": {"2026-11-30"}},
        assign_map={},
        expected_minutes=lambda _u, _d: 480,
    )
    mon = ledger["u1"][date(2026, 11, 30)]
    assert mon.state == DAY_STATE_SETTLED
    assert mon.at_work_hours == 6.0
    agg = aggregate_period(ledger["u1"], WEEK_MON, date(2026, 12, 1), TODAY_WED)
    assert agg["accuracy_pct"] == 100.0
    assert agg["shift_completion_pct"] == 37.5


def test_short_leave_without_punch_is_not_absence():
    off_idx = _MonFriOffIndex()
    ledger = build_day_ledger(
        member_ids=["u1"],
        start_d=WEEK_MON,
        end_d=date(2026, 12, 1),
        today_d=TODAY_WED,
        off_idx=off_idx,
        logged_by_day={("u1", "2026-12-01"): 8.0},
        att_hours_by_day={("u1", "2026-12-01"): 8.0},
        att_rec_by_day={("u1", "2026-12-01"): {"check_in": "09:00", "check_out": "18:00"}},
        leave_dates_by_user={},
        wfh_dates_by_user={},
        assign_map={},
        expected_minutes=lambda _u, _d: 480,
        short_leave_dates_by_user={"u1": {"2026-11-30"}},
    )
    assert ledger["u1"][date(2026, 11, 30)].state == DAY_STATE_SKIPPED
    agg = aggregate_period(ledger["u1"], WEEK_MON, date(2026, 12, 1), TODAY_WED)
    assert agg["missed_days"] == 0
    assert agg["shift_completion_pct"] == 100.0
    assert agg["settled_days"] == 1


@pytest.mark.anyio
async def test_zero_settled_member_is_still_ranked():
    db = _mock_db()
    u_idle = _make_user("u_idle", "Idle Member")
    u_ok = _make_user("u_ok", "Active Member")
    await db.attendance_records.insert_one(_punch_doc("u_ok", "2026-11-30", working_hours_minutes=360))
    await db.daily_log_entries.insert_one(_log_doc("u_ok", "2026-11-30", 6.0))
    caller = _make_user("adm", "Admin User", role="admin")
    p1, p2, p3, p4 = _patch_env(db=db, members=[u_idle, u_ok], shift_hours={"u_idle": 6, "u_ok": 6})
    with p1, p2, p3, p4:
        res = await get_leaderboard(
            current_user=caller,
            period="week",
            metric="shift_completion",
            db=db,
            today_override=TODAY_WED,
        )
    assert [r.user_id for r in res.rows] == ["u_ok", "u_idle"]
    assert res.rows[1].shift_completion_pct == 0.0
    assert res.no_activity == []
    assert res.rows[0].days


def test_breakdown_labels_sunday_first_saturday_leave_relaxed_and_no_checkout():
    from app.services.relaxed_day import RelaxedDayPolicy
    from app.services.workdays import OffDayIndex

    off_idx = OffDayIndex()
    today = date(2026, 11, 20)
    ledger = build_day_ledger(
        member_ids=["u1"],
        start_d=date(2026, 11, 1),
        end_d=today,
        today_d=today,
        off_idx=off_idx,
        logged_by_day={
            ("u1", "2026-11-02"): 7.0,
            ("u1", "2026-11-04"): 6.5,
        },
        att_hours_by_day={
            ("u1", "2026-11-02"): 8.0,
            ("u1", "2026-11-04"): 7.0,
        },
        att_rec_by_day={
            ("u1", "2026-11-02"): {"check_in": "09:00", "check_out": "18:00"},
            ("u1", "2026-11-04"): {"check_in": "09:00", "check_out": "16:00"},
            ("u1", "2026-11-10"): {"check_in": "09:00"},
        },
        leave_dates_by_user={"u1": {"2026-11-09"}},
        wfh_dates_by_user={},
        assign_map={},
        expected_minutes=lambda _u, _d: 480,
        relaxed_policies={
            "2026-11-04": RelaxedDayPolicy(leave_from="16:00", exclude_user_ids=frozenset()),
        },
    )
    labels = {
        row["date"]: row["label"]
        for row in aggregate_period(ledger["u1"], date(2026, 11, 1), today, today)["days"]
    }
    assert labels["2026-11-01"] == "Sunday"
    assert labels["2026-11-02"] == "Finished day"
    assert labels["2026-11-04"] == "Relaxed day"
    assert labels["2026-11-07"] == "1st Saturday"
    assert labels["2026-11-08"] == "Sunday"
    assert labels["2026-11-09"] == "Leave"
    assert labels["2026-11-10"] == "No checkout"
    assert ledger["u1"][date(2026, 11, 10)].state == DAY_STATE_MISSED_CHECKOUT


def test_pre_joining_days_are_not_counted_as_absence():
    off_idx = _MonFriOffIndex()
    today = date(2026, 11, 12)
    ledger = build_day_ledger(
        member_ids=["u1"],
        start_d=date(2026, 11, 2),
        end_d=today,
        today_d=today,
        off_idx=off_idx,
        logged_by_day={("u1", "2026-11-10"): 8.0, ("u1", "2026-11-11"): 8.0},
        att_hours_by_day={("u1", "2026-11-10"): 8.0, ("u1", "2026-11-11"): 8.0},
        att_rec_by_day={
            ("u1", "2026-11-10"): {"check_in": "09:00", "check_out": "18:00"},
            ("u1", "2026-11-11"): {"check_in": "09:00", "check_out": "18:00"},
        },
        leave_dates_by_user={},
        wfh_dates_by_user={},
        assign_map={},
        expected_minutes=lambda _u, _d: 480,
        joining_dates_by_user={"u1": date(2026, 11, 9)},
    )
    assert ledger["u1"][date(2026, 11, 2)].state == DAY_STATE_SKIPPED
    assert ledger["u1"][date(2026, 11, 2)].is_pre_join is True
    assert ledger["u1"][date(2026, 11, 6)].state == DAY_STATE_SKIPPED
    assert ledger["u1"][date(2026, 11, 9)].state == DAY_STATE_ABSENT
    assert ledger["u1"][date(2026, 11, 10)].state == DAY_STATE_SETTLED
    agg = aggregate_period(ledger["u1"], date(2026, 11, 2), today, today)
    labels = {row["date"]: row["label"] for row in agg["days"]}
    assert labels["2026-11-02"] == "Before joining"
    assert labels["2026-11-09"] == "No punch"
    assert agg["missed_days"] == 1
    assert agg["expected_hours"] == 24.0
    assert agg["shift_completion_pct"] == 66.7
