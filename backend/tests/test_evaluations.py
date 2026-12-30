from __future__ import annotations

from datetime import date
from unittest.mock import AsyncMock, patch

import pytest
from mongomock_motor import AsyncMongoMockClient

from app.services.evaluation_forms import empty_self_answers, validate_self_answers
from app.services.evaluation_scoring import STATUS_FOLLOW_UP, STATUS_MONITOR, STATUS_ON_TRACK, score_employee
from app.services.evaluation_window import compute_cycle_window, is_date_in_window
from app.services.workdays import OffDayIndex as WorkOff
from app.services import evaluation_service as ev_svc


class _Idx(WorkOff):
    def __init__(self, holidays=None):
        super().__init__(holidays=holidays or set(), working_saturdays=set())


def test_december_2026_window():
    w = compute_cycle_window(2026, 12, _Idx())
    assert w["open_on"] == "2026-12-28"
    assert w["due_on"] == "2026-12-31"
    assert is_date_in_window(date(2026, 12, 28), date(2026, 12, 28), date(2026, 12, 31))
    assert not is_date_in_window(date(2026, 12, 27), date(2026, 12, 28), date(2026, 12, 31))
    assert not is_date_in_window(date(2027, 1, 1), date(2026, 12, 28), date(2026, 12, 31))


def test_holiday_shifts_open_day():
    w = compute_cycle_window(2026, 12, _Idx(holidays={"2026-12-28"}))
    assert w["open_on"] == "2026-12-29"


def test_november_one_day_window():
    w = compute_cycle_window(2026, 11, _Idx())
    assert w["open_on"] == "2026-11-30"
    assert w["due_on"] == "2026-11-30"


def test_score_high_self_no_comments_on_track():
    answers = empty_self_answers()
    answers["competency_ratings"] = {k: 5 for k in answers["competency_ratings"]}
    answers["overall_self_rating"] = 5
    scored = score_employee(answers, [])
    assert scored["self_avg"] == 5.0
    assert scored["status"] == STATUS_ON_TRACK
    assert scored["rating_starred"] is False


def test_score_high_self_severe_comment_follow_up():
    answers = empty_self_answers()
    answers["competency_ratings"] = {k: 4.6 for k in answers["competency_ratings"]}
    comments = [{"author_role": "hr", "body": "Red flag: misleading the team, needs verification."}]
    scored = score_employee(answers, comments)
    assert scored["status"] == STATUS_FOLLOW_UP
    assert scored["self_avg"] == 4.6


def test_score_blend_reviewer_and_mid_stays_monitor():
    answers = empty_self_answers()
    answers["competency_ratings"] = {k: 3.2 for k in answers["competency_ratings"]}
    comments = [{"author_role": "admin", "body": "Supportive note, keep going.", "review_score": 4}]
    scored = score_employee(answers, comments)
    assert scored["avg_rating"] == 3.6
    assert scored["rating_starred"] is True
    assert scored["status"] == STATUS_MONITOR


def test_invalid_rating_rejected():
    bad = empty_self_answers()
    bad["competency_ratings"]["quality_of_work"] = 9
    with pytest.raises(Exception):
        validate_self_answers(bad, submitting=True)


@pytest.fixture
def anyio_backend():
    return "asyncio"


def _open_window():
    return {
        "cycle_key": "2026-12",
        "year": 2026,
        "month": 12,
        "open_on": "2026-12-28",
        "due_on": "2026-12-31",
        "is_open": True,
        "today": "2026-12-29",
        "month_start": "2026-12-01",
        "month_end": "2026-12-31",
        "last_week_start": "2026-12-28",
    }


def _closed_window():
    w = _open_window()
    w["is_open"] = False
    w["today"] = "2026-12-10"
    return w


