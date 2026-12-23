"""Extract evaluation responsibilities, goals, and achievements from daily logs and tasks."""
from __future__ import annotations

import json
import logging
from calendar import monthrange
from collections import defaultdict
from typing import Any, Dict, List, Optional

import httpx
from fastapi import HTTPException, status

from app.config import settings
from app.database import get_database
from app.services.evaluation_window import window_for_today

logger = logging.getLogger("app.evaluation_autofill")
GROQ_BASE_URL = "https://api.groq.com/openai/v1"
GROQ_MODEL = "llama-3.3-70b-versatile"

_NOISE_WORDS = frozenset({"standup", "daily standup", "meeting", "break", "lunch", "sync", "check-in"})


def _is_meaningful(text: str) -> bool:
    t = (text or "").strip().lower()
    if len(t) < 8:
        return False
    return t not in _NOISE_WORDS


def _map_task_status(raw: Any) -> str:
    s = str(raw or "").strip().lower().replace("_", " ")
    if s in ("done", "completed", "complete"):
        return "Met"
    if s in ("in progress", "review", "in review", "testing", "partly met"):
        return "Partly met"
    if s in ("todo", "backlog", "not met", "blocked"):
        return "Not met"
    return "Partly met"


def _deterministic_autofill(logs: List[Dict[str, Any]], tasks: List[Dict[str, Any]]) -> Dict[str, Any]:
    by_project: Dict[str, Dict[str, Any]] = defaultdict(lambda: {"hours": 0.0, "notes": []})
    completed_logs: List[Dict[str, Any]] = []

    for log in logs:
        proj = str(log.get("client_project") or "General").strip() or "General"
        hrs = float(log.get("hours_utilized") or 0.0)
        desc = str(log.get("task_description") or "").strip()
        deliv = str(log.get("deliverables") or "").strip()
        by_project[proj]["hours"] += hrs
        if _is_meaningful(desc) and desc not in by_project[proj]["notes"]:
            by_project[proj]["notes"].append(desc)
        if str(log.get("task_status") or "").strip().lower() in ("complete", "completed", "done") and (_is_meaningful(desc) or _is_meaningful(deliv)):
            completed_logs.append(log)

    ranked_projects = sorted(by_project.items(), key=lambda kv: kv[1]["hours"], reverse=True)
    responsibilities: List[str] = []
    for proj, info in ranked_projects[:4]:
        hrs_str = f"{info['hours']:.1f}h" if info["hours"] > 0 else ""
        sample = "; ".join(info["notes"][:2])
        if hrs_str and sample:
            responsibilities.append(f"{proj} ({hrs_str}): {sample}")
        elif sample:
            responsibilities.append(f"{proj}: {sample}")
        else:
            responsibilities.append(f"{proj} ({hrs_str})" if hrs_str else proj)

    def _task_rank(t: Dict[str, Any]) -> int:
        st = _map_task_status(t.get("status"))
        if st == "Met":
            return 0
        if st == "Partly met":
            return 1
        return 2

    sorted_tasks = sorted(tasks, key=_task_rank)
    goals: List[Dict[str, str]] = []
    for t in sorted_tasks[:4]:
        title = str(t.get("title") or "").strip()
        if not title:
            continue
        due = str(t.get("due_date") or t.get("department") or "").strip()
        desc = str(t.get("description") or "").strip()
        st = _map_task_status(t.get("status"))
        goals.append(
            {
                "goal": title,
                "target": due or "Cycle target",
                "achieved": desc or (f"Status: {t.get('status')}" if t.get("status") else ""),
                "status": st,
            }
        )

    if len(goals) < 3:
        for log in completed_logs:
            if len(goals) >= 4:
                break
            desc = str(log.get("task_description") or "").strip()
            if any(desc.lower() in g["goal"].lower() for g in goals):
                continue
            goals.append(
                {
                    "goal": desc,
                    "target": str(log.get("client_project") or "Cycle target"),
                    "achieved": str(log.get("deliverables") or f"Completed ({log.get('hours_utilized') or 0}h logged)"),
                    "status": "Met",
                }
            )

    top_achievements: List[str] = []
    for t in sorted_tasks:
        if _map_task_status(t.get("status")) != "Met":
            continue
        title = str(t.get("title") or "").strip()
        desc = str(t.get("description") or "").strip()
        if title:
            top_achievements.append(f"{title} — {desc}" if desc and desc.lower() != title.lower() else title)
        if len(top_achievements) >= 3:
            break

    if len(top_achievements) < 3:
        for log in sorted(completed_logs, key=lambda x: float(x.get("hours_utilized") or 0), reverse=True):
            if len(top_achievements) >= 3:
                break
            deliv = str(log.get("deliverables") or "").strip()
            desc = str(log.get("task_description") or "").strip()
            proj = str(log.get("client_project") or "").strip()
            text = deliv or desc
            if not text or any(text.lower() in a.lower() for a in top_achievements):
                continue
            top_achievements.append(f"{proj}: {text}" if proj else text)

    return {
        "responsibilities": responsibilities,
        "goals": goals,
        "top_achievements": top_achievements,
    }


