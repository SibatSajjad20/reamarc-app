"""Build the monthly summary: deterministic scores + optional Groq narrative."""
from __future__ import annotations

import json
import logging
from calendar import month_name, monthrange
from datetime import date as dtdate, datetime, timezone
from typing import Any, Dict, List, Optional

import httpx
from fastapi import HTTPException, status

from app.config import settings
from app.database import get_database
from app.services.evaluation_attendance import month_snapshots
from app.services.evaluation_pdf import summary_pdf_bytes
from app.services.evaluation_scoring import score_employee
from app.services.evaluation_service import can_review, inbox, list_comments
from app.services.evaluation_window import PK_TZ, window_for_today
from app.services.workdays import load_off_day_index

logger = logging.getLogger("app.evaluation_ai")
GROQ_BASE_URL = "https://api.groq.com/openai/v1"
GROQ_MODEL = "llama-3.3-70b-versatile"


def _fallback_blocks(answers: Dict[str, Any], comments: List[Dict[str, Any]], scored: Dict[str, Any]) -> Dict[str, str]:
    goals = answers.get("goals") or []
    met = [g.get("goal") for g in goals if str(g.get("status") or "").lower() in ("met", "achieved")]
    missed = [g.get("goal") for g in goals if str(g.get("status") or "").lower() not in ("met", "achieved", "")]
    next_g = [g.get("goal") for g in (answers.get("next_goals") or []) if g.get("goal")]
    comment_text = " ".join(c.get("body") or "" for c in comments)
    return {
        "targets_achieved": "; ".join(str(x) for x in met if x) or (answers.get("top_achievements") or [""])[0] or "See form.",
        "missed_targets": "; ".join(str(x) for x in missed if x) or "None reported.",
        "next_goals": "; ".join(str(x) for x in next_g) or "See form.",
        "improvement": answers.get("areas_to_improve") or "See form.",
        "exceptions": answers.get("challenges") or "",
        "red_flags": comment_text[:500] if scored.get("status") == "HR follow-up" else "",
        "how_to_improve": answers.get("areas_to_improve") or comment_text[:400],
    }


