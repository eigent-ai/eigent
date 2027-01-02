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

"""Backing up the Brain's run records and restoring them at start."""

import shutil
import sqlite3
from contextlib import closing
from pathlib import Path

import pytest

from app.provider_registry import (
    RUN_RECORD_BACKUP,
    ProviderRegistry,
    registry as registry_module,
)
from app.run_journal import backup, runtime
from app.run_journal.backup import (
    IRunRecordBackup,
    NoRunRecordBackup,
    RunRecordBackupError,
    RunRecordSource,
)
from app.run_journal.store import SQLiteRunJournal


class RecordingBackup(IRunRecordBackup):
    """Keeps one saved copy in a folder that stands for another machine."""

    def __init__(self, vault: Path) -> None:
        self.vault = vault
        self.saved = vault / "run-records.copy"
        self.calls: list[str] = []
        self.source: RunRecordSource | None = None
        self.restore_error: Exception | None = None
        self.change_error: Exception | None = None
        self.start_error: Exception | None = None
        self.copied_on_stop: Path | None = None

    def restore(self, target: Path) -> bool:
        self.calls.append("restore")
        if self.restore_error is not None:
            target.write_bytes(b"half a file")
            raise self.restore_error
        if not self.saved.exists():
            return False
        shutil.copyfile(self.saved, target)
        return True

    def start(self, source: RunRecordSource) -> None:
        self.calls.append("start")
        if self.start_error is not None:
            raise self.start_error
        self.source = source

    def records_changed(self) -> None:
        self.calls.append("changed")
        if self.change_error is not None:
            raise self.change_error

    def stop(self) -> None:
        self.calls.append("stop")
        self.copied_on_stop = self.source.snapshot(self.vault / "last.copy")


@pytest.fixture
def journal_path(tmp_path, monkeypatch):
    path = tmp_path / "machine" / "run-journal.sqlite3"
    monkeypatch.setattr(runtime, "configured_run_journal_path", lambda: path)
    monkeypatch.setattr(runtime, "_notify_cloud_sync", lambda: None)
    runtime.close_default_run_journal()
    yield path
    runtime.close_default_run_journal()


@pytest.fixture
def provider(tmp_path, monkeypatch):
    vault = tmp_path / "vault"
    vault.mkdir()
    recording = RecordingBackup(vault)
    registry = ProviderRegistry(
        environment=lambda: {"EIGENT_RUN_RECORD_BACKUP_PROVIDER": "recording"}
    )
    registry.register(RUN_RECORD_BACKUP, "recording", lambda: recording)
    monkeypatch.setattr(registry_module, "_registry", registry)
    monkeypatch.setattr(backup, "_active", None)
    return recording


def _marked_records(path: Path, marker: str) -> None:
    """Real run records with one extra row that proves which copy this is."""

    path.parent.mkdir(parents=True, exist_ok=True)
    SQLiteRunJournal(path).close()
    with closing(sqlite3.connect(path)) as connection:
        connection.execute("CREATE TABLE backup_marker (value TEXT)")
        connection.execute("INSERT INTO backup_marker VALUES (?)", (marker,))
        connection.commit()


def _marker(path: Path) -> str:
    with closing(sqlite3.connect(path)) as connection:
        return connection.execute(
            "SELECT value FROM backup_marker"
        ).fetchone()[0]


def test_the_default_keeps_the_records_on_this_machine_only(
    journal_path, monkeypatch
):
    monkeypatch.setattr(
        registry_module, "_registry", ProviderRegistry(environment=lambda: {})
    )
    monkeypatch.setattr(backup, "_active", None)

    journal = runtime.get_default_run_journal()

    assert journal.path == journal_path
    assert isinstance(
        registry_module.get_provider_registry().get(RUN_RECORD_BACKUP),
        NoRunRecordBackup,
    )
    assert backup._active is None
    runtime._after_commit()
    runtime.close_default_run_journal()
    assert sorted(item.name for item in journal_path.parent.iterdir()) == [
        "run-journal.sqlite3"
    ]


