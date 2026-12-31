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

"""A Space keeps its folder when the Brain runs on a server.

On a person's own computer a Space always has one folder, with version
history. On a server that used to be refused, so every Task got a new folder.
It is still refused by default. When the storage keeps the folder (the
``EIGENT_SPACE_FOLDERS`` setting for local storage), the Brain makes one
folder for the Space and Tasks work in it one after another.

A person still cannot point a Space at a folder of their own choice on a
server.
"""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app.controller import workspace_controller
from app.file_access import storage
from app.file_access.storage import set_storage_provider
from app.run_journal import SQLiteRunJournal
from app.utils import workspace_resolver
from app.utils.workspace_resolver import WorkspaceResolver, WorkspaceStore
from app.workspace_git import ContentRepositoryService, GitBackend

EMAIL = "owner@example.com"
USER_ID = "42"
SPACE_ID = "space-1"


class _Hands:
    def __init__(self, deployment: str) -> None:
        self.deployment = deployment

    def get_capability_manifest(self):
        return {"deployment": self.deployment}

    @staticmethod
    def validate_workspace_binding_path(_path: str):
        return True, None


@pytest.fixture
def home(tmp_path: Path, monkeypatch) -> Path:
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setattr(Path, "home", lambda: home)
    monkeypatch.delenv(storage.SPACE_FOLDERS_SETTING, raising=False)
    set_storage_provider(None)
    yield home
    set_storage_provider(None)


@pytest.fixture
def brain(home: Path, tmp_path: Path, monkeypatch):
    """A Brain with real folders, bindings and version history."""

    hooks = tmp_path / "empty-hooks"
    hooks.mkdir()
    journal = SQLiteRunJournal(tmp_path / "run-journal.sqlite3")
    service = ContentRepositoryService(
        journal,
        state_root=tmp_path / "state",
        git_backend=GitBackend(hooks_path=hooks),
    )
    resolver = WorkspaceResolver(store=WorkspaceStore())
    monkeypatch.setattr(
        workspace_controller, "_content_repository_service", lambda: service
    )
    monkeypatch.setattr(
        workspace_controller, "get_workspace_resolver", lambda: resolver
    )

    def deploy(deployment: str) -> SimpleNamespace:
        hands = _Hands(deployment)
        monkeypatch.setattr(
            workspace_resolver, "get_environment_hands", lambda: hands
        )
        return SimpleNamespace(state=SimpleNamespace(hands=hands))

    try:
        yield SimpleNamespace(
            journal=journal, service=service, resolver=resolver, deploy=deploy
        )
    finally:
        journal.close()


def _scratch_request():
    return workspace_controller.WorkspaceScratchRequest(
        space_id=SPACE_ID, email=EMAIL, user_id=USER_ID
    )


def _freeze(resolver: WorkspaceResolver, task_id: str, fallback: Path):
    return resolver.freeze_task_directories_for(
        space_id=SPACE_ID,
        project_id="p1",
        task_id=task_id,
        email=EMAIL,
        task_lock=SimpleNamespace(),
        fallback_task_root=fallback / task_id,
        user_id=USER_ID,
    )


@pytest.mark.asyncio
async def test_a_server_refuses_a_space_folder_by_default(brain, home):
    request = brain.deploy("cloud_vm")

    with pytest.raises(HTTPException) as refused:
        await workspace_controller.workspace_scratch(
            _scratch_request(), request
        )

    assert refused.value.status_code == 412
    assert refused.value.detail["code"] == "workspace_binding_disabled"
    capabilities = refused.value.detail["capabilities"]
    assert capabilities["binding_enabled"] is False
    assert capabilities["space_folders"] is False
    assert not (home / "eigent").exists()


@pytest.mark.asyncio
async def test_a_task_on_a_server_gets_a_new_folder_by_default(
    brain, home, tmp_path
):
    brain.deploy("cloud_vm")

    first = _freeze(brain.resolver, "t1", tmp_path / "files")
    second = _freeze(brain.resolver, "t2", tmp_path / "files")

    assert first.working_directory != second.working_directory
    assert first.binding_source == second.binding_source == "default"


@pytest.mark.asyncio
@pytest.mark.parametrize("deployment", ["cloud_vm", "docker", "sandbox"])
async def test_a_server_keeps_one_space_folder_with_version_history(
    brain, home, tmp_path, monkeypatch, deployment
):
    monkeypatch.setenv(storage.SPACE_FOLDERS_SETTING, "true")
    request = brain.deploy(deployment)
    space_folder = (home / "eigent" / "user_42" / "space_space-1").resolve()

    response = await workspace_controller.workspace_scratch(
        _scratch_request(), request
    )

    assert response["bound"] is True
    assert Path(response["workspace_root"]) == space_folder
    assert space_folder.is_dir()
    # Version history, as on a desktop: a repository made by Eigent on main.
    assert response["version_history"]["enabled"] is True
    assert response["version_history"]["ownership"] == "eigent_owned"
    assert (space_folder / ".git").is_dir()
    assert brain.service.git.probe(space_folder).branch == "main"
    repository = brain.journal.get_space_git_repository(space_id=SPACE_ID)
    assert repository is not None
    assert Path(repository.root_path).resolve() == space_folder

    # Two Tasks, one after the other, work in that same folder.
    first = _freeze(brain.resolver, "t1", tmp_path / "files")
    (first.working_directory / "notes.md").write_text("from the first Task")
    second = _freeze(brain.resolver, "t2", tmp_path / "files")

    assert first.working_directory == space_folder
    assert second.working_directory == space_folder
    assert first.binding_source == "space_local_brain"
    assert (second.working_directory / "notes.md").read_text() == (
        "from the first Task"
    )
    # Each Task still has its own place for what it produces.
    assert first.task_output_root != second.task_output_root

    # Asking again gives the same folder and does not start a new history.
    replay = await workspace_controller.workspace_scratch(
        _scratch_request(), request
    )
    assert Path(replay["workspace_root"]) == space_folder
    assert replay["version_history"]["initialized"] is False


