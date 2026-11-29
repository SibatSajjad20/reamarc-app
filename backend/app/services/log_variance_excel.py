"""
Excel (.xlsx) Export Generator for Log Variance (Summary, Daily Detail, Exceptions).
Uses OpenPyXL with standard styles matching attendance_excel.py.
"""
from __future__ import annotations

import io
from typing import Any, Dict, List, Optional
from datetime import datetime

import openpyxl
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

NAVY_HEADER_HEX = "1E293B"
WHITE_HEX = "FFFFFF"
ALT_ROW_HEX = "F8FAFC"
YELLOW_WEEKEND_HEX = "FEF3C7"
RED_LATE_HEX = "FEE2E2"
FOOTER_GRAY_HEX = "E2E8F0"
BORDER_GRAY_HEX = "CBD5E1"
BORDER_DARK_HEX = "0F172A"

FONT_NAME = "Calibri"

FONT_TITLE = Font(name=FONT_NAME, size=13, bold=True, color="1E293B")
FONT_SUBTITLE = Font(name=FONT_NAME, size=10, italic=True, color="64748B")
FONT_HEADER = Font(name=FONT_NAME, size=10, bold=True, color="FFFFFF")
FONT_DATA_REGULAR = Font(name=FONT_NAME, size=10, color="0F172A")
FONT_DATA_BOLD = Font(name=FONT_NAME, size=10, bold=True, color="0F172A")
FONT_DATA_MUTED = Font(name=FONT_NAME, size=10, color="64748B")

FILL_NAVY = PatternFill(start_color=NAVY_HEADER_HEX, end_color=NAVY_HEADER_HEX, fill_type="solid")
FILL_WHITE = PatternFill(start_color=WHITE_HEX, end_color=WHITE_HEX, fill_type="solid")
FILL_ALT = PatternFill(start_color=ALT_ROW_HEX, end_color=ALT_ROW_HEX, fill_type="solid")
FILL_WEEKEND = PatternFill(start_color=YELLOW_WEEKEND_HEX, end_color=YELLOW_WEEKEND_HEX, fill_type="solid")
FILL_FOOTER = PatternFill(start_color=FOOTER_GRAY_HEX, end_color=FOOTER_GRAY_HEX, fill_type="solid")

THIN_SIDE = Side(style="thin", color=BORDER_GRAY_HEX)
MEDIUM_SIDE = Side(style="medium", color=BORDER_DARK_HEX)
DOUBLE_SIDE = Side(style="double", color=BORDER_DARK_HEX)

BORDER_CELL = Border(left=THIN_SIDE, right=THIN_SIDE, top=THIN_SIDE, bottom=THIN_SIDE)
BORDER_HEADER = Border(left=THIN_SIDE, right=THIN_SIDE, top=THIN_SIDE, bottom=MEDIUM_SIDE)
BORDER_FOOTER = Border(left=THIN_SIDE, right=THIN_SIDE, top=MEDIUM_SIDE, bottom=DOUBLE_SIDE)

ALIGN_LEFT = Alignment(horizontal="left", vertical="center")
ALIGN_CENTER = Alignment(horizontal="center", vertical="center")
ALIGN_RIGHT = Alignment(horizontal="right", vertical="center")


def _m_to_h(minutes: Optional[int]) -> Optional[float]:
    if minutes is None:
        return None
    return round(minutes / 60.0, 2)


