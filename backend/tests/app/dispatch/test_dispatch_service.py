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
"""Brain-owned Task start: what the Brain resolves, queues and dispatches."""

from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.dispatch import service
from app.dispatch.service import (
    DispatchError,
    FollowUpDispatcher,
    get_task,
    resume_task,
    start_task,
)
from app.dispatch.sessions import (
    DispatchSession,
    is_safe_id,
    load_session,
    pin_destination,
    pinned_destination,
    save_session,
    sessions_dir,
)
from app.dispatch.settings import (
    LOCAL_OWNER_EMAIL,
    ModelNotConfiguredError,
    resolve_dispatch_model,
    space_id_for_folder,
)
from app.model.chat import Chat
from app.run_journal.models import RunEventDraft
from app.run_journal.runtime import run_journal_scope
from app.run_journal.store import SQLiteRunJournal
from app.utils.workspace_paths import sanitize_identity

MODEL_ENV = {
    "EIGENT_MODEL_PLATFORM": "openai",
    "EIGENT_MODEL_TYPE": "gpt-test",
    "EIGENT_MODEL_API_KEY": "sk-test",
}


@pytest.fixture
def home(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path / "home")
    for name in (*MODEL_ENV, "EIGENT_MODEL_API_URL"):
        monkeypatch.delenv(name, raising=False)
    return tmp_path


@pytest.fixture
def model(monkeypatch):
    monkeypatch.setattr(service, "current_cli_token", lambda: "enabled")
    for name, value in MODEL_ENV.items():
        monkeypatch.setenv(name, value)


@pytest.fixture
def journal(home):
    with SQLiteRunJournal(home / "journal.sqlite3") as opened:
        with run_journal_scope(opened):
            yield opened


@pytest.fixture
def admitted(monkeypatch):
    """Record admissions instead of running the Brain's /chat admission."""

    chats: list[Chat] = []

    async def fake_admit(chat: Chat, request, sign_in=None) -> None:
        chats.append(chat)

    monkeypatch.setattr(service, "_admit", fake_admit)
    return chats


@pytest.fixture
def space(home):
    folder = home / "work"
    folder.mkdir()
    return folder


def _request():
    return SimpleNamespace(state=SimpleNamespace(), headers={})


def _run(coro):
    return asyncio.run(coro)


# ------------------------------------------------------------- settings


def test_model_comes_from_brain_settings(home, model, monkeypatch):
    resolved = resolve_dispatch_model()

    assert resolved.model_platform == "openai"
    assert resolved.model_type == "gpt-test"
    assert resolved.api_key == "sk-test"
    assert resolved.api_url is None
    # A request may only pick another model name on the same key.
    assert resolve_dispatch_model("gpt-other").model_type == "gpt-other"
    assert resolve_dispatch_model("gpt-other").api_key == "sk-test"


def test_missing_model_settings_are_named(home):
    with pytest.raises(ModelNotConfiguredError) as exc_info:
        resolve_dispatch_model()

    assert exc_info.value.missing == [
        "EIGENT_MODEL_PLATFORM",
        "EIGENT_MODEL_TYPE",
        "EIGENT_MODEL_API_KEY",
    ]
    assert "~/.eigent/.env" in str(exc_info.value)


def test_a_local_endpoint_needs_no_key(home, monkeypatch):
    monkeypatch.setenv("EIGENT_MODEL_PLATFORM", "ollama")
    monkeypatch.setenv("EIGENT_MODEL_TYPE", "llama3")
    monkeypatch.setenv("EIGENT_MODEL_API_URL", "http://127.0.0.1:11434/v1")

    resolved = resolve_dispatch_model()

    assert resolved.api_url == "http://127.0.0.1:11434/v1"
    assert resolved.api_key  # the model client refuses an empty key


def test_a_folder_is_always_the_same_space(tmp_path):
    first = space_id_for_folder(tmp_path)

    assert first == space_id_for_folder(Path(str(tmp_path)))
    assert first != space_id_for_folder(tmp_path / "other")
    assert first.startswith("local-")
    # Space ids are file names in the workspace store.
    assert sanitize_identity(first) == first and is_safe_id(first)