async def _groq_narrative(payload: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    key = (settings.GROQ_API_KEY or "").strip()
    if not key:
        return None
    prompt = (
        "You write an HR monthly self-evaluation summary. "
        "Do not recompute avg_rating or status; they are already set and MUST be copied exactly. "
        "Return JSON {themes: string[], employees: [{user_id, targets_achieved, missed_targets, next_goals, improvement, exceptions, red_flags, how_to_improve}]}. "
        "Use self-ratings AND HR/admin comments. Red flags should reflect reviewer comments. "
        "Keep each field 1-4 short sentences.\n\n"
        + json.dumps(payload, default=str)[:18000]
    )
    try:
        async with httpx.AsyncClient(timeout=45.0) as client:
            resp = await client.post(
                f"{GROQ_BASE_URL}/chat/completions",
                headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                json={
                    "model": GROQ_MODEL,
                    "temperature": 0.2,
                    "response_format": {"type": "json_object"},
                    "messages": [
                        {"role": "system", "content": "Return only valid JSON."},
                        {"role": "user", "content": prompt},
                    ],
                },
            )
        if resp.status_code >= 400:
            logger.warning("groq summary failed status=%s", resp.status_code)
            return None
        data = resp.json()
        content = data["choices"][0]["message"]["content"]
        return json.loads(content)
    except Exception as exc:
        logger.warning("groq summary error: %s", exc)
        return None


async def generate_summary(current_user: dict, cycle_key: Optional[str] = None, db=None) -> Dict[str, Any]:
    if not can_review(current_user):
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="Only HR or admin can generate the summary.")
    db = db if db is not None else get_database()
    if db is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="Database unavailable.")
    board = await inbox(current_user, cycle_key=cycle_key, db=db)
    window = board["window"]
    year, month = window["year"], window["month"]
    index = await load_off_day_index(dtdate(year, month, 1), dtdate(year, month, monthrange(year, month)[1]))
    user_ids = [p["user"]["id"] for p in board["people"]]
    snaps = await month_snapshots(db, user_ids, year, month, index)

    glance = []
    employees = []
    groq_input = []
    for row in board["people"]:
        uid = row["user"]["id"]
        self_sub = None
        if row.get("self") and row["self"].get("id"):
            self_sub = await db.evaluation_submissions.find_one({"id": row["self"]["id"]}, {"_id": 0})
        answers = (self_sub or {}).get("answers") or {}
        comments = []
        if self_sub:
            comments = await list_comments(self_sub["id"], db=db)
        scored = score_employee(answers, comments)
        att = snaps.get(uid) or {}
        glance.append(
            {
                "user_id": uid,
                "name": row["user"].get("full_name"),
                "role": row["user"].get("designation") or row["user"].get("department") or row["user"].get("role"),
                "days_present": att.get("days_present"),
                "working_days": att.get("working_days"),
                "late_arrivals": att.get("late_arrivals"),
                "avg_rating": scored["avg_rating"],
                "rating_starred": scored["rating_starred"],
                "self_avg": scored["self_avg"],
                "status": scored["status"],
            }
        )
        block = _fallback_blocks(answers, comments, scored)
        employees.append({"user_id": uid, "name": row["user"].get("full_name"), "role": glance[-1]["role"], "status": scored["status"], **block})
        groq_input.append(
            {
                "user_id": uid,
                "name": row["user"].get("full_name"),
                "self_avg": scored["self_avg"],
                "avg_rating": scored["avg_rating"],
                "status": scored["status"],
                "answers": answers,
                "uploaded_pdf_excerpt": ((self_sub or {}).get("uploaded_pdf_text") or "")[:2000],
                "comments": comments,
                "attendance": att,
            }
        )

    ai = await _groq_narrative({"cycle": window["cycle_key"], "people": groq_input})
    themes = (ai or {}).get("themes") if isinstance(ai, dict) else None
    if not themes:
        themes = [
            "Ratings combine employee self-scores with HR/admin comments and review scores.",
            "Follow up anyone marked HR follow-up even if their self-rating is high.",
        ]
    ai_emps = {e.get("user_id"): e for e in ((ai or {}).get("employees") or []) if isinstance(e, dict)}
    merged = []
    for emp in employees:
        extra = ai_emps.get(emp["user_id"]) or {}
        item = dict(emp)
        for k in ("targets_achieved", "missed_targets", "next_goals", "improvement", "exceptions", "red_flags", "how_to_improve"):
            if extra.get(k):
                item[k] = extra[k]
        merged.append(item)

    prepared_on = datetime.now(PK_TZ).strftime("%d %B %Y")
    report = {
        "cycle_key": window["cycle_key"],
        "period_label": f"{month_name[month]} {year}",
        "employee_count": len(glance),
        "prepared_by": current_user.get("full_name") or current_user.get("role") or "HR",
        "prepared_on": prepared_on,
        "glance": glance,
        "themes": themes,
        "employees": merged,
    }
    pdf = summary_pdf_bytes(report)
    now = datetime.now(timezone.utc).isoformat()
    path = None
    try:
        from app.core.uploads import save_upload_bytes

        path = await save_upload_bytes(
            db,
            relative_key=f"evaluations/{window['cycle_key']}-summary.pdf",
            content=pdf,
            original_name=f"Self_Evaluation_Summary_{window['cycle_key']}.pdf",
            content_type="application/pdf",
        )
    except Exception as exc:
        logger.warning("eval summary upload skipped: %s", exc)
    await db.evaluation_reports.update_one(
        {"cycle_key": window["cycle_key"]},
        {
            "$set": {
                "id": f"eval-report-{window['cycle_key']}",
                "cycle_key": window["cycle_key"],
                "generated_by": str(current_user.get("id") or ""),
                "generated_at": now,
                "report": report,
                "pdf_path": path,
            }
        },
        upsert=True,
    )
    return {"report": report, "pdf": pdf, "pdf_path": path, "window": window}
