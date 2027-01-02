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
"""Each caller reaches only their own Tasks, Sessions and Spaces."""

from __future__ import annotations

import asyncio
import sys
import types
from typing import Any, get_args

import pytest
from fastapi import FastAPI
from fastapi.dependencies.utils import get_flat_dependant
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from pydantic import BaseModel

from app.auth import providers
from app.auth.brain_access import install_brain_access
from app.auth.brain_auth import set_brain_auth_provider
from app.auth.cli_background import CLI_BACKGROUND_ENV
from app.auth.interface import IAuthProvider
from app.auth.local_control import LOCAL_CONTROL_CAPABILITY_ENV
from app.auth.providers import BRAIN_AUTH_PROVIDER_ENV
from app.auth.record_access import (
    RECORD_LISTS,
    RECORD_NAMES,
    check_record_access,
    path_name_known,
)
from app.provider_registry import PROVIDER_MODULES_SETTING, ProviderRegistry
from app.router import register_routers
from app.run_journal.runtime import (
    close_default_run_journal,
    get_default_run_journal,
)
from app.utils.record_owner import RecordOwner, record_owner

PAT = {"X-Badge": "home:pat"}
SAM = {"X-Badge": "home:sam"}
PAT_OWNER = RecordOwner("home", "pat")
SAM_OWNER = RecordOwner("home", "sam")


class _BadgeAuth(IAuthProvider):
    """Knows a caller by ``X-Badge: tenant:user``."""

    def credential_present(self, headers) -> bool:
        return bool(headers.get("x-badge"))

    async def authenticate(self, scope) -> dict[str, str]:
        tenant, _, user = (scope["headers"].get("x-badge") or "").partition(
            ":"
        )
        return {"tenant_id": tenant, "user_id": user} if user else {}


@pytest.fixture
def journal(monkeypatch, tmp_path):
    monkeypatch.setenv(
        "EIGENT_RUN_JOURNAL_PATH", str(tmp_path / "journal.sqlite3")
    )
    close_default_run_journal()
    yield get_default_run_journal()
    close_default_run_journal()


@pytest.fixture
def brain(monkeypatch, journal):
    """A Brain that knows its callers, with one Task of Pat's."""

    for name in (
        "EIGENT_RUNTIME",
        LOCAL_CONTROL_CAPABILITY_ENV,
        CLI_BACKGROUND_ENV,
    ):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(providers, "get_provider_registry", ProviderRegistry)
    module = types.ModuleType("badge_auth")
    module.register_providers = lambda registry: registry.register(
        "auth", "badge", _BadgeAuth
    )
    monkeypatch.setitem(sys.modules, "badge_auth", module)
    monkeypatch.setenv(PROVIDER_MODULES_SETTING, "badge_auth")
    monkeypatch.setenv(BRAIN_AUTH_PROVIDER_ENV, "badge")
    monkeypatch.setenv("EIGENT_BRAIN_ALLOWED_HOSTS", "testserver")
    app = FastAPI()
    register_routers(app)
    install_brain_access(app)
    with record_owner(PAT_OWNER):
        journal.ensure_run(run_id="pat-task", project_id="pat-session")
    assert journal.owns_record("space", "pat-space", PAT_OWNER, claim=True)
    return TestClient(app, client=("203.0.113.8", 50000))


def _code(response) -> Any:
    detail = response.json()["detail"]
    return detail["code"] if isinstance(detail, dict) else detail


# --- Requests ---------------------------------------------------------------

