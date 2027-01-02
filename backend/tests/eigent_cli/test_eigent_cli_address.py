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
"""The ``eigent`` CLI against an Eigent chosen by its address."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx
import pytest

from eigent_cli import main as cli_main
from eigent_cli.client import (
    BRAIN_ACCESS_TOKEN_HEADER,
    CLI_TOKEN_HEADER,
    AddressConnection,
    BrainClient,
    CliError,
    resolve_connection,
    targets_address,
)
from eigent_cli.discovery import CHALLENGE_HEADER
from eigent_cli.main import run

URL = "https://eigent.example"
ACCESS_TOKEN = "access-token-" + "s" * 30
HEALTH = {
    "status": "ok",
    "service": "eigent",
    "version": "1.2.3",
    "protocol_version": 1,
}


class FakeRemote:
    """An Eigent on another machine that needs its access token."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.health: tuple[int, Any] = (200, HEALTH)
        self.token = ACCESS_TOKEN
        self.interactions: list[dict[str, Any]] = []
        self.decisions: list[dict[str, Any]] = []
        self.tasks: list[dict[str, Any]] = []

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path = request.url.path
        assert CLI_TOKEN_HEADER not in request.headers
        assert CHALLENGE_HEADER not in request.headers
        if path == "/health" and BRAIN_ACCESS_TOKEN_HEADER not in (
            request.headers
        ):
            status, body = self.health
            return httpx.Response(status, json=body)
        presented = request.headers.get(BRAIN_ACCESS_TOKEN_HEADER)
        if presented != self.token:
            code = (
                "brain_access_token_invalid"
                if presented
                else "brain_access_token_required"
            )
            return httpx.Response(
                401,
                json={
                    "detail": {
                        "code": code,
                        "message": "The access token does not match "
                        "this Eigent.",
                    }
                },
            )
        if path == "/health":
            return httpx.Response(200, json=HEALTH)
        if path == "/runs/attention":
            return httpx.Response(200, json=[])
        if path == "/v1/tasks" and request.method == "POST":
            self.tasks.append(json.loads(request.content))
            return httpx.Response(
                202,
                json={
                    "task_id": "run-1",
                    "run_id": "run-1",
                    "project_id": "cli-1",
                    "status": "started",
                },
            )
        if path == "/runs/run-1/interactions":
            return httpx.Response(
                200,
                json={"run_id": "run-1", "interactions": self.interactions},
            )
        if path.startswith("/runs/run-1/interactions/"):
            body = json.loads(request.content)
            self.decisions.append(body)
            return httpx.Response(
                200,
                json={
                    "status": "resolved",
                    "interaction_id": path.split("/")[-2],
                    "action_digest": body.get("action_digest"),
                    "response": body["decision"],
                },
            )
        return httpx.Response(404, json={"detail": f"no route {path}"})

    def sent_with_token(self) -> list[str]:
        return [
            request.url.path
            for request in self.requests
            if BRAIN_ACCESS_TOKEN_HEADER in request.headers
        ]


@pytest.fixture
def remote(tmp_path, monkeypatch) -> FakeRemote:
    # No Eigent has published itself on this computer.
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    for name in (
        "EIGENT_BRAIN_URL",
        "EIGENT_CLI_TOKEN",
        "EIGENT_AGENT_PROCESS",
    ):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("EIGENT_BRAIN_ACCESS_TOKEN", ACCESS_TOKEN)
    monkeypatch.setattr(cli_main, "_warned_unencrypted", False)
    monkeypatch.setattr(cli_main.time, "sleep", lambda _seconds: None)
    fake = FakeRemote()
    monkeypatch.setattr(
        httpx.HTTPTransport,
        "handle_request",
        lambda _transport, request: fake.handle(request),
    )
    return fake


def _approval() -> dict[str, Any]:
    # What an Eigent returns to a caller that holds its access token: it
    # states no limit for the command line.
    return {
        "interaction_id": "ap-1",
        "interaction_type": "approval",
        "status": "requested",
        "version": 1,
        "action_digest": "d" * 64,
        "request": {
            "allowed_scopes": ["once", "run"],
            "action": {"operation": "shell.execute", "tool_name": "shell"},
        },
        "options": [],
    }


# ------------------------------------------------------------- connection


def test_an_address_and_a_token_from_the_environment_reach_it(remote, capsys):
    assert run(["--url", URL, "status"]) == 0

    assert f"Eigent 1.2.3 at {URL}: ok" in capsys.readouterr().out
    # One unauthenticated health check, then the token on every request.
    assert [r.url.path for r in remote.requests] == [
        "/health",
        "/health",
        "/runs/attention",
    ]
    assert remote.sent_with_token() == ["/health", "/runs/attention"]
    assert remote.requests[1].headers["X-Channel"] == "cli"
    assert all(str(r.url).startswith(URL) for r in remote.requests)


