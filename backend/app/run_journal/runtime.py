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

"""Lazy process-owned RunJournal runtime.

Importing this module never creates files. The first canonical event opens the
SQLite database, and Brain shutdown closes the shared connection explicitly.
"""

from __future__ import annotations

import logging
import threading
from contextlib import contextmanager
from contextvars import ContextVar
from pathlib import Path

from app.component.environment import env
from app.run_journal.backup import (
    notify_run_records_changed,
    restore_run_records,
    start_run_record_backup,
    stop_run_record_backup,
)
from app.run_journal.paths import (
    default_run_journal_path,
    older_build_run_journal_path,
)
from app.run_journal.recorder import EventRecorder
from app.run_journal.store import (
    SCHEMA_VERSION,
    SQLiteRunJournal,
    UnsupportedSchemaVersionError,
)

logger = logging.getLogger("run_journal")

_runtime_lock = threading.Lock()
_default_journal: SQLiteRunJournal | None = None
_default_recorder: EventRecorder | None = None
_scoped_journal: ContextVar[SQLiteRunJournal | None] = ContextVar(
    "execution_journal", default=None
)


@contextmanager
def run_journal_scope(journal: SQLiteRunJournal):
    """Bind an already-owned journal without opening the user's default DB."""
    token = _scoped_journal.set(journal)
    try:
        yield journal
    finally:
        _scoped_journal.reset(token)


def has_scoped_run_journal() -> bool:
    return _scoped_journal.get() is not None


def _notify_cloud_sync() -> None:
    from app.run_sync.runtime import notify_default_cloud_sync_worker

    notify_default_cloud_sync_worker()


def _after_commit() -> None:
    notify_run_records_changed()
    _notify_cloud_sync()


def configured_run_journal_path() -> Path:
    configured = str(env("EIGENT_RUN_JOURNAL_PATH", "")).strip()
    if configured:
        return Path(configured).expanduser()
    return default_run_journal_path()


def _open_configured_run_journal() -> SQLiteRunJournal:
    """Open the user's journal, stepping aside if a newer build owns it.

    Running an older Eigent after a newer one (a reinstall, or a dev build
    followed by a release) must not stop the backend from starting.
    """

    path = configured_run_journal_path()
    # A machine with no run records gets its saved copy back before the
    # records are opened. Existing records are never replaced.
    restore_run_records(path)
    try:
        journal = SQLiteRunJournal(path)
    except UnsupportedSchemaVersionError as error:
        fallback = older_build_run_journal_path(path, SCHEMA_VERSION)
        logger.warning(
            "RunJournal at %s has schema %s, newer than the %s this build "
            "supports. Leaving it for the newer Eigent and using %s.",
            path,
            error.found_version,
            SCHEMA_VERSION,
            fallback,
        )
        journal = SQLiteRunJournal(fallback)
    try:
        start_run_record_backup(journal.path)
    except Exception:
        journal.close()
        raise
    return journal


def get_default_run_journal() -> SQLiteRunJournal:
    global _default_journal
    scoped = _scoped_journal.get()
    if scoped is not None:
        return scoped
    with _runtime_lock:
        if _default_journal is None:
            _default_journal = _open_configured_run_journal()
        return _default_journal


def get_default_event_recorder() -> EventRecorder:
    global _default_journal, _default_recorder
    scoped = _scoped_journal.get()
    if scoped is not None:
        return EventRecorder(scoped)
    with _runtime_lock:
        if _default_recorder is None:
            # Construct directly while holding the runtime lock; calling
            # get_default_run_journal() here would try to acquire it twice.
            if _default_journal is None:
                _default_journal = _open_configured_run_journal()
            _default_recorder = EventRecorder(
                _default_journal,
                on_commit=_after_commit,
            )
        return _default_recorder


def close_default_run_journal() -> None:
    global _default_journal, _default_recorder
    with _runtime_lock:
        journal = _default_journal
        _default_journal = None
        _default_recorder = None
    if journal is not None:
        # The last chance to copy the records out, while they are open.
        stop_run_record_backup()
        journal.close()
