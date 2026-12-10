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
"""A desktop Brain that started second reconciles once the journal is free."""

from __future__ import annotations

import asyncio
import os
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.run_journal.instance_lock import (
    holds_journal_instance_lock,
    release_journal_instance_locks,
)
from app.run_journal.store import SQLiteRunJournal
from app.run_runtime import RunCoordinator
from app.run_runtime.deferred_reconciliation import (
    DeferredJournalReconciliation,
    has_unfinished_runs,
    reconcile_if_idle,
)

BACKEND = Path(__file__).resolve().parents[3]

_HOLD_UNTIL_STDIN_CLOSES = """
import sys
from pathlib import Path
from app.run_journal.instance_lock import acquire_journal_instance_lock
print(acquire_journal_instance_lock(Path(sys.argv[1])), flush=True)
sys.stdin.read()
"""


@pytest.fixture(autouse=True)
def release_after_test():
    yield
    release_journal_instance_locks()


@pytest.fixture
def other_brain(tmp_path):
    """Another process that owns the journal until ``exit()`` is called."""

    journal_path = tmp_path / "run-journal.sqlite3"
    process = subprocess.Popen(
        [sys.executable, "-c", _HOLD_UNTIL_STDIN_CLOSES, str(journal_path)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
        env={**os.environ, "PYTHONPATH": str(BACKEND)},
    )
    assert process.stdout.readline().strip() == "True"

    def exit_() -> None:
        process.stdin.close()
        process.wait(timeout=60)

    yield SimpleNamespace(journal_path=journal_path, exit=exit_)
    if process.poll() is None:
        process.kill()
        process.wait(timeout=60)


class _Journal:
    def __init__(self, **runs) -> None:
        self._runs = runs

    def get_run(self, run_id):
        return self._runs.get(run_id)


def _run(status: str, cancel_request_id: str | None = None):
    return SimpleNamespace(status=status, cancel_request_id=cancel_request_id)


def test_only_runs_reconciliation_would_change_count_as_unfinished():
    journal = _Journal(
        done=_run("completed"),
        failed=_run("failed"),
        interrupted=_run("interrupted"),
        running=_run("running"),
        waiting=_run("waiting_for_user"),
        pending=_run("pending"),
        cancelling=_run("interrupted", cancel_request_id="cancel-1"),
    )

    assert not has_unfinished_runs(journal, ["done", "failed", "interrupted"])
    # A handle rebound to a Run that is not written yet.
    assert not has_unfinished_runs(journal, ["missing"])
    for run_id in ("running", "waiting", "pending", "cancelling"):
        assert has_unfinished_runs(journal, ["done", run_id]), run_id


async def _live_handle(coordinator: RunCoordinator, run_id: str):
    """A warm consumer, as legacy chat keeps after its Run ends."""

    release = asyncio.Event()

    async def source():
        await release.wait()
        yield "done"

    subscription = await coordinator.start_with_subscription(
        run_id=run_id, stream_factory=source
    )
    return release, subscription


@pytest.mark.asyncio
async def test_admissions_wait_while_paused():
    coordinator = RunCoordinator()
    admitted = asyncio.Event()

    async def admit():
        async with coordinator.admission_scope("run-new", project_id="p"):
            admitted.set()

    async with coordinator.admissions_paused() as live_run_ids:
        assert live_run_ids == ()
        admission = asyncio.create_task(admit())
        await asyncio.sleep(0.05)
        assert not admitted.is_set()

    await asyncio.wait_for(admission, timeout=5)
    assert admitted.is_set()


@pytest.mark.asyncio
async def test_no_pause_while_an_admission_is_in_progress():
    coordinator = RunCoordinator()
    entered = asyncio.Event()
    leave = asyncio.Event()

    async def admit():
        async with coordinator.admission_scope("run-new"):
            entered.set()
            await leave.wait()

    admission = asyncio.create_task(admit())
    await entered.wait()
    async with coordinator.admissions_paused() as live_run_ids:
        assert live_run_ids is None
    leave.set()
    await admission

    async with coordinator.admissions_paused() as live_run_ids:
        assert live_run_ids == ()


@pytest.mark.asyncio
async def test_waits_for_this_brains_own_task_to_finish(tmp_path):
    coordinator = RunCoordinator()
    calls: list[str] = []

    async def reconcile():
        calls.append("reconciled")

    with SQLiteRunJournal(tmp_path / "run-journal.sqlite3") as journal:
        journal.ensure_run(
            run_id="run-mine", project_id="proj-1", status="running"
        )
        release, subscription = await _live_handle(coordinator, "run-mine")

        assert not await reconcile_if_idle(coordinator, journal, reconcile)
        assert calls == []

        # The Task ends; its warm consumer keeps the handle.
        journal._connection.execute(
            "UPDATE runs SET status='completed' WHERE run_id='run-mine'"
        )
        assert await reconcile_if_idle(coordinator, journal, reconcile)
        assert calls == ["reconciled"]

        release.set()
        await subscription.aclose()


@pytest.mark.asyncio
async def test_reconciles_what_the_exited_brain_left_once_journal_is_free(
    other_brain,
):
    journal_path = other_brain.journal_path
    coordinator = RunCoordinator()
    with SQLiteRunJournal(journal_path) as journal:
        journal.ensure_run(
            run_id="run-left-behind", project_id="proj-cli", status="running"
        )
        journal.ensure_run(
            run_id="run-mine", project_id="proj-app", status="running"
        )
        release, subscription = await _live_handle(coordinator, "run-mine")

        async def reconcile():
            await asyncio.to_thread(journal.reconcile_startup)

        deferred = DeferredJournalReconciliation(
            journal_path,
            coordinator=coordinator,
            journal=journal,
            reconcile=reconcile,
            interval_seconds=0.05,
        )
        deferred.start()
        try:
            # The other Brain is alive: its Task is left alone.
            await asyncio.sleep(0.3)
            assert not holds_journal_instance_lock(journal_path)
            assert journal.get_run("run-left-behind").status == "running"

            other_brain.exit()
            for _ in range(100):
                if holds_journal_instance_lock(journal_path):
                    break
                await asyncio.sleep(0.05)
            assert holds_journal_instance_lock(journal_path)

            # This Brain's own Task is still running, so nothing changes yet.
            await asyncio.sleep(0.3)
            assert not deferred.done
            assert journal.get_run("run-left-behind").status == "running"
            assert journal.get_run("run-mine").status == "running"

            journal._connection.execute(
                "UPDATE runs SET status='completed' WHERE run_id='run-mine'"
            )
            for _ in range(100):
                if deferred.done:
                    break
                await asyncio.sleep(0.05)
            assert deferred.done
            assert journal.get_run("run-left-behind").status == "interrupted"
            assert journal.get_run("run-mine").status == "completed"
        finally:
            await deferred.stop()
            release.set()
            await subscription.aclose()


@pytest.mark.asyncio
async def test_stop_waits_for_a_reconciliation_in_progress(tmp_path):
    journal_path = tmp_path / "run-journal.sqlite3"
    started = asyncio.Event()
    finish = asyncio.Event()
    finished: list[bool] = []

    async def reconcile():
        started.set()
        await finish.wait()
        finished.append(True)

    deferred = DeferredJournalReconciliation(
        journal_path,
        coordinator=RunCoordinator(),
        journal=_Journal(),
        reconcile=reconcile,
        interval_seconds=0.01,
    )
    deferred.start()
    await asyncio.wait_for(started.wait(), timeout=5)

    stopping = asyncio.create_task(deferred.stop())
    await asyncio.sleep(0.05)
    assert not stopping.done()
    finish.set()
    await asyncio.wait_for(stopping, timeout=5)
    assert finished == [True]
