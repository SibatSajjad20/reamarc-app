"""Tests for the Leaderboard module (mongomock only, never Atlas)."""
from __future__ import annotations

from datetime import date
from typing import Any, Dict, List
from unittest.mock import patch

import mongomock
import pytest
from fastapi.testclient import TestClient

from app.config import settings
from app.core.security import get_current_user
from app.core.tenant import TenantDB, tenant_scope
from app.main import app
from app.services.leaderboard_service import (
    LOG_GAP_MATCH_HOURS,
    get_leaderboard,
    invalidate_leaderboard_cache,
    resolve_period_bounds,
)


class _AsyncCursor:
    def __init__(self, docs: List[Dict[str, Any]]):
        self._docs = list(docs)

    def sort(self, key_or_list, direction=None):
        if isinstance(key_or_list, str):
            pairs = [(key_or_list, direction or 1)]
        else:
            pairs = list(key_or_list)
        for field, d in reversed(pairs):
            self._docs.sort(key=lambda x: str(x.get(field) or ""), reverse=(d < 0))
        return self

    async def to_list(self, length=None):
        if length is None:
            return list(self._docs)
        return list(self._docs[:length])

    def __aiter__(self):
        self._iter = iter(self._docs)
        return self

    async def __anext__(self):
        try:
            return next(self._iter)
        except StopIteration:
            raise StopAsyncIteration


class _AsyncCollection:
    def __init__(self, sync_coll):
        self._coll = sync_coll

    def find(self, filt=None, projection=None, *args, **kwargs):
        return _AsyncCursor(list(self._coll.find(filt or {}, projection)))

    async def find_one(self, filt=None, projection=None, *args, **kwargs):
        return self._coll.find_one(filt or {}, projection)

    def aggregate(self, pipeline, *args, **kwargs):
        return _AsyncCursor(list(self._coll.aggregate(pipeline)))

    async def count_documents(self, filt=None, *args, **kwargs):
        return self._coll.count_documents(filt or {})

    async def insert_one(self, doc, *args, **kwargs):
        return self._coll.insert_one(doc)

    async def insert_many(self, docs, *args, **kwargs):
        return self._coll.insert_many(docs)

    async def update_one(self, filt, update, upsert=False, *args, **kwargs):
        return self._coll.update_one(filt, update, upsert=upsert)

    async def find_one_and_update(self, filt, update, return_document=False, *args, **kwargs):
        from pymongo import ReturnDocument
        rd = ReturnDocument.AFTER if return_document else ReturnDocument.BEFORE
        return self._coll.find_one_and_update(filt, update, return_document=rd)


class _AsyncMockDB:
    def __init__(self):
        self._client = mongomock.MongoClient()
        self._db = self._client["leaderboard_test_db"]

    def __getattr__(self, name: str):
        if name.startswith("_"):
            return getattr(self._db, name)
        return _AsyncCollection(self._db[name])

    def __getitem__(self, name: str):
        return _AsyncCollection(self._db[name])