def test_session_records_round_trip_and_refuse_unsafe_ids(home):
    saved = save_session(
        DispatchSession(
            project_id="proj-1",
            space_id="local-abc",
            space_root_path="/work",
            session_mode="single-agent",
            email=LOCAL_OWNER_EMAIL,
        )
    )

    assert saved.created_at > 0
    assert load_session("proj-1") == saved
    assert load_session("missing") is None
    assert load_session("../proj-1") is None
    assert not is_safe_id("a/b") and not is_safe_id("..") and is_safe_id("a.b")
    with pytest.raises(ValueError):
        save_session(
            DispatchSession(
                project_id="../escape",
                space_id="s",
                space_root_path="/work",
                session_mode="single-agent",
                email=LOCAL_OWNER_EMAIL,
            )
        )
    assert not (sessions_dir().parent / "escape.json").exists()


@pytest.mark.parametrize(
    "level", [".eigent", ".eigent/dispatch", ".eigent/dispatch/queue"]
)
def test_queue_state_never_published_via_symlink(home, level):
    target = home / "unrelated"
    target.mkdir()
    link = Path.home() / level
    link.parent.mkdir(parents=True, exist_ok=True)
    link.symlink_to(target, target_is_directory=True)
    with pytest.raises(OSError):
        pin_destination("proj-1", "queued", "fixture")
    assert not list(target.iterdir())


# ----------------------------------------------------------- start_task


def test_new_session_resolves_everything_the_renderer_would_send(
    journal, model, admitted, space
):
    result = _run(
        start_task(
            _request(),
            prompt="List the files",
            space_root_path=str(space),
            session_mode="single-agent",
        )
    )

    assert result["status"] == "started"
    assert result["task_id"] == result["run_id"]
    assert result["project_id"].startswith("cli-")
    assert result["events"] == f"/runs/{result['run_id']}/stream"
    (chat,) = admitted
    assert chat.question == "List the files"
    assert chat.run_id == chat.task_id == result["task_id"]
    assert chat.project_id == result["project_id"]
    assert chat.space_id == space_id_for_folder(space.resolve())
    assert Path(chat.space_root_path) == space.resolve()
    assert chat.session_mode == "single-agent"
    assert chat.email == LOCAL_OWNER_EMAIL and chat.user_id is None
    assert (chat.model_platform, chat.model_type) == ("openai", "gpt-test")
    assert chat.api_key == "sk-test"
    assert chat.allow_local_system is True
    session = load_session(result["project_id"])
    assert session is not None and session.session_mode == "single-agent"
    # The record keeps no credentials.
    assert "sk-test" not in (
        sessions_dir() / f"{session.project_id}.json"
    ).read_text(encoding="utf-8")


def test_a_direct_workforce_run_starts_its_own_plan(
    journal, model, space, monkeypatch
):
    from starlette.requests import Request

    from app.controller import chat_controller

    seen = []

    async def fake_post(chat, request):
        assert "authorization" not in request.headers
        seen.append((chat.session_mode, request.state.auto_start_plan))
        return SimpleNamespace(body_iterator=None)

    async def nothing(*args, **kwargs):
        return None

    monkeypatch.setattr(chat_controller, "post", fake_post)
    monkeypatch.setattr(service, "_retire_idle_consumer", nothing)
    monkeypatch.setattr(service, "_detach", nothing)
    monkeypatch.setattr(service.DISPATCHER, "track", lambda project_id: None)
    # What the HTTP route hands over for `eigent run --mode workforce`.
    request = Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/v1/tasks",
            "headers": [(b"authorization", b"Bearer fixture")],
        }
    )

    result = _run(
        start_task(
            request,
            prompt="Plan a trip",
            space_root_path=str(space),
            session_mode="workforce",
        )
    )

    assert result["status"] == "started"
    assert seen == [("workforce", True)]


@pytest.mark.parametrize(
    ("kwargs", "code"),
    [
        ({"session_mode": "single-agent"}, "space_folder_required"),
        ({"space_root_path": "<space>"}, "session_mode_required"),
        (
            {"space_root_path": "<missing>", "session_mode": "workforce"},
            "space_folder_not_found",
        ),
        (
            {"space_root_path": "<home>", "session_mode": "workforce"},
            "space_folder_is_home",
        ),
    ],
)
def test_new_session_refusals(journal, model, admitted, space, kwargs, code):
    folders = {
        "<space>": str(space),
        "<missing>": str(space / "nope"),
        "<home>": str(Path.home()),
    }
    Path.home().mkdir(parents=True, exist_ok=True)
    if "space_root_path" in kwargs:
        kwargs = {
            **kwargs,
            "space_root_path": folders[kwargs["space_root_path"]],
        }

    with pytest.raises(DispatchError) as exc_info:
        _run(start_task(_request(), prompt="hi", **kwargs))

    assert exc_info.value.code == code
    assert exc_info.value.status_code == 422
    assert admitted == []


