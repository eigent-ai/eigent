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
"""Start, queue and resume Tasks the Brain owns.

Nothing here executes a Task. Each function builds the ``Chat`` a renderer
would have sent and hands it to the existing ``/chat`` admission, then drops
its stream subscriber: execution is owned by the Run coordinator and carries
on with no listener.
"""

from __future__ import annotations

import asyncio
import logging
import time
import uuid
from collections.abc import Callable
from contextlib import suppress
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from weakref import WeakValueDictionary

from fastapi import HTTPException
from starlette.requests import Request

from app.auth.cli_access import cli_scope_enabled, current_cli_token
from app.dispatch.account import (
    ACCOUNT_TOKEN_HEADER,
    AccountModelError,
    SignIn,
    sign_in_required,
)
from app.dispatch.sessions import (
    CLI_SESSION_PREFIX,
    DispatchSession,
    delete_session,
    forget_destination,
    is_safe_id,
    load_session,
    pin_destination,
    pinned_destination,
    save_session,
)
from app.dispatch.settings import (
    LOCAL_OWNER_EMAIL,
    MODEL_SOURCE_ACCOUNT,
    MODEL_SOURCE_OWN,
    DispatchModel,
    ModelNotConfiguredError,
    resolve_dispatch_model,
    resolve_session_model,
    resolve_space_folder,
    space_id_for_folder,
)
from app.dispatch.usage import watch_task as watch_usage
from app.exception.exception import UserException
from app.model.chat import Chat
from app.model.enums import Status
from app.permission_policy.protected import is_protected_path
from app.run_journal import SQLiteRunJournal, get_default_run_journal
from app.run_journal.models import FollowUpRequestRecord, RunRecord
from app.run_journal.transitions import RUN_TERMINAL_STATES
from app.run_runtime import get_default_run_coordinator
from app.run_runtime.admission import admission_to_thread
from app.service.task import get_task_lock_if_exists
from app.utils.workspace_paths import space_folder_conflict
from app.workspace_runtime.entry_guard import guard_legacy_execution_entry

logger = logging.getLogger("dispatch")

# Admission refusals that mean "this Session is busy", not "this Task is bad".
_BUSY_CODES = {"project_run_active", "project_consumer_active"}
_FIRST_EVENT_WAIT_SECONDS = 2.0

# A queued Task that hits a temporary error is tried again, waiting longer
# each time, and given up on only after this long.
_RETRY_FIRST_DELAY_SECONDS = 2.0
_RETRY_MAX_DELAY_SECONDS = 60.0
_RETRY_GIVE_UP_SECONDS = 600.0

# Starts still being admitted, by request id, with what each was asked to
# start. A client that timed out and asks again joins the start under way
# instead of beginning another one.
_STARTS_IN_FLIGHT: dict[
    str, tuple[tuple[Any, ...], asyncio.Future[dict[str, Any]]]
] = {}


# One Brain owns a journal. Serialize each queued Task's final status check
# and admission with cancellation. Locks disappear with their last waiter.
_QUEUE_LOCKS: WeakValueDictionary[
    tuple[asyncio.AbstractEventLoop, str], asyncio.Lock
] = WeakValueDictionary()


# The sign-in of each account Session that has Tasks waiting in line, by
# Session. Only here, in memory: after a restart those Tasks pause until the
# sign-in is sent again.
_WAITING_SIGN_INS: dict[str, SignIn] = {}


def _queue_lock(task_id: str) -> asyncio.Lock:
    key = (asyncio.get_running_loop(), task_id)
    return _QUEUE_LOCKS.setdefault(key, asyncio.Lock())


class DispatchError(Exception):
    """A refusal the client can act on, with a stable ``code``."""

    def __init__(self, status_code: int, code: str, message: str):
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


class _SessionBusy(Exception):
    pass


def _journal() -> SQLiteRunJournal:
    journal = get_default_run_journal()
    if not isinstance(journal, SQLiteRunJournal):
        raise DispatchError(
            503, "run_journal_unavailable", "The Task history is unavailable."
        )
    return journal


def internal_request() -> Request:
    """Stand in for the HTTP request when the Brain admits a queued Task.

    Admission reads only ``state`` and ``headers`` from it.
    """

    from app.router_layer.hands_resolver import get_hands_for_channel

    return Request(
        {
            "type": "http",
            "method": "POST",
            "path": "/v1/tasks",
            "headers": [],
            "query_string": b"",
            "client": ("127.0.0.1", 0),
            "state": {
                "channel": "cli",
                "hands": get_hands_for_channel("cli", None),
            },
        }
    )


