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

"""The Brain asks the storage provider at three moments of a Task.

It opens the Task's folders when they are fixed, saves them after a tool
that may have changed files, and closes them when the Run stops. With local
storage each of the three changes nothing.
"""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from app import artifacts
from app.file_access.interface import SavePoint, SessionFolders
from app.file_access.storage import (
    LocalStorageProvider,
    session_folders,
    with_storage_provider,
)
from app.run_context import RunContext, run_context_scope
from app.run_journal import SQLiteRunJournal
from app.run_runtime.tool_checkpoint import (
    finish_tool_checkpoint,
    prepare_tool_checkpoint,
)
from app.utils.workspace_resolver import (
    SpaceFolderNotUsableError,
    TaskSnapshot,
    WorkspaceBinding,
    WorkspaceResolver,
    WorkspaceStore,
)

EMAIL = "ann@example.com"
USER_ID = "42"


class WatchingProvider(LocalStorageProvider):
    """Records each call, and can hand back other folders to work in."""

    name = "watching"

    def __init__(
        self,
        *,
        work: Path | None = None,
        output: Path | None = None,
        fail: str | None = None,
    ) -> None:
        super().__init__()
        self.work = work
        self.output = output
        self.fail = fail
        self.opened: list[SessionFolders] = []
        self.saved: list[tuple[SessionFolders, str]] = []
        self.closed: list[SessionFolders] = []

    def open_session(self, folders: SessionFolders) -> SessionFolders:
        self.opened.append(folders)
        return replace(
            folders,
            working_directory=self.work or folders.working_directory,
            task_output_root=self.output or folders.task_output_root,
        )

    def save_session(
        self, folders: SessionFolders, *, reason: str
    ) -> SavePoint | None:
        if self.fail == "save":
            raise OSError("storage is not reachable")
        self.saved.append((folders, reason))
        return SavePoint(revision=f"rev-{len(self.saved)}")

    def close_session(self, folders: SessionFolders) -> None:
        if self.fail == "close":
            raise OSError("storage is not reachable")
        self.closed.append(folders)


@pytest.fixture
def home(tmp_path: Path, monkeypatch) -> Path:
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setattr(Path, "home", lambda: home)
    return home


def _resolver(binding: WorkspaceBinding | None = None) -> WorkspaceResolver:
    store = WorkspaceStore()
    store.get_binding = MagicMock(return_value=binding)  # type: ignore[method-assign]
    store.save_snapshot = MagicMock()  # type: ignore[method-assign]
    return WorkspaceResolver(store=store)


def _freeze(resolver: WorkspaceResolver, fallback: Path | None):
    return resolver.freeze_task_directories_for(
        space_id="space_abc",
        project_id="p1",
        task_id="t1",
        email=EMAIL,
        task_lock=SimpleNamespace(),
        fallback_task_root=fallback,
        user_id=USER_ID,
    )


# ---------------------------------------------------------------------------
# Open: when a Task's folders are fixed
# ---------------------------------------------------------------------------


def test_local_storage_leaves_a_tasks_folders_as_they_were(home, tmp_path):
    fallback = tmp_path / "files" / "task_t1"

    frozen = _freeze(_resolver(), fallback)

    assert frozen.working_directory == fallback
    assert frozen.task_output_root == fallback
    assert fallback.is_dir()
    assert frozen.snapshot.working_directory == str(fallback)


def test_a_task_works_in_the_folders_the_provider_opened(home, tmp_path):
    fallback = tmp_path / "files" / "task_t1"
    provider = WatchingProvider(
        work=tmp_path / "copy" / "work", output=tmp_path / "copy" / "out"
    )
    task_lock = SimpleNamespace()

    with with_storage_provider(provider):
        frozen = _resolver().freeze_task_directories_for(
            space_id="space_abc",
            project_id="p1",
            task_id="t1",
            email=EMAIL,
            task_lock=task_lock,
            fallback_task_root=fallback,
            user_id=USER_ID,
        )

    assert len(provider.opened) == 1
    asked = provider.opened[0]
    assert asked.working_directory == fallback
    assert asked.task_output_root == fallback
    assert asked.space_root is None
    assert (
        asked.scope.email,
        asked.scope.user_id,
        asked.scope.space_id,
        asked.scope.project_id,
        asked.scope.task_id,
    ) == (EMAIL, USER_ID, "space_abc", "p1", "t1")
    # Everything after the provider uses the folders it gave back.
    assert frozen.working_directory == provider.work
    assert frozen.task_output_root == provider.output
    assert frozen.snapshot.working_directory == str(provider.work)
    assert frozen.snapshot.task_output_root == str(provider.output)
    assert task_lock.working_directory == str(provider.work)
    assert provider.work.is_dir() and provider.output.is_dir()
    assert not fallback.exists()


