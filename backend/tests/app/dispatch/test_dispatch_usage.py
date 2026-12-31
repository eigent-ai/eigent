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
"""The account is charged for the Tasks of a Session on its models.

The Brain reports each such Task to the Eigent server when it starts and
when it stops. Nothing here leaves this computer: the server is a fake.
"""

from __future__ import annotations

import asyncio
import json
import uuid
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from starlette.requests import Request

from app.controller import chat_controller
from app.dispatch import account as account_module, service, usage
from app.dispatch.account import (
    AccountModelError,
    AccountUsage,
    SignIn,
    account_usage,
)
from app.dispatch.sessions import DispatchSession, save_session
from app.dispatch.settings import MODEL_SOURCE_ACCOUNT, MODEL_SOURCE_OWN

SERVER = "https://eigent.test"
SIGN_IN = "sign-in.of-this.test-account"
SIGNED_IN = SignIn(SIGN_IN)
OTHER_SIGN_IN = "sign-in.of-another.test-account"


def session_id() -> str:
    return f"cli-{uuid.uuid4()}"


class FakeServer:
    """Answers like the Eigent server's command line usage route."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.charged = 7
        # Replies given in turn in place of the usual one.
        self.replies: list[httpx.Response] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.replies:
            return self.replies.pop(0)
        if request.headers.get("authorization") != f"Bearer {SIGN_IN}":
            return httpx.Response(200, json={"code": 14, "text": "cancelled"})
        body = json.loads(request.content)
        return httpx.Response(
            200,
            json={
                "session_id": request.url.path.rsplit("/", 1)[-1],
                "status": body["status"],
                "credits_charged": self.charged
                if body["status"] == "done"
                else 0,
            },
        )


@pytest.fixture(autouse=True)
def configured_server(monkeypatch):
    monkeypatch.setenv("EIGENT_SERVER_URL", SERVER)
    account_module._configured_server.cache_clear()
    yield
    account_module._configured_server.cache_clear()


@pytest.fixture
def server() -> FakeServer:
    return FakeServer()


def reporter(server: FakeServer, sign_in: str = SIGN_IN) -> AccountUsage:
    return AccountUsage(
        SERVER, sign_in, transport=httpx.MockTransport(server.handler)
    )


def test_a_report_holds_the_session_and_the_model_only(server):
    sid = session_id()

    charged = reporter(server).report(
        sid,
        "done",
        model_platform="openai-compatible-model",
        model_type="openai/gpt-6.2-sol",
    )

    assert charged == 7
    (request,) = server.requests
    assert request.method == "PUT"
    assert str(request.url) == f"{SERVER}/api/v1/cli/usage/{sid}"
    assert request.headers["authorization"] == f"Bearer {SIGN_IN}"
    assert request.headers["x-channel"] == "cli"
    assert json.loads(request.content) == {
        "status": "done",
        "model_platform": "openai-compatible-model",
        "model_type": "openai/gpt-6.2-sol",
    }


@pytest.mark.parametrize(
    ("sid", "status"),
    [
        ("plain-session", "done"),
        (str(uuid.uuid4()), "done"),
        ("cli-../../user/key", "done"),
        (session_id(), "started"),
    ],
)
def test_only_a_command_line_session_is_reported(server, sid, status):
    with pytest.raises(ValueError):
        reporter(server).report(
            sid, status, model_platform="p", model_type="m"
        )
    assert server.requests == []


def test_a_refused_sign_in_says_so(server):
    with pytest.raises(AccountModelError) as refused:
        reporter(server, OTHER_SIGN_IN).report(
            session_id(), "done", model_platform="p", model_type="m"
        )
    assert refused.value.code == "account_sign_in_expired"


@pytest.mark.parametrize(
    ("reply", "status_code"),
    [
        (httpx.Response(503), 503),
        (httpx.Response(404, json={"detail": {"code": "x"}}), 502),
        (httpx.Response(302, headers={"location": "https://elsewhere"}), 502),
    ],
)
def test_server_errors_keep_their_kind(server, reply, status_code):
    server.replies.append(reply)
    with pytest.raises(AccountModelError) as failed:
        reporter(server).report(
            session_id(), "done", model_platform="p", model_type="m"
        )
    assert failed.value.status_code == status_code
    # A redirect is not followed with the sign-in.
    assert len(server.requests) == 1


def test_the_report_goes_to_the_account_the_task_came_with():
    with pytest.raises(AccountModelError):
        account_usage(None)
    found = account_usage(SignIn(SIGN_IN))
    assert (found.server_url, found.access_token) == (SERVER, SIGN_IN)
    assert SIGN_IN not in repr(found)


# --------------------------------------------------------------- watching


class FakeRun:
    """A Run's status as the journal reports it, moved on by the test."""

    def __init__(self, *statuses: str | None) -> None:
        self.statuses = list(statuses)

    def __call__(self, _run_id: str) -> str | None:
        if len(self.statuses) > 1:
            return self.statuses.pop(0)
        return self.statuses[0]