@pytest.mark.anyio
async def test_admin_cannot_fill_and_missing_skips_admin():
    client = AsyncMongoMockClient()
    db = client["t"]
    admin = {"id": "a1", "role": "admin", "full_name": "Admin", "email": "a@x"}
    member = {
        "id": "m1",
        "role": "team_member",
        "full_name": "Mem",
        "email": "m@x",
        "department": "creative",
        "is_active": True,
    }
    with patch.object(ev_svc, "get_database", return_value=db), patch(
        "app.services.evaluation_service.window_for_today", new=AsyncMock(return_value=_open_window())
    ), patch("app.services.evaluation_service.company_member_users", new=AsyncMock(return_value=[admin, member])):
        with pytest.raises(Exception) as ei:
            await ev_svc.get_or_create_draft(admin, "self")
        assert ei.value.status_code == 403
        board = await ev_svc.inbox(admin)
        ids = [p["user"]["id"] for p in board["people"]]
        assert "a1" not in ids
        assert "m1" in ids


@pytest.mark.anyio
async def test_employee_cannot_view_other_wfh_can_submit():
    client = AsyncMongoMockClient()
    db = client["t"]
    a = {"id": "u1", "role": "team_member", "full_name": "A", "department": "ai", "work_mode": "wfh"}
    b = {"id": "u2", "role": "team_member", "full_name": "B", "department": "ai"}
    answers = empty_self_answers(a)
    answers["competency_ratings"] = {k: 3 for k in answers["competency_ratings"]}
    answers["overall_self_rating"] = 3
    with patch.object(ev_svc, "get_database", return_value=db), patch(
        "app.services.evaluation_service.window_for_today", new=AsyncMock(return_value=_open_window())
    ):
        mine = await ev_svc.submit_form(a, "self", answers)
        assert mine["status"] == "submitted"
        with pytest.raises(Exception) as ei:
            await ev_svc.get_submission(b, mine["id"])
        assert ei.value.status_code == 403
        viewed = await ev_svc.get_submission({"id": "hr1", "role": "hr", "full_name": "HR"}, mine["id"])
        assert viewed["id"] == mine["id"]


@pytest.mark.anyio
async def test_submit_rejected_outside_window():
    client = AsyncMongoMockClient()
    db = client["t"]
    u = {"id": "u1", "role": "team_member", "full_name": "A"}
    answers = empty_self_answers(u)
    answers["competency_ratings"] = {k: 3 for k in answers["competency_ratings"]}
    answers["overall_self_rating"] = 3
    with patch.object(ev_svc, "get_database", return_value=db), patch(
        "app.services.evaluation_service.window_for_today", new=AsyncMock(return_value=_closed_window())
    ):
        with pytest.raises(Exception) as ei:
            await ev_svc.submit_form(u, "self", answers)
        assert ei.value.status_code == 400


@pytest.mark.anyio
async def test_team_lead_one_form_covers_members():
    client = AsyncMongoMockClient()
    db = client["t"]
    lead = {"id": "l1", "role": "team_lead", "full_name": "Lead", "department": "creative"}
    m1 = {"id": "m1", "role": "team_member", "full_name": "One", "department": "creative"}
    m2 = {"id": "m2", "role": "team_member", "full_name": "Two", "department": "creative"}
    with patch.object(ev_svc, "get_database", return_value=db), patch(
        "app.services.evaluation_service.window_for_today", new=AsyncMock(return_value=_open_window())
    ), patch("app.services.evaluation_service.company_member_users", new=AsyncMock(return_value=[lead, m1, m2])):
        draft = await ev_svc.get_or_create_draft(lead, "team")
        names = {m["full_name"] for m in draft["answers"]["members"]}
        assert names == {"One", "Two"}
        for row in draft["answers"]["members"]:
            row["ratings"] = {k: 3 for k in row["ratings"]}
        submitted = await ev_svc.submit_form(lead, "team", draft["answers"])
        assert submitted["status"] == "submitted"
        again = await ev_svc.get_or_create_draft(lead, "team")
        assert again["status"] == "submitted"
        draft["answers"]["supervisor_comments"] = "Updated after submit."
        saved = await ev_svc.save_draft(lead, "team", draft["answers"])
        assert saved["status"] == "submitted"
        assert saved["answers"]["supervisor_comments"] == "Updated after submit."
        resubmitted = await ev_svc.submit_form(lead, "team", draft["answers"])
        assert resubmitted["status"] == "submitted"
        assert resubmitted["answers"]["supervisor_comments"] == "Updated after submit."