def test_the_provider_is_told_the_space_folder(home, tmp_path):
    space_folder = tmp_path / "selected"
    space_folder.mkdir()
    binding = WorkspaceBinding(
        space_id="space_abc",
        workspace_root=str(space_folder),
        source="space_local_brain",
        created_at="2026-05-28T00:00:00Z",
        updated_at="2026-05-28T00:00:00Z",
    )
    provider = WatchingProvider()

    with with_storage_provider(provider):
        frozen = _freeze(_resolver(binding), None)

    asked = provider.opened[0]
    assert asked.space_root == space_folder.resolve()
    assert asked.working_directory == space_folder.resolve()
    assert frozen.working_directory == space_folder.resolve()
    assert frozen.binding_source == "space_local_brain"


def test_a_folder_the_task_cannot_use_is_refused_and_closed(home, tmp_path):
    # The home folder holds Eigent's own data, so a Task may not work in it.
    provider = WatchingProvider(work=home)

    with with_storage_provider(provider):
        with pytest.raises(SpaceFolderNotUsableError) as refused:
            _freeze(_resolver(), tmp_path / "files" / "task_t1")

    assert refused.value.code == "space_folder_is_home"
    assert [item.working_directory for item in provider.closed] == [home]


# ---------------------------------------------------------------------------
# Save: after a tool that may have changed files
# ---------------------------------------------------------------------------


def _context(tmp_path: Path, **changes) -> RunContext:
    values = dict(
        space_id="space-1",
        project_id="project-1",
        run_id="run-1",
        task_id="run-1",
        email=EMAIL,
        user_id=USER_ID,
        working_directory=tmp_path / "work",
        task_output_root=tmp_path / "out",
        camel_log_dir=tmp_path,
        binding_source="space_local_brain",
        workdir_mode="direct-write",
        browser_port=9222,
    )
    values.update(changes)
    return RunContext(**values)


def _running_journal(tmp_path: Path) -> SQLiteRunJournal:
    journal = SQLiteRunJournal(tmp_path / "journal.sqlite3")
    journal.ensure_run(run_id="run-1", project_id="project-1")
    journal.create_run_attempt(
        "run-1",
        request_id="initial",
        reason="initial_execution",
        activate=True,
    )
    return journal


def _run_tool(journal, tool_name: str, *, error: Exception | None = None):
    checkpoint = prepare_tool_checkpoint(
        raw_tool_call_id=f"call-{tool_name}",
        tool_name=tool_name,
        arguments={},
        journal=journal,
    )
    finish_tool_checkpoint(
        checkpoint,
        result=None if error else {"ok": True},
        error=error,
        outcome_known=error is not None,
        journal=journal,
    )


def test_a_tool_that_may_write_is_a_save_point(tmp_path):
    provider = WatchingProvider()

    with (
        _running_journal(tmp_path) as journal,
        with_storage_provider(provider),
        run_context_scope(_context(tmp_path)),
    ):
        _run_tool(journal, "write_to_file")

    assert len(provider.saved) == 1
    folders, reason = provider.saved[0]
    assert reason == "tool"
    assert folders.working_directory == tmp_path / "work"
    assert folders.task_output_root == tmp_path / "out"
    # The Task writes straight into the Space folder.
    assert folders.space_root == tmp_path / "work"
    assert (folders.scope.project_id, folders.scope.task_id) == (
        "project-1",
        "run-1",
    )


def test_a_tool_that_failed_after_it_started_is_still_a_save_point(tmp_path):
    provider = WatchingProvider()

    with (
        _running_journal(tmp_path) as journal,
        with_storage_provider(provider),
        run_context_scope(_context(tmp_path)),
    ):
        _run_tool(journal, "shell_exec", error=ValueError("exit 1"))

    assert [reason for _, reason in provider.saved] == ["tool"]


def test_a_tool_that_only_reads_is_not_a_save_point(tmp_path):
    provider = WatchingProvider()

    with (
        _running_journal(tmp_path) as journal,
        with_storage_provider(provider),
        run_context_scope(_context(tmp_path)),
    ):
        _run_tool(journal, "read_file")

    assert provider.saved == []