def _build_chat(
    session: DispatchSession,
    *,
    run_id: str,
    prompt: str,
    attachments: list[str],
    model: DispatchModel,
    resume_request_id: str | None = None,
) -> Chat:
    return Chat(
        task_id=run_id,
        run_id=run_id,
        project_id=session.project_id,
        space_id=session.space_id,
        space_root_path=session.space_root_path,
        question=prompt,
        email=session.email,
        attaches=attachments,
        model_platform=model.model_platform,
        model_type=model.model_type,
        api_key=model.api_key,
        api_url=model.api_url,
        extra_params=model.extra_params,
        language=session.language,
        timezone=session.timezone,
        # Same as Desktop: what a Task may actually do is decided by the
        # Space's permission profile, not by this switch.
        allow_local_system=True,
        summary_prompt="",
        session_mode=session.session_mode,
        resume_request_id=resume_request_id,
    )


async def _detach(stream: Any) -> None:
    """Drop the admission's stream subscriber; the Task keeps running.

    The stream is a generator that only unsubscribes once it has started, so
    advance it one step before closing it.
    """

    try:
        await asyncio.wait_for(
            stream.__anext__(), timeout=_FIRST_EVENT_WAIT_SECONDS
        )
    except (StopAsyncIteration, TimeoutError):
        pass
    except Exception:
        logger.debug("Stream ended while detaching", exc_info=True)
    finally:
        with suppress(Exception):
            await stream.aclose()


async def _retire_idle_consumer(project_id: str) -> bool:
    """Stop the finished Task's idle consumer so the next one can start.

    Returns whether the Session is free of a live consumer afterwards. A
    consumer whose Task has not ended is left alone.
    """

    task_lock = get_task_lock_if_exists(project_id)
    if task_lock is None:
        return True
    coordinator = get_default_run_coordinator()
    owner = await coordinator.get_queue_owner(task_lock.queue)
    if owner is None:
        return True
    if task_lock.status != Status.done:
        return False
    run = await asyncio.to_thread(_journal().get_run, owner.run_id)
    if run is None or run.status not in RUN_TERMINAL_STATES:
        return False
    async with coordinator.admission_scope(
        owner.run_id, project_id=project_id
    ):
        await coordinator.retire(owner.run_id, command_queue=task_lock.queue)
    return await coordinator.get_queue_owner(task_lock.queue) is None


def _refusal(exc: HTTPException) -> DispatchError | _SessionBusy:
    detail = exc.detail
    code = detail.get("code") if isinstance(detail, dict) else None
    if code in _BUSY_CODES:
        return _SessionBusy()
    message = (
        detail.get("message") or code or str(detail)
        if isinstance(detail, dict)
        else str(detail)
    )
    return DispatchError(
        exc.status_code, str(code or "task_refused"), str(message)
    )


async def _admit(
    chat: Chat, request: Request, sign_in: SignIn | None = None
) -> None:
    """Run ``/chat`` admission for a Chat the Brain built."""

    # Imported late: the controller imports most of the Brain.
    from app.controller.chat_controller import post as admit_chat

    # No app confirms the workforce plan of a Task the Brain starts, so
    # step_solve starts the plan on its own. This holds for a direct
    # ``eigent run`` as much as for a queued Task.
    # A Desktop caller may also have supplied account credentials. A local
    # CLI Task must never inherit those for legacy step projection. The
    # sign-in a Task came with goes no further than its model and its usage.
    if (
        request.headers.get("authorization")
        or ACCOUNT_TOKEN_HEADER in request.headers
    ):
        request = Request({**request.scope, "headers": []})
    request.state.auto_start_plan = True
    await _retire_idle_consumer(chat.project_id)
    try:
        response = await admit_chat(chat, request)
    except HTTPException as exc:
        raise _refusal(exc) from exc
    except UserException as exc:
        raise DispatchError(
            409, exc.error_code or "task_refused", exc.description
        ) from exc
    await _detach(response.body_iterator)
    DISPATCHER.track(chat.project_id)
    # A Task on the account's models is reported, so the account is charged.
    await watch_usage(chat, sign_in)


def _validate_new_session(
    *,
    space_root_path: str | None,
    session_mode: str | None,
    model_type: str | None,
    model_source: str | None,
    language: str | None,
    timezone: str | None,
) -> DispatchSession:
    if not space_root_path:
        raise DispatchError(
            422,
            "space_folder_required",
            "A new Session needs a Space folder.",
        )
    if session_mode is None:
        raise DispatchError(
            422,
            "session_mode_required",
            "A new Session needs session_mode: single-agent or workforce.",
        )
    folder = resolve_space_folder(space_root_path)
    if not folder.is_dir():
        raise DispatchError(
            422,
            "space_folder_not_found",
            f"The Space folder does not exist: {folder}",
        )
    conflict = space_folder_conflict(folder, LOCAL_OWNER_EMAIL)
    if conflict is not None:
        from app.utils.workspace_resolver import SpaceFolderNotUsableError

        raise DispatchError(
            422, conflict, str(SpaceFolderNotUsableError(conflict))
        )
    return DispatchSession(
        project_id=f"{CLI_SESSION_PREFIX}{uuid.uuid4()}",
        space_id=space_id_for_folder(folder),
        space_root_path=str(folder),
        session_mode=session_mode,
        email=LOCAL_OWNER_EMAIL,
        model_type=(model_type or None),
        model_source=model_source or MODEL_SOURCE_OWN,
        language=language or "en",
        timezone=timezone,
    )


