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
    caller = {"id": "u_bob", "company_id": "comp_a", "role": "team_member", "company_modules": ["leaderboard"]}

    with patch("app.services.workdays.get_database", return_value=tdb):
        # 1. Logged hours: Alice (24h, #1), Bob (18h, #2), Carol (18h, #2 — tied, alphabetical)
        res = await get_leaderboard(
            current_user=caller,
            period="week",
            metric="logged_hours",
            db=tdb,
            today_override=date(2026, 11, 25),
        )
        assert [r.user_id for r in res.rows] == ["u_alice", "u_bob", "u_carol"]
        assert [r.rank for r in res.rows] == [1, 2, 2]
        # Trend: Alice moved from #2 -> #1 (+1); Bob moved from #1 -> #2 (-1); Carol moved #3 -> #2 (+1)
        assert [r.trend for r in res.rows] == [1, -1, 1]
        # No-checkout day on Carol counted as 0 (16h, NOT 25.5h) and flagged
        carol = next(r for r in res.rows if r.user_id == "u_carol")
        assert carol.time_at_work == 16.0
        assert carol.missing_checkout_days == 1
        # Accuracy capped at 100% (min(18, 16) / 16 = 100%)
        assert carol.accuracy_pct == 100.0
        # Caller sticky rank info
        assert res.me is not None
        assert res.me.row.user_id == "u_bob"
        assert res.me.next_rank == 1
        assert res.me.next_rank_name == "Alice Khan"
        assert res.me.gap_hours == 6.0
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

        # 3. Accuracy %: Alice (100%, #1), Carol (100%, #1), Bob (60%, #3)
        res_acc = await get_leaderboard(
            current_user=caller,
            period="week",
            metric="accuracy",
            db=tdb,
            today_override=date(2026, 11, 25),
        )
        assert [r.user_id for r in res_acc.rows] == ["u_alice", "u_carol", "u_bob"]
        assert [r.rank for r in res_acc.rows] == [1, 1, 3]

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
