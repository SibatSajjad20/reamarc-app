"""Tests for individual Log Variance detail (leaderboard ranks + Excel export, mongomock only)."""
from __future__ import annotations

import asyncio
from io import BytesIO
from typing import Any, Dict, List
from unittest.mock import patch

import mongomock
import openpyxl
from fastapi.testclient import TestClient

from app.config import settings
from app.core.security import get_current_user
from app.core.tenant import TenantDB, tenant_scope
from app.main import app
from app.services.leaderboard_service import invalidate_leaderboard_cache
from app.services.log_variance import get_employee_variance
from app.services.log_variance_excel import generate_individual_log_variance_excel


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

    def limit(self, n: int):
        self._docs = self._docs[:n]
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


class _AsyncMockDB:
    def __init__(self):
        self._client = mongomock.MongoClient()
        self._db = self._client["log_variance_detail_test_db"]

    def __getattr__(self, name: str):
        if name.startswith("_"):
            return getattr(self._db, name)
        return _AsyncCollection(self._db[name])

    def __getitem__(self, name: str):
        return _AsyncCollection(self._db[name])


def _seed_db(mock_db: _AsyncMockDB, company_id: str = "co-1"):
    # Users: 1 admin + 2 active tracked members (standard punch & WFH)
    mock_db._db["users"].insert_many(
        [
            {
                "id": "admin-1",
                "full_name": "Admin Boss",
                "email": "admin@co.test",
                "role": "admin",
                "department": "Operations",
                "primary_department": "Operations",
                "company_id": company_id,
                "is_active": True,
            },
            {
                "id": "u-alice",
                "full_name": "Alice Standard",
                "email": "alice@co.test",
                "role": "team_member",
                "department": "Creative",
                "primary_department": "Creative",
                "company_id": company_id,
                "is_active": True,
                "joining_date": "2025-01-01",
            },
            {
                "id": "u-bob",
                "full_name": "Bob Wfh",
                "email": "bob@co.test",
                "role": "team_member",
                "department": "SEO",
                "primary_department": "SEO",
                "company_id": company_id,
                "is_active": True,
                "joining_date": "2025-01-01",
            },
        ]
    )

    # Attendance records for Mon 2026-11-02 (past complete day relative to today=2026-11-05)
    # Alice: standard punch 8h worked, 8h logged -> 100% accuracy, 100% shift logged
    # Bob: WFH punch 8h worked, 6h logged -> 75% accuracy, 75% shift logged
    mock_db._db["attendance_records"].insert_many(
        [
            {
                "company_id": company_id,
                "user_id": "u-alice",
                "date": "2026-11-02",
                "check_in": "09:30",
                "check_out": "18:30",
                "work_hours": 8.0,
                "working_hours_minutes": 480,
                "status": "present",
                "is_wfh": False,
            },
            {
                "company_id": company_id,
                "user_id": "u-bob",
                "date": "2026-11-02",
                "check_in": "09:30",
                "check_out": "18:30",
                "work_hours": 8.0,
                "working_hours_minutes": 480,
                "status": "wfh",
                "is_wfh": True,
            },
        ]
    )

    mock_db._db["daily_log_entries"].insert_many(
        [
            {
                "id": "e-1",
                "company_id": company_id,
                "user_id": "u-alice",
                "date": "2026-11-02",
                "hours_utilized": 8.0,
                "task_description": "Designed campaign creative assets",
                "client_project": "Acme Co",
                "task_type": "Design",
                "task_status": "completed",
                "progress_percentage": 100,
                "created_at": "2026-11-02T17:30:00+05:00",
            },
            {
                "id": "e-2",
                "company_id": company_id,
                "user_id": "u-bob",
                "date": "2026-11-02",
                "hours_utilized": 6.0,
                "task_description": "Technical SEO audit (WFH)",
                "client_project": "Beta Inc",
                "task_type": "SEO",
                "task_status": "in_progress",
                "progress_percentage": 75,
                "created_at": "2026-11-02T17:00:00+05:00",
            },
        ]
    )