def test_a_copy_of_the_space_is_saved_without_naming_the_space_folder(
    tmp_path,
):
    provider = WatchingProvider()

    with (
        _running_journal(tmp_path) as journal,
        with_storage_provider(provider),
        run_context_scope(_context(tmp_path, workdir_mode="copy")),
    ):
        _run_tool(journal, "write_to_file")

    assert provider.saved[0][0].space_root is None


def test_a_save_that_fails_does_not_change_the_tools_outcome(tmp_path):
    provider = WatchingProvider(fail="save")

    with (
        _running_journal(tmp_path) as journal,
        with_storage_provider(provider),
        run_context_scope(_context(tmp_path)),
    ):
        _run_tool(journal, "write_to_file")

        assert journal.list_tool_calls("run-1")[0].status == "completed"


def test_local_storage_saves_nothing_after_a_tool(tmp_path):
    provider = LocalStorageProvider()

    with (
        _running_journal(tmp_path) as journal,
        with_storage_provider(provider),
        run_context_scope(_context(tmp_path)),
        patch.object(
            provider, "save_session", wraps=provider.save_session
        ) as save,
    ):
        _run_tool(journal, "write_to_file")

        assert journal.list_tool_calls("run-1")[0].status == "completed"
    assert save.call_count == 1
    assert not (tmp_path / "work").exists()


# ---------------------------------------------------------------------------
# Close: when the Run stops
# ---------------------------------------------------------------------------


def _snapshot(tmp_path: Path) -> TaskSnapshot:
    output_root = tmp_path / "output"
    output_root.mkdir()
    (output_root / "report.csv").write_text("a,b\n1,2\n", encoding="utf-8")
    return TaskSnapshot(
        task_id="run-1",
        project_id="project-1",
        space_id="space-1",
        user_id=USER_ID,
        working_directory=str(output_root),
        task_output_root=str(output_root),
        task_start_time=0,
        binding_source="default",
        created_at="2026-08-14T00:00:00Z",
    )


def _finalize(monkeypatch, tmp_path: Path, journal: SQLiteRunJournal):
    run = journal.ensure_run(run_id="run-1", project_id="project-1")
    resolver = MagicMock()
    resolver.store.find_snapshot.return_value = (
        f"user_{USER_ID}",
        _snapshot(tmp_path),
    )
    monkeypatch.setattr(artifacts, "get_workspace_resolver", lambda: resolver)
    return artifacts.finalize_run_artifacts(journal, run)


def test_the_folders_are_closed_when_the_run_stops(monkeypatch, tmp_path):
    provider = WatchingProvider()

    with (
        SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal,
        with_storage_provider(provider),
    ):
        manifest = _finalize(monkeypatch, tmp_path, journal)

    assert manifest.payload["artifact_count"] == 1
    assert len(provider.closed) == 1
    closed = provider.closed[0]
    assert closed.working_directory == tmp_path / "output"
    assert (closed.scope.project_id, closed.scope.task_id) == (
        "project-1",
        "run-1",
    )
    assert closed.scope.user_id == USER_ID


def test_a_close_that_fails_does_not_change_how_the_run_ends(
    monkeypatch, tmp_path
):
    provider = WatchingProvider(fail="close")

    with (
        SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal,
        with_storage_provider(provider),
    ):
        manifest = _finalize(monkeypatch, tmp_path, journal)

    assert manifest.event_type == "artifact.manifest.finalized"
    assert manifest.payload["artifact_count"] == 1


def test_a_run_without_recorded_folders_closes_nothing(monkeypatch, tmp_path):
    provider = WatchingProvider()

    with (
        SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal,
        with_storage_provider(provider),
    ):
        run = journal.ensure_run(run_id="run-1", project_id="project-1")
        resolver = MagicMock()
        resolver.store.find_snapshot.return_value = None
        monkeypatch.setattr(
            artifacts, "get_workspace_resolver", lambda: resolver
        )
        artifacts.finalize_run_artifacts(journal, run)

    assert provider.closed == []


def test_session_folders_names_the_space_folder_only_when_it_is_known():
    direct = session_folders(
        email=EMAIL,
        user_id=USER_ID,
        space_id="s1",
        project_id="p1",
        task_id="t1",
        working_directory="/work/site",
        task_output_root="/out",
        binding_source="space_local_brain",
        workdir_mode=None,
    )
    scratch = session_folders(
        email=EMAIL,
        user_id=USER_ID,
        space_id="s1",
        project_id="p1",
        task_id="t1",
        working_directory="/work/task",
        task_output_root="/work/task",
        binding_source="default",
    )

    assert direct.space_root == Path("/work/site")
    assert scratch.space_root is None
