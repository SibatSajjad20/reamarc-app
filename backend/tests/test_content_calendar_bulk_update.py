"""Bulk update: allowed rows change, forbidden rows stay. Snapshot can revert. mongomock only."""
from __future__ import annotations

import os
import sys
import unittest

os.environ.setdefault("SECRET_KEY", "test-secret-key-cc-bulk-update-012345")
os.environ["RUN_SCHEDULERS"] = "0"

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from mongomock_motor import AsyncMongoMockClient

from app.services.content_calendar_service import (
    BULK_UPDATE_JOBS,
    COLLECTION_NAME,
    bulk_update_items,
    revert_bulk_update,
)
from app.services.content_calendar_workflow import WorkflowError

TEST_DB = "reamarc_test_db"
ADMIN = {"id": "admin", "role": "admin", "is_active": True}
MEMBER = {
    "id": "usr_member",
    "role": "team_member",
    "primary_department": "Content",
    "is_active": True,
}


def _item(n: int, **extra):
    doc = {
        "id": f"cc_up_{n}",
        "serial": f"CTST-{n:03d}",
        "client_name": "test",
        "content_concept": f"Concept {n}",
        "campaign_type": "Acquire – Cold Audience Awareness",
        "creative_type": "Video",
        "content_type": "Scheduled",
        "creative_category": "Organic Creative",
        "content_pillar": "Production Advantage",
        "offer": "Sample Pack",
        "cta": "Request Your Sample Pack",
        "setup_status": "Not Started",
        "notes": "Original note",
        "channels": ["instagram"],
        "stage": "Content",
        "created_by": "admin",
    }
    doc.update(extra)
    return doc