async def _groq_autofill(logs: List[Dict[str, Any]], tasks: List[Dict[str, Any]], cycle_key: str) -> Optional[Dict[str, Any]]:
    key = (settings.GROQ_API_KEY or "").strip()
    if not key or (not logs and not tasks):
        return None

    compact_logs = [
        {
            "date": l.get("date"),
            "project": l.get("client_project"),
            "hours": l.get("hours_utilized"),
            "status": l.get("task_status"),
            "work": l.get("task_description"),
            "deliverables": l.get("deliverables"),
        }
        for l in logs[:80]
        if _is_meaningful(str(l.get("task_description") or "")) or _is_meaningful(str(l.get("deliverables") or ""))
    ]
    compact_tasks = [
        {
            "title": t.get("title"),
            "status": t.get("status"),
            "department": t.get("department"),
            "due_date": t.get("due_date"),
            "description": t.get("description"),
        }
        for t in tasks[:30]
    ]
    prompt = (
        f"You are helping an employee fill their {cycle_key} self-evaluation from their recorded daily logs and tasks.\n"
        "Rules:\n"
        "1. Only use facts present in the provided logs and tasks. Never invent metrics, dates, or projects.\n"
        "2. Group repetitive daily log entries by project/theme and ignore trivial routine entries (standups, breaks).\n"
        "3. Return ONLY valid JSON with exact keys:\n"
        '   {"responsibilities": [3-4 concise strings], '
        '"goals": [{"goal": str, "target": str, "achieved": str, "status": "Met"|"Partly met"|"Not met"}], '
        '"top_achievements": [up to 3 concise strings]}.\n\n'
        + json.dumps({"daily_logs": compact_logs, "tasks": compact_tasks}, default=str)[:14000]
    )
    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            resp = await client.post(
                f"{GROQ_BASE_URL}/chat/completions",
                headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                json={
                    "model": GROQ_MODEL,
                    "temperature": 0.2,
                    "response_format": {"type": "json_object"},
                    "messages": [
                        {"role": "system", "content": "Return only valid JSON matching the requested schema."},
                        {"role": "user", "content": prompt},
                    ],
                },
            )
        if resp.status_code >= 400:
            logger.warning("groq autofill failed status=%s", resp.status_code)
            return None
        content = resp.json()["choices"][0]["message"]["content"]
        parsed = json.loads(content)
        if not isinstance(parsed, dict):
            return None
        goals = []
        for g in parsed.get("goals") or []:
            if isinstance(g, dict) and g.get("goal"):
                goals.append(
                    {
                        "goal": str(g.get("goal") or ""),
                        "target": str(g.get("target") or ""),
                        "achieved": str(g.get("achieved") or ""),
                        "status": _map_task_status(g.get("status")),
                    }
                )
        return {
            "responsibilities": [str(x) for x in (parsed.get("responsibilities") or []) if str(x).strip()][:4],
            "goals": goals[:4],
            "top_achievements": [str(x) for x in (parsed.get("top_achievements") or []) if str(x).strip()][:3],
        }
    except Exception as exc:
        logger.warning("groq autofill error: %s", exc)
        return None


async def autofill_from_work(current_user: dict, cycle_key: Optional[str] = None, db=None) -> Dict[str, Any]:
    db = db if db is not None else get_database()
    if db is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="Database unavailable.")
    window = await window_for_today(cycle_key=cycle_key)
    uid = str(current_user.get("id") or "")
    year, month = window["year"], window["month"]
    last_day = monthrange(year, month)[1]
    start_iso = f"{year:04d}-{month:02d}-01"
    end_iso = f"{year:04d}-{month:02d}-{last_day:02d}"

    logs = await db.daily_logs.find(
        {"user_id": uid, "date": {"$gte": start_iso, "$lte": end_iso}},
        {"_id": 0},
    ).to_list(length=300)

    tasks = await db.tasks.find(
        {"$or": [{"assignee_id": uid}, {"assignee_ids": uid}]},
        {"_id": 0},
    ).to_list(length=40)

    ai_result = await _groq_autofill(logs, tasks, window["cycle_key"])
    if ai_result and (ai_result.get("responsibilities") or ai_result.get("goals") or ai_result.get("top_achievements")):
        return {
            **ai_result,
            "source": "ai",
            "logs_used": len(logs),
            "tasks_used": len(tasks),
        }

    det = _deterministic_autofill(logs, tasks)
    return {
        **det,
        "source": "deterministic",
        "logs_used": len(logs),
        "tasks_used": len(tasks),
    }
