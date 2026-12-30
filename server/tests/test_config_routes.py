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

"""Config routes keep working for rows whose connector is no longer offered.

Real routes and a real SQLite database. Every value is made up for these tests.
"""

from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlmodel import Session, create_engine

from app.domains.config.api import config_controller
from app.domains.config.service import config_service
from app.model.config.config import Config
from app.shared.auth import auth_must
from app.shared.types.config_group import ConfigGroup

# Groups an earlier release could save and this one no longer offers.
REMOVED_GROUPS = ["Google Gmail", "Google Drive MCP"]


@pytest.fixture
def api(tmp_path, monkeypatch):
    engine = create_engine("sqlite:///" + str(tmp_path / "configs.sqlite"), connect_args={"check_same_thread": False})
    Config.__table__.create(engine)
    monkeypatch.setattr(config_service, "session_make", lambda: Session(engine))
    # The translation middleware is not mounted in this small app.
    monkeypatch.setattr(config_controller, "_", lambda message: message)

    app = FastAPI()
    app.dependency_overrides[auth_must] = lambda: SimpleNamespace(id=1)
    app.include_router(config_controller.router)
    with TestClient(app) as client:
        yield SimpleNamespace(engine=engine, client=client)
    engine.dispose()


def save_row(api, group, name, user_id=1) -> int:
    """A row as it sits in the database, whatever its group is."""
    with Session(api.engine) as db:
        row = Config(user_id=user_id, config_name=name, config_value="made-up", config_group=group)
        db.add(row)
        db.commit()
        return row.id


@pytest.mark.parametrize("group", REMOVED_GROUPS)
def test_a_row_of_a_removed_group_can_be_listed_read_and_deleted(api, group):
    assert not ConfigGroup.is_valid_group(group)
    old_id = save_row(api, group, "OLD_SETTING")
    slack_id = save_row(api, "Slack", "SLACK_BOT_TOKEN")
    save_row(api, group, "OLD_SETTING", user_id=2)

    listed = api.client.get("/configs")
    assert listed.status_code == 200, listed.text
    assert {(row["id"], row["config_group"]) for row in listed.json()} == {(old_id, group), (slack_id, "Slack")}

    filtered = api.client.get("/configs", params={"config_group": group})
    assert [row["id"] for row in filtered.json()] == [old_id]

    one = api.client.get(f"/configs/{old_id}")
    assert one.status_code == 200, one.text
    assert one.json()["config_group"] == group

    assert api.client.delete(f"/configs/{old_id}").status_code == 204
    assert [row["id"] for row in api.client.get("/configs").json()] == [slack_id]


@pytest.mark.parametrize("group", REMOVED_GROUPS)
def test_a_removed_group_cannot_be_saved_again(api, group):
    old_id = save_row(api, group, "GOOGLE_REFRESH_TOKEN")
    body = {"config_name": "GOOGLE_REFRESH_TOKEN", "config_value": "made-up-new", "config_group": group}

    assert api.client.post("/configs", json=body).status_code == 422
    assert api.client.put(f"/configs/{old_id}", json=body).status_code == 422
    assert api.client.get(f"/configs/{old_id}").json()["config_value"] == "made-up"


def test_a_current_group_answers_with_its_plain_name(api):
    body = {"config_name": "SLACK_BOT_TOKEN", "config_value": "made-up", "config_group": "Slack"}

    created = api.client.post("/configs", json=body)
    assert created.status_code == 200, created.text
    assert created.json()["config_group"] == "Slack"

    updated = api.client.put(f"/configs/{created.json()['id']}", json={**body, "config_value": "made-up-new"})
    assert updated.status_code == 200, updated.text
    assert updated.json()["config_group"] == "Slack"
    assert updated.json()["config_value"] == "made-up-new"
