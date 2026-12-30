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

"""WorkspaceResolver direct-write default regression tests.

Locks in the contract for folder-backed Spaces after the copy → direct-write
default switch (see docs/core/space-folder-output-copy-bug-analysis.md):
- if task_lock has no workdir_mode, freeze defaults to direct-write so the
  agent's working_directory == the selected folder (no Project workdir copy)
- explicit workdir_mode='copy' on task_lock still triggers the copy path so
  existing rows in the server DB keep working
"""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from app.utils.workspace_resolver import (
    SpaceFolderMissingError,
    SpaceFolderNotUsableError,
    TaskSnapshot,
    WorkspaceBinding,
    WorkspaceResolver,
    WorkspaceStore,
)


def test_find_snapshot_resolves_run_owner_without_mutable_task_lock(
    monkeypatch, tmp_path: Path
):
    monkeypatch.setenv("HOME", str(tmp_path))
    store = WorkspaceStore()
    snapshot = TaskSnapshot(
        task_id="run-1",
        project_id="project-1",
        space_id="space-1",
        user_id="42",
        working_directory=str(tmp_path / "workspace"),
        task_output_root=str(tmp_path / "output"),
        task_start_time=1.0,
        binding_source="default",
        created_at="2026-08-14T00:00:00Z",
    )
    store.save_snapshot("user@example.com", snapshot)

    located = store.find_snapshot("run-1")

    assert located == ("user_42", snapshot)
    assert store.find_snapshot("../run-1") is None


@pytest.fixture
def bound_resolver(tmp_path: Path):
    """A resolver whose binding store returns a folder pointing at tmp_path.

    tmp_path stands in for the user's selected local folder.
    """

    source_root = tmp_path / "selected_folder"
    source_root.mkdir()
    (source_root / "existing_file.txt").write_text("source content")

    binding = WorkspaceBinding(
        space_id="space_folder",
        workspace_root=str(source_root),
        source="local",
        created_at="2026-05-28T00:00:00Z",
        updated_at="2026-05-28T00:00:00Z",
    )

    store = WorkspaceStore()
    with (
        patch.object(store, "get_binding", return_value=binding),
        patch.object(store, "save_snapshot"),
    ):
        resolver = WorkspaceResolver(store=store)
        yield resolver, source_root


def test_freeze_defaults_to_direct_write_when_task_lock_has_no_workdir_mode(
    bound_resolver,
):
    """The key regression: no explicit workdir_mode + folder binding must
    resolve working_directory to the selected folder, NOT to a Project
    workdir copy under ~/.eigent/.../workdir."""

    resolver, source_root = bound_resolver
    task_lock = SimpleNamespace()  # NB: no .workdir_mode attribute at all

    with patch(
        "app.utils.workspace_resolver._copy_space_baseline"
    ) as copy_baseline:
        frozen = resolver.freeze_task_directories_for(
            space_id="space_folder",
            project_id="proj_x",
            task_id="task_x",
            email="u@example.com",
            task_lock=task_lock,
            user_id="42",
        )

    assert frozen.working_directory == source_root
    assert frozen.workdir_mode == "direct-write"
    assert frozen.base_snapshot_id is None
    copy_baseline.assert_not_called()


def test_freeze_honors_explicit_copy_workdir_mode_from_task_lock(
    bound_resolver,
):
    """Back-compat: a Project row in the server DB with workdir_mode='copy'
    (created before the direct-write default flip) must still produce a copy.
    Otherwise existing Projects would silently start writing to the user's
    folder."""

    resolver, source_root = bound_resolver
    task_lock = SimpleNamespace(workdir_mode="copy")

    with patch(
        "app.utils.workspace_resolver._copy_space_baseline",
        return_value="snapshot_abc",
    ) as copy_baseline:
        frozen = resolver.freeze_task_directories_for(
            space_id="space_folder",
            project_id="proj_x",
            task_id="task_x",
            email="u@example.com",
            task_lock=task_lock,
            user_id="42",
        )

    assert frozen.working_directory != source_root
    assert frozen.workdir_mode == "copy"
    assert frozen.base_snapshot_id == "snapshot_abc"
    copy_baseline.assert_called_once()
    # The copy target must be the project workdir, not the selected folder.
    copy_src, copy_dst = copy_baseline.call_args.args
    assert copy_src == source_root
    assert ".eigent" in str(copy_dst) or "/projects/" in str(copy_dst)