def _seed_sample_db():
    raw_db = _AsyncMockDB()
    # Company A users
    raw_db._db.users.insert_many([
        {
            "id": "u_alice",
            "company_id": "comp_a",
            "full_name": "Alice Khan",
            "email": "alice@compa.com",
            "role": "team_lead",
            "department": "Creative",
            "primary_department": "Creative",
            "is_active": True,
        },
        {
            "id": "u_bob",
            "company_id": "comp_a",
            "full_name": "Bob Raza",
            "email": "bob@compa.com",
            "role": "team_member",
            "department": "Engineering",
            "primary_department": "Engineering",
            "is_active": True,
        },
        {
            "id": "u_carol",
            "company_id": "comp_a",
            "full_name": "Carol Malik",
            "email": "carol@compa.com",
            "role": "team_member",
            "department": "Creative",
            "primary_department": "Creative",
            "is_active": True,
        },
        {
            "id": "u_dave_inactive",
            "company_id": "comp_a",
            "full_name": "Dave Inactive",
            "email": "dave@compa.com",
            "role": "team_member",
            "department": "Creative",
            "primary_department": "Creative",
            "is_active": False,
        },
        {
            "id": "u_client",
            "company_id": "comp_a",
            "full_name": "Client User",
            "email": "client@compa.com",
            "role": "client",
            "department": "General",
            "is_active": True,
        },
        # Company B user (must NEVER appear for Company A)
        {
            "id": "u_other_co",
            "company_id": "comp_b",
            "full_name": "Zara CompB",
            "email": "zara@compb.com",
            "role": "team_member",
            "department": "Creative",
            "primary_department": "Creative",
            "is_active": True,
        },
    ])

    # Current week: Mon 2026-11-23 .. Wed 2026-11-25 (3 days)
    # Previous equal period: Fri 2026-11-20 .. Sun 2026-11-22 (3 days)
    raw_db._db.daily_log_entries.insert_many([
        # Current period:
        # Alice: 8 + 8 + 8 = 24h
        {"company_id": "comp_a", "user_id": "u_alice", "date": "2026-11-23", "hours_utilized": 8.0},
        {"company_id": "comp_a", "user_id": "u_alice", "date": "2026-11-24", "hours_utilized": 8.0},
        {"company_id": "comp_a", "user_id": "u_alice", "date": "2026-11-25", "hours_utilized": 8.0},
        # Bob: 6 + 6 + 6 = 18h
        {"company_id": "comp_a", "user_id": "u_bob", "date": "2026-11-23", "hours_utilized": 6.0},
        {"company_id": "comp_a", "user_id": "u_bob", "date": "2026-11-24", "hours_utilized": 6.0},
        {"company_id": "comp_a", "user_id": "u_bob", "date": "2026-11-25", "hours_utilized": 6.0},
        # Carol: 18h (tied with Bob on logged_hours; Bob comes before Carol alphabetically)
        {"company_id": "comp_a", "user_id": "u_carol", "date": "2026-11-23", "hours_utilized": 9.0},
        {"company_id": "comp_a", "user_id": "u_carol", "date": "2026-11-24", "hours_utilized": 9.0},
        # Inactive Dave & Company B Zara have huge hours (must be excluded!)
        {"company_id": "comp_a", "user_id": "u_dave_inactive", "date": "2026-11-23", "hours_utilized": 50.0},
        {"company_id": "comp_b", "user_id": "u_other_co", "date": "2026-11-23", "hours_utilized": 99.0},
        # Previous period (2026-11-20..2026-11-22):
        # Bob had 20h (#1), Alice had 10h (#2), Carol had 5h (#3)
        {"company_id": "comp_a", "user_id": "u_bob", "date": "2026-11-20", "hours_utilized": 20.0},
        {"company_id": "comp_a", "user_id": "u_alice", "date": "2026-11-20", "hours_utilized": 10.0},
        {"company_id": "comp_a", "user_id": "u_carol", "date": "2026-11-20", "hours_utilized": 5.0},
    ])

    raw_db._db.attendance_records.insert_many([
        # Alice: 3 days * 8h = 24h at work (100% accuracy, 3d streak)
        {"company_id": "comp_a", "user_id": "u_alice", "date": "2026-11-23", "check_in": "09:30", "check_out": "18:30", "work_hours": 8.0},
        {"company_id": "comp_a", "user_id": "u_alice", "date": "2026-11-24", "check_in": "09:30", "check_out": "18:30", "work_hours": 8.0},
        {"company_id": "comp_a", "user_id": "u_alice", "date": "2026-11-25", "check_in": "09:30", "check_out": "18:30", "work_hours": 8.0},
        # Bob: 3 days * 10h = 30h at work (18/30 = 60% accuracy, #1 on time_at_work)
        {"company_id": "comp_a", "user_id": "u_bob", "date": "2026-11-23", "check_in": "09:00", "check_out": "20:00", "work_hours": 10.0},
        {"company_id": "comp_a", "user_id": "u_bob", "date": "2026-11-24", "check_in": "09:00", "check_out": "20:00", "work_hours": 10.0},
        {"company_id": "comp_a", "user_id": "u_bob", "date": "2026-11-25", "check_in": "09:00", "check_out": "20:00", "work_hours": 10.0},
        # Carol: 2 days checked out (8h each = 16h), 3rd day NO CHECKOUT -> counts 0 and flagged!
        {"company_id": "comp_a", "user_id": "u_carol", "date": "2026-11-23", "check_in": "09:30", "check_out": "18:30", "work_hours": 8.0},
        {"company_id": "comp_a", "user_id": "u_carol", "date": "2026-11-24", "check_in": "09:30", "check_out": "18:30", "work_hours": 8.0},
        {"company_id": "comp_a", "user_id": "u_carol", "date": "2026-11-25", "check_in": "09:30", "check_out": None, "work_hours": 9.5},
        # Previous period attendance (2026-11-20) so previous-period logs are compare_ready
        {"company_id": "comp_a", "user_id": "u_bob", "date": "2026-11-20", "check_in": "09:00", "check_out": "20:00", "work_hours": 10.0},
        {"company_id": "comp_a", "user_id": "u_alice", "date": "2026-11-20", "check_in": "09:00", "check_out": "20:00", "work_hours": 10.0},
        {"company_id": "comp_a", "user_id": "u_carol", "date": "2026-11-20", "check_in": "09:30", "check_out": "18:30", "work_hours": 8.0},
        # Company B attendance
        {"company_id": "comp_b", "user_id": "u_other_co", "date": "2026-11-23", "check_in": "09:00", "check_out": "21:00", "work_hours": 12.0},
    ])

    return raw_db


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.fixture(autouse=True)
def _clear_cache():
    invalidate_leaderboard_cache()
    yield
    invalidate_leaderboard_cache()