def test_no_model_is_a_refusal_that_says_what_to_set(journal, admitted, space):
    with pytest.raises(DispatchError) as exc_info:
        _run(
            start_task(
                _request(),
                prompt="hi",
                space_root_path=str(space),
                session_mode="single-agent",
            )
        )

    assert exc_info.value.code == "model_not_configured"
    assert exc_info.value.status_code == 409
    assert "EIGENT_MODEL_API_KEY" in exc_info.value.message
    assert admitted == []
    assert not sessions_dir().exists() or not list(sessions_dir().iterdir())


def test_an_unknown_session_is_reported_as_not_found(journal, model, admitted):
    with pytest.raises(DispatchError) as exc_info:
        _run(start_task(_request(), prompt="hi", project_id="no-such"))

    assert exc_info.value.status_code == 404
    assert exc_info.value.code == "session_not_found"
    assert admitted == []


def test_a_session_started_elsewhere_cannot_be_continued(
    journal, model, admitted
):
    journal.ensure_run(
        run_id="desktop-run", project_id="desktop-proj", status="completed"
    )
    with pytest.raises(DispatchError) as exc_info:
        _run(start_task(_request(), prompt="hi", project_id="desktop-proj"))

    assert exc_info.value.code == "session_not_started_here"
    assert admitted == []


def _started_session(space, **overrides) -> DispatchSession:
    fields = {
        "project_id": "proj-1",
        "space_id": space_id_for_folder(space.resolve()),
        "space_root_path": str(space.resolve()),
        "session_mode": "single-agent",
        "email": LOCAL_OWNER_EMAIL,
        **overrides,
    }
    return save_session(DispatchSession(**fields))


def test_existing_session_keeps_its_mode_folder_and_model(
    journal, model, admitted, space
):
    _started_session(space, model_type="gpt-pinned")

    result = _run(start_task(_request(), prompt="next", project_id="proj-1"))

    assert result["status"] == "started"
    assert result["session_mode"] == "single-agent"
    (chat,) = admitted
    assert chat.project_id == "proj-1"
    assert chat.model_type == "gpt-pinned"
    assert Path(chat.space_root_path) == space.resolve()
    with pytest.raises(DispatchError) as mode:
        _run(
            start_task(
                _request(),
                prompt="next",
                project_id="proj-1",
                session_mode="workforce",
            )
        )
    assert mode.value.code == "session_mode_mismatch"
    with pytest.raises(DispatchError) as other_model:
        _run(
            start_task(
                _request(),
                prompt="next",
                project_id="proj-1",
                model_type="gpt-other",
            )
        )
    assert other_model.value.code == "session_model_mismatch"


def test_a_busy_session_queues_the_task_durably(
    journal, model, monkeypatch, space
):
    _started_session(space)

    async def busy(chat: Chat, request, sign_in=None) -> None:
        raise service._SessionBusy()

    monkeypatch.setattr(service, "_admit", busy)

    result = _run(
        start_task(
            _request(),
            prompt="after this one",
            project_id="proj-1",
            request_id="task-2",
        )
    )

    assert result["status"] == "queued"
    assert result["task_id"] == "task-2"
    (row,) = journal.list_follow_up_requests(project_id="proj-1")
    assert (row.request_id, row.content, row.status) == (
        "task-2",
        "after this one",
        "pending",
    )
    assert row.source == "local"
    status = _run(get_task("task-2"))
    assert status["queued"] is True and status["status"] == "queued"


def test_a_running_task_queues_without_trying_admission(
    journal, model, admitted, monkeypatch, space
):
    _started_session(space)
    monkeypatch.setattr(
        journal,
        "get_active_project_run",
        lambda project_id: SimpleNamespace(run_id="task-1"),
    )

    result = _run(start_task(_request(), prompt="later", project_id="proj-1"))

    assert result["status"] == "queued"
    assert admitted == []


