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

"""Tasks the Brain starts itself: queue listing and plan start."""

from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace

import pytest
from starlette.requests import Request

from app.controller import chat_controller
from app.dispatch import service
from app.dispatch.service import internal_request, list_queued_tasks
from app.run_journal.runtime import run_journal_scope
from app.run_journal.store import SQLiteRunJournal


@pytest.fixture
def journal(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path / "home")
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as opened:
        with run_journal_scope(opened):
            yield opened


def test_queued_tasks_of_a_session_are_listed(journal):
    for request_id, project_id in (
        ("queued-1", "proj-1"),
        ("other-session", "proj-2"),
    ):
        journal.put_follow_up_request(
            request_id=request_id,
            project_id=project_id,
            content="Next step",
            source="local",
        )

    tasks = asyncio.run(list_queued_tasks("proj-1"))

    assert [task["task_id"] for task in tasks] == ["queued-1"]
    assert tasks[0]["status"] == "queued"
    assert tasks[0]["project_id"] == "proj-1"
    assert asyncio.run(list_queued_tasks("proj-3")) == []


@pytest.fixture
def chat_route(monkeypatch):
    """Record the request /chat admission gets, instead of running it."""

    seen: list[Request] = []

    async def fake_post(chat, request):
        seen.append(request)
        return SimpleNamespace(body_iterator=None)

    async def nothing(*args, **kwargs):
        return None

    monkeypatch.setattr(chat_controller, "post", fake_post)
    monkeypatch.setattr(service, "_retire_idle_consumer", nothing)
    monkeypatch.setattr(service, "_detach", nothing)
    monkeypatch.setattr(service.DISPATCHER, "track", lambda project_id: None)
    return seen


def cli_http_request() -> Request:
    """The request of a direct ``eigent run``, as the HTTP route gets it."""

    return Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/v1/tasks",
            "headers": [],
            "query_string": b"",
            "client": ("127.0.0.1", 50000),
        }
    )


@pytest.mark.parametrize(
    "make_request",
    [cli_http_request, internal_request],
    ids=["direct run", "queued task"],
)
def test_brain_started_tasks_start_their_own_plan(chat_route, make_request):
    asyncio.run(
        service._admit(SimpleNamespace(project_id="proj-1"), make_request())
    )

    (request,) = chat_route
    assert request.state.auto_start_plan is True


def test_queued_tasks_are_admitted_on_the_cli_channel():
    assert internal_request().state.channel == "cli"