@pytest.mark.anyio
async def test_member_cannot_generate_hr_can_and_reminder_skip_submitted():
    from app.services.evaluation_ai import generate_summary
    from app.services.evaluation_reminders import run_evaluation_reminder_check

    member = {"id": "m1", "role": "team_member", "full_name": "M", "email": "m@x"}
    hr = {"id": "h1", "role": "hr", "full_name": "HR"}
    with pytest.raises(Exception) as ei:
        await generate_summary(member)
    assert ei.value.status_code == 403

    client = AsyncMongoMockClient()
    db = client["t"]
    answers = empty_self_answers(member)
    answers["competency_ratings"] = {k: 4 for k in answers["competency_ratings"]}
    answers["overall_self_rating"] = 4
    with patch.object(ev_svc, "get_database", return_value=db), patch(
        "app.services.evaluation_reminders.get_database", return_value=db
    ), patch("app.services.evaluation_service.window_for_today", new=AsyncMock(return_value=_open_window())), patch(
        "app.services.evaluation_reminders.window_for_today", new=AsyncMock(return_value=_open_window())
    ), patch(
        "app.services.evaluation_reminders.load_off_day_index",
        new=AsyncMock(return_value=_Idx()),
    ), patch(
        "app.services.evaluation_service.company_member_users", new=AsyncMock(return_value=[member])
    ), patch(
        "app.services.evaluation_reminders.expected_fillers", new=AsyncMock(return_value=[member])
    ), patch(
        "app.services.evaluation_reminders.send_reminder_to_user", new=AsyncMock(return_value=True)
    ) as send:
        await ev_svc.submit_form(member, "self", answers)
        n = await run_evaluation_reminder_check()
        assert n == 0
        send.assert_not_called()

    with pytest.raises(Exception):
        await generate_summary({"id": "x", "role": "team_member"})
    # hr allowed at ACL layer (db may fail later)
    assert ev_svc.can_review(hr) is True
    assert ev_svc.can_fill(member) is True
    assert ev_svc.can_fill({"role": "admin"}) is False