def _existing_session(
    project_id: str,
    *,
    session_mode: str | None,
    model_type: str | None,
    model_source: str | None = None,
) -> DispatchSession:
    session = load_session(project_id)
    if session is None and not _journal().list_runs(
        project_id=project_id, limit=1
    ):
        raise DispatchError(
            404,
            "session_not_found",
            f"No Session {project_id!r} was found.",
        )
    if session is None:
        raise DispatchError(
            409,
            "session_not_started_here",
            "This Session was not started from the command line, so "
            "Eigent has nothing to continue it with. Continue it in the "
            "app.",
        )
    if session_mode is not None and session_mode != session.session_mode:
        raise DispatchError(
            409,
            "session_mode_mismatch",
            f"This Session runs in {session.session_mode} mode.",
        )
    if (model_type and model_type != session.model_type) or (
        model_source
        and model_source != (session.model_source or MODEL_SOURCE_OWN)
    ):
        raise DispatchError(
            409,
            "session_model_mismatch",
            "A Session keeps the model it was started with.",
        )
    return session


def _model_refusal(
    exc: ModelNotConfiguredError | AccountModelError,
) -> DispatchError:
    if isinstance(exc, AccountModelError):
        return DispatchError(exc.status_code, exc.code, exc.message)
    return DispatchError(409, "model_not_configured", str(exc))


def _resolve_model_now(
    session: DispatchSession, sign_in: SignIn | None
) -> DispatchModel:
    try:
        model = resolve_session_model(
            session.model_source,
            session.model_type,
            sign_in=sign_in,
            new_session=not session.created_at,
        )
    except (ModelNotConfiguredError, AccountModelError) as exc:
        raise _model_refusal(exc) from exc
    if session.account_id and model.account_id != session.account_id:
        # The server charges a Session to the account it started on.
        raise DispatchError(
            409,
            "session_account_mismatch",
            "This Session runs on another Eigent account. Sign in to that "
            "account, or start a new Session.",
        )
    return model


async def _resolve_model(
    session: DispatchSession, sign_in: SignIn | None
) -> DispatchModel:
    """The Session's model. For an account this asks the Eigent server."""

    return await asyncio.to_thread(_resolve_model_now, session, sign_in)


def _with_model(
    session: DispatchSession, model: DispatchModel
) -> DispatchSession:
    """Keep the account and the model a new Session starts on."""

    if model.source != MODEL_SOURCE_ACCOUNT or not model.model_id:
        return session
    return session.with_account(model.account_id, model.model_id)


def _keep_sign_in(session: DispatchSession, sign_in: SignIn | None) -> None:
    """Hold a sign-in the server accepted, for the Session's queued Tasks."""

    if session.model_source == MODEL_SOURCE_ACCOUNT and sign_in is not None:
        _WAITING_SIGN_INS[session.project_id] = sign_in


def _task_response(
    session: DispatchSession, run_id: str, status: str
) -> dict[str, Any]:
    return {
        "task_id": run_id,
        "run_id": run_id,
        "project_id": session.project_id,
        "space_id": session.space_id,
        "session_mode": session.session_mode,
        "model_source": session.model_source or MODEL_SOURCE_OWN,
        "status": status,
        "events": f"/runs/{run_id}/stream",
    }


def _check_paths(session: DispatchSession, attachments: list[str]) -> None:
    if is_protected_path(session.space_root_path):
        raise DispatchError(
            422, "protected_space", "Choose a different folder for this Space."
        )
    for path in attachments:
        if is_protected_path(path, workspace_root=session.space_root_path):
            raise DispatchError(
                422, "protected_attachment", "Remove the protected attachment."
            )


