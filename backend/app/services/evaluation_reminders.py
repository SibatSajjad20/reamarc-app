"""Daily evaluation reminders during the last-week window."""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime
from typing import Optional
from zoneinfo import ZoneInfo

from app.config import settings
from app.database import get_database
from app.services.email_service import EmailService
from app.services.evaluation_service import expected_fillers, outstanding_for_user
from app.services.evaluation_window import PK_TZ, window_for_today
from app.services.workdays import load_off_day_index

logger = logging.getLogger("app.evaluation_reminders")


def _reminder_config_key(cid: str, slot: str = "morning") -> str:
    return f"eval_reminder_{cid}" if slot == "morning" else f"eval_reminder_{cid}_{slot}"


async def _has_run_today(today_str: str, slot: str = "morning") -> bool:
    from app.core.tenant import get_tenant_context

    ctx = get_tenant_context()
    cid = (ctx.company_id if ctx else None) or "default"
    db = get_database()
    if db is None:
        return False
    doc = await db.system_config.find_one({"key": _reminder_config_key(cid, slot)})
    return bool(doc and doc.get("last_run_date") == today_str)


async def _mark_run_today(today_str: str, slot: str = "morning") -> None:
    from app.core.tenant import get_tenant_context

    ctx = get_tenant_context()
    cid = (ctx.company_id if ctx else None) or "default"
    db = get_database()
    if db is None:
        return
    key = _reminder_config_key(cid, slot)
    await db.system_config.update_one(
        {"key": key},
        {
            "$set": {
                "key": key,
                "last_run_date": today_str,
                "updated_at": datetime.now(PK_TZ).isoformat(),
            }
        },
        upsert=True,
    )


def _reminder_html(name: str, cycle_key: str, missing: list, due_on: str, app_url: str) -> str:
    forms = ", ".join("self-evaluation" if m == "self" else "team evaluation" for m in missing) or "your evaluation"
    return f"""<!DOCTYPE html>
<html><body style="font-family:sans-serif;color:#18181b">
  <p>Hi {name},</p>
  <p>Your monthly evaluation for {cycle_key} is still outstanding ({forms}).</p>
  <p>Please submit before the last working day ({due_on}).</p>
  <p><a href="{app_url}">Open evaluations</a></p>
</body></html>"""


async def send_reminder_to_user(
    user: dict,
    missing: list,
    window: dict,
    company: Optional[dict] = None,
    *,
    scheduled_date: Optional[str] = None,
    slot: str = "morning",
) -> bool:
    uid = str(user.get("id") or user.get("_id") or "").strip()
    name = user.get("full_name") or user.get("name") or "there"
    forms = ", ".join("self-evaluation" if m == "self" else "team evaluation" for m in missing) or "your evaluation"

    email_ok = False
    email = user.get("email")
    if email:
        from app.core.origins import effective_frontend_url

        app_url = f"{effective_frontend_url(settings)}/evaluations"
        html = _reminder_html(name, window["cycle_key"], missing, window["due_on"], app_url)
        try:
            email_ok = await EmailService.send_html_email(
                recipient_email=email,
                subject=f"Reminder: submit your {window['cycle_key']} evaluation",
                html=html,
                recipient_name=name,
                company=company,
            )
        except Exception as exc:
            logger.warning("eval reminder email failed user=%s err=%s", uid, exc)

    push_ok = False
    if uid:
        try:
            from app.services import push_service

            should_push = True
            if scheduled_date:
                claim_kind = "evaluation_reminder" if slot == "morning" else f"evaluation_reminder:{slot}"
                should_push = await push_service.try_claim_scheduled_push(uid, scheduled_date, claim_kind)
            if should_push:
                res = await push_service.dispatch_to_users(
                    [uid],
                    title=f"Evaluation reminder ({window['cycle_key']})",
                    body=f"Please submit your {forms} before {window['due_on']}.",
                    kind="evaluation_reminder",
                    data={
                        "route": "/evaluations",
                        "url": "/evaluations",
                        "cycle_key": window["cycle_key"],
                        "due_on": window["due_on"],
                        "missing": missing,
                    },
                )
                push_ok = bool((res.get("in_app") or 0) > 0 or (res.get("sent") or 0) > 0 or (res.get("web_sent") or 0) > 0)
        except Exception as exc:
            logger.warning("eval reminder push failed user=%s err=%s", uid, exc)

    return email_ok or push_ok


async def run_evaluation_reminder_check(
    company: Optional[dict] = None,
    now_override: Optional[datetime] = None,
    *,
    slot: str = "morning",
) -> int:
    now = now_override or datetime.now(PK_TZ)
    today = now.date()
    today_str = today.isoformat()
    window = await window_for_today(today=today)
    if not window.get("is_open"):
        return 0
    index = await load_off_day_index(today, today)
    if not index.is_workday(today):
        return 0
    fillers = await expected_fillers()
    count = 0
    for person in fillers:
        missing = await outstanding_for_user(person, window["cycle_key"])
        if not missing:
            continue
        try:
            ok = await send_reminder_to_user(
                person,
                missing,
                window,
                company=company,
                scheduled_date=today_str,
                slot=slot,
            )
            if ok:
                count += 1
        except Exception as exc:
            logger.warning("eval reminder failed user=%s err=%s", person.get("id"), exc)
    logger.info("evaluation reminders sent=%s cycle=%s slot=%s", count, window["cycle_key"], slot)
    return count


async def _run_slots_for_now(now_dt: datetime, company: Optional[dict] = None) -> None:
    today_s = now_dt.strftime("%Y-%m-%d")
    hour = now_dt.hour
    if 9 <= hour < 14:
        if not await _has_run_today(today_s, "morning"):
            await run_evaluation_reminder_check(company=company, now_override=now_dt, slot="morning")
            await _mark_run_today(today_s, "morning")
    elif hour >= 14:
        if not await _has_run_today(today_s, "afternoon"):
            await run_evaluation_reminder_check(company=company, now_override=now_dt, slot="afternoon")
            await _mark_run_today(today_s, "afternoon")


async def start_evaluation_reminder_scheduler():
    from app.config import settings as app_settings
    from app.core.job_locks import job_lease
    from app.core.tenant import company_tz, for_each_active_company

    logger.info("Evaluation reminder worker started.")
    while True:
        try:
            async with job_lease("evaluation_reminders", ttl_seconds=180) as acquired:
                if acquired:
                    if getattr(app_settings, "MULTI_TENANT_ENABLED", False):

                        async def _one(comp: dict):
                            tz_str = company_tz(comp)
                            try:
                                tz = ZoneInfo(tz_str)
                            except Exception:
                                tz = PK_TZ
                            await _run_slots_for_now(datetime.now(tz), company=comp)

                        await for_each_active_company(_one, module="evaluations")
                    else:
                        await _run_slots_for_now(datetime.now(PK_TZ))
            await asyncio.sleep(180)
        except asyncio.CancelledError:
            logger.info("Evaluation reminder worker cancelled.")
            break
        except Exception as err:
            logger.error("evaluation reminder loop: %s", err)
            await asyncio.sleep(180)
