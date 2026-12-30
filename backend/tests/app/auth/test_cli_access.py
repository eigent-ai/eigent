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

from __future__ import annotations

import json
import os
import stat
import subprocess
import sys
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from app.auth import cli_access
from app.auth.cli_access import (
    CLI_TOKEN_HEADER,
    brain_info_path,
    cli_token_path,
    initialize_cli_access,
    listen_address,
    shutdown_cli_access,
)
from app.auth.local_control import (
    LOCAL_CONTROL_CAPABILITY_HEADER,
    allow_cli_token,
    require_local_control_principal,
)
from app.controller import health_controller, run_controller
from app.run_journal.models import HumanInteractionRecord
from eigent_cli.client import resolve_connection

UVICORN_ARGV = ["uvicorn", "main:api", "--port", "5123", "--loop", "asyncio"]


@pytest.fixture
def home(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.delenv("EIGENT_BRAIN_PORT", raising=False)
    monkeypatch.delenv("EIGENT_BRAIN_HOST", raising=False)
    return tmp_path


def _enable(monkeypatch) -> str:
    monkeypatch.setenv("EIGENT_CLI_ACCESS", "1")
    assert initialize_cli_access(UVICORN_ARGV)
    return cli_token_path().read_text(encoding="utf-8").strip()


def _app() -> FastAPI:
    app = FastAPI()

    @app.get("/run-control")
    @allow_cli_token("read")
    async def run_control(request: Request):
        return await require_local_control_principal(request)

    @app.get("/other-control")
    async def other_control(request: Request):
        return await require_local_control_principal(request)

    return app


def test_cli_access_is_off_by_default(home, monkeypatch):
    monkeypatch.delenv("EIGENT_CLI_ACCESS", raising=False)

    assert initialize_cli_access(UVICORN_ARGV) is False
    assert cli_access.current_cli_token() is None
    assert not cli_token_path().exists()
    assert not brain_info_path().exists()


def test_enabling_cli_access_publishes_token_and_address(home, monkeypatch):
    token = _enable(monkeypatch)

    assert len(token) >= 32
    assert cli_access.current_cli_token() == token
    info = json.loads(brain_info_path().read_text(encoding="utf-8"))
    assert info["port"] == 5123
    assert info["host"] == "127.0.0.1"
    assert info["pid"] == os.getpid()
    if sys.platform != "win32":
        mode = stat.S_IMODE(cli_token_path().stat().st_mode)
        assert mode == 0o600

    # Even a restart following an unclean exit invalidates old grants.
    monkeypatch.setattr(cli_access, "_process_cli_token", None)
    assert initialize_cli_access(UVICORN_ARGV)
    assert cli_access.current_cli_token() != token
    assert (
        cli_access.current_cli_token() == cli_token_path().read_text().strip()
    )

    shutdown_cli_access()
    assert not brain_info_path().exists()
    assert cli_access.current_cli_token() is None
    assert not cli_token_path().exists()


def test_second_startup_in_one_process_keeps_the_token(home, monkeypatch):
    token = _enable(monkeypatch)
    published = brain_info_path().read_bytes()

    assert initialize_cli_access(UVICORN_ARGV)

    assert cli_access.current_cli_token() == token
    assert cli_token_path().read_text(encoding="utf-8").strip() == token
    assert brain_info_path().read_bytes() == published

    # The kept token is still the one shutdown retires, and a start after
    # that shutdown does not bring it back.
    shutdown_cli_access()
    assert not brain_info_path().exists()
    assert not cli_token_path().exists()
    assert _enable(monkeypatch) != token


def test_cli_still_verifies_the_brain_after_a_second_startup(
    home, monkeypatch
):
    _enable(monkeypatch)
    app = FastAPI()
    app.include_router(health_controller.router)
    client = TestClient(
        app, base_url="http://127.0.0.1:5123", client=("127.0.0.1", 50000)
    )
    connection = resolve_connection()

    assert initialize_cli_access(UVICORN_ARGV)

    connection.verify(client.send(connection.probe()))


def test_a_new_process_gets_a_new_token(home, monkeypatch):
    script = (
        "from app.auth.cli_access import current_cli_token as token\n"
        "from app.auth.cli_access import initialize_cli_access as start\n"
        "assert start(['uvicorn', '--port', '5123'])\n"
        "first = token()\n"
        "assert start(['uvicorn', '--port', '5123'])\n"
        "assert token() == first\n"
        "print(first)\n"
    )
    env = {
        **os.environ,
        "EIGENT_CLI_ACCESS": "1",
        "HOME": str(home),
        "USERPROFILE": str(home),
    }

    def start() -> str:
        result = subprocess.run(
            [sys.executable, "-c", script],
            cwd=Path(__file__).resolve().parents[3],
            env=env,
            text=True,
            capture_output=True,
            check=True,
            timeout=120,
        )
        token = result.stdout.split()[-1]
        assert cli_token_path().read_text(encoding="utf-8").strip() == token
        return token

    assert start() != start()


def test_reenabled_access_rejects_old_token(home, monkeypatch):
    token = _enable(monkeypatch)
    monkeypatch.setenv("EIGENT_CLI_ACCESS", "0")
    assert not initialize_cli_access(UVICORN_ARGV)
    assert _enable(monkeypatch) != token
    client = TestClient(_app(), client=("127.0.0.1", 50000))
    response = client.get("/run-control", headers={CLI_TOKEN_HEADER: token})
    assert response.status_code == 401


def test_cannot_publish_to_symlinked_directory(home, monkeypatch):
    monkeypatch.setenv("EIGENT_CLI_ACCESS", "1")
    target = home / "unrelated"
    target.mkdir()
    cli_token_path().parent.parent.mkdir(exist_ok=True)
    cli_token_path().parent.symlink_to(target, target_is_directory=True)
    assert not initialize_cli_access(UVICORN_ARGV)
    assert cli_access.current_cli_token() is None
    assert not list(target.iterdir())


def test_shutdown_keeps_another_process_address(home, monkeypatch):
    _enable(monkeypatch)
    info = json.loads(brain_info_path().read_text(encoding="utf-8"))
    info["pid"] = os.getpid() + 1
    brain_info_path().write_text(json.dumps(info), encoding="utf-8")

    shutdown_cli_access()

    assert brain_info_path().exists()


def test_listen_address_prefers_standalone_env(monkeypatch):
    monkeypatch.setenv("EIGENT_BRAIN_PORT", "5009")
    monkeypatch.setenv("EIGENT_BRAIN_HOST", "127.0.0.1")
    assert listen_address(UVICORN_ARGV) == ("127.0.0.1", 5009)

    monkeypatch.delenv("EIGENT_BRAIN_PORT")
    monkeypatch.delenv("EIGENT_BRAIN_HOST")
    assert listen_address(["uvicorn", "--port=5010"]) == ("127.0.0.1", 5010)
    assert listen_address(["uvicorn"]) == ("127.0.0.1", None)


def test_run_routes_accept_the_cli_token_next_to_desktop(home, monkeypatch):
    token = _enable(monkeypatch)
    monkeypatch.setenv("EIGENT_RUNTIME", "electron")
    monkeypatch.setenv("EIGENT_LOCAL_CONTROL_CAPABILITY", "secret-1")
    client = TestClient(_app(), client=("127.0.0.1", 50000))

    response = client.get("/run-control", headers={CLI_TOKEN_HEADER: token})
    assert response.status_code == 200
    assert response.json()["kind"] == "cli"

    # The renderer still works, and no credential still fails closed.
    response = client.get(
        "/run-control", headers={LOCAL_CONTROL_CAPABILITY_HEADER: "secret-1"}
    )
    assert response.json()["kind"] == "desktop_renderer"
    assert client.get("/run-control").status_code == 401


def test_cli_token_works_on_a_standalone_brain(home, monkeypatch):
    token = _enable(monkeypatch)
    monkeypatch.delenv("EIGENT_RUNTIME", raising=False)
    client = TestClient(_app(), client=("127.0.0.1", 50000))

    response = client.get("/run-control", headers={CLI_TOKEN_HEADER: token})

    assert response.status_code == 200
    assert response.json()["kind"] == "cli"


def test_cli_token_does_not_open_other_control_routes(home, monkeypatch):
    token = _enable(monkeypatch)
    monkeypatch.setenv("EIGENT_RUNTIME", "electron")
    monkeypatch.setenv("EIGENT_LOCAL_CONTROL_CAPABILITY", "secret-1")
    client = TestClient(_app(), client=("127.0.0.1", 50000))

    response = client.get("/other-control", headers={CLI_TOKEN_HEADER: token})

    assert response.status_code == 401


def test_wrong_cli_token_is_refused_without_fallback(home, monkeypatch):
    _enable(monkeypatch)
    monkeypatch.setenv("EIGENT_RUNTIME", "electron")
    monkeypatch.setenv("EIGENT_LOCAL_CONTROL_CAPABILITY", "secret-1")
    client = TestClient(_app(), client=("127.0.0.1", 50000))

    response = client.get(
        "/run-control",
        headers={
            CLI_TOKEN_HEADER: "wrong",
            LOCAL_CONTROL_CAPABILITY_HEADER: "secret-1",
        },
    )

    assert response.status_code == 401
    assert response.json()["detail"]["code"] == "cli_token_invalid"


def test_cli_token_is_refused_when_cli_access_is_off(home, monkeypatch):
    monkeypatch.delenv("EIGENT_CLI_ACCESS", raising=False)
    initialize_cli_access(UVICORN_ARGV)
    client = TestClient(_app(), client=("127.0.0.1", 50000))

    response = client.get(
        "/run-control", headers={CLI_TOKEN_HEADER: "anything"}
    )

    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "cli_access_disabled"


def test_cli_token_requires_loopback(home, monkeypatch):
    token = _enable(monkeypatch)
    client = TestClient(_app(), client=("192.168.1.20", 50000))

    response = client.get("/run-control", headers={CLI_TOKEN_HEADER: token})

    assert response.status_code == 403
    assert (
        response.json()["detail"]["code"] == "local_control_loopback_required"
    )


def test_run_router_accepts_the_cli_token(home, monkeypatch):
    token = _enable(monkeypatch)
    monkeypatch.setenv("EIGENT_RUNTIME", "electron")
    monkeypatch.setenv("EIGENT_LOCAL_CONTROL_CAPABILITY", "secret-1")
    app = FastAPI()
    app.include_router(run_controller.router)
    client = TestClient(app, client=("127.0.0.1", 50000))
    journal = MagicMock()
    journal.get_run.return_value = None

    assert client.get("/runs/missing").status_code == 401
    with patch(
        "app.controller.run_controller.get_default_run_journal",
        return_value=journal,
    ):
        response = client.get(
            "/runs/missing", headers={CLI_TOKEN_HEADER: token}
        )
    assert response.status_code == 404


@pytest.mark.parametrize(
    "kind",
    [
        "question",
        "choice",
        "confirmation",
        "credential_binding",
        "memory_change_review",
        "merge_conflict",
        "diff_review",
        "form",
    ],
)
def test_cli_answers_only_questions_and_choices(home, monkeypatch, kind):
    token = _enable(monkeypatch)
    app = FastAPI()
    app.include_router(run_controller.router)
    client = TestClient(app, client=("127.0.0.1", 50000))
    interaction = HumanInteractionRecord(
        interaction_id="hi-1",
        run_id="run-1",
        attempt_id="att-1",
        interaction_type=kind,
        status="requested",
        request={"agent": "agent-1", "question": "Which folder?"},
        response_schema={},
        requested_by="agent",
        version=1,
        expires_at=None,
        presented_at=None,
        resolved_at=None,
        created_at=1.0,
        updated_at=1.0,
    )
    journal = MagicMock()
    journal.get_human_interaction.return_value = interaction
    journal.list_human_interaction_decisions.return_value = []
    commit = AsyncMock(return_value=(interaction, True, None))

    with (
        patch(
            "app.controller.run_controller.get_default_run_journal",
            return_value=journal,
        ),
        patch("app.service.task.commit_and_deliver", commit),
    ):
        response = client.post(
            "/runs/run-1/interactions/hi-1/decisions",
            headers={CLI_TOKEN_HEADER: token},
            json={
                "decision_request_id": "cli-1",
                "decision": {"reply": "docs"},
                "expected_version": 1,
                # A CLI cannot claim to be Remote Control or another actor.
                "source": "remote_control",
                "actor_id": "someone-else",
            },
        )

        if kind in {"question", "choice"}:
            invalid = client.post(
                "/runs/run-1/interactions/hi-1/decisions",
                headers={CLI_TOKEN_HEADER: token},
                json={
                    "decision_request_id": "invalid",
                    "decision": {"reply": "docs", "option_id": "other"},
                    "expected_version": 1,
                },
            )
            assert invalid.status_code == 422
            commit.assert_awaited_once()
    if kind not in {"question", "choice"}:
        assert response.status_code == 403
        commit.assert_not_awaited()
        return
    assert response.status_code == 200
    kwargs = commit.await_args.kwargs
    assert kwargs["source"] == "desktop"
    assert kwargs["actor_type"] == "system"
    assert kwargs["actor_id"] == "cli"
    assert kwargs["decision"] == {"reply": "docs"}


@pytest.mark.parametrize(
    ("tool", "toolkit", "arguments", "outcome"),
    [
        (
            "write_to_file",
            "FileWriteToolkit",
            {"filename": "report.txt"},
            "approve",
        ),
        (
            "edit_file",
            "FileWriteToolkit",
            {"file_path": "report.txt"},
            "approve",
        ),
        (
            "write_to_file",
            "FileWriteToolkit",
            {"filename": "../report.txt"},
            "deny",
        ),
        (
            "write_to_file",
            "FileWriteToolkit",
            {"paths": ["one", "two"]},
            "deny",
        ),
        ("other", "FileToolkit", {"path": "unknown.txt"}, "deny"),
        ("delete_file", "FileToolkit", {"path": "report.txt"}, "deny"),
        ("execute_command", "TerminalToolkit", {"command": "pwd"}, "deny"),
        ("execute_command", "TerminalToolkit", {"command": "pwd"}, "desktop"),
    ],
)
def test_cli_only_commits_one_time_decisions(
    home, monkeypatch, tool, toolkit, arguments, outcome
):
    from app.permission_policy import (
        PermissionPolicyService,
        build_tool_action_descriptor,
    )
    from app.run_journal.store import SQLiteRunJournal
    from app.run_policy import ToolSafetyClass

    token = _enable(monkeypatch)
    app = FastAPI()
    app.include_router(run_controller.router)
    client = TestClient(
        app, client=("127.0.0.1", 50000), headers={CLI_TOKEN_HEADER: token}
    )
    with (
        SQLiteRunJournal(home / "test.sqlite3") as journal,
        patch.object(
            run_controller, "get_default_run_journal", return_value=journal
        ),
    ):
        journal.ensure_run(run_id="run-1", project_id="project-1")
        attempt = journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
        )
        descriptor = build_tool_action_descriptor(
            action_id="action-1",
            tool_name=tool,
            toolkit_name=toolkit,
            safety_class=ToolSafetyClass.UNSAFE_WRITE,
            arguments=arguments,
            run_id="run-1",
            attempt_id=attempt.attempt_id,
            environment_spec_digest="e" * 64,
            idempotency_key=None,
            workspace_root=home / "workspace",
        )
        PermissionPolicyService(journal).evaluate_and_request_approval(
            descriptor,
            space_id="test-space",
            prompt={"title": "Review action"},
            approval_id="ap-1",
        )
        path = "/runs/run-1/interactions"
        item = client.get(path).json()["interactions"][0]
        assert item["request"]["allowed_scopes"] == ["once"]
        assert item["request"]["action"] == descriptor.persistence_payload()
        assert item["cli_can_approve"] is (outcome == "approve")
        body = {
            "decision_request_id": "cli-request",
            "expected_version": 0,
            "action_digest": descriptor.action_digest,
            "actor_type": "user",
            "actor_id": "other",
            "source": "remote_control",
        }
        if outcome == "approve":
            extra = {"decision": "approved", "actor_type": "user"}
            invalid = client.post(
                path + "/ap-1/decisions", json={**body, "decision": extra}
            )
            assert invalid.status_code == 422
            assert journal.list_human_interaction_decisions("ap-1") == []
        for scope in ("run", "space", "once"):
            decision = {"decision": "approved", "scope": scope}
            response = client.post(
                path + "/ap-1/decisions", json={**body, "decision": decision}
            )
            if scope != "once" or outcome != "approve":
                assert response.status_code == 403
                assert journal.list_human_interaction_decisions("ap-1") == []
                assert journal.get_run("run-1").status == "waiting_for_user"
                continue
            assert response.status_code == 200
            assert response.json()["response"] == decision
        if outcome == "desktop":
            monkeypatch.setenv("EIGENT_LOCAL_CONTROL_CAPABILITY", "secret-1")
            desktop = TestClient(
                app,
                client=("127.0.0.1", 50000),
                headers={LOCAL_CONTROL_CAPABILITY_HEADER: "secret-1"},
            )
            record = desktop.get(path).json()["interactions"][0]
            assert "cli_can_approve" not in record
            response = desktop.post(
                path + "/ap-1/decisions",
                json={
                    "decision_request_id": "desktop-request",
                    "expected_version": 0,
                    "action_digest": descriptor.action_digest,
                    "decision": {"decision": "approved", "scope": "once"},
                },
            )
            assert response.status_code == 200
            assert response.json()["response"]["decision"] == "approved"
            return
        if outcome == "deny":
            decision = {"decision": "rejected", "scope": "once"}
            response = client.post(
                path + "/ap-1/decisions", json={**body, "decision": decision}
            )
            assert response.status_code == 200
            assert response.json()["response"] == decision
        (recorded,) = journal.list_human_interaction_decisions("ap-1")
        assert recorded.actor_id == "cli" and recorded.actor_type == "system"
        assert recorded.source == "desktop"
        assert journal.get_run("run-1").status == "running"
        assert journal.get_run_attempt(attempt.attempt_id).status == "running"