def test_employee_variance_includes_accurate_leaderboard_ranks_for_standard_and_wfh():
    invalidate_leaderboard_cache()
    raw_db = _AsyncMockDB()
    _seed_db(raw_db)
    tdb = TenantDB(raw_db)

    admin_user = {
        "id": "admin-1",
        "role": "admin",
        "company_id": "co-1",
        "department": "Operations",
    }

    async def _run():
        with (
            tenant_scope(company_id="co-1", user_id="admin-1"),
            patch("app.services.log_variance.pkt_today", return_value="2026-11-05"),
            patch("app.services.log_compliance.get_database", return_value=tdb),
            patch("app.services.workdays.get_database", return_value=tdb),
        ):
            alice_d = await get_employee_variance(
                current_user=admin_user,
                target_user_id="u-alice",
                start_date="2026-11-02",
                end_date="2026-11-02",
                db=tdb,
            )
            bob_d = await get_employee_variance(
                current_user=admin_user,
                target_user_id="u-bob",
                start_date="2026-11-02",
                end_date="2026-11-02",
                db=tdb,
            )
            return alice_d, bob_d

    alice_detail, bob_detail = asyncio.run(_run())

    # Alice should rank #1 in all 3 metrics (8h logged vs 8h worked)
    alb = alice_detail["leaderboard_ranks"]
    assert alb is not None
    assert alb["available"] is True
    assert alb["total_people"] == 2
    assert alb["shift_logged"]["rank"] == 1
    assert alb["logged_hours"]["rank"] == 1
    assert alb["logged_hours"]["value"] == 8.0
    assert alb["log_accuracy"]["rank"] == 1
    assert alb["log_accuracy"]["value"] == 100.0

    # Bob (WFH) should still be counted as present/compare_ready and rank #2
    assert bob_detail["summary"]["days_present"] == 1
    assert bob_detail["summary"]["worked"] == 480
    assert bob_detail["summary"]["logged"] == 360
    blb = bob_detail["leaderboard_ranks"]
    assert blb is not None
    assert blb["available"] is True
    assert blb["shift_logged"]["rank"] == 2
    assert blb["logged_hours"]["rank"] == 2
    assert blb["logged_hours"]["value"] == 6.0
    assert blb["log_accuracy"]["rank"] == 2
    assert blb["log_accuracy"]["value"] == 75.0


def test_generate_individual_log_variance_excel_structure_and_values():
    detail_payload = {
        "user": {
            "user_id": "u-alice",
            "name": "Alice Standard",
            "department": "Creative",
            "role": "team_member",
            "email": "alice@co.test",
            "inactive": False,
            "joining_date": "2025-01-01",
        },
        "range": {
            "start": "2026-11-02",
            "end": "2026-11-04",
            "today_included": False,
            "today": "2026-11-03",
        },
        "leaderboard_ranks": {
            "available": True,
            "from_date": "2026-11-02",
            "to_date": "2026-11-03",
            "total_people": 12,
            "streak": 4,
            "shift_logged": {"rank": 1, "total_people": 12, "value": 98.5, "trend": 2, "over_logged_hours": 0.0, "available": True},
            "logged_hours": {"rank": 2, "total_people": 12, "value": 16.0, "trend": 0, "over_logged_hours": 0.0, "available": True},
            "log_accuracy": {"rank": 3, "total_people": 12, "value": 96.0, "trend": -1, "over_logged_hours": 0.0, "available": True},
        },
        "summary": {
            "days_scheduled": 2,
            "days_present": 2,
            "days_logged": 2,
            "days_missing": 0,
            "days_under_target": 0,
            "days_absent": 0,
            "days_leave": 0,
            "days_off": 0,
            "days_missing_checkout": 0,
            "worked": 960,
            "logged": 960,
            "expected": 960,
            "variance": 0,
            "coverage_pct": 100.0,
            "avg_logged_per_day": 480,
            "avg_worked_per_day": 480,
            "submission_pct": 100.0,
            "logged_outside": 0,
            "pending_ot": 0,
        },
        "days": [
            {
                "date": "2026-11-02",
                "status": "present",
                "status_label": "Present",
                "check_in": "09:30",
                "check_out": "18:30",
                "worked": 480,
                "pending_ot": 0,
                "expected": 480,
                "logged": 480,
                "variance": 0,
                "coverage_pct": 100.0,
                "tone": "success",
                "flags": [],
                "entries_count": 1,
                "compare_ready": True,
                "tasks": [
                    {
                        "id": "e-1",
                        "task_description": "Designed campaign creative assets",
                        "client_project": "Acme Co",
                        "task_type": "Design",
                        "task_status": "completed",
                        "hours_utilized": 8.0,
                        "progress_percentage": 100,
                    }
                ],
            },
            {
                "date": "2026-11-04",  # Future day relative to today=2026-11-03 -> must be hidden
                "status": "off",
                "status_label": "Off",
                "worked": 0,
                "pending_ot": 0,
                "expected": 0,
                "logged": 0,
                "variance": 0,
                "tone": "neutral",
                "flags": [],
                "entries_count": 0,
                "compare_ready": False,
                "tasks": [],
            },
        ],
    }

    buf = generate_individual_log_variance_excel(detail_payload)
    wb = openpyxl.load_workbook(BytesIO(buf.getvalue()))

    assert wb.sheetnames == ["Overview", "Day-by-Day", "Logged Tasks"]

    ov_values = [
        cell.value
        for row in wb["Overview"].iter_rows()
        for cell in row
        if cell.value is not None
    ]
    assert any("Alice Standard" in str(v) for v in ov_values)
    assert "#1" in ov_values
    assert "#2" in ov_values
    assert "#3" in ov_values

    day_dates = [wb["Day-by-Day"].cell(row=r, column=1).value for r in range(5, wb["Day-by-Day"].max_row + 1)]
    assert "2026-11-02" in day_dates
    assert "2026-11-04" not in day_dates  # Future day hidden

    task_descs = [wb["Logged Tasks"].cell(row=r, column=3).value for r in range(5, wb["Logged Tasks"].max_row + 1)]
    assert "Designed campaign creative assets" in task_descs


