"""Date-aware shift assignment resolution with effective-dated history. No database or settings imports."""
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional


def weekday_key_for_date(date_str: str) -> str:
    """Monday=0 … Sunday=6, matching Python date.weekday()."""
    return str(datetime.strptime(date_str, "%Y-%m-%d").date().weekday())


def _is_iso_date(val: Any) -> bool:
    if not isinstance(val, str) or len(val) != 10:
        return False
    try:
        datetime.strptime(val, "%Y-%m-%d")
        return True
    except ValueError:
        return False


def _prev_day_iso(date_str: str) -> str:
    return (datetime.strptime(date_str, "%Y-%m-%d").date() - timedelta(days=1)).isoformat()


def _rule_from_weekday_map(rules: Any, key: str) -> Dict[str, Any]:
    if not isinstance(rules, dict):
        return {}
    raw = rules.get(key)
    if raw is None:
        try:
            raw = rules.get(int(key))
        except (TypeError, ValueError):
            raw = None
    return raw if isinstance(raw, dict) else {}


def _find_history_period_for_date(history: Any, date_str: str) -> Optional[Dict[str, Any]]:
    """Return the history period covering date_str (effective_from <= date_str <= effective_to), or None."""
    if not isinstance(history, list) or not history:
        return None

    matched: Optional[Dict[str, Any]] = None
    matched_from = ""
    for entry in history:
        if not isinstance(entry, dict):
            continue
        eff_from = str(entry.get("effective_from") or "").strip()
        eff_to = str(entry.get("effective_to") or "").strip() or None
        if eff_from and date_str < eff_from:
            continue
        if eff_to and date_str > eff_to:
            continue
        if matched is None or eff_from >= matched_from:
            matched = entry
            matched_from = eff_from
    return matched


def collect_assignment_shift_ids(assignment: Optional[Dict[str, Any]]) -> List[str]:
    """Return all shift_ids referenced by an assignment (default, weekday rules, overrides, and history)."""
    if not isinstance(assignment, dict):
        return []
    ids: List[str] = []
    seen = set()

    def _add(sid: Any) -> None:
        if isinstance(sid, str) and sid and sid not in seen:
            seen.add(sid)
            ids.append(sid)

    _add(assignment.get("shift_id"))
    for rule in (assignment.get("weekday_rules") or {}).values():
        if isinstance(rule, dict):
            _add(rule.get("shift_id"))
    for ov in assignment.get("date_overrides") or []:
        if isinstance(ov, dict):
            _add(ov.get("shift_id"))
    for period in assignment.get("history") or []:
        if not isinstance(period, dict):
            continue
        _add(period.get("shift_id"))
        for rule in (period.get("weekday_rules") or {}).values():
            if isinstance(rule, dict):
                _add(rule.get("shift_id"))
    return ids