@pytest.mark.asyncio
async def test_a_server_never_lets_a_person_choose_the_folder(
    brain, home, tmp_path, monkeypatch
):
    monkeypatch.setenv(storage.SPACE_FOLDERS_SETTING, "true")
    request = brain.deploy("cloud_vm")
    chosen = tmp_path / "chosen"
    chosen.mkdir()

    with pytest.raises(HTTPException) as refused:
        await workspace_controller.workspace_bind(
            workspace_controller.WorkspaceBindRequest(
                space_id=SPACE_ID,
                email=EMAIL,
                user_id=USER_ID,
                path=str(chosen),
            ),
            request,
        )

    assert refused.value.status_code == 412
    assert refused.value.detail["code"] == "workspace_binding_disabled"
    capabilities = refused.value.detail["capabilities"]
    assert capabilities["binding_enabled"] is False
    assert capabilities["space_folders"] is True
    # The same holds when a Task names a folder as it starts.
    with pytest.raises(ValueError, match="disabled in this deployment"):
        brain.resolver.ensure_space_binding(
            EMAIL, SPACE_ID, str(chosen), user_id=USER_ID
        )
    assert brain.resolver.store.get_binding(EMAIL, SPACE_ID, USER_ID) is None


@pytest.mark.asyncio
async def test_a_task_that_names_the_space_folder_keeps_working_in_it(
    brain, home, monkeypatch
):
    monkeypatch.setenv(storage.SPACE_FOLDERS_SETTING, "true")
    request = brain.deploy("cloud_vm")
    response = await workspace_controller.workspace_scratch(
        _scratch_request(), request
    )

    # A client sends the folder it was given back with each Task.
    binding = brain.resolver.ensure_space_binding(
        EMAIL, SPACE_ID, response["workspace_root"], user_id=USER_ID
    )

    assert binding.workspace_root == response["workspace_root"]


@pytest.mark.asyncio
async def test_a_space_from_before_the_first_task_keeps_its_folder(
    brain, home, monkeypatch
):
    monkeypatch.setenv(storage.SPACE_FOLDERS_SETTING, "true")
    request = brain.deploy("cloud_vm")
    # A new server has only the data folder; the first Task makes ~/eigent,
    # and from then on Eigent makes the folders of Spaces there.
    (home / ".eigent").mkdir()
    response = await workspace_controller.workspace_scratch(
        _scratch_request(), request
    )
    (home / "eigent").mkdir()

    binding = brain.resolver.ensure_space_binding(
        EMAIL, SPACE_ID, response["workspace_root"], user_id=USER_ID
    )

    assert binding.workspace_root == response["workspace_root"]
    assert Path(binding.workspace_root).is_relative_to(home / ".eigent")


@pytest.mark.asyncio
async def test_a_persons_own_computer_is_unchanged(brain, home, tmp_path):
    request = brain.deploy("local")
    chosen = tmp_path / "chosen"
    chosen.mkdir()

    capabilities = await workspace_controller.workspace_capabilities(request)
    scratch = await workspace_controller.workspace_scratch(
        _scratch_request(), request
    )
    bound = await workspace_controller.workspace_bind(
        workspace_controller.WorkspaceBindRequest(
            space_id="space-2",
            email=EMAIL,
            user_id=USER_ID,
            path=str(chosen),
        ),
        request,
    )

    assert capabilities["binding_enabled"] is True
    assert capabilities["space_folders"] is True
    assert capabilities["label"] == "Local Brain"
    assert capabilities["binding_persistence"] == "brain_local"
    assert scratch["bound"] is True
    assert Path(bound["workspace_root"]) == chosen.resolve()


@pytest.mark.asyncio
async def test_a_storage_provider_that_keeps_folders_turns_them_on(
    brain, home
):
    class Keeping(storage.LocalStorageProvider):
        name = "keeping"

        def keeps_space_folders(self) -> bool:
            return True

    request = brain.deploy("cloud_vm")
    set_storage_provider(Keeping())

    response = await workspace_controller.workspace_scratch(
        _scratch_request(), request
    )

    assert response["bound"] is True
    assert response["version_history"]["enabled"] is True


def test_a_provider_that_cannot_answer_leaves_space_folders_off(home):
    class Broken(storage.LocalStorageProvider):
        name = "broken"

        def keeps_space_folders(self) -> bool:
            raise OSError("storage is not reachable")

    set_storage_provider(Broken())

    assert workspace_resolver.space_folders_enabled(local=False) is False
    assert workspace_resolver.space_folders_enabled(local=True) is True