def test_a_new_session_that_was_refused_leaves_no_record(
    journal, model, monkeypatch, space
):
    async def refuse(chat: Chat, request, sign_in=None) -> None:
        raise DispatchError(422, "unsupported_thinking_effort", "no")

    monkeypatch.setattr(service, "_admit", refuse)

    with pytest.raises(DispatchError):
        _run(
            start_task(
                _request(),
                prompt="hi",
                space_root_path=str(space),
                session_mode="single-agent",
            )
        )

    assert list(sessions_dir().iterdir()) == []


def test_request_id_must_be_usable_as_a_task_id(journal, model, admitted):
    with pytest.raises(DispatchError) as exc_info:
        _run(
            start_task(
                _request(),
                prompt="hi",
                project_id="proj-1",
                request_id="../../etc",
            )
        )

    assert exc_info.value.code == "invalid_request_id"


def test_unknown_task_is_404(journal):
    with pytest.raises(DispatchError) as exc_info:
        _run(get_task("nope"))

    assert exc_info.value.status_code == 404


# ------------------------------------------------------ repeated starts


@pytest.fixture
def admitted_runs(journal, monkeypatch):
    """Admissions that persist their Run, as the real admission does."""

    chats: list[Chat] = []

    async def fake_admit(chat: Chat, request, sign_in=None) -> None:
        chats.append(chat)
        journal.ensure_run(
            run_id=chat.run_id, project_id=chat.project_id, status="running"
        )

    monkeypatch.setattr(service, "_admit", fake_admit)
    return chats


def test_a_repeated_new_session_start_returns_the_first_task(
    journal, model, admitted_runs, space
):
    def start():
        return _run(
            start_task(
                _request(),
                prompt="List the files",
                space_root_path=str(space),
                session_mode="single-agent",
                request_id="cli-1",
            )
        )

    first = start()
    repeat = start()

    assert repeat == first
    assert first["task_id"] == "cli-1" and first["status"] == "started"
    assert len(admitted_runs) == 1
    assert [path.stem for path in sessions_dir().iterdir()] == [
        first["project_id"]
    ]


def test_a_start_repeated_while_the_first_is_preparing_joins_it(
    journal, model, monkeypatch, space
):
    admissions: list[str] = []

    async def slow_admit(chat: Chat, request, sign_in=None) -> None:
        admissions.append(chat.run_id)
        await asyncio.sleep(0.05)
        journal.ensure_run(
            run_id=chat.run_id, project_id=chat.project_id, status="running"
        )

    monkeypatch.setattr(service, "_admit", slow_admit)

    def start():
        return start_task(
            _request(),
            prompt="hi",
            space_root_path=str(space),
            session_mode="single-agent",
            request_id="cli-1",
        )

    async def scenario():
        return await asyncio.gather(start(), start())

    first, repeat = _run(scenario())

    assert first == repeat
    assert admissions == ["cli-1"]
    assert len(list(sessions_dir().iterdir())) == 1
    assert service._STARTS_IN_FLIGHT == {}


def test_a_request_id_cannot_start_a_different_task(
    journal, model, admitted_runs, space
):
    _started_session(space)
    _run(
        start_task(
            _request(), prompt="first", project_id="proj-1", request_id="r-1"
        )
    )
    _started_session(space, project_id="proj-2")

    with pytest.raises(DispatchError) as other_session:
        _run(
            start_task(
                _request(),
                prompt="first",
                project_id="proj-2",
                request_id="r-1",
            )
        )
    other = space / "other"
    other.mkdir()
    with pytest.raises(DispatchError) as other_folder:
        _run(
            start_task(
                _request(),
                prompt="first",
                space_root_path=str(other),
                session_mode="single-agent",
                request_id="r-1",
            )
        )

    assert other_session.value.code == "request_id_reused"
    assert other_folder.value.code == "request_id_reused"
    assert len(admitted_runs) == 1


def test_a_request_id_cannot_start_a_task_with_other_text(
    journal, model, monkeypatch, space
):
    async def admit_and_record(chat: Chat, request, sign_in=None) -> None:
        # The real admission records the prompt as the Task's first message.
        journal.ensure_run(
            run_id=chat.run_id, project_id=chat.project_id, status="running"
        )
        journal.append_event(
            chat.run_id,
            RunEventDraft(
                event_id=f"user-message:{chat.run_id}",
                event_type="user.message",
                payload={"content": chat.question},
            ),
        )

    monkeypatch.setattr(service, "_admit", admit_and_record)

    def start(prompt: str):
        return _run(
            start_task(
                _request(),
                prompt=prompt,
                space_root_path=str(space),
                session_mode="single-agent",
                request_id="cli-1",
            )
        )

    first = start("Write three lines")

    assert start("  Write three lines\n") == first
    with pytest.raises(DispatchError) as changed:
        start("Write four lines")
    assert changed.value.code == "request_id_reused"


