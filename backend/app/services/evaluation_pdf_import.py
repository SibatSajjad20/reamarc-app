"""Extract text, tables, and structured evaluation answers from an imported PDF."""
from __future__ import annotations

import io
import json
import logging
import re
from typing import Any, Dict, List, Optional

import fitz
import httpx
import pdfplumber
from fastapi import HTTPException, status

from app.config import settings
from app.services.evaluation_forms import (
    FORM_SELF,
    FORM_TEAM,
    SELF_COMPETENCY_LABELS,
    TEAM_AREA_KEYS,
    TEAM_AREA_LABELS,
    merge_answers,
)
from app.services.evaluation_scoring import SELF_COMPETENCY_KEYS, _as_rating

logger = logging.getLogger("app.evaluation_pdf_import")
GROQ_BASE_URL = "https://api.groq.com/openai/v1"
GROQ_MODEL = "llama-3.3-70b-versatile"

_SELF_LABEL_TO_KEY = {v.lower(): k for k, v in SELF_COMPETENCY_LABELS.items()}
_TEAM_LABEL_TO_KEY = {v.lower(): k for k, v in TEAM_AREA_LABELS.items()}


def _clean_cell(val: Any) -> str:
    if val is None:
        return ""
    return re.sub(r"\s+", " ", str(val)).strip()


def extract_pdf_text(pdf_bytes: bytes) -> str:
    """Extract readable text and AcroForm field values from a PDF."""
    if not pdf_bytes or not pdf_bytes.lstrip().startswith(b"%PDF-"):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail="Uploaded file is not a valid PDF.")
    try:
        doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    except Exception as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail=f"Could not open PDF: {exc}") from exc

    chunks: List[str] = []
    try:
        for page in doc:
            text = (page.get_text("text") or "").strip()
            if text:
                chunks.append(text)
            try:
                widgets = list(page.widgets() or [])
            except Exception:
                widgets = []
            field_lines = []
            for w in widgets:
                name = (getattr(w, "field_name", None) or "").strip()
                val = (getattr(w, "field_value", None) or "").strip()
                if name and val:
                    field_lines.append(f"{name}: {val}")
            if field_lines:
                chunks.append("\n".join(field_lines))
    finally:
        doc.close()

    combined = "\n\n".join(chunks).strip()
    if not combined:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            detail="No readable text was found in this PDF. Please upload a text-based PDF rather than a scanned image.",
        )
    return combined


def extract_pdf_tables(pdf_bytes: bytes) -> List[List[List[str]]]:
    """Extract all tables from a PDF using pdfplumber."""
    if not pdf_bytes or not pdf_bytes.lstrip().startswith(b"%PDF-"):
        return []
    tables: List[List[List[str]]] = []
    try:
        with pdfplumber.open(io.BytesIO(pdf_bytes)) as pdf:
            for page in pdf.pages:
                for raw_table in page.extract_tables() or []:
                    cleaned = [[_clean_cell(c) for c in row] for row in raw_table if row]
                    if cleaned:
                        tables.append(cleaned)
    except Exception as exc:
        logger.warning("pdfplumber table extraction failed: %s", exc)
    return tables


def _clamp_rating(val: Any) -> Optional[int]:
    num = _as_rating(val)
    if num is None:
        return None
    rounded = int(round(num))
    if 1 <= rounded <= 5:
        return rounded
    return None


def _strip_footer(text: str) -> str:
    text = re.sub(r"Reamarc Digital Solutions\s*·\s*reamarc\.io\s*·\s*hr@reamarc\.io", "", text, flags=re.IGNORECASE)
    text = re.sub(r"Page\s+\d+\s+of\s+\d+", "", text, flags=re.IGNORECASE)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def _extract_checked_option(text: str, prefix: str) -> str:
    m = re.search(rf"{re.escape(prefix)}\s*:?\s*([^\n]+)", text, re.IGNORECASE)
    if not m:
        return ""
    line = m.group(1)
    checked = re.search(r"\[X\]\s*([A-Za-z0-9\-\s/]+?)(?=\s*\[[ X]\]|$)", line, re.IGNORECASE)
    return checked.group(1).strip() if checked else ""