def generate_log_variance_excel(
    variance_data: Dict[str, Any],
    daily_details: List[Dict[str, Any]],
    exceptions_data: Dict[str, Any],
) -> io.BytesIO:
    """
    Generate 3-sheet workbook:
    1. Summary
    2. Daily detail
    3. Exceptions
    """
    wb = openpyxl.Workbook()

    # ──────────────────────────────────────────────────────────
    # SHEET 1: Summary
    # ──────────────────────────────────────────────────────────
    ws_summary = wb.active
    ws_summary.title = "Summary"
    ws_summary.views.sheetView[0].showGridLines = True

    rng = variance_data.get("range", {})
    start_d = rng.get("start", "")
    end_d = rng.get("end", "")

    # Title block
    ws_summary.cell(row=1, column=1, value="Log Variance Summary").font = FONT_TITLE
    ws_summary.cell(
        row=2,
        column=1,
        value=f"Range: {start_d} to {end_d} | Generated: {datetime.now().strftime('%Y-%m-%d %H:%M')}",
    ).font = FONT_SUBTITLE

    summary_headers = [
        "Employee",
        "Department",
        "Days present",
        "Worked h",
        "Logged h",
        "Variance h",
        "Coverage %",
        "Avg logged/day",
        "Avg worked/day",
        "Avg per scheduled day",
        "Submission %",
        "Days missing",
        "Days under target",
        "Logged outside present days",
        "Inactive",
    ]

    start_row = 4
    for col_idx, h_text in enumerate(summary_headers, start=1):
        cell = ws_summary.cell(row=start_row, column=col_idx, value=h_text)
        cell.font = FONT_HEADER
        cell.fill = FILL_NAVY
        cell.alignment = ALIGN_CENTER
        cell.border = BORDER_HEADER

    curr_row = start_row + 1
    rows = variance_data.get("rows", [])
    for idx, r in enumerate(rows):
        fill = FILL_ALT if idx % 2 == 1 else FILL_WHITE
        worked_h = _m_to_h(r.get("worked"))
        logged_h = _m_to_h(r.get("logged"))
        variance_h = _m_to_h(r.get("variance"))
        avg_log_h = _m_to_h(r.get("avg_logged_per_day"))
        avg_work_h = _m_to_h(r.get("avg_worked_per_day"))
        avg_sched_h = _m_to_h(r.get("avg_logged_per_scheduled_day"))
        outside_h = _m_to_h(r.get("logged_outside"))

        values = [
            r.get("name"),
            r.get("department") or "—",
            r.get("days_present", 0),
            worked_h,
            logged_h,
            variance_h,
            r.get("coverage_pct"),
            avg_log_h,
            avg_work_h,
            avg_sched_h,
            r.get("submission_pct"),
            r.get("days_missing", 0),
            r.get("days_under_target", 0),
            outside_h,
            "Yes" if r.get("inactive") else "No",
        ]

        for col_idx, val in enumerate(values, start=1):
            cell = ws_summary.cell(row=curr_row, column=col_idx, value=val)
            cell.font = FONT_DATA_REGULAR
            cell.fill = fill
            cell.border = BORDER_CELL
            if col_idx in (1, 2):
                cell.alignment = ALIGN_LEFT
            elif col_idx in (3, 12, 13, 15):
                cell.alignment = ALIGN_CENTER
            else:
                cell.alignment = ALIGN_RIGHT
                if isinstance(val, float):
                    cell.number_format = "0.00"

        curr_row += 1

    # Team Totals row
    summary_data = variance_data.get("summary", {})
    team_worked_h = _m_to_h(summary_data.get("worked"))
    team_logged_h = _m_to_h(summary_data.get("logged"))
    team_variance_h = _m_to_h(summary_data.get("variance"))
    team_avg_log_h = _m_to_h(summary_data.get("avg_logged_per_day"))
    team_avg_work_h = _m_to_h(summary_data.get("avg_worked_per_day"))
    team_avg_sched_h = _m_to_h(summary_data.get("avg_logged_per_scheduled_day"))
    team_outside_h = _m_to_h(summary_data.get("logged_outside"))

    team_values = [
        f"Team total · {len(rows)} people",
        "—",
        summary_data.get("days_present", 0),
        team_worked_h,
        team_logged_h,
        team_variance_h,
        summary_data.get("coverage_pct"),
        team_avg_log_h,
        team_avg_work_h,
        team_avg_sched_h,
        summary_data.get("submission_pct"),
        summary_data.get("days_missing", 0),
        summary_data.get("days_under_target", 0),
        team_outside_h,
        "—",
    ]

    for col_idx, val in enumerate(team_values, start=1):
        cell = ws_summary.cell(row=curr_row, column=col_idx, value=val)
        cell.font = FONT_DATA_BOLD
        cell.fill = FILL_FOOTER
        cell.border = BORDER_FOOTER
        if col_idx in (1, 2):
            cell.alignment = ALIGN_LEFT
        elif col_idx in (3, 12, 13, 15):
            cell.alignment = ALIGN_CENTER
        else:
            cell.alignment = ALIGN_RIGHT
            if isinstance(val, float):
                cell.number_format = "0.00"

    curr_row += 2

    # Formula notes block
    notes = [
        "Formula Notes:",
        "• Worked = attendance working hours + pending overtime (rejected overtime excluded). Live shifts and past missing checkouts excluded.",
        "• Logged = sum of daily log hours utilized on that date. Late entries count on their work date.",
        "• Variance = Worked - Logged (positive = unlogged time, negative = over-logged).",
        "• Coverage % = (Total Logged ÷ Total Worked) × 100 over present days only. Target: 95%.",
        "• Avg Logged / Day = Total Logged ÷ Days Present (excludes off days, leave, holidays, and partial live today).",
        "• Submission % = Days with at least one log entry ÷ Days Present.",
        "• Under target = present day with more than 30m unlogged.",
    ]
    for n_text in notes:
        c = ws_summary.cell(row=curr_row, column=1, value=n_text)
        c.font = FONT_DATA_MUTED
        curr_row += 1

    # Auto-fit columns
    for col in ws_summary.columns:
        max_len = max(len(str(cell.value or "")) for cell in col)
        col_letter = get_column_letter(col[0].column)
        ws_summary.column_dimensions[col_letter].width = max(max_len + 3, 12)

    # ──────────────────────────────────────────────────────────
    # SHEET 2: Daily detail
    # ──────────────────────────────────────────────────────────
    ws_detail = wb.create_sheet(title="Daily detail")
    ws_detail.views.sheetView[0].showGridLines = True

    ws_detail.cell(row=1, column=1, value="Daily Person-Day Breakdown").font = FONT_TITLE
    ws_detail.cell(
        row=2,
        column=1,
        value=f"Range: {start_d} to {end_d}",
    ).font = FONT_SUBTITLE

    detail_headers = [
        "Employee",
        "Department",
        "Date",
        "Status",
        "Check-In",
        "Check-Out",
        "Worked h",
        "Pending OT h",
        "Expected h",
        "Logged h",
        "Variance h",
        "Coverage %",
        "Tone",
        "Flags",
        "Entries Count",
        "Compare Ready",
    ]

    start_row = 4
    for col_idx, h_text in enumerate(detail_headers, start=1):
        cell = ws_detail.cell(row=start_row, column=col_idx, value=h_text)
        cell.font = FONT_HEADER
        cell.fill = FILL_NAVY
        cell.alignment = ALIGN_CENTER
        cell.border = BORDER_HEADER

    curr_row = start_row + 1
    for idx, day_row in enumerate(daily_details):
        fill = FILL_ALT if idx % 2 == 1 else FILL_WHITE
        worked_h = _m_to_h(day_row.get("worked"))
        pending_ot_h = _m_to_h(day_row.get("pending_ot"))
        expected_h = _m_to_h(day_row.get("expected"))
        logged_h = _m_to_h(day_row.get("logged"))
        variance_h = _m_to_h(day_row.get("variance"))

        values = [
            day_row.get("employee_name"),
            day_row.get("department") or "—",
            day_row.get("date"),
            day_row.get("status_label") or day_row.get("status"),
            day_row.get("check_in") or "—",
            day_row.get("check_out") or "—",
            worked_h,
            pending_ot_h,
            expected_h,
            logged_h,
            variance_h,
            day_row.get("coverage_pct"),
            day_row.get("tone"),
            ", ".join(day_row.get("flags") or []),
            day_row.get("entries_count", 0),
            "Yes" if day_row.get("compare_ready") else "No",
        ]

        for col_idx, val in enumerate(values, start=1):
            cell = ws_detail.cell(row=curr_row, column=col_idx, value=val)
            cell.font = FONT_DATA_REGULAR
            cell.fill = fill
            cell.border = BORDER_CELL
            if col_idx in (1, 2, 4, 14):
                cell.alignment = ALIGN_LEFT
            elif col_idx in (3, 5, 6, 13, 15, 16):
                cell.alignment = ALIGN_CENTER
            else:
                cell.alignment = ALIGN_RIGHT
                if isinstance(val, float):
                    cell.number_format = "0.00"

        curr_row += 1

    for col in ws_detail.columns:
        max_len = max(len(str(cell.value or "")) for cell in col)
        col_letter = get_column_letter(col[0].column)
        ws_detail.column_dimensions[col_letter].width = max(max_len + 3, 11)

    # ──────────────────────────────────────────────────────────
    # SHEET 3: Exceptions
    # ──────────────────────────────────────────────────────────
    ws_exc = wb.create_sheet(title="Exceptions")
    ws_exc.views.sheetView[0].showGridLines = True

    ws_exc.cell(row=1, column=1, value="Log Exceptions").font = FONT_TITLE
    ws_exc.cell(
        row=2,
        column=1,
        value=f"Range: {start_d} to {end_d}",
    ).font = FONT_SUBTITLE

    exc_headers = [
        "Employee",
        "Department",
        "Date",
        "Exception Type",
        "Detail",
        "Review State",
        "Worked h",
        "Logged h",
        "Variance h",
    ]

    start_row = 4
    for col_idx, h_text in enumerate(exc_headers, start=1):
        cell = ws_exc.cell(row=start_row, column=col_idx, value=h_text)
        cell.font = FONT_HEADER
        cell.fill = FILL_NAVY
        cell.alignment = ALIGN_CENTER
        cell.border = BORDER_HEADER

    curr_row = start_row + 1
    groups = exceptions_data.get("groups", [])
    exc_items: List[Dict[str, Any]] = []
    for g in groups:
        exc_items.extend(g.get("items") or [])

    for idx, item in enumerate(exc_items):
        fill = FILL_ALT if idx % 2 == 1 else FILL_WHITE
        worked_h = _m_to_h(item.get("worked"))
        logged_h = _m_to_h(item.get("logged"))
        variance_h = _m_to_h(item.get("variance"))

        values = [
            item.get("user_name"),
            item.get("department") or "—",
            item.get("date"),
            item.get("type_label") or item.get("type"),
            item.get("detail"),
            item.get("review_state"),
            worked_h,
            logged_h,
            variance_h,
        ]

        for col_idx, val in enumerate(values, start=1):
            cell = ws_exc.cell(row=curr_row, column=col_idx, value=val)
            cell.font = FONT_DATA_REGULAR
            cell.fill = fill
            cell.border = BORDER_CELL
            if col_idx in (1, 2, 4, 5, 6):
                cell.alignment = ALIGN_LEFT
            elif col_idx in (3,):
                cell.alignment = ALIGN_CENTER
            else:
                cell.alignment = ALIGN_RIGHT
                if isinstance(val, float):
                    cell.number_format = "0.00"

        curr_row += 1

    for col in ws_exc.columns:
        max_len = max(len(str(cell.value or "")) for cell in col)
        col_letter = get_column_letter(col[0].column)
        ws_exc.column_dimensions[col_letter].width = max(max_len + 3, 12)

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf


# ──────────────────────────────────────────────────────────────────────────
# Individual Employee Log Variance Workbook (Overview, Day-by-Day, Tasks)
# ──────────────────────────────────────────────────────────────────────────

ACCENT_PURPLE_HEX = "5735C2"
SOFT_PURPLE_HEX = "F5F3FF"
SECTION_HEADER_HEX = "EEF2F6"
SUCCESS_BG_HEX = "ECFDF3"
SUCCESS_FG_HEX = "067647"
WARNING_BG_HEX = "FFFAEB"
WARNING_FG_HEX = "B54708"
DANGER_BG_HEX = "FEF3F2"
DANGER_FG_HEX = "B42318"
INFO_BG_HEX = "EFF8FF"
INFO_FG_HEX = "175CD3"
GOLD_BG_HEX = "FEF3C7"
GOLD_FG_HEX = "92400E"
SILVER_BG_HEX = "F1F5F9"
SILVER_FG_HEX = "334155"
BRONZE_BG_HEX = "FFEDD5"
BRONZE_FG_HEX = "9A3412"
MUTED_ROW_HEX = "F8FAFC"


def _fmt_hm_excel(minutes: Optional[int], signed: bool = False) -> str:
    if minutes is None:
        return "—"
    val = int(round(minutes))
    if val == 0:
        return "0m"
    sign = ""
    if signed:
        sign = "+" if val > 0 else "-"
    elif val < 0:
        sign = "-"
    abs_m = abs(val)
    h = abs_m // 60
    m = abs_m % 60
    if h == 0:
        body = f"{m}m"
    elif m == 0:
        body = f"{h}h"
    else:
        body = f"{h}h {m:02d}m"
    return f"{sign}{body}"


def _fmt_hours_hm_excel(hours: Optional[float]) -> str:
    if hours is None:
        return "—"
    return _fmt_hm_excel(int(round(float(hours) * 60)))


def _fmt_role_label(role: Optional[str]) -> str:
    mapping = {
        "admin": "Admin",
        "operations": "Operations",
        "hr": "HR",
        "team_lead": "Team Lead",
        "team_member": "Team Member",
        "member": "Team Member",
    }
    key = str(role or "team_member").strip().lower()
    return mapping.get(key, key.replace("_", " ").title())


def _fmt_day_of_week(iso_str: str) -> str:
    try:
        dt = datetime.strptime(iso_str[:10], "%Y-%m-%d")
        return dt.strftime("%a")
    except Exception:
        return ""