def test_period_boundaries_in_karachi():
    # Wednesday 2026-11-25 -> week starts Monday 2026-11-23 (3 days); prev = 2026-11-20..2026-11-22
    s, e, ps, pe = resolve_period_bounds("week", today_override=date(2026, 11, 25))
    assert (s.isoformat(), e.isoformat()) == ("2026-11-23", "2026-11-25")
    assert (ps.isoformat(), pe.isoformat()) == ("2026-11-20", "2026-11-22")

    # Month starts 1st of month
    s, e, ps, pe = resolve_period_bounds("month", today_override=date(2026, 11, 10))
    assert (s.isoformat(), e.isoformat()) == ("2026-11-01", "2026-11-10")
    assert (ps.isoformat(), pe.isoformat()) == ("2026-10-22", "2026-10-31")

    # Custom 93 days inclusive is allowed; 94 days rejected
    s, e, _, _ = resolve_period_bounds("custom", "2026-08-01", "2026-11-01")
    assert (e - s).days + 1 == 93

    with pytest.raises(Exception) as exc_info:
        resolve_period_bounds("custom", "2026-08-01", "2026-11-02")
    assert getattr(exc_info.value, "status_code", None) == 400


@pytest.mark.anyio
async def test_ranking_metrics_ties_no_checkout_and_department_filter():
    raw_db = _seed_sample_db()
    tdb = TenantDB(raw_db)
    caller = {"id": "u_bob", "company_id": "comp_a", "role": "admin", "company_modules": ["leaderboard"]}

    with patch("app.services.workdays.get_database", return_value=tdb):
        # 1. Logged hours: Alice (24h, #1); Bob & Carol tie on 18h -> tie-break on shift %:
        #    Carol 16/16 = 100% (Wed is today & not checked out -> PENDING, excluded) beats Bob 18/24 = 75%.
        res = await get_leaderboard(
            current_user=caller,
            period="week",
            metric="logged_hours",
            db=tdb,
            today_override=date(2026, 11, 25),
        )
        assert [r.user_id for r in res.rows] == ["u_alice", "u_carol", "u_bob"]
        assert [r.rank for r in res.rows] == [1, 2, 3]
        # Trend: previous window Fri 11-20..Sun 11-22 has 2 company workdays (Fri + working Sat) so its
        # minimum is 2 settled days; everyone has only Fri -> nobody eligible in prev -> trend 0.
        assert [r.trend for r in res.rows] == [0, 0, 0]
        # No-checkout day on Carol counted as 0 (16h, NOT 25.5h) and flagged
        carol = next(r for r in res.rows if r.user_id == "u_carol")
        assert carol.time_at_work == 16.0
        # Wed 11-25 is *today* with no checkout -> PENDING (not yet a missing checkout)
        assert carol.missing_checkout_days == 0
        assert carol.pending_days == 1
        assert carol.settled_days == 2
        # Symmetric accuracy penalizes Carol's +2h over-log (18h logged vs 16h at_work -> 87.5%)
        assert carol.accuracy_pct == 87.5
        assert carol.over_logged_hours == 2.0
        # Caller sticky rank info
        assert res.me is not None
        assert res.me.row.user_id == "u_bob"
        # Bob is #3, tied with #2 Carol on hours (lost on the shift-% tie-break) -> 0h gap
        assert res.me.row.rank == 3
        assert res.me.next_rank == 2
        assert res.me.next_rank_name == "Carol Malik"
        assert res.me.gap_hours == 0.0
        # No sensitive fields in serialized payload
        dumped = res.model_dump()
        for row in dumped["rows"]:
            assert "email" not in row
            assert "hashed_password" not in row

        # 2. Time at work: Bob (30h, #1), Alice (24h, #2), Carol (16h, #3)
        res_work = await get_leaderboard(
            current_user=caller,
            period="week",
            metric="time_at_work",
            db=tdb,
            today_override=date(2026, 11, 25),
        )
        assert [r.user_id for r in res_work.rows] == ["u_bob", "u_alice", "u_carol"]
        assert [r.rank for r in res_work.rows] == [1, 2, 3]

        # 3. Symmetric Accuracy %: Alice (100%, #1), Carol (87.5%, #2), Bob (60%, #3)
        res_acc = await get_leaderboard(
            current_user=caller,
            period="week",
            metric="accuracy",
            db=tdb,
            today_override=date(2026, 11, 25),
        )
        assert [r.user_id for r in res_acc.rows] == ["u_alice", "u_carol", "u_bob"]
        assert [r.rank for r in res_acc.rows] == [1, 2, 3]

        # 4. Department filter: Creative -> Alice & Carol only
        res_dept = await get_leaderboard(
            current_user=caller,
            period="week",
            department="Creative",
            metric="logged_hours",
            db=tdb,
            today_override=date(2026, 11, 25),
        )
        assert [r.user_id for r in res_dept.rows] == ["u_alice", "u_carol"]
        assert "Engineering" in res_dept.departments
        assert "Creative" in res_dept.departments
        assert res_dept.summary.total_people == 2


@pytest.mark.anyio
async def test_cross_company_isolation_and_deactivated_exclusion():
    raw_db = _seed_sample_db()
    tdb = TenantDB(raw_db)
    caller_a = {"id": "u_alice", "company_id": "comp_a", "role": "admin", "company_modules": ["leaderboard"]}

    # Test with MULTI_TENANT_ENABLED=True and False
    for multi_flag in (True, False):
        invalidate_leaderboard_cache()
        object.__setattr__(settings, "MULTI_TENANT_ENABLED", multi_flag)
        with patch("app.services.workdays.get_database", return_value=tdb):
            with tenant_scope(company_id="comp_a", user_id="u_alice"):
                res = await get_leaderboard(
                    current_user=caller_a,
                    period="week",
                    metric="logged_hours",
                    db=tdb,
                    today_override=date(2026, 11, 25),
                )
        returned_ids = {r.user_id for r in res.rows}
        assert "u_other_co" not in returned_ids
        assert "u_dave_inactive" not in returned_ids
        assert "u_client" not in returned_ids
        assert returned_ids == {"u_alice", "u_bob", "u_carol"}