SOMEBODY_ELSES = [
    ("GET", "/runs/pat-task", None),
    ("GET", "/runs/pat-task/events", None),
    ("GET", "/runs/pat-task/stream", None),
    ("GET", "/runs/pat-task/interactions", None),
    ("POST", "/runs/pat-task/cancel", {"request_id": "c"}),
    ("POST", "/runs/pat-task/fork", {"request_id": "f"}),
    ("GET", "/runs?project_id=pat-session", None),
    # Every value of a repeated name counts, not only the last one.
    ("GET", "/runs?project_id=pat-session&project_id=sam-session", None),
    ("GET", "/runs?project_id=sam-session&project_id=pat-session", None),
    ("GET", "/v1/tasks/pat-task", None),
    ("GET", "/v1/tasks?session=pat-session", None),
    ("POST", "/v1/tasks/pat-task/cancel", None),
    ("POST", "/v1/tasks", {"prompt": "hi", "project_id": "pat-session"}),
    ("POST", "/v1/tasks", {"prompt": "hi", "request_id": "pat-task"}),
    ("GET", "/chat/pat-session/status", None),
    ("DELETE", "/chat/pat-session", None),
    ("POST", "/chat/pat-session", {"question": "hi"}),
    ("POST", "/chat/sam-session", {"question": "hi", "task_id": "pat-task"}),
    ("PUT", "/task/pat-session/take-control", {"action": "stop"}),
    ("DELETE", "/chat/pat-session/remove-task/1", None),
    ("GET", "/projects/pat-session/follow-ups", None),
    (
        "POST",
        "/projects/pat-session/follow-ups",
        {"request_id": "r", "content": "hi"},
    ),
    ("GET", "/projects/pat-session/terminal-processes", None),
    ("GET", "/spaces/pat-space/permission-profile", None),
    ("GET", "/spaces/pat-space/git/history?email=x", None),
    ("GET", "/runs/pat-task/git/changes?space_id=sam-space&email=x", None),
    ("GET", "/workspace/current?space_id=pat-space&email=x", None),
    ("GET", "/files?project_id=pat-session&email=x", None),
    ("POST", "/files/access", {"project_id": "pat-session", "email": "x"}),
    ("GET", "/memory/scopes/project/pat-session", None),
    ("GET", "/memory/scopes/space/pat-space", None),
    ("GET", "/memory/scopes/user/home.pat", None),
    ("GET", "/memory/entries?scope_type=user&scope_id=home.pat", None),
    (
        "POST",
        "/memory/scopes/summaries",
        {"scopes": [{"scope_type": "project", "scope_id": "pat-session"}]},
    ),
]


@pytest.mark.parametrize(("method", "path", "body"), SOMEBODY_ELSES)
def test_a_record_of_somebody_else_is_not_found(brain, method, path, body):
    refused = brain.request(method, path, json=body, headers=SAM)
    assert refused.status_code == 404, refused.text
    assert _code(refused) in {
        "session_not_found",
        "space_not_found",
        "task_not_found",
        "not_found",
    }
    # The same user name in another account is another person.
    namesake = brain.request(
        method, path, json=body, headers={"X-Badge": "work:pat"}
    )
    assert namesake.status_code == 404


def test_the_owner_still_reaches_everything(brain):
    for path in (
        "/runs/pat-task",
        "/runs/pat-task/events",
        "/runs?project_id=pat-session",
        "/v1/tasks/pat-task",
        "/v1/tasks?session=pat-session",
        "/chat/pat-session/status",
        "/projects/pat-session/follow-ups",
        "/spaces/pat-space/permission-profile",
        "/memory/scopes/project/pat-session",
        "/memory/scopes/user/home.pat",
    ):
        assert brain.get(path, headers=PAT).status_code == 200, path


def test_a_missing_task_and_somebody_elses_look_the_same(brain):
    for path in ("/runs/{}", "/v1/tasks/{}", "/runs/{}/events"):
        theirs = brain.get(path.format("pat-task"), headers=SAM)
        missing = brain.get(path.format("no-such-task"), headers=SAM)
        assert (theirs.status_code, theirs.json()) == (
            missing.status_code,
            missing.json(),
        )


def test_an_id_with_spaces_around_it_does_not_stand_for_another(brain):
    for path in (
        "/projects/%20pat-session/follow-ups",
        "/memory/scopes/project/pat-session%20",
    ):
        assert brain.get(path, headers=SAM).status_code == 404


