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

"""A Workforce turn that fails must end its Run with the model's error."""

import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from camel.tasks import Task

from app.model.chat import Chat
from app.run_journal import SQLiteRunJournal
from app.run_runtime import RunCoordinator, RunExecutionError
from app.service import chat_service
from app.service.task import (
    ActionDecomposeTextData,
    ActionImproveData,
    ActionStartData,
    ActionStopData,
    ActionTurnFailedData,
    ImprovePayload,
    Status,
    create_task_lock,
    get_task_lock_if_exists,
    task_locks,
)

pytestmark = pytest.mark.unit

PROJECT = "workforce-failure-project"
RUN = "workforce-failure-run"
ANSWER_PROMPT = "Provide a direct, helpful answer"
ROUTING_PROMPT = "Is this a complex task?"


class ModelError(Exception):
    """Shaped like the model client's own status error."""

    def __init__(self, status_code):
        super().__init__(f"Error code: {status_code} - blocked by the model")
        self.status_code = status_code


class RoutingAgent:
    def __init__(self, stage, error):
        self.stage = stage
        self.error = error

    def step(self, prompt):
        if self.stage == "routing" and ROUTING_PROMPT in prompt:
            raise self.error
        if self.stage == "answer":
            if ANSWER_PROMPT in prompt:
                raise self.error
            return SimpleNamespace(msgs=[SimpleNamespace(content="no")])
        return SimpleNamespace(msgs=[SimpleNamespace(content="yes")])


def _question(run_id=RUN):
    return ActionImproveData(
        data=ImprovePayload(question="Write a report"), run_id=run_id
    )


@pytest.fixture
def task_lock():
    lock = create_task_lock(PROJECT)
    lock.run_context = SimpleNamespace(
        project_id=PROJECT, run_id=RUN, attempt_id=None
    )
    yield lock
    task_locks.pop(PROJECT, None)


@pytest.fixture
def workforce():
    workforce = MagicMock()
    workforce._running = True
    workforce._state.name = "RUNNING"
    workforce.eigent_make_sub_tasks.return_value = [
        Task(content="One subtask", id="subtask")
    ]
    workforce.eigent_start = AsyncMock()
    return workforce


@pytest.fixture
def base_workforce(workforce):
    core = next(
        cell.cell_contents
        for cell in chat_service.step_solve.__closure__
        if getattr(cell.cell_contents, "__name__", "") == "step_solve"
    )
    with (
        patch.object(chat_service, "step_solve", core),
        patch.object(
            chat_service,
            "_activate_improve_admission",
            AsyncMock(return_value=True),
        ),
        patch.object(
            chat_service, "_build_question_context", lambda *_, **__: ""
        ),
        patch.object(
            chat_service, "build_context_for_workforce", lambda *_, **__: ""
        ),
        patch.object(
            chat_service,
            "construct_workforce",
            AsyncMock(return_value=(workforce, None)),
        ),
        patch.object(chat_service, "task_summary_agent"),
        patch.object(
            chat_service, "summary_task", AsyncMock(return_value="Task|Done")
        ),
        patch.object(chat_service, "BaseWorkforce") as base,
    ):
        yield base


def _stream(task_lock, *, auto_start=False):
    options = Chat(
        task_id=RUN,
        project_id=PROJECT,
        run_id=RUN,
        question="Write a report",
        email="test@example.test",
        model_platform="openai",
        model_type="gpt-4o",
        api_key="mock",
        session_mode="workforce",
        summary_prompt="",
    )
    request = SimpleNamespace(
        state=SimpleNamespace(hands=None, auto_start_plan=auto_start)
    )
    return chat_service.step_solve(options, request, task_lock)