def _rank_badge_style(rank: Optional[int]):
    if rank == 1:
        return (
            PatternFill(start_color=GOLD_BG_HEX, end_color=GOLD_BG_HEX, fill_type="solid"),
            Font(name=FONT_NAME, size=10, bold=True, color=GOLD_FG_HEX),
        )
    if rank == 2:
        return (
            PatternFill(start_color=SILVER_BG_HEX, end_color=SILVER_BG_HEX, fill_type="solid"),
            Font(name=FONT_NAME, size=10, bold=True, color=SILVER_FG_HEX),
        )
    if rank == 3:
        return (
            PatternFill(start_color=BRONZE_BG_HEX, end_color=BRONZE_BG_HEX, fill_type="solid"),
            Font(name=FONT_NAME, size=10, bold=True, color=BRONZE_FG_HEX),
        )
    return (FILL_WHITE, FONT_DATA_BOLD)


def _tone_cell_style(tone: Optional[str]):
    if tone == "success":
        return (
            PatternFill(start_color=SUCCESS_BG_HEX, end_color=SUCCESS_BG_HEX, fill_type="solid"),
            Font(name=FONT_NAME, size=10, bold=True, color=SUCCESS_FG_HEX),
        )
    if tone == "warning":
        return (
            PatternFill(start_color=WARNING_BG_HEX, end_color=WARNING_BG_HEX, fill_type="solid"),
            Font(name=FONT_NAME, size=10, bold=True, color=WARNING_FG_HEX),
        )
    if tone == "danger":
        return (
            PatternFill(start_color=DANGER_BG_HEX, end_color=DANGER_BG_HEX, fill_type="solid"),
            Font(name=FONT_NAME, size=10, bold=True, color=DANGER_FG_HEX),
        )
    if tone == "info":
        return (
            PatternFill(start_color=INFO_BG_HEX, end_color=INFO_BG_HEX, fill_type="solid"),
            Font(name=FONT_NAME, size=10, bold=True, color=INFO_FG_HEX),
        )
    return (FILL_WHITE, FONT_DATA_REGULAR)


def _fmt_flag_label(flag: str) -> str:
    labels = {
        "no_log": "No log",
        "large_variance": "Large variance",
        "missing_checkout": "Missing checkout",
        "over_logged": "Logged > worked",
        "logged_on_leave_or_off": "Logged on leave/off",
        "logged_without_attendance": "Logged without attendance",
        "EXCLUDED FROM AVERAGE": "Excluded from average",
        "NOT IN TOTALS YET": "Not in totals yet",
        "pending_ot": "Pending OT",
    }
    return labels.get(flag, flag.replace("_", " ").capitalize())


