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
"""The ``eigent`` CLI against a fake Brain."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any

import httpx
import pytest

from eigent_cli import main as cli_main
from eigent_cli.client import (
    CLI_TOKEN_HEADER,
    BrainClient,
    CliError,
    Connection,
    parse_sse,
    process_is_alive,
    resolve_connection,
)
from eigent_cli.discovery import CHALLENGE_HEADER, PROOF_HEADER, instance_proof
from eigent_cli.main import Context, run
from eigent_cli.render import render_event

TOKEN = "t" * 43


def _sse(name: str, data: dict[str, Any], event_id: int | None = None) -> str:
    lines = [f"id: {event_id}"] if event_id is not None else []
    lines += [f"event: {name}", "data: " + json.dumps(data)]
    return "\n".join(lines) + "\n\n"


def _event(sequence: int, event_type: str, **payload: Any) -> dict[str, Any]:
    return {
        "schema_version": 1,
        "event_id": f"ev-{sequence}",
        "project_id": "proj-1",
        "run_id": "run-1",
        "sequence": sequence,
        "run_sequence": sequence,
        "event_type": event_type,
        "legacy_step": None,
        "payload": payload,
        "origin": "local",
    }


class FakeBrain:
    """Routes requests the way the Brain's Run API answers them."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.run_status = "running"
        self.interactions: list[dict[str, Any]] = []
        self.streams: list[str] = []
        self.decisions: list[dict[str, Any]] = []
        self.receipt_override: dict[str, Any] = {}
        self.cancels: list[dict[str, Any]] = []
        self.error: tuple[int, dict[str, Any]] | None = None
        # None: an Eigent from before the health check stated its versions.
        self.health: dict[str, Any] | None = None

    def handler(self, request: httpx.Request) -> httpx.Response:
        if CHALLENGE_HEADER in request.headers:
            assert request.url.path == "/health"
            assert "X-Eigent-CLI-Token" not in request.headers
            proof = instance_proof(
                TOKEN,
                request.headers[CHALLENGE_HEADER],
                os.getpid(),
                request.url.port,
            )
            return httpx.Response(
                200, headers={PROOF_HEADER: proof}, json=self.health
            )
        self.requests.append(request)
        if self.error is not None:
            status, body = self.error
            return httpx.Response(status, json=body)
        path = request.url.path
        if path == "/health":
            return httpx.Response(200, json=self.health or {"status": "ok"})
        if path == "/runs/attention":
            return httpx.Response(
                200, json=[{"project_id": "proj-1", "state": "waiting"}]
            )
        if path == "/runs":
            return httpx.Response(
                200,
                json={
                    "project_id": "proj-1",
                    "runs": [
                        {
                            "run_id": "run-1",
                            "project_id": "proj-1",
                            "status": self.run_status,
                            "updated_at": 1_700_000_000.0,
                        }
                    ],
                },
            )
        if path == "/runs/run-1":
            return httpx.Response(
                200,
                json={
                    "run_id": "run-1",
                    "project_id": "proj-1",
                    "status": self.run_status,
                    "attempts": [{}],
                    "created_at": 1_700_000_000.0,
                    "updated_at": 1_700_000_100.0,
                },
            )
        if path == "/v1/tasks/run-1":
            return httpx.Response(200, json={"queued": False})
        if path == "/runs/run-1/interactions":
            return httpx.Response(
                200,
                json={"run_id": "run-1", "interactions": self.interactions},
            )
        if path == "/runs/run-1/stream":
            body = self.streams.pop(0) if self.streams else ""
            return httpx.Response(
                200,
                content=body.encode(),
                headers={"content-type": "text/event-stream"},
            )
        if path.startswith("/runs/run-1/interactions/"):
            body = json.loads(request.content)
            self.decisions.append({"path": path, **body})
            return httpx.Response(
                200,
                json={
                    "status": "resolved",
                    "interaction_id": path.split("/")[-2],
                    "action_digest": body.get("action_digest"),
                    "response": body["decision"],
                    **self.receipt_override,
                },
            )
        if path == "/runs/run-1/cancel":
            self.cancels.append(json.loads(request.content))
            self.run_status = "cancelled"
            return httpx.Response(200, json={"status": "cancelled"})
        return httpx.Response(404, json={"detail": f"no route {path}"})


@pytest.fixture
def brain() -> FakeBrain:
    return FakeBrain()


def _run(
    brain: FakeBrain, *args: str, as_json: bool = False
) -> tuple[int, Context]:
    ctx = Context(url=None, as_json=as_json)
    ctx.client_factory = lambda: BrainClient(
        Connection(
            base_url="http://127.0.0.1:5001", token=TOKEN, pid=os.getpid()
        ),
        transport=httpx.MockTransport(brain.handler),
    )
    return run(list(args), obj=ctx), ctx