@pytest.mark.anyio
async def test_pdf_import_extract_parse_and_attach_lifecycle():
    from fastapi import HTTPException
    from app.services.evaluation_forms import empty_team_answers
    from app.services.evaluation_pdf import form_pdf_bytes
    from app.services.evaluation_pdf_import import extract_pdf_tables, extract_pdf_text, parse_pdf_to_answers

    with pytest.raises(HTTPException) as bad_ei:
        extract_pdf_text(b"not-a-pdf")
    assert bad_ei.value.status_code == 400

    member = {"id": "u_pdf", "role": "team_member", "full_name": "Dana Draft", "department": "AI"}
    filled = empty_self_answers(member)
    filled["work_location"] = "Remote"
    filled["reporting_manager"] = "Lina Lead"
    filled["responsibilities"] = ["Resp one", "Resp two", "Resp three", "Resp four"]
    filled["goals"] = [
        {"goal": "Goal Alpha", "target": "100%", "achieved": "95%", "status": "Met"},
        {"goal": "Goal Beta", "target": "48h", "achieved": "50h", "status": "Partly met"},
    ]
    for k in filled["competency_ratings"]:
        filled["competency_ratings"][k] = 4
        filled["competency_comments"][k] = f"Note for {k}"
    filled["competency_ratings"]["communication"] = 5
    filled["overall_self_rating"] = 4
    filled["top_achievements"] = ["Shipped PDF importer", "Fixed CI pipeline", ""]
    filled["challenges"] = "Tight timeline on evaluation module."
    filled["strengths"] = "Fast iteration and debugging."
    filled["areas_to_improve"] = "Write more docs."
    filled["training_acquired"] = [{"name": "PyTest", "date": "2026-12-10", "how_helped": "Faster QA"}]
    filled["training_wanted"] = "GraphQL deep dive."
    filled["next_goals"] = [{"goal": "Next Goal", "measure": "Zero bugs", "target_date": "2027-01-15"}]
    filled["company_feedback"] = "Great team culture."
    filled["signoff_name"] = "Dana Draft"
    filled["signoff_date"] = "2026-12-22"

    pdf_bytes = form_pdf_bytes("self", filled)
    extracted = extract_pdf_text(pdf_bytes)
    tables = extract_pdf_tables(pdf_bytes)
    assert "Dana Draft" in extracted

    with patch("app.services.evaluation_pdf_import._groq_parse", new=AsyncMock(return_value=None)):
        parsed = await parse_pdf_to_answers("self", extracted, empty_self_answers(member), pdf_tables=tables)

    assert parsed["work_location"] == "Remote"
    assert parsed["reporting_manager"] == "Lina Lead"
    assert parsed["responsibilities"][:4] == ["Resp one", "Resp two", "Resp three", "Resp four"]
    assert parsed["goals"][0]["goal"] == "Goal Alpha"
    assert parsed["goals"][1]["status"] == "Partly met"
    assert parsed["top_achievements"][:2] == ["Shipped PDF importer", "Fixed CI pipeline"]
    assert parsed["competency_ratings"]["communication"] == 5
    assert parsed["competency_ratings"]["quality_of_work"] == 4
    assert parsed["competency_comments"]["communication"] == "Note for communication"
    assert parsed["overall_self_rating"] == 4
    assert parsed["challenges"] == "Tight timeline on evaluation module."
    assert parsed["strengths"] == "Fast iteration and debugging."
    assert parsed["areas_to_improve"] == "Write more docs."
    assert parsed["training_acquired"][0]["name"] == "PyTest"
    assert parsed["training_wanted"] == "GraphQL deep dive."
    assert parsed["next_goals"][0]["goal"] == "Next Goal"
    assert parsed["company_feedback"] == "Great team culture."
    assert parsed["signoff_date"] == "2026-12-22"

    # Team form round-trip
    lead = {"id": "l1", "full_name": "Lina Lead", "department": "AI", "designation": "Team Lead"}
    team_filled = empty_team_answers(lead, [member])
    team_filled["members"][0]["ratings"]["quality_of_work"] = 5
    team_filled["members"][0]["comments"]["quality_of_work"] = "High quality"
    team_filled["members"][0]["final_score"] = 5
    team_bytes = form_pdf_bytes("team", team_filled)
    with patch("app.services.evaluation_pdf_import._groq_parse", new=AsyncMock(return_value=None)):
        team_parsed = await parse_pdf_to_answers(
            "team",
            extract_pdf_text(team_bytes),
            empty_team_answers(lead, [member]),
            pdf_tables=extract_pdf_tables(team_bytes),
        )
    assert team_parsed["members"][0]["ratings"]["quality_of_work"] == 5
    assert team_parsed["members"][0]["comments"]["quality_of_work"] == "High quality"
    assert team_parsed["members"][0]["final_score"] == 5

    client = AsyncMongoMockClient()
    db = client["t"]
    hr = {"id": "hr1", "role": "hr", "full_name": "HR"}
    with patch.object(ev_svc, "get_database", return_value=db), patch(
        "app.services.evaluation_service.window_for_today", new=AsyncMock(return_value=_open_window())
    ):
        attached = await ev_svc.attach_imported_pdf(
            member,
            "self",
            parsed,
            pdf_path="/uploads/evaluations/u_pdf/2026-12/self-abc.pdf",
            pdf_name="filled-self.pdf",
            pdf_text=extracted,
            db=db,
        )
        assert attached["uploaded_pdf_path"] == "/uploads/evaluations/u_pdf/2026-12/self-abc.pdf"
        assert attached["uploaded_pdf_name"] == "filled-self.pdf"

        viewed_by_hr = await ev_svc.get_submission(hr, attached["id"], db=db)
        assert viewed_by_hr["uploaded_pdf_name"] == "filled-self.pdf"

        removed = await ev_svc.remove_imported_pdf(member, "self", db=db)
        assert removed["uploaded_pdf_path"] is None


