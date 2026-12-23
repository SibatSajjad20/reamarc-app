"""ReportLab PDFs matching the Reamarc Word/PDF evaluation templates."""
from __future__ import annotations

import io
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence
from xml.sax.saxutils import escape

from app.services.evaluation_forms import SELF_COMPETENCY_LABELS, TEAM_AREA_KEYS, TEAM_AREA_LABELS, merge_answers
from app.services.evaluation_scoring import SELF_COMPETENCY_KEYS

try:
    from reportlab.lib import colors
    from reportlab.lib.enums import TA_CENTER, TA_LEFT, TA_RIGHT
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
    from reportlab.lib.units import mm
    from reportlab.pdfgen import canvas
    from reportlab.platypus import HRFlowable, Image, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
    REPORTLAB_AVAILABLE = True
except ImportError:
    REPORTLAB_AVAILABLE = False

NAVY = colors.HexColor("#222222")
LINE = colors.HexColor("#D9D0F0")
HEAD_BG = colors.HexColor("#F1ECFC")
MUTED = colors.HexColor("#595959")
ACCENT = colors.HexColor("#6847E0")
ACCENT_DARK = colors.HexColor("#3D2A78")

STATUS_COLORS = {
    "on track": (colors.HexColor("#ECFDF3"), colors.HexColor("#067647")),
    "monitor": (colors.HexColor("#FFFAEB"), colors.HexColor("#B54708")),
    "follow": (colors.HexColor("#FEF3F2"), colors.HexColor("#B42318")),
}

TEAM_CRITERIA = {
    "quality_of_work": "Accuracy, thoroughness, attention to detail, low rework",
    "productivity_targets": "Output, deadlines, meeting KPIs and targets",
    "job_knowledge": "Technical and role expertise, application of knowledge",
    "communication": "Clarity, responsiveness, reporting, client and internal communication",
    "teamwork": "Collaboration, support to colleagues, respect for others",
    "initiative": "Ownership, creativity, finding solutions without prompting",
    "attendance_punctuality": "Regularity, timeliness, availability (including remote and hybrid days)",
    "professionalism": "Integrity, behaviour, accountability, adherence to Code of Conduct",
    "adaptability": "Openness to feedback, learning new skills and tools, handling change",
    "policy_security": "Compliance with HR, IT security and client confidentiality rules",
}

REVIEW_TYPES = ("Probation", "Quarterly", "Mid-year", "Annual", "Monthly", "Weekly")
WORK_LOCATIONS = ("Onsite", "Remote", "Hybrid")


def _logo_paths() -> tuple[Optional[Path], Optional[Path]]:
    assets_dir = Path(__file__).resolve().parents[3] / "public" / "assets"
    wordmark = assets_dir / "reamarc-wordmark.png"
    stamp = assets_dir / "reamarc-stamp.png"
    return (wordmark if wordmark.is_file() else None, stamp if stamp.is_file() else None)


def _logo_flowable(width_mm: float = 46.0) -> list:
    wordmark, stamp = _logo_paths()
    if wordmark:
        img = Image(str(wordmark), width=width_mm * mm, height=width_mm * mm * (226.0 / 953.0), mask="auto")
        img.hAlign = "LEFT"
        return [img, Spacer(1, 5)]
    if stamp:
        img = Image(str(stamp), width=14 * mm, height=14 * mm, mask="auto")
        img.hAlign = "LEFT"
        return [img, Spacer(1, 5)]
    return []


def _hr(thickness: float = 1.5, space_before: float = 2, space_after: float = 6) -> HRFlowable:
    return HRFlowable(width="100%", thickness=thickness, color=ACCENT, spaceBefore=space_before, spaceAfter=space_after)