@pytest.fixture(autouse=True)
def no_sleep(monkeypatch):
    monkeypatch.setattr(cli_main.time, "sleep", lambda _seconds: None)


# ------------------------------------------------------------ connection


def test_connection_reads_what_the_brain_published(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.delenv("EIGENT_BRAIN_URL", raising=False)
    monkeypatch.delenv("EIGENT_CLI_TOKEN", raising=False)
    cli_dir = tmp_path / ".eigent" / "cli"
    cli_dir.mkdir(parents=True)
    (cli_dir / "brain.json").write_text(
        json.dumps({"host": "127.0.0.1", "port": 5007, "pid": os.getpid()}),
        encoding="utf-8",
    )
    (cli_dir / "token").write_text(TOKEN + "\n", encoding="utf-8")

    connection = resolve_connection()

    assert connection.base_url == "http://127.0.0.1:5007"
    assert connection.token == TOKEN


def test_connection_explains_how_to_turn_cli_access_on(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.delenv("EIGENT_BRAIN_URL", raising=False)

    with pytest.raises(CliError) as exc_info:
        resolve_connection()

    assert exc_info.value.exit_code == 7
    assert "EIGENT_CLI_ACCESS=1" in exc_info.value.message


def test_connection_ignores_an_address_whose_process_is_gone(
    tmp_path, monkeypatch
):
    # The app's backend is killed on quit (taskkill on Windows), so it cannot
    # remove its brain.json. A file left by a dead process means no Eigent.
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.delenv("EIGENT_BRAIN_URL", raising=False)
    cli_dir = tmp_path / ".eigent" / "cli"
    cli_dir.mkdir(parents=True)
    dead = subprocess.Popen([sys.executable, "-c", "pass"])
    dead.wait()
    (cli_dir / "brain.json").write_text(
        json.dumps({"host": "127.0.0.1", "port": 5001, "pid": dead.pid}),
        encoding="utf-8",
    )

    with pytest.raises(CliError) as exc_info:
        resolve_connection()

    assert exc_info.value.exit_code == 7
    assert "EIGENT_CLI_ACCESS=1" in exc_info.value.message


def test_connection_keeps_an_address_whose_process_runs(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.delenv("EIGENT_BRAIN_URL", raising=False)
    monkeypatch.delenv("EIGENT_CLI_TOKEN", raising=False)
    cli_dir = tmp_path / ".eigent" / "cli"
    cli_dir.mkdir(parents=True)
    (cli_dir / "brain.json").write_text(
        json.dumps({"host": "127.0.0.1", "port": 5007, "pid": os.getpid()}),
        encoding="utf-8",
    )

    (cli_dir / "token").write_text(TOKEN, encoding="utf-8")
    assert resolve_connection().base_url == "http://127.0.0.1:5007"
    assert resolve_connection("http://127.0.0.1:5007/").pid == os.getpid()
    assert TOKEN not in repr(resolve_connection())


def test_process_is_alive():
    assert process_is_alive(os.getpid())
    assert not process_is_alive(0)
    assert not process_is_alive(-1)


def test_requests_identify_the_cli(brain):
    code, _ = _run(brain, "status")

    assert code == 0
    request = brain.requests[0]
    assert request.headers[CLI_TOKEN_HEADER] == TOKEN
    assert request.headers["X-Channel"] == "cli"
    assert "X-Eigent-Brain-Token" not in request.headers


def test_requests_carry_the_access_token_of_a_standalone_brain(
    brain, monkeypatch
):
    monkeypatch.setenv("EIGENT_BRAIN_ACCESS_TOKEN", " brain-token\n")

    code, _ = _run(brain, "status")

    assert code == 0
    request = brain.requests[0]
    assert request.headers["X-Eigent-Brain-Token"] == "brain-token"
    assert request.headers[CLI_TOKEN_HEADER] == TOKEN


def test_refused_cli_access_exits_7_with_a_hint(brain, capsys):
    brain.error = (
        403,
        {"detail": {"code": "cli_access_disabled", "message": "off"}},
    )

    code, _ = _run(brain, "status")

    assert code == 7
    assert "EIGENT_CLI_ACCESS=1" in capsys.readouterr().err


@pytest.mark.parametrize(
    ("status", "code"),
    [
        (409, "account_sign_in_required"),
        (409, "account_sign_in_expired"),
        (409, "account_server_not_allowed"),
        (503, "account_server_unreachable"),
    ],
)
def test_a_task_refused_for_its_sign_in_exits_7_with_the_reason(
    brain, capsys, tmp_path, status, code
):
    brain.error = (
        status,
        {"detail": {"code": code, "message": "Sign in with: eigent login"}},
    )

    exit_code, _ = _run(brain, "run", "hello", "--space", str(tmp_path))

    assert exit_code == 7
    err = capsys.readouterr().err
    assert "Sign in with: eigent login" in err
    # The reason as given: not a server error to report, not a retry.
    assert "HTTP" not in err
    assert len(brain.requests) == 1


@pytest.mark.parametrize(
    ("status", "code"),
    [
        (402, "account_no_credits"),
        (402, "account_trial_limit"),
        (422, "cloud_model_not_found"),
    ],
)
def test_a_task_refused_for_the_account_or_model_is_an_ordinary_failure(
    brain, capsys, tmp_path, status, code
):
    brain.error = (
        status,
        {"detail": {"code": code, "message": "See: eigent models"}},
    )

    exit_code, _ = _run(brain, "run", "hello", "--space", str(tmp_path))

    assert exit_code == 1
    assert "See: eigent models" in capsys.readouterr().err
    assert len(brain.requests) == 1


def test_unreachable_brain_exits_7(capsys):
    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    ctx = Context(url=None, as_json=False)
    ctx.client_factory = lambda: BrainClient(
        Connection(
            base_url="http://127.0.0.1:5001", token=TOKEN, pid=os.getpid()
        ),
        transport=httpx.MockTransport(refuse),
    )

    assert run(["status"], obj=ctx) == 7
    assert "Cannot reach Eigent" in capsys.readouterr().err


# -------------------------------------------------------------- versions


def test_status_names_the_version_of_a_matching_eigent(brain, capsys):
    brain.health = {"status": "ok", "version": "1.2.3", "protocol_version": 1}

    code, _ = _run(brain, "status")

    assert code == 0
    assert "Eigent 1.2.3 at http://127.0.0.1:5001: ok" in (
        capsys.readouterr().out
    )


@pytest.mark.parametrize(
    ("protocol", "words"),
    [(2, "newer than this command line"), (0, "older than this command line")],
)
def test_an_eigent_of_another_protocol_is_refused_in_plain_words(
    brain, capsys, protocol, words
):
    brain.health = {
        "status": "ok",
        "version": "9.0.0",
        "protocol_version": protocol,
    }

    code, _ = _run(brain, "status")

    assert code == 7
    err = capsys.readouterr().err
    assert "Eigent 9.0.0 at http://127.0.0.1:5001" in err
    assert words in err
    # Nothing but the health check reached it.
    assert brain.requests == []


def test_stop_reaches_an_eigent_of_another_protocol(brain):
    brain.health = {"status": "ok", "protocol_version": 2}

    code, _ = _run(brain, "stop", "run-1")

    assert code == 0
    assert len(brain.cancels) == 1


# -------------------------------------------------------------- listing


def test_status_lists_sessions_waiting_for_you(brain, capsys):
    code, _ = _run(brain, "status")

    assert code == 0
    out = capsys.readouterr().out
    assert "ok" in out
    assert "Session proj-1: waiting for you" in out


def test_tasks_lists_active_tasks_across_sessions(brain, capsys):
    brain.run_status = "waiting_for_user"

    code, _ = _run(brain, "tasks")

    assert code == 0
    assert "run-1" in capsys.readouterr().out
    runs_request = next(r for r in brain.requests if r.url.path == "/runs")
    assert runs_request.url.params.get_list("status") == [
        "pending",
        "running",
        "waiting_for_user",
    ]


def test_tasks_in_a_session_lists_its_queued_tasks(brain, capsys):
    answer = brain.handler

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/tasks":
            brain.requests.append(request)
            return httpx.Response(
                200,
                json={
                    "tasks": [
                        {
                            "task_id": "queued-1",
                            "run_id": "queued-1",
                            "project_id": "proj-1",
                            "status": "queued",
                            "paused_reason": "Restore the model settings.",
                            "updated_at": 1_700_000_200.0,
                        }
                    ]
                },
            )
        return answer(request)

    brain.handler = handler

    code, _ = _run(brain, "tasks", "--session", "proj-1")

    assert code == 0
    out = capsys.readouterr().out
    assert "queued-1" in out and "Queued" in out
    assert "Paused. Restore the model settings." in out
    assert "run-1" in out
    queued_request = next(
        r for r in brain.requests if r.url.path == "/v1/tasks"
    )
    assert queued_request.url.params["session"] == "proj-1"


def test_tasks_still_lists_runs_when_the_queue_cannot_be_read(brain, capsys):
    # FakeBrain answers 404 for /v1/tasks, like an Eigent without the list.
    code, _ = _run(brain, "tasks", "--session", "proj-1")

    assert code == 0
    assert "run-1" in capsys.readouterr().out


def test_show_prints_pending_requests(brain, capsys):
    brain.run_status = "waiting_for_user"
    brain.interactions = [
        {
            "interaction_id": "hi-1",
            "interaction_type": "question",
            "version": 1,
            "request": {"question": "Which folder?"},
            "options": [],
        }
    ]

    code, _ = _run(brain, "show", "run-1")

    assert code == 0
    out = capsys.readouterr().out
    assert "Waiting for you" in out
    assert "Question [hi-1]: Which folder?" in out


# --------------------------------------------------------------- follow


def test_follow_prints_the_timeline_and_exits_with_the_outcome(brain, capsys):
    brain.streams = [
        _sse("run_event", _event(1, "user.message", content="Hi"), 1)
        + _sse("replay_caught_up", {"run_id": "run-1", "after_sequence": 1})
        + _sse("heartbeat", {"run_id": "run-1"})
        + _sse(
            "run_event",
            _event(
                2,
                "tool.completed",
                display_title="Read files",
                display_summary="2 files",
            ),
            2,
        )
        + _sse("run_event", _event(3, "assistant.final", message="Done."), 3)
    ]

    def finish(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/runs/run-1/stream":
            brain.run_status = "completed"
        return brain.handler(request)

    ctx = Context(url=None, as_json=False)
    ctx.client_factory = lambda: BrainClient(
        Connection(
            base_url="http://127.0.0.1:5001", token=TOKEN, pid=os.getpid()
        ),
        transport=httpx.MockTransport(finish),
    )
    brain.streams[0] += _sse(
        "run_event", _event(4, "run.completed", terminal_reason="completed"), 4
    )

    code = run(["follow", "run-1", "--keep-waiting"], obj=ctx)

    assert code == 0
    out = capsys.readouterr().out
    assert "You: Hi" in out
    assert "Read files — 2 files" in out
    assert "Eigent: Done." in out
    assert "Task completed" in out


def test_follow_reconnects_from_the_last_sequence(brain, capsys):
    brain.streams = [
        _sse("run_event", _event(1, "user.message", content="Hi"), 1)
        + _sse(
            "run_event", _event(2, "plan.updated", display_title="Plan"), 2
        ),
        _sse("run_event", _event(3, "run.failed", message="boom"), 3),
    ]
    original = brain.handler

    def fail_on_second_stream(request: httpx.Request) -> httpx.Response:
        streams = [r for r in brain.requests if r.url.path.endswith("stream")]
        if request.url.path.endswith("stream") and len(streams) == 1:
            brain.run_status = "failed"
        return original(request)

    ctx = Context(url=None, as_json=False)
    ctx.client_factory = lambda: BrainClient(
        Connection(
            base_url="http://127.0.0.1:5001", token=TOKEN, pid=os.getpid()
        ),
        transport=httpx.MockTransport(fail_on_second_stream),
    )

    code = run(["follow", "run-1", "--keep-waiting"], obj=ctx)

    assert code == 1
    stream_requests = [
        r for r in brain.requests if r.url.path == "/runs/run-1/stream"
    ]
    assert len(stream_requests) == 2
    assert stream_requests[1].url.params["after_sequence"] == "2"
    assert stream_requests[1].headers["Last-Event-ID"] == "2"
    assert "Task failed" in capsys.readouterr().out


def test_follow_exits_3_when_a_task_waits_and_no_one_is_attached(
    brain, capsys
):
    brain.run_status = "waiting_for_user"
    brain.interactions = [
        {
            "interaction_id": "ap-1",
            "interaction_type": "approval",
            "version": 2,
            "action_digest": "d" * 64,
            "request": {
                "prompt": "Run rm -rf build",
                "allowed_scopes": ["once"],
            },
            "options": [],
        }
    ]
    brain.streams = [
        _sse(
            "run_event",
            _event(1, "approval.requested", approval_id="ap-1", prompt="x"),
            1,
        )
    ]

    code, _ = _run(brain, "follow", "run-1", "--exit-when-waiting")

    assert code == 3
    err = capsys.readouterr().err
    assert "Approval needed [ap-1]: Run rm -rf build" in err
    assert "Desktop approval" in err and "stop the Task" in err
    assert "d" * 64 in err
    assert "--interaction" in err and "--action-digest" in err


def test_follow_json_prints_events_unchanged(brain, capsys):
    brain.run_status = "cancelled"
    event = _event(1, "run.cancelled", reason="user_cancelled")
    brain.streams = [
        _sse("run_event", event, 1)
        + _sse("replay_caught_up", {"run_id": "run-1", "after_sequence": 1})
    ]

    code, _ = _run(brain, "follow", "run-1", as_json=True)

    assert code == 4
    lines = [
        json.loads(line)
        for line in capsys.readouterr().out.splitlines()
        if line
    ]
    assert lines[0] == event


def test_follow_reports_an_interrupted_task(brain):
    brain.run_status = "interrupted"
    brain.streams = [
        _sse("run_event", _event(1, "user.message", content="Hi"), 1)
        + _sse("runtime_detached", {"run_id": "run-1"})
    ]

    code, _ = _run(brain, "follow", "run-1", "--keep-waiting")

    assert code == 6


# ------------------------------------------------------- answer / approve


def test_answer_sends_the_reply_for_the_pending_question(brain, capsys):
    brain.interactions = [
        {
            "interaction_id": "hi-1",
            "interaction_type": "question",
            "version": 3,
            "status": "requested",
            "request": {"question": "Which folder?"},
        }
    ]

    code, _ = _run(brain, "answer", "run-1", "docs", "--interaction", "hi-1")

    assert code == 0
    decision = brain.decisions[0]
    assert decision["path"] == "/runs/run-1/interactions/hi-1/decisions"
    assert decision["decision"] == {"reply": "docs"}
    assert decision["expected_version"] == 3
    assert decision["decision_request_id"].startswith("cli-")
    assert "Answer sent." in capsys.readouterr().out


def test_answer_asks_which_question_when_there_are_several(brain, capsys):
    brain.interactions = [
        {"interaction_id": "hi-1", "interaction_type": "question"},
        {"interaction_id": "hi-2", "interaction_type": "question"},
    ]

    code, _ = _run(brain, "answer", "run-1", "docs")

    assert code == 1
    assert "--interaction" in capsys.readouterr().err
    assert brain.decisions == []


def _approval() -> dict[str, Any]:
    return {
        "interaction_id": "ap-1",
        "interaction_type": "approval",
        "status": "requested",
        "cli_can_approve": True,
        "version": 2,
        "action_digest": "d" * 64,
        "request": {
            "allowed_scopes": ["once", "run"],
            "action": {"target_resources": ["report.txt"]},
        },
    }


BOUND = ("--interaction", "ap-1", "--action-digest", "d" * 64)


def test_show_identifies_the_workspace_file_before_approval(brain, capsys):
    brain.run_status = "waiting_for_user"
    brain.interactions = [_approval()]
    assert _run(brain, "show", "run-1")[0] == 0
    out = capsys.readouterr().out
    assert 'Workspace file: "report.txt"' in out and "d" * 64 in out


def test_approve_sends_the_digest_and_scope(brain):
    brain.interactions = [_approval()]
    code, _ = _run(brain, "approve", "run-1", "--scope", "once", *BOUND)

    assert code == 0
    decision = brain.decisions[0]
    assert decision["decision"] == {"decision": "approved", "scope": "once"}
    assert decision["action_digest"] == "d" * 64
    assert decision["expected_version"] == 2


def test_cli_rejects_run_scope_even_when_desktop_offers_it(brain):
    brain.interactions = [_approval()]
    code, _ = _run(brain, "approve", "run-1", "--scope", "run", *BOUND)
    assert code == 1 and not brain.decisions


@pytest.mark.parametrize("availability", [False, None])
def test_desktop_only_actions_can_still_be_denied(brain, capsys, availability):
    brain.run_status = "waiting_for_user"
    interaction = _approval()
    if availability is None:
        interaction.pop("cli_can_approve")
    else:
        interaction["cli_can_approve"] = availability
    brain.interactions = [interaction]
    assert _run(brain, "show", "run-1")[0] == 0
    out = capsys.readouterr().out
    assert "Desktop approval" in out and "deny" in out and "stop" in out
    assert _run(brain, "approve", "run-1", *BOUND)[0] == 1
    assert "Desktop approval" in capsys.readouterr().err
    assert not brain.decisions
    assert _run(brain, "deny", "run-1", *BOUND)[0] == 0
    assert brain.decisions[0]["decision"]["decision"] == "rejected"


def test_answer_leaves_special_reviews_for_desktop(brain, capsys):
    brain.interactions = [
        {
            "interaction_id": "review-1",
            "interaction_type": "memory_change_review",
            "status": "requested",
        }
    ]
    code, _ = _run(
        brain, "answer", "run-1", "yes", "--interaction", "review-1"
    )
    assert code == 1 and not brain.decisions
    assert "Desktop review" in capsys.readouterr().err


def test_approve_help_explains_the_file_write_limit(brain, capsys):
    assert _run(brain, "approve", "--help")[0] == 0
    help_text = " ".join(capsys.readouterr().out.split())
    assert (
        "routine file write" in help_text and "Desktop approval" in help_text
    )


def test_agent_invocation_stops_before_any_requests(brain, monkeypatch):
    monkeypatch.setenv("EIGENT_AGENT_PROCESS", "1")
    code, _ = _run(brain, "approve", "run-1", *BOUND)
    assert code == 7 and not brain.requests


@pytest.mark.parametrize("verb", ["approve", "deny"])
@pytest.mark.parametrize(
    "args",
    [
        (),
        ("--interaction", "ap-1"),
        ("--action-digest", "d" * 64),
        ("--interaction", "ap-2", "--action-digest", "d" * 64),
        ("--interaction", "ap-1", "--action-digest", "e" * 64),
    ],
)
def test_script_must_review_the_same_request(brain, verb, args, monkeypatch):
    monkeypatch.setattr(cli_main, "_attached_to_terminal", lambda: False)
    brain.interactions = [_approval()]
    code, _ = _run(brain, verb, "run-1", *args)
    assert code == 1
    assert not brain.decisions


def test_terminal_review_is_explicit_and_defaults_to_no(brain, monkeypatch):
    monkeypatch.setattr(cli_main, "_attached_to_terminal", lambda: True)
    brain.interactions = [_approval()]
    confirmations = []

    def decline(prompt, **kwargs):
        confirmations.append((prompt, kwargs["default"]))
        raise cli_main.click.Abort()

    monkeypatch.setattr(cli_main.click, "confirm", decline)
    code, _ = _run(brain, "approve", "run-1")
    assert code == 130 and not brain.decisions
    assert len(confirmations) == 1 and confirmations[0][1] is False
    assert "workspace file write once" in confirmations[0][0]


@pytest.mark.parametrize("as_json", [True, False])
@pytest.mark.parametrize(
    ("verb", "override", "reason"),
    [
        ("approve", {"response": {"decision": "rejected"}}, "rejected"),
        ("deny", {"response": {"decision": "approved"}}, "approved"),
        (
            "approve",
            {"response": {"decision": "approved", "scope": "run"}},
            "scope 'run'",
        ),
        ("approve", {"status": "expired"}, "expired"),
        ("approve", {"status": "cancelled"}, "cancelled"),
        ("approve", {"action_digest": "b" * 64}, "action differs"),
        ("approve", {"interaction_id": "ap-2"}, "which request"),
        ("approve", {"response": None}, "verify"),
    ],
)
def test_conflicting_receipt_never_reports_success(
    brain, capsys, as_json, verb, override, reason
):
    brain.interactions = [_approval()]
    brain.receipt_override = override
    code, _ = _run(brain, verb, "run-1", *BOUND, as_json=as_json)
    out, err = capsys.readouterr()
    assert code == 1 and reason in err
    if as_json:
        assert json.loads(out).items() >= override.items()
    else:
        assert not out


class SlowBrain(FakeBrain):
    """Stops answering decisions for a while, as a busy event loop does."""

    def __init__(self, *, recorded: bool, silent_for: int) -> None:
        super().__init__()
        self.interactions = [_approval()]
        self.recorded = recorded
        self.silent_for = silent_for
        self.error_type: type[httpx.TransportError] = httpx.ReadTimeout

    def handler(self, request: httpx.Request) -> httpx.Response:
        if not request.url.path.endswith("/decisions"):
            return super().handler(request)
        if self.silent_for > 0:
            self.silent_for -= 1
            if self.recorded and not self.decisions:
                super().handler(request)
            raise self.error_type("no answer", request=request)
        if self.decisions:
            # The decision on record, never the repeated proposal.
            return httpx.Response(
                200,
                json={
                    "status": "resolved",
                    "interaction_id": "ap-1",
                    "action_digest": "d" * 64,
                    "response": self.decisions[0]["decision"],
                    **self.receipt_override,
                },
            )
        return super().handler(request)


def _decision_request_ids(brain: FakeBrain) -> set[str]:
    return {
        json.loads(request.content)["decision_request_id"]
        for request in brain.requests
        if request.url.path.endswith("/decisions")
    }


@pytest.mark.parametrize(
    ("verb", "said"), [("approve", "Approved."), ("deny", "Denied.")]
)
@pytest.mark.parametrize("recorded", [True, False])
def test_a_slow_answer_still_reports_the_recorded_decision(
    capsys, verb, said, recorded
):
    brain = SlowBrain(recorded=recorded, silent_for=5)

    code, _ = _run(brain, verb, "run-1", *BOUND)

    out, err = capsys.readouterr()
    assert code == 0 and out.strip() == said
    assert err.count("Checking whether it recorded your decision") == 1
    # The same request each time, so it can only be recorded once.
    assert len(brain.decisions) == 1 and len(_decision_request_ids(brain)) == 1


@pytest.mark.parametrize("verb", ["approve", "deny"])
def test_a_slow_answer_reports_someone_elses_decision(capsys, verb):
    brain = SlowBrain(recorded=True, silent_for=1)
    other = "rejected" if verb == "approve" else "approved"
    brain.receipt_override = {"response": {"decision": other}}

    code, _ = _run(brain, verb, "run-1", *BOUND)

    assert code == 1
    assert f"Recorded '{other}'" in capsys.readouterr().err


@pytest.mark.parametrize("verb", ["approve", "deny"])
@pytest.mark.parametrize("error_type", [httpx.ReadTimeout, httpx.ConnectError])
def test_no_answer_at_all_says_the_decision_is_unconfirmed(
    capsys, monkeypatch, verb, error_type
):
    clock = iter(range(0, 10_000, 30))
    monkeypatch.setattr(cli_main.time, "monotonic", lambda: next(clock))
    brain = SlowBrain(recorded=True, silent_for=1_000)
    brain.error_type = error_type

    code, _ = _run(brain, verb, "run-1", *BOUND)

    out, err = capsys.readouterr()
    assert code == 7 and not out
    assert "did not confirm whether it recorded your decision" in err
    assert "eigent show run-1" in err
    tries = 1_000 - brain.silent_for
    # A busy Eigent is worth waiting for; one that is gone is not.
    assert tries == 3 if error_type is httpx.ConnectError else tries > 3


@pytest.mark.parametrize("verb", ["approve", "deny"])
def test_a_refusal_is_reported_without_asking_again(brain, capsys, verb):
    brain.interactions = [_approval()]
    refused = brain.handler
    asked = []

    def refuse(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/decisions"):
            asked.append(request)
            return httpx.Response(409, json={"detail": "The Task has ended"})
        return refused(request)

    brain.handler = refuse

    code, _ = _run(brain, verb, "run-1", *BOUND)

    assert code == 1 and len(asked) == 1
    assert "The Task has ended" in capsys.readouterr().err


@pytest.mark.parametrize(
    ("verb", "said"), [("approve", "Approved."), ("deny", "Denied.")]
)
def test_a_decision_outlasts_a_real_request_timeout(capsys, verb, said):
    """Over a real socket: Eigent records the decision, then goes quiet."""

    fake = SlowBrain(recorded=True, silent_for=0)
    busy = [1.0]

    class Handler(BaseHTTPRequestHandler):
        def _answer(self) -> None:
            length = int(self.headers.get("Content-Length") or 0)
            reply = fake.handler(
                httpx.Request(
                    self.command,
                    f"http://127.0.0.1:{self.server.server_port}{self.path}",
                    headers=dict(self.headers),
                    content=self.rfile.read(length),
                )
            )
            if self.path.endswith("/decisions") and busy:
                # One thread serves everything, so nothing else is answered.
                threading.Event().wait(busy.pop())
            try:
                self.send_response(reply.status_code)
                for name, value in reply.headers.items():
                    if name.lower() != "content-length":
                        self.send_header(name, value)
                self.send_header("Content-Length", str(len(reply.content)))
                self.end_headers()
                self.wfile.write(reply.content)
            except OSError:
                pass  # The CLI gave up on this connection.

        do_GET = do_POST = _answer

        def log_message(self, *_args: object) -> None:
            pass

    with HTTPServer(("127.0.0.1", 0), Handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        ctx = Context(url=None, as_json=False)
        ctx.client_factory = lambda: BrainClient(
            Connection(
                base_url=f"http://127.0.0.1:{server.server_port}",
                token=TOKEN,
                pid=os.getpid(),
            ),
            timeout=0.3,
        )
        try:
            code = run([verb, "run-1", *BOUND], obj=ctx)
        finally:
            server.shutdown()

    out, err = capsys.readouterr()
    assert code == 0 and out.strip() == said
    assert "Checking whether it recorded your decision" in err
    assert len(fake.decisions) == 1


@pytest.mark.parametrize("verb", ["approve", "deny"])
def test_retry_keeps_original_decision_even_if_another_is_pending(brain, verb):
    result = "approved" if verb == "approve" else "rejected"
    brain.interactions = [
        {
            **_approval(),
            "status": "resolved",
            "response": {"decision": result, "scope": "once"},
        },
        {**_approval(), "interaction_id": "new-request"},
    ]
    code, _ = _run(brain, verb, "run-1", *BOUND)
    assert code == 0 and not brain.decisions
    assert brain.requests[-1].url.params["status"] == "all"


def test_answer_requires_binding_and_checks_committed_reply(
    brain, monkeypatch
):
    monkeypatch.setattr(cli_main, "_attached_to_terminal", lambda: False)
    brain.interactions = [
        {
            "interaction_id": "question-1",
            "interaction_type": "question",
            "status": "presented",
            "version": 1,
        }
    ]
    args = ("answer", "run-1", "docs")
    assert _run(brain, *args)[0] == 1
    assert not brain.decisions
    brain.receipt_override = {"response": {"reply": "different"}}
    assert _run(brain, *args, "--interaction", "question-1")[0] == 1
    assert len(brain.decisions) == 1


def test_deny_refuses_a_scope_that_was_not_offered(brain, capsys):
    brain.interactions = [
        {
            "interaction_id": "ap-1",
            "interaction_type": "approval",
            "version": 2,
            "action_digest": "d" * 64,
            "request": {"allowed_scopes": ["once"]},
        }
    ]

    code, _ = _run(brain, "deny", "run-1", "--scope", "space")

    assert code == 1
    assert "not offered" in capsys.readouterr().err
    assert brain.decisions == []


def test_approve_without_a_pending_approval_fails(brain, capsys):
    code, _ = _run(brain, "approve", "run-1")

    assert code == 1
    assert "no pending approval" in capsys.readouterr().err


# ----------------------------------------------------------------- stop


def test_stop_cancels_a_running_task(brain, capsys):
    code, _ = _run(brain, "stop", "run-1")

    assert code == 0
    assert brain.cancels[0]["reason"] == "explicit_cancel"
    assert brain.cancels[0]["request_id"].startswith("cli-cancel-")
    assert "Task stopped." in capsys.readouterr().out


def test_stop_leaves_a_finished_task_alone(brain, capsys):
    brain.run_status = "completed"

    code, _ = _run(brain, "stop", "run-1")

    assert code == 0
    assert brain.cancels == []
    assert "already completed" in capsys.readouterr().out


# ----------------------------------------------------------- formatting


def test_parse_sse_handles_split_frames():
    lines = iter(
        [
            "id: 1",
            "event: run_event",
            'data: {"sequence": 1}',
            "",
            ": comment",
            "event: heartbeat",
            'data: {"run_id": "r"}',
            "",
        ]
    )

    assert list(parse_sse(lines)) == [
        ("run_event", {"sequence": 1}),
        ("heartbeat", {"run_id": "r"}),
    ]


def test_render_hides_bookkeeping_unless_verbose():
    event = _event(5, "model.invocation.completed", status="ok")

    assert render_event(event) is None
    assert (
        render_event(event, verbose=True)
        == "    5 [model.invocation.completed]"
    )


def test_usage_errors_exit_2(brain):
    code, _ = _run(brain, "answer", "run-1")

    assert code == 2


def test_output_is_utf8_when_piped():
    # Windows picks the ANSI code page for piped output; force UTF-8.
    env = {**os.environ, "PYTHONIOENCODING": "cp1252", "PYTHONUTF8": "0"}
    script = (
        "import sys, click\n"
        "from eigent_cli import main as m\n"
        "m._use_utf8_output()\n"
        "click.echo('任务 ✓')\n"
    )
    result = subprocess.run(
        [sys.executable, "-c", script],
        capture_output=True,
        env=env,
        cwd=Path(__file__).resolve().parents[2],
        check=True,
    )

    assert result.stdout.decode("utf-8").strip() == "任务 ✓"


def test_stop_queued_does_not_cancel_a_running_task(brain, capsys):
    original = brain.handler

    def handler(request):
        if request.url.path == "/v1/tasks/pending/cancel":
            assert request.method == "POST"
            return httpx.Response(
                200, json={"task_id": "pending", "status": "cancelled"}
            )
        return original(request)

    brain.handler = handler
    code, _ = _run(brain, "stop", "--queued", "pending")
    assert code == 0
    assert "Queued Task cancelled" in capsys.readouterr().out
    assert brain.cancels == []
