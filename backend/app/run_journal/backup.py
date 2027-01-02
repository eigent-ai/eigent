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

"""A hook to copy the Brain's run records out, and to restore them at start.

The records are one SQLite file on this machine's own disk, and they stay
there: SQLite must never be opened on a network mount or on object storage.
A backup provider copies the file out and copies it back. It never tells
the Brain to open the records somewhere else.

The default provider, ``none``, does nothing.
"""

from __future__ import annotations

import logging
import os
import sqlite3
from abc import ABC, abstractmethod
from contextlib import closing
from pathlib import Path

logger = logging.getLogger("run_journal.backup")

_SQLITE_HEADER = b"SQLite format 3\x00"
_RESTORE_SUFFIX = ".restoring"


class RunRecordBackupError(RuntimeError):
    """The run records could not be restored or their backup started."""


class RunRecordSource:
    """The Brain's run records, as a backup provider may read them."""

    def __init__(self, path: Path) -> None:
        self._path = path

    @property
    def path(self) -> Path:
        """The live database file. Read it; never write or replace it."""

        return self._path

    def snapshot(self, target: Path) -> Path:
        """Write a consistent copy of the records to ``target``.

        Safe while the Brain keeps writing. ``target`` must be on a local
        disk; copy the finished file out afterwards.
        """

        target = Path(target)
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.exists():
            target.unlink()
        source_uri = f"{self._path.resolve().as_uri()}?mode=ro"
        with (
            closing(sqlite3.connect(source_uri, uri=True)) as source,
            closing(sqlite3.connect(str(target))) as copy,
        ):
            source.backup(copy)
        return target


class IRunRecordBackup(ABC):
    """Copies the run records out as they change, and back at start."""

    @abstractmethod
    def restore(self, target: Path) -> bool:
        """Write the last saved copy to ``target`` and return True.

        Called once at start, before the records are opened, and only when
        this machine has no records. Return False when no copy exists.
        ``target`` is a new local file; raise to stop the Brain from
        starting with empty records.
        """

    @abstractmethod
    def start(self, source: RunRecordSource) -> None:
        """Called once the records are open. Must return promptly, and must
        not ask the Brain for the records again."""

    @abstractmethod
    def records_changed(self) -> None:
        """Called after run events are committed. Must return at once: copy
        in the provider's own thread. Other changes to the records do not
        call this, so a provider that needs every change also copies on a
        timer."""

    @abstractmethod
    def stop(self) -> None:
        """Called before the records are closed: the last chance to copy."""


class NoRunRecordBackup(IRunRecordBackup):
    """The default: the records live on this machine only."""

    def restore(self, target: Path) -> bool:
        return False

    def start(self, source: RunRecordSource) -> None:
        return None

    def records_changed(self) -> None:
        return None

    def stop(self) -> None:
        return None


def register_providers(registry) -> None:
    registry.register("run_record_backup", "none", NoRunRecordBackup)


def _provider() -> IRunRecordBackup:
    from app.provider_registry import RUN_RECORD_BACKUP, get_provider_registry

    return get_provider_registry().get(RUN_RECORD_BACKUP)


def restore_run_records(path: Path) -> bool:
    """Bring back a saved copy when this machine has no run records.

    Records that exist are never replaced. A restore that fails raises, so
    the Brain does not start empty and then save over the good copy.
    """

    if path.exists():
        return False
    provider = _provider()
    if isinstance(provider, NoRunRecordBackup):
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    partial = path.with_name(path.name + _RESTORE_SUFFIX)
    partial.unlink(missing_ok=True)
    try:
        if not provider.restore(partial):
            return False
        with partial.open("rb") as restored:
            header = restored.read(len(_SQLITE_HEADER))
        if header != _SQLITE_HEADER:
            raise RunRecordBackupError(
                "The restored run records are not a database file"
            )
        # Sidecar files without their database belong to records that are
        # gone; they must not be applied to the restored copy.
        for suffix in ("-wal", "-shm"):
            path.with_name(path.name + suffix).unlink(missing_ok=True)
        os.replace(partial, path)
    except RunRecordBackupError:
        raise
    except Exception as error:
        raise RunRecordBackupError(
            f"The run records could not be restored: {error}"
        ) from error
    finally:
        partial.unlink(missing_ok=True)
    logger.info(
        "Run records restored from the backup", extra={"path": str(path)}
    )
    return True


# The provider that was started for the open records, if any.
_active: IRunRecordBackup | None = None


def start_run_record_backup(path: Path) -> None:
    global _active
    provider = _provider()
    if isinstance(provider, NoRunRecordBackup):
        return
    try:
        provider.start(RunRecordSource(path))
    except Exception as error:
        raise RunRecordBackupError(
            f"The run record backup could not start: {error}"
        ) from error
    _active = provider


def notify_run_records_changed() -> None:
    """Tell the provider after a commit. Never fails the commit."""

    provider = _active
    if provider is None:
        return
    try:
        provider.records_changed()
    except Exception:
        logger.exception("Run record backup wakeup failed after commit")


def stop_run_record_backup() -> None:
    global _active
    provider, _active = _active, None
    if provider is None:
        return
    try:
        provider.stop()
    except Exception:
        logger.exception("Run record backup failed to stop cleanly")