@pytest.mark.anyio
async def test_streak_skips_off_days_and_leaves():
    raw_db = _AsyncMockDB()
    tdb = TenantDB(raw_db)
    raw_db._db.users.insert_one({
        "id": "u_s",
        "company_id": "comp_a",
        "full_name": "Streak User",
        "role": "team_member",
        "department": "Engineering",
        "is_active": True,
    })
    # Thu 2026-11-19 (matched), Fri 2026-11-20 (approved leave), Sat 2026-11-21 (matched),
    # Sun 2026-11-22 (off day), Mon 2026-11-23 (matched within LOG_GAP_MATCH_HOURS)
    raw_db._db.attendance_records.insert_many([
        {"company_id": "comp_a", "user_id": "u_s", "date": "2026-11-19", "check_in": "09:30", "check_out": "18:30", "work_hours": 8.0},
        {"company_id": "comp_a", "user_id": "u_s", "date": "2026-11-21", "check_in": "09:30", "check_out": "18:30", "work_hours": 8.0},
        {"company_id": "comp_a", "user_id": "u_s", "date": "2026-11-23", "check_in": "09:30", "check_out": "18:30", "work_hours": 8.0},
    ])
    raw_db._db.daily_log_entries.insert_many([
        {"company_id": "comp_a", "user_id": "u_s", "date": "2026-11-19", "hours_utilized": 8.0},
        {"company_id": "comp_a", "user_id": "u_s", "date": "2026-11-21", "hours_utilized": 8.0},
        {"company_id": "comp_a", "user_id": "u_s", "date": "2026-11-23", "hours_utilized": round(8.0 - LOG_GAP_MATCH_HOURS, 2)},
    ])
    raw_db._db.leave_requests.insert_one({
        "company_id": "comp_a",
        "user_id": "u_s",
        "status": "approved",
        "leave_type": "annual",
        "start_date": "2026-11-20",
        "end_date": "2026-11-20",
    })

    caller = {"id": "u_s", "company_id": "comp_a", "role": "team_member", "company_modules": ["leaderboard"]}
    with patch("app.services.workdays.get_database", return_value=tdb):
        res = await get_leaderboard(
            current_user=caller,
            period="custom",
            from_date="2026-11-19",
            to_date="2026-11-23",
            db=tdb,
            today_override=date(2026, 11, 23),
        )
    assert res.rows[0].streak == 3


def test_http_flag_off_and_range_cap():
    raw_db = _seed_sample_db()
    tdb = TenantDB(raw_db)
    client = TestClient(app)

    # 1. Flag off by default (company_modules=None) -> 403
    app.dependency_overrides[get_current_user] = lambda: {
        "id": "u_alice",
        "company_id": "comp_a",
        "role": "admin",
        "company_modules": None,
    }
    try:
        with patch("app.routers.leaderboard.get_database", return_value=tdb):
            resp = client.get("/api/v1/leaderboard?period=week")
        assert resp.status_code == 403
        assert resp.json()["detail"]["code"] == "module_disabled"

        # 2. Flag on -> 200 and >93 days -> 400
        app.dependency_overrides[get_current_user] = lambda: {
            "id": "u_alice",
            "company_id": "comp_a",
            "role": "team_member",
            "company_modules": ["daily_log", "leaderboard"],
        }
        with patch("app.routers.leaderboard.get_database", return_value=tdb), patch(
            "app.services.workdays.get_database", return_value=tdb
        ):
            ok = client.get("/api/v1/leaderboard?period=custom&from=2026-11-23&to=2026-11-25")
            assert ok.status_code == 200
            body = ok.json()
            assert len(body["rows"]) == 3
            assert all("email" not in r for r in body["rows"])

            too_long = client.get("/api/v1/leaderboard?period=custom&from=2026-08-01&to=2026-11-05")
            assert too_long.status_code == 400
    finally:
        app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.anyio
