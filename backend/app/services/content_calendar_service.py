"""
Service layer for Content Calendar module.
Handles MongoDB operations, stage updates, filtering, search, and Excel seeding.
"""
import os
import io
import re
import uuid
import hashlib
import secrets
import logging
import asyncio
import shutil
import tempfile
import subprocess
from pathlib import Path
from datetime import datetime, timezone, timedelta
from typing import Optional, List, Dict, Any, Tuple
from pydantic import ValidationError
from fastapi import UploadFile, HTTPException, status, Request
from fastapi.responses import Response
from pymongo import UpdateOne, IndexModel, ASCENDING
from pymongo.errors import BulkWriteError, DuplicateKeyError, PyMongoError

from app.schemas.content_calendar import (
    ContentCalendarItemCreate,
    ContentCalendarItemUpdate,
    BatchUpdateItem,
    BulkImportResponse,
    clamp_text,
    clean_http_link,
    CONTENT_TYPE_OPTIONS,
    CREATIVE_CATEGORY_OPTIONS,
    CAMPAIGN_TYPE_OPTIONS,
    CREATIVE_TYPE_OPTIONS,
    CONTENT_PILLAR_OPTIONS,
    OFFER_OPTIONS,
    CTA_OPTIONS,
    APPROVAL_STATUS_OPTIONS,
    SETUP_STATUS_OPTIONS,
    DESIGN_OWNER_OPTIONS,
    PIPELINE_STAGES,
    DEFAULT_STAGE,
)
from app.services.content_calendar_workflow import (
    WorkflowError,
    CLIENT_REVIEW_STAGES,
    CONTENT_STAGES,
    CREATIVE_STAGES,
    SOCIAL_STAGES,
    can_edit_item,
    can_delete_item,
    can_view_item,
    is_admin,
    is_client,
    is_performance,
    is_content_actor,
    is_content_lead,
    is_creative_actor,
    is_creative_lead,
    is_social_actor,
    is_ad_creative,
    normalize_stage,
    resolve_stage,
    resolve_transition,
    stage_owner,
    stage_scope_clause,
    visible_stages,
)
from app.core.uploads import (
    save_upload_bytes,
    delete_upload,
    sanitize_svg,
    _guess_media_type,
)


from app.services.company_members import company_member_user, company_member_users
from app.config import settings

logger = logging.getLogger(__name__)

COLLECTION_NAME = "content_calendar_items"
BULK_UPDATE_JOBS = "content_calendar_bulk_jobs"

BULK_UPDATE_FIELDS = {
    "client_name",
    "campaign_type",
    "creative_type",
    "content_type",
    "creative_category",
    "posting_type",
    "content_pillar",
    "content_concept",
    "offer",
    "production_direction",
    "primary_text",
    "headlines_hooks",
    "content_on_creative",
    "cta",
    "captions_hashtags",
    "design_due",
    "draft_preview_link",
    "final_asset_link",
    "setup_status",
    "notes",
    "publish_date",
    "channels",
    "stage",
}
BULK_CLEARABLE_FIELDS = {
    "production_direction",
    "primary_text",
    "headlines_hooks",
    "content_on_creative",
    "captions_hashtags",
    "design_due",
    "draft_preview_link",
    "final_asset_link",
    "notes",
    "publish_date",
    "channels",
}
BULK_SNAPSHOT_EXTRAS = (
    "serial",
    "workspace_id",
    "design_owner",
    "posting_type",
    "notes_author",
    "notes_updated_at",
    "approval_status",
    "submitted_from",
    "assignee_id",
    "assignee_name",
)
_indexes_ready = False
_index_lock = asyncio.Lock()
_ffmpeg_lock = asyncio.Semaphore(1)
_thumb_hydrate_lock = asyncio.Semaphore(1)
_UPLOAD_CHUNK = 1024 * 1024


async def ensure_indexes(db) -> None:
    """Index the fields the list, search, and serial lookup actually filter on."""
    global _indexes_ready
    if _indexes_ready or db is None:
        return
    async with _index_lock:
        if _indexes_ready:
            return
        try:
            coll = db[COLLECTION_NAME]
            from app.core.index_migration import ensure_company_unique_index

            raw_coll = getattr(coll, "_coll", coll)
            await ensure_company_unique_index(
                raw_coll,
                ["idx_cc_id"],
                [[("id", 1)]],
                [("company_id", 1), ("id", 1)],
                "uniq_company_cc_id",
            )
            await ensure_company_unique_index(
                raw_coll,
                ["idx_cc_serial"],
                [[("serial", 1)]],
                [("company_id", 1), ("serial", 1)],
                "uniq_company_cc_serial",
            )
            models = [
                IndexModel([("share_token", ASCENDING)], name="idx_cc_share_token", sparse=True),
                IndexModel([("stage", ASCENDING), ("serial", ASCENDING)], name="idx_cc_stage_serial"),
                IndexModel([("client_name", ASCENDING)], name="idx_cc_client"),
                IndexModel([("workspace_id", ASCENDING)], name="idx_cc_workspace"),
                IndexModel([("publish_date", ASCENDING)], name="idx_cc_publish"),
                IndexModel([("client_name", ASCENDING), ("stage", ASCENDING)], name="idx_cc_client_stage"),
            ]
            await coll.create_indexes(models)

            if not getattr(settings, "MULTI_TENANT_ENABLED", False):
                await backfill_share_tokens(db)
        except Exception as exc:
            logger.warning("Content calendar index setup skipped: %s", exc)
        finally:
            # Run at most once per process, even after a failure (e.g. duplicate keys),
            # so list requests never keep re-running index builds.
            _indexes_ready = True


async def backfill_share_tokens(db) -> int:
    """Backfill persistent share_tokens for existing calendar items missing them."""
    if db is None:
        return 0
    try:
        coll = db[COLLECTION_NAME]
        missing_cursor = coll.find(
            {"$or": [{"share_token": None}, {"share_token": {"$exists": False}}, {"share_token": ""}]},
            {"_id": 1, "id": 1}
        )
        backfill_ops = []
        async for mdoc in missing_cursor:
            backfill_ops.append(
                UpdateOne(
                    {"_id": mdoc["_id"]},
                    {"$set": {"share_token": f"cc_tok_{uuid.uuid4().hex}"}}
                )
            )
        if backfill_ops:
            await coll.bulk_write(backfill_ops, ordered=False)
            logger.info("Backfilled persistent share_tokens for %d items", len(backfill_ops))
            return len(backfill_ops)
    except Exception as backfill_exc:
        logger.warning("Could not backfill share_tokens: %s", backfill_exc)
    return 0


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _is_generic_drive_icon(url: Optional[str]) -> bool:
    """Detects whether a URL is a generic 16px Google Drive file-type icon rather than a real thumbnail."""
    if not url or not isinstance(url, str):
        return False
    u = url.lower().strip()
    return (
        "ssl.gstatic.com/docs/doclist/images" in u
        or "gstatic.com/docs/doclist/images" in u
        or "drive-thirdparty.googleusercontent.com" in u
        or "/icon_10_" in u
        or "/icon_11_" in u
    )


def _present_doc(doc: Dict[str, Any]) -> Dict[str, Any]:
    doc_id = doc.get("id") or str(doc.get("_id", ""))
    doc["id"] = doc_id
    if "_id" in doc:
        del doc["_id"]
    if not doc.get("client_name"):
        doc["client_name"] = "Apex Transfers LLC"
    doc["stage"] = normalize_stage(doc.get("stage"))
    if doc.get("submitted_from"):
        doc["submitted_from"] = normalize_stage(doc.get("submitted_from"))
    if "attachments" not in doc or not isinstance(doc["attachments"], list):
        doc["attachments"] = []
    else:
        for att in doc["attachments"]:
            t_url = att.get("thumbnail_url")
            if t_url and _is_generic_drive_icon(t_url):
                att["thumbnail_url"] = None
    cat = doc.get("creative_category") or doc.get("posting_type") or "Organic Creative"
    doc["creative_category"] = cat
    if not doc.get("content_type"):
        doc["content_type"] = "Scheduled"
    if not doc.get("design_owner"):
        doc["design_owner"] = stage_owner(doc["stage"], cat)
    if doc.get("notes") and not doc.get("notes_author"):
        doc["notes_author"] = doc.get("created_by_name") or "Team Member"
    return doc


