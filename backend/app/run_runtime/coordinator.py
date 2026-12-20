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

"""Process-local RunCoordinator and disposable RuntimeHandle.

The coordinator deliberately owns only live process resources. Canonical Run
facts remain in RunJournal; losing every handle on Brain restart is expected.
"""

from __future__ import annotations

import asyncio
import logging
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any

from app.run_journal.models import latest_environment_attempt
from app.run_journal.transitions import RUN_TERMINAL_STATES

if TYPE_CHECKING:
    from app.run_journal.models import (
        AttemptEnvironmentBinding,
        CommittedRunEvent,
        RunAttemptRecord,
    )
    from app.run_journal.store import SQLiteRunJournal

logger = logging.getLogger("run_runtime.coordinator")

_STREAM_CLOSED = object()
_DEFAULT_SUBSCRIBER_BUFFER = 256

StreamFactory = Callable[[], AsyncIterator[str]]


class RunRuntimeError(RuntimeError):
    pass


class RunExecutionError(RunRuntimeError):
    pass


class RunInterruptedError(RunRuntimeError):
    """Execution stopped for a retryable reason and may be resumed safely."""

    def __init__(self, message: str, *, reason: str) -> None:
        super().__init__(message)
        self.reason = reason


class SubscriberLaggedError(RunRuntimeError):
    pass


class RuntimeSubscription(AsyncIterator[str]):
    """One detachable live subscriber; closing it never cancels execution."""

    def __init__(
        self,
        handle: RuntimeHandle,
        subscriber_id: str,
        queue: asyncio.Queue[Any],
    ) -> None:
        self.handle = handle
        self.subscriber_id = subscriber_id
        self._queue = queue
        self._closed = False

    def __aiter__(self) -> RuntimeSubscription:
        return self

    async def __anext__(self) -> str:
        if self._closed:
            raise StopAsyncIteration
        item = await self._queue.get()
        if item is _STREAM_CLOSED:
            await self.aclose()
            raise StopAsyncIteration
        if isinstance(item, Exception):
            await self.aclose()
            raise item
        return str(item)

    async def aclose(self) -> None:
        if self._closed:
            return
        self._closed = True
        self.handle.detach_subscriber(self.subscriber_id)


@dataclass
class RuntimeHandle:
    """Disposable resources for one currently executing Run."""

    run_id: str
    command_queue: asyncio.Queue[Any] | None = None
    cancel_event: asyncio.Event = field(default_factory=asyncio.Event)
    deadline_changed_event: asyncio.Event = field(
        default_factory=asyncio.Event
    )
    execution_task: asyncio.Task[None] | None = None
    deadline_task: asyncio.Task[None] | None = None
    started_at: float = field(default_factory=time.time)
    consumer_heartbeat_at: float = field(default_factory=time.time)
    completed_at: float | None = None
    retiring: bool = False
    _subscribers: dict[str, asyncio.Queue[Any]] = field(
        default_factory=dict, init=False, repr=False
    )
    _dormant: _DormantExecution | None = field(
        default=None, init=False, repr=False
    )

    @property
    def attempt_id(self) -> str | None:
        return self._dormant.attempt_id if self._dormant else None

    @property
    def generation(self) -> int | None:
        return self._dormant.generation if self._dormant else None

    @property
    def activated(self) -> bool:
        return self._dormant is not None and self._dormant.activated

    @property
    def runner_started(self) -> bool:
        return self._dormant is not None and self._dormant.runner_started

    @property
    def subscriber_count(self) -> int:
        return len(self._subscribers)

    @property
    def consumer_alive(self) -> bool:
        task = self.execution_task
        return task is not None and not task.done()

    def subscribe(
        self, *, max_buffer: int = _DEFAULT_SUBSCRIBER_BUFFER
    ) -> RuntimeSubscription:
        if max_buffer < 1:
            raise ValueError("subscriber max_buffer must be positive")
        subscriber_id = str(uuid.uuid4())
        # Reserve one slot for the terminal marker. Otherwise a source that
        # fills the data buffer and immediately completes would be reported as
        # lagged even though the subscriber has not exceeded its allowance.
        queue: asyncio.Queue[Any] = asyncio.Queue(maxsize=max_buffer + 1)
        self._subscribers[subscriber_id] = queue
        if self.completed_at is not None:
            queue.put_nowait(_STREAM_CLOSED)
        return RuntimeSubscription(self, subscriber_id, queue)

    def detach_subscriber(self, subscriber_id: str) -> None:
        self._subscribers.pop(subscriber_id, None)

    def publish(self, data: str) -> None:
        self.consumer_heartbeat_at = time.time()
        for subscriber_id, queue in list(self._subscribers.items()):
            try:
                if queue.qsize() >= queue.maxsize - 1:
                    raise asyncio.QueueFull
                queue.put_nowait(data)
            except asyncio.QueueFull:
                self._terminate_queue(
                    queue,
                    SubscriberLaggedError(
                        f"subscriber for run {self.run_id!r} fell behind"
                    ),
                )
                self._subscribers.pop(subscriber_id, None)

    def finish(self, error: Exception | None = None) -> None:
        if self.completed_at is not None:
            return
        self.completed_at = time.time()
        deadline_task = self.deadline_task
        if (
            deadline_task is not None
            and deadline_task is not asyncio.current_task()
        ):
            deadline_task.cancel()
        for queue in list(self._subscribers.values()):
            terminal = error if error is not None else _STREAM_CLOSED
            try:
                queue.put_nowait(terminal)
            except asyncio.QueueFull:
                self._terminate_queue(
                    queue,
                    SubscriberLaggedError(
                        f"subscriber for run {self.run_id!r} fell behind"
                    ),
                )
        self._subscribers.clear()

    async def wait(self) -> None:
        task = self.execution_task
        if task is not None and task is not asyncio.current_task():
            await asyncio.shield(task)

    async def cancel(self) -> None:
        self.cancel_event.set()
        task = self.execution_task
        if task is None or task.done():
            return
        dormant = self._dormant
        if dormant is not None:
            if task is asyncio.current_task():
                raise RunRuntimeError("isolated runner cannot await itself")
            # Wake an unstarted wrapper without entering the runner. For a
            # running owner, inject cancellation only once: further requests
            # must not interrupt its writer settlement/finalizer cleanup.
            dormant.gate.set()
            if dormant.runner_started and not dormant.cancel_sent:
                dormant.cancel_sent = True
                task.cancel()
            await asyncio.shield(asyncio.gather(task, return_exceptions=True))
            return
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    @staticmethod
    def _terminate_queue(queue: asyncio.Queue[Any], item: Any) -> None:
        while not queue.empty():
            try:
                queue.get_nowait()
            except asyncio.QueueEmpty:
                break
        queue.put_nowait(item)