class Clock:
    def __init__(self) -> None:
        self.now = 0.0
        self.slept: list[float] = []

    def __call__(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.slept.append(seconds)
        self.now += seconds


def reports(server: FakeServer) -> list[tuple[str, str]]:
    return [
        (
            request.url.path.rsplit("/", 1)[-1],
            json.loads(request.content)["status"],
        )
        for request in server.requests
    ]


def watch(server, sid, run, clock, run_id="run-1"):
    return usage._watch(
        reporter(server),
        usage._Task(
            project_id=sid,
            run_id=run_id,
            model_platform="openai-compatible-model",
            model_type="openai/gpt-6.2-sol",
        ),
        status_of=run,
        sleep=clock.sleep,
        clock=clock,
    )


@pytest.mark.parametrize(
    "stopped", ["completed", "failed", "cancelled", "timed_out", "interrupted"]
)
def test_a_task_is_reported_when_it_starts_and_when_it_stops(server, stopped):
    sid, clock = session_id(), Clock()
    run = FakeRun("running", "waiting_for_user", "running", stopped)

    asyncio.run(watch(server, sid, run, clock))

    assert reports(server) == [(sid, "ongoing"), (sid, "done")]
    assert clock.slept == [usage.POLL_SECONDS] * 3


def test_a_run_that_never_shows_is_closed_after_a_while(server):
    sid, clock = session_id(), Clock()

    asyncio.run(watch(server, sid, FakeRun(None), clock))

    assert reports(server) == [(sid, "ongoing"), (sid, "done")]
    assert clock.now > usage.MISSING_RUN_SECONDS


def test_done_is_tried_again_while_the_server_cannot_answer(server):
    sid, clock = session_id(), Clock()
    server.replies = [
        httpx.Response(200, json={"status": "ongoing"}),
        httpx.Response(502),
        httpx.Response(503),
    ]

    asyncio.run(watch(server, sid, FakeRun("completed"), clock))

    assert [status for _sid, status in reports(server)] == [
        "ongoing",
        "done",
        "done",
        "done",
    ]
    assert clock.slept == list(usage.RETRY_DELAYS_SECONDS[:2])


def test_done_gives_up_when_the_server_never_answers(server):
    sid, clock = session_id(), Clock()
    server.replies = [httpx.Response(200, json={})] + [
        httpx.Response(503) for _ in range(10)
    ]

    asyncio.run(watch(server, sid, FakeRun("completed"), clock))

    assert len(server.requests) == 2 + len(usage.RETRY_DELAYS_SECONDS)


@pytest.mark.parametrize(
    "reply",
    [
        httpx.Response(200, json={"code": 14, "text": "cancelled"}),
        httpx.Response(
            404, json={"detail": {"code": "cli_session_not_found"}}
        ),
    ],
    ids=["signed out", "refused"],
)
def test_a_refused_report_is_not_tried_again(server, reply):
    sid, clock = session_id(), Clock()
    server.replies = [httpx.Response(200, json={}), reply]

    asyncio.run(watch(server, sid, FakeRun("completed"), clock))

    assert len(server.requests) == 2
    assert clock.slept == []


def test_a_failed_start_report_does_not_stop_the_watch(server):
    sid, clock = session_id(), Clock()
    server.replies = [httpx.Response(503)]

    asyncio.run(watch(server, sid, FakeRun("running", "completed"), clock))

    assert [status for _sid, status in reports(server)] == ["ongoing", "done"]


def test_reports_of_one_session_go_out_in_order(server):
    """A Task's "done" is sent before the next Task's "ongoing"."""

    sid = session_id()
    first_clock, second_clock = Clock(), Clock()

    async def two_tasks() -> None:
        first = asyncio.create_task(
            watch(
                server,
                sid,
                FakeRun("running", "running", "completed"),
                first_clock,
                "run-1",
            )
        )
        await asyncio.sleep(0)
        second = asyncio.create_task(
            watch(server, sid, FakeRun("completed"), second_clock, "run-2")
        )
        await asyncio.gather(first, second)

    asyncio.run(two_tasks())

    assert [status for _sid, status in reports(server)] == [
        "ongoing",
        "done",
        "ongoing",
        "done",
    ]


# ------------------------------------------------------ from admission


@pytest.fixture
def home(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path / "home")
    return tmp_path


def saved(source: str | None) -> DispatchSession:
    return save_session(
        DispatchSession(
            project_id=session_id(),
            space_id="local-0123456789abcdef0123",
            space_root_path="/work",
            session_mode="single-agent",
            email="local-user@localhost",
            model_type="gpt-6.2-sol",
            model_source=source,
        )
    )


def chat_of(session: DispatchSession, run_id: str = "run-1"):
    return SimpleNamespace(
        project_id=session.project_id,
        task_id=run_id,
        model_platform="openai-compatible-model",
        model_type="openai/gpt-6.2-sol",
    )


@pytest.fixture
def watched(monkeypatch, server):
    """Run the watch of every Task to its end against the fake server."""

    started: list[usage._Task] = []
    real_watch = usage._watch

    async def quick_watch(reporter, task):
        started.append(task)
        await real_watch(
            AccountUsage(
                reporter.server_url,
                reporter.access_token,
                transport=httpx.MockTransport(server.handler),
            ),
            task,
            status_of=FakeRun("completed"),
            sleep=Clock().sleep,
            clock=Clock(),
        )

    monkeypatch.setattr(usage, "_watch", quick_watch)
    return started


async def _watch_and_wait(chat, sign_in=SIGNED_IN) -> None:
    await usage.watch_task(chat, sign_in)
    await asyncio.gather(*usage._WATCHES.values())


def test_an_account_session_is_reported_with_the_account_it_ran_on(
    home, watched, server
):
    session = saved(MODEL_SOURCE_ACCOUNT)

    asyncio.run(_watch_and_wait(chat_of(session)))

    (task,) = watched
    assert (task.project_id, task.run_id) == (session.project_id, "run-1")
    assert task.model_type == "openai/gpt-6.2-sol"
    assert reports(server) == [
        (session.project_id, "ongoing"),
        (session.project_id, "done"),
    ]


@pytest.mark.parametrize("source", [MODEL_SOURCE_OWN, None])
def test_a_session_on_its_own_model_settings_is_not_reported(
    home, watched, server, source
):
    asyncio.run(_watch_and_wait(chat_of(saved(source))))

    assert watched == [] and server.requests == []


def test_a_session_the_brain_did_not_start_is_not_reported(home, watched):
    chat = SimpleNamespace(project_id="desktop-project", task_id="run-1")

    asyncio.run(_watch_and_wait(chat))

    assert watched == []


def test_without_a_sign_in_there_is_nothing_to_report_to(home, watched):
    asyncio.run(_watch_and_wait(chat_of(saved(MODEL_SOURCE_ACCOUNT)), None))

    assert watched == []


def test_a_task_is_watched_once(home, monkeypatch):
    session = saved(MODEL_SOURCE_ACCOUNT)
    release = None
    started: list[str] = []

    async def held_watch(_reporter, task):
        started.append(task.run_id)
        await release.wait()

    monkeypatch.setattr(usage, "_watch", held_watch)

    async def twice() -> None:
        nonlocal release
        release = asyncio.Event()
        await usage.watch_task(chat_of(session), SignIn(SIGN_IN))
        await usage.watch_task(chat_of(session), SignIn(SIGN_IN))
        release.set()
        await asyncio.gather(*usage._WATCHES.values())

    asyncio.run(twice())
    assert started == ["run-1"]
    assert usage._WATCHES == {}


def test_shutdown_stops_the_watches(home, monkeypatch):
    session = saved(MODEL_SOURCE_ACCOUNT)

    async def forever(_reporter, _task):
        await asyncio.Event().wait()

    monkeypatch.setattr(usage, "_watch", forever)

    async def start_and_stop() -> None:
        await usage.watch_task(chat_of(session), SignIn(SIGN_IN))
        assert len(usage._WATCHES) == 1
        await usage.stop_watches()

    asyncio.run(start_and_stop())
    assert usage._WATCHES == {}


def test_an_admitted_task_is_watched_with_its_sign_in(monkeypatch):
    seen: list = []
    admitted_with: list = []

    async def fake_post(chat, request):
        admitted_with.append(dict(request.headers))
        return SimpleNamespace(body_iterator=None)

    async def nothing(*args, **kwargs):
        return None

    async def record(chat, sign_in):
        seen.append((chat, sign_in))

    monkeypatch.setattr(chat_controller, "post", fake_post)
    monkeypatch.setattr(service, "_retire_idle_consumer", nothing)
    monkeypatch.setattr(service, "_detach", nothing)
    monkeypatch.setattr(service.DISPATCHER, "track", lambda project_id: None)
    monkeypatch.setattr(service, "watch_usage", record)

    chat = SimpleNamespace(project_id="cli-session", task_id="run-1")
    request = Request(
        {
            **service.internal_request().scope,
            "headers": [(b"x-eigent-account-token", SIGN_IN.encode())],
        }
    )
    asyncio.run(service._admit(chat, request, SignIn(SIGN_IN)))

    assert seen == [(chat, SignIn(SIGN_IN))]
    # The rest of the Brain never sees the sign-in.
    assert admitted_with == [{}]


def test_a_refused_admission_is_not_watched(monkeypatch):
    from fastapi import HTTPException

    seen: list = []

    async def refuse(chat, request):
        raise HTTPException(409, detail={"code": "nope", "message": "no"})

    async def nothing(*args, **kwargs):
        return None

    async def record(chat, sign_in):
        seen.append((chat, sign_in))

    monkeypatch.setattr(chat_controller, "post", refuse)
    monkeypatch.setattr(service, "_retire_idle_consumer", nothing)
    monkeypatch.setattr(service, "watch_usage", record)

    with pytest.raises(service.DispatchError):
        asyncio.run(
            service._admit(
                SimpleNamespace(project_id="cli-session", task_id="run-1"),
                service.internal_request(),
            )
        )
    assert seen == []