@pytest.mark.parametrize(
    "update",
    [
        {},
        {"risk_tags": None},
        {"risk_tags": ["unknown"]},
        {"risk_tags": [], "target_resources": []},
        {"risk_tags": [], "target_resources": ["one", "two"]},
        {"risk_tags": [], "normalized_arguments": {"truncated": True}},
        {"risk_tags": [], "operation": "unknown"},
    ],
)
def test_cli_requires_an_explicitly_classified_file_write(update):
    action = {
        "operation": "filesystem.write",
        "tool_name": "write_file",
        "target_resources": ["one"],
        "normalized_arguments": {"path": "one"},
        **update,
    }
    assert not run_controller._cli_can_approve({"action": action})


def test_read_only_cli_grant_is_pinned_at_startup(home, monkeypatch):
    monkeypatch.setenv("EIGENT_CLI_SCOPES", "read")
    token = _enable(monkeypatch)
    try:
        monkeypatch.setenv(
            "EIGENT_CLI_SCOPES", "read,dispatch,decide,cancel,shutdown"
        )
        app = _app()
        for scope in ("dispatch", "decide", "cancel", "shutdown"):

            @allow_cli_token(scope)
            async def action(request: Request):
                return await require_local_control_principal(request)

            app.add_api_route("/" + scope, action, methods=["POST"])
        client = TestClient(
            app, client=("127.0.0.1", 50000), headers={CLI_TOKEN_HEADER: token}
        )
        assert client.get("/run-control").status_code == 200
        for scope in ("dispatch", "decide", "cancel", "shutdown"):
            assert client.post("/" + scope).status_code == 403
        monkeypatch.setenv("EIGENT_CLI_SCOPES", "unknown")
        assert not initialize_cli_access(UVICORN_ARGV)
        assert cli_access.current_cli_token() is None
    finally:
        monkeypatch.delenv("EIGENT_CLI_SCOPES", raising=False)
        _enable(monkeypatch)
        shutdown_cli_access()