def test_the_first_person_to_use_a_session_owns_it(brain, journal):
    queued = {"request_id": "sam-next", "content": "hi"}
    path = "/projects/new-session/follow-ups"
    assert brain.post(path, json=queued, headers=SAM).status_code == 200
    assert brain.get(path, headers=PAT).status_code == 404
    assert len(brain.get(path, headers=SAM).json()["items"]) == 1
    # What is in the Session is found by its own id too, and only by Sam.
    task = "/v1/tasks/sam-next"
    assert brain.get(task, headers=SAM).json()["queued"] is True
    assert brain.get(task, headers=PAT).status_code == 404


def test_only_one_of_two_first_requests_gets_a_space(journal):
    def claim(number: int) -> bool:
        return journal.owns_record(
            "space", "shared", RecordOwner("home", str(number)), claim=True
        )

    async def together() -> list[bool]:
        return await asyncio.gather(
            *(asyncio.to_thread(claim, number) for number in range(8))
        )

    assert sorted(asyncio.run(together())) == [False] * 7 + [True]


def test_what_was_made_before_the_brain_knew_its_callers_is_nobodys(
    brain, journal
):
    set_brain_auth_provider(providers.NoneAuth())
    journal.ensure_run(run_id="old-task", project_id="old-session")
    journal.put_follow_up_request(
        request_id="old-message", project_id="other-session", content="hi"
    )
    journal.put_space_permission_profile(
        space_id="old-space",
        profile_name="full_access",
        sandbox_mode="danger_full_access",
        approval_mode="never",
        reviewer_mode="user",
        updated_by="local",
    )
    set_brain_auth_provider(_BadgeAuth())
    for path in (
        "/runs/old-task",
        "/runs?project_id=old-session",
        "/projects/other-session/follow-ups",
        "/v1/tasks/old-message",
        "/spaces/old-space/permission-profile",
    ):
        for person in (PAT, SAM):
            assert brain.get(path, headers=person).status_code == 404, path


def test_a_memory_is_reached_only_through_its_owner(brain):
    created = brain.post(
        "/memory/entries?scope_type=project&scope_id=pat-session",
        json={
            "request_id": "m1",
            "content": "Pat likes tea",
            "kind": "fact",
            "reason": "told",
        },
        headers=PAT,
    )
    assert created.status_code == 200, created.text
    entry = created.json()["entry"]
    change = {
        "request_id": "m2",
        "expected_version": entry["version"],
        "reason": "mine now",
    }
    path = f"/memory/entries/{entry['memory_id']}"
    assert (
        brain.request("DELETE", path, json=change, headers=SAM).status_code
        == 404
    )
    assert (
        brain.request("DELETE", path, json=change, headers=PAT).status_code
        == 200
    )


# --- Lists ------------------------------------------------------------------


def test_lists_leave_out_what_belongs_to_somebody_else(brain, journal):
    with record_owner(SAM_OWNER):
        journal.ensure_run(run_id="sam-task", project_id="sam-session")
    for session in ("pat-session", "sam-session"):
        journal.put_follow_up_request(
            request_id=f"{session}-next", project_id=session, content="hi"
        )

    def sessions(path: str, person: dict[str, str]) -> set[str]:
        answer = brain.get(path, headers=person).json()
        rows = answer["items"] if isinstance(answer, dict) else answer
        return {row["project_id"] for row in rows}

    for path in ("/runs/attention", "/follow-ups/pending?source=local"):
        assert sessions(path, PAT) == {"pat-session"}
        assert sessions(path, SAM) == {"sam-session"}
        assert sessions(path, {"X-Badge": "home:kim"}) == set()


def test_stop_all_stops_only_the_callers_tasks(brain, monkeypatch):
    stopped = []
    monkeypatch.setattr(
        "app.controller.task_controller._queue_action_from_worker",
        lambda lock, action, description: stopped.append(lock),
    )
    # Not the registry itself: other tests leave Sessions in it.
    monkeypatch.setattr(
        "app.controller.task_controller.task_locks",
        {"pat-session": "pat's", "sam-session": "sam's"},
    )
    with record_owner(SAM_OWNER):
        get_default_run_journal().ensure_run(
            run_id="sam-task", project_id="sam-session"
        )
    assert brain.delete("/task/stop-all", headers=SAM).status_code == 204
    assert stopped == ["sam's"]