EMAIL = "user@example.com"


@pytest.fixture
def local_home(monkeypatch, tmp_path: Path) -> Path:
    home = tmp_path / "home"
    (home / ".eigent").mkdir(parents=True)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    monkeypatch.setattr(
        "app.utils.workspace_resolver._binding_enabled_for_current_environment",
        lambda: True,
    )
    return home


@pytest.mark.parametrize(
    "root_path",
    [r"C:\Eigent\eigent-product", "relative/folder", "/no/such/folder"],
)
def test_folder_that_is_not_on_this_computer_is_refused(
    local_home: Path, monkeypatch, root_path: str
):
    # A relative name must not resolve inside the Brain's own working folder.
    monkeypatch.chdir(local_home)
    (local_home / "relative" / "folder").mkdir(parents=True)
    (local_home / r"C:\Eigent\eigent-product").mkdir()
    resolver = WorkspaceResolver()

    with pytest.raises(SpaceFolderMissingError) as caught:
        resolver.ensure_space_binding(
            EMAIL, "space_abc", root_path, user_id="42"
        )

    # Existing callers catch ValueError; admission reads the code.
    assert isinstance(caught.value, ValueError)
    assert isinstance(caught.value, SpaceFolderNotUsableError)
    assert caught.value.code == "space_folder_missing"
    assert resolver.store.get_binding(EMAIL, "space_abc", "42") is None


def test_space_used_here_ignores_an_empty_blank_space_folder(
    local_home: Path,
):
    resolver = WorkspaceResolver()
    scratch = local_home / ".eigent" / "user_42" / "space_abc"
    (scratch / ".git").mkdir(parents=True)
    resolver.ensure_space_binding(
        EMAIL, "space_abc", str(scratch), user_id="42"
    )

    assert not resolver.space_used_here(EMAIL, "space_abc", ["p1"], "42")

    (scratch / "report.md").write_text("hello")
    assert resolver.space_used_here(EMAIL, "space_abc", ["p1"], "42")


def test_space_used_here_accepts_a_chosen_folder(
    local_home: Path, tmp_path: Path
):
    resolver = WorkspaceResolver()
    folder = tmp_path / "chosen"
    folder.mkdir()
    resolver.ensure_space_binding(
        EMAIL, "space_abc", str(folder), user_id="42"
    )
    assert resolver.space_used_here(EMAIL, "space_abc", [], "42")

    # A drive that is unplugged for now does not move the Space away.
    folder.rmdir()
    assert resolver.space_used_here(EMAIL, "space_abc", [], "42")


@pytest.mark.parametrize(
    "run_folder",
    [
        "user_42/project_p1/task_t1",
        "user/project_p1/task_t1",
        "user_42/spaces/space_abc/projects/p1/runs/t1",
    ],
)
def test_space_used_here_finds_earlier_session_files(
    local_home: Path, run_folder: str
):
    resolver = WorkspaceResolver()
    assert not resolver.space_used_here(EMAIL, "space_abc", ["p1"], "42")

    (local_home / ".eigent" / run_folder).mkdir(parents=True)

    assert resolver.space_used_here(EMAIL, "space_abc", ["p1"], "42")
    assert not resolver.space_used_here(EMAIL, "space_other", ["p2"], "42")


def test_space_used_here_never_leaves_the_data_folder(local_home: Path):
    (local_home / "outside" / "projects").mkdir(parents=True)
    (local_home / "outside" / "projects" / "x").mkdir()

    assert not WorkspaceResolver().space_used_here(
        EMAIL, "../../../outside", ["../../outside"], "42"
    )