def _extract_between(text: str, start_patterns: List[str], stop_patterns: List[str], strip_prompts: List[str] = ()) -> str:
    start_re = re.compile(
        r"(?:^|\n)\s*(?:\d+\.\s*)?(?:" + "|".join(start_patterns) + r")\s*:?\s*(?:\n|$)",
        re.IGNORECASE,
    )
    m = start_re.search(text)
    if not m:
        return ""
    rest = text[m.end():]
    stop_re = re.compile(
        r"(?:^|\n)\s*(?:\d+\.\s*)?(?:" + "|".join(stop_patterns) + r")\b",
        re.IGNORECASE,
    )
    sm = stop_re.search(rest)
    chunk = rest[: sm.start()] if sm else rest[:1500]
    chunk = _strip_footer(chunk)
    for p in strip_prompts:
        chunk = re.sub(p, "", chunk, flags=re.IGNORECASE | re.DOTALL).strip()
    return re.sub(r"\n{3,}", "\n\n", chunk).strip()


def _parse_self_tables(tables: List[List[List[str]]], out: Dict[str, Any]) -> None:
    for tbl in tables:
        if not tbl:
            continue
        hdr = [c.lower() for c in tbl[0]]

        # Key-value 4-column employee details table
        if len(hdr) == 4 and hdr[0] == "full name":
            kv: Dict[str, str] = {}
            for row in tbl:
                if len(row) >= 2 and row[0]:
                    kv[row[0].lower()] = row[1]
                if len(row) >= 4 and row[2]:
                    kv[row[2].lower()] = row[3]
            for label, key in (
                ("reporting manager", "reporting_manager"),
                ("date of joining", "date_of_joining"),
                ("review period from", "period_from"),
                ("review period to", "period_to"),
                ("date of submission", "date_of_submission"),
            ):
                if kv.get(label):
                    out[key] = kv[label]
            continue

        # Responsibilities
        if hdr == ["#", "responsibility"]:
            items = [row[1] for row in tbl[1:] if len(row) >= 2 and row[1]]
            if items:
                out["responsibilities"] = (items + ["", "", "", ""])[:4]
            continue

        # Top achievements
        if hdr == ["#", "achievement"]:
            items = [row[1] for row in tbl[1:] if len(row) >= 2 and row[1]]
            if items:
                out["top_achievements"] = (items + ["", "", ""])[:3]
            continue

        # Goals table
        if len(hdr) >= 4 and "goal / objective" in hdr[0]:
            goals = []
            for row in tbl[1:]:
                if len(row) >= 4 and any(row[:4]):
                    goals.append({
                        "goal": row[0],
                        "target": row[1],
                        "achieved": row[2],
                        "status": row[3],
                    })
            if goals:
                out["goals"] = goals
            continue

        # Competency ratings & comments
        if len(hdr) >= 3 and hdr[0] == "competency" and "rating" in hdr[1]:
            ratings = dict(out.get("competency_ratings") or {})
            comments = dict(out.get("competency_comments") or {})
            for row in tbl[1:]:
                if len(row) < 2:
                    continue
                comp_key = _SELF_LABEL_TO_KEY.get(row[0].lower())
                if not comp_key:
                    continue
                r = _clamp_rating(row[1])
                if r is not None:
                    ratings[comp_key] = r
                if len(row) >= 3 and row[2]:
                    comments[comp_key] = row[2]
            out["competency_ratings"] = ratings
            out["competency_comments"] = comments
            continue

        # Training acquired
        if len(hdr) >= 3 and "training / skill acquired" in hdr[0]:
            rows = []
            for row in tbl[1:]:
                if len(row) >= 3 and any(row[:3]):
                    rows.append({"name": row[0], "date": row[1], "how_helped": row[2]})
            if rows:
                out["training_acquired"] = rows
            continue

        # Next goals
        if len(hdr) >= 3 and hdr[0] == "goal" and "measure" in hdr[1]:
            rows = []
            for row in tbl[1:]:
                if len(row) >= 3 and any(row[:3]):
                    rows.append({"goal": row[0], "measure": row[1], "target_date": row[2]})
            if rows:
                out["next_goals"] = rows
            continue

        # Sign-off
        if len(hdr) >= 4 and hdr[0] == "role" and hdr[1] == "name":
            for row in tbl[1:]:
                if len(row) >= 4 and row[0].lower() == "employee":
                    if row[1]:
                        out["signoff_name"] = row[1]
                    if row[3]:
                        out["signoff_date"] = row[3]