@pytest.mark.anyio
async def test_evaluation_notifications_for_hr_and_daily_reminders():
    from app.services.company_modules import module_for_notification_kind
    from app.services.evaluation_reminders import run_evaluation_reminder_check

    assert module_for_notification_kind("evaluation_reminder") == "evaluations"
    assert module_for_notification_kind("evaluation_submitted") == "evaluations"

    client = AsyncMongoMockClient()
    db = client["t"]
    member = {"id": "m_notif", "role": "team_member", "full_name": "Nadia Member", "email": "nadia@example.com"}
    other = {"id": "m_pending", "role": "team_member", "full_name": "Omar Pending", "email": "omar@example.com"}
    hr_user = {"id": "hr_notif", "role": "hr", "full_name": "HR Reviewer"}

    answers = empty_self_answers(member)
    answers["competency_ratings"] = {k: 4 for k in answers["competency_ratings"]}
    answers["overall_self_rating"] = 4

    class _Idx:
        def is_workday(self, _d):
            return True

    with patch.object(ev_svc, "get_database", return_value=db), patch(
        "app.services.evaluation_service.window_for_today", new=AsyncMock(return_value=_open_window())
    ), patch(
        "app.services.evaluation_service.company_member_users", new=AsyncMock(return_value=[hr_user])
    ), patch(
        "app.services.push_service.dispatch_to_users",
        new=AsyncMock(return_value={"in_app": 1, "sent": 1, "web_sent": 1}),
    ) as mock_dispatch:
        await ev_svc.submit_form(member, "self", answers, db=db)
        assert mock_dispatch.await_count == 1
        call_args = mock_dispatch.await_args
        assert call_args.args[0] == ["hr_notif"]
        assert call_args.kwargs["kind"] == "evaluation_submitted"

    with patch.object(ev_svc, "get_database", return_value=db), patch(
        "app.services.evaluation_reminders.window_for_today", new=AsyncMock(return_value=_open_window())
    ), patch(
        "app.services.evaluation_reminders.load_off_day_index", new=AsyncMock(return_value=_Idx())
    ), patch(
        "app.services.evaluation_reminders.expected_fillers", new=AsyncMock(return_value=[member, other])
    ), patch(
        "app.services.evaluation_reminders.EmailService.send_html_email", new=AsyncMock(return_value=True)
    ) as mock_email, patch(
        "app.services.push_service.try_claim_scheduled_push", new=AsyncMock(return_value=True)
    ), patch(
        "app.services.push_service.dispatch_to_users",
        new=AsyncMock(return_value={"in_app": 1, "sent": 1, "web_sent": 1}),
    ) as mock_push:
        sent_count = await run_evaluation_reminder_check()
        assert sent_count == 1
        assert mock_email.await_count == 1
        assert mock_push.await_count == 1
        assert mock_push.await_args.args[0] == ["m_pending"]
        assert mock_push.await_args.kwargs["kind"] == "evaluation_reminder"


