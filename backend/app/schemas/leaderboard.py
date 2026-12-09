from __future__ import annotations

from typing import List, Literal, Optional
from pydantic import BaseModel, Field

LeaderboardMetric = Literal["shift_completion", "logged_hours", "time_at_work", "accuracy"]
LeaderboardPeriod = Literal["week", "month", "custom"]


class LeaderboardDayBreakdown(BaseModel):
    date: str
    state: str
    label: str
    scheduled: bool = False
    on_leave: bool = False
    expected_hours: Optional[float] = 0.0
    logged_hours: Optional[float] = 0.0
    at_work_hours: Optional[float] = 0.0
    capped_logged_hours: Optional[float] = 0.0
    gap_hours: Optional[float] = 0.0
    counts_toward_shift: bool = False
    counts_toward_accuracy: bool = False


class LeaderboardRow(BaseModel):
    user_id: str
    rank: int
    name: str
    avatar_url: Optional[str] = None
    role: str
    department: str
    logged_hours: Optional[float] = 0.0
    time_at_work: Optional[float] = 0.0
    expected_hours: Optional[float] = 0.0
    shift_completion_pct: float = 0.0
    accuracy_pct: float = 0.0
    over_logged_hours: float = 0.0
    under_logged_hours: Optional[float] = 0.0
    streak: int = 0
    trend: Optional[int] = None
    missing_checkout_days: int = 0
    settled_days: int = 0
    counted_days: int = 0
    pending_days: int = 0
    missed_days: int = 0
    is_current_user: bool = False
    can_expand: bool = False
    days: List[LeaderboardDayBreakdown] = Field(default_factory=list)


class LeaderboardNoActivityMember(BaseModel):
    user_id: str
    name: str
    avatar_url: Optional[str] = None
    role: str
    department: str
    pending_days: int = 0
    missing_checkout_days: int = 0


class LeaderboardNotEnoughDaysMember(BaseModel):
    user_id: str
    name: str
    avatar_url: Optional[str] = None
    role: str
    department: str
    settled_days: int = 0
    min_settled_days: int = 0
    pending_days: int = 0
    missing_checkout_days: int = 0


class LeaderboardMyStatus(BaseModel):
    state: Literal["ranked", "not_enough_days", "no_activity", "excluded"]
    settled_days: int = 0
    min_settled_days: int = 0
    pending_days: int = 0
    missing_checkout_days: int = 0


class LeaderboardTopDepartment(BaseModel):
    name: str
    hours: float


class LeaderboardSummary(BaseModel):
    team_total_hours: float = 0.0
    team_total_hours_delta: float = 0.0
    avg_hours_per_person: float = 0.0
    avg_hours_per_person_delta: float = 0.0
    top_department: Optional[LeaderboardTopDepartment] = None
    total_people: int = 0


class LeaderboardMyRank(BaseModel):
    row: LeaderboardRow
    total_people: int
    next_rank: Optional[int] = None
    next_rank_name: Optional[str] = None
    gap_hours: Optional[float] = None
    gap_value: Optional[float] = None
    progress_pct: float = Field(default=100.0, ge=0.0, le=100.0)
    tied_on_metric: bool = False


class LeaderboardResponse(BaseModel):
    period: LeaderboardPeriod
    metric: LeaderboardMetric
    from_date: str
    to_date: str
    prev_from_date: str
    prev_to_date: str
    department: Optional[str] = None
    departments: List[str] = Field(default_factory=list)
    rows: List[LeaderboardRow] = Field(default_factory=list)
    not_enough_days: List[LeaderboardNotEnoughDaysMember] = Field(default_factory=list)
    no_activity: List[LeaderboardNoActivityMember] = Field(default_factory=list)
    summary: LeaderboardSummary
    me: Optional[LeaderboardMyRank] = None
    my_status: Optional[LeaderboardMyStatus] = None
    min_settled_days: int = 0
    provisional: bool = False
    show_raw_hours: bool = True