def _styles():
    base = getSampleStyleSheet()
    return {
        "title_left": ParagraphStyle("ev_tl", parent=base["Heading1"], fontName="Helvetica-Bold", fontSize=18, alignment=TA_LEFT, textColor=ACCENT, spaceAfter=3, leading=22),
        "title_center": ParagraphStyle("ev_tc", parent=base["Heading1"], fontName="Helvetica-Bold", fontSize=15, alignment=TA_CENTER, textColor=ACCENT, spaceAfter=2, leading=19),
        "sub_left": ParagraphStyle("ev_sl", parent=base["Normal"], fontName="Helvetica", fontSize=8.5, alignment=TA_LEFT, textColor=MUTED, leading=12, spaceAfter=8),
        "sub_italic": ParagraphStyle("ev_si", parent=base["Normal"], fontName="Helvetica-Oblique", fontSize=8.5, alignment=TA_LEFT, textColor=MUTED, leading=12, spaceAfter=8),
        "sub_center": ParagraphStyle("ev_sc", parent=base["Normal"], fontName="Helvetica", fontSize=8.5, alignment=TA_CENTER, textColor=MUTED, leading=12, spaceAfter=8),
        "h": ParagraphStyle("ev_h", parent=base["Heading2"], fontName="Helvetica-Bold", fontSize=10.5, textColor=ACCENT, spaceBefore=10, spaceAfter=2, leading=14),
        "h_bar": ParagraphStyle("ev_hb", parent=base["Normal"], fontName="Helvetica-Bold", fontSize=9.5, textColor=colors.white, leading=12),
        "sub_h": ParagraphStyle("ev_sh", parent=base["Normal"], fontName="Helvetica-Bold", fontSize=9, textColor=ACCENT, spaceBefore=6, spaceAfter=3, leading=12),
        "p": ParagraphStyle("ev_p", parent=base["BodyText"], fontName="Helvetica", fontSize=8.5, leading=12, textColor=NAVY),
        "small": ParagraphStyle("ev_s", parent=base["BodyText"], fontName="Helvetica", fontSize=8, leading=11, textColor=MUTED),
        "small_italic": ParagraphStyle("ev_sm_i", parent=base["BodyText"], fontName="Helvetica-Oblique", fontSize=7.5, leading=10.5, textColor=MUTED),
        "th_white": ParagraphStyle("ev_thw", parent=base["Normal"], fontSize=8, leading=10, textColor=colors.white, fontName="Helvetica-Bold"),
        "th_label": ParagraphStyle("ev_thl", parent=base["Normal"], fontSize=8, leading=10, textColor=ACCENT_DARK, fontName="Helvetica-Bold"),
        "th_purple": ParagraphStyle("ev_thp", parent=base["Normal"], fontSize=8, leading=10.5, textColor=ACCENT, fontName="Helvetica-Bold"),
        "td": ParagraphStyle("ev_td", parent=base["Normal"], fontName="Helvetica", fontSize=8, leading=11, textColor=NAVY),
        "center": ParagraphStyle("ev_c", parent=base["Normal"], fontName="Helvetica", fontSize=8, leading=11, alignment=TA_CENTER, textColor=NAVY),
        "card_title": ParagraphStyle("ev_ct", parent=base["Normal"], fontName="Helvetica-Bold", fontSize=10, textColor=colors.white, leading=13),
        "card_status": ParagraphStyle("ev_cs", parent=base["Normal"], fontName="Helvetica-Bold", fontSize=8, alignment=TA_RIGHT, textColor=colors.white, leading=12),
    }


def _p(text: Any, style) -> Paragraph:
    return Paragraph(escape(str(text if text is not None else "")).replace("\n", "<br/>"), style)


def _require_rl():
    if not REPORTLAB_AVAILABLE:
        raise RuntimeError("ReportLab is not installed.")


def _tick(selected: Any, option: str) -> str:
    return "[X]" if str(selected or "").strip().lower() == option.lower() else "[ ]"


def _choice_line(selected: Any, options: Sequence[str]) -> str:
    return "    ".join(f"{_tick(selected, opt)} {opt}" for opt in options)


def _section_bar(title: str, styles, width: float) -> Table:
    t = Table([[_p(title, styles["h_bar"])]], colWidths=[width])
    t.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, -1), ACCENT),
                ("LEFTPADDING", (0, 0), (-1, -1), 7),
                ("RIGHTPADDING", (0, 0), (-1, -1), 7),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
            ]
        )
    )
    return t


def _section_line(title: str, styles) -> list:
    return [_p(title, styles["h"]), _hr(thickness=1.0, space_before=1, space_after=5)]


def _grid(rows: List[List[Any]], col_widths: List[float], *, header: bool = True) -> Table:
    table = Table(rows, colWidths=col_widths, repeatRows=1 if header else 0)
    style = [
        ("GRID", (0, 0), (-1, -1), 0.4, LINE),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 6),
        ("RIGHTPADDING", (0, 0), (-1, -1), 6),
        ("TOPPADDING", (0, 0), (-1, -1), 4.5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4.5),
        ("BACKGROUND", (0, 0), (-1, -1), colors.white),
    ]
    if header:
        style.extend(
            [
                ("BACKGROUND", (0, 0), (-1, 0), ACCENT),
                ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
            ]
        )
    table.setStyle(TableStyle(style))
    return table


def _label_value_table(pairs: List[tuple], styles, width: float) -> Table:
    rows = []
    for left_l, left_v, right_l, right_v in pairs:
        rows.append(
            [
                _p(left_l, styles["th_label"]),
                _p(left_v, styles["td"]),
                _p(right_l, styles["th_label"]),
                _p(right_v, styles["td"]),
            ]
        )
    t = Table(rows, colWidths=[width * 0.22, width * 0.28, width * 0.22, width * 0.28])
    t.setStyle(
        TableStyle(
            [
                ("GRID", (0, 0), (-1, -1), 0.4, LINE),
                ("BACKGROUND", (0, 0), (0, -1), HEAD_BG),
                ("BACKGROUND", (2, 0), (2, -1), HEAD_BG),
                ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                ("LEFTPADDING", (0, 0), (-1, -1), 6),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                ("TOPPADDING", (0, 0), (-1, -1), 5),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
            ]
        )
    )
    return t