class TestContentCalendarBulkUpdate(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = AsyncMongoMockClient()
        self.db = self.client[TEST_DB]

    async def asyncTearDown(self):
        self.client.close()

    async def test_admin_updates_selected_rows(self):
        await self.db[COLLECTION_NAME].insert_many([_item(1), _item(2), _item(3)])
        result = await bulk_update_items(
            self.db,
            ["cc_up_1", "cc_up_3"],
            changes={"offer": "Refer & Earn", "setup_status": "In Setup"},
            viewer=ADMIN,
        )
        self.assertEqual(result["updated_count"], 2)
        self.assertEqual(result["skipped"], [])
        one = await self.db[COLLECTION_NAME].find_one({"id": "cc_up_1"})
        two = await self.db[COLLECTION_NAME].find_one({"id": "cc_up_2"})
        three = await self.db[COLLECTION_NAME].find_one({"id": "cc_up_3"})
        self.assertEqual(one["offer"], "Refer & Earn")
        self.assertEqual(one["setup_status"], "In Setup")
        self.assertEqual(two["offer"], "Sample Pack")
        self.assertEqual(two["setup_status"], "Not Started")
        self.assertEqual(three["offer"], "Refer & Earn")

    async def test_member_cannot_bulk_update(self):
        await self.db[COLLECTION_NAME].insert_one(_item(1, created_by="usr_member", stage="Content"))
        with self.assertRaises(WorkflowError):
            await bulk_update_items(
                self.db,
                ["cc_up_1"],
                changes={"offer": "Refer & Earn"},
                viewer=MEMBER,
            )
        remaining = await self.db[COLLECTION_NAME].find_one({"id": "cc_up_1"})
        self.assertEqual(remaining["offer"], "Sample Pack")

    async def test_missing_id_is_skipped_not_fatal(self):
        result = await bulk_update_items(
            self.db,
            ["cc_missing"],
            changes={"offer": "Refer & Earn"},
            viewer=ADMIN,
        )
        self.assertEqual(result["updated_count"], 0)
        self.assertEqual(result["skipped"][0]["id"], "cc_missing")

    async def test_admin_can_bulk_move_pipeline_stage(self):
        await self.db[COLLECTION_NAME].insert_one(_item(1))
        result = await bulk_update_items(
            self.db,
            ["cc_up_1"],
            changes={"stage": "Ready to Post"},
            viewer=ADMIN,
        )
        self.assertEqual(result["updated_count"], 1)
        updated = await self.db[COLLECTION_NAME].find_one({"id": "cc_up_1"})
        self.assertEqual(updated["stage"], "Ready to Post")
        self.assertEqual(updated["approval_status"], "Approved for Campaign")

    async def test_member_cannot_bulk_move_pipeline_stage(self):
        await self.db[COLLECTION_NAME].insert_one(_item(1, created_by="usr_member", stage="Content"))
        with self.assertRaises(WorkflowError):
            await bulk_update_items(
                self.db,
                ["cc_up_1"],
                changes={"stage": "Posted"},
                viewer=MEMBER,
            )
        remaining = await self.db[COLLECTION_NAME].find_one({"id": "cc_up_1"})
        self.assertEqual(remaining["stage"], "Content")

    async def test_fill_blanks_does_not_overwrite(self):
        await self.db[COLLECTION_NAME].insert_many([
            _item(1, publish_date="2026-01-01"),
            _item(2, publish_date=None),
        ])
        result = await bulk_update_items(
            self.db,
            ["cc_up_1", "cc_up_2"],
            changes={"publish_date": "2026-12-25"},
            merge_policy="fill_blanks",
            viewer=ADMIN,
        )
        self.assertEqual(result["updated_count"], 1)
        one = await self.db[COLLECTION_NAME].find_one({"id": "cc_up_1"})
        two = await self.db[COLLECTION_NAME].find_one({"id": "cc_up_2"})
        self.assertEqual(one["publish_date"], "2026-01-01")
        self.assertEqual(two["publish_date"], "2026-12-25")

    async def test_notes_append_keeps_original(self):
        await self.db[COLLECTION_NAME].insert_one(_item(1))
        result = await bulk_update_items(
            self.db,
            ["cc_up_1"],
            changes={"notes": "Second paragraph"},
            notes_mode="append",
            viewer=ADMIN,
        )
        self.assertEqual(result["updated_count"], 1)
        updated = await self.db[COLLECTION_NAME].find_one({"id": "cc_up_1"})
        self.assertIn("Original note", updated["notes"])
        self.assertIn("Second paragraph", updated["notes"])

    async def test_channels_add_merges(self):
        await self.db[COLLECTION_NAME].insert_one(_item(1, channels=["instagram"]))
        result = await bulk_update_items(
            self.db,
            ["cc_up_1"],
            changes={"channels": ["facebook"]},
            channels_mode="add",
            viewer=ADMIN,
        )
        self.assertEqual(result["updated_count"], 1)
        updated = await self.db[COLLECTION_NAME].find_one({"id": "cc_up_1"})
        self.assertEqual(updated["channels"], ["instagram", "facebook"])

    async def test_revert_restores_previous_values(self):
        await self.db[COLLECTION_NAME].insert_many([_item(1), _item(2)])
        result = await bulk_update_items(
            self.db,
            ["cc_up_1", "cc_up_2"],
            changes={"offer": "Refer & Earn"},
            viewer=ADMIN,
        )
        self.assertTrue(result["can_revert"])
        job = await self.db[BULK_UPDATE_JOBS].find_one({"id": result["job_id"]})
        self.assertEqual(job["status"], "applied")
        reverted = await revert_bulk_update(self.db, result["job_id"], viewer=ADMIN)
        self.assertEqual(reverted["restored_count"], 2)
        one = await self.db[COLLECTION_NAME].find_one({"id": "cc_up_1"})
        self.assertEqual(one["offer"], "Sample Pack")
        job2 = await self.db[BULK_UPDATE_JOBS].find_one({"id": result["job_id"]})
        self.assertEqual(job2["status"], "reverted")

    async def test_clear_field_and_cannot_clear_concept(self):
        await self.db[COLLECTION_NAME].insert_one(_item(1, publish_date="2026-01-01"))
        with self.assertRaises(ValueError):
            await bulk_update_items(
                self.db,
                ["cc_up_1"],
                clear_fields=["content_concept"],
                viewer=ADMIN,
            )
        result = await bulk_update_items(
            self.db,
            ["cc_up_1"],
            clear_fields=["publish_date"],
            viewer=ADMIN,
        )
        self.assertEqual(result["updated_count"], 1)
        one = await self.db[COLLECTION_NAME].find_one({"id": "cc_up_1"})
        self.assertIsNone(one.get("publish_date"))


if __name__ == "__main__":
    unittest.main()
