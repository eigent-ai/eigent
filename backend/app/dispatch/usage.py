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
"""Charge the account for the Tasks of a Session that runs on its models.

The app records each Task it runs on a cloud model, and the account is
charged from that record. A Session the Brain starts has no app, so the Brain
reports its Tasks to the Eigent server instead: ``ongoing`` when a Task
starts and ``done`` when it stops. Every Task of a Session names the Session
as the model service's end user, so the server charges what the Session's
total has grown by since its last charge. The model service counts a Task's
calls a little after they are made, so a Task is usually charged by the
server's regular check, within a few minutes of its ``done``.

A report never stops or fails a Task. It holds the Session's id and the
model, and nothing the Task read or wrote. When a report does not arrive,
for example because Eigent was closed while a Task ran, the server's regular
check charges the Session on its own.
"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any
from weakref import WeakValueDictionary

from app.dispatch.account import AccountModelError, AccountUsage, account_usage
from app.dispatch.sessions import load_session
from app.dispatch.settings import MODEL_SOURCE_ACCOUNT
from app.run_journal import get_default_run_journal
from app.run_journal.transitions import RUN_STOPPED_STATES

logger = logging.getLogger("dispatch.usage")

POLL_SECONDS = 3.0
# Waits before each new try of a "done" report the server could not take.
RETRY_DELAYS_SECONDS = (5.0, 15.0, 30.0, 60.0)
# How long a Task's Run may take to show in the journal after admission.
MISSING_RUN_SECONDS = 60.0


@dataclass(frozen=True)
class _Task:
    project_id: str
    run_id: str
    model_platform: str
    model_type: str


# One watch per Task, by Run id.
_WATCHES: dict[str, asyncio.Task[None]] = {}
# Reports of one Session go out in order: a Task's "done" before the next
# Task's "ongoing".
_SESSION_LOCKS: WeakValueDictionary[tuple[Any, str], asyncio.Lock] = (
    WeakValueDictionary()
)


def _session_lock(project_id: str) -> asyncio.Lock:
    key = (asyncio.get_running_loop(), project_id)
    lock = _SESSION_LOCKS.get(key)
    if lock is None:
        lock = asyncio.Lock()
        _SESSION_LOCKS[key] = lock
    return lock


def _run_status(run_id: str) -> str | None:
    run = get_default_run_journal().get_run(run_id)
    return None if run is None else str(run.status)


def _account_task(chat: Any) -> _Task | None:
    """The Task to report, when its Session runs on the account."""

    project_id = getattr(chat, "project_id", None)
    run_id = getattr(chat, "task_id", None)
    if not project_id or not run_id:
        return None
    session = load_session(project_id)
    if session is None or session.model_source != MODEL_SOURCE_ACCOUNT:
        return None
    return _Task(
        project_id=project_id,
        run_id=run_id,
        model_platform=str(getattr(chat, "model_platform", "") or "cloud"),
        model_type=str(getattr(chat, "model_type", "") or "cloud"),
    )


async def watch_task(chat: Any) -> None:
    """Report an admitted Task now, and again when it stops.

    Call it once the Task is admitted. It does nothing for a Session on the
    Brain's own model settings, or for a Task already watched.
    """

    try:
        task = await asyncio.to_thread(_account_task, chat)
        if task is None or task.run_id in _WATCHES:
            return
        # The account the Task runs on, read now: a later sign-in to
        # another account is not charged for this Task.
        reporter = await asyncio.to_thread(account_usage)
    except Exception as exc:
        logger.warning(
            "Cannot report this Task's usage to the Eigent account (%s)",
            type(exc).__name__,
        )
        return
    watch = asyncio.create_task(
        _watch(reporter, task), name=f"account-usage-{task.run_id}"
    )
    _WATCHES[task.run_id] = watch

    def forget(done: asyncio.Task[None]) -> None:
        if _WATCHES.get(task.run_id) is done:
            del _WATCHES[task.run_id]

    watch.add_done_callback(forget)


async def _watch(
    reporter: AccountUsage,
    task: _Task,
    *,
    status_of: Callable[[str], str | None] = _run_status,
    sleep: Callable[[float], Awaitable[Any]] = asyncio.sleep,
    clock: Callable[[], float] = time.monotonic,
) -> None:
    async with _session_lock(task.project_id):
        await _report(reporter, task, "ongoing", sleep=sleep, retries=())
        started = clock()
        while True:
            status = await asyncio.to_thread(status_of, task.run_id)
            if status in RUN_STOPPED_STATES:
                break
            if status is None and clock() - started > MISSING_RUN_SECONDS:
                break
            await sleep(POLL_SECONDS)
        await _report(
            reporter, task, "done", sleep=sleep, retries=RETRY_DELAYS_SECONDS
        )


async def _report(
    reporter: AccountUsage,
    task: _Task,
    status: str,
    *,
    sleep: Callable[[float], Awaitable[Any]],
    retries: tuple[float, ...],
) -> None:
    for delay in (*retries, None):
        try:
            charged = await asyncio.to_thread(
                reporter.report,
                task.project_id,
                status,
                model_platform=task.model_platform,
                model_type=task.model_type,
            )
        except AccountModelError as exc:
            # Only a server that could not answer (503) may answer later. A
            # refused sign-in or request will not change on its own.
            if exc.status_code == 503 and delay is not None:
                await sleep(delay)
                continue
            logger.warning(
                "The Eigent account did not take a Task's %s report (%s); "
                "its regular check charges the Session",
                status,
                exc.code,
            )
            return
        except Exception as exc:
            logger.warning(
                "Cannot report a Task's %s to the Eigent account (%s)",
                status,
                type(exc).__name__,
            )
            return
        if status == "done":
            # The model service counts a Task's last calls a little later,
            # so most of the charge usually comes from the server's regular
            # check, a few minutes after this report.
            logger.info(
                "Task %s stopped and was reported to the Eigent account "
                "(charged now: %s credits; usage the account counts later "
                "is charged within a few minutes)",
                task.run_id,
                charged,
            )
        return


async def stop_watches() -> None:
    """Stop watching at shutdown. The server charges what was not reported."""

    watches = list(_WATCHES.values())
    for watch in watches:
        watch.cancel()
    await asyncio.gather(*watches, return_exceptions=True)
    _WATCHES.clear()


__all__ = ["stop_watches", "watch_task"]