async def test_excluded_members_and_no_activity_and_department_all():
    raw_db = _seed_sample_db()
    # Mark Alice as excluded from leaderboard, add an inactive-this-period user, and set Bob's dept to "All"
    raw_db._db.users.update_one({"id": "u_alice"}, {"$set": {"exclude_from_leaderboard": True}})
    raw_db._db.users.update_one(
        {"id": "u_bob"},
        {"$set": {"department": "All", "primary_department": "All", "departments": ["All"]}},
    )
    raw_db._db.users.insert_one({
        "id": "u_idle",
        "company_id": "comp_a",
        "full_name": "Idle Member",
        "role": "team_member",
        "department": "Engineering",
        "primary_department": "Engineering",
        "is_active": True,
    })

    tdb = TenantDB(raw_db)
    # Caller is excluded Alice -> must get me=None and not appear in rows/totals/top_department
    caller_excluded = {
        "id": "u_alice",
        "company_id": "comp_a",
        "role": "admin",
        "company_modules": ["leaderboard"],
    }
    with patch("app.services.workdays.get_database", return_value=tdb):
        res = await get_leaderboard(
            current_user=caller_excluded,
            period="week",
            metric="logged_hours",
            db=tdb,
            today_override=date(2026, 11, 25),
        )

    ranked_ids = [r.user_id for r in res.rows]
    assert "u_alice" not in ranked_ids
    assert "u_idle" not in ranked_ids
    # Bob & Carol tie on 18h; Carol wins the shift-% tie-break (100% vs 75%)
    assert ranked_ids == ["u_carol", "u_bob"]
    assert res.me is None
    # Excluded Alice must not leak into any bucket
    assert "u_alice" not in [m.user_id for m in res.not_enough_days]
    assert "u_alice" not in [m.user_id for m in res.no_activity]
    assert res.my_status is not None and res.my_status.state == "excluded"

    # Excluded Alice's 24h must NOT be in team_total_hours (Bob 18h + Carol 18h = 36h)
    assert res.summary.team_total_hours == 36.0
    assert res.summary.total_people == 2
    assert res.summary.avg_hours_per_person == 18.0
    # Top department should be Creative (Carol 18h), NOT Alice's 42h and NOT "All"
    assert res.summary.top_department is not None
    assert res.summary.top_department.name == "Creative"
    assert res.summary.top_department.hours == 18.0

    # Bob's "All" department must render as "—" and never appear in departments dropdown
    bob = next(r for r in res.rows if r.user_id == "u_bob")
    assert bob.department == "—"
    assert "All" not in res.departments
    assert "—" not in res.departments

    # Idle member (0 logged, 0 at_work) goes into no_activity, not ranked
    assert [m.user_id for m in res.no_activity] == ["u_idle"]


@pytest.mark.anyio
async def test_streak_survives_unfinished_today():
    raw_db = _AsyncMockDB()
    tdb = TenantDB(raw_db)
    raw_db._db.users.insert_one({
        "id": "u_midday",
        "company_id": "comp_a",
        "full_name": "Midday Worker",
        "role": "team_member",
        "department": "Engineering",
        "is_active": True,
    })
    # Thu Nov 26 & Fri Nov 27 matched; Today Sat Nov 28 has no log/checkout yet -> streak must be 2, not 0!
    raw_db._db.attendance_records.insert_many([
        {"company_id": "comp_a", "user_id": "u_midday", "date": "2026-11-26", "check_in": "09:30", "check_out": "18:30", "work_hours": 8.0},
        {"company_id": "comp_a", "user_id": "u_midday", "date": "2026-11-27", "check_in": "09:30", "check_out": "18:30", "work_hours": 8.0},
    ])
    raw_db._db.daily_log_entries.insert_many([
        {"company_id": "comp_a", "user_id": "u_midday", "date": "2026-11-26", "hours_utilized": 8.0},
        {"company_id": "comp_a", "user_id": "u_midday", "date": "2026-11-27", "hours_utilized": 8.0},
    ])
    caller = {"id": "u_midday", "company_id": "comp_a", "role": "team_member", "company_modules": ["leaderboard"]}
    with patch("app.services.workdays.get_database", return_value=tdb):
        res = await get_leaderboard(
            current_user=caller,
            period="week",
            db=tdb,
            today_override=date(2026, 11, 28),
        )
    assert res.rows[0].streak == 2


def test_non_admin_cannot_set_exclude_from_leaderboard():
    raw_db = _seed_sample_db()
    tdb = TenantDB(raw_db)
    client = TestClient(app)

    # HR user (non-admin) attempting to toggle exclude_from_leaderboard -> 403
    app.dependency_overrides[get_current_user] = lambda: {
        "id": "u_hr",
        "company_id": "comp_a",
        "role": "hr",
        "company_modules": ["daily_log", "leaderboard"],
    }
    try:
        with patch("app.routers.admin.get_database", return_value=tdb):
            res_hr = client.patch(
                "/api/v1/admin/members/u_bob",
                json={"exclude_from_leaderboard": True},
            )
        assert res_hr.status_code == 403

        # Admin user -> 200 and persisted
        app.dependency_overrides[get_current_user] = lambda: {
            "id": "u_admin",
            "company_id": "comp_a",
            "role": "admin",
            "company_modules": ["daily_log", "leaderboard"],
        }
        with patch("app.routers.admin.get_database", return_value=tdb):
            res_admin = client.patch(
                "/api/v1/admin/members/u_bob",
                json={"exclude_from_leaderboard": True},
            )
        assert res_admin.status_code == 200
        assert res_admin.json()["exclude_from_leaderboard"] is True
        saved = raw_db._db.users.find_one({"id": "u_bob"})
        assert saved["exclude_from_leaderboard"] is True
    finally:
        app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.anyio