def test_individual_export_endpoint_enforces_scope_and_returns_xlsx():
    invalidate_leaderboard_cache()
    raw_db = _AsyncMockDB()
    _seed_db(raw_db)
    tdb = TenantDB(raw_db)

    admin_user = {
        "id": "admin-1",
        "role": "admin",
        "company_id": "co-1",
        "department": "Operations",
    }
    member_user = {
        "id": "u-bob",
        "role": "team_member",
        "company_id": "co-1",
        "department": "SEO",
    }

    client = TestClient(app)

    # 1. Admin exporting Alice succeeds with valid xlsx
    app.dependency_overrides[get_current_user] = lambda: admin_user
    try:
        with (
            tenant_scope(company_id="co-1", user_id="admin-1"),
            patch("app.routers.log_variance.get_database", return_value=tdb),
            patch("app.services.log_variance.pkt_today", return_value="2026-11-05"),
            patch("app.services.log_compliance.get_database", return_value=tdb),
            patch("app.services.workdays.get_database", return_value=tdb),
        ):
            res = client.get(f"{settings.API_V1_STR}/log-variance/employee/u-alice/export?start_date=2026-11-02&end_date=2026-11-02")
            assert res.status_code == 200
            assert "spreadsheetml" in res.headers["content-type"]
            assert "Alice Standard" in res.headers["content-disposition"]
            wb = openpyxl.load_workbook(BytesIO(res.content))
            assert wb.sheetnames == ["Overview", "Day-by-Day", "Logged Tasks"]
    finally:
        app.dependency_overrides.clear()

    # 2. Team member cannot export another employee's sheet (403), but CAN export their own (200)
    app.dependency_overrides[get_current_user] = lambda: member_user
    try:
        with (
            tenant_scope(company_id="co-1", user_id="u-bob"),
            patch("app.routers.log_variance.get_database", return_value=tdb),
            patch("app.services.log_variance.pkt_today", return_value="2026-11-05"),
            patch("app.services.log_compliance.get_database", return_value=tdb),
            patch("app.services.workdays.get_database", return_value=tdb),
        ):
            res_forbidden = client.get(f"{settings.API_V1_STR}/log-variance/employee/u-alice/export?start_date=2026-11-02&end_date=2026-11-02")
            assert res_forbidden.status_code == 403

            res_self = client.get(f"{settings.API_V1_STR}/log-variance/employee/u-bob/export?start_date=2026-11-02&end_date=2026-11-02")
            assert res_self.status_code == 200
    finally:
        app.dependency_overrides.clear()