def _parse(frame):
    event = json.loads(frame.removeprefix("data: "))
    return event["step"], event["data"]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "status_code,run_status", [(400, "failed"), (503, "interrupted")]
)
@pytest.mark.parametrize(
    "stage", ["routing", "answer", "decomposition", "execution"]
)
async def test_model_error_is_shown_once_and_ends_the_run(
    tmp_path,
    task_lock,
    workforce,
    base_workforce,
    stage,
    status_code,
    run_status,
):
    error = ModelError(status_code)
    retryable = run_status == "interrupted"
    task_lock.question_agent = RoutingAgent(stage, error)
    if stage == "decomposition":
        workforce.eigent_make_sub_tasks.side_effect = error
    if stage == "execution":
        workforce.eigent_start.side_effect = error
    await task_lock.put_queue(_question())

    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id=RUN, project_id=PROJECT)
        coordinator = RunCoordinator(journal)
        subscription = await coordinator.start_with_subscription(
            run_id=RUN,
            stream_factory=lambda: _stream(task_lock, auto_start=True),
        )
        frames = []

        async def read():
            async for frame in subscription:
                frames.append(_parse(frame))

        if retryable:
            await asyncio.wait_for(read(), 10)
        else:
            with pytest.raises(RunExecutionError):
                await asyncio.wait_for(read(), 10)
        await subscription.handle.wait()
        run = journal.get_run(RUN)
        await coordinator.close()

    assert [data for step, data in frames if step == "error"] == [
        {
            "message": str(error),
            "retryable": retryable,
            "reason": "model_transport_error" if retryable else None,
            "task_id": RUN,
        }
    ]
    assert frames[-1][0] == "error"
    assert run.status == run_status
    assert str(error) in run.terminal_detail
    # Nothing is left running, and the next message starts a fresh runtime.
    assert get_task_lock_if_exists(PROJECT) is None
    if stage in {"decomposition", "execution"}:
        base_workforce.stop.assert_called_once_with(workforce)
        workforce.stop_gracefully.assert_called_once_with()
        # Eigent's own stop() would report the failed Run as finished.
        workforce.stop.assert_not_called()


@pytest.mark.asyncio
async def test_cleanup_failure_does_not_replace_the_model_error(
    task_lock, workforce, base_workforce
):
    task_lock.question_agent = RoutingAgent("execution", None)
    workforce.eigent_start.side_effect = ModelError(400)
    workforce.stop_gracefully.side_effect = RuntimeError("browser is gone")
    await task_lock.put_queue(_question())

    with (
        patch.object(
            chat_service,
            "delete_task_lock",
            AsyncMock(side_effect=RuntimeError("lock is gone")),
        ),
        pytest.raises(ModelError),
    ):
        async for _ in _stream(task_lock, auto_start=True):
            pass


@pytest.mark.asyncio
@pytest.mark.parametrize("ended_by", ["next_run", "finished"])
async def test_late_failure_does_not_end_another_turn(
    task_lock, workforce, base_workforce, ended_by
):
    task_lock.question_agent = RoutingAgent("execution", None)
    await task_lock.put_queue(_question())
    stream = _stream(task_lock)
    async for frame in stream:
        if _parse(frame)[0] == "to_sub_tasks":
            break

    if ended_by == "finished":
        task_lock.status = Status.done
    late_run = "an-earlier-run" if ended_by == "next_run" else RUN
    await task_lock.put_queue(
        ActionTurnFailedData(error=ModelError(400), run_id=late_run)
    )
    await task_lock.put_queue(ActionDecomposeTextData(data={"content": "on"}))

    assert _parse(await asyncio.wait_for(anext(stream), 5)) == (
        "decompose_text",
        {"content": "on"},
    )
    assert get_task_lock_if_exists(PROJECT) is task_lock
    await stream.aclose()


@pytest.mark.asyncio
async def test_stop_while_working_is_not_reported_as_a_failure(
    task_lock, workforce, base_workforce
):
    started = asyncio.Event()

    async def work(_):
        started.set()
        await asyncio.Event().wait()

    workforce.eigent_start.side_effect = work
    task_lock.question_agent = RoutingAgent("execution", None)
    await task_lock.put_queue(_question())
    steps = []
    with patch(
        "app.service.run_cancellation.cancel_current_turn_durable",
        AsyncMock(return_value=True),
    ) as cancel:
        async for frame in _stream(task_lock):
            step, _ = _parse(frame)
            steps.append(step)
            if step == "to_sub_tasks":
                await task_lock.put_queue(ActionStartData())
                asyncio.get_running_loop().create_task(
                    _stop_once(started, task_lock)
                )

    assert "error" not in steps
    cancel.assert_awaited_once_with(task_lock)
    assert get_task_lock_if_exists(PROJECT) is None


async def _stop_once(started, task_lock):
    await started.wait()
    await task_lock.put_queue(ActionStopData())