def _deterministic_parse_self(text: str, base: Dict[str, Any], tables: Optional[List[List[List[str]]]] = None) -> Dict[str, Any]:
    out = merge_answers(FORM_SELF, base)
    if tables:
        _parse_self_tables(tables, out)

    wl = _extract_checked_option(text, "Work location")
    if wl:
        out["work_location"] = wl
    rt = _extract_checked_option(text, "Review type")
    if rt:
        out["review_type"] = rt

    overall_m = re.search(
        r"Overall\s+(?:Self[- ]?)?Rating(?:\s*\([^)]*\))?\s*:?\s*\n?\s*([1-5](?:\.\d+)?)(?:\s*/\s*5)?",
        text,
        re.IGNORECASE,
    )
    if overall_m:
        clamped = _clamp_rating(overall_m.group(1))
        if clamped is not None:
            out["overall_self_rating"] = clamped

    stops = [
        r"Competency\s+Self[- ]?Rating",
        r"Challenges\s+Faced",
        r"Strengths\s+and\s+Areas\s+for\s+Improvement",
        r"My\s+key\s+strengths",
        r"Areas\s+where\s+I\s+want\s+to\s+improve",
        r"Learning\s+and\s+Development",
        r"Training\s+or\s+development\s+I\s+would\s+like\s+next",
        r"Goals\s+for\s+the\s+Next\s+Period",
        r"Feedback\s+for\s+the\s+Company",
        r"Sign[- ]?off",
        r"Manager\s+comments",
        r"HR\s+use\s+only",
    ]

    challenges = _extract_between(
        text,
        [r"Challenges\s+Faced"],
        stops,
        strip_prompts=[r"What obstacles did you face.*?would have helped\?"],
    )
    if challenges:
        out["challenges"] = challenges

    strengths = _extract_between(text, [r"My\s+key\s+strengths"], stops)
    if strengths:
        out["strengths"] = strengths

    areas = _extract_between(text, [r"Areas\s+where\s+I\s+want\s+to\s+improve"], stops)
    if areas:
        out["areas_to_improve"] = areas

    training_wanted = _extract_between(text, [r"Training\s+or\s+development\s+I\s+would\s+like\s+next"], stops)
    if training_wanted:
        out["training_wanted"] = training_wanted

    feedback = _extract_between(
        text,
        [r"Feedback\s+for\s+the\s+Company"],
        stops,
        strip_prompts=[r"How can Reamarc improve.*?management to know\?"],
    )
    if feedback:
        out["company_feedback"] = feedback

    return out


