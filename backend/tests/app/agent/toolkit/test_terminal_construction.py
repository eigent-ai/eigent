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

"""TerminalToolkit construction off the event loop keeps one owner."""

from __future__ import annotations

import asyncio
import threading

import pytest

from app.agent.toolkit import terminal_toolkit
from app.agent.toolkit.terminal_toolkit import (
    TerminalToolkit,
    construct_terminal_toolkit,
)
from app.service.task import TaskLock, task_locks

pytestmark = pytest.mark.unit

PROJECT = "construction-project"


def _task_lock() -> TaskLock:
    return TaskLock(PROJECT, asyncio.Queue(), {})


class _Gate:
    """A toolkit constructor that waits until the test releases it."""

    def __init__(self, error: Exception | None = None) -> None:
        self.started = threading.Event()
        self.release = threading.Event()
        self.built: list[_FakeToolkit] = []
        self.error = error

    def __call__(self, api_task_id, *args, **kwargs):
        self.started.set()
        assert self.release.wait(10)
        if self.error is not None:
            raise self.error
        toolkit = _FakeToolkit(api_task_id, kwargs)
        self.built.append(toolkit)
        return toolkit

    async def wait_started(self) -> None:
        assert await asyncio.to_thread(self.started.wait, 10)


class _FakeToolkit:
    def __init__(self, api_task_id, kwargs) -> None:
        self.api_task_id = api_task_id
        self.kwargs = kwargs
        self.thread = threading.get_ident()
        self.cleanups: list[dict] = []

    def cleanup(self, **kwargs) -> None:
        self.cleanups.append(kwargs)


@pytest.fixture(autouse=True)
def no_leftover_lock():
    task_locks.pop(PROJECT, None)
    yield
    task_locks.pop(PROJECT, None)


@pytest.mark.asyncio
async def test_toolkit_is_built_off_the_loop_and_owned_by_its_task_lock():
    owner = task_locks[PROJECT] = _task_lock()
    gate = _Gate()
    gate.release.set()

    toolkit = await construct_terminal_toolkit(
        gate, PROJECT, "developer_agent", working_directory="/w"
    )

    assert toolkit.thread != threading.get_ident()
    # The constructor must not register itself from the worker thread.
    assert toolkit.kwargs["register_with_task_lock"] is False
    assert toolkit.kwargs["working_directory"] == "/w"
    assert owner.registered_toolkits == [toolkit]
    assert toolkit.cleanups == []


@pytest.mark.asyncio
@pytest.mark.parametrize("cancels", [1, 2, 3])
async def test_cancelled_construction_is_cleaned_once_and_owned_by_nobody(
    cancels,
):
    original = task_locks[PROJECT] = _task_lock()
    gate = _Gate()
    construction = asyncio.create_task(
        construct_terminal_toolkit(gate, PROJECT, "developer_agent")
    )
    await gate.wait_started()
    for _ in range(cancels):
        construction.cancel()
        await asyncio.sleep(0)
    # The old Task ends and a new one starts under the same project id
    # while the worker is still building.
    del task_locks[PROJECT]
    replacement = task_locks[PROJECT] = _task_lock()
    gate.release.set()

    with pytest.raises(asyncio.CancelledError):
        await construction

    (toolkit,) = gate.built
    assert toolkit.cleanups == [{"remove_venv": False}]
    assert original.registered_toolkits == []
    assert replacement.registered_toolkits == []


@pytest.mark.asyncio
async def test_finished_toolkit_is_not_given_to_a_later_task_lock():
    original = task_locks[PROJECT] = _task_lock()
    gate = _Gate()
    construction = asyncio.create_task(
        construct_terminal_toolkit(gate, PROJECT, "developer_agent")
    )
    await gate.wait_started()
    del task_locks[PROJECT]
    replacement = task_locks[PROJECT] = _task_lock()
    gate.release.set()

    with pytest.raises(RuntimeError, match="Task ended"):
        await construction

    (toolkit,) = gate.built
    assert toolkit.cleanups == [{"remove_venv": False}]
    assert original.registered_toolkits == []
    assert replacement.registered_toolkits == []


@pytest.mark.asyncio
async def test_without_a_task_lock_at_dispatch_nobody_owns_the_toolkit():
    gate = _Gate()
    construction = asyncio.create_task(
        construct_terminal_toolkit(gate, PROJECT, "developer_agent")
    )
    await gate.wait_started()
    later = task_locks[PROJECT] = _task_lock()
    gate.release.set()

    toolkit = await construction

    assert later.registered_toolkits == []
    assert toolkit.cleanups == []


@pytest.mark.asyncio
async def test_constructor_error_is_raised_unchanged():
    owner = task_locks[PROJECT] = _task_lock()
    gate = _Gate(error=ValueError("bad terminal option"))
    gate.release.set()

    with pytest.raises(ValueError, match="bad terminal option"):
        await construct_terminal_toolkit(gate, PROJECT, "developer_agent")

    assert owner.registered_toolkits == []


def test_real_toolkit_can_leave_registration_to_its_builder(
    tmp_path, monkeypatch
):
    original_env = terminal_toolkit.env
    monkeypatch.setattr(
        terminal_toolkit,
        "env",
        lambda key, default=None: (
            str(tmp_path) if key == "file_save_path" else original_env(key)
        ),
    )
    monkeypatch.setattr(
        terminal_toolkit,
        "get_terminal_base_venv_path",
        lambda: str(tmp_path / "unavailable-base-venv"),
    )
    owner = task_locks[PROJECT] = TaskLock(PROJECT, None, {})

    TerminalToolkit(PROJECT, register_with_task_lock=False)
    assert owner.registered_toolkits == []

    registered = TerminalToolkit(PROJECT)
    assert owner.registered_toolkits == [registered]
