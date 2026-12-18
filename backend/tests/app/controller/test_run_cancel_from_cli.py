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

"""``eigent stop`` stops a Task the way the app's Stop button does."""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.auth.cli_access import (
    CLI_TOKEN_HEADER,
    cli_token_path,
    initialize_cli_access,
)
from app.auth.local_control import LOCAL_CONTROL_CAPABILITY_HEADER
from app.controller import run_controller
from app.run_journal.models import RunRecord
from app.service.task import Action

UVICORN_ARGV = ["uvicorn", "main:api", "--port", "5123", "--loop", "asyncio"]
RUN_ID = "run-1"
PROJECT_ID = "project-1"


@pytest.fixture
def cli_token(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.delenv("EIGENT_BRAIN_PORT", raising=False)
    monkeypatch.delenv("EIGENT_BRAIN_HOST", raising=False)
    monkeypatch.setenv("EIGENT_CLI_ACCESS", "1")
    monkeypatch.setenv("EIGENT_RUNTIME", "electron")
    monkeypatch.setenv("EIGENT_LOCAL_CONTROL_CAPABILITY", "renderer-secret")
    monkeypatch.setattr(run_controller, "_SESSION_STOP_POLL_SECONDS", 0.01)
    assert initialize_cli_access(UVICORN_ARGV)
    return cli_token_path().read_text(encoding="utf-8").strip()


def _run(status: str) -> RunRecord:
    return RunRecord(
        run_id=RUN_ID,
        project_id=PROJECT_ID,
        status=status,
        version=1,
        active_attempt_id=None,
        deadline_at=None,
        timeout_policy_version="v1",
        created_at=1.0,
        updated_at=1.0,
    )


class _Brain:
    """A Run, the open Session running it, and the coordinator."""

    def __init__(self, *, session_runs_it: bool = True, stops: bool = True):
        self.run = _run("running")
        self.journal = MagicMock()
        self.journal.get_run.side_effect = lambda _run_id: self.run
        self.queued: list = []

        async def put_queue(action):
            self.queued.append(action)
            if stops:
                self.run = replace(self.run, status="cancelled")

        self.task_lock = SimpleNamespace(
            current_task_id=RUN_ID if session_runs_it else "other-run",
            queue=object(),
            put_queue=put_queue,
        )
        self.coordinator = MagicMock()
        self.coordinator._run_journal.return_value = self.journal
        self.coordinator.get_queue_owner = AsyncMock(
            return_value=SimpleNamespace(run_id=RUN_ID)
        )

        async def cancel_durable(run_id, **_kwargs):
            self.run = replace(self.run, status="cancelled")
            return self.run

        self.coordinator.cancel_durable = AsyncMock(side_effect=cancel_durable)

    def post_cancel(self, headers: dict[str, str]):
        app = FastAPI()
        app.include_router(run_controller.router)
        client = TestClient(app, client=("127.0.0.1", 50000))
        with (
            patch.object(
                run_controller,
                "get_default_run_coordinator",
                return_value=self.coordinator,
            ),
            patch.object(
                run_controller,
                "guard_legacy_execution_entry",
                AsyncMock(),
            ),
            patch(
                "app.service.task.get_task_lock_if_exists",
                return_value=self.task_lock,
            ),
        ):
            return client.post(
                f"/runs/{RUN_ID}/cancel",
                headers=headers,
                json={
                    "request_id": "cli-cancel-1",
                    "reason": "explicit_cancel",
                },
            )


def test_cli_stop_goes_through_the_open_session(cli_token):
    brain = _Brain()

    response = brain.post_cancel({CLI_TOKEN_HEADER: cli_token})

    assert response.status_code == 200
    assert response.json()["status"] == "cancelled"
    assert len(brain.queued) == 1
    action = brain.queued[0]
    assert action.action == Action.skip_task
    assert action.project_id == PROJECT_ID
    assert action.expected_task_id == RUN_ID
    brain.coordinator.cancel_durable.assert_not_awaited()


def test_cli_stop_cancels_directly_when_no_session_runs_the_task(cli_token):
    brain = _Brain(session_runs_it=False)

    response = brain.post_cancel({CLI_TOKEN_HEADER: cli_token})

    assert response.status_code == 200
    assert brain.queued == []
    brain.coordinator.cancel_durable.assert_awaited_once()


def test_cli_stop_falls_back_when_the_session_does_not_stop(
    cli_token, monkeypatch
):
    monkeypatch.setattr(run_controller, "_SESSION_STOP_WAIT_SECONDS", 0.05)
    brain = _Brain(stops=False)

    response = brain.post_cancel({CLI_TOKEN_HEADER: cli_token})

    assert response.status_code == 200
    assert response.json()["status"] == "cancelled"
    assert len(brain.queued) == 1
    brain.coordinator.cancel_durable.assert_awaited_once()


def test_app_cancel_is_unchanged(cli_token):
    brain = _Brain()

    response = brain.post_cancel(
        {LOCAL_CONTROL_CAPABILITY_HEADER: "renderer-secret"}
    )

    assert response.status_code == 200
    assert brain.queued == []
    brain.coordinator.cancel_durable.assert_awaited_once()