def _parse_team_tables(tables: List[List[List[str]]], out: Dict[str, Any]) -> None:
    members = list(out.get("members") or [])
    by_id = {str(m.get("employee_id") or "").strip().lower(): m for m in members if m.get("employee_id")}
    by_name = {str(m.get("full_name") or "").strip().lower(): m for m in members if m.get("full_name")}
    current_member: Optional[Dict[str, Any]] = members[0] if len(members) == 1 else None

    for tbl in tables:
        if not tbl:
            continue
        hdr = [c.lower() for c in tbl[0]]

        # Header metadata
        if len(hdr) == 4 and hdr[0] == "form no.":
            kv: Dict[str, str] = {}
            for row in tbl:
                if len(row) >= 2 and row[0]:
                    kv[row[0].lower()] = row[1]
                if len(row) >= 4 and row[2]:
                    kv[row[2].lower()] = row[3]
            for label, key in (
                ("evaluation ref. no.", "evaluation_ref"),
                ("supervisor name", "supervisor_name"),
                ("supervisor designation", "supervisor_designation"),
                ("period from", "period_from"),
                ("period to", "period_to"),
                ("date of evaluation", "date_of_evaluation"),
                ("date of review meeting", "date_of_review_meeting"),
            ):
                if kv.get(label):
                    out[key] = kv[label]
            continue

        # Member header block
        if len(hdr) == 4 and hdr[0] == "employee name":
            kv = {}
            for row in tbl:
                if len(row) >= 2 and row[0]:
                    kv[row[0].lower()] = row[1]
                if len(row) >= 4 and row[2]:
                    kv[row[2].lower()] = row[3]
            emp_id = kv.get("employee id", "").lower()
            emp_name = kv.get("employee name", "").lower()
            current_member = by_id.get(emp_id) or by_name.get(emp_name)
            if current_member is not None:
                if kv.get("work mode"):
                    current_member["work_mode"] = kv["work mode"]
                if kv.get("employment status"):
                    current_member["employment_status"] = kv["employment status"]
                fs = _clamp_rating(kv.get("final score (out of 5)"))
                if fs is not None:
                    current_member["final_score"] = fs
            continue

        # Member performance area ratings & comments
        if len(hdr) >= 4 and hdr[0] == "performance area" and current_member is not None:
            ratings = dict(current_member.get("ratings") or {})
            comments = dict(current_member.get("comments") or {})
            for row in tbl[1:]:
                if len(row) < 3:
                    continue
                k = _TEAM_LABEL_TO_KEY.get(row[0].lower())
                if not k:
                    continue
                r = _clamp_rating(row[2])
                if r is not None:
                    ratings[k] = r
                if len(row) >= 4 and row[3]:
                    comments[k] = row[3]
            current_member["ratings"] = ratings
            current_member["comments"] = comments
            continue

        # Member attendance
        if len(hdr) == 4 and hdr[0] == "working days" and current_member is not None:
            att = dict(current_member.get("attendance") or {})
            for row in tbl:
                for idx in (0, 2):
                    if len(row) > idx + 1 and row[idx]:
                        k = row[idx].lower().replace(" ", "_")
                        if k in att and row[idx + 1]:
                            att[k] = row[idx + 1]
            current_member["attendance"] = att
            continue

        if hdr == ["#", "achievement"] and current_member is not None:
            items = [row[1] for row in tbl[1:] if len(row) >= 2 and row[1]]
            if items:
                current_member["achievements"] = (items + ["", "", ""])[:3]
            continue

        if hdr == ["#", "strength"] and current_member is not None:
            items = [row[1] for row in tbl[1:] if len(row) >= 2 and row[1]]
            if items:
                current_member["strengths"] = (items + ["", "", ""])[:3]
            continue

        if len(hdr) >= 3 and hdr[0] == "#" and "area / observation" in hdr[1] and current_member is not None:
            rows = []
            for row in tbl[1:]:
                if len(row) >= 3 and (row[1] or row[2]):
                    rows.append({"area": row[1], "action": row[2]})
            if rows:
                current_member["improvements"] = rows
            continue

        if len(hdr) >= 4 and "goal set in the last review" in hdr[0]:
            rows = []
            for row in tbl[1:]:
                if len(row) >= 4 and any(row[:4]):
                    rows.append({"goal": row[0], "target_date": row[1], "status": row[2], "remarks": row[3]})
            if rows:
                out["previous_goals"] = rows
            continue

        if len(hdr) >= 4 and hdr[0] == "#" and hdr[1] == "goal":
            rows = []
            for row in tbl[1:]:
                if len(row) >= 4 and any(row[1:4]):
                    rows.append({"goal": row[1], "measure": row[2], "target_date": row[3]})
            if rows:
                out["next_goals"] = rows
            continue

        if len(hdr) >= 4 and hdr[0] == "#" and "training / development need" in hdr[1]:
            rows = []
            for row in tbl[1:]:
                if len(row) >= 4 and any(row[1:4]):
                    rows.append({"need": row[1], "method": row[2], "timeline": row[3]})
            if rows:
                out["training_needs"] = rows
            continue

    out["members"] = members