def _viewer_stage_clause(viewer: Optional[Dict[str, Any]], stage: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """Mongo clause for the viewer's stage scope. Delegates to workflow.stage_scope_clause."""
    return stage_scope_clause(viewer, stage)


async def get_items(
    db,
    workspace_id: Optional[str] = None,
    client_name: Optional[str] = None,
    stage: Optional[str] = None,
    creative_type: Optional[str] = None,
    approval_status: Optional[str] = None,
    search: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    skip: int = 0,
    limit: int = 500,
    viewer: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Retrieves items with search, stage breakdown counts, and pagination."""
    if db is None:
        return {"items": [], "total": 0, "stages_count": {s: 0 for s in PIPELINE_STAGES}}

    if not _indexes_ready and db is not None:
        try:
            asyncio.create_task(ensure_indexes(db))
        except Exception as exc:
            logger.warning("Content calendar index setup skipped: %s", exc)

    query: Dict[str, Any] = {}
    if workspace_id:
        query["workspace_id"] = workspace_id

    if client_name:
        query["client_name"] = client_name

    if stage or viewer is not None:
        clause = _viewer_stage_clause(viewer, stage)
        if clause:
            query.update(clause)

    if creative_type:
        query["creative_type"] = creative_type

    if approval_status:
        query["approval_status"] = approval_status

    client_match_clauses = None
    if viewer and str(viewer.get("role") or "").lower() == "client":
        raw_ws = viewer.get("workspace_ids") or []
        if isinstance(raw_ws, str):
            raw_ws = [raw_ws]
        workspace_ids = [str(value).strip() for value in raw_ws if str(value).strip()]
        if viewer.get("workspace_id") and str(viewer.get("workspace_id")).strip() not in workspace_ids:
            workspace_ids.append(str(viewer.get("workspace_id")).strip())
        if workspace_id and workspace_id not in workspace_ids:
            query["workspace_id"] = "__none__"
        else:
            ws_names: List[str] = []
            if workspace_ids and db is not None:
                try:
                    ws_docs = await db["workspaces"].find(
                        {"id": {"$in": workspace_ids}},
                        {"id": 1, "name": 1}
                    ).to_list(len(workspace_ids) + 5)
                    for w in ws_docs:
                        wn = str(w.get("name") or "").strip()
                        if wn and wn not in ws_names:
                            ws_names.append(wn)
                except Exception as exc:
                    logger.warning("Error fetching client workspace names: %s", exc)
            v_name = str(viewer.get("full_name") or viewer.get("name") or "").strip()
            if v_name and v_name not in ws_names:
                ws_names.append(v_name)

            ownership_ors: List[Dict[str, Any]] = [{"workspace_id": {"$in": workspace_ids or ["__none__"]}}]
            for nm in ws_names:
                escaped = re.escape(nm)
                ownership_ors.append({"client_name": {"$regex": f"^{escaped}$", "$options": "i"}})
                clean_corp = re.sub(r"\b(llc|inc|corp|ltd|co|pvt)\b", "", nm, flags=re.I).strip()
                if clean_corp and clean_corp.lower() != nm.lower():
                    clean_esc = re.escape(clean_corp)
                    ownership_ors.append({"client_name": {"$regex": f"^{clean_esc}", "$options": "i"}})
            client_match_clauses = ownership_ors

    if start_date and end_date:
        query["publish_date"] = {"$gte": start_date, "$lte": end_date}
    elif start_date:
        query["publish_date"] = {"$gte": start_date}
    elif end_date:
        query["publish_date"] = {"$lte": end_date}

    if search and search.strip():
        q = re.escape(search.strip())
        search_or = [
            {"serial": {"$regex": q, "$options": "i"}},
            {"client_name": {"$regex": q, "$options": "i"}},
            {"content_concept": {"$regex": q, "$options": "i"}},
            {"primary_text": {"$regex": q, "$options": "i"}},
            {"headlines_hooks": {"$regex": q, "$options": "i"}},
            {"captions_hashtags": {"$regex": q, "$options": "i"}},
            {"content_pillar": {"$regex": q, "$options": "i"}},
            {"campaign_type": {"$regex": q, "$options": "i"}},
        ]
        if client_match_clauses:
            query["$and"] = [{"$or": client_match_clauses}, {"$or": search_or}]
        else:
            query["$or"] = search_or
    elif client_match_clauses:
        query["$or"] = client_match_clauses

    coll = db[COLLECTION_NAME]

    cursor = coll.find(query).sort("serial", 1).skip(skip).limit(limit)

    # Calculate stages counts (scoped to workspace/search if provided)
    base_count_query = {}
    if workspace_id:
        base_count_query["workspace_id"] = workspace_id
    if client_name:
        base_count_query["client_name"] = client_name
    if viewer is not None:
        clause = _viewer_stage_clause(viewer, None)
        if clause:
            base_count_query.update(clause)
    if workspace_id and client_match_clauses and workspace_id not in (workspace_ids or []):
        base_count_query["workspace_id"] = "__none__"

    if search and search.strip():
        q = re.escape(search.strip())
        count_search_or = [
            {"serial": {"$regex": q, "$options": "i"}},
            {"client_name": {"$regex": q, "$options": "i"}},
            {"content_concept": {"$regex": q, "$options": "i"}},
            {"primary_text": {"$regex": q, "$options": "i"}},
        ]
        if client_match_clauses:
            base_count_query["$and"] = [{"$or": client_match_clauses}, {"$or": count_search_or}]
        else:
            base_count_query["$or"] = count_search_or
    elif client_match_clauses:
        base_count_query["$or"] = client_match_clauses

    pipeline = [
        {"$match": base_count_query},
        {"$group": {"_id": "$stage", "count": {"$sum": 1}}},
    ]

    async def _fetch_items():
        raw = await cursor.to_list(length=limit)
        missing_uids = [
            doc["created_by"]
            for doc in raw
            if doc.get("created_by") and not doc.get("created_by_name")
        ]
        if missing_uids and db is not None:
            try:
                user_docs = await company_member_users(
                    {"$or": [{"id": {"$in": missing_uids}}, {"_id": {"$in": missing_uids}}]},
                    db=db,
                    include_needs_setup=True,
                    include_inactive=True,
                    projection={"id": 1, "_id": 1, "full_name": 1, "name": 1},
                    limit=len(missing_uids),
                )
                u_map = {}
                for u in user_docs:
                    uid = str(u.get("id") or u.get("_id") or "")
                    uname = str(u.get("full_name") or u.get("name") or "")
                    if uid and uname:
                        u_map[uid] = uname
                for doc in raw:
                    if doc.get("created_by") in u_map and not doc.get("created_by_name"):
                        doc["created_by_name"] = u_map[doc["created_by"]]
            except Exception:
                pass

        if db is not None and raw:
            workspaces = await _load_active_workspaces(db)
            if workspaces:
                backfill_ops = []
                for doc in raw:
                    cname = doc.get("client_name")
                    if not cname:
                        continue
                    resolved = _match_workspace_id_for_client(cname, workspaces)
                    if resolved and doc.get("workspace_id") != resolved:
                        doc["workspace_id"] = resolved
                        doc_id = doc.get("id") or str(doc.get("_id", ""))
                        if doc_id:
                            backfill_ops.append(
                                UpdateOne(
                                    {"id": doc_id},
                                    {"$set": {"workspace_id": resolved}},
                                )
                            )
                if backfill_ops:
                    asyncio.create_task(coll.bulk_write(backfill_ops, ordered=False))
        return [_present_doc(doc) for doc in raw]

    async def _fetch_counts():
        allowed = visible_stages(viewer) if viewer is not None else None
        count_keys = PIPELINE_STAGES if allowed is None else allowed
        res = {s: 0 for s in count_keys}
        async for agg in coll.aggregate(pipeline):
            st = normalize_stage(agg.get("_id"))
            if st in res:
                res[st] += agg.get("count", 0)
        return res

    async def _fetch_total():
        return await coll.count_documents(query)

    items, stages_count, total = await asyncio.gather(
        _fetch_items(),
        _fetch_counts(),
        _fetch_total(),
    )

    return {"items": items, "total": total, "stages_count": stages_count}


async def get_item_by_id(db, item_id: str, viewer: Optional[Dict[str, Any]] = None) -> Optional[Dict[str, Any]]:
    """Fetches a single item by id or serial."""
    if db is None:
        return None
    coll = db[COLLECTION_NAME]
    doc = await coll.find_one({"$or": [{"id": item_id}, {"serial": item_id}]})
    if not doc:
        return None
    if doc.get("created_by") and not doc.get("created_by_name"):
        try:
            u = await company_member_user(doc["created_by"], db=db)
            if u:
                doc["created_by_name"] = str(u.get("full_name") or u.get("name") or "")
        except Exception:
            pass
    presented = _present_doc(doc)
    if viewer is not None and not can_view_item(viewer, presented):
        return None

    return presented


def get_client_abbreviation(client_name: Optional[str]) -> str:
    """Derives a concise 2-3 letter uppercase abbreviation from client name."""
    if not client_name:
        return "AT"
    clean = re.sub(r"[^a-zA-Z0-9\s]", "", str(client_name)).strip()
    words = [w for w in clean.split() if w]
    if not words:
        return "AT"
    legal_suffixes = {
        "llc", "inc", "corp", "corporation", "ltd", "limited", "co", "company",
        "pvt", "private", "plc",
    }
    stop_words = {"and", "the", "of", "for", "in", "to", "a", "an"}
    filtered = [w for w in words if w.lower() not in legal_suffixes]
    if not filtered:
        filtered = words
    meaningful = [w for w in filtered if w.lower() not in stop_words]
    target = meaningful if meaningful else filtered
    if len(target) >= 2:
        return "".join(w[0].upper() for w in target[:3])
    else:
        w = target[0].upper()
        if len(w) <= 3:
            return w
        consonants = [c for c in w[1:] if c not in "AEIOU"]
        if consonants:
            return (w[0] + "".join(consonants))[:3]
        return w[:3]


def format_client_serial(raw_serial: Optional[str], client_name: Optional[str], fallback_num: int = 1) -> str:
    """
    Ensures a serial conforms to 'C' + <ClientAbbr> + '-' + 3-digit number (e.g. CAT-001).
    Normalizes legacy serials like AC-001, AC-097, raw numbers, or existing C*-xxx.
    """
    abbr = get_client_abbreviation(client_name)
    prefix = f"C{abbr}"
    if not raw_serial or not str(raw_serial).strip() or str(raw_serial).upper() == "AUTO":
        return f"{prefix}-{fallback_num:03d}"

    s = str(raw_serial).strip()
    if re.match(rf"^{prefix}-\d{{3,}}$", s, re.IGNORECASE):
        return s.upper()

    nums = re.findall(r"(\d+)", s)
    if nums:
        num = int(nums[-1])
        return f"{prefix}-{num:03d}"

    return f"{prefix}-{fallback_num:03d}"


async def _scan_max_serial(coll, prefix: str) -> int:
    """Read-only scan of the highest numeric suffix for a given serial prefix."""
    if coll is None:
        return 0
    pattern = rf"^{prefix}-(\d+)$"
    max_num = 0
    try:
        cursor = coll.find({"serial": {"$regex": pattern, "$options": "i"}}, {"serial": 1})
        if hasattr(cursor, "__aiter__"):
            async for doc in cursor:
                s = doc.get("serial", "")
                m = re.search(r"-(\d+)$", s)
                if m:
                    try:
                        num = int(m.group(1))
                        if num > max_num:
                            max_num = num
                    except ValueError:
                        pass
        elif hasattr(cursor, "__iter__"):
            for doc in cursor:
                s = doc.get("serial", "")
                m = re.search(r"-(\d+)$", s)
                if m:
                    try:
                        num = int(m.group(1))
                        if num > max_num:
                            max_num = num
                    except ValueError:
                        pass
    except Exception:
        pass
    return max_num


async def peek_next_serial(db, client_name: Optional[str] = None) -> str:
    """
    Read-only inspection of the next sequential serial ID for a client.
    Returns counter seq+1 (or max existing serial+1 for that company if no counter).
    Never writes to counters or collections.
    """
    abbr = get_client_abbreviation(client_name)
    prefix = f"C{abbr}"

    if db is None:
        return f"{prefix}-001"

    counter_coll = None
    if isinstance(db, dict):
        counter_coll = db.get("content_calendar_counters")
    else:
        try:
            counter_coll = db["content_calendar_counters"]
        except Exception:
            counter_coll = None

    if counter_coll is not None and hasattr(counter_coll, "find_one"):
        try:
            from app.core.tenant import company_singleton_id
            counter_id = company_singleton_id(f"serial_{abbr.upper()}")
            counter_doc = await counter_coll.find_one({"_id": counter_id})
            if counter_doc is not None and "seq" in counter_doc:
                seq = int(counter_doc.get("seq", 0))
                return f"{prefix}-{(seq + 1):03d}"
        except Exception:
            pass

    # No counter doc yet: scan max existing serial without writing
    coll = db[COLLECTION_NAME] if not isinstance(db, dict) else db.get(COLLECTION_NAME)
    max_num = await _scan_max_serial(coll, prefix)
    return f"{prefix}-{(max_num + 1):03d}"


async def reserve_next_serial(db, client_name: Optional[str] = None) -> str:
    """
    Atomically allocates and increments the next sequential serial ID for a client.
    Keeps company_singleton_id per-company ids and first-time seeding from max existing serial.
    """
    abbr = get_client_abbreviation(client_name)
    prefix = f"C{abbr}"

    if db is None:
        return f"{prefix}-001"

    counter_coll = None
    if isinstance(db, dict):
        counter_coll = db.get("content_calendar_counters")
    else:
        try:
            counter_coll = db["content_calendar_counters"]
        except Exception:
            counter_coll = None

    if counter_coll is not None and hasattr(counter_coll, "find_one_and_update"):
        try:
            from app.core.tenant import company_singleton_id
            counter_id = company_singleton_id(f"serial_{abbr.upper()}")
            counter_doc = await counter_coll.find_one({"_id": counter_id})

            if counter_doc is None:
                coll = db[COLLECTION_NAME] if not isinstance(db, dict) else db.get(COLLECTION_NAME)
                max_num = await _scan_max_serial(coll, prefix)
                try:
                    await counter_coll.update_one(
                        {"_id": counter_id},
                        {"$setOnInsert": {"seq": max_num}},
                        upsert=True,
                    )
                except Exception:
                    pass

            res = await counter_coll.find_one_and_update(
                {"_id": counter_id},
                {"$inc": {"seq": 1}},
                upsert=True,
                return_document=True,
            )
            next_num = res.get("seq", 1) if res else 1
            return f"{prefix}-{next_num:03d}"
        except Exception:
            pass

    # Fallback to direct collection max scan if counter collection unavailable (e.g. in test mocks)
    coll = db[COLLECTION_NAME] if not isinstance(db, dict) else db.get(COLLECTION_NAME)
    max_num = await _scan_max_serial(coll, prefix)
    next_num = max_num + 1
    return f"{prefix}-{next_num:03d}"


get_next_serial = reserve_next_serial

async def create_item(
    db,
    payload: ContentCalendarItemCreate,
    user_id: Optional[str] = None,
    user_name: Optional[str] = None,
) -> Dict[str, Any]:
    """Creates a new content calendar record with auto-generated serial if missing."""
    coll = db[COLLECTION_NAME]
    now = _now_iso()
    item_id = f"cc_{uuid.uuid4().hex[:12]}"

    doc = payload.model_dump()
    doc["stage"] = DEFAULT_STAGE
    doc["design_owner"] = stage_owner(DEFAULT_STAGE)
    if not doc.get("approval_status") or doc.get("approval_status") == "Review Content":
        doc["approval_status"] = "Content Draft"
    if doc.get("notes"):
        doc["notes_author"] = user_name or "Team Member"
        doc["notes_updated_at"] = now
    doc["submitted_from"] = None
    doc["assignee_id"] = None
    doc["assignee_name"] = None
    doc["revision_note"] = None
    client_name = doc.get("client_name")
    raw_serial = doc.get("serial")
    peeked = await peek_next_serial(db, client_name)

    is_manual = False
    if raw_serial and str(raw_serial).strip() and str(raw_serial).strip().upper() != "AUTO":
        formatted_serial = format_client_serial(raw_serial, client_name)
        if formatted_serial != peeked:
            is_manual = True
            doc["serial"] = formatted_serial

    doc["share_token"] = secrets.token_urlsafe(24)
    doc["id"] = item_id
    doc["created_by"] = user_id
    doc["created_by_name"] = user_name
    doc["created_at"] = now
    doc["updated_at"] = now

    resolved_ws = await _resolve_workspace_id_for_client(db, doc.get("client_name"))
    if resolved_ws:
        doc["workspace_id"] = resolved_ws

    for k, v in doc.items():
        if isinstance(v, str):
            doc[k] = sanitize_spreadsheet_string(v)

    max_retries = 3
    for attempt in range(max_retries):
        doc.pop("_id", None)
        if not is_manual:
            doc["serial"] = await reserve_next_serial(db, client_name)
        try:
            await coll.insert_one(doc)
            break
        except Exception as exc:
            is_dup = (
                isinstance(exc, DuplicateKeyError)
                or "duplicate key" in str(exc).lower()
                or "e11000" in str(exc).lower()
            )
            if is_dup and not is_manual and attempt < max_retries - 1:
                continue
            if is_dup and is_manual:
                # A typed serial that another item already uses: tell the user,
                # don't 500 (followup §8).
                from fastapi import HTTPException
                raise HTTPException(status_code=409, detail=f"Serial {doc.get('serial')} is already used by another item. Pick another serial or leave it blank.")
            raise

    doc["id"] = item_id
    if "_id" in doc:
        del doc["_id"]
    if doc.get("assignee_id"):
        try:
            await notify_content_calendar_event(
                db,
                item=doc,
                action="assign",
                actor={"id": user_id, "full_name": user_name, "role": "team_member"},
                assignee_id=doc.get("assignee_id"),
                assignee_name=doc.get("assignee_name"),
            )
        except Exception:
            pass
    return doc



def _match_workspace_id_for_client(
    client_name: Optional[str],
    workspaces: List[Dict[str, Any]],
) -> Optional[str]:
    """Match a client name to an active workspace id (exact, suffix-stripped, or keywords)."""
    if not client_name or not workspaces:
        return None
    c_clean = str(client_name).strip().lower()
    if not c_clean:
        return None
    for w in workspaces:
        w_name = str(w.get("name") or "").strip().lower()
        if w_name == c_clean:
            return w.get("id")
    clean_c_corp = re.sub(r"\b(llc|inc|corp|ltd|co|pvt)\b", "", c_clean).strip()
    if clean_c_corp:
        for w in workspaces:
            w_name = str(w.get("name") or "").strip().lower()
            clean_w_corp = re.sub(r"\b(llc|inc|corp|ltd|co|pvt)\b", "", w_name).strip()
            if clean_w_corp and clean_w_corp == clean_c_corp:
                return w.get("id")
    words = [w for w in re.split(r"\W+", c_clean) if len(w) > 2]
    if len(words) >= 2:
        for w in workspaces:
            w_name = str(w.get("name") or "").strip().lower()
            if all(re.search(rf"\b{re.escape(word)}\b", w_name) for word in words):
                return w.get("id")
    return None


async def _load_active_workspaces(db) -> List[Dict[str, Any]]:
    if db is None:
        return []
    try:
        return await db["workspaces"].find(
            {"status": {"$ne": "inactive"}},
            {"id": 1, "name": 1, "_id": 0},
        ).to_list(200)
    except Exception as exc:
        logger.warning("Error loading workspaces for client match: %s", exc)
        return []


async def _resolve_workspace_id_for_client(db, client_name: Optional[str]) -> Optional[str]:
    """Finds matching active workspace id for a client name using exact, substring, or keyword matching."""
    if db is None or not client_name:
        return None
    workspaces = await _load_active_workspaces(db)
    return _match_workspace_id_for_client(client_name, workspaces)


async def update_item(
    db,
    item_id: str,
    payload: ContentCalendarItemUpdate,
    viewer: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
    """Updates an existing content calendar item. Auto-reassigns serial if client changes."""
    coll = db[COLLECTION_NAME]
    update_data = {k: v for k, v in payload.model_dump(exclude_unset=True).items() if v is not None}
    for locked in ("stage", "submitted_from", "assignee_id", "assignee_name", "revision_note"):
        update_data.pop(locked, None)
    if not update_data:
        return await get_item_by_id(db, item_id, viewer=viewer)

    current_doc = await coll.find_one({"$or": [{"id": item_id}, {"serial": item_id}]})
    if not current_doc:
        return None
    if viewer is not None and not can_view_item(viewer, _present_doc(dict(current_doc))):
        return None
    if viewer is not None and not can_edit_item(viewer, _present_doc(dict(current_doc))):
        raise WorkflowError("You cannot edit this campaign at its current stage.")

    if "client_name" in update_data:
        current_client = current_doc.get("client_name")
        new_client = update_data["client_name"]
        if new_client and new_client != current_client:
            provided_serial = payload.serial
            old_serial = current_doc.get("serial")
            target_prefix = f"C{get_client_abbreviation(new_client)}-"
            peeked = await peek_next_serial(db, new_client)
            if (
                not provided_serial
                or provided_serial.upper() == "AUTO"
                or provided_serial == old_serial
                or not provided_serial.startswith(target_prefix)
                or provided_serial == peeked
            ):
                new_serial = await reserve_next_serial(db, new_client)
                update_data["serial"] = new_serial
            else:
                update_data["serial"] = format_client_serial(provided_serial, new_client)

    # Auto-link or synchronize workspace_id with matching active workspace for the client
    target_client = update_data.get("client_name") or current_doc.get("client_name")
    if target_client:
        resolved_ws = await _resolve_workspace_id_for_client(db, target_client)
        if resolved_ws:
            update_data["workspace_id"] = resolved_ws

    effective_stage = update_data.get("stage") or current_doc.get("stage")
    effective_category = (
        update_data.get("creative_category")
        or update_data.get("posting_type")
        or current_doc.get("creative_category")
        or current_doc.get("posting_type")
    )
    if "stage" in update_data:
        update_data["design_owner"] = stage_owner(update_data["stage"], effective_category)
    elif "creative_category" in update_data or "posting_type" in update_data:
        from app.services.content_calendar_workflow import SOCIAL_STAGES
        if effective_stage in SOCIAL_STAGES:
            update_data["design_owner"] = stage_owner(effective_stage, effective_category)

    if current_doc.get("google_drive_folder_id") and any(
        key in update_data for key in ("client_name", "serial", "content_concept", "workspace_id")
    ):
        from app.services import google_drive_service as gdrive
        if gdrive.configured():
            try:
                renamed = dict(current_doc)
                renamed.update(update_data)
                parent = await gdrive.ensure_client_folder(
                    db, renamed.get("client_name"), renamed.get("workspace_id")
                )
                await gdrive.relocate_item_folder(
                    current_doc["google_drive_folder_id"],
                    parent,
                    gdrive.item_folder_name(renamed),
                )
            except Exception as exc:
                logger.warning("Could not move Google Drive folder for %s: %s", item_id, exc)

    if "notes" in update_data and update_data["notes"] != current_doc.get("notes"):
        u_name = None
        if viewer:
            u_name = viewer.get("full_name") or viewer.get("name") or viewer.get("email")
        update_data["notes_author"] = u_name or current_doc.get("notes_author") or "Team Member"
        update_data["notes_updated_at"] = _now_iso()

    update_data["updated_at"] = _now_iso()

    serial_was_reserved = bool(
        "client_name" in update_data
        and "serial" in update_data
        and update_data.get("client_name") != current_doc.get("client_name")
    )
    new_client = update_data.get("client_name")
    max_retries = 3 if serial_was_reserved else 1
    result = None
    for attempt in range(max_retries):
        if attempt > 0 and serial_was_reserved and new_client:
            new_serial = await reserve_next_serial(db, new_client)
            update_data["serial"] = new_serial
        try:
            result = await coll.find_one_and_update(
                {"$or": [{"id": item_id}, {"serial": item_id}]},
                {"$set": update_data},
                return_document=True,
            )
            break
        except Exception as exc:
            is_dup = (
                isinstance(exc, DuplicateKeyError)
                or "duplicate key" in str(exc).lower()
                or "e11000" in str(exc).lower()
            )
            if is_dup and serial_was_reserved and attempt < max_retries - 1:
                continue
            raise
    if result:
        presented_res = _present_doc(result)
        try:
            if "notes" in update_data and update_data["notes"] != current_doc.get("notes"):
                await notify_content_calendar_event(
                    db,
                    item=presented_res,
                    action="comment",
                    actor=viewer,
                    note=update_data["notes"],
                    old_item=_present_doc(dict(current_doc)),
                )
            if "assignee_id" in update_data and update_data["assignee_id"] != current_doc.get("assignee_id"):
                await notify_content_calendar_event(
                    db,
                    item=presented_res,
                    action="assign",
                    actor=viewer,
                    assignee_id=update_data["assignee_id"],
                    assignee_name=update_data.get("assignee_name"),
                    old_item=_present_doc(dict(current_doc)),
                )
        except Exception as err:
            logger.warning("Notification on update failed: %s", err)
        return presented_res
    return None


async def transition_item(
    db,
    item_id: str,
    viewer: Dict[str, Any],
    action: str,
    note: Optional[str] = None,
    assignee_id: Optional[str] = None,
    assignee_name: Optional[str] = None,
    target_stage: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """Applies one legal stage action for the current user."""
    from app.services.content_calendar_workflow import resolve_transition

    if db is None:
        return None
    coll = db[COLLECTION_NAME]
    current = await coll.find_one({"$or": [{"id": item_id}, {"serial": item_id}]})
    if not current:
        return None

    # Auto-link workspace_id if missing or mismatched so client approval stages aren't blocked
    if current.get("client_name"):
        resolved_ws = await _resolve_workspace_id_for_client(db, current.get("client_name"))
        if resolved_ws and current.get("workspace_id") != resolved_ws:
            current["workspace_id"] = resolved_ws
            await coll.update_one({"$or": [{"id": item_id}, {"serial": item_id}]}, {"$set": {"workspace_id": resolved_ws}})

    presented = _present_doc(dict(current))
    if not can_view_item(viewer, presented):
        return None
    updates = resolve_transition(
        viewer,
        presented,
        action,
        note=note,
        assignee_id=assignee_id,
        assignee_name=assignee_name,
        target_stage=target_stage,
    )
    updates["updated_at"] = _now_iso()
    result = await coll.find_one_and_update(
        {"$or": [{"id": item_id}, {"serial": item_id}]},
        {"$set": updates},
        return_document=True,
    )
    if result:
        presented_res = _present_doc(result)
        async def _bg_cc_notif():
            try:
                await notify_content_calendar_event(
                    db,
                    item=presented_res,
                    action=action,
                    actor=viewer,
                    note=note,
                    assignee_id=assignee_id,
                    assignee_name=assignee_name,
                    old_item=presented,
                )
            except Exception as notif_err:
                logger.warning("Content calendar transition notification failed: %s", notif_err)
        try:
            asyncio.create_task(_bg_cc_notif())
        except Exception:
            pass
        return presented_res
    return None


async def list_creative_assignees(db) -> List[Dict[str, str]]:
    """Creative team leads and members a creative lead can assign."""
    if db is None:
        return []
    people: List[Dict[str, str]] = []
    for doc in await company_member_users(
        {"is_active": {"$ne": False}},
        db=db,
        projection={"_id": 0, "hashed_password": 0},
    ):
        if not is_creative_actor(doc):
            continue
        people.append({
            "id": str(doc.get("id") or doc.get("_id") or ""),
            "name": str(doc.get("full_name") or doc.get("name") or "Team member"),
        })
    people.sort(key=lambda person: person["name"].lower())
    return people


async def list_content_assignees(db) -> List[Dict[str, str]]:
    """Content team leads and members a content lead can assign."""
    if db is None:
        return []
    people: List[Dict[str, str]] = []
    for doc in await company_member_users(
        {"is_active": {"$ne": False}},
        db=db,
        projection={"_id": 0, "hashed_password": 0},
    ):
        if not is_content_actor(doc):
            continue
        people.append({
            "id": str(doc.get("id") or doc.get("_id") or ""),
            "name": str(doc.get("full_name") or doc.get("name") or "Team member"),
        })
    people.sort(key=lambda person: person["name"].lower())
    return people


async def delete_item(db, item_id: str, viewer: Optional[Dict[str, Any]] = None) -> bool:
    """Deletes an item by id or serial, and purges any uploaded assets from storage."""
    coll = db[COLLECTION_NAME]
    current = await coll.find_one({"$or": [{"id": item_id}, {"serial": item_id}]})
    if not current:
        return False
    if viewer is not None:
        presented = _present_doc(dict(current))
        if not can_view_item(viewer, presented):
            return False
        if not can_delete_item(viewer, presented):
            raise WorkflowError("You do not have permission to delete this campaign.")

    # Clean up any uploaded creative assets
    attachments = current.get("attachments") or []
    for att in attachments:
        if not isinstance(att, dict):
            continue
        seen_urls = set()
        for file_url in (att.get("url"), att.get("thumbnail_url")):
            if not file_url or file_url in seen_urls:
                continue
            seen_urls.add(file_url)
            clean_url = file_url.lstrip("/").replace("api/uploads/", "").replace("uploads/", "")
            if not clean_url.startswith("content_calendar/"):
                continue
            try:
                await delete_upload(db, file_url)
            except Exception as exc:
                logger.warning("Error deleting upload %s on item delete: %s", file_url, exc)
    if current.get("google_drive_folder_id"):
        from app.services import google_drive_service as gdrive
        try:
            await gdrive.delete_file(current["google_drive_folder_id"])
        except Exception as exc:
            logger.warning("Error deleting Drive folder on item delete: %s", exc)

    res = await coll.delete_one({"$or": [{"id": item_id}, {"serial": item_id}]})
    return res.deleted_count > 0


async def bulk_delete_items(
    db,
    ids: List[str],
    viewer: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Deletes many campaigns. Each row still goes through can_delete_item."""
    deleted_ids: List[str] = []
    skipped: List[Dict[str, str]] = []
    seen: set[str] = set()
    for raw in ids:
        item_id = str(raw or "").strip()
        if not item_id or item_id in seen:
            continue
        seen.add(item_id)
        try:
            ok = await delete_item(db, item_id, viewer=viewer)
        except WorkflowError as exc:
            skipped.append({"id": item_id, "reason": str(exc)})
            continue
        if ok:
            deleted_ids.append(item_id)
        else:
            skipped.append({"id": item_id, "reason": "Campaign not found or not visible."})
    return {
        "deleted_count": len(deleted_ids),
        "deleted_ids": deleted_ids,
        "skipped": skipped,
    }


def _bulk_value_filled(value: Any) -> bool:
    if value is None:
        return False
    if isinstance(value, str) and not value.strip():
        return False
    if isinstance(value, list) and len(value) == 0:
        return False
    return True


def _merge_channels(existing: Any, incoming: Any) -> List[str]:
    seen: List[str] = []
    lowered = set()
    for raw in list(existing or []) + list(incoming or []):
        text = str(raw or "").strip()[:40]
        key = text.lower()
        if not text or key in lowered:
            continue
        lowered.add(key)
        seen.append(text)
        if len(seen) >= 12:
            break
    return seen


def _append_notes(existing: Any, incoming: Any) -> str:
    old = str(existing or "").rstrip()
    new = str(incoming or "").strip()
    if not new:
        return old
    if not old:
        return new
    return f"{old}\n\n{new}"


def _validate_bulk_update_payload(
    changes: Optional[Dict[str, Any]],
    clear_fields: Optional[List[str]],
) -> Tuple[Dict[str, Any], List[str], Optional[str]]:
    raw_changes = dict(changes or {})
    raw_clear = [str(f).strip() for f in (clear_fields or []) if str(f).strip()]
    unknown = (set(raw_changes) | set(raw_clear)) - BULK_UPDATE_FIELDS
    if unknown:
        raise ValueError(f"Cannot bulk-update: {', '.join(sorted(unknown))}")
    blocked_clear = set(raw_clear) - BULK_CLEARABLE_FIELDS
    if blocked_clear:
        raise ValueError(f"Cannot clear required fields: {', '.join(sorted(blocked_clear))}")
    if not raw_changes and not raw_clear:
        raise ValueError("Select at least one field to update or clear")
    overlap = set(raw_changes) & set(raw_clear)
    if overlap:
        raise ValueError(f"Cannot both set and clear: {', '.join(sorted(overlap))}")
    target_stage = raw_changes.pop("stage", None)
    resolved_stage = None
    if target_stage is not None:
        resolved_stage = resolve_stage(str(target_stage))
        if not resolved_stage:
            raise ValueError(f"Unknown stage '{target_stage}'")
    if raw_changes:
        try:
            validated = ContentCalendarItemUpdate.model_validate(raw_changes).model_dump(exclude_unset=True)
        except ValidationError as exc:
            raise ValueError(exc.errors()[0].get("msg") if exc.errors() else str(exc)) from exc
    else:
        validated = {}
    return validated, raw_clear, resolved_stage


async def _apply_client_serial_change(
    db,
    current_doc: Dict[str, Any],
    clean_set: Dict[str, Any],
) -> None:
    new_client = clean_set.get("client_name")
    if not new_client or new_client == current_doc.get("client_name"):
        return
    old_serial = current_doc.get("serial")
    provided_serial = clean_set.get("serial")
    target_prefix = f"C{get_client_abbreviation(new_client)}-"
    peeked = await peek_next_serial(db, new_client)
    if (
        not provided_serial
        or provided_serial == old_serial
        or not str(provided_serial).startswith(target_prefix)
        or provided_serial == peeked
    ):
        clean_set["serial"] = await reserve_next_serial(db, new_client)
    else:
        clean_set["serial"] = format_client_serial(provided_serial, new_client)


async def bulk_update_items(
    db,
    ids: List[str],
    changes: Optional[Dict[str, Any]] = None,
    clear_fields: Optional[List[str]] = None,
    merge_policy: str = "overwrite",
    notes_mode: str = "replace",
    channels_mode: str = "replace",
    viewer: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Applies opted-in fields to many campaigns. Admins only; each row still goes through can_edit_item."""
    if viewer is not None and not is_admin(viewer):
        raise WorkflowError("Only an administrator can bulk-update campaigns.")
    validated, clears, target_stage = _validate_bulk_update_payload(changes, clear_fields)
    merge_policy = (merge_policy or "overwrite").strip().lower()
    notes_mode = (notes_mode or "replace").strip().lower()
    channels_mode = (channels_mode or "replace").strip().lower()
    if merge_policy not in {"overwrite", "fill_blanks"}:
        raise ValueError("merge_policy must be overwrite or fill_blanks")
    if notes_mode not in {"replace", "append"}:
        raise ValueError("notes_mode must be replace or append")
    if channels_mode not in {"replace", "add"}:
        raise ValueError("channels_mode must be replace or add")
    field_keys = sorted(set(validated) | set(clears) | ({"stage"} if target_stage else set()))

    coll = db[COLLECTION_NAME]
    now = _now_iso()
    updated_ids: List[str] = []
    skipped: List[Dict[str, str]] = []
    snapshot: List[Dict[str, Any]] = []
    seen: set[str] = set()
    actor_name = None
    if viewer:
        actor_name = viewer.get("full_name") or viewer.get("name") or viewer.get("email")

    for raw in ids:
        item_id = str(raw or "").strip()
        if not item_id or item_id in seen:
            continue
        seen.add(item_id)
        current_doc = await coll.find_one({"$or": [{"id": item_id}, {"serial": item_id}]})
        if not current_doc:
            skipped.append({"id": item_id, "reason": "Campaign not found or not visible."})
            continue
        presented = _present_doc(dict(current_doc))
        if viewer is not None and not can_view_item(viewer, presented):
            skipped.append({"id": item_id, "reason": "Campaign not found or not visible."})
            continue
        if viewer is not None and not can_edit_item(viewer, presented):
            skipped.append({"id": item_id, "reason": "You cannot edit this campaign at its current stage."})
            continue

        clean_set: Dict[str, Any] = {}
        for key, value in validated.items():
            current_val = current_doc.get(key)
            if merge_policy == "fill_blanks" and _bulk_value_filled(current_val):
                continue
            if key == "notes" and notes_mode == "append":
                combined = _append_notes(current_val, value)
                if combined == (current_val or ""):
                    continue
                clean_set[key] = combined
                continue
            if key == "channels" and channels_mode == "add":
                merged = _merge_channels(current_val, value)
                if merged == list(current_val or []):
                    continue
                clean_set[key] = merged
                continue
            if key == "channels" and isinstance(value, list):
                clean_set[key] = _merge_channels([], value)
                continue
            if current_val == value:
                continue
            clean_set[key] = value

        for key in clears:
            current_val = current_doc.get(key)
            if merge_policy == "fill_blanks" and _bulk_value_filled(current_val):
                continue
            blank = [] if key == "channels" else None
            if current_val == blank or (current_val in (None, "") and blank is None):
                continue
            clean_set[key] = blank

        if "creative_category" in clean_set and "posting_type" not in clean_set:
            clean_set["posting_type"] = clean_set["creative_category"]
        if "posting_type" in clean_set and "creative_category" not in clean_set:
            clean_set["creative_category"] = clean_set["posting_type"]

        if "client_name" in clean_set:
            await _apply_client_serial_change(db, current_doc, clean_set)
            target_client = clean_set.get("client_name") or current_doc.get("client_name")
            if target_client:
                resolved_ws = await _resolve_workspace_id_for_client(db, target_client)
                if resolved_ws:
                    clean_set["workspace_id"] = resolved_ws

        effective_stage = current_doc.get("stage")
        effective_category = (
            clean_set.get("creative_category")
            or clean_set.get("posting_type")
            or current_doc.get("creative_category")
            or current_doc.get("posting_type")
        )
        if "creative_category" in clean_set or "posting_type" in clean_set:
            if effective_stage in SOCIAL_STAGES:
                clean_set["design_owner"] = stage_owner(effective_stage, effective_category)

        if "notes" in clean_set and clean_set["notes"] != current_doc.get("notes"):
            clean_set["notes_author"] = actor_name or current_doc.get("notes_author") or "Team Member"
            clean_set["notes_updated_at"] = now

        if target_stage and merge_policy != "fill_blanks":
            if normalize_stage(current_doc.get("stage")) != target_stage:
                presented_for_move = dict(presented)
                if "creative_category" in clean_set:
                    presented_for_move["creative_category"] = clean_set["creative_category"]
                if "posting_type" in clean_set:
                    presented_for_move["posting_type"] = clean_set["posting_type"]
                try:
                    stage_updates = resolve_transition(
                        viewer,
                        presented_for_move,
                        "admin_move",
                        target_stage=target_stage,
                    )
                    clean_set.update(stage_updates)
                except WorkflowError as exc:
                    if not clean_set:
                        skipped.append({"id": item_id, "reason": str(exc)})
                        continue

        if not clean_set:
            skipped.append({"id": item_id, "reason": "No fields needed changing on this row."})
            continue

        previous: Dict[str, Any] = {}
        for key in list(clean_set.keys()) + list(BULK_SNAPSHOT_EXTRAS):
            if key in previous:
                continue
            previous[key] = current_doc.get(key)

        clean_set["updated_at"] = now
        result = await coll.find_one_and_update(
            {"id": current_doc.get("id")},
            {"$set": clean_set},
            return_document=True,
        )
        if not result:
            skipped.append({"id": item_id, "reason": "Campaign could not be updated."})
            continue
        row_id = str(current_doc.get("id") or item_id)
        updated_ids.append(row_id)
        snapshot.append({"id": row_id, "serial": current_doc.get("serial"), "previous": previous})

    job_id = None
    can_revert = False
    if snapshot:
        job_id = f"cc_bulk_{uuid.uuid4().hex[:16]}"
        await db[BULK_UPDATE_JOBS].insert_one(
            {
                "id": job_id,
                "created_at": now,
                "created_by": (viewer or {}).get("id") or str((viewer or {}).get("_id") or ""),
                "status": "applied",
                "merge_policy": merge_policy,
                "notes_mode": notes_mode,
                "channels_mode": channels_mode,
                "fields": field_keys,
                "snapshot": snapshot,
                "updated_ids": updated_ids,
            }
        )
        can_revert = True

    return {
        "updated_count": len(updated_ids),
        "updated_ids": updated_ids,
        "skipped": skipped,
        "job_id": job_id,
        "can_revert": can_revert,
        "fields": field_keys,
        "restored_count": 0,
    }


async def revert_bulk_update(
    db,
    job_id: str,
    viewer: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Restores field values captured before a bulk update. Admins only."""
    if viewer is not None and not is_admin(viewer):
        raise WorkflowError("Only an administrator can revert a bulk update.")
    job_key = str(job_id or "").strip()
    if not job_key:
        raise ValueError("Missing bulk update job.")
    job = await db[BULK_UPDATE_JOBS].find_one({"id": job_key})
    if not job:
        raise ValueError("Bulk update job was not found.")
    if job.get("status") == "reverted":
        raise ValueError("This bulk update has already been reverted.")
    if job.get("status") != "applied" or not job.get("snapshot"):
        raise ValueError("This bulk update has nothing to restore.")
    owner = str(job.get("created_by") or "")
    viewer_id = str((viewer or {}).get("id") or (viewer or {}).get("_id") or "")
    if viewer is not None and owner and viewer_id and owner != viewer_id and not is_admin(viewer):
        raise WorkflowError("Only the person who ran this update (or an admin) can revert it.")

    coll = db[COLLECTION_NAME]
    now = _now_iso()
    restored_ids: List[str] = []
    skipped: List[Dict[str, str]] = []

    for row in job.get("snapshot") or []:
        item_id = str(row.get("id") or "").strip()
        previous = dict(row.get("previous") or {})
        if not item_id or not previous:
            continue
        current_doc = await coll.find_one({"$or": [{"id": item_id}, {"serial": item_id}]})
        if not current_doc and row.get("serial"):
            current_doc = await coll.find_one({"serial": row.get("serial")})
        if not current_doc:
            skipped.append({"id": item_id, "reason": "Campaign not found or not visible."})
            continue
        presented = _present_doc(dict(current_doc))
        if viewer is not None and not can_view_item(viewer, presented):
            skipped.append({"id": item_id, "reason": "Campaign not found or not visible."})
            continue
        if viewer is not None and not can_edit_item(viewer, presented):
            skipped.append({"id": item_id, "reason": "You cannot edit this campaign at its current stage."})
            continue
        previous["updated_at"] = now
        result = await coll.find_one_and_update(
            {"id": current_doc.get("id")},
            {"$set": previous},
            return_document=True,
        )
        if result:
            restored_ids.append(str(current_doc.get("id") or item_id))
        else:
            skipped.append({"id": item_id, "reason": "Campaign could not be restored."})

    await db[BULK_UPDATE_JOBS].update_one(
        {"id": job_key},
        {"$set": {"status": "reverted", "reverted_at": now, "restored_ids": restored_ids}},
    )
    return {
        "updated_count": len(restored_ids),
        "updated_ids": restored_ids,
        "skipped": skipped,
        "job_id": job_key,
        "can_revert": False,
        "fields": list(job.get("fields") or []),
        "restored_count": len(restored_ids),
    }


ALLOWED_ASSET_EXTENSIONS = {
    # Images
    ".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg",
    # Videos
    ".mp4", ".mov", ".webm", ".m4v",
    # Documents
    ".pdf", ".docx", ".doc", ".txt", ".md",
}
MAX_IMAGE_DOC_SIZE = 50 * 1024 * 1024   # 50MB
MAX_VIDEO_SIZE = 100 * 1024 * 1024      # 100MB


def can_manage_assets(viewer: Optional[Dict[str, Any]], item: Dict[str, Any]) -> bool:
    """Determines whether viewer has upload/delete/reorder permissions for creative assets."""
    if viewer is None:
        return True
    if not can_view_item(viewer, item):
        return False
    if is_performance(viewer) or is_client(viewer):
        return False
    if is_admin(viewer):
        return True
    stage = normalize_stage(item.get("stage"))
    if stage in ("Content", "Content Revision", "Internal Review"):
        return is_content_actor(viewer)
    if stage in ("Creative Production", "Creative Internal Review", "Creative Revision"):
        return is_creative_lead(viewer) or is_creative_actor(viewer)
    if stage in ("Ready to Post", "Posted"):
        return is_social_actor(viewer) or is_creative_lead(viewer) or is_creative_actor(viewer)
    return False


def _ffmpeg_bin() -> Optional[str]:
    found = shutil.which("ffmpeg")
    if found:
        return found
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return None


async def fetch_remote_image_bytes(url: str) -> Optional[bytes]:
    """Downloads a Drive/HTTP thumbnail so we can store a stable JPEG for previews."""
    clean = str(url or "").strip()
    if not clean.startswith("http"):
        return None
    try:
        import httpx

        async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
            response = await client.get(clean)
        if response.status_code != 200 or len(response.content) < 32:
            return None
        ctype = (response.headers.get("content-type") or "").lower()
        body = response.content
        if "image/" in ctype or body[:3] == b"\xff\xd8" or body[:8] == b"\x89PNG\r\n\x1a\n":
            return body
    except Exception as exc:
        logger.warning("Could not fetch remote thumbnail: %s", exc)
    return None


async def _store_video_still(
    db,
    presented: Dict[str, Any],
    asset_id: str,
    still: bytes,
    use_drive: bool,
    drive_folder_id: Optional[str],
    user_id: Optional[str],
) -> Tuple[Optional[str], Optional[str]]:
    from app.core.uploads import save_upload_bytes
    from app.services import google_drive_service as gdrive

    if not still:
        return None, None
    if use_drive and drive_folder_id and gdrive.configured():
        uploaded = await gdrive.upload_bytes(
            drive_folder_id, f"{asset_id}_thumb.jpg", still, "image/jpeg"
        )
        drive_thumb_id = uploaded.get("id")
        return gdrive.public_path(drive_thumb_id, f"{asset_id}_thumb.jpg"), drive_thumb_id
    thumb_key = f"content_calendar/{presented['id']}/{asset_id}_thumb.jpg"
    url = await save_upload_bytes(
        db,
        relative_key=thumb_key,
        content=still,
        original_name=f"{asset_id}_thumb.jpg",
        content_type="image/jpeg",
        extra_metadata={
            "workspace_id": presented.get("workspace_id"),
            "uploaded_by": user_id,
            "item_id": presented["id"],
        },
    )
    return url, None


def _probe_video_meta(path: str) -> Tuple[Optional[int], Optional[int], Optional[float]]:
    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        return None, None, None
    try:
        res = subprocess.run(
            [
                ffprobe, "-v", "error", "-select_streams", "v:0",
                "-show_entries", "stream=width,height,duration",
                "-of", "default=noprint_wrappers=1:nokey=0",
                path,
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=10,
            text=True,
        )
        if res.returncode != 0:
            return None, None, None
        width = height = duration = None
        for line in (res.stdout or "").splitlines():
            if "=" not in line:
                continue
            key, val = line.split("=", 1)
            if key == "width":
                width = int(val) if val.isdigit() else None
            elif key == "height":
                height = int(val) if val.isdigit() else None
            elif key == "duration":
                try:
                    duration = round(float(val), 2)
                except (TypeError, ValueError):
                    duration = None
        return width, height, duration
    except Exception:
        return None, None, None


def process_video_upload(input_path: str, ext: str) -> Tuple[str, Optional[bytes], Optional[int], Optional[int], Optional[float]]:
    """
    Faststart-optimizes MP4/MOV on disk and extracts one JPEG still.
    Returns (output_path, thumbnail_bytes, width, height, duration_seconds).
    Caller owns input_path and any returned output_path that differs from it.
    """
    ffmpeg_bin = _ffmpeg_bin()
    temp_out = None
    temp_thumb = None
    output_path = input_path

    try:
        file_size = os.path.getsize(input_path) if os.path.exists(input_path) else 0
        skip_faststart = file_size > MAX_VIDEO_SIZE

        if ffmpeg_bin and ext in (".mp4", ".mov", ".m4v") and not skip_faststart:
            out_ext = ".mp4"
            with tempfile.NamedTemporaryFile(suffix=out_ext, delete=False) as f_out:
                temp_out = f_out.name
            try:
                cmd_faststart = [
                    ffmpeg_bin, "-y", "-i", input_path,
                    "-c", "copy", "-movflags", "+faststart",
                    temp_out,
                ]
                res = subprocess.run(cmd_faststart, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=20)
                if res.returncode == 0 and os.path.exists(temp_out) and os.path.getsize(temp_out) > 0:
                    output_path = temp_out
                else:
                    os.unlink(temp_out)
                    temp_out = None
            except Exception as e:
                logger.warning("ffmpeg faststart optimization skipped: %s", e)
                if temp_out and os.path.exists(temp_out) and temp_out != output_path:
                    try:
                        os.unlink(temp_out)
                    except Exception:
                        pass
                    temp_out = None

        thumb_bytes = None
        if ffmpeg_bin:
            with tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as f_thumb:
                temp_thumb = f_thumb.name
            try:
                cmd_thumb = [
                    ffmpeg_bin, "-y", "-ss", "1", "-i", output_path,
                    "-frames:v", "1", "-vf", "scale=640:-2",
                    temp_thumb,
                ]
                res = subprocess.run(cmd_thumb, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=10)
                if res.returncode == 0 and os.path.exists(temp_thumb) and os.path.getsize(temp_thumb) > 0:
                    with open(temp_thumb, "rb") as f_t:
                        thumb_bytes = f_t.read()
            except Exception as e:
                logger.warning("ffmpeg thumbnail skipped: %s", e)

        width, height, duration = _probe_video_meta(output_path)
        return output_path, thumb_bytes, width, height, duration

    except Exception as exc:
        logger.warning("Video processing failed: %s", exc)
        if temp_out and os.path.exists(temp_out):
            try:
                os.unlink(temp_out)
            except Exception:
                pass
            temp_out = None
        return input_path, None, None, None, None
    finally:
        if temp_thumb and os.path.exists(temp_thumb):
            try:
                os.unlink(temp_thumb)
            except Exception:
                pass
        if temp_out and temp_out != output_path and os.path.exists(temp_out):
            try:
                os.unlink(temp_out)
            except Exception:
                pass


def _video_needs_still(att: Dict[str, Any]) -> bool:
    if not isinstance(att, dict) or att.get("kind") != "video":
        return False
    if att.get("thumbnail_url"):
        return False
    if att.get("thumbnail_failed_at"):
        return False
    return True


async def _copy_upload_to_temp(file: UploadFile, max_size: int, suffix: str) -> Tuple[str, int]:
    """Stream an upload to disk in 1 MB chunks and abort as soon as it exceeds max_size."""
    fd, path = tempfile.mkstemp(suffix=suffix)
    total = 0
    try:
        with os.fdopen(fd, "wb") as out:
            while True:
                chunk = await file.read(_UPLOAD_CHUNK)
                if not chunk:
                    break
                total += len(chunk)
                if total > max_size:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail=f"File '{file.filename}' exceeds {max_size // (1024 * 1024)}MB size limit.",
                    )
                out.write(chunk)
        return path, total
    except Exception:
        try:
            os.close(fd)
        except Exception:
            pass
        try:
            if os.path.exists(path):
                os.unlink(path)
        except Exception:
            pass
        raise


async def _hydrate_missing_video_thumbs(db, presented: Dict[str, Any]) -> Dict[str, Any]:
    """Persists a still for one item. Never download or transcode Drive video bytes."""
    attachments = presented.get("attachments") or []
    if not any(_video_needs_still(a) for a in attachments if isinstance(a, dict)):
        return presented

    from app.services import google_drive_service as gdrive
    from app.core.uploads import uploads_root, normalize_upload_key

    use_drive = gdrive.configured()
    drive_folder_id = None
    changed = False
    updated: List[Dict[str, Any]] = []

    for att in attachments:
        if not isinstance(att, dict):
            updated.append(att)
            continue
        a_copy = dict(att)
        if not _video_needs_still(a_copy):
            updated.append(a_copy)
            continue

        still = None
        width = height = duration = None
        gfid = a_copy.get("google_drive_file_id")
        try:
            if gfid and use_drive:
                meta = await gdrive.fetch_file_metadata(gfid)
                thumb = meta.get("thumbnailLink") if meta else None
                if thumb and not _is_generic_drive_icon(thumb):
                    still = await fetch_remote_image_bytes(thumb)
            else:
                v_url = a_copy.get("url") or ""
                rel = normalize_upload_key(v_url)
                disk_path = uploads_root() / rel
                if disk_path.is_file():
                    ext = disk_path.suffix.lower() or ".mp4"
                    async with _ffmpeg_lock:
                        _out, still, width, height, duration = await asyncio.to_thread(
                            process_video_upload, str(disk_path), ext
                        )
        except Exception as exc:
            logger.warning("Video still capture failed for %s: %s", a_copy.get("id"), exc)

        if still:
            if use_drive and drive_folder_id is None:
                try:
                    drive_folder_id = await gdrive.ensure_item_folder(db, presented)
                except Exception:
                    drive_folder_id = None
            url, thumb_id = await _store_video_still(
                db,
                presented,
                str(a_copy.get("id") or uuid.uuid4().hex[:10]),
                still,
                use_drive,
                drive_folder_id,
                None,
            )
            if url:
                a_copy["thumbnail_url"] = url
                a_copy.pop("thumbnail_failed_at", None)
                if thumb_id:
                    a_copy["google_drive_thumb_file_id"] = thumb_id
                if width:
                    a_copy["width"] = width
                if height:
                    a_copy["height"] = height
                if duration:
                    a_copy["duration_seconds"] = duration
                changed = True
            else:
                a_copy["thumbnail_failed_at"] = _now_iso()
                changed = True
        else:
            a_copy["thumbnail_failed_at"] = _now_iso()
            changed = True
        updated.append(a_copy)

    if changed:
        presented["attachments"] = updated
        try:
            await db[COLLECTION_NAME].update_one(
                {"id": presented["id"]},
                {"$set": {"attachments": updated, "updated_at": _now_iso()}},
            )
        except Exception as exc:
            logger.warning("Could not persist video thumbnails for %s: %s", presented.get("id"), exc)
    return presented


async def attach_assets(
    db,
    item_id: str,
    files: List[UploadFile],
    role: str = "primary",
    viewer: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Uploads, optimizes, and associates creative assets with a content item."""
    if db is None:
        raise HTTPException(status_code=503, detail="Database unavailable")
    coll = db[COLLECTION_NAME]
    doc = await coll.find_one({"$or": [{"id": item_id}, {"serial": item_id}]})
    if not doc:
        raise HTTPException(status_code=404, detail="Content calendar item not found")

    presented = _present_doc(dict(doc))
    if not can_manage_assets(viewer, presented):
        raise HTTPException(status_code=403, detail="You do not have permission to upload assets for this item.")

    existing_attachments = presented.get("attachments") or []
    current_count = len(existing_attachments)
    new_assets: List[Dict[str, Any]] = []

    user_id = viewer.get("id") or str(viewer.get("_id", "")) if viewer else None
    user_name = viewer.get("full_name") or viewer.get("name") or viewer.get("email") if viewer else None

    from app.core.uploads import save_upload_from_path
    from app.services import google_drive_service as gdrive
    use_drive = gdrive.configured()
    drive_folder_id = None
    if use_drive:
        drive_folder_id = await gdrive.ensure_item_folder(db, presented)

    extra_meta = {
        "workspace_id": presented.get("workspace_id"),
        "uploaded_by": user_id,
        "item_id": presented["id"],
    }

    for index, file in enumerate(files):
        filename = (file.filename or "upload").strip()
        ext = Path(filename).suffix.lower()
        if ext not in ALLOWED_ASSET_EXTENSIONS:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Unsupported file type '{ext}'. Allowed: {', '.join(sorted(ALLOWED_ASSET_EXTENSIONS))}",
            )

        kind = "image" if ext in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg") else (
            "video" if ext in (".mp4", ".mov", ".webm", ".m4v") else "document"
        )
        max_size = MAX_VIDEO_SIZE if kind == "video" else MAX_IMAGE_DOC_SIZE
        temp_path = None
        processed_path = None
        content: Optional[bytes] = None
        try:
            temp_path, size_bytes = await _copy_upload_to_temp(file, max_size, ext or ".bin")

            width, height, duration_seconds = None, None, None
            thumbnail_bytes = None
            thumbnail_failed_at = None

            if kind == "video":
                async with _ffmpeg_lock:
                    processed_path, thumbnail_bytes, width, height, duration_seconds = await asyncio.to_thread(
                        process_video_upload, temp_path, ext
                    )
                size_bytes = os.path.getsize(processed_path)
            elif ext == ".svg":
                raw = Path(temp_path).read_bytes()
                content = sanitize_svg(raw)
                Path(temp_path).write_bytes(content)
                size_bytes = len(content)
            elif kind == "image":
                try:
                    from PIL import Image
                    with Image.open(temp_path) as img:
                        width, height = img.size
                except Exception:
                    pass

            upload_path = processed_path or temp_path
            content_type = file.content_type or _guess_media_type(filename)
            asset_id = f"ast_{uuid.uuid4().hex[:10]}"
            safe_fname = re.sub(r"[^a-zA-Z0-9._-]", "_", filename)
            relative_key = f"content_calendar/{presented['id']}/{asset_id}_{safe_fname}"
            drive_file_id = None
            drive_url = None
            drive_thumb_id = None

            if use_drive:
                uploaded = await gdrive.upload_path(drive_folder_id, safe_fname, upload_path, content_type)
                drive_file_id = uploaded.get("id")
                drive_url = uploaded.get("webViewLink")
                stored_url = gdrive.public_path(drive_file_id, safe_fname)
            else:
                stored_url = await save_upload_from_path(
                    db,
                    relative_key=relative_key,
                    path=upload_path,
                    original_name=filename,
                    content_type=content_type,
                    extra_metadata=extra_meta,
                )

            thumbnail_url = stored_url if kind == "image" else None
            if kind == "video" and thumbnail_bytes:
                thumbnail_url, drive_thumb_id = await _store_video_still(
                    db,
                    presented,
                    asset_id,
                    thumbnail_bytes,
                    use_drive,
                    drive_folder_id,
                    user_id,
                )
            if kind == "video" and not thumbnail_url:
                thumbnail_failed_at = _now_iso()

            item_role = role
            if len(files) > 1 and role in ("primary", "carousel_slide"):
                item_role = "carousel_slide"

            new_assets.append({
                "id": asset_id,
                "url": stored_url,
                "filename": filename,
                "size_bytes": size_bytes,
                "content_type": content_type,
                "kind": kind,
                "role": item_role,
                "order": current_count + index,
                "uploaded_at": _now_iso(),
                "uploaded_by": user_name or user_id,
                "width": width,
                "height": height,
                "duration_seconds": duration_seconds,
                "thumbnail_url": thumbnail_url,
                "thumbnail_failed_at": thumbnail_failed_at,
                "google_drive_file_id": drive_file_id,
                "google_drive_url": drive_url,
                "google_drive_thumb_file_id": drive_thumb_id,
            })
        finally:
            for p in {temp_path, processed_path}:
                if p and os.path.exists(p):
                    try:
                        os.unlink(p)
                    except Exception:
                        pass

    now_str = _now_iso()
    await coll.update_one(
        {"id": presented["id"]},
        {
            "$push": {"attachments": {"$each": new_assets}},
            "$set": {"updated_at": now_str},
        },
    )

    updated_doc = await coll.find_one({"id": presented["id"]})
    return _present_doc(dict(updated_doc))


async def attach_drive_assets(
    db,
    item_id: str,
    files: List[Any],
    default_role: str = "primary",
    viewer: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Attaches files picked from Google Drive (or uploaded via Google Picker) to a content calendar item."""
    if db is None:
        raise HTTPException(status_code=503, detail="Database unavailable")
    coll = db[COLLECTION_NAME]
    doc = await coll.find_one({"$or": [{"id": item_id}, {"serial": item_id}]})
    if not doc:
        raise HTTPException(status_code=404, detail="Content calendar item not found")

    presented = _present_doc(dict(doc))
    if not can_manage_assets(viewer, presented):
        raise HTTPException(status_code=403, detail="You do not have permission to attach assets for this item.")

    existing_attachments = presented.get("attachments") or []
    current_count = len(existing_attachments)
    new_assets: List[Dict[str, Any]] = []

    user_id = viewer.get("id") or str(viewer.get("_id", "")) if viewer else None
    user_name = viewer.get("full_name") or viewer.get("name") or viewer.get("email") if viewer else None

    from app.services import google_drive_service as gdrive
    dest_folder_id = None
    if gdrive.configured():
        try:
            dest_folder_id = await gdrive.ensure_item_folder(db, presented)
        except Exception as exc:
            logger.warning("Could not ensure item folder for drive assets: %s", exc)

    for index, raw_file in enumerate(files):
        f = raw_file.model_dump() if hasattr(raw_file, "model_dump") else dict(raw_file)
        drive_file_id = f.get("id")
        if not drive_file_id:
            continue

        filename = (f.get("name") or f.get("filename") or "drive_file").strip()
        safe_fname = re.sub(r"[^a-zA-Z0-9._-]", "_", filename) or "drive_file"
        mime_type = f.get("mime_type") or f.get("mimeType")
        size_bytes = f.get("size_bytes") or f.get("size") or 0
        drive_url = f.get("url") or f.get("webViewLink")
        thumbnail_url = f.get("thumbnail_url") or f.get("thumbnailLink")
        if thumbnail_url and _is_generic_drive_icon(thumbnail_url):
            thumbnail_url = None
        role = f.get("role") or default_role

        if gdrive.configured():
            company_root = None
            try:
                company_root = await gdrive._ensure_root(db)
            except Exception:
                company_root = dest_folder_id
            meta = await gdrive.ingest_picked_file(
                drive_file_id,
                dest_folder_id,
                actor=viewer,
                company_root_folder_id=company_root,
            )
            if meta:
                drive_file_id = str(meta.get("id") or drive_file_id)
                filename = meta.get("name") or filename
                safe_fname = re.sub(r"[^a-zA-Z0-9._-]", "_", filename) or safe_fname
                mime_type = meta.get("mimeType") or mime_type
                size_bytes = int(meta.get("size") or size_bytes or 0)
                drive_url = meta.get("webViewLink") or drive_url
                thumb = meta.get("thumbnailLink")
                if thumb and not _is_generic_drive_icon(thumb):
                    thumbnail_url = thumb

        ext = Path(filename).suffix.lower()
        if (mime_type and mime_type.startswith("image/")) or ext in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"):
            kind = "image"
        elif (mime_type and mime_type.startswith("video/")) or ext in (".mp4", ".mov", ".webm", ".m4v"):
            kind = "video"
        elif (mime_type and "google-apps" in mime_type) or ext in (".pdf", ".docx", ".doc", ".txt", ".md", ".xlsx", ".csv"):
            kind = "document"
        else:
            kind = "document"

        stored_url = gdrive.public_path(drive_file_id, safe_fname)
        asset_id = f"ast_{uuid.uuid4().hex[:10]}"
        drive_thumb_id = None
        width = height = duration_seconds = None

        thumbnail_failed_at = None
        if kind == "video":
            still = None
            if thumbnail_url and not _is_generic_drive_icon(thumbnail_url):
                still = await fetch_remote_image_bytes(thumbnail_url)
            if still:
                thumbnail_url, drive_thumb_id = await _store_video_still(
                    db, presented, asset_id, still, bool(dest_folder_id), dest_folder_id, user_id
                )
            if thumbnail_url and _is_generic_drive_icon(thumbnail_url):
                thumbnail_url = None
            if not thumbnail_url:
                thumbnail_failed_at = _now_iso()

        item_role = role
        if len(files) > 1 and role in ("primary", "carousel_slide"):
            item_role = "carousel_slide"

        new_assets.append({
            "id": asset_id,
            "url": stored_url,
            "filename": filename,
            "size_bytes": size_bytes,
            "content_type": mime_type or _guess_media_type(filename),
            "kind": kind,
            "role": item_role,
            "order": current_count + index,
            "uploaded_at": _now_iso(),
            "uploaded_by": user_name or user_id,
            "width": width,
            "height": height,
            "duration_seconds": duration_seconds,
            "thumbnail_url": thumbnail_url or (stored_url if kind == "image" else None),
            "thumbnail_failed_at": thumbnail_failed_at,
            "google_drive_file_id": drive_file_id,
            "google_drive_url": drive_url,
            "google_drive_thumb_file_id": drive_thumb_id,
        })

    if not new_assets:
        return presented

    now_str = _now_iso()
    await coll.update_one(
        {"id": presented["id"]},
        {
            "$push": {"attachments": {"$each": new_assets}},
            "$set": {"updated_at": now_str},
        },
    )
    updated_doc = await coll.find_one({"id": presented["id"]})
    return _present_doc(dict(updated_doc))


async def attach_link(
    db,
    item_id: str,
    url: str,
    title: str,
    role: str = "primary",
    viewer: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Adds an external deliverable link (Figma, Canva, Drive, Loom, etc.) as a tracked asset."""
    if db is None:
        raise HTTPException(status_code=503, detail="Database unavailable")
    coll = db[COLLECTION_NAME]
    doc = await coll.find_one({"$or": [{"id": item_id}, {"serial": item_id}]})
    if not doc:
        raise HTTPException(status_code=404, detail="Content calendar item not found")

    presented = _present_doc(dict(doc))
    if not can_manage_assets(viewer, presented):
        raise HTTPException(status_code=403, detail="You do not have permission to manage assets for this item.")

    clean_url = clean_http_link(url)
    if not clean_url:
        raise HTTPException(status_code=400, detail="A valid web URL (http:// or https://) is required.")

    user_id = viewer.get("id") or str(viewer.get("_id", "")) if viewer else None
    user_name = viewer.get("full_name") or viewer.get("name") or viewer.get("email") if viewer else None
    existing_attachments = presented.get("attachments") or []

    asset_id = f"ast_{uuid.uuid4().hex[:10]}"
    display_title = title.strip() or clean_url

    new_asset = {
        "id": asset_id,
        "url": clean_url,
        "filename": display_title,
        "size_bytes": 0,
        "content_type": "text/uri-list",
        "kind": "link",
        "role": role,
        "order": len(existing_attachments),
        "uploaded_at": _now_iso(),
        "uploaded_by": user_name or user_id,
        "width": None,
        "height": None,
        "duration_seconds": None,
        "thumbnail_url": None,
    }

    now_str = _now_iso()
    await coll.update_one(
        {"id": presented["id"]},
        {
            "$push": {"attachments": new_asset},
            "$set": {"updated_at": now_str},
        },
    )

    updated_doc = await coll.find_one({"id": presented["id"]})
    return _present_doc(dict(updated_doc))


async def hydrate_missing_video_thumbs_job(
    db,
    item_id: Optional[str] = None,
    limit: int = 1,
) -> Dict[str, Any]:
    """Admin/one-off still capture. Processes one item at a time and never retries failures."""
    if db is None:
        return {"processed": 0, "item_ids": []}
    limit = max(1, min(int(limit or 1), 20))
    coll = db[COLLECTION_NAME]
    processed_ids: List[str] = []
    async with _thumb_hydrate_lock:
        if item_id:
            doc = await coll.find_one({"$or": [{"id": item_id}, {"serial": item_id}]})
            docs = [doc] if doc else []
        else:
            cursor = coll.find({"attachments.kind": "video"}).limit(200)
            docs = []
            async for doc in cursor:
                attachments = doc.get("attachments") or []
                if any(_video_needs_still(a) for a in attachments if isinstance(a, dict)):
                    docs.append(doc)
                if len(docs) >= limit:
                    break
        for doc in docs[:limit]:
            presented = _present_doc(dict(doc))
            try:
                await _hydrate_missing_video_thumbs(db, presented)
                processed_ids.append(presented.get("id") or "")
            except Exception as exc:
                logger.warning("Admin video thumb hydrate failed for %s: %s", presented.get("id"), exc)
    return {"processed": len(processed_ids), "item_ids": [i for i in processed_ids if i]}


async def backfill_missing_video_thumbnails(db) -> int:
    """One-off script helper: hydrate a single pending item."""
    result = await hydrate_missing_video_thumbs_job(db, limit=1)
    return int(result.get("processed") or 0)



async def delete_asset(
    db,
    item_id: str,
    asset_id: str,
    viewer: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Deletes an asset by ID from an item and removes the file from storage."""
    if db is None:
        raise HTTPException(status_code=503, detail="Database unavailable")
    coll = db[COLLECTION_NAME]
    doc = await coll.find_one({"$or": [{"id": item_id}, {"serial": item_id}]})
    if not doc:
        raise HTTPException(status_code=404, detail="Content calendar item not found")

    presented = _present_doc(dict(doc))
    if not can_manage_assets(viewer, presented):
        raise HTTPException(status_code=403, detail="You do not have permission to delete assets for this item.")

    attachments = presented.get("attachments") or []
    target_asset = next((a for a in attachments if a.get("id") == asset_id), None)
    if not target_asset:
        raise HTTPException(status_code=404, detail="Asset not found")

    # Clean up storage
    seen_urls = set()
    for file_url in (target_asset.get("url"), target_asset.get("thumbnail_url")):
        if not file_url or file_url in seen_urls:
            continue
        seen_urls.add(file_url)
        try:
            await delete_upload(db, file_url)
        except Exception as exc:
            logger.warning("Error deleting upload for %s: %s", file_url, exc)

    # Filter out and re-index order
    remaining = [a for a in attachments if a.get("id") != asset_id]
    for idx, a in enumerate(remaining):
        a["order"] = idx

    now_str = _now_iso()
    await coll.update_one(
        {"id": presented["id"]},
        {
            "$set": {
                "attachments": remaining,
                "updated_at": now_str,
            }
        },
    )

    updated_doc = await coll.find_one({"id": presented["id"]})
    return _present_doc(dict(updated_doc))


async def reorder_assets(
    db,
    item_id: str,
    asset_ids: List[str],
    viewer: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Reorders the attachments list according to asset_ids order."""
    if db is None:
        raise HTTPException(status_code=503, detail="Database unavailable")
    coll = db[COLLECTION_NAME]
    doc = await coll.find_one({"$or": [{"id": item_id}, {"serial": item_id}]})
    if not doc:
        raise HTTPException(status_code=404, detail="Content calendar item not found")

    presented = _present_doc(dict(doc))
    if not can_manage_assets(viewer, presented):
        raise HTTPException(status_code=403, detail="You do not have permission to reorder assets for this item.")

    attachments = presented.get("attachments") or []
    asset_map = {a.get("id"): a for a in attachments if a.get("id")}

    reordered: List[Dict[str, Any]] = []
    seen = set()
    for aid in asset_ids:
        if aid in asset_map and aid not in seen:
            item_asset = asset_map[aid]
            item_asset["order"] = len(reordered)
            reordered.append(item_asset)
            seen.add(aid)

    # Append any remaining assets not included in asset_ids
    for a in attachments:
        aid = a.get("id")
        if aid and aid not in seen:
            a["order"] = len(reordered)
            reordered.append(a)
            seen.add(aid)

    now_str = _now_iso()
    await coll.update_one(
        {"id": presented["id"]},
        {
            "$set": {
                "attachments": reordered,
                "updated_at": now_str,
            }
        },
    )

    updated_doc = await coll.find_one({"id": presented["id"]})
    return _present_doc(dict(updated_doc))




POSTER_MAX_BYTES = 8 * 1024 * 1024


def _normalize_poster_image(raw: bytes) -> bytes:
    """Any uploaded image (or a frame captured in the browser) -> a JPEG of at most 1600px."""
    from io import BytesIO
    from PIL import Image

    if not raw:
        raise HTTPException(status_code=400, detail="Empty image.")
    if len(raw) > POSTER_MAX_BYTES:
        raise HTTPException(status_code=413, detail="Thumbnail image must be under 8 MB.")
    try:
        img = Image.open(BytesIO(raw))
        img.load()
    except Exception:
        raise HTTPException(status_code=400, detail="That file is not an image we can read.")
    img = img.convert("RGB")
    img.thumbnail((1600, 1600))
    out = BytesIO()
    img.save(out, format="JPEG", quality=85, optimize=True)
    return out.getvalue()


async def set_asset_poster(
    db,
    item_id: str,
    asset_id: str,
    image_bytes: bytes,
    viewer: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Sets the thumbnail (poster) of a video asset. Optional: videos keep their automatic still otherwise.

    Each new poster gets a new file name (poster_version), so browser/CDN caches and link
    previews pick it up straight away.
    """
    if db is None:
        raise HTTPException(status_code=503, detail="Database unavailable")
    coll = db[COLLECTION_NAME]
    doc = await coll.find_one({"$or": [{"id": item_id}, {"serial": item_id}]})
    if not doc:
        raise HTTPException(status_code=404, detail="Content calendar item not found")
    presented = _present_doc(dict(doc))
    if not can_manage_assets(viewer, presented):
        raise HTTPException(status_code=403, detail="You do not have permission to change this item's assets.")

    target = next((a for a in presented.get("attachments") or [] if str(a.get("id")) == str(asset_id)), None)
    if not target:
        raise HTTPException(status_code=404, detail="Asset not found")
    if target.get("kind") != "video":
        raise HTTPException(status_code=400, detail="Only videos have a custom thumbnail.")

    jpeg = _normalize_poster_image(image_bytes)
    version = int(target.get("poster_version") or 0) + 1

    from app.core.uploads import save_upload_bytes
    from app.services import google_drive_service as gdrive

    name = f"{asset_id}_poster_v{version}.jpg"
    drive_thumb_id = None
    if gdrive.configured():
        folder = await gdrive.ensure_item_folder(db, presented)
        uploaded = await gdrive.upload_bytes(folder, name, jpeg, "image/jpeg")
        drive_thumb_id = uploaded.get("id")
        url = gdrive.public_path(drive_thumb_id, name)
    else:
        user_id = (viewer or {}).get("id") or str((viewer or {}).get("_id", "")) or None
        url = await save_upload_bytes(
            db,
            relative_key=f"content_calendar/{presented['id']}/{name}",
            content=jpeg,
            original_name=name,
            content_type="image/jpeg",
            extra_metadata={
                "workspace_id": presented.get("workspace_id"),
                "uploaded_by": user_id,
                "item_id": presented["id"],
            },
        )

    now = _now_iso()
    await coll.update_one(
        {"id": presented["id"], "attachments.id": target.get("id")},
        {
            "$set": {
                "attachments.$.thumbnail_url": url,
                "attachments.$.google_drive_thumb_file_id": drive_thumb_id,
                "attachments.$.poster_version": version,
                "attachments.$.poster_set_at": now,
                "attachments.$.thumbnail_failed_at": None,
                "updated_at": now,
            }
        },
    )
    updated = await coll.find_one({"id": presented["id"]})
    return _present_doc(dict(updated))

SETTINGS_COLLECTION = "content_calendar_settings"


def get_constants() -> Dict[str, Any]:
    """Returns dropdown options and pipeline stages."""
    return {
        "campaign_types": list(CAMPAIGN_TYPE_OPTIONS),
        "creative_types": list(CREATIVE_TYPE_OPTIONS),
        "content_types": list(CONTENT_TYPE_OPTIONS),
        "creative_categories": list(CREATIVE_CATEGORY_OPTIONS),
        "content_pillars": list(CONTENT_PILLAR_OPTIONS),
        "offers": list(OFFER_OPTIONS),
        "ctas": list(CTA_OPTIONS),
        "approval_statuses": list(APPROVAL_STATUS_OPTIONS),
        "setup_statuses": list(SETUP_STATUS_OPTIONS),
        "pipeline_stages": list(PIPELINE_STAGES),
        "design_owners": list(DESIGN_OWNER_OPTIONS),
    }


async def get_constants_from_db(db=None) -> Dict[str, Any]:
    """Returns dropdown options and pipeline stages, taking into account any custom settings saved in MongoDB."""
    base = get_constants()
    if db is None:
        return base
    try:
        from app.core.tenant import company_singleton_id
        doc = await db[SETTINGS_COLLECTION].find_one({"_id": company_singleton_id("field_constants")})
        if doc:
            for k in ["creative_types", "campaign_types", "content_types", "creative_categories", "content_pillars", "offers", "ctas", "approval_statuses", "setup_statuses", "design_owners"]:
                if k in doc and isinstance(doc[k], list) and len(doc[k]) > 0:
                    base[k] = list(doc[k])
    except Exception as exc:
        logger.warning("Could not read custom constants: %s", exc)
    return base


async def update_constants(db, updates: Dict[str, Any]) -> Dict[str, Any]:
    """Updates custom dropdown options such as creative_types in MongoDB and returns updated constants."""
    base = await get_constants_from_db(db)
    if db is None:
        return base
    to_save = {}
    valid_keys = ["creative_types", "campaign_types", "content_types", "creative_categories", "content_pillars", "offers", "ctas", "approval_statuses", "setup_statuses", "design_owners"]
    for k in valid_keys:
        if k in updates and updates[k] is not None and isinstance(updates[k], list):
            cleaned = []
            seen = set()
            for item in updates[k]:
                s = str(item).strip()
                if s and s.lower() not in seen:
                    cleaned.append(s)
                    seen.add(s.lower())
            if cleaned:
                to_save[k] = cleaned
                base[k] = cleaned
    if to_save:
        from app.core.tenant import company_singleton_id
        await db[SETTINGS_COLLECTION].update_one(
            {"_id": company_singleton_id("field_constants")},
            {"$set": {**to_save, "updated_at": _now_iso()}},
            upsert=True,
        )
    return base


async def seed_from_excel_if_needed(db, excel_path: Optional[str] = None, force: bool = False) -> int:
    """
    Parses 'Apex Campaign Content Plan.xlsx' and loads the 97 campaign records into MongoDB.
    Runs on startup if the collection is empty, or explicitly when force=True.
    """
    if db is None:
        return 0

    coll = db[COLLECTION_NAME]
    existing_count = await coll.count_documents({})
    if existing_count > 0 and not force:
        logger.info(f"Content calendar collection already has {existing_count} records. Skipping seed.")
        return 0

    # Locate Excel file
    possible_paths = [
        excel_path,
        os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "Apex Campaign Content Plan.xlsx"),
        os.path.join(os.getcwd(), "Apex Campaign Content Plan.xlsx"),
        os.path.join(os.path.dirname(os.getcwd()), "Apex Campaign Content Plan.xlsx"),
    ]
    target_file = None
    for p in possible_paths:
        if p and os.path.exists(p):
            target_file = p
            break

    if not target_file:
        logger.warning("Apex Campaign Content Plan.xlsx not found for seeding.")
        return 0

    try:
        import openpyxl
    except ImportError:
        logger.error("openpyxl is not installed. Cannot seed content calendar from Excel.")
        return 0

    wb = openpyxl.load_workbook(target_file, data_only=True)
    if "Production & Approval" not in wb.sheetnames:
        logger.warning("'Production & Approval' sheet not found in Excel file.")
        return 0

    sheet = wb["Production & Approval"]

    now = _now_iso()
    today = datetime.now(timezone.utc).date()

    seeded_records = []
    # Data starts at row 3
    for r in range(3, sheet.max_row + 1):
        raw_serial = sheet.cell(row=r, column=1).value
        if not raw_serial or not str(raw_serial).strip():
            continue

        raw_serial_str = str(raw_serial).strip()
        client_name = "Apex Transfers LLC"
        serial_str = format_client_serial(raw_serial_str, client_name, fallback_num=r - 2)
        campaign_type = sheet.cell(row=r, column=2).value
        creative_type = sheet.cell(row=r, column=3).value
        content_pillar = sheet.cell(row=r, column=4).value
        content_concept = sheet.cell(row=r, column=5).value
        offer = sheet.cell(row=r, column=6).value
        production_direction = sheet.cell(row=r, column=7).value
        primary_text = sheet.cell(row=r, column=8).value
        headlines_hooks = sheet.cell(row=r, column=9).value
        content_on_creative = sheet.cell(row=r, column=10).value
        cta = sheet.cell(row=r, column=11).value
        captions_hashtags = sheet.cell(row=r, column=12).value
        design_owner = sheet.cell(row=r, column=13).value
        design_due = sheet.cell(row=r, column=14).value
        draft_link = sheet.cell(row=r, column=15).value
        final_link = sheet.cell(row=r, column=16).value
        approval_status = sheet.cell(row=r, column=17).value
        setup_status = sheet.cell(row=r, column=18).value
        notes = sheet.cell(row=r, column=19).value

        # Derive intelligent pipeline stage based on approval / setup status
        app_status_str = str(approval_status or "").strip()
        setup_status_str = str(setup_status or "").strip()
        
        if setup_status_str == "Live":
            stage = "Posted"
        elif setup_status_str == "In Setup":
            stage = "Ready To Post"
        elif app_status_str == "Approved for Campaign":
            stage = "Approved"
        elif app_status_str == "Changes Requested":
            stage = "Revision"
        elif app_status_str == "Review Creative Draft":
            stage = "Design / Video Review"
        elif app_status_str == "Review Content":
            stage = "Content Review"
        elif app_status_str in ("Start Production", "Content Approved"):
            stage = "Design / Video"
        else:
            stage = "Content"
        stage = normalize_stage(stage)

        # Determine scheduled calendar date
        # If design_due has week like 'Wk 2', schedule relative to current month for visual demo
        publish_date = None
        due_str = str(design_due or "").strip().lower()
        week_match = re.search(r"wk\s*(\d+)", due_str)
        if week_match:
            wk_num = int(week_match.group(1))
            # Spread across upcoming days
            offset_days = (wk_num - 2) * 5 + (r % 5)
            sched_date = today + timedelta(days=offset_days)
            publish_date = sched_date.isoformat()
        else:
            # Spread items throughout current and next month
            offset_days = (r - 3) % 28
            sched_date = today + timedelta(days=offset_days)
            publish_date = sched_date.isoformat()

        # Derive sample channels based on creative type
        c_type_str = str(creative_type or "").strip().lower()
        if c_type_str in ("reel", "story"):
            channels = ["Instagram", "Facebook"]
        elif c_type_str == "video":
            channels = ["YouTube", "Facebook", "LinkedIn"]
        elif c_type_str == "carousel":
            channels = ["Instagram", "LinkedIn"]
        else:
            channels = ["Instagram", "Facebook", "LinkedIn"]

        item_id = f"cc_{uuid.uuid4().hex[:12]}"
        record = {
            "id": item_id,
            "serial": serial_str,
            "client_name": "Apex Transfers LLC",
            "campaign_type": str(campaign_type).strip() if campaign_type else "Acquire \u2013 Cold Audience Awareness",
            "creative_type": str(creative_type).strip() if creative_type else "Video",
            "content_pillar": str(content_pillar).strip() if content_pillar else "Production Advantage",
            "content_concept": str(content_concept).strip() if content_concept else f"Asset {serial_str}",
            "offer": str(offer).strip() if offer else "Sample Pack",
            "production_direction": str(production_direction).strip() if production_direction else None,
            "primary_text": str(primary_text).strip() if primary_text else None,
            "headlines_hooks": str(headlines_hooks).strip() if headlines_hooks else None,
            "content_on_creative": str(content_on_creative).strip() if content_on_creative else None,
            "cta": str(cta).strip() if cta else "Request Your Sample Pack",
            "captions_hashtags": str(captions_hashtags).strip() if captions_hashtags else None,
            "design_owner": str(design_owner).strip() if design_owner else "Content",
            "design_due": str(design_due).strip() if design_due else None,
            "draft_preview_link": str(draft_link).strip() if draft_link else None,
            "final_asset_link": str(final_link).strip() if final_link else None,
            "approval_status": str(approval_status).strip() if approval_status else "Review Content",
            "setup_status": str(setup_status).strip() if setup_status else "Not Started",
            "notes": str(notes).strip() if notes else None,
            "stage": stage,
            "publish_date": publish_date,
            "channels": channels,
            "workspace_id": None,
            "share_token": f"cc_tok_{uuid.uuid4().hex}",
            "created_by": "system_seed",
            "created_at": now,
            "updated_at": now,
        }
        seeded_records.append(record)

    if seeded_records:
        # Upsert records by serial to prevent duplicates
        count = 0
        for rec in seeded_records:
            await coll.update_one(
                {"serial": rec["serial"]},
                {"$setOnInsert": rec},
                upsert=True,
            )
            count += 1
        logger.info(f"Successfully seeded {count} Content Calendar records from {target_file}")
        return count

    return 0


def sanitize_spreadsheet_string(val: Any) -> Any:
    """Sanitizes text against formula injection attack characters."""
    if isinstance(val, str) and (val.startswith(("\t", "\r")) or val.strip().startswith(("=", "+", "-", "@"))):
        return "'" + val
    return val



async def batch_update_items(
    db,
    updates: List[BatchUpdateItem],
    viewer: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    Executes multiple field edits in a single high-performance bulk_write operation.
    Eliminates rate-limit bottlenecks and reduces network round-trips for table editing.
    """
    if db is None or not updates:
        return {"updated": 0, "matched": 0}

    coll = db[COLLECTION_NAME]
    now = _now_iso()
    operations = []

    allowed_fields = {
        "serial",
        "client_name",
        "campaign_type",
        "creative_type",
        "content_pillar",
        "content_concept",
        "offer",
        "production_direction",
        "primary_text",
        "headlines_hooks",
        "content_on_creative",
        "cta",
        "captions_hashtags",
        "design_due",
        "draft_preview_link",
        "final_asset_link",
        "setup_status",
        "notes",
        "publish_date",
        "channels",
        "content_type",
        "creative_category",
        "posting_type",
    }

    for item in updates:
        if not item.id or not item.changes:
            continue

        clean_set: Dict[str, Any] = {}
        for k, v in item.changes.items():
            if k in allowed_fields:
                if k == "channels":
                    if isinstance(v, list):
                        clean_set[k] = [str(ch)[:40] for ch in v[:12]]
                    continue
                if isinstance(v, str):
                    v = clamp_text(k, v)
                elif v is not None:
                    continue
                clean_set[k] = v

        if not clean_set:
            continue

        current_doc = None
        if viewer is not None or "client_name" in clean_set:
            current_doc = await coll.find_one({"$or": [{"id": item.id}, {"serial": item.id}]})
        if viewer is not None:
            if not current_doc or not can_edit_item(viewer, _present_doc(dict(current_doc))):
                continue

        if "client_name" in clean_set:
            new_client = clean_set["client_name"]
            if current_doc and current_doc.get("client_name") != new_client:
                old_serial = current_doc.get("serial")
                provided_serial = clean_set.get("serial")
                target_prefix = f"C{get_client_abbreviation(new_client)}-"
                peeked = await peek_next_serial(db, new_client)
                if (
                    not provided_serial
                    or provided_serial == old_serial
                    or not str(provided_serial).startswith(target_prefix)
                    or provided_serial == peeked
                ):
                    new_serial = await reserve_next_serial(db, new_client)
                    clean_set["serial"] = new_serial
                else:
                    clean_set["serial"] = format_client_serial(provided_serial, new_client)

        clean_set["updated_at"] = now
        operations.append(
            UpdateOne(
                {"$or": [{"id": item.id}, {"serial": item.id}]},
                {"$set": clean_set},
            )
        )

    if not operations:
        return {"updated": 0, "matched": 0}

    result = await coll.bulk_write(operations, ordered=False)
    return {"updated": result.modified_count, "matched": result.matched_count}


async def bulk_import_items(
    db,
    items: List[ContentCalendarItemCreate],
    upsert_by_serial: bool = True,
    default_client_name: Optional[str] = None,
    user_id: Optional[str] = None,
    user_name: Optional[str] = None,
    viewer: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    Imports a batch of content calendar items from an Excel upload.
    Always inserts new documents. Incoming Excel serials are ignored; the system
    assigns the next C{ABBR}-{NNN} numbers per client. upsert_by_serial is kept
    for API compatibility and is ignored.
    """
    if db is None or not items:
        return {"total_processed": 0, "inserted_count": 0, "updated_count": 0, "errors": []}

    _ = upsert_by_serial
    _ = viewer

    coll = db[COLLECTION_NAME]
    now = _now_iso()
    client_default = default_client_name or "Apex Transfers LLC"

    ws_list = []
    if db is not None:
        try:
            ws_list = await db["workspaces"].find({"status": {"$ne": "inactive"}}, {"id": 1, "name": 1}).to_list(200)
        except Exception:
            ws_list = []

    def _match_ws(name: str) -> Optional[str]:
        if not name or not ws_list:
            return None
        nc = name.strip().lower()
        for w in ws_list:
            wn = str(w.get("name") or "").strip().lower()
            if wn == nc:
                return w["id"]
        clean_c_corp = re.sub(r"\b(llc|inc|corp|ltd|co)\b", "", nc).strip()
        if clean_c_corp:
            for w in ws_list:
                wn = str(w.get("name") or "").strip().lower()
                clean_w_corp = re.sub(r"\b(llc|inc|corp|ltd|co)\b", "", wn).strip()
                if clean_w_corp and clean_w_corp == clean_c_corp:
                    return w["id"]
        return None

    inserted_count = 0
    updated_count = 0
    inserted_ids: List[str] = []
    errors: List[str] = []
    next_by_prefix: Dict[str, int] = {}
    docs = []
    doc_rows: List[int] = []

    for idx, item in enumerate(items):
        try:
            doc = item.model_dump()
            c_name = doc.get("client_name") or client_default
            doc["client_name"] = c_name
            doc["stage"] = DEFAULT_STAGE
            doc["approval_status"] = "Content Draft"
            doc["design_owner"] = stage_owner(DEFAULT_STAGE)

            if not doc.get("workspace_id"):
                matched_ws_id = _match_ws(c_name)
                if matched_ws_id:
                    doc["workspace_id"] = matched_ws_id

            abbr = get_client_abbreviation(c_name)
            prefix = f"C{abbr}"
            if prefix not in next_by_prefix:
                next_by_prefix[prefix] = await _scan_max_serial(coll, prefix)
            next_by_prefix[prefix] += 1
            doc["serial"] = f"{prefix}-{next_by_prefix[prefix]:03d}"

            for k, v in doc.items():
                if isinstance(v, str):
                    doc[k] = sanitize_spreadsheet_string(v)

            doc["id"] = f"cc_{uuid.uuid4().hex[:12]}"
            doc["share_token"] = f"cc_tok_{uuid.uuid4().hex}"
            doc["created_by"] = user_id
            doc["created_by_name"] = user_name
            doc["created_at"] = now
            doc["updated_at"] = now
            docs.append(doc)
            doc_rows.append(idx + 1)
        except Exception as e:
            errors.append(f"Row {idx + 1}: {str(e)}")

    if docs:
        counter_coll = None
        if isinstance(db, dict):
            counter_coll = db.get("content_calendar_counters")
        else:
            try:
                counter_coll = db["content_calendar_counters"]
            except Exception:
                counter_coll = None

        if counter_coll is not None and hasattr(counter_coll, "update_one"):
            try:
                from app.core.tenant import company_singleton_id
                for prefix, highest in next_by_prefix.items():
                    abbr = prefix[1:] if prefix.startswith("C") else prefix
                    counter_id = company_singleton_id(f"serial_{abbr.upper()}")
                    try:
                        await counter_coll.update_one(
                            {"_id": counter_id},
                            {"$max": {"seq": highest}},
                            upsert=True,
                        )
                    except Exception:
                        pass
            except Exception:
                pass

        failed_indexes = set()
        try:
            res = await coll.insert_many(docs, ordered=False)
            inserted_count = len(res.inserted_ids)
        except BulkWriteError as bwe:
            details = bwe.details or {}
            inserted_count = int(details.get("nInserted") or 0)
            for we in details.get("writeErrors") or []:
                we_idx = int(we.get("index") or 0)
                failed_indexes.add(we_idx)
                row_no = doc_rows[we_idx] if 0 <= we_idx < len(doc_rows) else we_idx + 1
                serial = docs[we_idx].get("serial") if 0 <= we_idx < len(docs) else ""
                reason = we.get("errmsg") or we.get("err") or "write failed"
                label = f" ({serial})" if serial else ""
                errors.append(f"Row {row_no}{label}: {reason}")
        except Exception as e:
            failed_indexes = set(range(len(docs)))
            for row_no, doc in zip(doc_rows, docs):
                errors.append(f"Row {row_no} ({doc.get('serial')}): {str(e)}")
        inserted_ids = [docs[i].get("id") for i in range(len(docs)) if i not in failed_indexes and docs[i].get("id")]

    return {
        "total_processed": len(items),
        "inserted_count": inserted_count,
        "updated_count": updated_count,
        "inserted_ids": inserted_ids,
        "errors": errors,
    }


def check_review_link_expiration(doc: Dict[str, Any]) -> Tuple[bool, Optional[str]]:
    """
    Review links stay open at every stage so the client can always see the card and ask for changes.
    The only closed state is Rejected. Approve is still limited to the client review stages
    (see review_link_permissions), and downloads to check_review_link_download_allowed.
    Returns (is_expired, message_detail).
    """
    if normalize_stage(doc.get("stage")) == "Rejected":
        return True, "This campaign was rejected, so its review link is closed."
    return False, None


def review_link_permissions(doc: Dict[str, Any]) -> Dict[str, bool]:
    from app.services.content_calendar_workflow import client_revision_target

    stage = normalize_stage(doc.get("stage"))
    return {
        "can_approve": stage in ("Content Client Review", "Creative Client Review"),
        "can_request_changes": client_revision_target(stage) is not None,
    }


_REVIEW_DOWNLOAD_BLOCK_STAGES = {
    "Content Revision",
    "Creative Revision",
    "Creative Production",
    "Content",
    "Content Internal Review",
    "Creative Internal Review",
}
_REVIEW_DOWNLOAD_APPROVED_STATUSES = {
    "Approved",
    "Approved for Campaign",
    "Creative Approved",
    "Content Approved",
}


def check_review_link_download_allowed(doc: Dict[str, Any]) -> bool:
    """Downloads are allowed only during client review, or after approval if not sent back."""
    stage = normalize_stage(doc.get("stage"))
    approval_status = str(doc.get("approval_status") or "").strip()
    # Client review wins first: an item re-sent after changes may still say Changes Requested.
    if stage in CLIENT_REVIEW_STAGES:
        return True
    # Block revision / in-progress production before any later allow rule (including leftover Approved).
    if (
        stage in ("Content Revision", "Creative Revision")
        or approval_status == "Changes Requested"
        or stage == "Creative Production"
        or stage in _REVIEW_DOWNLOAD_BLOCK_STAGES
    ):
        return False
    if approval_status in _REVIEW_DOWNLOAD_APPROVED_STATUSES:
        return True
    return stage in ("Ready to Post", "Posted")


async def get_public_review_item(db, token: str) -> Dict[str, Any]:
    """Public lookup for client review strictly via cryptographically secure share_token."""
    if db is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Database unavailable")
    clean_tok = str(token or "").strip()
    if not clean_tok:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Campaign review link not found.")
    coll = db[COLLECTION_NAME]
    doc = await coll.find_one({"share_token": clean_tok})
    if not doc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Campaign review link not found.")

    # Ensure persistent share_token exists on document in MongoDB
    if not doc.get("share_token"):
        new_token = f"cc_tok_{uuid.uuid4().hex}"
        try:
            await coll.update_one({"_id": doc["_id"]}, {"$set": {"share_token": new_token}})
            doc["share_token"] = new_token
        except Exception as exc:
            logger.warning("Could not persist share_token for %s: %s", doc.get("id"), exc)

    presented = _present_doc(dict(doc))

    # Review links only expire once approved or changes requested.
    # Approved items stay readable for downloads (read_only / download_only).
    is_expired, expire_msg = check_review_link_expiration(presented)
    download_allowed = check_review_link_download_allowed(presented)
    if is_expired:
        raise HTTPException(status_code=status.HTTP_410_GONE, detail=expire_msg)
    # "download_only": nothing to approve here, but the files can be downloaded (approved / posted work).
    # The client can still request changes (can_request_changes).
    download_only = bool(download_allowed and not review_link_permissions(presented)["can_approve"])

    # Rewrite attachment URLs to secure public review streaming endpoints so external guests can view media
    public_attachments = []
    for att in presented.get("attachments", []):
        if not isinstance(att, dict):
            continue
        att_copy = dict(att)
        att_id = att_copy.get("id")
        # A picked thumbnail changes the version, so caches and link previews refresh.
        pv = att_copy.get("poster_version")
        v_q = f"&v={int(pv)}" if pv else ""
        if att_copy.get("kind") != "link" and att_id:
            att_copy["url"] = f"/api/v1/content-calendar/public/review/{clean_tok}/assets/{att_id}"
            att_copy["download_url"] = (
                f"/api/v1/content-calendar/public/review/{clean_tok}/assets/{att_id}?download=1"
            )
            if att_copy.get("thumbnail_url") or att_copy.get("kind") == "image":
                # Small cached WebP for strips and cards; the viewer still uses `url` (original).
                att_copy["thumbnail_url"] = (
                    f"/api/v1/content-calendar/public/review/{clean_tok}/assets/{att_id}?thumb=1&w=400{v_q}"
                )
            if (
                str(att_copy.get("kind") or "").lower() == "video"
                or str(att_copy.get("content_type") or "").lower().startswith("video/")
            ):
                # Still frame for link previews (WhatsApp cannot preview a video file).
                og_url = f"/api/v1/content-calendar/public/review/{clean_tok}/assets/{att_id}?og=1{v_q}"
                att_copy["og_image_url"] = og_url
                if not att_copy.get("thumbnail_url"):
                    att_copy["thumbnail_url"] = og_url
        public_attachments.append(att_copy)

    client_logo_url = None
    workspace_id = presented.get("workspace_id")
    if workspace_id:
        ws_doc = await db.workspaces.find_one({"id": workspace_id}, {"logo_url": 1})
        if ws_doc:
            from app.services.client_logo import sanitize_client_logo_url

            client_logo_url = sanitize_client_logo_url(ws_doc.get("logo_url"))

    return {
        "id": presented["id"],
        "serial": presented.get("serial"),
        "client_name": presented.get("client_name"),
        "client_logo_url": client_logo_url,
        "content_concept": presented.get("content_concept"),
        "campaign_type": presented.get("campaign_type"),
        "content_pillar": presented.get("content_pillar"),
        "stage": presented.get("stage"),
        "approval_status": presented.get("approval_status"),
        "primary_text": presented.get("primary_text"),
        "headlines_hooks": presented.get("headlines_hooks"),
        "content_on_creative": presented.get("content_on_creative"),
        "offer": presented.get("offer"),
        "cta": presented.get("cta"),
        "captions_hashtags": presented.get("captions_hashtags"),
        "production_direction": presented.get("production_direction"),
        "attachments": public_attachments,
        "publish_date": presented.get("publish_date"),
        "share_token": presented.get("share_token") or clean_tok,
        "revision_note": presented.get("revision_note"),
        "updated_at": presented.get("updated_at"),
        "read_only": download_only,
        "download_only": download_only,
        "download_allowed": download_allowed,
        **review_link_permissions(presented),
    }


async def action_public_review_item(
    db,
    token: str,
    action: str,
    reviewer_name: Optional[str] = None,
    note: Optional[str] = None,
) -> Dict[str, Any]:
    """Process an unauthenticated approval or change request strictly from a client magic link."""
    if db is None:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="Database unavailable")
    clean_tok = str(token or "").strip()
    if not clean_tok:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Campaign review link not found.")
    coll = db[COLLECTION_NAME]
    doc = await coll.find_one({"share_token": clean_tok})
    if not doc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Campaign review link not found.")

    presented = _present_doc(dict(doc))
    stage = presented.get("stage")
    action_key = str(action or "").lower().strip().replace(" ", "_")
    now = _now_iso()
    who = str(reviewer_name or "").strip() or "Client"

    is_expired, expire_msg = check_review_link_expiration(presented)
    if is_expired:
        raise HTTPException(status_code=status.HTTP_410_GONE, detail=expire_msg)
    perms = review_link_permissions(presented)
    if action_key in ("approve", "approved") and not perms["can_approve"]:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"This campaign is in '{stage}'. Approval opens when it is sent to you for review; you can still request changes.",
        )

    update_fields: Dict[str, Any] = {"updated_at": now}

    if action_key in ("approve", "approved"):
        if stage == "Content Client Review":
            update_fields["stage"] = "Creative Production"
            update_fields["submitted_from"] = None
            update_fields["assignee_id"] = None
            update_fields["assignee_name"] = None
            update_fields["approval_status"] = "Approved"
            msg = f"Content copy approved by {who}. Transferred to Creative Production."
        elif stage == "Creative Client Review":
            update_fields["stage"] = "Ready to Post"
            update_fields["submitted_from"] = None
            update_fields["approval_status"] = "Approved"
            msg = f"Creative deliverables approved by {who}. Moved to Ready to Post."
        else:
            msg = f"Campaign is currently in '{stage}' and already approved."
            return {"success": True, "message": msg, "stage": stage, "item": presented}

    elif action_key in ("request_revision", "revision"):
        rev_note = str(note or "").strip()
        if not rev_note:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Please provide a revision note explaining the changes requested.",
            )
        from app.services.content_calendar_workflow import client_revision_target

        target = client_revision_target(stage)
        if not target:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Changes can't be requested on this campaign.")
        full_note = f"[{who}]: {rev_note}"
        if normalize_stage(stage) == target:
            # Already being revised: add these notes to the ones the team is working on.
            prev = str(presented.get("revision_note") or "").strip()
            full_note = f"{prev}\n{full_note}" if prev else full_note
        update_fields["revision_note"] = full_note
        update_fields["approval_status"] = "Changes Requested"
        update_fields["stage"] = target
        update_fields["submitted_from"] = None
        if normalize_stage(stage) in ("Ready to Post", "Posted"):
            update_fields["assignee_id"] = None
            update_fields["assignee_name"] = None
        msg = f"Revision requested by {who}. Sent back to {target}."
    else:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=f"Unsupported action '{action}'.")

    await coll.update_one({"id": presented["id"]}, {"$set": update_fields})
    updated = await coll.find_one({"id": presented["id"]})
    doc_to_present = dict(updated) if updated else dict(presented)
    if not updated and update_fields:
        doc_to_present.update(update_fields)
    presented_after = _present_doc(doc_to_present)
    try:
        await notify_content_calendar_event(
            db,
            item=presented_after,
            action=action_key,
            actor={"full_name": who, "role": "client"},
            note=note,
            old_item=presented,
        )
    except Exception as notif_err:
        logger.warning("Public review notification failed: %s", notif_err)

    return {
        "success": True,
        "message": msg,
        "stage": update_fields.get("stage", stage),
        "item": presented_after,
    }


async def notify_content_calendar_event(
    db,
    item: Dict[str, Any],
    action: str,
    actor: Optional[Dict[str, Any]] = None,
    note: Optional[str] = None,
    assignee_id: Optional[str] = None,
    assignee_name: Optional[str] = None,
    old_item: Optional[Dict[str, Any]] = None,
) -> None:
    """Dispatches in-app notifications and web-push to all relevant stakeholders upon Content Calendar events."""
    if db is None:
        return
    try:
        from app.services.push_service import dispatch_to_users

        item_id = str(item.get("id") or item.get("_id") or "")
        serial = str(item.get("serial") or "Content")
        client_name = str(item.get("client_name") or "Client")
        stage = str(item.get("stage") or "Content")
        workspace_id = item.get("workspace_id")
        creator_id = str(item.get("created_by") or "")
        effective_assignee = str(assignee_id or item.get("assignee_id") or "")

        is_creative_stage = stage in CREATIVE_STAGES or "creative" in stage.lower()
        if not is_creative_stage and old_item:
            old_st = str(old_item.get("stage") or "")
            if old_st in CREATIVE_STAGES or "creative" in old_st.lower():
                is_creative_stage = True
        stage_noun = "Creative" if is_creative_stage else "Content"

        actor_name = "Team Member"
        actor_id = None
        actor_role = "team_member"
        if actor:
            actor_name = str(actor.get("full_name") or actor.get("name") or actor.get("email") or "Team Member")
            actor_id = str(actor.get("id") or actor.get("_id") or "") or None
            actor_role = str(actor.get("role") or "team_member")

        _access_fields = {
            "id": 1,
            "_id": 1,
            "role": 1,
            "department": 1,
            "departments": 1,
            "primary_department": 1,
            "access": 1,
            "content_stages": 1,
            "is_active": 1,
            "access_version": 1,
            "full_name": 1,
            "name": 1,
            "workspace_id": 1,
            "workspace_ids": 1,
        }

        async def _iter_staff():
            for u in await company_member_users(
                {"is_active": {"$ne": False}},
                db=db,
                projection=_access_fields,
            ):
                u["is_active"] = True
                yield u

        async def _find_content_leads() -> List[str]:
            uids = []
            async for u in _iter_staff():
                if is_admin(u) or is_content_lead(u):
                    uids.append(str(u.get("id") or u.get("_id") or ""))
            return [u for u in uids if u]

        async def _find_creative_leads() -> List[str]:
            uids = []
            async for u in _iter_staff():
                if is_admin(u) or is_creative_lead(u):
                    uids.append(str(u.get("id") or u.get("_id") or ""))
            return [u for u in uids if u]

        async def _find_client_users() -> List[str]:
            if not workspace_id:
                return []
            uids = []
            for u in await company_member_users(
                {"is_active": {"$ne": False}, "role": "client", "$or": [{"workspace_id": workspace_id}, {"workspace_ids": workspace_id}]},
                db=db,
                projection=_access_fields,
            ):
                uids.append(str(u.get("id") or u.get("_id") or ""))
            return [u for u in uids if u]

        async def _find_social_actors() -> List[str]:
            uids = []
            from app.services.access import effective_access
            async for u in _iter_staff():
                if is_admin(u) or is_social_actor(u):
                    uids.append(str(u.get("id") or u.get("_id") or ""))
                    continue
                # Performance users are notified only with social_media in stages,
                # or when this item is an ad creative they can already view.
                stages = [str(s).lower() for s in (effective_access(u).get("content_stages") or [])]
                if "social_media" in stages or "social" in stages:
                    uids.append(str(u.get("id") or u.get("_id") or ""))
                    continue
                if is_ad_creative(item) and can_view_item(u, item):
                    uids.append(str(u.get("id") or u.get("_id") or ""))
            return [u for u in uids if u]

        recipients: List[str] = []
        title = f"{stage_noun} Update: {serial}"
        body = f"{serial} ({client_name}) updated by {actor_name}."

        act = str(action or "").lower().strip().replace(" ", "_")

        if act in ("assign", "assign_creative"):
            if effective_assignee:
                recipients = [effective_assignee]
                assign_noun = "Creative" if (act == "assign_creative" or is_creative_stage) else "Content"
                title = f"{assign_noun} Assigned: {serial}"
                body = f"You were assigned to {serial} ({client_name}) for {stage} by {actor_name}."

        elif act == "submit":
            if stage == "Content Internal Review":
                recipients = await _find_content_leads()
                title = f"Content Ready for Review: {serial}"
                body = f"{actor_name} submitted {serial} ({client_name}) for internal content review."
            elif stage == "Creative Internal Review":
                recipients = await _find_creative_leads()
                title = f"Creative Ready for Review: {serial}"
                body = f"{actor_name} submitted {serial} ({client_name}) for internal creative review."
            else:
                recipients = await _find_content_leads()
                title = f"{stage_noun} Submitted: {serial}"
                body = f"{actor_name} submitted {serial} ({client_name}) to {stage}."

        elif act in ("approve", "approved"):
            if stage in ("Content Client Review", "Creative Client Review"):
                client_uids = await _find_client_users()
                content_leads = await _find_content_leads()
                recipients = client_uids + content_leads
                title = f"Ready for Client Review: {serial}"
                body = f"{serial} ({client_name}) is approved internally and ready for client review in {stage}."
            elif stage == "Creative Production":
                # Approved by client
                recipients = await _find_content_leads() + await _find_creative_leads()
                if creator_id:
                    recipients.append(creator_id)
                if effective_assignee:
                    recipients.append(effective_assignee)
                title = f"Content Approved by Client: {serial} 🎉"
                body = f"{actor_name} approved content for {serial} ({client_name}). Advanced to Creative Production."
            elif stage == "Ready to Post":
                # Approved by client
                recipients = await _find_creative_leads() + await _find_social_actors()
                if creator_id:
                    recipients.append(creator_id)
                if effective_assignee:
                    recipients.append(effective_assignee)
                title = f"Creative Approved by Client: {serial} 🎉"
                body = f"{actor_name} approved deliverables for {serial} ({client_name}). Advanced to Ready to Post."
            else:
                recipients = await _find_content_leads()
                title = f"{stage_noun} Approved: {serial}"
                body = f"{serial} ({client_name}) approved by {actor_name} to {stage}."

        elif act == "send_back":
            recipients = [u for u in [effective_assignee, creator_id] if u]
            if not recipients:
                recipients = await _find_content_leads()
            title = f"Changes Requested: {serial}"
            detail = f": {note}" if note else "."
            body = f"{actor_name} requested changes on {serial} ({client_name}){detail}"

        elif act in ("request_revision", "revision"):
            recipients = await _find_content_leads() + await _find_creative_leads()
            if creator_id:
                recipients.append(creator_id)
            if effective_assignee:
                recipients.append(effective_assignee)
            title = f"Client Requested Revision: {serial} ⚠️"
            detail = f": {note}" if note else "."
            body = f"{actor_name} requested revision on {serial} ({client_name}){detail}"

        elif act in ("post", "posted"):
            recipients = await _find_content_leads() + await _find_client_users()
            if creator_id:
                recipients.append(creator_id)
            title = f"Content Posted: {serial} 🚀"
            body = f"{serial} ({client_name}) marked as posted by {actor_name}."

        elif act in ("reject", "rejected"):
            recipients = await _find_content_leads() + await _find_creative_leads()
            if creator_id:
                recipients.append(creator_id)
            if effective_assignee:
                recipients.append(effective_assignee)
            title = f"{stage_noun} Rejected: {serial} ❌"
            detail = f": {note}" if note else "."
            body = f"{serial} ({client_name}) was rejected by {actor_name}{detail}"

        elif act in ("return_to_creative", "return"):
            recipients = await _find_creative_leads()
            if creator_id:
                recipients.append(creator_id)
            if effective_assignee:
                recipients.append(effective_assignee)
            title = f"Returned to Creative: {serial} ↩️"
            detail = f": {note}" if note else "."
            body = f"{serial} ({client_name}) was returned to creative by {actor_name}{detail}"

        elif act == "comment":
            recipients = [u for u in [effective_assignee, creator_id] if u]
            if not recipients:
                recipients = await _find_content_leads()
            title = f"New Comment on {serial}"
            body = f"{actor_name}: {note[:120] if note else 'left a comment'}"

        elif act == "admin_move":
            recipients = [u for u in [effective_assignee, creator_id] if u]
            if not recipients:
                recipients = await _find_content_leads()
            title = f"{stage_noun} Moved: {serial}"
            body = f"{actor_name} moved {serial} ({client_name}) to {stage}."

        cleaned_recipients = [str(r) for r in dict.fromkeys(recipients) if r]
        if not cleaned_recipients:
            return

        recipient_docs = await company_member_users(
            {"$or": [{"id": {"$in": cleaned_recipients}}, {"_id": {"$in": cleaned_recipients}}]},
            db=db,
            include_needs_setup=True,
            projection=_access_fields,
        )
        by_id = {}
        for u in recipient_docs:
            by_id[str(u.get("id") or "")] = u
            by_id[str(u.get("_id") or "")] = u
        visible_recipients = []
        for uid in cleaned_recipients:
            rec = by_id.get(uid)
            if not rec:
                continue
            rec["is_active"] = rec.get("is_active", True)
            if can_view_item(rec, item):
                visible_recipients.append(uid)
        if not visible_recipients:
            return

        await dispatch_to_users(
            user_ids=visible_recipients,
            title=title,
            body=body,
            kind="content_calendar",
            sender_id=actor_id,
            sender_name=actor_name,
            sender_role=actor_role,
            data={
                "type": "content_calendar",
                "item_id": item_id,
                "serial": serial,
                "stage": stage,
                "action": act,
            },
            item=item,
        )
    except Exception as exc:
        logger.warning("Content calendar notification dispatch failed: %s", exc)



def _public_asset_etag(asset_id: str, target: Dict[str, Any], presented: Dict[str, Any], *, thumb: bool) -> str:
    """Weak validator for a private review stream. Not shared across clients."""
    if thumb:
        drive_id = str(target.get("google_drive_thumb_file_id") or target.get("google_drive_file_id") or "")
    else:
        drive_id = str(target.get("google_drive_file_id") or "")
    modified = str(
        target.get("modifiedTime")
        or target.get("modified_time")
        or target.get("uploaded_at")
        or presented.get("updated_at")
        or ""
    )
    if target.get("size_bytes") is not None:
        size = str(target.get("size_bytes"))
    elif target.get("size") is not None:
        size = str(target.get("size"))
    else:
        size = str(target.get("file_size") or "")
    parts = [str(asset_id), drive_id, modified, size, "thumb" if thumb else "full"]
    if thumb and target.get("poster_version"):
        parts.append(f"p{int(target['poster_version'])}")  # a picked thumbnail must not 304 to the old one
    raw = "|".join(parts)
    digest = hashlib.sha256(raw.encode("utf-8")).hexdigest()
    return f'W/"{digest}"'


def _if_none_match_matches(header: Optional[str], etag: str) -> bool:
    if not header:
        return False
    raw = header.strip()
    if raw == "*":
        return True

    def _norm(value: str) -> str:
        text = value.strip()
        if len(text) > 2 and text[:2].lower() == "w/":
            text = text[2:].strip()
        if len(text) >= 2 and text.startswith('"') and text.endswith('"'):
            text = text[1:-1]
        return text

    wanted = _norm(etag)
    return any(_norm(part) == wanted for part in raw.split(",") if part.strip())


async def stream_public_asset(
    db,
    token: str,
    asset_id: str,
    thumb: bool = False,
    download: bool = False,
    request: Request = None,
    thumb_w: Optional[int] = None,
    company_id: str = "",
    og: bool = False,
):
    """Streams a deliverable asset for a client viewing a campaign via a valid magic link."""
    clean_tok = str(token or "").strip()
    clean_aid = str(asset_id or "").strip()
    if not clean_tok or not clean_aid or db is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Asset not found.")

    coll = db[COLLECTION_NAME]
    doc = await coll.find_one({"share_token": clean_tok})
    if not doc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Campaign review link not found.")

    presented = _present_doc(dict(doc))
    is_expired, expire_msg = check_review_link_expiration(presented)
    download_allowed = check_review_link_download_allowed(presented)
    if is_expired and not download_allowed:
        raise HTTPException(status_code=status.HTTP_410_GONE, detail=expire_msg)
    if download and not download_allowed:
        raise HTTPException(
            status_code=status.HTTP_410_GONE,
            detail=expire_msg or "Downloads are not available until this campaign is sent for client review.",
        )

    attachments = presented.get("attachments") or []
    target = next((a for a in attachments if isinstance(a, dict) and a.get("id") == clean_aid), None)
    if not target:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Asset not found.")

    if download and str(target.get("kind") or "").lower() == "link":
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Asset not found.")

    if og and not download:
        return await _public_video_still_response(db, presented, target, clean_aid)

    # download=1 always serves the original file (ignore thumb).
    use_thumb = bool(thumb and not download and target.get("thumbnail_url"))
    target_url = target.get("thumbnail_url") if use_thumb else target.get("url")
    if not target_url:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Asset file not found.")

    clean_url = target_url.lstrip("/").replace("api/uploads/", "").replace("uploads/", "")
    doc_id = str(presented.get("id") or "")
    doc_serial = str(presented.get("serial") or "")
    gdrive_id = str(target.get("google_drive_file_id") or "")
    gdrive_thumb_id = str(target.get("google_drive_thumb_file_id") or "")

    is_valid_internal = clean_url.startswith("content_calendar/") and (
        f"content_calendar/{doc_id}/" in clean_url
        or (doc_serial and f"content_calendar/{doc_serial}/" in clean_url)
    )
    is_valid_gdrive = clean_url.startswith("gdrive/") and (
        (gdrive_id and gdrive_id in clean_url)
        or (gdrive_thumb_id and gdrive_thumb_id in clean_url)
    )

    if not (is_valid_internal or is_valid_gdrive):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied for this asset.")

    if thumb_w and not download:
        # Grid preview: all token/expiry/path checks above have passed.
        from app.core.thumbs import thumbnail_response
        return await thumbnail_response(
            db,
            company_id=company_id or str(presented.get("company_id") or ""),
            relative=clean_url,
            width=thumb_w,
            if_none_match=request.headers.get("if-none-match") if request is not None else None,
        )

    if download and is_valid_gdrive and not use_thumb:
        # Send the browser straight to Google so the file bytes skip this server (Render bandwidth).
        from app.services.google_drive_service import file_id_from_path
        from app.services.drive_direct import direct_download_url

        direct = await direct_download_url(
            file_id_from_path(clean_url) or gdrive_id,
            company_id=company_id or str(presented.get("company_id") or ""),
        )
        if direct:
            from fastapi.responses import RedirectResponse
            return RedirectResponse(direct, status_code=302, headers={"Cache-Control": "private, no-store"})

    # Token, expiry, and path checks above must pass before a conditional 304.
    # Download responses stay uncacheable and never short-circuit.
    etag = _public_asset_etag(clean_aid, target, presented, thumb=use_thumb)
    if not download:
        if_none_match = request.headers.get("if-none-match") if request is not None else None
        if _if_none_match_matches(if_none_match, etag):
            return Response(
                status_code=status.HTTP_304_NOT_MODIFIED,
                headers={
                    "ETag": etag,
                    "Cache-Control": "private, max-age=3600",
                    "Accept-Ranges": "bytes",
                },
            )

    from app.core.uploads import content_disposition_header, open_upload_response
    range_header = request.headers.get("range") if request else None
    response = await open_upload_response(db, target_url, download=download, range_header=range_header)
    if download:
        filename = str(target.get("filename") or "").strip()
        if not filename:
            ext = Path(clean_url).suffix
            try:
                index = next(
                    i for i, att in enumerate(attachments)
                    if isinstance(att, dict) and att.get("id") == clean_aid
                )
            except StopIteration:
                index = 0
            filename = f"{doc_serial or doc_id or 'file'}-{index + 1}{ext}"
        response.headers["Content-Disposition"] = content_disposition_header(filename, inline=False)
        response.headers["Cache-Control"] = "private, no-store"
    else:
        response.headers["Cache-Control"] = "private, max-age=3600"
        response.headers["ETag"] = etag
    return response



OG_STILL_WIDTH = 1200
OG_STILL_MAX_BYTES = 300 * 1024
OG_FALLBACK_PATH = "/og-review.png"


def _og_fallback_response():
    from fastapi.responses import RedirectResponse
    return RedirectResponse(OG_FALLBACK_PATH, status_code=302, headers={"Cache-Control": "public, max-age=300"})


def _to_og_jpeg(raw: bytes) -> Optional[bytes]:
    """Decode any still image and re-encode as a small JPEG (<300 KB, <=1200px wide)."""
    try:
        from PIL import Image
        img = Image.open(io.BytesIO(raw))
        img.load()
        img = img.convert("RGB")
        if img.width > OG_STILL_WIDTH:
            img = img.resize((OG_STILL_WIDTH, max(1, round(img.height * OG_STILL_WIDTH / img.width))))
        for quality in (82, 70, 58, 45):
            buf = io.BytesIO()
            img.save(buf, "JPEG", quality=quality, optimize=True, progressive=True)
            if buf.tell() <= OG_STILL_MAX_BYTES:
                return buf.getvalue()
        return None
    except Exception:
        return None


async def _public_video_still_response(db, presented, target, asset_id: str):
    """Link-preview still for a video asset. Caller already checked token + expiry + asset membership.

    Only this item's own asset (by its own stored Drive id / own stored still) is ever read,
    so a token can never reach another item's or company's files.
    """
    raw: Optional[bytes] = None
    doc_id = str(presented.get("id") or "")
    doc_serial = str(presented.get("serial") or "")
    stored_thumb = str(target.get("thumbnail_url") or "").strip()
    if stored_thumb:
        clean = stored_thumb.lstrip("/").replace("api/uploads/", "").replace("uploads/", "")
        own_internal = clean.startswith("content_calendar/") and (
            f"content_calendar/{doc_id}/" in clean or (doc_serial and f"content_calendar/{doc_serial}/" in clean)
        )
        thumb_drive_id = str(target.get("google_drive_thumb_file_id") or "")
        own_drive = clean.startswith("gdrive/") and thumb_drive_id and thumb_drive_id in clean
        try:
            if own_internal:
                from app.core.thumbs import _read_source
                raw = await _read_source(db, clean)
            elif own_drive:
                from app.services import google_drive_service as gdrive
                raw = await gdrive.fetch_drive_thumbnail_bytes(thumb_drive_id, OG_STILL_WIDTH)
        except Exception as exc:
            logger.info("og still: stored thumb unreadable for %s: %s", asset_id, type(exc).__name__)
            raw = None
    drive_id = str(target.get("google_drive_file_id") or "").strip()
    if not raw and drive_id:
        try:
            from app.services import google_drive_service as gdrive
            raw = await gdrive.fetch_drive_thumbnail_bytes(drive_id, OG_STILL_WIDTH)
        except Exception as exc:
            logger.info("og still: drive thumbnail failed for %s: %s", asset_id, type(exc).__name__)
            raw = None
    if not raw:
        # No stored still and no Drive preview: take one frame from this asset's own video.
        video_url = str(target.get("url") or "").strip()
        clean_video = video_url.lstrip("/").replace("api/uploads/", "").replace("uploads/", "")
        own_video = (
            clean_video.startswith("content_calendar/")
            and (f"content_calendar/{doc_id}/" in clean_video or (doc_serial and f"content_calendar/{doc_serial}/" in clean_video))
        ) or (clean_video.startswith("gdrive/") and drive_id and drive_id in clean_video)
        if own_video:
            try:
                from app.core.thumbs import video_still_bytes
                raw = await video_still_bytes(db, clean_video)
            except Exception as exc:
                logger.info("og still: video frame failed for %s: %s", asset_id, type(exc).__name__)
                raw = None
    jpeg = await asyncio.to_thread(_to_og_jpeg, raw) if raw else None
    if not jpeg:
        return _og_fallback_response()
    return Response(
        content=jpeg,
        media_type="image/jpeg",
        headers={
            "Cache-Control": "public, max-age=86400",
            "Content-Disposition": "inline",
            "X-Content-Type-Options": "nosniff",
        },
    )