def _queue_pause(session: DispatchSession, request_id: str) -> str | None:
    """Why a queued Task cannot start as things are.

    Read on this computer only, so a status request never waits on the
    Eigent server. What only the server can say is found when the Task is
    admitted.
    """

    if not current_cli_token() or not cli_scope_enabled("dispatch"):
        return "Enable command line dispatch and restart Eigent."
    if session.model_source == MODEL_SOURCE_ACCOUNT:
        if session.project_id in _WAITING_SIGN_INS:
            return None
        return (
            "Eigent needs your sign-in again. Run eigent login if you are "
            "signed out, then send this Session another message, or this "
            f"same Task again with --request-id {request_id}."
        )
    try:
        destination = resolve_dispatch_model(session.model_type).destination
    except ModelNotConfiguredError as exc:
        return str(exc)
    pin = pinned_destination(session.project_id, request_id)
    if pin is None:
        return (
            "Resend this Task with eigent send, the same Session, "
            "--request-id, text and attachments to confirm the current "
            "model settings."
        )
    if pin != destination:
        return "Restore the model, provider and endpoint used when queued."
    return None


def _queue_state(project_id: str, request_id: str) -> dict[str, str]:
    session = load_session(project_id)
    if session is None:
        return {}
    reason = _queue_pause(session, request_id)
    return {"paused_reason": reason} if reason else {}


async def _enqueue(
    session: DispatchSession,
    *,
    run_id: str,
    prompt: str,
    attachments: list[str],
    model: DispatchModel,
    sign_in: SignIn | None,
) -> dict[str, Any]:
    # Write the pin before the row becomes visible to the dispatcher. Only
    # the journal can create work. A missing pin always pauses admission.
    await asyncio.to_thread(
        pin_destination, session.project_id, run_id, model.destination
    )
    try:
        await asyncio.to_thread(
            _journal().put_follow_up_request,
            request_id=run_id,
            project_id=session.project_id,
            content=prompt,
            attachment_paths=attachments,
            delivery_mode="wait",
            source="local",
            reject_managed=True,
        )
    except ValueError as exc:
        raise DispatchError(422, "task_refused", str(exc)) from exc
    # After the row is stored: the dispatcher drops the sign-in of a Session
    # that has nothing waiting.
    _keep_sign_in(session, sign_in)
    DISPATCHER.wake()
    return _task_response(session, run_id, "queued")


def _request_id_reused(request_id: str) -> DispatchError:
    return DispatchError(
        409,
        "request_id_reused",
        f"request_id {request_id!r} already belongs to a different Task.",
    )


def _recorded_prompt(journal: SQLiteRunJournal, run_id: str) -> str | None:
    """The prompt a started Task recorded, or None if it has none yet."""

    events = journal.list_events(
        run_id, limit=1, event_type_prefix="user.message"
    )
    for event in events:
        content = event.payload.get("content")
        if isinstance(content, str):
            return content
    return None


def _task_records(
    journal: SQLiteRunJournal, task_id: str
) -> tuple[RunRecord | None, FollowUpRequestRecord | None]:
    # Preparation can leave an empty Run before the first Attempt. The
    # queue row is authoritative until that Attempt admits it.
    run = journal.get_run(task_id)
    if run is None:
        return None, journal.get_follow_up_request(task_id)
    if run.active_attempt_id is None and run.status in {
        "pending",
        "interrupted",
        "cancelled",
    }:
        queued = journal.get_follow_up_request(task_id)
        if (
            queued
            and queued.project_id == run.project_id
            and queued.status != "admitted"
        ):
            return None, queued
    return run, None


async def _repeated_start(
    run_id: str,
    *,
    prompt: str,
    project_id: str | None,
    space_root_path: str | None,
    attachments: list[str],
    sign_in: SignIn | None,
) -> dict[str, Any] | None:
    """What an earlier start with this request id did, or None if none did.

    A repeat must ask for the same thing: the same Session, or for a new
    Session the same folder.
    """

    journal = _journal()
    run, queued = await asyncio.to_thread(_task_records, journal, run_id)
    if run is not None:
        first_prompt = await asyncio.to_thread(
            _recorded_prompt, journal, run_id
        )
        if first_prompt is not None and first_prompt.strip() != prompt.strip():
            raise _request_id_reused(run_id)
        owner_project, status = run.project_id, "started"
    else:
        if queued is None:
            return None
        if (
            queued.content != prompt.strip()
            or tuple(attachments) != queued.attachment_paths
        ):
            raise _request_id_reused(run_id)
        owner_project = queued.project_id
        if queued.status == "pending":
            status = "queued"
        elif queued.status == "admitted":
            status = "started"
        else:
            raise DispatchError(
                409,
                "task_not_started",
                "This Task was queued but did not start"
                + (f": {queued.last_error}" if queued.last_error else "."),
            )
    if project_id is not None and project_id != owner_project:
        raise _request_id_reused(run_id)
    session = await asyncio.to_thread(load_session, owner_project)
    if session is None:
        raise _request_id_reused(run_id)
    if (
        project_id is None
        and space_root_path
        and resolve_space_folder(space_root_path)
        != Path(session.space_root_path)
    ):
        raise _request_id_reused(run_id)
    if status == "queued":
        if session.model_source == MODEL_SOURCE_ACCOUNT:
            waiting = _WAITING_SIGN_INS.get(owner_project)
            if waiting is None and sign_in is None:
                raise _model_refusal(sign_in_required())
            if sign_in is not None and sign_in != waiting:
                # The same Task sent again brings back a sign-in that was
                # lost in a restart, or replaces one that has expired.
                await _resolve_model(session, sign_in)
                _keep_sign_in(session, sign_in)
                DISPATCHER.wake()
        elif (
            await asyncio.to_thread(pinned_destination, owner_project, run_id)
            is None
            and project_id == owner_project
            and current_cli_token()
        ):
            # An explicit identical send recovers a pre-pin queue row.
            await asyncio.to_thread(_check_paths, session, attachments)
            model = await _resolve_model(session, None)
            await asyncio.to_thread(
                pin_destination, owner_project, run_id, model.destination
            )
            DISPATCHER.wake()
        reason = await asyncio.to_thread(_queue_pause, session, run_id)
        if reason:
            raise DispatchError(409, "queued_task_paused", reason)
    return _task_response(session, run_id, status)