class _BrandedCanvas(canvas.Canvas):
    """Draws consistent Reamarc header (where configured) and Page X of Y footer."""

    def __init__(self, *args, mode: str = "self", header_note: str = "", **kwargs):
        super().__init__(*args, **kwargs)
        self._saved_page_states: List[dict] = []
        self._mode = mode
        self._header_note = header_note

    def showPage(self):
        self._saved_page_states.append(dict(self.__dict__))
        self._startPage()

    def save(self):
        total_pages = len(self._saved_page_states)
        for state in self._saved_page_states:
            self.__dict__.update(state)
            self._draw_chrome(total_pages)
            super().showPage()
        super().save()

    def _draw_chrome(self, total_pages: int):
        page_num = self._pageNumber
        page_w, page_h = A4
        margin_x = 14 * mm
        wordmark, _ = _logo_paths()

        self.saveState()
        # Running top header on Team Form (all pages) and Summary (pages 2+)
        if self._mode == "team" and wordmark:
            logo_w = 24 * mm
            logo_h = logo_w * (226.0 / 953.0)
            y_logo = page_h - 11.5 * mm
            self.drawImage(str(wordmark), margin_x, y_logo, width=logo_w, height=logo_h, mask="auto")
            self.setFont("Helvetica", 7.5)
            self.setFillColor(MUTED)
            self.drawString(margin_x + logo_w + 4 * mm, y_logo + 1.2 * mm, self._header_note)
            self.setStrokeColor(ACCENT)
            self.setLineWidth(0.9)
            self.line(margin_x, page_h - 14.5 * mm, page_w - margin_x, page_h - 14.5 * mm)
        elif self._mode == "summary" and page_num > 1 and wordmark:
            logo_w = 25 * mm
            logo_h = logo_w * (226.0 / 953.0)
            self.drawImage(str(wordmark), margin_x, page_h - 12 * mm, width=logo_w, height=logo_h, mask="auto")

        # Footer
        y_line = 12.5 * mm
        y_text = 8.5 * mm
        if self._mode in ("self", "team"):
            self.setStrokeColor(ACCENT)
            self.setLineWidth(0.6)
            self.line(margin_x, y_line, page_w - margin_x, y_line)
            sep = " · " if self._mode == "self" else " | "
            left_txt = f"Reamarc Digital Solutions{sep}reamarc.io{sep}hr@reamarc.io"
            self.setFont("Helvetica", 7.5)
            self.setFillColor(MUTED)
            self.drawString(margin_x, y_text, left_txt)
            self.drawRightString(page_w - margin_x, y_text, f"Page {page_num} of {total_pages}")
        else:
            self.setFont("Helvetica", 7.5)
            self.setFillColor(MUTED)
            footer = f"Confidential – HR use only  |  Reamarc Digital Solutions  |  reamarc.io  |  hr@reamarc.io  |  Page {page_num} of {total_pages}"
            self.drawCentredString(page_w / 2.0, y_text, footer)
        self.restoreState()


def form_pdf_bytes(form_type: str, answers: Dict[str, Any], meta: Optional[Dict[str, Any]] = None) -> bytes:
    _require_rl()
    styles = _styles()
    buf = io.BytesIO()
    page_w = A4[0] - 28 * mm
    merged = merge_answers(form_type, answers, meta)

    top_margin = 18 * mm if form_type == "team" else 13 * mm
    doc = SimpleDocTemplate(
        buf,
        pagesize=A4,
        leftMargin=14 * mm,
        rightMargin=14 * mm,
        topMargin=top_margin,
        bottomMargin=17 * mm,
    )
    story = _self_flow(merged, styles, page_w, meta) if form_type == "self" else _team_flow(merged, styles, page_w)
    form_no = merged.get("form_no") or "RDS/HR/PE-01"
    doc.build(
        story,
        canvasmaker=lambda *args, **kw: _BrandedCanvas(
            *args,
            mode="self" if form_type == "self" else "team",
            header_note=f"Confidential | HR Form {form_no}",
            **kw,
        ),
    )
    return buf.getvalue()


