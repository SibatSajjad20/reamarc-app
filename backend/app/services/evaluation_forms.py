"""Blank form templates and validation for self-eval and team-lead PE."""
from __future__ import annotations

from typing import Any, Dict, List, Optional

from fastapi import HTTPException, status

from app.services.evaluation_scoring import SELF_COMPETENCY_KEYS, _as_rating

SELF_COMPETENCY_LABELS = {
    "quality_of_work": "Quality of work",
    "productivity_deadlines": "Productivity and meeting deadlines",
    "job_knowledge": "Job knowledge and technical skills",
    "communication": "Communication",
    "teamwork": "Teamwork and collaboration",
    "initiative": "Initiative and problem solving",
    "accountability": "Accountability and reliability",
    "adaptability": "Adaptability and learning",
    "attendance_punctuality": "Attendance and punctuality",
    "onsite_remote_coordination": "Onsite / remote coordination",
}

TEAM_AREA_KEYS = (
    "quality_of_work",
    "productivity_targets",
    "job_knowledge",
    "communication",
    "teamwork",
    "initiative",
    "attendance_punctuality",
    "professionalism",
    "adaptability",
    "policy_security",
)

TEAM_AREA_LABELS = {
    "quality_of_work": "Quality of work",
    "productivity_targets": "Productivity and meeting targets",
    "job_knowledge": "Job knowledge and skills",
    "communication": "Communication",
    "teamwork": "Teamwork and cooperation",
    "initiative": "Initiative and problem solving",
    "attendance_punctuality": "Attendance and punctuality",
    "professionalism": "Professionalism and conduct",
    "adaptability": "Adaptability and learning",
    "policy_security": "Policy and data security compliance",
}

FILLER_ROLES = frozenset({"team_member", "team_lead", "hr", "operations"})
REVIEWER_ROLES = frozenset({"hr", "admin", "operations"})
FORM_SELF = "self"
FORM_TEAM = "team"