async def start_task(
    request: Request,
    *,
    prompt: str,
    project_id: str | None = None,
    space_root_path: str | None = None,
    session_mode: str | None = None,
    request_id: str | None = None,
    attachments: list[str] | None = None,
    model_type: str | None = None,
    model_source: str | None = None,
    sign_in: SignIn | None = None,
    language: str | None = None,
    timezone: str | None = None,
) -> dict[str, Any]:
    """Start a Task, or queue it behind the Session's running one.

    With a ``request_id`` the call is safe to repeat. The id becomes the
    Task id, and a repeat returns the Task the first call started or queued,
    also while that call is still preparing it, instead of starting another.
    """

    attachments = list(attachments or [])
    if request_id is not None and not is_safe_id(request_id):
        raise DispatchError(
            422, "invalid_request_id", "request_id has unsupported characters."
        )
    run_id = request_id or str(uuid.uuid4())
    fields: dict[str, Any] = {
        "prompt": prompt,
        "project_id": project_id,
        "space_root_path": space_root_path,
        "session_mode": session_mode,
        "attachments": attachments,
        "model_type": model_type,
        "model_source": model_source,
        "sign_in": sign_in,
        "language": language,
        "timezone": timezone,
    }
    if request_id is None:
        return await _start_new_task(request, run_id=run_id, **fields)

    asked_for = (prompt.strip(), project_id, space_root_path, *attachments)
    in_flight = _STARTS_IN_FLIGHT.get(run_id)
    if in_flight is not None:
        first_asked_for, future = in_flight
        if first_asked_for != asked_for:
            raise _request_id_reused(run_id)
        return await asyncio.shield(future)

    async def start_once() -> dict[str, Any]:
        repeated = await _repeated_start(
            run_id,
            prompt=prompt,
            project_id=project_id,
            space_root_path=space_root_path,
            attachments=attachments,
            sign_in=sign_in,
        )
        if repeated is not None:
            return repeated
        return await _start_new_task(request, run_id=run_id, **fields)

    # Registered before the first await, so two requests that arrive
    # together cannot both start the Task.
    future = asyncio.ensure_future(start_once())
    _STARTS_IN_FLIGHT[run_id] = (asked_for, future)

    def forget(done: asyncio.Future[dict[str, Any]]) -> None:
        if _STARTS_IN_FLIGHT.get(run_id, (None, None))[1] is done:
            del _STARTS_IN_FLIGHT[run_id]
        if not done.cancelled():
            # Seen here, so an abandoned start logs no "never retrieved".
            done.exception()

    future.add_done_callback(forget)
    # Shielded: a client that gives up does not stop a start under way; its
    # retry joins it.
    return await asyncio.shield(future)