async def test_admins_never_included_and_access_leaderboard_switch_controls_membership():
    raw_db = _seed_sample_db()
    # Add an admin and an operations user with high logged hours
    raw_db._db.users.insert_many([
        {
            "id": "u_admin_boss",
            "company_id": "comp_a",
            "full_name": "Faizan Admin",
            "role": "admin",
            "department": "All",
            "is_active": True,
        },
        {
            "id": "u_ops_user",
            "company_id": "comp_a",
            "full_name": "Safeer Operations",
            "role": "operations",
            "department": "All",
            "is_active": True,
        },
    ])
    # Toggle Carol OFF via Settings -> Access (access.leaderboard = False)
    raw_db._db.users.update_one({"id": "u_carol"}, {"$set": {"access": {"leaderboard": False}}})
    raw_db._db.daily_log_entries.insert_many([
        {"company_id": "comp_a", "user_id": "u_admin_boss", "date": "2026-11-23", "hours_utilized": 40.0},
        {"company_id": "comp_a", "user_id": "u_ops_user", "date": "2026-11-23", "hours_utilized": 35.0},
    ])
    raw_db._db.attendance_records.insert_many([
        {"company_id": "comp_a", "user_id": "u_admin_boss", "date": "2026-11-23", "check_in": "09:00", "check_out": "18:00", "work_hours": 8.0},
        {"company_id": "comp_a", "user_id": "u_ops_user", "date": "2026-11-23", "check_in": "09:00", "check_out": "18:00", "work_hours": 8.0},
    ])
    tdb = TenantDB(raw_db)
    caller = {"id": "u_admin_boss", "company_id": "comp_a", "role": "admin", "company_modules": ["leaderboard"]}

    with patch("app.services.workdays.get_database", return_value=tdb):
        res = await get_leaderboard(
            current_user=caller,
            period="week",
            metric="logged_hours",
            db=tdb,
            today_override=date(2026, 11, 25),
        )

    ids = [r.user_id for r in res.rows]
    assert "u_admin_boss" not in ids
    assert "u_ops_user" not in ids
    assert "u_carol" not in ids
    assert ids == ["u_alice", "u_bob"]
    assert res.me is None
    # Admin / default-off operations / access-off Carol must not appear in ANY bucket
    other_ids = [m.user_id for m in res.not_enough_days] + [m.user_id for m in res.no_activity]
    for hidden in ("u_admin_boss", "u_ops_user", "u_carol"):
        assert hidden not in other_ids

    # Explicitly enabling operations user via Settings -> Access includes them
    invalidate_leaderboard_cache()
    raw_db._db.users.update_one({"id": "u_ops_user"}, {"$set": {"access": {"leaderboard": True}}})
    with patch("app.services.workdays.get_database", return_value=tdb):
        res2 = await get_leaderboard(
            current_user=caller,
            period="week",
            metric="logged_hours",
            db=tdb,
            today_override=date(2026, 11, 25),
        )
    # Ops user has 1 settled day (Mon) < week minimum 2 (W=3) -> listed under "not enough days yet"
    assert "u_ops_user" in [m.user_id for m in res2.not_enough_days]
    assert "u_ops_user" not in [r.user_id for r in res2.rows]
    all_ids2 = (
        [r.user_id for r in res2.rows]
        + [m.user_id for m in res2.not_enough_days]
        + [m.user_id for m in res2.no_activity]
    )
    assert "u_admin_boss" not in all_ids2


