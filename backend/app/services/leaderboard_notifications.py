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


def _rank_medal(rank: int) -> str:
    if rank == 1:
        return "🥇"
    if rank == 2:
        return "🥈"
    if rank == 3:
        return "🥉"
    return "🏅"


def _rank_label(rank: int) -> str:
    if rank in (1, 2, 3):
        return f"{_rank_medal(rank)} #{rank}"
    return f"#{rank}"


def compute_rank_change_notifications(
    prev_ranks: Dict[str, int],
    new_rows: List[LeaderboardRow],
    *,
    actor_user_id: Optional[str] = None,
    actor_name: Optional[str] = None,
) -> List[Dict[str, Any]]:
    """Pure diff between previous and current weekly ranks -> notification payloads with expressive emojis."""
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

        pct = int(round(float(row.shift_completion_pct or 0.0)))

        if new_rank < old_rank:
            if new_rank == 1:
                title = "👑 You're #1 on the Leaderboard!"
                body = (
                    f"🔥 You jumped from {_rank_label(old_rank)} to 🥇 #1 "
                    f"({pct}% of shift logged this week). Keep the crown!"
                )
            elif new_rank in (2, 3):
                medal = _rank_medal(new_rank)
                title = f"{medal} Podium alert! You climbed to #{new_rank}!"
                body = (
                    f"🚀 Up from {_rank_label(old_rank)} to {medal} #{new_rank} "
                    f"({pct}% of shift logged). You're in the top 3 this week!"
                )
            else:
                spots = old_rank - new_rank
                spot_word = "spot" if spots == 1 else "spots"
                title = f"🚀 You moved up to #{new_rank}!"
                body = (
                    f"📈 You climbed {spots} {spot_word} from {_rank_label(old_rank)} "
                    f"to #{new_rank} ({pct}% of shift logged this week)."
                )
            notifications.append({
                "user_id": uid,
                "kind": "leaderboard_rank_up",
                "title": title,
                "body": body,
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
                if old_rank == 1 and actor_new_rank == 1:
                    title = f"⚡ {display_actor} took #1 from you!"
                    body = (
                        f"👀 {display_actor} claimed 🥇 #1 — you're now {_rank_label(new_rank)}. "
                        f"Log your hours to reclaim the crown! 💪"
                    )
                else:
                    title = f"⚡ {display_actor} passed you on the Leaderboard!"
                    body = (
                        f"👀 {display_actor} jumped to {_rank_label(actor_new_rank)}, "
                        f"putting you at {_rank_label(new_rank)} this week. Time to catch up! 💪"
                    )
                notifications.append({
                    "user_id": uid,
                    "kind": "leaderboard_overtaken",
                    "title": title,
                    "body": body,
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
                    "title": f"📉 Leaderboard update: you're now {_rank_label(new_rank)}",
                    "body": (
                        f"Your spot shifted from {_rank_label(old_rank)} to {_rank_label(new_rank)} "
                        f"({pct}% of shift logged this week). Log your work to climb back up! 💪"
                    ),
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

        period_key = f"{company_id}:week:{res.from_date}"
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