def test_the_address_can_come_from_the_environment(remote, monkeypatch):
    monkeypatch.setenv("EIGENT_BRAIN_URL", URL + "/")

    assert run(["status"]) == 0
    assert remote.sent_with_token() == ["/health", "/runs/attention"]


def test_the_token_can_come_from_a_file(remote, monkeypatch, tmp_path):
    monkeypatch.delenv("EIGENT_BRAIN_ACCESS_TOKEN")
    token_file = tmp_path / "token"
    token_file.write_text(ACCESS_TOKEN + "\n", encoding="utf-8")

    assert run(["--url", URL, "--token-file", str(token_file), "status"]) == 0
    assert remote.sent_with_token() == ["/health", "/runs/attention"]


def test_an_empty_or_missing_token_file_is_refused(
    remote, monkeypatch, tmp_path, capsys
):
    empty = tmp_path / "empty"
    empty.write_text("\n", encoding="utf-8")

    assert run(["--url", URL, "--token-file", str(empty), "status"]) == 7
    assert "is empty" in capsys.readouterr().err
    missing = str(tmp_path / "missing")
    assert run(["--url", URL, "--token-file", missing, "status"]) == 7
    assert "Cannot read the access token file" in capsys.readouterr().err
    assert remote.requests == []


def test_no_token_is_refused_before_anything_is_sent(
    remote, monkeypatch, capsys
):
    monkeypatch.delenv("EIGENT_BRAIN_ACCESS_TOKEN")

    assert run(["--url", URL, "status"]) == 7

    err = capsys.readouterr().err
    assert "needs its access token" in err
    assert "EIGENT_BRAIN_ACCESS_TOKEN" in err and "--token-file" in err
    assert remote.requests == []


def test_a_wrong_token_is_refused_in_plain_words(remote, monkeypatch, capsys):
    monkeypatch.setenv("EIGENT_BRAIN_ACCESS_TOKEN", "wrong-token-value")

    assert run(["--url", URL, "status"]) == 7

    captured = capsys.readouterr()
    assert (
        "Eigent refused the request: The access token does not match "
        "this Eigent." in captured.err
    )
    assert "wrong-token-value" not in captured.err + captured.out


@pytest.mark.parametrize(
    "address",
    [
        "eigent.example",
        "ftp://eigent.example",
        "https://user:secret@eigent.example",
        "https://eigent.example?next=https://other.example",
        "https://eigent.example#fragment",
        "https://",
    ],
)
def test_an_unusable_address_is_refused(remote, address, capsys):
    assert run(["--url", address, "status"]) == 7

    assert "not a usable address" in capsys.readouterr().err
    assert remote.requests == []


def test_the_token_is_only_sent_where_an_eigent_answers(remote, capsys):
    for answer in [
        (200, {"status": "ok", "service": "something-else"}),
        (200, ["not", "an", "object"]),
        (404, {"detail": "Not Found"}),
        (302, {}),
    ]:
        remote.requests.clear()
        remote.health = answer

        assert run(["--url", URL, "status"]) == 7

        assert "did not answer like an Eigent" in capsys.readouterr().err
        assert remote.sent_with_token() == []


def test_the_token_is_never_sent_to_another_address(remote):
    connection = resolve_connection(URL)
    assert isinstance(connection, AddressConnection)

    with BrainClient(connection) as client:
        assert client.get("/runs/attention") == []
        with pytest.raises(CliError, match="Unexpected Eigent address"):
            client.get("https://other.example/runs/attention")
        with pytest.raises(CliError, match="Unexpected Eigent address"):
            client.get("http://eigent.example/runs/attention")

    assert all(r.url.host == "eigent.example" for r in remote.requests)


def test_an_eigent_of_another_protocol_gets_no_token(remote, capsys):
    remote.health = (200, {**HEALTH, "protocol_version": 2})

    assert run(["--url", URL, "status"]) == 7

    assert "newer than this command line" in capsys.readouterr().err
    assert remote.sent_with_token() == []


def test_the_token_is_never_printed(remote, capsys, tmp_path):
    connection = resolve_connection(URL)
    assert ACCESS_TOKEN not in repr(connection)
    assert ACCESS_TOKEN not in str(connection)

    run(["--url", URL, "--json", "status"])
    run(["--url", URL, "status"])
    run(["--url", URL, "show", "missing-task"])
    remote.token = "rotated"
    run(["--url", URL, "status"])
    remote.health = (500, {})
    run(["--url", URL, "status"])

    captured = capsys.readouterr()
    assert ACCESS_TOKEN not in captured.out + captured.err