async def _start_new_task(
    request: Request,
    *,
    run_id: str,
    prompt: str,
    project_id: str | None,
    space_root_path: str | None,
    session_mode: str | None,
    attachments: list[str],
    model_type: str | None,
    model_source: str | None,
    sign_in: SignIn | None,
    language: str | None,
    timezone: str | None,
) -> dict[str, Any]:
    journal = _journal()
    is_new_session = project_id is None
    if is_new_session:
        session = _validate_new_session(
            space_root_path=space_root_path,
            session_mode=session_mode,
            model_type=model_type,
            model_source=model_source,
            language=language,
            timezone=timezone,
        )
    else:
        session = _existing_session(
            project_id,
            session_mode=session_mode,
            model_type=model_type,
            model_source=model_source,
        )
    await asyncio.to_thread(_check_paths, session, attachments)
    model = await _resolve_model(session, sign_in)
    await guard_legacy_execution_entry(journal, project_id=session.project_id)

    if not is_new_session:
        active = await asyncio.to_thread(
            journal.get_active_project_run, session.project_id
        )
        pending = await asyncio.to_thread(
            journal.list_follow_up_requests, project_id=session.project_id
        )
        if pending:
            # Tasks already in line may have lost theirs in a restart.
            _keep_sign_in(session, sign_in)
            # Do not let later Tasks bypass a paused head or silently join
            # a queue that cannot advance under the current settings.
            reason = await asyncio.to_thread(
                _queue_pause, session, pending[0].request_id
            )
            if reason:
                raise DispatchError(
                    409,
                    "queued_task_paused",
                    f"Task {pending[0].request_id} is paused. {reason}",
                )
        if pending or (active is not None and active.run_id != run_id):
            return await _enqueue(
                session,
                run_id=run_id,
                prompt=prompt,
                attachments=attachments,
                model=model,
                sign_in=sign_in,
            )
    else:
        session = await asyncio.to_thread(
            save_session, _with_model(session, model)
        )

    chat = _build_chat(
        session,
        run_id=run_id,
        prompt=prompt,
        attachments=attachments,
        model=model,
    )
    try:
        await _admit(chat, request, sign_in)
    except _SessionBusy:
        if is_new_session:
            raise DispatchError(
                409, "project_run_active", "The Session is busy."
            ) from None
        return await _enqueue(
            session,
            run_id=run_id,
            prompt=prompt,
            attachments=attachments,
            model=model,
            sign_in=sign_in,
        )
    except BaseException:
        if is_new_session and (
            await asyncio.to_thread(journal.get_run, run_id) is None
        ):
            # Nothing was admitted, so there is no Session to continue.
            await asyncio.to_thread(delete_session, session.project_id)
        raise
    return _task_response(session, run_id, "started")


async def get_task(task_id: str) -> dict[str, Any]:
    """Status of a Task that has started or is still queued."""

    journal = _journal()
    run, queued = await asyncio.to_thread(_task_records, journal, task_id)
    if run is not None:
        return {
            "task_id": run.run_id,
            "run_id": run.run_id,
            "project_id": run.project_id,
            "status": run.status,
            "terminal_reason": run.terminal_reason,
            "queued": False,
        }
    if queued is None:
        raise DispatchError(404, "task_not_found", "No such Task.")
    return {
        "task_id": queued.request_id,
        "run_id": None,
        "project_id": queued.project_id,
        "status": "queued" if queued.status == "pending" else queued.status,
        "terminal_reason": queued.last_error,
        "queued": True,
        **(
            await asyncio.to_thread(_queue_state, queued.project_id, task_id)
            if queued.status == "pending"
            else {}
        ),
    }


async def cancel_queued_task(task_id: str) -> dict[str, str]:
    """Cancel only a follow-up owned by a command-line Session."""
    async with _queue_lock(task_id):
        await admission_to_thread(_cancel_queued, _journal(), task_id)
    DISPATCHER.wake()
    return {"task_id": task_id, "status": "cancelled"}


def _cancel_queued(journal: SQLiteRunJournal, task_id: str) -> None:
    row = journal.get_follow_up_request(task_id)
    if row is None or row.source != "local":
        raise DispatchError(404, "task_not_found", "No such queued Task.")
    session = load_session(row.project_id)
    if session is None or session.email != LOCAL_OWNER_EMAIL:
        raise DispatchError(404, "task_not_found", "No such queued Task.")
    result = journal.cancel_follow_up_request(
        request_id=task_id,
        project_id=row.project_id,
        reject_managed=True,
    )
    if result.status != "cancelled":
        raise DispatchError(
            409,
            "task_already_started",
            "Task already started. Use eigent stop without --queued.",
        )
    # A failed preparation or a crash may have left an attempt-less Run.
    # Close only that placeholder, never a consumer-owned Task.
    run = journal.get_run(task_id)
    if (
        run is not None
        and run.project_id == row.project_id
        and run.status in {"pending", "interrupted"}
        and run.active_attempt_id is None
        and not journal.list_run_attempts(task_id)
    ):
        cancel_id = run.cancel_request_id or f"queued:{task_id}"
        if not run.cancel_request_id:
            journal.request_cancel(
                task_id, request_id=cancel_id, reason="explicit_cancel"
            )
        journal.complete_cancel(task_id, request_id=cancel_id)
    forget_destination(row.project_id, task_id)