@pytest.mark.anyio
async def test_shift_completion_fairness_6h_vs_8h_and_push_notifications():
    from app.services.leaderboard_notifications import notify_leaderboard_rank_changes

    raw_db = _AsyncMockDB()
    tdb = TenantDB(raw_db)
    # 6h shift (14:00-20:00, 0 break = 6h/day) vs 8h shift (09:30-18:30, 60m break = 8h/day)
    raw_db._db.shifts.insert_many([
        {"id": "shift_6h", "company_id": "comp_a", "name": "6h Shift", "start_time": "14:00", "end_time": "20:00", "break_duration_minutes": 0, "is_active": True},
        {"id": "shift_8h", "company_id": "comp_a", "name": "8h Shift", "start_time": "09:30", "end_time": "18:30", "break_duration_minutes": 60, "is_active": True},
    ])
    raw_db._db.user_shift_assignments.insert_many([
        {"company_id": "comp_a", "user_id": "u_sibat", "shift_id": "shift_6h"},
        {"company_id": "comp_a", "user_id": "u_full", "shift_id": "shift_8h"},
    ])
    raw_db._db.users.insert_many([
        {"id": "u_sibat", "company_id": "comp_a", "full_name": "Sibat 6h", "role": "team_member", "department": "AI", "is_active": True},
        {"id": "u_full", "company_id": "comp_a", "full_name": "Full 8h", "role": "team_member", "department": "Website", "is_active": True},
    ])
    # 2 working days: Mon 2026-11-23 & Tue 2026-11-24
    # Sibat (6h * 2 = 12h expected): logs 12h -> 100% shift completion!
    # Full  (8h * 2 = 16h expected): logs 14h -> 87.5% shift completion (more raw hours, lower %)!
    raw_db._db.daily_log_entries.insert_many([
        {"company_id": "comp_a", "user_id": "u_sibat", "date": "2026-11-23", "hours_utilized": 6.0},
        {"company_id": "comp_a", "user_id": "u_sibat", "date": "2026-11-24", "hours_utilized": 6.0},
        {"company_id": "comp_a", "user_id": "u_full", "date": "2026-11-23", "hours_utilized": 8.0},
        {"company_id": "comp_a", "user_id": "u_full", "date": "2026-11-24", "hours_utilized": 6.0},
    ])
    raw_db._db.attendance_records.insert_many([
        {"company_id": "comp_a", "user_id": "u_sibat", "date": "2026-11-23", "check_in": "14:00", "check_out": "20:00", "work_hours": 6.0},
        {"company_id": "comp_a", "user_id": "u_sibat", "date": "2026-11-24", "check_in": "14:00", "check_out": "20:00", "work_hours": 6.0},
        {"company_id": "comp_a", "user_id": "u_full", "date": "2026-11-23", "check_in": "09:30", "check_out": "18:30", "work_hours": 8.0},
        {"company_id": "comp_a", "user_id": "u_full", "date": "2026-11-24", "check_in": "09:30", "check_out": "18:30", "work_hours": 8.0},
    ])

    caller = {"id": "u_sibat", "company_id": "comp_a", "role": "admin", "company_modules": ["leaderboard"]}
    with patch("app.services.workdays.get_database", return_value=tdb), patch(
        "app.services.log_compliance.get_database", return_value=tdb
    ):
        res = await get_leaderboard(
            current_user=caller,
            period="week",
            metric="shift_completion",
            db=tdb,
            today_override=date(2026, 11, 24),
        )
        # Sibat (12h/12h = 100%) beats Full (14h/16h = 87.5%)!
        assert [r.user_id for r in res.rows] == ["u_sibat", "u_full"]
        assert res.rows[0].shift_completion_pct == 100.0
        assert res.rows[0].expected_hours == 12.0
        assert res.rows[1].shift_completion_pct == 87.5
        assert res.rows[1].expected_hours == 16.0

        # 1st notification check: establishes baseline snapshot (0 pushes)
        dispatched: List[Dict[str, Any]] = []

        async def _fake_dispatch(**kwargs):
            dispatched.append(kwargs)
            return {"sent": 1}

        async def _fake_mods(_cid):
            return frozenset({"leaderboard", "daily_log"})

        with patch("app.services.leaderboard_notifications.dispatch_to_users", side_effect=_fake_dispatch), patch(
            "app.services.leaderboard_notifications.get_company_modules", side_effect=_fake_mods
        ):
            first = await notify_leaderboard_rank_changes(
                company_id="comp_a",
                actor_user_id="u_sibat",
                actor_name="Sibat 6h",
                db=tdb,
                today_override=date(2026, 11, 24),
            )
            assert first == []
            assert dispatched == []

            # Now Full logs 2h more (16h/16h = 100%, 2d streak) and Sibat drops to 10h (83.3%) -> Full overtakes Sibat!
            raw_db._db.daily_log_entries.insert_one(
                {"company_id": "comp_a", "user_id": "u_full", "date": "2026-11-24", "hours_utilized": 2.0}
            )
            raw_db._db.daily_log_entries.update_one(
                {"user_id": "u_sibat", "date": "2026-11-24"},
                {"$set": {"hours_utilized": 4.0}},
            )
            second = await notify_leaderboard_rank_changes(
                company_id="comp_a",
                actor_user_id="u_full",
                actor_name="Full 8h",
                db=tdb,
                today_override=date(2026, 11, 24),
            )
            kinds_by_user = {n["user_id"]: n["kind"] for n in second}
            assert kinds_by_user == {
                "u_full": "leaderboard_rank_up",
                "u_sibat": "leaderboard_overtaken",
            }
            assert len(dispatched) == 2
            rank_up_call = next(d for d in dispatched if d["user_ids"] == ["u_full"])
            overtake_call = next(d for d in dispatched if d["user_ids"] == ["u_sibat"])
            assert "👑" in rank_up_call["title"]
            assert "🥇 #1" in rank_up_call["body"]
            assert "⚡" in overtake_call["title"]
            assert "Full 8h took #1 from you" in overtake_call["title"]
            assert "🥈 #2" in overtake_call["body"]

            # 3rd check with no rank change -> 0 new pushes
            dispatched.clear()
            third = await notify_leaderboard_rank_changes(
                company_id="comp_a",
                actor_user_id="u_full",
                actor_name="Full 8h",
                db=tdb,
                today_override=date(2026, 11, 24),
            )
            assert third == []
            assert dispatched == []