def test_a_repeated_queued_start_neither_queues_nor_admits_again(
    journal, model, admitted, monkeypatch, space
):
    _started_session(space)
    monkeypatch.setattr(
        journal,
        "get_active_project_run",
        lambda project_id: SimpleNamespace(run_id="task-1"),
    )

    def send(prompt: str = "later"):
        return _run(
            start_task(
                _request(),
                prompt=prompt,
                project_id="proj-1",
                request_id="r-2",
            )
        )

    first = send()
    repeat = send()

    assert first == repeat and repeat["status"] == "queued"
    assert admitted == []
    assert len(journal.list_follow_up_requests(project_id="proj-1")) == 1
    with pytest.raises(DispatchError) as changed:
        send("something else")
    assert changed.value.code == "request_id_reused"

    journal.reject_follow_up_request(
        request_id="r-2", project_id="proj-1", error="bad model"
    )
    with pytest.raises(DispatchError) as closed:
        send()
    assert closed.value.code == "task_not_started"
    assert "bad model" in closed.value.message


# --------------------------------------------------------------- resume


def test_resume_reuses_the_task_and_its_first_prompt(
    journal, model, admitted, space
):
    _started_session(space)
    journal.ensure_run(
        run_id="task-1", project_id="proj-1", status="interrupted"
    )

    result = _run(resume_task(_request(), "task-1"))

    assert result["status"] == "started" and result["task_id"] == "task-1"
    (chat,) = admitted
    assert chat.run_id == "task-1"
    assert chat.resume_request_id and chat.resume_request_id.startswith(
        "resume-"
    )


def test_only_an_interrupted_task_can_be_resumed(
    journal, model, admitted, space
):
    _started_session(space)
    journal.ensure_run(run_id="task-1", project_id="proj-1", status="running")

    with pytest.raises(DispatchError) as exc_info:
        _run(resume_task(_request(), "task-1"))

    assert exc_info.value.code == "task_not_interrupted"
    assert admitted == []


# ----------------------------------------------------------- dispatcher


def _queue(journal, request_id: str, project_id: str, content: str) -> None:
    if load_session(project_id):
        pin_destination(
            project_id, request_id, resolve_dispatch_model().destination
        )
    journal.put_follow_up_request(
        request_id=request_id,
        project_id=project_id,
        content=content,
        source="local",
    )


@pytest.mark.parametrize(
    "change", ["disabled", "scope", "provider", "endpoint", "model", "missing"]
)
def test_queue_pauses_until_access_and_destination_are_restored(
    journal, model, monkeypatch, admitted, space, change
):
    _started_session(space)
    monkeypatch.setattr(service, "internal_request", _request)
    with monkeypatch.context() as busy:
        busy.setattr(
            journal,
            "get_active_project_run",
            lambda _: SimpleNamespace(run_id="busy"),
        )
        _run(
            start_task(
                _request(),
                prompt="later",
                project_id="proj-1",
                request_id="queued",
            )
        )
    assert (
        pinned_destination("proj-1", "queued")
        == resolve_dispatch_model().destination
    )
    with monkeypatch.context() as changed:
        if change == "disabled":
            changed.setattr(service, "current_cli_token", lambda: None)
        elif change == "scope":
            changed.setattr(service, "cli_scope_enabled", lambda _: False)
        elif change == "provider":
            changed.setenv("EIGENT_MODEL_PLATFORM", "other")
        elif change == "endpoint":
            changed.setenv(
                "EIGENT_MODEL_API_URL", "https://other.example.test/v1"
            )
        elif change == "model":
            changed.setenv("EIGENT_MODEL_TYPE", "other")
        else:
            changed.delenv("EIGENT_MODEL_API_KEY")
        _run(FollowUpDispatcher().run_once())
        assert admitted == []
        assert journal.get_follow_up_request("queued").status == "pending"
        assert _run(get_task("queued"))["paused_reason"]
        assert _run(service.list_queued_tasks("proj-1"))[0]["paused_reason"]
        with pytest.raises(DispatchError) as conflict:
            _run(
                start_task(
                    _request(),
                    prompt="later",
                    project_id="proj-1",
                    request_id="queued",
                )
            )
        assert conflict.value.code == "queued_task_paused"
        if change == "endpoint":
            with pytest.raises(DispatchError) as later:
                _run(
                    start_task(_request(), prompt="next", project_id="proj-1")
                )
            assert later.value.code == "queued_task_paused"
            assert "Restore" in later.value.message
            assert (
                len(journal.list_follow_up_requests(project_id="proj-1")) == 1
            )
    _run(FollowUpDispatcher().run_once())
    assert [c.run_id for c in admitted] == ["queued"]
    assert pinned_destination("proj-1", "queued") is None