async def list_queued_tasks(project_id: str) -> list[dict[str, Any]]:
    """Tasks waiting in a Session's queue, oldest first. They have no Run yet."""

    journal = _journal()
    queued = await asyncio.to_thread(
        journal.list_follow_up_requests, project_id=project_id
    )
    return [
        {
            "task_id": item.request_id,
            "run_id": item.request_id,
            "project_id": item.project_id,
            "status": "queued",
            "queued": True,
            "created_at": item.created_at,
            "updated_at": item.updated_at,
            **(
                await asyncio.to_thread(
                    _queue_state, item.project_id, item.request_id
                )
            ),
        }
        for item in queued
    ]


def _original_prompt(journal: SQLiteRunJournal, run_id: str) -> str:
    events = journal.list_events(
        run_id, limit=20, event_type_prefix="user.message"
    )
    for event in events:
        content = event.payload.get("content")
        if isinstance(content, str) and content.strip():
            return content
    return "Resume the interrupted Task."


async def resume_task(
    request: Request,
    task_id: str,
    *,
    request_id: str | None = None,
    sign_in: SignIn | None = None,
) -> dict[str, Any]:
    """Resume an interrupted Task in a Session the Brain started."""

    journal = _journal()
    run, _ = await asyncio.to_thread(_task_records, journal, task_id)
    if run is None:
        raise DispatchError(404, "task_not_found", "No such Task.")
    session = _existing_session(
        run.project_id, session_mode=None, model_type=None
    )
    resume_request_id = request_id or f"resume-{uuid.uuid4()}"
    if not is_safe_id(resume_request_id):
        raise DispatchError(
            422, "invalid_request_id", "request_id has unsupported characters."
        )
    if run.status != "interrupted" and request_id is None:
        raise DispatchError(
            409,
            "task_not_interrupted",
            f"Only an interrupted Task can be resumed; this one is "
            f"{run.status}.",
        )
    await asyncio.to_thread(_check_paths, session, [])
    model = await _resolve_model(session, sign_in)
    await guard_legacy_execution_entry(
        journal, project_id=session.project_id, run_id=task_id
    )
    prompt = await asyncio.to_thread(_original_prompt, journal, task_id)
    chat = _build_chat(
        session,
        run_id=task_id,
        prompt=prompt,
        attachments=[],
        model=model,
        resume_request_id=resume_request_id,
    )
    try:
        await _admit(chat, request, sign_in)
    except _SessionBusy:
        raise DispatchError(
            409,
            "project_run_active",
            "Another Task in this Session must finish or be stopped first.",
        ) from None
    # Tasks already in line may have lost theirs in a restart.
    _keep_sign_in(session, sign_in)
    return _task_response(session, task_id, "started")


def _is_temporary(exc: BaseException) -> bool:
    """Whether trying the same queued Task again later may work.

    A refusal about the Task itself (a 4xx answer) will not change on its
    own. A server-side or unexpected error says nothing about the Task.
    """

    if isinstance(exc, DispatchError):
        return exc.status_code >= 500 or exc.status_code in {408, 429}
    return True


@dataclass
class _Retry:
    first_failed_at: float
    next_try_at: float
    failures: int = 0