@pytest.mark.anyio
async def test_department_aware_raw_hours_privacy_and_overlog_breaks_streak():
    raw_db = _seed_sample_db()
    # Add a same-department Engineering colleague (u_eng2) so we can verify:
    # Bob (Engineering) sees his own + u_eng2's raw hours, while Creative (Alice) is redacted.
    raw_db._db.users.insert_one({
        "id": "u_eng2",
        "company_id": "comp_a",
        "full_name": "Danish Eng",
        "role": "team_member",
        "department": "Engineering",
        "primary_department": "Engineering",
        "is_active": True,
    })
    # Two settled days (Mon + Tue) so u_eng2 meets the week minimum (2) and is ranked.
    raw_db._db.attendance_records.insert_many([
        {"company_id": "comp_a", "user_id": "u_eng2", "date": d,
         "check_in": "09:30", "check_out": "18:30", "work_hours": 8.0}
        for d in ("2026-11-23", "2026-11-24")
    ])
    raw_db._db.daily_log_entries.insert_many([
        {"company_id": "comp_a", "user_id": "u_eng2", "date": d, "hours_utilized": 4.0}
        for d in ("2026-11-23", "2026-11-24")
    ])
    # Add an extreme over-log (+3h on 8h day) for Alice on Nov 25 -> breaks her streak
    raw_db._db.daily_log_entries.update_one(
        {"user_id": "u_alice", "date": "2026-11-25"},
        {"$set": {"hours_utilized": 11.0}},
    )
    tdb = TenantDB(raw_db)
    member_caller = {
        "id": "u_bob",
        "company_id": "comp_a",
        "role": "team_member",
        "department": "Engineering",
        "primary_department": "Engineering",
        "company_modules": ["leaderboard"],
    }
    with patch("app.services.workdays.get_database", return_value=tdb), patch(
        "app.services.log_compliance.get_database", return_value=tdb
    ):
        res = await get_leaderboard(
            current_user=member_caller,
            period="week",
            metric="logged_hours",  # coerced to shift_completion for team_member
            db=tdb,
            today_override=date(2026, 11, 25),
        )

    assert res.show_raw_hours is False
    assert res.metric == "shift_completion"
    alice = next(r for r in res.rows if r.user_id == "u_alice")
    bob = next(r for r in res.rows if r.user_id == "u_bob")
    eng2 = next(r for r in res.rows if r.user_id == "u_eng2")
    # Other-department colleague Alice's raw hours are redacted, and her +3h over-log broke her streak
    assert alice.logged_hours is None
    assert alice.time_at_work is None
    assert alice.expected_hours is None
    assert alice.under_logged_hours is None
    assert alice.streak == 0
    assert alice.over_logged_hours == 3.0
    # Same-department colleague Danish Eng's raw hours ARE visible
    assert eng2.logged_hours == 8.0
    assert eng2.time_at_work == 16.0
    assert eng2.under_logged_hours == 8.0
    # Caller Bob sees his own hours
    assert bob.logged_hours == 18.0
    assert res.me is not None
    assert res.me.row.logged_hours == 18.0


@pytest.mark.anyio
async def test_leaderboard_matches_log_variance_compare_ready_days():
    """Logs on missing-checkout, unpunched, or off days are excluded just like Log Variance."""
    raw_db = _AsyncMockDB()
    tdb = TenantDB(raw_db)
    raw_db._db.users.insert_one({
        "id": "u_jazib",
        "company_id": "comp_a",
        "full_name": "Jazib Shiekh",
        "role": "team_lead",
        "department": "Content",
        "is_active": True,
    })
    # Mon Nov 23: clean checked-out day (8h work, 8h logged) -> COUNTS
    # Tue Nov 24: missing checkout (no check_out, 8h logged) -> EXCLUDED (matches Log Variance)
    # Wed Nov 25: no attendance record at all (8h logged) -> EXCLUDED (matches Log Variance)
    # Thu Nov 26: approved WFH without punch (8h expected, 7h logged) -> COUNTS (past workday WFH)
    raw_db._db.attendance_records.insert_many([
        {"company_id": "comp_a", "user_id": "u_jazib", "date": "2026-11-23", "check_in": "09:30", "check_out": "18:30", "work_hours": 8.0},
        {"company_id": "comp_a", "user_id": "u_jazib", "date": "2026-11-24", "check_in": "09:30", "check_out": None, "work_hours": 0.0},
    ])
    raw_db._db.leave_requests.insert_one({
        "company_id": "comp_a",
        "user_id": "u_jazib",
        "status": "approved",
        "leave_type": "wfh",
        "start_date": "2026-11-26",
        "end_date": "2026-11-26",
    })
    raw_db._db.daily_log_entries.insert_many([
        {"company_id": "comp_a", "user_id": "u_jazib", "date": "2026-11-23", "hours_utilized": 8.0},
        {"company_id": "comp_a", "user_id": "u_jazib", "date": "2026-11-24", "hours_utilized": 8.0},
        {"company_id": "comp_a", "user_id": "u_jazib", "date": "2026-11-25", "hours_utilized": 8.0},
        {"company_id": "comp_a", "user_id": "u_jazib", "date": "2026-11-26", "hours_utilized": 7.0},
    ])
    caller = {"id": "u_admin", "company_id": "comp_a", "role": "admin", "company_modules": ["leaderboard"]}
    with patch("app.services.workdays.get_database", return_value=tdb), patch(
        "app.services.log_compliance.get_database", return_value=tdb
    ):
        res = await get_leaderboard(
            current_user=caller,
            period="week",
            metric="logged_hours",
            db=tdb,
            today_override=date(2026, 11, 27),
        )
    row = res.rows[0]
    # Only Nov 23 (8h) + Nov 26 WFH (7h) = 15h logged (NOT 31h!) and 16h worked
    assert row.logged_hours == 15.0
    assert row.time_at_work == 16.0
    assert row.missing_checkout_days == 1
