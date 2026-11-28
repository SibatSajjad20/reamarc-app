from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.core.security import get_current_user
from app.database import get_database
from app.schemas.leaderboard import (
    LeaderboardMetric,
    LeaderboardPeriod,
    LeaderboardResponse,
)
from app.services.company_modules import (
    module_disabled_http_detail,
    module_enabled,
    modules_from_user,
)
from app.services.leaderboard_service import get_leaderboard

router = APIRouter(
    prefix="/leaderboard",
    tags=["Leaderboard"],
    responses={
        401: {"description": "Unauthorized"},
        403: {"description": "Forbidden"},
    },
)


@router.get("", response_model=LeaderboardResponse)
async def read_leaderboard(
    period: LeaderboardPeriod = Query("week", description="week | month | custom"),
    from_date: Optional[str] = Query(None, alias="from", description="YYYY-MM-DD (required for custom)"),
    to_date: Optional[str] = Query(None, alias="to", description="YYYY-MM-DD (required for custom)"),
    department: Optional[str] = Query(None, description="Optional department filter"),
    metric: LeaderboardMetric = Query("shift_completion", description="shift_completion | logged_hours | time_at_work | accuracy"),
    current_user: dict = Depends(get_current_user),
):
    role = str(current_user.get("role") or "").strip().lower()
    if role == "client":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Leaderboard is only available to internal company members.",
        )

    if not module_enabled(modules_from_user(current_user), "leaderboard"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=module_disabled_http_detail("leaderboard"),
        )

    db = get_database()
    return await get_leaderboard(
        current_user=current_user,
        period=period,
        from_date=from_date,
        to_date=to_date,
        department=department,
        metric=metric,
        db=db,
    )