def empty_self_answers(prefill: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    p = prefill or {}
    return {
        "full_name": p.get("full_name") or "",
        "employee_id": p.get("employee_id") or p.get("id") or "",
        "designation": p.get("designation") or p.get("job_title") or "",
        "department": p.get("department") or p.get("primary_department") or "",
        "work_location": p.get("work_location") or "Onsite",
        "reporting_manager": p.get("reporting_manager") or "",
        "review_type": "Monthly",
        "date_of_joining": p.get("joining_date") or "",
        "period_from": p.get("period_from") or "",
        "period_to": p.get("period_to") or "",
        "date_of_submission": "",
        "responsibilities": ["", "", "", ""],
        "goals": [
            {"goal": "", "target": "", "achieved": "", "status": ""},
            {"goal": "", "target": "", "achieved": "", "status": ""},
            {"goal": "", "target": "", "achieved": "", "status": ""},
        ],
        "top_achievements": ["", "", ""],
        "competency_ratings": {k: None for k in SELF_COMPETENCY_KEYS},
        "competency_comments": {k: "" for k in SELF_COMPETENCY_KEYS},
        "overall_self_rating": None,
        "challenges": "",
        "strengths": "",
        "areas_to_improve": "",
        "training_acquired": [
            {"name": "", "date": "", "how_helped": ""},
            {"name": "", "date": "", "how_helped": ""},
        ],
        "training_wanted": "",
        "next_goals": [
            {"goal": "", "measure": "", "target_date": ""},
            {"goal": "", "measure": "", "target_date": ""},
            {"goal": "", "measure": "", "target_date": ""},
        ],
        "company_feedback": "",
        "signoff_name": p.get("full_name") or "",
        "signoff_signature": "",
        "signoff_date": "",
        "manager_signoff_name": "",
        "manager_signoff_date": "",
        "hr_signoff_name": "",
        "hr_signoff_date": "",
        "manager_comments": "",
        "hr_received_on": "",
        "hr_filed_by": "",
    }


def empty_team_answers(lead: Optional[Dict[str, Any]] = None, members: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
    lead = lead or {}
    rows = []
    for m in members or []:
        rows.append(
            {
                "user_id": m.get("id") or "",
                "full_name": m.get("full_name") or m.get("name") or "",
                "employee_id": m.get("employee_id") or m.get("id") or "",
                "job_title": m.get("designation") or m.get("job_title") or "",
                "department": m.get("department") or m.get("primary_department") or "",
                "date_of_joining": m.get("joining_date") or "",
                "employment_status": m.get("employment_type") or "Confirmed",
                "work_mode": m.get("work_location") or "Onsite",
                "ratings": {k: None for k in TEAM_AREA_KEYS},
                "comments": {k: "" for k in TEAM_AREA_KEYS},
                "final_score": None,
                "attendance": {
                    "working_days": "",
                    "days_present": "",
                    "leave_taken": "",
                    "late_arrivals": "",
                    "unapproved_absences": "",
                    "warnings_issued": "",
                },
                "achievements": ["", "", ""],
                "strengths": ["", "", ""],
                "improvements": [{"area": "", "action": ""}, {"area": "", "action": ""}, {"area": "", "action": ""}],
                "overall_rating": "",
            }
        )
    return {
        "form_no": "RDS/HR/PE-01",
        "version": "1.0",
        "classification": "Confidential (HR use only)",
        "evaluation_ref": "",
        "supervisor_name": lead.get("full_name") or "",
        "supervisor_designation": lead.get("designation") or "",
        "review_type": "Monthly",
        "period_from": "",
        "period_to": "",
        "date_of_evaluation": "",
        "date_of_review_meeting": "",
        "members": rows,
        "previous_goals": [
            {"goal": "", "target_date": "", "status": "", "remarks": ""},
            {"goal": "", "target_date": "", "status": "", "remarks": ""},
            {"goal": "", "target_date": "", "status": "", "remarks": ""},
        ],
        "previous_goals_na": False,
        "next_goals": [
            {"goal": "", "measure": "", "target_date": ""},
            {"goal": "", "measure": "", "target_date": ""},
            {"goal": "", "measure": "", "target_date": ""},
            {"goal": "", "measure": "", "target_date": ""},
        ],
        "training_plan": [
            {"need": "", "method": "", "timeline": ""},
            {"need": "", "method": "", "timeline": ""},
        ],
        "final_weighted_score": None,
        "overall_rating": "",
        "supervisor_recommendation": "",
        "supervisor_recommendation_other": "",
        "supervisor_comments": "",
        "hr_review": {
            "completed_on_time": "",
            "consistent_with_records": "",
            "supported_by_evidence": "",
            "training_noted": "",
            "recommended_action": "",
            "comments": "",
            "decision": "",
        },
        "signatures": {
            "employee_name": "",
            "employee_signature": "",
            "employee_date": "",
            "supervisor_name": lead.get("full_name") or "",
            "supervisor_signature": "",
            "supervisor_date": "",
            "dept_head_name": "",
            "dept_head_signature": "",
            "dept_head_date": "",
            "hr_name": "",
            "hr_signature": "",
            "hr_date": "",
        },
    }


def merge_answers(form_type: str, answers: Optional[Dict[str, Any]], prefill: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    base = empty_team_answers(prefill) if form_type == FORM_TEAM else empty_self_answers(prefill)
    incoming = answers if isinstance(answers, dict) else {}
    merged = {**base, **incoming}
    if form_type == FORM_SELF:
        ratings = {**base["competency_ratings"], **(incoming.get("competency_ratings") or {})}
        comments = {**base["competency_comments"], **(incoming.get("competency_comments") or {})}
        merged["competency_ratings"] = ratings
        merged["competency_comments"] = comments
        if not merged.get("responsibilities"):
            merged["responsibilities"] = list(base["responsibilities"])
        if not merged.get("goals"):
            merged["goals"] = list(base["goals"])
        else:
            goals = list(merged["goals"])
            while len(goals) < 3:
                goals.append({"goal": "", "target": "", "achieved": "", "status": ""})
            merged["goals"] = goals
        if not merged.get("top_achievements"):
            merged["top_achievements"] = list(base["top_achievements"])
        if not merged.get("training_acquired"):
            merged["training_acquired"] = list(base["training_acquired"])
        else:
            training = list(merged["training_acquired"])
            while len(training) < 2:
                training.append({"name": "", "date": "", "how_helped": ""})
            merged["training_acquired"] = training
        if not merged.get("next_goals"):
            merged["next_goals"] = list(base["next_goals"])
        else:
            next_goals = list(merged["next_goals"])
            while len(next_goals) < 3:
                next_goals.append({"goal": "", "measure": "", "target_date": ""})
            merged["next_goals"] = next_goals
    else:
        if not merged.get("members"):
            merged["members"] = list(base["members"])
        if not merged.get("hr_review"):
            merged["hr_review"] = dict(base["hr_review"])
        else:
            merged["hr_review"] = {**base["hr_review"], **(incoming.get("hr_review") or {})}
        if not merged.get("signatures"):
            merged["signatures"] = dict(base["signatures"])
        else:
            merged["signatures"] = {**base["signatures"], **(incoming.get("signatures") or {})}
    return merged


def validate_rating_map(ratings: Any, keys: tuple, *, required: bool) -> None:
    if ratings is None:
        ratings = {}
    if not isinstance(ratings, dict):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="Ratings must be an object.")
    for key in keys:
        val = ratings.get(key)
        if val is None or val == "":
            if required:
                raise HTTPException(status.HTTP_400_BAD_REQUEST, detail=f"Missing rating for {key}.")
            continue
        if _as_rating(val) is None:
            raise HTTPException(status.HTTP_400_BAD_REQUEST, detail=f"Invalid rating for {key} (must be 1–5).")


def validate_self_answers(answers: Dict[str, Any], *, submitting: bool) -> Dict[str, Any]:
    if not isinstance(answers, dict):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="Answers must be an object.")
    validate_rating_map(answers.get("competency_ratings"), SELF_COMPETENCY_KEYS, required=submitting)
    overall = answers.get("overall_self_rating")
    if overall not in (None, "") and _as_rating(overall) is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="Overall self-rating must be 1–5.")
    if submitting and _as_rating(overall) is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="Overall self-rating is required to submit.")
    return answers


def validate_team_answers(answers: Dict[str, Any], *, submitting: bool) -> Dict[str, Any]:
    if not isinstance(answers, dict):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="Answers must be an object.")
    members = answers.get("members") or []
    if submitting and not members:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="Team form must include team members.")
    for row in members:
        if not isinstance(row, dict):
            raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="Each team member row must be an object.")
        validate_rating_map(row.get("ratings"), TEAM_AREA_KEYS, required=submitting)
    return answers
