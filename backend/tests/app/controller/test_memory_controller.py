# ========= Copyright 2025-2026 @ Eigent.ai All Rights Reserved. =========
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.
# ========= Copyright 2025-2026 @ Eigent.ai All Rights Reserved. =========
# Licensed under the Apache License, Version 2.0 (the "License");

from __future__ import annotations

import json

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.auth import require_local_control_principal
from app.lightweight_memory import LightweightMemoryService
from app.router import register_routers
from app.run_journal import SQLiteRunJournal


def test_memory_routes_are_local_authenticated_and_support_user_crud(
    tmp_path, monkeypatch
):
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        service = LightweightMemoryService(journal)
        monkeypatch.setattr(
            "app.controller.memory_controller.get_lightweight_memory_service",
            lambda: service,
        )
        app = FastAPI()
        register_routers(app)
        app.dependency_overrides[require_local_control_principal] = (
            lambda: None
        )
        routes = {
            (method, route.path)
            for route in app.routes
            for method in getattr(route, "methods", set())
        }
        assert ("GET", "/memory/entries") in routes
        assert ("POST", "/memory/entries") in routes
        assert ("POST", "/memory/scopes/summaries") in routes
        assert not any(path.startswith("/api/v1/memory") for _, path in routes)

        with TestClient(app) as client:
            created = client.post(
                "/memory/entries",
                params={"scope_type": "project", "scope_id": "project-1"},
                json={
                    "request_id": "request-1",
                    "content": "Use ISO dates.",
                    "kind": "preference",
                    "reason": "user preference",
                },
            )
            listed = client.get(
                "/memory/entries",
                params={"scope_type": "project", "scope_id": "project-1"},
            )
            summaries = client.post(
                "/memory/scopes/summaries",
                json={
                    "scopes": [
                        {
                            "scope_type": "project",
                            "scope_id": "project-1",
                        },
                        {
                            "scope_type": "space",
                            "scope_id": "space-1",
                        },
                        {
                            "scope_type": "project",
                            "scope_id": "project-1",
                        },
                    ]
                },
            )

        assert created.status_code == 200
        assert created.json()["entry"]["source_trust"] == "user_confirmed"
        assert listed.status_code == 200
        assert [item["content"] for item in listed.json()["items"]] == [
            "Use ISO dates."
        ]
        assert summaries.status_code == 200
        assert [
            (item["scope_type"], item["scope_id"], item["entry_count"])
            for item in summaries.json()["items"]
        ] == [
            ("project", "project-1", 1),
            ("space", "space-1", 0),
        ]


def test_memory_review_list_drops_own_published_copy(tmp_path, monkeypatch):
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        service = LightweightMemoryService(journal)
        monkeypatch.setattr(
            "app.controller.memory_controller.get_lightweight_memory_service",
            lambda: service,
        )

        async def account_owner():
            return "account-1"

        monkeypatch.setattr(
            "app.controller.memory_controller."
            "current_authenticated_account_owner_id",
            account_owner,
        )
        journal.apply_memory_mutation(
            mutation_id="mutation-1",
            idempotency_key="request-1",
            operation="add",
            scope_type="user",
            scope_id="user-1",
            memory_id="memory-1",
            actor_type="extractor",
            reason="incremental extraction",
            content="Reply with the colour I pick.",
            kind="preference",
            token_count=7,
            created_by="extractor",
            source_trust="user_asserted",
            source_refs=("3f1c2a9e-1111-4c5b-9a3e-7d2e0b6f9a10",),
        )
        journal.bind_memory_scope_owner(
            "user", "user-1", account_owner_id="account-1"
        )
        [published] = journal.list_memory_sync_snapshots("account-1")[0][
            "entries"
        ]
        # A review item as 1.0.15 stored it for this device's own copy.
        with journal._write_transaction() as connection:
            connection.execute(
                """
                INSERT INTO memory_reconciliation_items(
                    reconciliation_id, account_owner_id, scope_type,
                    scope_id, memory_id, local_entry_json,
                    cloud_entry_json, status, created_at
                ) VALUES ('memrecon_1', 'account-1', 'user', 'user-1',
                          'memory-1', '{}', ?, 'pending', 1)
                """,
                (json.dumps(published),),
            )
        app = FastAPI()
        register_routers(app)
        app.dependency_overrides[require_local_control_principal] = (
            lambda: None
        )

        with TestClient(app) as client:
            listed = client.get(
                "/memory/reconciliation",
                params={"scope_type": "user", "scope_id": "user-1"},
            )

        assert listed.status_code == 200
        assert listed.json() == {"items": []}
        item = journal.get_memory_reconciliation_item("memrecon_1")
        assert item is not None
        assert item.status == "accepted_local"


def test_memory_review_list_survives_a_failed_close(tmp_path, monkeypatch):
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        service = LightweightMemoryService(journal)
        monkeypatch.setattr(
            "app.controller.memory_controller.get_lightweight_memory_service",
            lambda: service,
        )

        async def account_owner():
            return "account-1"

        monkeypatch.setattr(
            "app.controller.memory_controller."
            "current_authenticated_account_owner_id",
            account_owner,
        )

        def broken_close(*args, **kwargs):
            raise RuntimeError("close failed")

        monkeypatch.setattr(
            journal,
            "close_redundant_memory_reconciliation_items",
            broken_close,
        )
        with journal._write_transaction() as connection:
            connection.execute(
                """
                INSERT INTO memory_reconciliation_items(
                    reconciliation_id, account_owner_id, scope_type,
                    scope_id, memory_id, local_entry_json,
                    cloud_entry_json, status, created_at
                ) VALUES ('memrecon_1', 'account-1', 'user', 'user-1',
                          'memory-1', '{}', '{}', 'pending', 1)
                """
            )
        app = FastAPI()
        register_routers(app)
        app.dependency_overrides[require_local_control_principal] = (
            lambda: None
        )

        with TestClient(app) as client:
            listed = client.get(
                "/memory/reconciliation",
                params={"scope_type": "user", "scope_id": "user-1"},
            )

        # Real conflicts must still reach the review card.
        assert listed.status_code == 200
        assert [
            item["reconciliation_id"] for item in listed.json()["items"]
        ] == ["memrecon_1"]