class FollowUpDispatcher:
    """Admit queued Tasks for Brain-owned Sessions when the Session is free.

    Desktop's renderer does this for the Sessions it shows. Sessions started
    through ``/v1/tasks`` have no renderer, so the Brain does it. The queue
    row is the authority: it is durable, and admission marks it admitted in
    the same transaction as the Run's first Attempt, so a crash between the
    two cannot start a Task twice.
    """

    def __init__(
        self,
        interval_seconds: float = 2.0,
        *,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._interval = interval_seconds
        self._clock = clock
        # Queued Tasks waiting to be tried again after a temporary error.
        self._retries: dict[str, _Retry] = {}
        self._wake = asyncio.Event()
        self._task: asyncio.Task[None] | None = None
        # Brain-owned Sessions that may still have a live consumer to retire.
        self._tracked: set[str] = set()

    def wake(self) -> None:
        self._wake.set()

    def track(self, project_id: str) -> None:
        self._tracked.add(project_id)
        self._wake.set()

    def start(self) -> None:
        if self._task is None or self._task.done():
            # Start awake, to pick up rows queued before a restart.
            self._wake = asyncio.Event()
            self._wake.set()
            self._task = asyncio.create_task(
                self._run(), name="dispatch-follow-ups"
            )

    async def stop(self) -> None:
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        self._tracked.clear()
        self._retries.clear()
        _WAITING_SIGN_INS.clear()

    async def _run(self) -> None:
        work_left = True
        while True:
            try:
                await asyncio.wait_for(
                    self._wake.wait(),
                    timeout=self._interval if work_left else None,
                )
            except TimeoutError:
                pass
            self._wake.clear()
            try:
                work_left = await self.run_once()
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("Follow-up dispatch failed; will retry")
                work_left = True

    async def run_once(self) -> bool:
        """One pass. Returns whether there is anything left to wait for."""

        journal = _journal()
        sign_ins = dict(_WAITING_SIGN_INS)
        pending = await asyncio.to_thread(
            journal.list_pending_follow_up_requests_by_source, source="local"
        )
        work_left = False
        seen: set[str] = set()
        for row in pending:
            if row.project_id in seen:
                continue
            seen.add(row.project_id)
            session = await asyncio.to_thread(load_session, row.project_id)
            if session is None:
                # Started from Desktop: the renderer dispatches it.
                continue
            work_left = True
            retry = self._retries.get(row.request_id)
            if retry is not None and self._clock() < retry.next_try_at:
                continue
            active = await asyncio.to_thread(
                journal.get_active_project_run, row.project_id
            )
            if active is not None:
                continue
            await self._admit_queued(journal, session, row)

        # Forget retries of Tasks that started or were removed from the queue.
        pending_ids = {row.request_id for row in pending}
        for request_id in list(self._retries):
            if request_id not in pending_ids:
                del self._retries[request_id]

        # Hold no sign-in for a Session with nothing left in line, unless a
        # Task that was queued during this pass has just brought it.
        for project_id, sign_in in sign_ins.items():
            if (
                project_id not in seen
                and _WAITING_SIGN_INS.get(project_id) is sign_in
            ):
                del _WAITING_SIGN_INS[project_id]

        for project_id in list(self._tracked):
            if project_id in seen:
                continue
            if await _retire_idle_consumer(project_id):
                self._tracked.discard(project_id)
        return work_left or bool(self._tracked)

    async def _admit_queued(
        self, journal: SQLiteRunJournal, session: DispatchSession, row: Any
    ) -> None:
        if await asyncio.to_thread(_queue_pause, session, row.request_id):
            self._retries.pop(row.request_id, None)
            return
        sign_in = _WAITING_SIGN_INS.get(session.project_id)
        try:
            await asyncio.to_thread(
                _check_paths, session, list(row.attachment_paths)
            )
            # For an account this asks the Eigent server for a fresh key.
            model = await _resolve_model(session, sign_in)
            chat = _build_chat(
                session,
                run_id=row.request_id,
                prompt=row.content,
                attachments=list(row.attachment_paths),
                model=model,
            )
            async with _queue_lock(row.request_id):
                latest = await asyncio.to_thread(
                    journal.get_follow_up_request, row.request_id
                )
                if (
                    latest is None
                    or latest.status != "pending"
                    or not current_cli_token()
                    or not cli_scope_enabled("dispatch")
                ):
                    return
                if model.destination != await asyncio.to_thread(
                    pinned_destination, session.project_id, row.request_id
                ):
                    # The settings changed while the model was resolved:
                    # the Task stays queued and shows why on the next pass.
                    return
                await _admit(chat, internal_request(), sign_in)
        except _SessionBusy:
            return
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            message = getattr(exc, "message", None) or str(exc) or repr(exc)
            if getattr(exc, "code", None) == "account_sign_in_expired":
                # Not the Task's fault: it waits for a new sign-in.
                if _WAITING_SIGN_INS.get(session.project_id) is sign_in:
                    del _WAITING_SIGN_INS[session.project_id]
                self._retries.pop(row.request_id, None)
                return
            if _is_temporary(exc) and self._retry_later(row.request_id):
                logger.warning(
                    "Queued Task could not start yet; will try again",
                    extra={"request_id": row.request_id, "error": message},
                )
                return
            self._retries.pop(row.request_id, None)
            logger.warning(
                "Queued Task could not start",
                extra={"request_id": row.request_id, "error": message},
            )
            with suppress(Exception):
                await asyncio.to_thread(
                    journal.reject_follow_up_request,
                    request_id=row.request_id,
                    project_id=row.project_id,
                    error=message[:2000],
                )
        else:
            self._retries.pop(row.request_id, None)
        await asyncio.to_thread(
            forget_destination, row.project_id, row.request_id
        )

    def _retry_later(self, request_id: str) -> bool:
        """Schedule another try. False once the Task has waited too long."""

        now = self._clock()
        retry = self._retries.setdefault(
            request_id, _Retry(first_failed_at=now, next_try_at=now)
        )
        if now - retry.first_failed_at >= _RETRY_GIVE_UP_SECONDS:
            return False
        retry.failures += 1
        retry.next_try_at = now + min(
            _RETRY_FIRST_DELAY_SECONDS * 2 ** (retry.failures - 1),
            _RETRY_MAX_DELAY_SECONDS,
        )
        return True


DISPATCHER = FollowUpDispatcher()


__all__ = [
    "DISPATCHER",
    "DispatchError",
    "FollowUpDispatcher",
    "cancel_queued_task",
    "get_task",
    "internal_request",
    "resume_task",
    "start_task",
]