def _self_flow(a: Dict[str, Any], styles, width: float, meta: Optional[Dict[str, Any]]) -> list:
    story = [
        *_logo_flowable(46.0),
        _p("Employee Self-Evaluation Report", styles["title_left"]),
        _hr(thickness=1.8, space_before=2, space_after=6),
        _p(
            "To be completed by the employee before the performance review meeting. Be honest and specific, and give examples wherever you can. Your answers will be discussed with your reporting manager and HR.",
            styles["sub_italic"],
        ),
        _section_bar("1.  Employee Details", styles, width),
        Spacer(1, 4),
        _label_value_table(
            [
                ("Full name", a.get("full_name"), "Employee ID", a.get("employee_id")),
                ("Designation", a.get("designation"), "Department / Team", a.get("department")),
                ("Reporting manager", a.get("reporting_manager"), "Date of joining", a.get("date_of_joining")),
                ("Review period from", a.get("period_from"), "Review period to", a.get("period_to")),
                ("Date of submission", a.get("date_of_submission"), "Cycle", (meta or {}).get("cycle_key") or ""),
            ],
            styles,
            width,
        ),
        Spacer(1, 5),
        _p(f"Work location:  {_choice_line(a.get('work_location'), WORK_LOCATIONS)}", styles["p"]),
        _p(f"Review type:  {_choice_line(a.get('review_type'), REVIEW_TYPES)}", styles["p"]),
        Spacer(1, 8),
        _section_bar("2.  Key Responsibilities", styles, width),
        Spacer(1, 3),
        _p("List your main responsibilities during this review period.", styles["small"]),
        Spacer(1, 3),
    ]
    resp_rows = [[_p("#", styles["th_white"]), _p("Responsibility", styles["th_white"])]]
    responsibilities = list(a.get("responsibilities") or [])
    while len(responsibilities) < 4:
        responsibilities.append("")
    for i, r in enumerate(responsibilities[:8], 1):
        resp_rows.append([_p(str(i), styles["center"]), _p(r, styles["td"])])
    story.append(_grid(resp_rows, [14 * mm, width - 14 * mm]))

    story.extend([Spacer(1, 8), _section_bar("3.  Goals and Achievements", styles, width), Spacer(1, 4)])
    goal_rows = [[_p(h, styles["th_white"]) for h in ("Goal / Objective", "Target", "What I achieved", "Status")]]
    for g in a.get("goals") or [{}]:
        goal_rows.append(
            [
                _p(g.get("goal"), styles["td"]),
                _p(g.get("target"), styles["td"]),
                _p(g.get("achieved"), styles["td"]),
                _p(g.get("status"), styles["td"]),
            ]
        )
    story.append(_grid(goal_rows, [width * 0.32, width * 0.22, width * 0.28, width * 0.18]))
    story.append(Spacer(1, 2))
    story.append(_p("Status: Met / Partly met / Not met", styles["small_italic"]))
    story.append(_p("My top 3 achievements this period", styles["sub_h"]))
    ach_rows = [[_p("#", styles["th_white"]), _p("Achievement", styles["th_white"])]]
    tops = list(a.get("top_achievements") or [])
    while len(tops) < 3:
        tops.append("")
    for i, t in enumerate(tops[:3], 1):
        ach_rows.append([_p(str(i), styles["center"]), _p(t, styles["td"])])
    story.append(_grid(ach_rows, [14 * mm, width - 14 * mm]))

    story.extend([Spacer(1, 8), _section_bar("4.  Competency Self-Rating", styles, width), Spacer(1, 3)])
    story.append(
        _p(
            "Rate yourself from 1 to 5:  1 = Needs improvement   2 = Below expectations   3 = Meets expectations   4 = Exceeds expectations   5 = Outstanding.",
            styles["small"],
        )
    )
    story.append(Spacer(1, 3))
    ratings = a.get("competency_ratings") or {}
    comments = a.get("competency_comments") or {}
    comp_rows = [[_p(h, styles["th_white"]) for h in ("Competency", "Rating (1–5)", "Comments / Example")]]
    for k in SELF_COMPETENCY_KEYS:
        comp_rows.append(
            [
                _p(SELF_COMPETENCY_LABELS.get(k, k), styles["td"]),
                _p(ratings.get(k) if ratings.get(k) is not None else "", styles["center"]),
                _p(comments.get(k), styles["td"]),
            ]
        )
    story.append(_grid(comp_rows, [width * 0.38, width * 0.16, width * 0.46]))
    story.append(Spacer(1, 4))
    story.append(_p(f"Overall self-rating (1–5):  {a.get('overall_self_rating') or '________'}", styles["p"]))

    story.extend([Spacer(1, 8), _section_bar("5.  Challenges Faced", styles, width), Spacer(1, 3)])
    story.append(_p("What obstacles did you face, and how did you handle them? What support would have helped?", styles["small"]))
    story.append(Spacer(1, 3))
    story.append(_grid([[_p(a.get("challenges") or " ", styles["td"])]], [width], header=False))

    story.extend([Spacer(1, 8), _section_bar("6.  Strengths and Areas for Improvement", styles, width), Spacer(1, 3)])
    story.append(_p("My key strengths", styles["sub_h"]))
    story.append(_grid([[_p(a.get("strengths") or " ", styles["td"])]], [width], header=False))
    story.append(_p("Areas where I want to improve", styles["sub_h"]))
    story.append(_grid([[_p(a.get("areas_to_improve") or " ", styles["td"])]], [width], header=False))

    story.extend([Spacer(1, 8), _section_bar("7.  Learning and Development", styles, width), Spacer(1, 4)])
    train_rows = [[_p(h, styles["th_white"]) for h in ("Training / skill acquired this period", "Date", "How it helped my work")]]
    trains = list(a.get("training_acquired") or []) or [{"name": "", "date": "", "how_helped": ""}]
    for t in trains:
        train_rows.append([_p(t.get("name"), styles["td"]), _p(t.get("date"), styles["td"]), _p(t.get("how_helped"), styles["td"])])
    story.append(_grid(train_rows, [width * 0.4, width * 0.18, width * 0.42]))
    story.append(_p("Training or development I would like next", styles["sub_h"]))
    story.append(_grid([[_p(a.get("training_wanted") or " ", styles["td"])]], [width], header=False))

    story.extend([Spacer(1, 8), _section_bar("8.  Goals for the Next Period", styles, width), Spacer(1, 4)])
    next_rows = [[_p(h, styles["th_white"]) for h in ("Goal", "How I will measure it", "Target date")]]
    for g in a.get("next_goals") or [{}]:
        next_rows.append([_p(g.get("goal"), styles["td"]), _p(g.get("measure"), styles["td"]), _p(g.get("target_date"), styles["td"])])
    story.append(_grid(next_rows, [width * 0.4, width * 0.38, width * 0.22]))

    story.extend([Spacer(1, 8), _section_bar("9.  Feedback for the Company", styles, width), Spacer(1, 3)])
    story.append(
        _p(
            "How can Reamarc improve processes, tools, communication or the work environment? Is there anything else you would like HR or management to know?",
            styles["small"],
        )
    )
    story.append(Spacer(1, 3))
    story.append(_grid([[_p(a.get("company_feedback") or " ", styles["td"])]], [width], header=False))

    story.extend([Spacer(1, 8), _section_bar("10.  Sign-off", styles, width), Spacer(1, 4)])
    sign_rows = [
        [_p(h, styles["th_white"]) for h in ("Role", "Name", "Signature", "Date")],
        [_p("Employee", styles["td"]), _p(a.get("signoff_name"), styles["td"]), _p(a.get("signoff_signature"), styles["td"]), _p(a.get("signoff_date"), styles["td"])],
        [_p("Reporting manager", styles["td"]), _p(a.get("manager_signoff_name"), styles["td"]), _p("", styles["td"]), _p(a.get("manager_signoff_date"), styles["td"])],
        [_p("HR", styles["td"]), _p(a.get("hr_signoff_name"), styles["td"]), _p("", styles["td"]), _p(a.get("hr_signoff_date"), styles["td"])],
    ]
    story.append(_grid(sign_rows, [width * 0.24, width * 0.28, width * 0.26, width * 0.22]))
    story.append(_p("Manager comments (to be added after the review meeting)", styles["sub_h"]))
    story.append(_grid([[_p(a.get("manager_comments") or " ", styles["td"])]], [width], header=False))
    story.append(Spacer(1, 6))
    story.append(_p(f"HR use only:  Received on {a.get('hr_received_on') or '____________'}     Filed by {a.get('hr_filed_by') or '____________'}", styles["p"]))
    return story