def test_old_queue_requires_explicit_identical_resend(
    journal, model, monkeypatch, admitted, space
):
    _started_session(space)
    monkeypatch.setattr(service, "internal_request", _request)
    journal.put_follow_up_request(
        request_id="old",
        project_id="proj-1",
        content="later",
        attachment_paths=["file.txt"],
    )
    _run(FollowUpDispatcher().run_once())
    assert admitted == []
    assert "Resend" in _run(get_task("old"))["paused_reason"]

    def retry(files):
        return _run(
            start_task(
                _request(),
                prompt="later",
                project_id="proj-1",
                request_id="old",
                attachments=files,
            )
        )

    with pytest.raises(DispatchError) as mismatch:
        retry(["other.txt"])
    assert mismatch.value.code == "request_id_reused"
    assert pinned_destination("proj-1", "old") is None
    assert retry(["file.txt"])["status"] == "queued"
    _run(FollowUpDispatcher().run_once())
    assert [c.run_id for c in admitted] == ["old"]


def test_protected_paths_are_checked_again_when_dispatched(
    journal, model, monkeypatch, admitted, space
):
    token = Path.home() / ".eigent" / "cli" / "token"
    token.parent.mkdir(parents=True)
    token.write_text("fixture")
    with pytest.raises(DispatchError):
        _run(
            start_task(
                _request(),
                prompt="first",
                space_root_path=str(token.parent),
                session_mode="single-agent",
            )
        )
    _started_session(space)
    with pytest.raises(DispatchError) as protected:
        _run(
            start_task(
                _request(),
                prompt="second",
                project_id="proj-1",
                attachments=[str(token)],
            )
        )
    assert protected.value.code == "protected_attachment"
    assert not journal.list_follow_up_requests(project_id="proj-1")
    attachment = space / "notes.txt"
    attachment.write_text("notes")
    with monkeypatch.context() as busy:
        busy.setattr(
            journal,
            "get_active_project_run",
            lambda _: SimpleNamespace(run_id="busy"),
        )
        _run(
            start_task(
                _request(),
                prompt="third",
                project_id="proj-1",
                request_id="queued",
                attachments=[str(attachment)],
            )
        )
    attachment.unlink()
    attachment.symlink_to(token)
    _run(FollowUpDispatcher().run_once())
    assert journal.get_follow_up_request("queued").status == "cancelled"
    assert admitted == []


def test_dispatcher_admits_the_next_queued_task_of_its_own_sessions(
    journal, model, admitted, monkeypatch, space
):
    _started_session(space)
    _queue(journal, "task-2", "proj-1", "second")
    _queue(journal, "task-3", "proj-1", "third")
    # A Session the renderer owns: never dispatched from here.
    _queue(journal, "desk-2", "desktop-proj", "theirs")
    monkeypatch.setattr(service, "internal_request", _request)

    work_left = _run(FollowUpDispatcher().run_once())

    assert work_left is True
    assert [(chat.run_id, chat.question) for chat in admitted] == [
        ("task-2", "second")
    ]
    assert admitted[0].session_mode == "single-agent"


def test_dispatcher_waits_while_the_session_has_a_running_task(
    journal, model, admitted, monkeypatch, space
):
    _started_session(space)
    _queue(journal, "task-2", "proj-1", "second")
    monkeypatch.setattr(
        journal,
        "get_active_project_run",
        lambda project_id: SimpleNamespace(run_id="task-1"),
    )

    assert _run(FollowUpDispatcher().run_once()) is True
    assert admitted == []
    assert journal.get_follow_up_request("task-2").status == "pending"