def test_no_caller_stops_a_brain_that_others_use(brain, monkeypatch):
    asked = []
    monkeypatch.setattr(
        "app.controller.dispatch_controller.request_shutdown",
        lambda: asked.append(True) or True,
    )
    refused = brain.post("/v1/brain/shutdown", headers=PAT)
    assert (refused.status_code, _code(refused)) == (403, "shared_brain")
    assert asked == []


# --- One person -------------------------------------------------------------


def test_a_brain_for_one_person_owns_and_refuses_nothing(monkeypatch, journal):
    monkeypatch.delenv(LOCAL_CONTROL_CAPABILITY_ENV, raising=False)
    app = FastAPI()
    register_routers(app)
    journal.ensure_run(run_id="task", project_id="session")
    here = TestClient(app, client=("127.0.0.1", 50000))
    assert here.get("/chat/session/status").status_code == 200
    assert here.get("/chat/other/status").status_code == 200
    rows = journal._connection.execute("SELECT * FROM record_owners")
    assert rows.fetchall() == []


# --- Routes -----------------------------------------------------------------

# Ids in a query or a body that do not name a Task, Session or Space.
_NOT_A_RECORD = {
    # Who acts or asks; replaced with the caller (request_owner.py).
    "actor_id",
    "legacy_user_id",
    "user_id",
    # Names a repeated request, so that it is done once.
    "client_request_id",
    "decision_request_id",
    "event_id",
    "operation_id",
    "operation_request_id",
    "receipt_event_id",
    "resume_request_id",
    "signal_id",
    # Looked up inside the Space or the Session of the same request.
    "action_id",
    "base_revision_id",
    "checkpoint_id",
    "interaction_id",
    "materialization_id",
    "editor_session_id",
    "review_handoff_ids",
    "revision_id",
    "slot_id",
    "target_id",
    # Kept by the app, or by the services that the user connects.
    "agent_id",
    "connection_id",
    "connector_id",
    "credential_id",
    "environment_id",
    "provider_id",
    # A step of a Task; the id of the app's own remote control connection.
    "id",
    "session_id",
}


def _models(annotation: Any) -> list[type[BaseModel]]:
    if isinstance(annotation, type) and issubclass(annotation, BaseModel):
        return [annotation]
    return [m for arg in get_args(annotation) for m in _models(arg)]


def _fields(annotation: Any, seen: set[type]) -> set[str]:
    names = set()
    for model in _models(annotation):
        if model in seen:
            continue
        seen.add(model)
        for name, field in model.model_fields.items():
            names |= {name, field.alias or name}
            names |= _fields(field.annotation, seen)
    return names


def test_every_route_checks_the_records_it_names():
    """A new route has to say whose records it works on before it can ship."""

    app = FastAPI()
    register_routers(app)
    known = {*RECORD_NAMES, *RECORD_LISTS, *_NOT_A_RECORD}
    problems = []
    checked = 0
    for route in app.routes:
        if not isinstance(route, APIRoute) or route.path == "/health":
            continue
        where = f"{sorted(route.methods)} {route.path}"
        flat = get_flat_dependant(route.dependant)
        calls = {dep.call for dep in route.dependant.dependencies}
        if check_record_access not in calls:
            problems.append(f"{where}: does not check its records")
        checked += 1
        problems += [
            f"{where}: path {param.alias}"
            for param in flat.path_params
            if not path_name_known(param.alias)
        ]
        names = {param.alias for param in flat.query_params}
        for param in flat.body_params:
            names |= _fields(param.field_info.annotation, set())
            names.add(param.alias)
        problems += [
            f"{where}: {name}"
            for name in sorted(names - known)
            if name == "session" or name.endswith(("_id", "_ids"))
            if name != "scope_id"
        ]
    assert "\n".join(problems) == ""
    assert checked > 150