def _team_flow(a: Dict[str, Any], styles, width: float) -> list:
    story = [
        _p("EMPLOYEE PERFORMANCE EVALUATION REPORT", styles["title_center"]),
        _p("Reamarc Digital Solutions | Human Resources Department", styles["sub_center"]),
        _label_value_table(
            [
                ("Form No.", a.get("form_no") or "RDS/HR/PE-01", "Version", a.get("version") or "1.0"),
                ("Classification", a.get("classification") or "Confidential (HR use only)", "Evaluation Ref. No.", a.get("evaluation_ref") or ""),
                ("Supervisor name", a.get("supervisor_name"), "Supervisor designation", a.get("supervisor_designation")),
                ("Period from", a.get("period_from"), "Period to", a.get("period_to")),
                ("Date of evaluation", a.get("date_of_evaluation"), "Date of review meeting", a.get("date_of_review_meeting")),
            ],
            styles,
            width,
        ),
        Spacer(1, 5),
        _p(f"Review type:  {_choice_line(a.get('review_type'), REVIEW_TYPES)}", styles["p"]),
        *_section_line("1. Instructions for Evaluators", styles),
        _p("1. Complete this form after a documented review discussion with the employee. Use the full 1 to 5 rating scale.", styles["p"]),
        _p("2. Base every rating on observed performance, measurable results and specific examples during the evaluation period, not on personality or a single recent event.", styles["p"]),
        _p("3. Give written comments for any rating of 1, 2 or 5, and attach supporting evidence where possible.", styles["p"]),
        _p("4. Treat this report as confidential. Share it only with the employee, the reporting line and HR.", styles["p"]),
        *_section_line("2. Rating Scale", styles),
    ]
    scale = [
        [_p(h, styles["th_white"]) for h in ("Score", "Rating", "Description")],
        [_p("5", styles["center"]), _p("Outstanding", styles["td"]), _p("Consistently exceeds all expectations; a role model whose results have a clear, significant impact.", styles["td"])],
        [_p("4", styles["center"]), _p("Exceeds Expectations", styles["td"]), _p("Frequently goes beyond requirements and delivers high-quality results with little supervision.", styles["td"])],
        [_p("3", styles["center"]), _p("Meets Expectations", styles["td"]), _p("Fully meets job requirements and targets in a reliable, consistent way.", styles["td"])],
        [_p("2", styles["center"]), _p("Needs Improvement", styles["td"]), _p("Meets some requirements only; performance gaps need a development plan and closer follow-up.", styles["td"])],
        [_p("1", styles["center"]), _p("Unsatisfactory", styles["td"]), _p("Does not meet the basic requirements; immediate and sustained improvement is required.", styles["td"])],
    ]
    story.append(_grid(scale, [18 * mm, 42 * mm, width - 60 * mm]))

    for idx, m in enumerate(a.get("members") or [], 1):
        story.extend(_section_line(f"3.{idx} Employee Evaluation: {m.get('full_name') or ''}", styles))
        story.append(
            _label_value_table(
                [
                    ("Employee name", m.get("full_name"), "Employee ID", m.get("employee_id")),
                    ("Job title", m.get("job_title"), "Department / Team", m.get("department")),
                    ("Date of joining", m.get("date_of_joining"), "Employment status", m.get("employment_status")),
                    ("Work mode", m.get("work_mode"), "Final score (out of 5)", m.get("final_score") if m.get("final_score") is not None else ""),
                ],
                styles,
                width,
            )
        )
        story.append(Spacer(1, 5))
        story.append(_p("Performance Ratings", styles["sub_h"]))
        ratings = m.get("ratings") or {}
        comments = m.get("comments") or {}
        rate_rows = [[_p(h, styles["th_white"]) for h in ("Performance Area", "Key Criteria", "Rating (1–5)", "Comments")]]
        for k in TEAM_AREA_KEYS:
            rate_rows.append(
                [
                    _p(TEAM_AREA_LABELS.get(k, k), styles["td"]),
                    _p(TEAM_CRITERIA.get(k, ""), styles["td"]),
                    _p(ratings.get(k) if ratings.get(k) is not None else "", styles["center"]),
                    _p(comments.get(k), styles["td"]),
                ]
            )
        story.append(_grid(rate_rows, [width * 0.24, width * 0.34, width * 0.14, width * 0.28]))
        att = m.get("attendance") or {}
        story.append(_p("Attendance and Conduct Summary", styles["sub_h"]))
        story.append(
            _label_value_table(
                [
                    ("Working days", att.get("working_days"), "Days present", att.get("days_present")),
                    ("Leave taken", att.get("leave_taken"), "Late arrivals", att.get("late_arrivals")),
                    ("Unapproved absences", att.get("unapproved_absences"), "Warnings issued", att.get("warnings_issued")),
                ],
                styles,
                width,
            )
        )
        story.append(_p("Key Achievements", styles["sub_h"]))
        ach = list(m.get("achievements") or [])
        while len(ach) < 3:
            ach.append("")
        story.append(_grid([[_p("#", styles["th_white"]), _p("Achievement", styles["th_white"])]] + [[_p(str(i), styles["center"]), _p(ach[i - 1], styles["td"])] for i in range(1, 4)], [14 * mm, width - 14 * mm]))
        story.append(_p("Strengths", styles["sub_h"]))
        st = list(m.get("strengths") or [])
        while len(st) < 3:
            st.append("")
        story.append(_grid([[_p("#", styles["th_white"]), _p("Strength", styles["th_white"])]] + [[_p(str(i), styles["center"]), _p(st[i - 1], styles["td"])] for i in range(1, 4)], [14 * mm, width - 14 * mm]))
        story.append(_p("Areas for Improvement", styles["sub_h"]))
        imp_rows = [[_p(h, styles["th_white"]) for h in ("#", "Area / Observation", "Support or Action Required")]]
        imps = list(m.get("improvements") or [])
        while len(imps) < 3:
            imps.append({"area": "", "action": ""})
        for i, row in enumerate(imps[:3], 1):
            imp_rows.append([_p(str(i), styles["center"]), _p(row.get("area"), styles["td"]), _p(row.get("action"), styles["td"])])
        story.append(_grid(imp_rows, [14 * mm, width * 0.42, width * 0.58 - 14 * mm]))
        story.append(Spacer(1, 3))
        story.append(_p(f"Overall rating: {m.get('overall_rating') or '—'}", styles["p"]))

    story.extend(_section_line("4. Review of Previous Goals", styles))
    if a.get("previous_goals_na"):
        story.append(_p("[X] Not applicable (first evaluation)", styles["p"]))
    prev_rows = [[_p(h, styles["th_white"]) for h in ("Goal set in the last review", "Target date", "Status", "Remarks / Result")]]
    for g in a.get("previous_goals") or [{}]:
        prev_rows.append([_p(g.get("goal"), styles["td"]), _p(g.get("target_date"), styles["td"]), _p(g.get("status"), styles["td"]), _p(g.get("remarks"), styles["td"])])
    story.append(_grid(prev_rows, [width * 0.36, width * 0.18, width * 0.18, width * 0.28]))

    story.extend(_section_line("5. Goals for the Next Period", styles))
    next_rows = [[_p(h, styles["th_white"]) for h in ("#", "Goal", "Success Measure", "Target Date")]]
    for i, g in enumerate(a.get("next_goals") or [{}], 1):
        next_rows.append([_p(str(i), styles["center"]), _p(g.get("goal"), styles["td"]), _p(g.get("measure"), styles["td"]), _p(g.get("target_date"), styles["td"])])
    story.append(_grid(next_rows, [12 * mm, width * 0.36, width * 0.34, width * 0.30 - 12 * mm]))

    story.extend(_section_line("6. Training and Development Plan", styles))
    tr_rows = [[_p(h, styles["th_white"]) for h in ("#", "Training / Development Need", "Method", "Timeline")]]
    for i, t in enumerate(a.get("training_plan") or [{}], 1):
        tr_rows.append([_p(str(i), styles["center"]), _p(t.get("need"), styles["td"]), _p(t.get("method"), styles["td"]), _p(t.get("timeline"), styles["td"])])
    story.append(_grid(tr_rows, [12 * mm, width * 0.4, width * 0.3, width * 0.30 - 12 * mm]))

    story.extend(_section_line("7. Overall Rating", styles))
    story.append(_p(f"Final weighted score: {a.get('final_weighted_score') if a.get('final_weighted_score') is not None else '________'} / 5.0", styles["p"]))
    story.append(_p(f"Overall rating: {a.get('overall_rating') or '—'}", styles["p"]))

    story.extend(_section_line("8. Supervisor Recommendation", styles))
    rec = a.get("supervisor_recommendation") or ""
    story.append(
        _p(
            "  ".join(
                f"{_tick(rec, opt)} {opt}"
                for opt in ("No action", "Confirmation", "Increment", "Bonus", "Promotion", "Performance Improvement Plan (PIP)", "Other")
            ),
            styles["p"],
        )
    )
    if a.get("supervisor_recommendation_other"):
        story.append(_p(f"Other: {a.get('supervisor_recommendation_other')}", styles["p"]))

    story.extend(_section_line("9. Supervisor Comments", styles))
    story.append(_grid([[_p(a.get("supervisor_comments") or " ", styles["td"])]], [width], header=False))

    hr = a.get("hr_review") or {}
    story.extend(_section_line("10. HR Review", styles))
    story.append(
        _grid(
            [
                [_p("Item", styles["th_white"]), _p("HR Remarks", styles["th_white"])],
                [_p("Evaluation completed correctly and on time", styles["td"]), _p(hr.get("completed_on_time"), styles["td"])],
                [_p("Ratings consistent with attendance and disciplinary records", styles["td"]), _p(hr.get("consistent_with_records"), styles["td"])],
                [_p("Ratings supported by evidence and examples", styles["td"]), _p(hr.get("supported_by_evidence"), styles["td"])],
                [_p("Training / development needs noted", styles["td"]), _p(hr.get("training_noted"), styles["td"])],
                [_p("Recommended action", styles["td"]), _p(hr.get("recommended_action"), styles["td"])],
                [_p("HR comments", styles["td"]), _p(hr.get("comments"), styles["td"])],
                [_p("HR decision", styles["td"]), _p(hr.get("decision"), styles["td"])],
            ],
            [width * 0.62, width * 0.38],
        )
    )

    sig = a.get("signatures") or {}
    story.extend(_section_line("11. Signatures", styles))
    story.append(
        _grid(
            [
                [_p("Role", styles["th_white"]), _p("Name", styles["th_white"]), _p("Signature", styles["th_white"]), _p("Date", styles["th_white"])],
                [_p("Employee", styles["td"]), _p(sig.get("employee_name"), styles["td"]), _p(sig.get("employee_signature"), styles["td"]), _p(sig.get("employee_date"), styles["td"])],
                [_p("Supervisor", styles["td"]), _p(sig.get("supervisor_name"), styles["td"]), _p(sig.get("supervisor_signature"), styles["td"]), _p(sig.get("supervisor_date"), styles["td"])],
                [_p("Department Head / Management", styles["td"]), _p(sig.get("dept_head_name"), styles["td"]), _p(sig.get("dept_head_signature"), styles["td"]), _p(sig.get("dept_head_date"), styles["td"])],
                [_p("HR Manager", styles["td"]), _p(sig.get("hr_name"), styles["td"]), _p(sig.get("hr_signature"), styles["td"]), _p(sig.get("hr_date"), styles["td"])],
            ],
            [width * 0.32, width * 0.24, width * 0.24, width * 0.20],
        )
    )
    return story


