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

"""An Automation's Session loses its old "Automation: <name>" title only if
nothing renamed it since the asking device last saw it."""

from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlmodel import Session, SQLModel, create_engine, select

from app.core.database import session
from app.domains.chat.api import history_controller
from app.model.chat.chat_history import ChatHistory
from app.model.project import Project
from app.model.space import Space
from app.model.trigger.trigger import Trigger, TriggerType
from app.shared.auth import auth_must

OLD_NAME = "Automation: Daily"


@pytest.fixture
def api(tmp_path):
    engine = create_engine("sqlite:///" + str(tmp_path / "rename.sqlite"), connect_args={"check_same_thread": False})
    SQLModel.metadata.create_all(engine, tables=[model.__table__ for model in (ChatHistory, Trigger, Space, Project)])

    def database():
        with Session(engine) as db:
            yield db

    app = FastAPI()
    app.dependency_overrides[session] = database
    app.dependency_overrides[auth_must] = lambda: SimpleNamespace(id=1)
    app.include_router(history_controller.router)

    with Session(engine) as db:
        db.add(Project(id="session-1", space_id="space-1", user_id="1", name=OLD_NAME))
        for index in range(2):
            db.add(
                ChatHistory(
                    user_id=1,
                    task_id=f"task-{index}",
                    project_id="session-1",
                    project_name=OLD_NAME,
                    question="Summarise",
                    language="en",
                    model_platform="openai",
                    model_type="gpt-5",
                    api_url="",
                    installed_mcp="{}",
                )
            )
        trigger = Trigger(
            user_id="1",
            space_id="space-1",
            project_id="session-1",
            name="Daily",
            trigger_type=TriggerType.schedule,
        )
        db.add(trigger)
        db.commit()
        trigger_id = trigger.id

    def names():
        with Session(engine) as db:
            project = db.get(Project, "session-1")
            histories = db.exec(select(ChatHistory).where(ChatHistory.project_id == "session-1")).all()
            return (project.name if project else None), sorted({h.project_name for h in histories})

    def rename_if_unchanged(expected=OLD_NAME, new_name="Daily"):
        return client.put(
            "/chat/project/session-1/name/automation",
            params={"expected_name": expected, "new_name": new_name, "trigger_id": trigger_id},
        )

    def rename(name):
        """The plain rename another device sends."""
        return client.put("/chat/project/session-1/name", params={"new_name": name})

    with TestClient(app) as client:
        yield SimpleNamespace(
            engine=engine,
            trigger_id=trigger_id,
            names=names,
            rename_if_unchanged=rename_if_unchanged,
            rename=rename,
        )
    engine.dispose()


def test_renames_a_session_that_still_has_the_generated_name(api):
    response = api.rename_if_unchanged()

    assert response.status_code == 200
    assert response.json() == {"name": "Daily"}
    assert api.names() == ("Daily", ["Daily"])
    with Session(api.engine) as db:
        assert db.get(Project, "session-1").metadata_json["nameSource"] == "manual"


def test_keeps_a_name_another_device_saved_first(api):
    assert api.rename("Finance digest").status_code == 200

    response = api.rename_if_unchanged()

    assert response.status_code == 409
    assert response.json()["detail"] == {"code": "name_changed", "name": "Finance digest"}
    assert api.names() == ("Finance digest", ["Finance digest"])


def test_a_rename_after_the_migration_still_wins(api):
    assert api.rename_if_unchanged().status_code == 200
    assert api.rename("Finance digest").status_code == 200

    assert api.names() == ("Finance digest", ["Finance digest"])


def test_refuses_when_only_the_session_title_changed(api):
    # A Space-side rename updates the Session row alone; its history rows keep
    # the old name. Any saved copy that differs stops the write.
    with Session(api.engine) as db:
        db.get(Project, "session-1").name = "Finance digest"
        db.commit()

    response = api.rename_if_unchanged()

    assert response.status_code == 409
    assert response.json()["detail"]["name"] == "Finance digest"
    assert api.names() == ("Finance digest", [OLD_NAME])


def test_refuses_when_one_history_row_has_another_name(api):
    with Session(api.engine) as db:
        history = db.exec(select(ChatHistory).where(ChatHistory.task_id == "task-1")).one()
        history.project_name = "Finance digest"
        db.commit()

    assert api.rename_if_unchanged().status_code == 409
    assert api.names() == (OLD_NAME, sorted([OLD_NAME, "Finance digest"]))


def test_finishes_a_session_whose_title_already_has_the_new_name(api):
    # Creating the Automation named the Session row after it; the history rows
    # kept the generated name the app saved for each run.
    with Session(api.engine) as db:
        db.get(Project, "session-1").name = "Daily"
        db.commit()

    response = api.rename_if_unchanged()

    assert response.status_code == 200
    assert api.names() == ("Daily", ["Daily"])


def test_refuses_when_the_automation_no_longer_owns_the_session(api):
    with Session(api.engine) as db:
        db.get(Trigger, api.trigger_id).project_id = "session-2"
        db.commit()

    response = api.rename_if_unchanged()

    assert response.status_code == 409
    assert response.json()["detail"] == {"code": "automation_not_linked", "name": OLD_NAME}
    assert api.names() == (OLD_NAME, [OLD_NAME])


def test_refuses_another_persons_automation(api):
    with Session(api.engine) as db:
        db.get(Trigger, api.trigger_id).user_id = "2"
        db.commit()

    assert api.rename_if_unchanged().status_code == 409
    assert api.names() == (OLD_NAME, [OLD_NAME])


def test_refuses_an_unknown_session(api):
    with Session(api.engine) as db:
        db.delete(db.get(Project, "session-1"))
        for history in db.exec(select(ChatHistory)).all():
            db.delete(history)
        db.commit()

    response = api.rename_if_unchanged()

    assert response.status_code == 409
    assert response.json()["detail"] == {"code": "session_not_found", "name": None}


def test_refuses_when_the_automation_was_renamed_since(api):
    # The asking device may hold an older copy of the Automation.
    with Session(api.engine) as db:
        db.get(Trigger, api.trigger_id).name = "Morning brief"
        db.commit()

    response = api.rename_if_unchanged()

    assert response.status_code == 409
    assert response.json()["detail"] == {"code": "automation_renamed", "name": OLD_NAME}
    assert api.names() == (OLD_NAME, [OLD_NAME])


def test_ignores_spaces_around_the_automation_name(api):
    with Session(api.engine) as db:
        db.get(Trigger, api.trigger_id).name = "  Daily  "
        db.commit()

    response = api.rename_if_unchanged()

    assert response.status_code == 200
    assert api.names() == ("Daily", ["Daily"])