def _deterministic_parse_team(
    text: str,
    base: Dict[str, Any],
    tables: Optional[List[List[List[str]]]] = None,
) -> Dict[str, Any]:
    out = merge_answers(FORM_TEAM, base)
    if tables:
        _parse_team_tables(tables, out)
    return out


async def _groq_parse(form_type: str, pdf_text: str, base: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    key = (settings.GROQ_API_KEY or "").strip()
    if not key:
        return None
    template = merge_answers(form_type, base)
    if form_type == FORM_SELF:
        instructions = (
            "Extract any missing employee self-evaluation answers from the PDF text into JSON matching `template`. "
            "Do NOT clear or overwrite fields that are already populated in `template` unless the PDF clearly has a better value. "
            "Ratings in `competency_ratings` and `overall_self_rating` MUST be integers 1 to 5 (or null if absent)."
        )
    else:
        instructions = (
            "Extract any missing team evaluation answers from the PDF text into JSON matching `template`. "
            "For each entry in `members`, match by `full_name` and populate `ratings` (integers 1 to 5 for keys "
            + ", ".join(TEAM_AREA_KEYS)
            + "), `comments`, `final_score` (1 to 5), `strengths`, `improvements`, and `achievements`."
        )

    user_content = (
        f"{instructions}\n\n"
        f"Template JSON:\n{json.dumps(template, default=str)[:6000]}\n\n"
        f"PDF Text:\n{pdf_text[:14000]}"
    )
    try:
        async with httpx.AsyncClient(timeout=40.0) as client:
            resp = await client.post(
                f"{GROQ_BASE_URL}/chat/completions",
                headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
                json={
                    "model": GROQ_MODEL,
                    "temperature": 0.1,
                    "response_format": {"type": "json_object"},
                    "messages": [
                        {"role": "system", "content": "Return only valid JSON matching the template structure."},
                        {"role": "user", "content": user_content},
                    ],
                },
            )
        if resp.status_code >= 400:
            logger.warning("groq pdf parse failed status=%s", resp.status_code)
            return None
        content = resp.json()["choices"][0]["message"]["content"]
        parsed = json.loads(content)
        return parsed if isinstance(parsed, dict) else None
    except Exception as exc:
        logger.warning("groq pdf parse error: %s", exc)
        return None


def _has_meaningful_self_data(answers: Dict[str, Any]) -> bool:
    ratings = answers.get("competency_ratings") or {}
    rated = sum(1 for k in SELF_COMPETENCY_KEYS if ratings.get(k) is not None)
    return rated >= 5


def _sanitize_parsed(form_type: str, parsed: Dict[str, Any], base: Dict[str, Any]) -> Dict[str, Any]:
    merged = merge_answers(form_type, base)
    if form_type == FORM_SELF:
        for str_key in (
            "work_location",
            "review_type",
            "reporting_manager",
            "challenges",
            "strengths",
            "areas_to_improve",
            "training_wanted",
            "company_feedback",
            "signoff_name",
            "signoff_date",
        ):
            if not str(merged.get(str_key) or "").strip():
                v = parsed.get(str_key)
                if isinstance(v, str) and v.strip():
                    merged[str_key] = v.strip()

        if not any(str(x or "").strip() for x in (merged.get("responsibilities") or [])) and isinstance(parsed.get("responsibilities"), list):
            items = [str(x).strip() for x in parsed["responsibilities"] if str(x or "").strip()][:4]
            if items:
                merged["responsibilities"] = (items + ["", "", "", ""])[:4]

        if not any(str(x or "").strip() for x in (merged.get("top_achievements") or [])) and isinstance(parsed.get("top_achievements"), list):
            items = [str(x).strip() for x in parsed["top_achievements"] if str(x or "").strip()][:3]
            if items:
                merged["top_achievements"] = (items + ["", "", ""])[:3]

        if not any(any(str(g.get(k) or "").strip() for k in ("goal", "target", "achieved", "status")) for g in (merged.get("goals") or [])) and isinstance(parsed.get("goals"), list):
            goals = []
            for g in parsed["goals"][:5]:
                if isinstance(g, dict) and any(str(g.get(k) or "").strip() for k in ("goal", "target", "achieved", "status")):
                    goals.append({
                        "goal": str(g.get("goal") or "").strip(),
                        "target": str(g.get("target") or "").strip(),
                        "achieved": str(g.get("achieved") or "").strip(),
                        "status": str(g.get("status") or "").strip(),
                    })
            if goals:
                merged["goals"] = goals

        cr = parsed.get("competency_ratings")
        if isinstance(cr, dict):
            ratings = dict(merged.get("competency_ratings") or {})
            for k in SELF_COMPETENCY_KEYS:
                if ratings.get(k) is None:
                    clamped = _clamp_rating(cr.get(k))
                    if clamped is not None:
                        ratings[k] = clamped
            merged["competency_ratings"] = ratings

        cc = parsed.get("competency_comments")
        if isinstance(cc, dict):
            comments = dict(merged.get("competency_comments") or {})
            for k in SELF_COMPETENCY_KEYS:
                if not str(comments.get(k) or "").strip() and isinstance(cc.get(k), str) and cc[k].strip():
                    comments[k] = cc[k].strip()
            merged["competency_comments"] = comments

        if merged.get("overall_self_rating") is None:
            ov = _clamp_rating(parsed.get("overall_self_rating"))
            if ov is not None:
                merged["overall_self_rating"] = ov
        return merged

    if isinstance(parsed.get("members"), list):
        by_name = {
            str(m.get("full_name") or "").strip().lower(): m
            for m in parsed["members"]
            if isinstance(m, dict) and m.get("full_name")
        }
        updated_members = []
        for existing in merged.get("members") or []:
            key = str(existing.get("full_name") or "").strip().lower()
            inc = by_name.get(key)
            if inc:
                r_in = inc.get("ratings") if isinstance(inc.get("ratings"), dict) else {}
                r_out = dict(existing.get("ratings") or {})
                for k in TEAM_AREA_KEYS:
                    if r_out.get(k) is None:
                        clamped = _clamp_rating(r_in.get(k))
                        if clamped is not None:
                            r_out[k] = clamped
                existing["ratings"] = r_out
                if existing.get("final_score") is None:
                    ov = _clamp_rating(inc.get("final_score"))
                    if ov is not None:
                        existing["final_score"] = ov
            updated_members.append(existing)
        merged["members"] = updated_members
    return merged


async def parse_pdf_to_answers(
    form_type: str,
    pdf_text: str,
    base_answers: Dict[str, Any],
    pdf_tables: Optional[List[List[List[str]]]] = None,
) -> Dict[str, Any]:
    """Parse extracted PDF text & tables into structured evaluation answers."""
    kind = FORM_TEAM if form_type == FORM_TEAM else FORM_SELF
    det = (
        _deterministic_parse_team(pdf_text, base_answers, tables=pdf_tables)
        if kind == FORM_TEAM
        else _deterministic_parse_self(pdf_text, base_answers, tables=pdf_tables)
    )
    if kind == FORM_SELF and _has_meaningful_self_data(det):
        return det
    groq_out = await _groq_parse(kind, pdf_text, det)
    if groq_out:
        return _sanitize_parsed(kind, groq_out, det)
    return det