def _status_colors(status_text: str) -> tuple[Any, Any]:
    s = (status_text or "").lower()
    if "on track" in s:
        return STATUS_COLORS["on track"]
    if "follow" in s:
        return STATUS_COLORS["follow"]
    if "monitor" in s:
        return STATUS_COLORS["monitor"]
    return (HEAD_BG, ACCENT_DARK)


def summary_pdf_bytes(report: Dict[str, Any]) -> bytes:
    _require_rl()
    styles = _styles()
    buf = io.BytesIO()
    width = A4[0] - 28 * mm
    doc = SimpleDocTemplate(
        buf,
        pagesize=A4,
        leftMargin=14 * mm,
        rightMargin=14 * mm,
        topMargin=15 * mm,
        bottomMargin=17 * mm,
    )
    story = [
        *_logo_flowable(46.0),
        _p("Employee Self-Evaluation Summary", styles["title_left"]),
        _p(
            f"{report.get('period_label') or ''} · {report.get('employee_count') or 0} employees · "
            f"Prepared by {report.get('prepared_by') or 'HR'} · {report.get('prepared_on') or ''}",
            styles["sub_left"],
        ),
        *_section_line("At a glance", styles),
    ]

    glance = [[_p(h, styles["th_white"]) for h in ("Employee", "Role", "Days present", "Late arrivals", "Avg rating", "Status")]]
    glance_styles = [
        ("GRID", (0, 0), (-1, -1), 0.4, LINE),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 6),
        ("RIGHTPADDING", (0, 0), (-1, -1), 6),
        ("TOPPADDING", (0, 0), (-1, -1), 4.5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4.5),
        ("BACKGROUND", (0, 0), (-1, 0), ACCENT),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
    ]
    for r_idx, row in enumerate(report.get("glance") or [], 1):
        avg = row.get("avg_rating")
        star = "*" if row.get("rating_starred") else ""
        status_text = row.get("status") or ""
        s_bg, s_fg = _status_colors(status_text)
        status_style = ParagraphStyle(f"ev_st_{r_idx}", parent=styles["center"], fontName="Helvetica-Bold", textColor=s_fg)
        glance.append(
            [
                _p(row.get("name") or "", styles["th_label"] if row.get("name") else styles["td"]),
                _p(row.get("role") or "", styles["td"]),
                _p(row.get("days_present") if row.get("days_present") is not None else "", styles["center"]),
                _p(row.get("late_arrivals") if row.get("late_arrivals") is not None else "", styles["center"]),
                _p(f"{avg}{star}" if avg is not None else "—", styles["center"]),
                _p(status_text, status_style),
            ]
        )
        glance_styles.append(("BACKGROUND", (-1, r_idx), (-1, r_idx), s_bg))

    gt = Table(glance, colWidths=[width * 0.22, width * 0.22, width * 0.14, width * 0.14, width * 0.12, width * 0.16], repeatRows=1)
    gt.setStyle(TableStyle(glance_styles))
    story.append(gt)
    story.append(Spacer(1, 4))
    story.append(_p("Avg rating blends self-ratings with HR/admin review scores. * = not the raw self average. Status also uses reviewer comments.", styles["small_italic"]))

    story.extend(_section_line("Company-wide themes", styles))
    for theme in report.get("themes") or []:
        story.append(_p(f"•  {theme}", styles["p"]))

    story.extend(_section_line("Employee reports", styles))
    for emp in report.get("employees") or []:
        status_label = (emp.get("status") or "").upper()
        header_left = Paragraph(
            f"<b>{escape(str(emp.get('name') or ''))}</b>   <font size='8.5'>{escape(str(emp.get('role') or ''))}</font>",
            styles["card_title"],
        )
        header_right = _p(status_label, styles["card_status"])
        block: List[List[Any]] = [[header_left, header_right]]
        for label, key in (
            ("Targets achieved", "targets_achieved"),
            ("Missed targets", "missed_targets"),
            ("Next month goals", "next_goals"),
            ("Area of improvement", "improvement"),
            ("Exceptions", "exceptions"),
            ("Red flags", "red_flags"),
            ("How to improve", "how_to_improve"),
        ):
            block.append([_p(label, styles["th_purple"]), _p(emp.get(key) or "—", styles["td"])])

        card = Table(block, colWidths=[width * 0.22, width * 0.78])
        card.setStyle(
            TableStyle(
                [
                    ("GRID", (0, 0), (-1, -1), 0.4, LINE),
                    ("BACKGROUND", (0, 0), (-1, 0), ACCENT),
                    ("VALIGN", (0, 0), (-1, 0), "MIDDLE"),
                    ("BACKGROUND", (0, 1), (0, -1), HEAD_BG),
                    ("VALIGN", (0, 1), (-1, -1), "TOP"),
                    ("LEFTPADDING", (0, 0), (-1, -1), 6),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                    ("TOPPADDING", (0, 0), (-1, -1), 5),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
                ]
            )
        )
        story.append(card)
        story.append(Spacer(1, 8))

    doc.build(story, canvasmaker=lambda *args, **kw: _BrandedCanvas(*args, mode="summary", **kw))
    return buf.getvalue()
