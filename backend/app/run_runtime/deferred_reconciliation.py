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
"""Startup reconciliation for a desktop Brain that started second.

When another process owns the RunJournal, the desktop's Brain still starts
but skips startup reconciliation, so it cannot interrupt the other process's
running Tasks. Once that process exits, its unfinished Runs would stay
``running`` until the next start. This takes over ownership when the journal
is free and then runs the reconciliation that was skipped.

Reconciliation is journal-wide: it moves every unfinished Run to interrupted,
with no owner filter. By now this Brain may have started Tasks of its own, so
it waits until none of them is unfinished, and holds new admissions while it
reconciles.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Awaitable, Callable, Iterable
from pathlib import Path

from app.run_journal.instance_lock import acquire_journal_instance_lock
from app.run_journal.transitions import RUN_TERMINAL_STATES
from app.run_runtime.coordinator import RunCoordinator

logger = logging.getLogger("run_runtime.deferred_reconciliation")


def _run_is_settled(journal, run_id: str) -> bool:
    """Whether reconciliation would leave this Run alone."""

    run = journal.get_run(run_id)
    if run is None or run.status in RUN_TERMINAL_STATES:
        return True
    # Reconciliation completes an interrupted Run's pending cancel.
    return run.status == "interrupted" and run.cancel_request_id is None


def has_unfinished_runs(journal, run_ids: Iterable[str]) -> bool:
    return not all(_run_is_settled(journal, run_id) for run_id in run_ids)


async def reconcile_if_idle(
    coordinator: RunCoordinator,
    journal,
    reconcile: Callable[[], Awaitable[None]],
) -> bool:
    """Reconcile now unless this process has work in flight.

    Returns False, having changed nothing, while an admission is in progress
    or a Run this process holds is unfinished.
    """

    async with coordinator.admissions_paused() as live_run_ids:
        if live_run_ids is None:
            return False
        if await asyncio.to_thread(has_unfinished_runs, journal, live_run_ids):
            return False
        await reconcile()
        return True


class DeferredJournalReconciliation:
    """Take over the journal when it is free, then reconcile once."""

    def __init__(
        self,
        journal_path: Path,
        *,
        coordinator: RunCoordinator,
        journal,
        reconcile: Callable[[], Awaitable[None]],
        interval_seconds: float = 5.0,
    ) -> None:
        self._journal_path = journal_path
        self._coordinator = coordinator
        self._journal = journal
        self._reconcile = reconcile
        self._interval = interval_seconds
        self._task: asyncio.Task[None] | None = None
        self._reconciling: asyncio.Future[bool] | None = None

    @property
    def done(self) -> bool:
        return self._task is not None and self._task.done()

    def start(self) -> None:
        if self._task is None or self._task.done():
            self._task = asyncio.create_task(
                self._run(), name="deferred-journal-reconciliation"
            )

    async def stop(self) -> None:
        """Stop waiting. A reconciliation already running is let finish,
        because it runs in a thread that cannot be cancelled and the journal
        is closed after this returns."""

        task, self._task = self._task, None
        if task is None:
            return
        reconciling = self._reconciling
        if reconciling is not None and not reconciling.done():
            await asyncio.gather(reconciling, return_exceptions=True)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

    async def _run(self) -> None:
        while True:
            await asyncio.sleep(self._interval)
            if await asyncio.to_thread(
                acquire_journal_instance_lock, self._journal_path
            ):
                break
        logger.info(
            "This Brain now owns %s; reconciling what the previous owner "
            "left once this Brain's own Tasks have finished",
            self._journal_path,
        )
        while True:
            self._reconciling = asyncio.ensure_future(
                reconcile_if_idle(
                    self._coordinator, self._journal, self._reconcile
                )
            )
            try:
                # Shielded so stop() can wait for it instead of leaving it
                # running in a thread against a closing journal.
                reconciled = await asyncio.shield(self._reconciling)
            except asyncio.CancelledError:
                raise
            except Exception:
                # As at startup, a failure is not retried in a loop; the next
                # start reconciles again.
                logger.exception("Deferred startup reconciliation failed")
                return
            if reconciled:
                logger.info("Deferred startup reconciliation complete")
                return
            await asyncio.sleep(self._interval)


__all__ = [
    "DeferredJournalReconciliation",
    "has_unfinished_runs",
    "reconcile_if_idle",
]