def test_dispatcher_closes_a_queued_task_that_cannot_start(
    journal, model, monkeypatch, space
):
    _started_session(space)
    _queue(journal, "task-2", "proj-1", "second")
    monkeypatch.setattr(service, "internal_request", _request)

    async def refuse(chat: Chat, request, sign_in=None) -> None:
        raise DispatchError(422, "invalid_model_capability", "bad model")

    monkeypatch.setattr(service, "_admit", refuse)

    _run(FollowUpDispatcher().run_once())

    row = journal.get_follow_up_request("task-2")
    assert row.status == "cancelled" and row.last_error == "bad model"
    status = _run(get_task("task-2"))
    assert status["status"] == "cancelled"
    assert status["terminal_reason"] == "bad model"


class _Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


@pytest.mark.parametrize(
    "error",
    [
        DispatchError(503, "run_journal_unavailable", "history unavailable"),
        RuntimeError("database is locked"),
    ],
)
def test_dispatcher_tries_again_after_a_temporary_error(
    journal, model, monkeypatch, space, error
):
    _started_session(space)
    _queue(journal, "task-2", "proj-1", "second")
    monkeypatch.setattr(service, "internal_request", _request)
    tries: list[str] = []

    async def flaky(chat: Chat, request, sign_in=None) -> None:
        tries.append(chat.run_id)
        if len(tries) == 1:
            raise error

    monkeypatch.setattr(service, "_admit", flaky)
    clock = _Clock()
    dispatcher = FollowUpDispatcher(clock=clock)

    assert _run(dispatcher.run_once()) is True
    assert journal.get_follow_up_request("task-2").status == "pending"
    # Not again straight away: it waits before the next try.
    _run(dispatcher.run_once())
    assert tries == ["task-2"]

    clock.now += service._RETRY_FIRST_DELAY_SECONDS
    _run(dispatcher.run_once())

    assert tries == ["task-2", "task-2"]
    assert dispatcher._retries == {}


def test_dispatcher_gives_up_on_a_temporary_error_that_lasts(
    journal, model, monkeypatch, space
):
    _started_session(space)
    _queue(journal, "task-2", "proj-1", "second")
    monkeypatch.setattr(service, "internal_request", _request)
    tries: list[float] = []
    clock = _Clock()

    async def down(chat: Chat, request, sign_in=None) -> None:
        tries.append(clock.now)
        raise DispatchError(503, "run_journal_unavailable", "still down")

    monkeypatch.setattr(service, "_admit", down)
    dispatcher = FollowUpDispatcher(clock=clock)

    while journal.get_follow_up_request("task-2").status == "pending":
        _run(dispatcher.run_once())
        clock.now += 1.0
        assert clock.now < 2000, "never gave up"

    row = journal.get_follow_up_request("task-2")
    assert row.status == "cancelled" and row.last_error == "still down"
    assert tries[-1] - tries[0] >= service._RETRY_GIVE_UP_SECONDS
    # Waits grow: far fewer tries than seconds waited.
    assert len(tries) < 20
    assert dispatcher._retries == {}


def test_dispatcher_keeps_a_task_queued_when_the_session_turns_busy(
    journal, model, monkeypatch, space
):
    _started_session(space)
    _queue(journal, "task-2", "proj-1", "second")
    monkeypatch.setattr(service, "internal_request", _request)

    async def busy(chat: Chat, request, sign_in=None) -> None:
        raise service._SessionBusy()

    monkeypatch.setattr(service, "_admit", busy)

    _run(FollowUpDispatcher().run_once())

    assert journal.get_follow_up_request("task-2").status == "pending"


def test_dispatcher_has_nothing_to_wait_for_when_idle(journal, model):
    assert _run(FollowUpDispatcher().run_once()) is False


def test_dispatcher_loop_starts_awake_and_stops_cleanly(
    journal, model, admitted, monkeypatch, space
):
    _started_session(space)
    _queue(journal, "task-2", "proj-1", "queued before restart")
    monkeypatch.setattr(service, "internal_request", _request)

    async def scenario() -> None:
        dispatcher = FollowUpDispatcher(interval_seconds=0.01)
        dispatcher.start()
        for _ in range(200):
            if admitted:
                break
            await asyncio.sleep(0.01)
        await dispatcher.stop()

    _run(scenario())

    assert [chat.run_id for chat in admitted][:1] == ["task-2"]


