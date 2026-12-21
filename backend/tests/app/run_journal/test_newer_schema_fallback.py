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

"""An older build must start when a newer Eigent already owns the journal."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from app.run_journal import runtime, store as store_module
from app.run_journal.paths import older_build_run_journal_path
from app.run_journal.store import (
    SCHEMA_VERSION,
    SQLiteRunJournal,
    UnsupportedSchemaVersionError,
)

NEWER_SCHEMA = SCHEMA_VERSION + 1


def _write_newer_journal(path: Path) -> None:
    """Stand in for a database a newer Eigent has already migrated."""
    path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(path)
    try:
        connection.execute("CREATE TABLE newer_build_rows (value TEXT)")
        connection.execute(
            "INSERT INTO newer_build_rows VALUES ('kept for the newer build')"
        )
        connection.execute(f"PRAGMA user_version = {NEWER_SCHEMA}")
        connection.commit()
    finally:
        connection.close()


def _read_newer_journal(path: Path) -> tuple[int, list[str]]:
    connection = sqlite3.connect(path)
    try:
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        rows = [
            row[0]
            for row in connection.execute("SELECT value FROM newer_build_rows")
        ]
        return version, rows
    finally:
        connection.close()


@pytest.fixture
def default_journal_at(monkeypatch):
    """Point the process-wide journal at a path and reset it around a test."""

    def point_at(path: Path) -> None:
        monkeypatch.setenv("EIGENT_RUN_JOURNAL_PATH", str(path))

    runtime.close_default_run_journal()
    yield point_at
    runtime.close_default_run_journal()


def test_older_build_path_names_the_supported_schema(tmp_path):
    path = tmp_path / ".eigent" / "run-journal.sqlite3"

    assert older_build_run_journal_path(path, 43) == (
        tmp_path / ".eigent" / "run-journal.schema-43.sqlite3"
    )


def test_newer_schema_error_reports_versions_and_closes_the_file(
    tmp_path, monkeypatch
):
    path = tmp_path / "run-journal.sqlite3"
    _write_newer_journal(path)
    opened: list[sqlite3.Connection] = []
    real_connect = sqlite3.connect

    def recording_connect(*args, **kwargs):
        connection = real_connect(*args, **kwargs)
        opened.append(connection)
        return connection

    monkeypatch.setattr(store_module.sqlite3, "connect", recording_connect)

    with pytest.raises(UnsupportedSchemaVersionError) as raised:
        SQLiteRunJournal(path)

    assert raised.value.found_version == NEWER_SCHEMA
    assert raised.value.supported_version == SCHEMA_VERSION
    assert len(opened) == 1
    # On Windows a handle left open here would lock the newer build's file.
    with pytest.raises(sqlite3.ProgrammingError):
        opened[0].execute("SELECT 1")


def test_default_journal_leaves_a_newer_database_untouched(
    tmp_path, default_journal_at
):
    newer = tmp_path / ".eigent" / "run-journal.sqlite3"
    _write_newer_journal(newer)
    default_journal_at(newer)

    journal = runtime.get_default_run_journal()

    assert journal.path == older_build_run_journal_path(newer, SCHEMA_VERSION)
    assert journal.schema_version == SCHEMA_VERSION
    assert _read_newer_journal(newer) == (
        NEWER_SCHEMA,
        ["kept for the newer build"],
    )


def test_older_build_reopens_its_own_journal_on_the_next_start(
    tmp_path, default_journal_at
):
    newer = tmp_path / ".eigent" / "run-journal.sqlite3"
    _write_newer_journal(newer)
    default_journal_at(newer)

    first = runtime.get_default_run_journal()
    first_path = first.path
    runtime.close_default_run_journal()
    recorder = runtime.get_default_event_recorder()
    second = runtime.get_default_run_journal()

    assert recorder is not None
    assert second is not first
    assert second.path == first_path
    assert second.schema_version == SCHEMA_VERSION


def test_supported_journal_still_opens_in_place(tmp_path, default_journal_at):
    path = tmp_path / ".eigent" / "run-journal.sqlite3"
    default_journal_at(path)

    journal = runtime.get_default_run_journal()

    assert journal.path == path
    assert not older_build_run_journal_path(path, SCHEMA_VERSION).exists()