@dataclass
class _AdmissionGate:
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    users: int = 0


@dataclass
class _DormantExecution:
    attempt_id: str
    generation: int
    runner: Callable[[RuntimeHandle], Awaitable[None]] | None
    gate: asyncio.Event = field(default_factory=asyncio.Event)
    activated: bool = False
    runner_started: bool = False
    cancel_sent: bool = False


class RunCoordinator:
    """Own live execution tasks separately from transport subscribers."""

    def __init__(self, journal: SQLiteRunJournal | None = None) -> None:
        self._handles: dict[str, RuntimeHandle] = {}
        # Retain completed owner identities until close. An exact retry must
        # not restart an Attempt whose runner ended before durable settlement.
        self._dormant_handles: dict[str, RuntimeHandle] = {}
        self._dormant_closing = False
        self._admission_gates: dict[str, _AdmissionGate] = {}
        # Cleared only while journal-wide maintenance runs; see
        # ``admissions_paused``.
        self._admissions_open = asyncio.Event()
        self._admissions_open.set()
        self._lock = asyncio.Lock()
        self._environment_releases: dict[str, asyncio.Task[None]] = {}
        self._journal = journal

    def _run_journal(self) -> SQLiteRunJournal:
        if self._journal is not None:
            return self._journal
        from app.run_journal.runtime import get_default_run_journal

        return get_default_run_journal()

    def bind_journal(self, journal: SQLiteRunJournal) -> None:
        """Bind the production store before admitting execution.

        Tests and read-only coordinator uses stay lazy and never create a
        database merely by constructing the process singleton.
        """

        if self._journal is None:
            self._journal = journal
        elif self._journal is not journal:
            if self._handles:
                raise RunRuntimeError(
                    "cannot replace RunJournal while Runs are active"
                )
            self._journal = journal

    @asynccontextmanager
    async def admission_scope(
        self,
        run_id: str,
        *,
        project_id: str | None = None,
    ) -> AsyncIterator[None]:
        """Serialize admission with Run controls and legacy Project writers.

        The controller must enter this scope before creating durable memory,
        mutating compatibility TaskLock state, or queueing the initial command.
        Legacy ``/chat`` also needs a Project gate because different Run ids
        share one mutable TaskLock queue. Always acquire that gate before the
        Run gate; canonical controls acquire only the Run gate, so admission
        cannot race cancellation/resume or introduce a reverse lock order.
        A concurrent retry can attach without repeating admission effects.
        """

        gate_keys = [f"run:{run_id}"]
        if project_id:
            gate_keys.insert(0, f"project:{project_id}")
        gates: list[tuple[str, _AdmissionGate]] = []
        while not gates:
            await self._admissions_open.wait()
            async with self._lock:
                if not self._admissions_open.is_set():
                    continue
                for gate_key in gate_keys:
                    gate = self._admission_gates.get(gate_key)
                    if gate is None:
                        gate = _AdmissionGate()
                        self._admission_gates[gate_key] = gate
                    gate.users += 1
                    gates.append((gate_key, gate))

        acquired: list[_AdmissionGate] = []
        try:
            for _, gate in gates:
                await gate.lock.acquire()
                acquired.append(gate)
            yield
        finally:
            for gate in reversed(acquired):
                gate.lock.release()
            async with self._lock:
                for gate_key, gate in gates:
                    gate.users -= 1
                    if (
                        gate.users == 0
                        and self._admission_gates.get(gate_key) is gate
                    ):
                        self._admission_gates.pop(gate_key, None)

    @asynccontextmanager
    async def admissions_paused(self) -> AsyncIterator[tuple[str, ...] | None]:
        """Hold every new admission and Run control for journal-wide work.

        Yields the Run ids this process holds a handle for, so the caller can
        check that none of them is still unfinished. Yields None, and pauses
        nothing, while an admission or Run control is in progress. Handles
        are not touched: a warm consumer keeps its handle after its Run ends.
        """

        async with self._lock:
            if self._admission_gates or not self._admissions_open.is_set():
                live_run_ids = None
            else:
                self._admissions_open.clear()
                live_run_ids = tuple(self._handles)
        if live_run_ids is None:
            yield None
            return
        try:
            yield live_run_ids
        finally:
            self._admissions_open.set()

    def has_admission_in_progress(self) -> bool:
        """Whether any Run is being admitted by this process right now.

        A Run row is written before its first Attempt exists. Only an admission
        still inside its scope is starting work; a row left by a refused or
        abandoned admission is not.
        """

        return any(
            gate_key.startswith("run:") for gate_key in self._admission_gates
        )

    async def attach_if_running(
        self,
        run_id: str,
        *,
        max_buffer: int = _DEFAULT_SUBSCRIBER_BUFFER,
    ) -> RuntimeSubscription | None:
        """Attach to a live consumer without admitting a second execution."""

        async with self._lock:
            handle = self._handles.get(run_id)
            if handle is None or not handle.consumer_alive or handle.retiring:
                return None
            return handle.subscribe(max_buffer=max_buffer)

    async def start_with_subscription(
        self,
        *,
        run_id: str,
        stream_factory: StreamFactory,
        command_queue: asyncio.Queue[Any] | None = None,
        subscriber_buffer: int = _DEFAULT_SUBSCRIBER_BUFFER,
    ) -> RuntimeSubscription:
        """Register the initial subscriber before execution can publish."""

        async with self._lock:
            existing = self._handles.get(run_id)
            if existing is not None and existing.consumer_alive:
                if existing.retiring:
                    raise RunRuntimeError(
                        f"run {run_id!r} consumer is retiring"
                    )
                return existing.subscribe(max_buffer=subscriber_buffer)

            if command_queue is not None:
                queue_owner = next(
                    (
                        candidate
                        for candidate in self._handles.values()
                        if candidate.consumer_alive
                        and candidate.command_queue is command_queue
                    ),
                    None,
                )
                if queue_owner is not None:
                    raise RunRuntimeError(
                        "TaskLock queue already has a live consumer owned by "
                        f"run {queue_owner.run_id!r}"
                    )

            handle = RuntimeHandle(
                run_id=run_id,
                command_queue=command_queue,
            )
            subscription = handle.subscribe(max_buffer=subscriber_buffer)
            self._handles[run_id] = handle
            handle.execution_task = asyncio.create_task(
                self._pump(handle, stream_factory),
                name=f"run:{run_id}",
            )
            if self._journal is not None:
                handle.deadline_task = asyncio.create_task(
                    self._watch_deadline(handle),
                    name=f"run-deadline:{run_id}",
                )
            return subscription

    async def register_dormant(
        self,
        *,
        run_id: str,
        attempt_id: str,
        generation: int,
        runner: Callable[[RuntimeHandle], Awaitable[None]],
    ) -> RuntimeHandle:
        """Register a locatable isolated owner without running its adapter."""
        if (
            not run_id.strip()
            or not attempt_id.strip()
            or type(generation) is not int
            or generation < 1
            or not callable(runner)
        ):
            raise ValueError("isolated runtime requires an exact owner")
        async with self._lock:
            if self._dormant_closing:
                raise RunRuntimeError("isolated runtime is closing")
            if self._journal is None:
                raise RunRuntimeError(
                    "isolated runtime requires a bound journal"
                )
            existing = self._dormant_handles.get(run_id)
            if existing is not None:
                self._require_dormant_owner(existing, attempt_id, generation)
                return existing
            if run_id in self._handles:
                raise RunRuntimeError("Run already has another runtime owner")
            handle = RuntimeHandle(run_id=run_id)
            handle._dormant = _DormantExecution(attempt_id, generation, runner)
            self._dormant_handles[run_id] = handle
            self._handles[run_id] = handle
            handle.execution_task = asyncio.create_task(
                self._run_dormant(handle), name=f"isolated-run:{run_id}"
            )
            return handle

    @staticmethod
    def _require_dormant_owner(
        handle: RuntimeHandle, attempt_id: str, generation: int
    ) -> _DormantExecution:
        dormant = handle._dormant
        if (
            dormant is None
            or dormant.attempt_id != attempt_id
            or type(generation) is not int
            or dormant.generation != generation
        ):
            raise RunRuntimeError("isolated runtime owner changed")
        return dormant

    async def activate_dormant(
        self, *, run_id: str, attempt_id: str, generation: int
    ) -> RuntimeHandle:
        """Open the execution gate only after fenced durable activation."""
        async with self.admission_scope(run_id):
            async with self._lock:
                handle = self._dormant_handles.get(run_id)
                if handle is None:
                    raise RunRuntimeError("isolated runtime is not registered")
                dormant = self._require_dormant_owner(
                    handle, attempt_id, generation
                )
                if (
                    self._dormant_closing
                    or handle.cancel_event.is_set()
                    or not handle.consumer_alive
                ):
                    raise RunRuntimeError("isolated runtime cannot activate")
            await asyncio.to_thread(
                self._run_journal().activate_run_attempt,
                attempt_id,
                expected_run_id=run_id,
                expected_generation=generation,
            )
            async with self._lock:
                # Cancel/close can set the event while the SQLite operation
                # runs. A committed activation never authorizes late startup
                # after the registered resource was already stopped.
                if (
                    self._dormant_closing
                    or handle.cancel_event.is_set()
                    or self._handles.get(run_id) is not handle
                    or not handle.consumer_alive
                ):
                    raise RunRuntimeError(
                        "isolated runtime stopped during activation"
                    )
                dormant.activated = True
                dormant.gate.set()
                return handle

    async def cancel_dormant(
        self, *, run_id: str, attempt_id: str, generation: int
    ) -> RuntimeHandle:
        """Wait for this runner's cleanup without using legacy finalization.

        The service persists cancel intent first. runner_started=False means
        the service must finalize the never-started owner itself. Otherwise
        return only proves the runner exited, never that writers are settled.
        """
        async with self._lock:
            handle = self._dormant_handles.get(run_id)
            if handle is None:
                raise RunRuntimeError("isolated runtime is not registered")
            self._require_dormant_owner(handle, attempt_id, generation)
        await handle.cancel()
        return handle

    async def _run_dormant(self, handle: RuntimeHandle) -> None:
        dormant = handle._dormant
        assert dormant is not None
        error: Exception | None = None
        try:
            await dormant.gate.wait()
            if not dormant.activated or handle.cancel_event.is_set():
                return
            runner = dormant.runner
            assert runner is not None
            dormant.runner_started = True
            await runner(handle)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            error = RunExecutionError(
                f"run {handle.run_id!r} isolated execution failed: {exc}"
            )
            logger.exception(
                "Isolated Run runner failed", extra={"run_id": handle.run_id}
            )
        finally:
            dormant.runner = None
            handle.finish(error)
            async with self._lock:
                if self._handles.get(handle.run_id) is handle:
                    self._handles.pop(handle.run_id, None)

    async def subscribe(
        self, run_id: str, *, max_buffer: int = _DEFAULT_SUBSCRIBER_BUFFER
    ) -> RuntimeSubscription:
        async with self._lock:
            handle = self._handles.get(run_id)
            if handle is None:
                raise RunRuntimeError(f"run {run_id!r} has no live handle")
            return handle.subscribe(max_buffer=max_buffer)

    async def get_handle(self, run_id: str) -> RuntimeHandle | None:
        async with self._lock:
            return self._handles.get(run_id)

    async def get_queue_owner(
        self, command_queue: asyncio.Queue[Any]
    ) -> RuntimeHandle | None:
        """Return the sole live consumer for one compatibility TaskLock."""

        async with self._lock:
            return next(
                (
                    handle
                    for handle in self._handles.values()
                    if handle.consumer_alive
                    and handle.command_queue is command_queue
                ),
                None,
            )

    async def rebind_run(self, previous_run_id: str, run_id: str) -> bool:
        """Move a compatibility consumer to a newly admitted follow-up Run."""

        async with self._lock:
            handle = self._handles.get(previous_run_id)
            if (
                handle is None
                or not handle.consumer_alive
                or handle.retiring
                or handle.cancel_event.is_set()
            ):
                # Cancellation leaves the task alive during generator/tool
                # teardown. It can no longer own a newly admitted follow-up.
                return False
            if previous_run_id == run_id:
                return True

            target = self._handles.get(run_id)
            if target is not None and target is not handle:
                raise RunRuntimeError(
                    f"run {run_id!r} already has a live consumer"
                )

            self._handles.pop(previous_run_id, None)
            handle.run_id = run_id
            handle.deadline_changed_event.set()
            self._handles[run_id] = handle
            return True

    async def retire(
        self,
        run_id: str,
        *,
        command_queue: asyncio.Queue[Any] | None = None,
    ) -> bool:
        """Stop and await one warm consumer before its queue is reused.

        Detaching a renderer subscription deliberately does not stop Run
        execution. Callers that need to replace a warm legacy ``/chat``
        consumer must use this explicit barrier; returning means the old
        ``step_solve`` loop can no longer take another queue item.
        """

        async with self._lock:
            handle = self._handles.get(run_id)
            if handle is None:
                return False
            if (
                command_queue is not None
                and handle.command_queue is not command_queue
            ):
                raise RunRuntimeError(
                    f"run {run_id!r} does not own the requested TaskLock queue"
                )
            handle.retiring = True

        await handle.cancel()
        return True

    async def notify_deadline_changed(self, run_id: str) -> bool:
        async with self._lock:
            handle = self._handles.get(run_id)
            if handle is None or not handle.consumer_alive:
                return False
            handle.deadline_changed_event.set()
            return True

    async def complete_turn(
        self,
        run_id: str,
        *,
        project_id: str,
        assistant_data: Any,
    ) -> bool:
        """Complete a logical turn while retaining the boolean caller contract."""
        completed, _receipt = await self.complete_turn_with_receipt(
            run_id, project_id=project_id, assistant_data=assistant_data
        )
        return completed

    async def complete_turn_with_receipt(
        self,
        run_id: str,
        *,
        project_id: str,
        assistant_data: Any,
    ) -> tuple[bool, CommittedRunEvent | None]:
        """Terminalize one Run without disposing its warm Project runtime.

        Compatibility chat generators intentionally stay alive across
        follow-up Runs.  Their physical completion therefore cannot define a
        logical Run boundary. The end-step recorder gives this method the
        assistant result so it can atomically commit that result with the
        successful terminal; the same handle can then be rebound to the next
        Run without retaining the previous Run as ``running``.

        Return the actual result receipt only when this call commits it. A
        compatibility close frame after cancellation/failure has no assistant
        result and must not invent an identity from the Run id.
        """

        async with self._lock:
            handle = self._handles.get(run_id)
            if handle is None or not handle.consumer_alive:
                return False, None
            started_at = handle.started_at
        if self._journal is None:
            return True, None
        from app.artifacts import finalize_run_artifacts
        from app.run_journal.models import RunEventDraft

        run = await asyncio.to_thread(self._journal.get_run, run_id)
        if run is None:
            return False, None
        if run.status in RUN_TERMINAL_STATES:
            # A compatibility END frame may close the renderer stream after a
            # durable cancel/failure. It is transport state, not permission to
            # rewrite the canonical Run outcome as success.
            return True, None
        await self._quiesce_run_background_sessions(
            run_id,
            project_id=project_id,
        )
        try:
            from app.workspace_git import get_default_workspace_git_lifecycle

            await asyncio.to_thread(
                get_default_workspace_git_lifecycle().prepare_successful_run,
                run_id,
            )
        except Exception:
            # The Run result remains durable even when an adopted or modified
            # User Worktree requires an explicit Apply. Artifact discovery
            # below still records the visible Space state in that case.
            logger.exception(
                "Successful Run Git output preparation needs attention",
                extra={"run_id": run_id, "project_id": project_id},
            )
        artifact_manifest = await asyncio.to_thread(
            finalize_run_artifacts,
            self._journal,
            run,
        )
        assistant_payload = (
            dict(assistant_data)
            if isinstance(assistant_data, dict)
            else {"message": str(assistant_data)}
        )
        result_event, _terminal_event = await asyncio.to_thread(
            self._journal.complete_successful_run,
            run_id,
            assistant_final=RunEventDraft(
                event_id=f"assistant-final:{run_id}",
                event_type="assistant.final",
                payload=assistant_payload,
                legacy_step="end",
            ),
            terminal=RunEventDraft(
                event_id=(
                    f"runtime-terminal:{run_id}:"
                    f"{int(started_at * 1_000_000)}:run.completed"
                ),
                event_type="run.completed",
                payload={"reason": "run_turn_completed"},
            ),
            artifact_manifest=artifact_manifest,
            expected_project_id=project_id,
        )
        from app.run_sync.runtime import notify_default_cloud_sync_worker

        notify_default_cloud_sync_worker()
        try:
            from app.workspace_git import get_default_workspace_git_lifecycle

            await asyncio.to_thread(
                get_default_workspace_git_lifecycle().finalize_run,
                run_id,
            )
        except Exception:
            logger.exception(
                "Terminal Run Git finalization needs attention",
                extra={"run_id": run_id},
            )
        try:
            from app.lightweight_memory import (
                schedule_project_memory_maintenance,
            )

            schedule_project_memory_maintenance(project_id)
        except Exception:
            logger.exception(
                "Failed to schedule non-blocking Memory maintenance",
                extra={"run_id": run_id, "project_id": project_id},
            )
        run = (
            await asyncio.to_thread(self._journal.get_run, run_id)
            if self._journal is not None
            else None
        )
        completed = run is not None and run.status == "completed"
        if completed:
            self._schedule_terminal_environment_release(run_id, self._journal)
        return completed, result_event if completed else None

    def _schedule_terminal_environment_release(
        self, run_id: str, journal: SQLiteRunJournal | None
    ) -> None:
        # Removing a cloned environment can take seconds. Keep it off the path
        # that yields the terminal answer frame and notifies cloud sync.
        # ``journal`` is the store that recorded the terminal state: a cancel
        # right after a restart resolves it lazily, before any binding.
        if journal is None or run_id in self._environment_releases:
            return
        task = asyncio.create_task(
            self._release_terminal_environments(run_id, journal)
        )
        self._environment_releases[run_id] = task
        task.add_done_callback(
            lambda _: self._environment_releases.pop(run_id, None)
        )

    async def _release_terminal_environments(
        self, run_id: str, journal: SQLiteRunJournal
    ) -> None:
        run = await asyncio.to_thread(journal.get_run, run_id)
        if run is None or run.status not in RUN_TERMINAL_STATES:
            return
        from app.service.task import get_task_lock_if_exists
        from app.utils.runtime_environment_cleanup import (
            release_run_environments,
        )

        owner = get_task_lock_if_exists(run.project_id)
        toolkits = () if owner is None else tuple(owner.registered_toolkits)
        try:
            for toolkit in toolkits:
                release = getattr(toolkit, "release_run_environment", None)
                if callable(release):
                    await asyncio.to_thread(release, run_id)
            # A toolkit that could not stop its sessions raised above. What is
            # left has no live owner, e.g. a copy kept across a restart.
            await asyncio.to_thread(
                release_run_environments, run.project_id, run_id
            )
        except Exception:
            logger.exception(
                "Run environment cleanup needs attention",
                extra={"run_id": run_id},
            )

    async def _quiesce_run_background_sessions(
        self,
        run_id: str,
        *,
        project_id: str,
    ) -> None:
        """Close Run-owned background mutations before terminal Git work."""

        from app.service.task import get_task_lock_if_exists

        task_lock = get_task_lock_if_exists(project_id)
        if task_lock is None:
            return
        quiesce_calls = []
        for toolkit in tuple(task_lock.registered_toolkits):
            quiesce = getattr(toolkit, "quiesce_run_background_sessions", None)
            if callable(quiesce):
                quiesce_calls.append(asyncio.to_thread(quiesce, run_id))
        if not quiesce_calls:
            return
        results: list[Any] = await asyncio.gather(
            *quiesce_calls, return_exceptions=True
        )
        lingering = tuple(
            session_id
            for result in results
            for session_id in (
                (str(result),) if isinstance(result, BaseException) else result
            )
        )
        if lingering:
            raise RunRuntimeError(
                "Run background Terminal sessions did not stop before Git "
                f"finalization: {', '.join(lingering)}"
            )

    async def cancel(self, run_id: str) -> bool:
        async with self._lock:
            handle = self._handles.get(run_id)
        if handle is None:
            return False
        await handle.cancel()
        return True

    async def resume(
        self,
        run_id: str,
        *,
        request_id: str,
        reason: str = "explicit_resume",
    ):
        """Create a durable pending Attempt after fail-closed safety checks.

        Reconstructing an EmbeddedExecutionBackend requires fresh credentials
        and workspace bindings from the caller. The Attempt therefore remains
        pending until an execution adapter explicitly activates it; this API
        never pretends that a Python coroutine was restored.
        """

        async with self.admission_scope(run_id):
            handle = await self.get_handle(run_id)
            if handle is not None and handle.consumer_alive:
                raise RunRuntimeError(
                    f"run {run_id!r} already has a live consumer"
                )
            journal = self._run_journal()
            attempts = await asyncio.to_thread(
                journal.list_run_attempts,
                run_id,
            )
            environment = self._latest_environment_binding(attempts)
            return await asyncio.to_thread(
                journal.create_run_attempt,
                run_id,
                request_id=request_id,
                reason=reason,
                activate=False,
                environment=environment,
            )

    @staticmethod
    def _latest_environment_binding(
        attempts: list[RunAttemptRecord],
    ) -> AttemptEnvironmentBinding | None:
        from app.run_journal.models import AttemptEnvironmentBinding

        attempt = latest_environment_attempt(attempts)
        if attempt is None:
            return None
        values = {
            "environment_spec_digest": attempt.environment_spec_digest,
            "bundle_revision_id": attempt.bundle_revision_id,
            "permission_profile_revision": (
                attempt.permission_profile_revision
            ),
            "thinking_effort_requested": attempt.thinking_effort_requested,
            "thinking_effort_effective": attempt.thinking_effort_effective,
            "provider_capability_revision": (
                attempt.provider_capability_revision
            ),
        }
        if any(value is None for value in values.values()):
            raise RunRuntimeError(
                "latest Run environment binding is incomplete"
            )
        return AttemptEnvironmentBinding(
            environment_spec_id=attempt.environment_spec_id,
            **values,
        )

    async def fork(
        self,
        run_id: str,
        *,
        new_run_id: str,
        request_id: str,
    ):
        async with self.admission_scope(new_run_id):
            return await asyncio.to_thread(
                self._run_journal().fork_run,
                run_id,
                new_run_id=new_run_id,
                request_id=request_id,
            )

    async def cancel_durable(
        self,
        run_id: str,
        *,
        request_id: str,
        reason: str = "explicit_cancel",
    ):
        """Persist cancel intent, stop the process resource, then commit terminal state."""

        async with self.admission_scope(run_id):
            journal = self._run_journal()
            await asyncio.to_thread(
                journal.request_cancel,
                run_id,
                request_id=request_id,
                reason=reason,
            )
            await self.cancel(run_id)
            await self._settle_unsuccessful_run(run_id)
            await self._finalize_artifacts_before_terminal(run_id)
            cancelled = await asyncio.to_thread(
                journal.complete_cancel,
                run_id,
                request_id=request_id,
            )
            try:
                from app.workspace_git import (
                    get_default_workspace_git_lifecycle,
                )

                await asyncio.to_thread(
                    get_default_workspace_git_lifecycle().finalize_run,
                    run_id,
                )
            except Exception:
                logger.exception(
                    "Cancelled Run Git finalization needs attention",
                    extra={"run_id": run_id},
                )
            self._schedule_terminal_environment_release(run_id, journal)
            return cancelled

    async def complete_cancelled_turn(
        self,
        run_id: str,
        *,
        request_id: str,
        reason: str = "user_stopped_turn",
    ):
        """Terminalize a warm generator turn without cancelling its pump.

        Skip stops the active model/tool turn but deliberately keeps the
        Project's compatibility generator alive for follow-ups. Cancelling
        the RuntimeHandle here would cancel the pump currently executing this
        method. Share the admission gate with canonical cancel so no durable
        cancel intent or terminal state can overtake a preparatory worker.
        """

        async with self.admission_scope(run_id):
            journal = self._run_journal()
            await asyncio.to_thread(
                journal.request_cancel,
                run_id,
                request_id=request_id,
                reason=reason,
            )
            await self._settle_unsuccessful_run(run_id)
            await self._finalize_artifacts_before_terminal(run_id)
            cancelled = await asyncio.to_thread(
                journal.complete_cancel,
                run_id,
                request_id=request_id,
            )
            try:
                from app.workspace_git import (
                    get_default_workspace_git_lifecycle,
                )

                await asyncio.to_thread(
                    get_default_workspace_git_lifecycle().finalize_run, run_id
                )
            except Exception:
                logger.exception(
                    "Cancelled turn Git finalization needs attention",
                    extra={"run_id": run_id},
                )
            from app.run_sync.runtime import notify_default_cloud_sync_worker

            notify_default_cloud_sync_worker()
            self._schedule_terminal_environment_release(run_id, journal)
            return cancelled

    async def _settle_unsuccessful_run(self, run_id: str) -> None:
        """Stop writers on every terminal path without rewriting the outcome."""
        if self._journal is None:
            return
        run = await asyncio.to_thread(self._journal.get_run, run_id)
        if run is None:
            return
        try:
            await self._quiesce_run_background_sessions(
                run_id, project_id=run.project_id
            )
        except Exception as error:
            # Keep the failure/cancel fact and an explicit cleanup diagnostic.
            # Failed captures remain quarantined; no automatic tool replay.
            from app.run_journal.models import RunEventDraft

            await asyncio.to_thread(
                self._journal.append_event,
                run_id,
                RunEventDraft(
                    event_id=f"workspace-teardown:{run_id}",
                    event_type="workspace.teardown.needs_attention",
                    payload={"error": str(error)[:4000]},
                ),
            )

    async def _finalize_artifacts_before_terminal(self, run_id: str) -> None:
        if self._journal is None:
            return
        from app.artifacts import finalize_run_artifacts

        run = await asyncio.to_thread(self._journal.get_run, run_id)
        if run is None:
            return
        await asyncio.to_thread(finalize_run_artifacts, self._journal, run)

    async def close(self) -> None:
        async with self._lock:
            self._dormant_closing = True
            handles = list(self._handles.values())
            # Isolated owners remain locatable until their runner cleanup
            # finishes. Legacy consumers keep their existing disposal order.
            for handle in handles:
                if handle._dormant is None:
                    self._handles.pop(handle.run_id, None)
        await asyncio.gather(
            *(handle.cancel() for handle in handles),
            return_exceptions=True,
        )
        async with self._lock:
            for run_id, handle in list(self._dormant_handles.items()):
                if not handle.consumer_alive:
                    self._dormant_handles.pop(run_id, None)
        await asyncio.gather(
            *tuple(self._environment_releases.values()),
            return_exceptions=True,
        )

    async def _pump(
        self, handle: RuntimeHandle, stream_factory: StreamFactory
    ) -> None:
        error: Exception | None = None
        try:
            async for data in stream_factory():
                handle.publish(data)
        except asyncio.CancelledError:
            await self._settle_unsuccessful_run(handle.run_id)
            raise
        except RunInterruptedError as exc:
            await self._commit_execution_terminal(
                handle,
                event_type="runtime.interrupted",
                payload={
                    "reason": exc.reason,
                    "error_type": type(exc).__name__,
                    "message": str(exc)[:4000],
                    "retryable": True,
                },
            )
            logger.warning(
                "Detached Run execution interrupted",
                extra={
                    "run_id": handle.run_id,
                    "reason": exc.reason,
                    "interruption_message": str(exc),
                },
            )
        except Exception as exc:
            from app.run_journal.context_projection import ResumeContextError

            await self._commit_execution_terminal(
                handle,
                event_type="run.failed",
                payload={
                    "reason": (
                        exc.reason
                        if isinstance(exc, ResumeContextError)
                        else "execution_backend_failure"
                    ),
                    "error_type": type(exc).__name__,
                    "message": str(exc)[:4000],
                },
            )
            error = RunExecutionError(
                f"run {handle.run_id!r} execution failed: {exc}"
            )
            logger.exception(
                "Detached Run execution failed",
                extra={"run_id": handle.run_id},
            )
        else:
            result = (
                await asyncio.to_thread(
                    self._journal.get_run_final_result_event,
                    handle.run_id,
                )
                if self._journal is not None
                else None
            )
            if result is None:
                await self._commit_execution_terminal(
                    handle,
                    event_type="runtime.interrupted",
                    payload={
                        "reason": "execution_backend_ended_without_result",
                        "retryable": True,
                    },
                )
        finally:
            handle.finish(error)
            async with self._lock:
                if self._handles.get(handle.run_id) is handle:
                    self._handles.pop(handle.run_id, None)

    async def _commit_execution_terminal(
        self,
        handle: RuntimeHandle,
        *,
        event_type: str,
        payload: dict[str, Any],
    ) -> None:
        await self._commit_run_terminal(
            run_id=handle.run_id,
            started_at=handle.started_at,
            event_type=event_type,
            payload=payload,
        )

    async def _commit_run_terminal(
        self,
        *,
        run_id: str,
        started_at: float,
        event_type: str,
        payload: dict[str, Any],
    ) -> None:
        if self._journal is None:
            return
        from app.run_journal.models import RunEventDraft

        run = await asyncio.to_thread(self._journal.get_run, run_id)
        if run is None or run.status in RUN_TERMINAL_STATES:
            return
        try:
            await self._settle_unsuccessful_run(run_id)
            if event_type in {
                "run.completed",
                "run.failed",
                "run.cancelled",
                "run.deadline_reached",
                "run.interrupted",
                "runtime.interrupted",
            }:
                from app.artifacts import finalize_run_artifacts

                try:
                    await asyncio.to_thread(
                        finalize_run_artifacts,
                        self._journal,
                        run,
                    )
                except Exception:
                    if event_type not in {
                        "run.interrupted",
                        "runtime.interrupted",
                    }:
                        raise
                    # An interruption stays resumable only once committed.
                    # A later Resume or Cancel finalizes its outputs.
                    logger.exception(
                        "Interrupted Run artifact finalization needs attention",
                        extra={"run_id": run_id},
                    )
                result_event = await asyncio.to_thread(
                    self._journal.get_run_final_result_event,
                    run_id,
                )
                if result_event is not None:
                    payload = {
                        **payload,
                        "result_event_id": result_event.event_id,
                    }
            terminal_draft = RunEventDraft(
                event_id=(
                    f"runtime-terminal:{run_id}:"
                    f"{int(started_at * 1_000_000)}:{event_type}"
                ),
                event_type=event_type,
                payload=payload,
            )
            if event_type in {
                "run.completed",
                "run.failed",
                "run.cancelled",
                "run.deadline_reached",
            }:
                await asyncio.to_thread(
                    self._journal.append_terminal_with_latest_artifact_manifest,
                    run_id,
                    terminal_draft,
                    expected_project_id=run.project_id,
                )
            else:
                await asyncio.to_thread(
                    self._journal.append_event,
                    run_id,
                    terminal_draft,
                )
            try:
                from app.workspace_git import (
                    get_default_workspace_git_lifecycle,
                )

                await asyncio.to_thread(
                    get_default_workspace_git_lifecycle().finalize_run,
                    run_id,
                )
            except Exception:
                logger.exception(
                    "Terminal Run Git finalization needs attention",
                    extra={"run_id": run_id},
                )
            self._schedule_terminal_environment_release(run_id, self._journal)
            from app.run_sync.runtime import notify_default_cloud_sync_worker

            notify_default_cloud_sync_worker()
            try:
                from app.lightweight_memory import (
                    schedule_project_memory_maintenance,
                )

                schedule_project_memory_maintenance(run.project_id)
            except Exception:
                logger.exception(
                    "Failed to schedule non-blocking Memory maintenance",
                    extra={"run_id": run_id, "project_id": run.project_id},
                )
        except Exception:
            logger.exception(
                "Failed to commit execution terminal outcome",
                extra={"run_id": run_id, "event_type": event_type},
            )

    async def _watch_deadline(self, handle: RuntimeHandle) -> None:
        if self._journal is None:
            return
        from app.run_journal import InvalidRunTransitionError
        from app.run_policy import TimeoutOutcome, TimeoutScope

        try:
            while True:
                # Clear before reading SQLite. A concurrent policy change either
                # becomes visible in this read or sets the Event afterwards.
                handle.deadline_changed_event.clear()
                current = await asyncio.to_thread(
                    self._journal.get_run, handle.run_id
                )
                if current is None or current.status in RUN_TERMINAL_STATES:
                    return
                if current.deadline_at is None:
                    # No deadline means there is nothing to poll. Policy
                    # persistence explicitly signals this Event, and handle
                    # shutdown cancels the watcher.
                    await handle.deadline_changed_event.wait()
                    continue
                remaining = current.deadline_at - time.time()
                if remaining > 0:
                    try:
                        await asyncio.wait_for(
                            handle.deadline_changed_event.wait(),
                            timeout=remaining,
                        )
                    except TimeoutError:
                        pass
                    else:
                        continue
                    # Re-read after the timer. An extension that missed the
                    # notification must reschedule instead of disabling the
                    # watcher permanently.
                    current = await asyncio.to_thread(
                        self._journal.get_run, handle.run_id
                    )
                    if (
                        current is None
                        or current.deadline_at is None
                        or current.status in RUN_TERMINAL_STATES
                    ):
                        return
                    if time.time() < current.deadline_at:
                        continue
                if current.cancel_request_id is not None:
                    # A persisted cancel intent wins; cancel ends the Run.
                    return
                attempt = (
                    await asyncio.to_thread(
                        self._journal.get_run_attempt,
                        current.active_attempt_id,
                    )
                    if current.active_attempt_id
                    else None
                )
                try:
                    await asyncio.to_thread(
                        self._journal.record_timeout_outcome,
                        TimeoutOutcome(
                            scope=TimeoutScope.RUN_DEADLINE,
                            policy_version=current.timeout_policy_version,
                            reason="persisted_run_deadline_reached",
                            started_at=(
                                attempt.started_at
                                if attempt
                                else current.created_at
                            ),
                            ended_at=max(time.time(), current.deadline_at),
                            run_id=current.run_id,
                            attempt_id=attempt.attempt_id if attempt else None,
                        ),
                    )
                except InvalidRunTransitionError:
                    # A policy update won the SQLite transaction race. Re-read
                    # and schedule the new authoritative deadline.
                    continue
                try:
                    from app.run_sync.runtime import (
                        notify_default_cloud_sync_worker,
                    )

                    notify_default_cloud_sync_worker()
                except Exception:
                    logger.exception(
                        "Failed to wake cloud sync after Run deadline",
                        extra={"run_id": handle.run_id},
                    )
                handle.cancel_event.set()
                execution = handle.execution_task
                if execution is not None and not execution.done():
                    execution.cancel()
                    await asyncio.gather(execution, return_exceptions=True)
                return
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception(
                "Failed to enforce persisted Run deadline",
                extra={"run_id": handle.run_id},
            )