def build_updated_shift_history(
    existing_assign: Optional[Dict[str, Any]],
    new_shift_id: str,
    new_shift_name: str,
    new_effective_from: str,
    new_weekday_rules: Optional[Dict[str, Any]] = None,
    today_str: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Build a normalized, non-overlapping shift history list and active top-level snapshot.

    - Preserves prior periods with effective_to = next_effective_from - 1 day.
    - Updating the same effective_from replaces that period in place.
    - If a shift is scheduled for a future effective_from (> today_str), top-level fields
      continue to reflect the period active on today_str until the effective date arrives.
    """
    periods_by_from: Dict[str, Dict[str, Any]] = {}

    if isinstance(existing_assign, dict):
        existing_history = existing_assign.get("history")
        if isinstance(existing_history, list) and existing_history:
            for item in existing_history:
                if not isinstance(item, dict) or not item.get("shift_id"):
                    continue
                eff_from = str(item.get("effective_from") or "1970-01-01").strip()
                periods_by_from[eff_from] = {
                    "shift_id": item["shift_id"],
                    "shift_name": item.get("shift_name") or item["shift_id"],
                    "effective_from": eff_from,
                    "effective_to": None,
                    **(
                        {"weekday_rules": dict(item["weekday_rules"])}
                        if isinstance(item.get("weekday_rules"), dict)
                        else {}
                    ),
                }
        elif existing_assign.get("shift_id"):
            prev_from = str(existing_assign.get("effective_from") or "1970-01-01").strip()
            periods_by_from[prev_from] = {
                "shift_id": existing_assign["shift_id"],
                "shift_name": existing_assign.get("shift_name") or existing_assign["shift_id"],
                "effective_from": prev_from,
                "effective_to": None,
                **(
                    {"weekday_rules": dict(existing_assign["weekday_rules"])}
                    if isinstance(existing_assign.get("weekday_rules"), dict)
                    else {}
                ),
            }

    # Inherit weekday_rules when omitted so existing weekly patterns stay intact.
    inherited_rules: Optional[Dict[str, Any]] = None
    if new_weekday_rules is not None:
        inherited_rules = dict(new_weekday_rules)
    else:
        prior_candidates = [
            p for f, p in periods_by_from.items() if f <= new_effective_from
        ]
        if prior_candidates:
            latest_prior = max(prior_candidates, key=lambda p: p["effective_from"])
            if isinstance(latest_prior.get("weekday_rules"), dict):
                inherited_rules = dict(latest_prior["weekday_rules"])
        elif isinstance(existing_assign, dict) and isinstance(existing_assign.get("weekday_rules"), dict):
            inherited_rules = dict(existing_assign["weekday_rules"])

    new_entry: Dict[str, Any] = {
        "shift_id": new_shift_id,
        "shift_name": new_shift_name,
        "effective_from": new_effective_from,
        "effective_to": None,
    }
    if inherited_rules is not None:
        new_entry["weekday_rules"] = inherited_rules
    periods_by_from[new_effective_from] = new_entry

    sorted_froms = sorted(periods_by_from.keys())
    history: List[Dict[str, Any]] = []
    for idx, eff_from in enumerate(sorted_froms):
        entry = dict(periods_by_from[eff_from])
        if idx + 1 < len(sorted_froms):
            next_from = sorted_froms[idx + 1]
            entry["effective_to"] = _prev_day_iso(next_from) if _is_iso_date(next_from) else None
        else:
            entry["effective_to"] = None
        history.append(entry)

    # Pick the period active today (or earliest if all are future-dated) for top-level fields.
    ref_date = today_str or new_effective_from
    active = _find_history_period_for_date(history, ref_date) or history[0]

    result: Dict[str, Any] = {
        "shift_id": active["shift_id"],
        "shift_name": active.get("shift_name") or active["shift_id"],
        "effective_from": active["effective_from"],
        "history": history,
    }
    if "weekday_rules" in active:
        result["weekday_rules"] = active["weekday_rules"]
    return result


def remove_shift_history_period(
    existing_assign: Optional[Dict[str, Any]],
    effective_from: str,
    today_str: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """
    Remove a single period by its effective_from date, recompute effective_to boundaries,
    and return the updated top-level snapshot. Returns None if fewer than 2 periods exist
    or the target period is not found.
    """
    if not isinstance(existing_assign, dict):
        return None
    raw_history = existing_assign.get("history")
    if not isinstance(raw_history, list) or len(raw_history) <= 1:
        return None

    remaining = [
        dict(item)
        for item in raw_history
        if isinstance(item, dict) and str(item.get("effective_from") or "").strip() != effective_from
    ]
    if len(remaining) == len(raw_history) or not remaining:
        return None

    remaining.sort(key=lambda p: str(p.get("effective_from") or ""))
    history: List[Dict[str, Any]] = []
    for idx, entry in enumerate(remaining):
        if idx + 1 < len(remaining):
            next_from = str(remaining[idx + 1].get("effective_from") or "").strip()
            entry["effective_to"] = _prev_day_iso(next_from) if _is_iso_date(next_from) else None
        else:
            entry["effective_to"] = None
        history.append(entry)

    ref_date = today_str or history[-1]["effective_from"]
    active = _find_history_period_for_date(history, ref_date) or history[0]
    result: Dict[str, Any] = {
        "shift_id": active["shift_id"],
        "shift_name": active.get("shift_name") or active["shift_id"],
        "effective_from": active["effective_from"],
        "history": history,
    }
    if "weekday_rules" in active:
        result["weekday_rules"] = active["weekday_rules"]
    return result


def resolve_shift_assignment_for_date(
    assignment: Optional[Dict[str, Any]],
    date_str: str,
) -> Dict[str, Any]:
    """
    Resolve shift_id + auto_wfh for a calendar date.
    Priority: date override → active period weekday rule → active period shift_id.
    When date_str precedes the earliest effective_from, shift_id is None so callers
    fall back to the shift stamped on historical attendance records.
    """
    if not assignment:
        return {"shift_id": None, "auto_wfh": False}

    history = assignment.get("history")
    shift_id: Optional[str] = None
    weekday_rules: Any = None

    if isinstance(history, list) and history:
        period = _find_history_period_for_date(history, date_str)
        if period:
            shift_id = period.get("shift_id")
            weekday_rules = period.get("weekday_rules")
    else:
        eff_from = str(assignment.get("effective_from") or "").strip()
        if not (_is_iso_date(eff_from) and _is_iso_date(date_str) and date_str < eff_from):
            shift_id = assignment.get("shift_id")
            weekday_rules = assignment.get("weekday_rules")

    auto_wfh = False
    if weekday_rules:
        rule = _rule_from_weekday_map(weekday_rules, weekday_key_for_date(date_str))
        if rule.get("shift_id"):
            shift_id = rule.get("shift_id")
        if "auto_wfh" in rule:
            auto_wfh = bool(rule.get("auto_wfh"))

    for override in assignment.get("date_overrides") or []:
        if not isinstance(override, dict):
            continue
        if str(override.get("date") or "") != date_str:
            continue
        if override.get("shift_id"):
            shift_id = override.get("shift_id")
        if override.get("auto_wfh") is not None:
            auto_wfh = bool(override.get("auto_wfh"))
        break

    return {"shift_id": shift_id, "auto_wfh": bool(auto_wfh)}