def generate_individual_log_variance_excel(detail_data: Dict[str, Any]) -> io.BytesIO:
    """
    Generate a clean, detailed, professional 3-sheet workbook for a single employee:
      1. Overview (Profile, KPI Summary, Attendance Mix, Leaderboard Rankings, Formula Notes)
      2. Day-by-Day (Daily attendance, worked/logged/variance/coverage, flags, Totals row)
      3. Logged Tasks (Full itemized task log entries across the period)
    """
    wb = openpyxl.Workbook()

    user = detail_data.get("user") or {}
    summary = detail_data.get("summary") or {}
    rng = detail_data.get("range") or {}
    lb = detail_data.get("leaderboard_ranks") or {}
    all_days = detail_data.get("days") or []

    start_d = rng.get("start", "")
    end_d = rng.get("end", "")
    today_cutoff = rng.get("today", "")
    visible_days = [
        d for d in all_days if (not today_cutoff) or str(d.get("date") or "") <= today_cutoff
    ]

    emp_name = user.get("name") or "Employee"
    emp_role = _fmt_role_label(user.get("role"))
    emp_dept = user.get("department") or "General"
    emp_email = user.get("email") or "—"
    emp_status = "Inactive" if user.get("inactive") else "Active"
    emp_joined = user.get("joining_date") or "—"

    fill_section = PatternFill(start_color=SECTION_HEADER_HEX, end_color=SECTION_HEADER_HEX, fill_type="solid")
    fill_accent = PatternFill(start_color=SOFT_PURPLE_HEX, end_color=SOFT_PURPLE_HEX, fill_type="solid")
    fill_muted = PatternFill(start_color=MUTED_ROW_HEX, end_color=MUTED_ROW_HEX, fill_type="solid")
    font_banner_title = Font(name=FONT_NAME, size=14, bold=True, color=WHITE_HEX)
    font_banner_sub = Font(name=FONT_NAME, size=10, color="E2E8F0")
    font_section = Font(name=FONT_NAME, size=11, bold=True, color="1E293B")
    font_label = Font(name=FONT_NAME, size=10, bold=True, color="334155")
    font_wrap = Alignment(horizontal="left", vertical="center", wrap_text=True)

    # ──────────────────────────────────────────────────────────
    # SHEET 1: Overview
    # ──────────────────────────────────────────────────────────
    ws_ov = wb.active
    ws_ov.title = "Overview"
    ws_ov.views.sheetView[0].showGridLines = True

    # Executive Banner (rows 1-2 across cols A-F)
    ws_ov.merge_cells("A1:F1")
    ws_ov.merge_cells("A2:F2")
    c_title = ws_ov.cell(row=1, column=1, value=f"Individual Log Variance Report — {emp_name}")
    c_title.font = font_banner_title
    c_title.fill = FILL_NAVY
    c_title.alignment = Alignment(horizontal="left", vertical="center", indent=1)
    ws_ov.row_dimensions[1].height = 28

    c_sub = ws_ov.cell(
        row=2,
        column=1,
        value=(
            f"Period: {start_d} to {end_d}  |  Department: {emp_dept}  |  "
            f"Generated: {datetime.now().strftime('%Y-%m-%d %H:%M')}"
        ),
    )
    c_sub.font = font_banner_sub
    c_sub.fill = FILL_NAVY
    c_sub.alignment = Alignment(horizontal="left", vertical="center", indent=1)
    ws_ov.row_dimensions[2].height = 20

    # Section 1: Employee Profile (rows 4-8)
    row_idx = 4
    ws_ov.merge_cells(start_row=row_idx, start_column=1, end_row=row_idx, end_column=6)
    sec1 = ws_ov.cell(row=row_idx, column=1, value="Employee Profile")
    sec1.font = font_section
    sec1.fill = fill_section
    sec1.alignment = Alignment(horizontal="left", vertical="center", indent=1)
    ws_ov.row_dimensions[row_idx].height = 22
    row_idx += 1

    profile_pairs = [
        ("Employee Name", emp_name, "Email", emp_email),
        ("Role", emp_role, "Employment Status", emp_status),
        ("Department", emp_dept, "Joining Date", emp_joined),
        ("Report Range", f"{start_d} to {end_d}", "Days Evaluated", f"{len(visible_days)} days (up to {today_cutoff or end_d})"),
    ]
    for k1, v1, k2, v2 in profile_pairs:
        ws_ov.row_dimensions[row_idx].height = 20
        c_k1 = ws_ov.cell(row=row_idx, column=1, value=k1)
        c_v1 = ws_ov.cell(row=row_idx, column=2, value=v1)
        ws_ov.merge_cells(start_row=row_idx, start_column=2, end_row=row_idx, end_column=3)
        c_k2 = ws_ov.cell(row=row_idx, column=4, value=k2)
        c_v2 = ws_ov.cell(row=row_idx, column=5, value=v2)
        ws_ov.merge_cells(start_row=row_idx, start_column=5, end_row=row_idx, end_column=6)
        for c in (c_k1, c_k2):
            c.font = font_label
            c.fill = FILL_ALT
            c.alignment = ALIGN_LEFT
            c.border = BORDER_CELL
        for col_i in (2, 3, 5, 6):
            cell = ws_ov.cell(row=row_idx, column=col_i)
            cell.font = FONT_DATA_REGULAR
            cell.fill = FILL_WHITE
            cell.alignment = ALIGN_LEFT
            cell.border = BORDER_CELL
        c_v1.font = FONT_DATA_BOLD if k1 == "Employee Name" else FONT_DATA_REGULAR
        row_idx += 1

    row_idx += 1

    # Section 2: Leaderboard Rankings (from Leaderboards)
    ws_ov.merge_cells(start_row=row_idx, start_column=1, end_row=row_idx, end_column=6)
    sec_lb = ws_ov.cell(row=row_idx, column=1, value="Leaderboard Rankings (Company-Wide)")
    sec_lb.font = font_section
    sec_lb.fill = fill_section
    sec_lb.alignment = Alignment(horizontal="left", vertical="center", indent=1)
    ws_ov.row_dimensions[row_idx].height = 22
    row_idx += 1

    lb_headers = ["Leaderboard Metric", "Rank", "Ranked Out Of", "Score / Value", "Trend vs Prev", "Notes"]
    for col_i, h in enumerate(lb_headers, start=1):
        c = ws_ov.cell(row=row_idx, column=col_i, value=h)
        c.font = FONT_HEADER
        c.fill = FILL_NAVY
        c.alignment = ALIGN_CENTER
        c.border = BORDER_HEADER
    ws_ov.row_dimensions[row_idx].height = 21
    row_idx += 1

    if lb and lb.get("available"):
        lb_period_note = f"{lb.get('from_date', start_d)} to {lb.get('to_date', end_d)}"
        streak_days = int(lb.get("streak") or 0)
        shift_m = lb.get("shift_logged") or {}
        hours_m = lb.get("logged_hours") or {}
        acc_m = lb.get("log_accuracy") or {}

        lb_rows = [
            (
                "Shift Logged %",
                shift_m.get("rank"),
                shift_m.get("total_people", 0),
                f"{round(float(shift_m['value']), 1)}%" if shift_m.get("value") is not None else "—",
                shift_m.get("trend", 0),
                f"Streak: {streak_days}d · {lb_period_note}" if streak_days > 0 else lb_period_note,
            ),
            (
                "Logged Hours",
                hours_m.get("rank"),
                hours_m.get("total_people", 0),
                _fmt_hours_hm_excel(hours_m.get("value")),
                hours_m.get("trend", 0),
                lb_period_note if hours_m.get("available", True) else "Restricted for viewer role",
            ),
            (
                "Log Accuracy % (Variance)",
                acc_m.get("rank"),
                acc_m.get("total_people", 0),
                (
                    f"Over-logged +{float(acc_m['over_logged_hours']):.1f}h"
                    if float(acc_m.get("over_logged_hours") or 0) > 0
                    else (f"{round(float(acc_m['value']), 1)}%" if acc_m.get("value") is not None else "—")
                ),
                acc_m.get("trend", 0),
                lb_period_note,
            ),
        ]
        for label, rank_val, total_p, score_str, trend_val, note in lb_rows:
            ws_ov.row_dimensions[row_idx].height = 20
            rank_str = f"#{rank_val}" if rank_val is not None else "Unranked"
            trend_str = (
                f"+{trend_val}" if trend_val > 0 else (str(trend_val) if trend_val < 0 else "No change")
            )
            vals = [label, rank_str, total_p if total_p else "—", score_str, trend_str, note]
            r_fill, r_font = _rank_badge_style(rank_val)
            for col_i, val in enumerate(vals, start=1):
                c = ws_ov.cell(row=row_idx, column=col_i, value=val)
                c.border = BORDER_CELL
                if col_i == 2:
                    c.fill = r_fill
                    c.font = r_font
                    c.alignment = ALIGN_CENTER
                elif col_i == 1:
                    c.fill = FILL_WHITE
                    c.font = font_label
                    c.alignment = ALIGN_LEFT
                elif col_i in (3, 4, 5):
                    c.fill = FILL_WHITE
                    c.font = FONT_DATA_BOLD if col_i == 4 else FONT_DATA_REGULAR
                    c.alignment = ALIGN_CENTER
                else:
                    c.fill = FILL_WHITE
                    c.font = FONT_DATA_MUTED
                    c.alignment = ALIGN_LEFT
            row_idx += 1
    else:
        ws_ov.merge_cells(start_row=row_idx, start_column=1, end_row=row_idx, end_column=6)
        c_na = ws_ov.cell(
            row=row_idx,
            column=1,
            value=(lb.get("reason") if lb else None) or "Leaderboard rankings unavailable for this range.",
        )
        c_na.font = FONT_DATA_MUTED
        c_na.fill = FILL_ALT
        c_na.alignment = ALIGN_LEFT
        c_na.border = BORDER_CELL
        row_idx += 1

    row_idx += 1

    # Section 3: Performance Summary KPIs
    ws_ov.merge_cells(start_row=row_idx, start_column=1, end_row=row_idx, end_column=6)
    sec_kpi = ws_ov.cell(row=row_idx, column=1, value="Performance & Compliance Summary")
    sec_kpi.font = font_section
    sec_kpi.fill = fill_section
    sec_kpi.alignment = Alignment(horizontal="left", vertical="center", indent=1)
    ws_ov.row_dimensions[row_idx].height = 22
    row_idx += 1

    kpi_headers = ["Metric", "Formatted Value", "Hours (Dec)", "Details / Formula Context", "", ""]
    ws_ov.merge_cells(start_row=row_idx, start_column=4, end_row=row_idx, end_column=6)
    for col_i in range(1, 7):
        c = ws_ov.cell(row=row_idx, column=col_i, value=kpi_headers[col_i - 1] if col_i <= 4 else None)
        c.font = FONT_HEADER
        c.fill = FILL_NAVY
        c.alignment = ALIGN_CENTER if col_i <= 3 else ALIGN_LEFT
        c.border = BORDER_HEADER
    ws_ov.row_dimensions[row_idx].height = 21
    row_idx += 1

    days_present = int(summary.get("days_present") or 0)
    days_logged = int(summary.get("days_logged") or 0)
    worked_m = int(summary.get("worked") or 0)
    logged_m = int(summary.get("logged") or 0)
    variance_m = int(summary.get("variance") or 0)
    pending_ot_m = int(summary.get("pending_ot") or 0)
    excluded_m = int(summary.get("logged_outside") or 0)
    cov_pct = summary.get("coverage_pct")
    sub_pct = summary.get("submission_pct")

    var_per_day = (variance_m / days_present) if days_present > 0 else 0
    var_tone = (
        "neutral"
        if days_present <= 0
        else ("info" if var_per_day < -30 else ("success" if abs(var_per_day) <= 30 else ("warning" if var_per_day <= 60 else "danger")))
    )
    cov_tone = (
        "neutral"
        if cov_pct is None
        else ("success" if cov_pct >= 95 else ("warning" if cov_pct >= 80 else "danger"))
    )

    kpi_rows = [
        ("Total Worked", _fmt_hm_excel(worked_m), _m_to_h(worked_m), f"Across {days_present} present day(s); incl. {_fmt_hm_excel(pending_ot_m)} pending OT", None),
        ("Total Logged", _fmt_hm_excel(logged_m), _m_to_h(logged_m), f"Logged on the same {days_present} present day(s)", None),
        ("Net Variance", _fmt_hm_excel(variance_m, signed=True), _m_to_h(variance_m), "Worked − Logged (positive = unlogged, negative = over-logged)", var_tone),
        ("Coverage %", f"{cov_pct:.1f}%" if cov_pct is not None else "—", None, "Logged ÷ Worked × 100 (target ≥ 95%)", cov_tone),
        ("Avg Worked / Day", _fmt_hm_excel(summary.get("avg_worked_per_day")), _m_to_h(summary.get("avg_worked_per_day")), f"Average over {days_present} present day(s)", None),
        ("Avg Logged / Day", _fmt_hm_excel(summary.get("avg_logged_per_day")), _m_to_h(summary.get("avg_logged_per_day")), f"Average over {days_present} present day(s)", None),
        ("Submission Rate", f"{sub_pct:.1f}%" if sub_pct is not None else "—", None, f"{days_logged} of {days_present} present day(s) had at least one log entry", None),
        ("Pending Overtime", _fmt_hm_excel(pending_ot_m), _m_to_h(pending_ot_m), "Included in Worked until approved or rejected", None),
        ("Excluded Logs", _fmt_hm_excel(excluded_m), _m_to_h(excluded_m), "Logged on leave / off / holiday days (excluded from totals)", None),
        (
            "Day Status Breakdown",
            f"{days_present} present",
            None,
            (
                f"Scheduled: {summary.get('days_scheduled', 0)} · Missing logs: {summary.get('days_missing', 0)} · "
                f"Under target: {summary.get('days_under_target', 0)} · Missing checkout: {summary.get('days_missing_checkout', 0)} · "
                f"Leave: {summary.get('days_leave', 0)} · Off: {summary.get('days_off', 0)} · Absent: {summary.get('days_absent', 0)}"
            ),
            None,
        ),
    ]

    for idx_k, (m_label, fmt_v, dec_h, ctx, tone) in enumerate(kpi_rows):
        ws_ov.row_dimensions[row_idx].height = 20
        ws_ov.merge_cells(start_row=row_idx, start_column=4, end_row=row_idx, end_column=6)
        base_fill = FILL_ALT if idx_k % 2 == 1 else FILL_WHITE
        c1 = ws_ov.cell(row=row_idx, column=1, value=m_label)
        c2 = ws_ov.cell(row=row_idx, column=2, value=fmt_v)
        c3 = ws_ov.cell(row=row_idx, column=3, value=dec_h if dec_h is not None else "—")
        c4 = ws_ov.cell(row=row_idx, column=4, value=ctx)

        c1.font = font_label
        c1.fill = base_fill
        c1.alignment = ALIGN_LEFT
        c1.border = BORDER_CELL

        if tone:
            t_fill, t_font = _tone_cell_style(tone)
            c2.fill = t_fill
            c2.font = t_font
        else:
            c2.fill = base_fill
            c2.font = FONT_DATA_BOLD
        c2.alignment = ALIGN_RIGHT
        c2.border = BORDER_CELL

        c3.font = FONT_DATA_REGULAR
        c3.fill = base_fill
        c3.alignment = ALIGN_RIGHT if isinstance(dec_h, float) else ALIGN_CENTER
        if isinstance(dec_h, float):
            c3.number_format = "0.00"
        c3.border = BORDER_CELL

        for col_i in (4, 5, 6):
            cc = ws_ov.cell(row=row_idx, column=col_i)
            cc.font = FONT_DATA_MUTED
            cc.fill = base_fill
            cc.alignment = ALIGN_LEFT
            cc.border = BORDER_CELL
        row_idx += 1

    row_idx += 1
    notes = [
        "Methodology Notes:",
        "• Worked = attendance working hours + pending overtime (rejected overtime excluded). Live shifts and past missing checkouts are excluded from totals.",
        "• Logged = sum of daily log hours utilized on that work date. Late entries count toward their work date.",
        "• Variance = Worked − Logged. Coverage % = (Logged ÷ Worked) × 100 over compare-ready present days. Target is ≥ 95%.",
        "• Leaderboard ranks reflect company-wide standing over the active evaluation period up to today.",
    ]
    for n_text in notes:
        ws_ov.merge_cells(start_row=row_idx, start_column=1, end_row=row_idx, end_column=6)
        c = ws_ov.cell(row=row_idx, column=1, value=n_text)
        c.font = FONT_DATA_BOLD if n_text.startswith("Methodology") else FONT_DATA_MUTED
        row_idx += 1

    ov_widths = {1: 24, 2: 20, 3: 15, 4: 22, 5: 20, 6: 28}
    for col_i, width in ov_widths.items():
        ws_ov.column_dimensions[get_column_letter(col_i)].width = width

    # ──────────────────────────────────────────────────────────
    # SHEET 2: Day-by-Day
    # ──────────────────────────────────────────────────────────
    ws_days = wb.create_sheet(title="Day-by-Day")
    ws_days.views.sheetView[0].showGridLines = True

    ws_days.cell(row=1, column=1, value=f"Day-by-Day Breakdown — {emp_name}").font = FONT_TITLE
    ws_days.cell(
        row=2,
        column=1,
        value=f"Period: {start_d} to {end_d} · Department: {emp_dept} · Future days hidden",
    ).font = FONT_SUBTITLE

    day_headers = [
        "Date",
        "Day",
        "Status",
        "Check-In",
        "Check-Out",
        "Expected (h)",
        "Worked (h)",
        "Pending OT (h)",
        "Logged (h)",
        "Variance (h)",
        "Coverage %",
        "Entries",
        "Flags",
        "In Totals",
    ]
    header_row = 4
    ws_days.row_dimensions[header_row].height = 22
    for col_i, h_text in enumerate(day_headers, start=1):
        c = ws_days.cell(row=header_row, column=col_i, value=h_text)
        c.font = FONT_HEADER
        c.fill = FILL_NAVY
        c.alignment = ALIGN_CENTER
        c.border = BORDER_HEADER

    curr_row = header_row + 1
    total_entries = 0
    for idx_d, day in enumerate(visible_days):
        compare_ready = bool(day.get("compare_ready"))
        is_live = day.get("status") == "live"
        is_greyed = (not compare_ready) and (not is_live)
        base_fill = fill_muted if is_greyed else (FILL_ALT if idx_d % 2 == 1 else FILL_WHITE)
        base_font = FONT_DATA_MUTED if is_greyed else FONT_DATA_REGULAR

        exp_h = _m_to_h(day.get("expected")) if day.get("expected") else 0.0
        worked_h = _m_to_h(day.get("worked")) if (compare_ready or is_live) else None
        ot_h = _m_to_h(day.get("pending_ot")) if (day.get("pending_ot") or 0) > 0 else None
        logged_h = _m_to_h(day.get("logged")) if (compare_ready or (day.get("logged") or 0) > 0) else None
        var_h = _m_to_h(day.get("variance")) if compare_ready else None
        cov = day.get("coverage_pct") if compare_ready else None
        entries_cnt = int(day.get("entries_count") or 0)
        total_entries += entries_cnt
        flags_str = ", ".join(_fmt_flag_label(f) for f in (day.get("flags") or [])) or "—"

        row_vals = [
            day.get("date"),
            _fmt_day_of_week(str(day.get("date") or "")),
            day.get("status_label") or day.get("status"),
            day.get("check_in") or "—",
            day.get("check_out") or "—",
            exp_h if exp_h else "—",
            worked_h if worked_h is not None else "—",
            ot_h if ot_h is not None else "—",
            logged_h if logged_h is not None else "—",
            var_h if var_h is not None else "—",
            round(float(cov), 1) if cov is not None else "—",
            entries_cnt,
            flags_str,
            "Yes" if compare_ready else "No",
        ]

        ws_days.row_dimensions[curr_row].height = 20
        for col_i, val in enumerate(row_vals, start=1):
            c = ws_days.cell(row=curr_row, column=col_i, value=val)
            c.font = base_font
            c.fill = base_fill
            c.border = BORDER_CELL
            if col_i in (3, 13):
                c.alignment = ALIGN_LEFT
            elif col_i in (1, 2, 4, 5, 12, 14):
                c.alignment = ALIGN_CENTER
            else:
                c.alignment = ALIGN_RIGHT
                if isinstance(val, float):
                    c.number_format = "0.0" if col_i == 11 else "0.00"

            if compare_ready and col_i == 10 and var_h is not None:
                v_fill, v_font = _tone_cell_style(day.get("tone"))
                c.fill = v_fill
                c.font = v_font
            elif compare_ready and col_i == 11 and cov is not None:
                c_tone = "success" if cov >= 95 else ("warning" if cov >= 80 else "danger")
                c_fill, c_font = _tone_cell_style(c_tone)
                c.fill = c_fill
                c.font = c_font

        curr_row += 1

    # Totals Footer Row
    totals_vals = [
        f"Total ({days_present} present)",
        "—",
        "—",
        "—",
        "—",
        _m_to_h(summary.get("expected")),
        _m_to_h(worked_m),
        _m_to_h(pending_ot_m) if pending_ot_m > 0 else "—",
        _m_to_h(logged_m),
        _m_to_h(variance_m),
        round(float(cov_pct), 1) if cov_pct is not None else "—",
        total_entries,
        "—",
        "—",
    ]
    ws_days.row_dimensions[curr_row].height = 22
    for col_i, val in enumerate(totals_vals, start=1):
        c = ws_days.cell(row=curr_row, column=col_i, value=val)
        c.font = FONT_DATA_BOLD
        c.fill = FILL_FOOTER
        c.border = BORDER_FOOTER
        if col_i == 1:
            c.alignment = ALIGN_LEFT
        elif col_i in (2, 3, 4, 5, 12, 13, 14):
            c.alignment = ALIGN_CENTER
        else:
            c.alignment = ALIGN_RIGHT
            if isinstance(val, float):
                c.number_format = "0.0" if col_i == 11 else "0.00"

    ws_days.freeze_panes = "A5"
    ws_days.auto_filter.ref = f"A{header_row}:N{max(header_row, curr_row - 1)}"
    for col in ws_days.columns:
        max_len = max(len(str(cell.value or "")) for cell in col)
        col_letter = get_column_letter(col[0].column)
        ws_days.column_dimensions[col_letter].width = min(max(max_len + 3, 11), 36)

    # ──────────────────────────────────────────────────────────
    # SHEET 3: Logged Tasks
    # ──────────────────────────────────────────────────────────
    ws_tasks = wb.create_sheet(title="Logged Tasks")
    ws_tasks.views.sheetView[0].showGridLines = True

    ws_tasks.cell(row=1, column=1, value=f"Logged Tasks Detail — {emp_name}").font = FONT_TITLE
    ws_tasks.cell(
        row=2,
        column=1,
        value=f"Period: {start_d} to {end_d} · Department: {emp_dept}",
    ).font = FONT_SUBTITLE

    task_headers = [
        "Date",
        "Day",
        "Task Description",
        "Client / Project",
        "Task Type",
        "Status",
        "Hours Utilized",
        "Progress %",
        "Blockers",
    ]
    t_header_row = 4
    ws_tasks.row_dimensions[t_header_row].height = 22
    for col_i, h_text in enumerate(task_headers, start=1):
        c = ws_tasks.cell(row=t_header_row, column=col_i, value=h_text)
        c.font = FONT_HEADER
        c.fill = FILL_NAVY
        c.alignment = ALIGN_CENTER
        c.border = BORDER_HEADER

    t_curr = t_header_row + 1
    total_task_hours = 0.0
    task_count = 0
    for day in visible_days:
        d_date = str(day.get("date") or "")
        d_dow = _fmt_day_of_week(d_date)
        for task in day.get("tasks") or []:
            fill = FILL_ALT if task_count % 2 == 1 else FILL_WHITE
            hrs = float(task.get("hours_utilized") or 0.0)
            total_task_hours += hrs
            prog = task.get("progress_percentage")
            desc = str(task.get("task_description") or "—")
            blockers = str(task.get("blockers") or "—")

            t_vals = [
                d_date,
                d_dow,
                desc,
                task.get("client_project") or "—",
                task.get("task_type") or "—",
                str(task.get("task_status") or "—").replace("_", " ").title(),
                round(hrs, 2),
                int(prog) if prog is not None else "—",
                blockers,
            ]
            ws_tasks.row_dimensions[t_curr].height = 24 if len(desc) > 65 else 20
            for col_i, val in enumerate(t_vals, start=1):
                c = ws_tasks.cell(row=t_curr, column=col_i, value=val)
                c.font = FONT_DATA_REGULAR
                c.fill = fill
                c.border = BORDER_CELL
                if col_i in (3, 9):
                    c.alignment = font_wrap
                elif col_i in (4, 5):
                    c.alignment = ALIGN_LEFT
                elif col_i in (1, 2, 6, 8):
                    c.alignment = ALIGN_CENTER
                else:
                    c.alignment = ALIGN_RIGHT
                    c.number_format = "0.00"
            t_curr += 1
            task_count += 1

    if task_count == 0:
        ws_tasks.merge_cells(start_row=t_curr, start_column=1, end_row=t_curr, end_column=9)
        c_empty = ws_tasks.cell(
            row=t_curr,
            column=1,
            value="No daily log tasks were recorded for this employee in the selected date range.",
        )
        c_empty.font = FONT_DATA_MUTED
        c_empty.fill = fill_accent
        c_empty.alignment = ALIGN_CENTER
        c_empty.border = BORDER_CELL
        ws_tasks.row_dimensions[t_curr].height = 24
    else:
        ws_tasks.row_dimensions[t_curr].height = 22
        t_footer = [f"Total ({task_count} entries)", "—", "—", "—", "—", "—", round(total_task_hours, 2), "—", "—"]
        for col_i, val in enumerate(t_footer, start=1):
            c = ws_tasks.cell(row=t_curr, column=col_i, value=val)
            c.font = FONT_DATA_BOLD
            c.fill = FILL_FOOTER
            c.border = BORDER_FOOTER
            c.alignment = ALIGN_LEFT if col_i == 1 else (ALIGN_RIGHT if col_i == 7 else ALIGN_CENTER)
            if col_i == 7:
                c.number_format = "0.00"

    ws_tasks.freeze_panes = "A5"
    if task_count > 0:
        ws_tasks.auto_filter.ref = f"A{t_header_row}:I{t_curr - 1}"
    task_widths = {1: 13, 2: 8, 3: 48, 4: 22, 5: 16, 6: 14, 7: 15, 8: 12, 9: 28}
    for col_i, width in task_widths.items():
        ws_tasks.column_dimensions[get_column_letter(col_i)].width = width

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf
