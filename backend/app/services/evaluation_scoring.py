"""Blend self-ratings with HR/admin review scores and comments."""
from __future__ import annotations

import re
from statistics import mean
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

SELF_COMPETENCY_KEYS: Tuple[str, ...] = (
    "quality_of_work",
    "productivity_deadlines",
    "job_knowledge",
    "communication",
    "teamwork",
    "initiative",
    "accountability",
    "adaptability",
    "attendance_punctuality",
    "onsite_remote_coordination",
)

STATUS_ON_TRACK = "On track"
STATUS_MONITOR = "Monitor"
STATUS_FOLLOW_UP = "HR follow-up"

_SEVERE = re.compile(
    r"\b(misleading|red\s*flag|not completing|verify|fabricat|dishonest|"
    r"extreme late|hr follow-?up|needs verification|unaccounted)\b",
    re.I,
)
_MILD = re.compile(
    r"\b(punctuality|late arrivals?|training|monitor|delay|deadline|"
    r"communication|evidence|blank section)\b",
    re.I,
)


def _as_rating(value: Any) -> Optional[float]:
    if value is None or value == "":
        return None
    try:
        n = float(value)
    except (TypeError, ValueError):
        return None
    if n < 1 or n > 5:
        return None
    return n


def self_average(answers: Optional[Dict[str, Any]]) -> Optional[float]:
    answers = answers or {}
    ratings = answers.get("competency_ratings") or {}
    nums: List[float] = []
    for key in SELF_COMPETENCY_KEYS:
        n = _as_rating(ratings.get(key) if isinstance(ratings, dict) else None)
        if n is not None:
            nums.append(n)
    overall = _as_rating(answers.get("overall_self_rating"))
    if overall is not None and not nums:
        nums.append(overall)
    if not nums:
        return None
    return round(mean(nums), 1)


def reviewer_scores(comments: Iterable[Dict[str, Any]]) -> List[float]:
    by_role: Dict[str, List[float]] = {}
    for c in comments or []:
        role = str(c.get("author_role") or "").strip().lower()
        score = _as_rating(c.get("review_score"))
        if score is None:
            continue
        by_role.setdefault(role, []).append(score)
    out: List[float] = []
    for role in ("hr", "admin"):
        vals = by_role.get(role) or []
        if vals:
            out.append(mean(vals))
    if not out:
        leftover = [_as_rating(c.get("review_score")) for c in comments or []]
        out = [v for v in leftover if v is not None]
    return out


def adjusted_average(
    self_avg: Optional[float],
    comments: Iterable[Dict[str, Any]],
) -> Tuple[Optional[float], bool]:
    """Return (adjusted_avg, footnote_star). Star when not the raw self average."""
    scores = reviewer_scores(comments)
    if self_avg is None and not scores:
        return None, False
    if self_avg is None:
        return round(mean(scores), 1), True
    if not scores:
        return self_avg, False
    rev = mean(scores)
    return round(mean([self_avg, rev]), 1), True


def comment_severity(comments: Iterable[Dict[str, Any]]) -> str:
    text = " ".join(str(c.get("body") or "") for c in comments or [])
    if _SEVERE.search(text):
        return "severe"
    if _MILD.search(text):
        return "mild"
    return "none"


def compute_status(
    adjusted_avg: Optional[float],
    comments: Iterable[Dict[str, Any]],
) -> str:
    sev = comment_severity(comments)
    if sev == "severe":
        return STATUS_FOLLOW_UP
    if adjusted_avg is not None and adjusted_avg < 3.0:
        return STATUS_FOLLOW_UP
    if sev == "mild":
        return STATUS_MONITOR
    if adjusted_avg is not None and adjusted_avg < 4.0:
        return STATUS_MONITOR
    if adjusted_avg is not None and adjusted_avg >= 4.0 and sev == "none":
        return STATUS_ON_TRACK
    return STATUS_MONITOR


def score_employee(
    answers: Optional[Dict[str, Any]],
    comments: Sequence[Dict[str, Any]],
) -> Dict[str, Any]:
    self_avg = self_average(answers)
    adjusted, starred = adjusted_average(self_avg, comments)
    status = compute_status(adjusted, comments)
    return {
        "self_avg": self_avg,
        "avg_rating": adjusted,
        "rating_starred": starred,
        "status": status,
        "severity": comment_severity(comments),
    }