def test_a_machine_without_records_gets_the_saved_copy_at_start(
    journal_path, provider
):
    _marked_records(provider.saved, "from the saved copy")

    journal = runtime.get_default_run_journal()

    # Restored first, then opened, then the provider is told it may copy.
    assert provider.calls == ["restore", "start"]
    assert journal.path == journal_path
    assert _marker(journal_path) == "from the saved copy"
    assert provider.source.path == journal_path
    assert not journal_path.with_name(
        journal_path.name + ".restoring"
    ).exists()


def test_records_on_this_machine_are_never_replaced(journal_path, provider):
    _marked_records(journal_path, "already here")
    _marked_records(provider.saved, "from the saved copy")

    runtime.get_default_run_journal()

    assert provider.calls == ["start"]
    assert _marker(journal_path) == "already here"


def test_no_saved_copy_starts_with_new_records(journal_path, provider):
    runtime.get_default_run_journal()

    assert provider.calls == ["restore", "start"]
    assert journal_path.exists()


def test_a_restore_that_fails_stops_the_start_and_leaves_no_file(
    journal_path, provider
):
    provider.restore_error = ConnectionError("storage unreachable")

    # Starting empty would let the next save replace the good copy.
    with pytest.raises(RunRecordBackupError, match="storage unreachable"):
        runtime.get_default_run_journal()

    assert not journal_path.exists()
    assert list(journal_path.parent.iterdir()) == []
    assert "start" not in provider.calls


def test_a_restored_file_that_is_not_a_database_is_refused(
    journal_path, provider
):
    provider.saved.write_bytes(b"<html>not the records</html>")

    with pytest.raises(RunRecordBackupError, match="not a database"):
        runtime.get_default_run_journal()

    assert not journal_path.exists()
    assert list(journal_path.parent.iterdir()) == []


def test_leftover_sidecar_files_are_not_applied_to_the_restored_copy(
    journal_path, provider
):
    _marked_records(provider.saved, "from the saved copy")
    journal_path.parent.mkdir(parents=True)
    wal = journal_path.with_name(journal_path.name + "-wal")
    wal.write_bytes(b"frames of records that are gone")

    runtime.get_default_run_journal()

    assert _marker(journal_path) == "from the saved copy"
    assert not wal.exists() or wal.read_bytes() != (
        b"frames of records that are gone"
    )


def test_a_backup_that_cannot_start_stops_the_start(journal_path, provider):
    provider.start_error = PermissionError("no credentials")

    with pytest.raises(RunRecordBackupError, match="no credentials"):
        runtime.get_default_run_journal()

    assert backup._active is None
    assert runtime._default_journal is None


def test_the_provider_hears_about_commits_and_never_fails_them(
    journal_path, provider
):
    recorder = runtime.get_default_event_recorder()
    assert recorder._on_commit is runtime._after_commit

    recorder._notify_commit()
    provider.change_error = RuntimeError("upload queue is full")
    recorder._notify_commit()

    assert provider.calls == ["restore", "start", "changed", "changed"]


def test_a_snapshot_is_a_whole_copy_taken_while_the_records_are_open(
    journal_path, provider, tmp_path
):
    journal = runtime.get_default_run_journal()
    with journal._write_transaction() as connection:
        connection.execute("CREATE TABLE backup_marker (value TEXT)")
        connection.execute("INSERT INTO backup_marker VALUES ('still open')")

    copy = provider.source.snapshot(tmp_path / "vault" / "snapshot.copy")

    assert _marker(copy) == "still open"
    # The copy opens as run records on another machine.
    other = tmp_path / "other-machine" / "run-journal.sqlite3"
    other.parent.mkdir()
    shutil.copyfile(copy, other)
    restored = SQLiteRunJournal(other)
    try:
        assert restored.schema_version == journal.schema_version
    finally:
        restored.close()


def test_the_provider_copies_one_last_time_before_the_records_close(
    journal_path, provider
):
    journal = runtime.get_default_run_journal()
    with journal._write_transaction() as connection:
        connection.execute("CREATE TABLE backup_marker (value TEXT)")
        connection.execute("INSERT INTO backup_marker VALUES ('last change')")

    runtime.close_default_run_journal()

    assert provider.calls[-1] == "stop"
    assert _marker(provider.copied_on_stop) == "last change"
    assert backup._active is None
    # A second close has nothing left to stop.
    runtime.close_default_run_journal()
    assert provider.calls.count("stop") == 1