@pytest.mark.anyio
async def test_operations_can_view_forms_and_comment_on_hr_form():
    from fastapi import HTTPException
    from app.routers.evaluations import _require_reviewer

    client = AsyncMongoMockClient()
    db = client["t"]
    ops = {"id": "ops_1", "role": "operations", "full_name": "Ops Reviewer"}
    hr_user = {"id": "hr_1", "role": "hr", "full_name": "HR Member"}
    member = {"id": "m_1", "role": "team_member", "full_name": "Regular Member"}

    assert _require_reviewer(ops)["id"] == "ops_1"
    with pytest.raises(HTTPException) as member_gate_exc:
        _require_reviewer(member)
    assert member_gate_exc.value.status_code == 403

    hr_answers = empty_self_answers(hr_user)
    hr_answers["competency_ratings"] = {k: 4 for k in hr_answers["competency_ratings"]}
    hr_answers["overall_self_rating"] = 4

    with patch.object(ev_svc, "get_database", return_value=db), patch(
        "app.services.evaluation_service.window_for_today", new=AsyncMock(return_value=_open_window())
    ), patch(
        "app.services.evaluation_service.company_member_users",
        new=AsyncMock(return_value=[ops, hr_user, member]),
    ), patch("app.services.evaluation_service._notify_hr_of_submission", new=AsyncMock()):
        cycle = await ev_svc.get_cycle(ops)
        assert cycle["can_review"] is True

        hr_sub = await ev_svc.submit_form(hr_user, "self", hr_answers, db=db)

        ops_inbox = await ev_svc.inbox(ops, db=db)
        inbox_ids = {row["user"]["id"] for row in ops_inbox["people"]}
        assert {"ops_1", "hr_1", "m_1"} <= inbox_ids

        viewed = await ev_svc.get_submission(ops, hr_sub["id"], db=db)
        assert viewed["id"] == hr_sub["id"]

        comment = await ev_svc.add_comment(
            ops, hr_sub["id"], "Operations review note on HR form.", review_score=4.5, db=db
        )
        assert comment["author_role"] == "operations"
        assert comment["review_score"] == 4.5

        viewed_after = await ev_svc.get_submission(ops, hr_sub["id"], db=db)
        assert len(viewed_after["comments"]) == 1
        assert viewed_after["comments"][0]["body"] == "Operations review note on HR form."

        with pytest.raises(HTTPException) as exc_inbox:
            await ev_svc.inbox(member, db=db)
        assert exc_inbox.value.status_code == 403

        with pytest.raises(HTTPException) as exc_comment:
            await ev_svc.add_comment(member, hr_sub["id"], "Unauthorized", db=db)
        assert exc_comment.value.status_code == 403


@pytest.mark.anyio
async def test_morning_and_afternoon_evaluation_reminder_slots():
    from datetime import datetime
    from app.services import evaluation_reminders as rem
    from app.services.evaluation_window import PK_TZ

    client = AsyncMongoMockClient()
    db = client["t"]
    pending = {"id": "m_slot", "role": "team_member", "full_name": "Sara Slot", "email": "sara@example.com"}

    class _Idx:
        def is_workday(self, _d):
            return True

    with patch.object(rem, "get_database", return_value=db), patch.object(
        ev_svc, "get_database", return_value=db
    ), patch(
        "app.services.evaluation_reminders.window_for_today", new=AsyncMock(return_value=_open_window())
    ), patch(
        "app.services.evaluation_reminders.load_off_day_index", new=AsyncMock(return_value=_Idx())
    ), patch(
        "app.services.evaluation_reminders.expected_fillers", new=AsyncMock(return_value=[pending])
    ), patch(
        "app.services.evaluation_reminders.EmailService.send_html_email", new=AsyncMock(return_value=True)
    ) as mock_email, patch(
        "app.services.push_service.try_claim_scheduled_push", new=AsyncMock(return_value=True)
    ) as mock_claim, patch(
        "app.services.push_service.dispatch_to_users",
        new=AsyncMock(return_value={"in_app": 1, "sent": 1, "web_sent": 1}),
    ) as mock_push:
        # Before 9 AM: nothing runs
        await rem._run_slots_for_now(datetime(2026, 12, 30, 8, 55, tzinfo=PK_TZ))
        assert mock_push.await_count == 0

        # 9:05 AM: morning slot runs once
        await rem._run_slots_for_now(datetime(2026, 12, 30, 9, 5, tzinfo=PK_TZ))
        await rem._run_slots_for_now(datetime(2026, 12, 30, 10, 5, tzinfo=PK_TZ))
        assert mock_push.await_count == 1
        assert mock_claim.await_args.args == ("m_slot", "2026-12-30", "evaluation_reminder")

        # 2:05 PM: afternoon slot runs once with its own push claim
        await rem._run_slots_for_now(datetime(2026, 12, 30, 14, 5, tzinfo=PK_TZ))
        await rem._run_slots_for_now(datetime(2026, 12, 30, 14, 25, tzinfo=PK_TZ))
        assert mock_push.await_count == 2
        assert mock_email.await_count == 2
        assert mock_claim.await_args.args == ("m_slot", "2026-12-30", "evaluation_reminder:afternoon")


@pytest.mark.anyio
async def test_admin_evaluation_settings_custom_teams_sync_and_optional_empty_lead():
    from fastapi import HTTPException
    from app.routers.evaluations import _require_admin

    client = AsyncMongoMockClient()
    db = client["t"]
    admin = {"id": "adm_1", "role": "admin", "full_name": "Admin User"}
    hr = {"id": "hr_1", "role": "hr", "full_name": "HR User"}
    lead_custom = {"id": "u_custom_lead", "role": "team_member", "full_name": "Bilal Lead", "department": "engineering"}
    lead_solo = {"id": "u_solo_lead", "role": "team_lead", "full_name": "Zara Solo", "department": "design"}
    old_lead = {"id": "u_old_lead", "role": "team_lead", "full_name": "Old Lead", "department": "marketing"}
    m2 = {"id": "u_m2", "role": "team_member", "full_name": "Hina Dev", "department": "marketing"}
    m3 = {"id": "u_m3", "role": "team_member", "full_name": "Usman QA", "department": "qa"}
    roster = [admin, hr, lead_custom, lead_solo, old_lead, m2, m3]

    # Non-admin blocked from admin settings
    with pytest.raises(HTTPException) as hr_exc:
        _require_admin(hr)
    assert hr_exc.value.status_code == 403
    assert _require_admin(admin)["id"] == "adm_1"

    with patch.object(ev_svc, "get_database", return_value=db), patch(
        "app.services.evaluation_service.window_for_today", new=AsyncMock(return_value=_open_window())
    ), patch(
        "app.services.evaluation_service.company_member_users", new=AsyncMock(return_value=roster)
    ), patch("app.services.evaluation_service._notify_hr_of_submission", new=AsyncMock()):
        with pytest.raises(HTTPException) as save_exc:
            await ev_svc.save_evaluation_settings(hr, [], db=db)
        assert save_exc.value.status_code == 403

        # Before saving: defaults reflect role == team_lead
        initial = await ev_svc.get_evaluation_settings_payload(db=db)
        assert initial["configured"] is False
        assert {x["lead_user_id"] for x in initial["team_leads"]} == {"u_solo_lead", "u_old_lead"}

        # Admin saves custom mapping: Bilal leads Hina (cross-dept), Zara has 0 members, Old Lead removed
        saved = await ev_svc.save_evaluation_settings(
            admin,
            [
                {"lead_user_id": "u_custom_lead", "member_ids": ["u_m2"]},
                {"lead_user_id": "u_solo_lead", "member_ids": []},
            ],
            db=db,
        )
        assert saved["configured"] is True
        assert saved["team_leads"] == [
            {"lead_user_id": "u_custom_lead", "member_ids": ["u_m2"]},
            {"lead_user_id": "u_solo_lead", "member_ids": []},
        ]

        # Cycle flags reflect custom settings & optionality
        custom_cycle = await ev_svc.get_cycle(lead_custom, db=db)
        assert custom_cycle["is_team_lead"] is True
        assert custom_cycle["team_member_count"] == 1
        assert custom_cycle["team_form_optional"] is False
        assert custom_cycle["outstanding"] == ["self", "team"]

        solo_cycle = await ev_svc.get_cycle(lead_solo, db=db)
        assert solo_cycle["is_team_lead"] is True
        assert solo_cycle["team_member_count"] == 0
        assert solo_cycle["team_form_optional"] is True
        assert solo_cycle["outstanding"] == ["self"]

        old_cycle = await ev_svc.get_cycle(old_lead, db=db)
        assert old_cycle["is_team_lead"] is False
        assert old_cycle["outstanding"] == ["self"]
        with pytest.raises(HTTPException) as old_draft_exc:
            await ev_svc.get_or_create_draft(old_lead, "team", db=db)
        assert old_draft_exc.value.status_code == 403

        # Custom lead draft contains Hina, and updating settings syncs draft while keeping Hina's ratings
        draft = await ev_svc.get_or_create_draft(lead_custom, "team", db=db)
        assert [m["user_id"] for m in draft["answers"]["members"]] == ["u_m2"]
        draft["answers"]["members"][0]["ratings"]["quality_of_work"] = 5
        await ev_svc.save_draft(lead_custom, "team", draft["answers"], db=db)

        await ev_svc.save_evaluation_settings(
            admin,
            [
                {"lead_user_id": "u_custom_lead", "member_ids": ["u_m2", "u_m3"]},
                {"lead_user_id": "u_solo_lead", "member_ids": []},
            ],
            db=db,
        )
        synced = await ev_svc.get_or_create_draft(lead_custom, "team", db=db)
        assert [m["user_id"] for m in synced["answers"]["members"]] == ["u_m2", "u_m3"]
        assert synced["answers"]["members"][0]["ratings"]["quality_of_work"] == 5

        # Solo lead with 0 members: completing self-eval completes inbox & outstanding, AND empty team submit is accepted
        solo_self = empty_self_answers(lead_solo)
        solo_self["competency_ratings"] = {k: 4 for k in solo_self["competency_ratings"]}
        solo_self["overall_self_rating"] = 4
        await ev_svc.submit_form(lead_solo, "self", solo_self, db=db)
        assert await ev_svc.outstanding_for_user(lead_solo, _open_window()["cycle_key"], db=db) == []

        ib = await ev_svc.inbox(admin, db=db)
        solo_row = next(r for r in ib["people"] if r["user"]["id"] == "u_solo_lead")
        assert solo_row["complete"] is True
        assert solo_row["team_form_optional"] is True

        solo_team_draft = await ev_svc.get_or_create_draft(lead_solo, "team", db=db)
        assert solo_team_draft["answers"]["members"] == []
        solo_team_draft["answers"]["supervisor_comments"] = "No direct reports this month."
        solo_team_sub = await ev_svc.submit_form(lead_solo, "team", solo_team_draft["answers"], db=db)
        assert solo_team_sub["status"] == "submitted"

        # One team member (u_m2) can be assigned under multiple team leads simultaneously
        multi = await ev_svc.save_evaluation_settings(
            admin,
            [
                {"lead_user_id": "u_custom_lead", "member_ids": ["u_m2", "u_m3"]},
                {"lead_user_id": "u_old_lead", "member_ids": ["u_m2"]},
            ],
            db=db,
        )
        assert multi["team_leads"] == [
            {"lead_user_id": "u_custom_lead", "member_ids": ["u_m2", "u_m3"]},
            {"lead_user_id": "u_old_lead", "member_ids": ["u_m2"]},
        ]
        lead1_draft = await ev_svc.get_or_create_draft(lead_custom, "team", db=db)
        lead2_draft = await ev_svc.get_or_create_draft(old_lead, "team", db=db)
        assert "u_m2" in [m["user_id"] for m in lead1_draft["answers"]["members"]]
        assert [m["user_id"] for m in lead2_draft["answers"]["members"]] == ["u_m2"]
        for row in lead1_draft["answers"]["members"]:
            row["ratings"] = {k: 4 for k in row["ratings"]}
        for row in lead2_draft["answers"]["members"]:
            row["ratings"] = {k: 5 for k in row["ratings"]}
        sub1 = await ev_svc.submit_form(lead_custom, "team", lead1_draft["answers"], db=db)
        sub2 = await ev_svc.submit_form(old_lead, "team", lead2_draft["answers"], db=db)
        assert sub1["status"] == "submitted"
        assert sub2["status"] == "submitted"