# ------------------------------------------------------------- detaching


def test_detach_unsubscribes_a_stream_that_never_started():
    closed: list[str] = []

    async def stream():
        try:
            yield "first"
            yield "second"
        finally:
            closed.append("closed")

    _run(service._detach(stream()))

    assert closed == ["closed"]


def test_detach_does_not_wait_for_a_silent_stream(monkeypatch):
    closed: list[str] = []
    monkeypatch.setattr(service, "_FIRST_EVENT_WAIT_SECONDS", 0.01)

    async def stream():
        try:
            await asyncio.sleep(60)
            yield "never"
        finally:
            closed.append("closed")

    _run(service._detach(stream()))

    assert closed == ["closed"]


def test_cancel_paused_task_is_idempotent_and_local_only(
    journal, model, monkeypatch, space, admitted
):
    _started_session(space)
    _queue(journal, "pending", "proj-1", "later")
    _queue(journal, "desktop", "other-project", "private")
    monkeypatch.setenv("EIGENT_MODEL_API_URL", "https://other.example.test/v1")
    for _ in range(2):
        assert (
            _run(service.cancel_queued_task("pending"))["status"]
            == "cancelled"
        )
    assert pinned_destination("proj-1", "pending") is None
    assert journal.get_follow_up_request("pending").status == "cancelled"
    with pytest.raises(DispatchError, match="No such queued Task"):
        _run(service.cancel_queued_task("desktop"))
    assert journal.get_follow_up_request("desktop").status == "pending"
    assert admitted == []


def test_cancel_during_admission_waits_for_the_first_attempt(
    journal, model, monkeypatch, space
):
    _started_session(space)
    _queue(journal, "pending", "proj-1", "later")
    _queue(journal, "other", "proj-1", "last")
    monkeypatch.setattr(service, "internal_request", _request)

    async def exercise():
        entered, release = asyncio.Event(), asyncio.Event()

        async def admit(chat, request, sign_in=None):
            journal.ensure_run(
                run_id=chat.run_id,
                project_id=chat.project_id,
                status="pending",
            )
            entered.set()
            await release.wait()
            journal.create_run_attempt(
                chat.run_id, request_id=chat.run_id, reason="initial_execution"
            )

        monkeypatch.setattr(service, "_admit", admit)
        dispatch = asyncio.create_task(FollowUpDispatcher().run_once())
        await asyncio.wait_for(entered.wait(), timeout=3)
        try:
            cancel = asyncio.create_task(service.cancel_queued_task("pending"))
            # A different queued Task can still be cancelled immediately.
            other = await asyncio.wait_for(
                service.cancel_queued_task("other"), timeout=3
            )
            assert other["status"] == "cancelled"
            assert not cancel.done()
            assert (await get_task("pending"))["status"] == "queued"
        finally:
            release.set()
            await dispatch
        with pytest.raises(DispatchError) as conflict:
            await cancel
        assert conflict.value.code == "task_already_started"
        assert journal.get_follow_up_request("pending").status == "admitted"

    _run(exercise())


@pytest.mark.parametrize("status", ["pending", "interrupted"])
def test_cancel_before_admission_closes_placeholder_and_skips_stale_snapshot(
    journal, model, monkeypatch, admitted, space, status
):
    _started_session(space)
    _queue(journal, "pending", "proj-1", "later")
    row = journal.get_follow_up_request("pending")
    journal.ensure_run(run_id="pending", project_id="proj-1", status=status)
    assert _run(get_task("pending"))["status"] == "queued"
    for _ in range(2):
        assert (
            _run(service.cancel_queued_task("pending"))["status"]
            == "cancelled"
        )
    assert journal.get_run("pending").status == "cancelled"
    assert _run(get_task("pending"))["status"] == "cancelled"
    # A dispatcher may have already checked the model before cancellation.
    monkeypatch.setattr(service, "_queue_pause", lambda *_: None)
    monkeypatch.setattr(service, "internal_request", _request)
    _run(
        FollowUpDispatcher()._admit_queued(
            journal, load_session("proj-1"), row
        )
    )
    assert not admitted
    with pytest.raises(DispatchError) as conflict:
        _run(
            start_task(
                _request(),
                project_id="proj-1",
                request_id="pending",
                prompt="later",
            )
        )
    assert conflict.value.code == "task_not_started"