def test_the_cli_token_of_this_computer_is_never_used(remote, monkeypatch):
    monkeypatch.setattr(
        "eigent_cli.client._read_token_file", lambda: pytest.fail("read token")
    )

    assert targets_address(URL) is True
    assert run(["--url", URL, "status"]) == 0


def test_a_plain_http_address_on_the_network_warns_once(remote, capsys):
    assert run(["--url", "http://192.168.1.20:5001", "status"]) == 0
    assert "is not encrypted" in capsys.readouterr().err

    assert run(["--url", "http://192.168.1.20:5001", "status"]) == 0
    assert "is not encrypted" not in capsys.readouterr().err


@pytest.mark.parametrize(
    "address", [URL, "http://127.0.0.1:5001", "http://localhost:5001"]
)
def test_an_encrypted_or_local_address_does_not_warn(remote, capsys, address):
    assert run(["--url", address, "status"]) == 0
    assert "is not encrypted" not in capsys.readouterr().err


# ------------------------------------------------------------------ tasks


def test_run_gives_the_folder_and_files_as_typed(remote):
    # They are paths on the machine of that Eigent, not on this computer.
    code = run(
        [
            "--url", URL, "run", "List the files",
            "--space", "/srv/work/repo",
            "--attach", "/srv/work/notes.txt",
            "--detach",
        ]
    )  # fmt: skip

    assert code == 0
    assert remote.tasks == [
        {
            "prompt": "List the files",
            "space_root_path": "/srv/work/repo",
            "session_mode": "single-agent",
            "attachments": ["/srv/work/notes.txt"],
            "request_id": remote.tasks[0]["request_id"],
        }
    ]


@pytest.mark.parametrize(
    "space",
    ["/srv/work/repo", "C:\\Users\\me\\work", "\\\\server\\share\\work"],
)
def test_a_full_path_of_either_system_is_sent_as_typed(remote, space):
    # That Eigent may run on Windows while this computer does not.
    assert run(["--url", URL, "run", "hi", "--space", space, "--detach"]) == 0
    assert remote.tasks[0]["space_root_path"] == space


@pytest.mark.parametrize(
    "option, value",
    [
        ("--space", "."),
        ("--space", "work/repo"),
        ("--space", "C:work"),
        ("--attach", "notes.txt"),
        ("--attach", "./notes.txt"),
    ],
)
def test_a_relative_path_is_refused_before_anything_is_sent(
    remote, capsys, option, value
):
    # That Eigent would read it from its own working folder, usually its
    # program folder, and the Task would work there.
    args = ["--url", URL, "run", "hi", "--detach"]
    if option == "--space":
        args += ["--space", value]
    else:
        args += ["--space", "/srv/work", "--attach", value]

    assert run(args) == 2
    assert remote.requests == []
    assert "not a full path" in capsys.readouterr().err


def test_send_refuses_a_relative_attachment(remote, capsys):
    code = run(["--url", URL, "send", "cli-1", "hi", "--attach", "notes.txt"])

    assert code == 2
    assert remote.requests == []
    assert "not a full path" in capsys.readouterr().err


def test_run_never_starts_a_background_eigent_for_an_address(
    remote, monkeypatch, capsys
):
    def refuse(_transport, request):
        raise httpx.ConnectError("refused", request=request)

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", refuse)
    monkeypatch.setattr(
        cli_main.background,
        "start_background",
        lambda *args: pytest.fail("started a local Eigent"),
    )

    assert run(["--url", URL, "run", "hi", "--space", "/srv/work"]) == 7
    assert "Cannot reach the requested Eigent" in capsys.readouterr().err


def test_approve_is_decided_by_that_eigent(remote, capsys):
    remote.interactions = [_approval()]

    code = run(
        [
            "--url", URL, "approve", "run-1",
            "--interaction", "ap-1",
            "--action-digest", "d" * 64,
        ]
    )  # fmt: skip

    assert code == 0
    assert remote.decisions[0]["decision"] == {
        "decision": "approved",
        "scope": "once",
    }
    assert remote.decisions[0]["action_digest"] == "d" * 64
    # Recorded as a command line decision, as the Eigent on this computer
    # records it, not as answered in the desktop app.
    assert remote.decisions[0]["actor_type"] == "system"
    assert remote.decisions[0]["actor_id"] == "cli"
    assert "source" not in remote.decisions[0]
    assert "Approved." in capsys.readouterr().out


def test_brain_start_and_stop_manage_this_computer_only(remote, capsys):
    assert run(["--url", URL, "brain", "start"]) == 2
    assert run(["--url", URL, "brain", "stop"]) == 2

    assert "manages the Eigent on this computer" in capsys.readouterr().err
    assert remote.requests == []
