"""
Leaderboard rank-change and overtake push notifications.

Triggered asynchronously when a Daily Log entry is created or updated.
Compares current-week Shift completion % ranks against the last stored snapshot
per company and dispatches push + in-app notifications via push_service.dispatch_to_users.
"""
from __future__ import annotations

import asyncio
import logging
from datetime import date, datetime, timezone
from typing import Any, Dict, List, Optional

from app.core.tenant import tenant_scope
from app.database import get_database
from app.schemas.leaderboard import LeaderboardRow
from app.services.company_modules import get_company_modules, module_enabled
from app.services.leaderboard_service import get_leaderboard, invalidate_leaderboard_cache
from app.services.push_service import dispatch_to_users

logger = logging.getLogger("app.leaderboard_notifications")


def compute_rank_change_notifications(
    prev_ranks: Dict[str, int],
    new_rows: List[LeaderboardRow],
    *,
    actor_user_id: Optional[str] = None,
    actor_name: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """Pure diff between previous and current weekly ranks -> notification payloads."""
    if not prev_ranks or not new_rows:
        return []

    new_rank_map = {r.user_id: r.rank for r in new_rows}
    actor_id = str(actor_user_id or "")
    actor_new_rank = new_rank_map.get(actor_id) if actor_id else None
    actor_old_rank = prev_ranks.get(actor_id) if actor_id else None
    display_actor = (actor_name or "A teammate").strip() or "A teammate"

    notifications: List[Dict[str, Any]] = []
    for row in new_rows:
        uid = row.user_id
        old_rank = prev_ranks.get(uid)
        new_rank = row.rank
        if old_rank is None or old_rank == new_rank:
            continue

        if new_rank < old_rank:
            notifications.append({
                "user_id": uid,
                "kind": "leaderboard_rank_up",
                "title": f"You moved up to #{new_rank}!",
                "body": f"You climbed from #{old_rank} to #{new_rank} on this week's Leaderboard.",
                "data": {
                    "path": "/leaderboard",
                    "old_rank": old_rank,
                    "new_rank": new_rank,
                },
            })
        else:
            # User moved down — check if the actor specifically overtook them.
            overtaken_by_actor = (
                bool(actor_id)
                and uid != actor_id
                and actor_new_rank is not None
                and actor_new_rank < new_rank
                and (actor_old_rank is None or actor_old_rank >= old_rank)
            )
            if overtaken_by_actor:
                notifications.append({
                    "user_id": uid,
                    "kind": "leaderboard_overtaken",
                    "title": f"{display_actor} passed you on the Leaderboard!",
                    "body": f"{display_actor} moved into #{actor_new_rank}. You're now #{new_rank} this week.",
                    "data": {
                        "path": "/leaderboard",
                        "old_rank": old_rank,
                        "new_rank": new_rank,
                        "overtaken_by": actor_id,
                    },
                })
            else:
                notifications.append({
                    "user_id": uid,
                    "kind": "leaderboard_rank_down",
                    "title": f"Leaderboard rank update: #{new_rank}",
                    "body": f"Your position moved from #{old_rank} to #{new_rank} on this week's Leaderboard.",
                    "data": {
                        "path": "/leaderboard",
                        "old_rank": old_rank,
                        "new_rank": new_rank,
                    },
                })
    return notifications


async def notify_leaderboard_rank_changes(
    *,
    company_id: str,
    actor_user_id: Optional[str] = None,
    actor_name: Optional[str] = None,
    db: Any = None,
    today_override: Optional[date] = None,
) -> List[Dict[str, Any]]:
    """Recompute weekly shift_completion ranks, persist snapshot, and push rank-change alerts."""
    if not company_id:
        return []

    mods = await get_company_modules(company_id)
    if not module_enabled(mods, "leaderboard"):
        return []

    invalidate_leaderboard_cache(company_id)
    if db is None:
        db = get_database()
    if db is None:
        return []

    with tenant_scope(company_id=company_id, user_id=actor_user_id):
        res = await get_leaderboard(
            current_user={
                "id": actor_user_id or "system",
                "company_id": company_id,
                "role": "admin",
                "company_modules": ["leaderboard"],
            },
            period="week",
            metric="shift_completion",
            db=db,
            today_override=today_override,
        )

        period_key = f"week:{res.from_date}"
        new_ranks = {r.user_id: r.rank for r in res.rows}
        prev_doc = await db.leaderboard_rank_snapshots.find_one({"period_key": period_key})
        prev_ranks = dict(prev_doc.get("ranks") or {}) if prev_doc else {}

        now_iso = datetime.now(timezone.utc).isoformat()
        await db.leaderboard_rank_snapshots.update_one(
            {"period_key": period_key},
            {
                "$set": {
                    "period_key": period_key,
                    "ranks": new_ranks,
                    "updated_at": now_iso,
                }
            },
            upsert=True,
        )

        if not prev_ranks:
            # First snapshot of the week establishes the baseline without flooding users.
            return []

        notifications = compute_rank_change_notifications(
            prev_ranks,
            res.rows,
            actor_user_id=actor_user_id,
            actor_name=actor_name,
        )
        for item in notifications:
            try:
                await dispatch_to_users(
                    user_ids=[item["user_id"]],
                    title=item["title"],
                    body=item["body"],
                    kind=item["kind"],
                    sender_id=actor_user_id,
                    sender_name=actor_name,
                    data=item["data"],
                )
            except Exception as exc:
                logger.warning(
                    "Failed to dispatch leaderboard notification (%s) to %s: %s",
                    item["kind"],
                    item["user_id"],
                    exc,
                )
        return notifications


def schedule_leaderboard_rank_check(
    company_id: Optional[str],
    actor_user_id: Optional[str] = None,
    actor_name: Optional[str] = None,
) -> None:
    """Fire-and-forget wrapper called after Daily Log create/update."""
    if not company_id:
        return

    async def _runner() -> None:
        try:
            await notify_leaderboard_rank_changes(
                company_id=str(company_id),
                actor_user_id=actor_user_id,
                actor_name=actor_name,
            )
        except Exception as exc:
            logger.warning("Background leaderboard rank check failed: %s", exc)

    try:
        asyncio.create_task(_runner())
    except RuntimeError:
        pass
