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

"""The storage provider behind the Brain's folders.

``local`` is the default and adds nothing: the folders are the storage. The
setting chooses another provider that ships in its own file, without a change
to an existing file.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from app.file_access import storage
from app.file_access.interface import (
    IFileAccess,
    IStorageProvider,
    SavePoint,
    SessionFolders,
)
from app.file_access.path_resolver import (
    PathResolver,
    PathScope,
    get_path_resolver,
    with_path_resolver,
)
from app.file_access.storage import (
    LocalStorageProvider,
    get_storage_provider,
    set_storage_provider,
    with_storage_provider,
)
from app.provider_registry import (
    ProviderConfigError,
    ProviderRegistry,
    registry as registry_module,
)

SCOPE = PathScope(
    email="ann@example.com",
    user_id=42,
    space_id="space_abc",
    project_id="p1",
    task_id="t1",
)


class RecordingProvider(LocalStorageProvider):
    """A provider that keeps files somewhere else, as another file would add."""

    name = "recording"

    def __init__(self) -> None:
        super().__init__(PathResolver(home=Path("/srv/eigent-data")))
        self.calls: list[tuple[str, str | None]] = []

    def keeps_space_folders(self) -> bool:
        return True

    def open_session(self, folders: SessionFolders) -> SessionFolders:
        self.calls.append(("open", folders.scope.task_id))
        return folders

    def save_session(
        self, folders: SessionFolders, *, reason: str
    ) -> SavePoint | None:
        self.calls.append(("save", reason))
        return SavePoint(revision="rev-1", changed_paths=("a.txt",))

    def close_session(self, folders: SessionFolders) -> None:
        self.calls.append(("close", folders.scope.task_id))


def register_providers(registry) -> None:
    """What a provider's own module defines; this file is such a module."""

    registry.register("storage", "recording", RecordingProvider)
    registry.register("storage", "not-storage", object)


@pytest.fixture
def started_with(monkeypatch):
    """Use the registry of a Brain that was started with these settings."""

    def start(**settings: str) -> None:
        registry = ProviderRegistry(environment=lambda: settings)
        monkeypatch.setattr(registry_module, "_registry", registry)
        set_storage_provider(None)

    return start


@pytest.fixture(autouse=True)
def fresh_provider(monkeypatch):
    monkeypatch.delenv(storage.SPACE_FOLDERS_SETTING, raising=False)
    set_storage_provider(None)
    yield
    set_storage_provider(None)


def _folders(tmp_path: Path) -> SessionFolders:
    return SessionFolders(
        scope=SCOPE,
        working_directory=tmp_path / "work",
        task_output_root=tmp_path / "output",
        space_root=tmp_path / "work",
    )


def test_local_is_the_default_and_builds_on_file_access():
    provider = get_storage_provider()

    assert isinstance(provider, LocalStorageProvider)
    assert isinstance(provider, IStorageProvider)
    assert isinstance(provider, IFileAccess)
    assert provider.name == "local"
    assert get_storage_provider() is provider


@pytest.mark.parametrize("value", ["", "local", " Local ", None])
def test_local_is_chosen_by_name_or_by_no_setting(started_with, value):
    started_with(
        **({} if value is None else {"EIGENT_STORAGE_PROVIDER": value})
    )

    assert isinstance(get_storage_provider(), LocalStorageProvider)


def test_local_adds_nothing_to_a_tasks_folders(tmp_path):
    provider = LocalStorageProvider()
    folders = _folders(tmp_path)

    assert provider.open_session(folders) is folders
    assert provider.save_session(folders, reason="tool") is None
    assert provider.close_session(folders) is None
    # Opening made nothing on disk: the caller's folders are the storage.
    assert not folders.working_directory.exists()
    assert not folders.task_output_root.exists()


def test_local_reads_and_writes_the_folder_itself(tmp_path):
    provider = LocalStorageProvider()
    target = tmp_path / "notes" / "a.txt"

    provider.write_file(str(target), "hello")

    assert target.read_text(encoding="utf-8") == "hello"
    assert provider.read_file(str(target)) == "hello"
    assert provider.exists(str(target))
    assert provider.list_dir(str(tmp_path / "notes")) == ["a.txt"]


def test_local_gives_the_single_user_folders(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)

    provider = get_storage_provider()

    assert provider.paths.app_data_root() == tmp_path / ".eigent"
    assert get_path_resolver() is provider.paths
    assert get_path_resolver().skills_root() == tmp_path / ".eigent" / "skills"


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("", False),
        ("false", False),
        ("0", False),
        ("true", True),
        ("TRUE", True),
        ("1", True),
        ("on", True),
    ],
)
def test_local_keeps_space_folders_on_a_server_only_when_told(
    monkeypatch, value, expected
):
    monkeypatch.setenv(storage.SPACE_FOLDERS_SETTING, value)

    assert LocalStorageProvider().keeps_space_folders() is expected


def test_the_setting_chooses_a_provider_from_another_file(started_with):
    started_with(
        EIGENT_PROVIDER_MODULES=__name__,
        EIGENT_STORAGE_PROVIDER="recording",
    )

    provider = get_storage_provider()

    assert provider.name == "recording"
    assert provider.keeps_space_folders() is True
    # The folders now come from the provider that was chosen.
    assert get_path_resolver() is provider.paths
    assert get_path_resolver().app_data_root() == Path(
        "/srv/eigent-data/.eigent"
    )


# "upload" only takes in files that a browser sends; it never held the
# folders of a Task, so it is not a storage provider.
@pytest.mark.parametrize("value", ["s3", "upload", "os:system"])
def test_a_setting_that_names_no_provider_is_refused_with_the_reason(
    started_with, value
):
    started_with(EIGENT_STORAGE_PROVIDER=value)

    with pytest.raises(ProviderConfigError) as error:
        get_storage_provider()

    assert "EIGENT_STORAGE_PROVIDER" in str(error.value)
    assert value in str(error.value)


def test_a_name_that_gives_something_else_is_refused(started_with):
    started_with(
        EIGENT_PROVIDER_MODULES=__name__,
        EIGENT_STORAGE_PROVIDER="not-storage",
    )

    with pytest.raises(ProviderConfigError, match="IStorageProvider"):
        get_storage_provider()


def test_a_request_cannot_choose_the_storage(monkeypatch):
    # A Task's own settings reach env(), but not the Brain's environment.
    monkeypatch.setattr("app.component.environment.env", lambda *args: "s3")

    assert isinstance(get_storage_provider(), LocalStorageProvider)
    assert get_storage_provider().keeps_space_folders() is False


def test_another_provider_is_used_only_while_it_is_set(tmp_path):
    default = get_storage_provider()
    other = RecordingProvider()

    with with_storage_provider(other):
        assert get_storage_provider() is other
        assert get_path_resolver() is other.paths
    assert get_storage_provider() is default
    assert get_path_resolver() is default.paths


def test_a_resolver_set_by_hand_wins_over_the_provider():
    other = PathResolver(home=Path("/elsewhere"))

    with with_path_resolver(other):
        assert get_path_resolver() is other
    assert get_path_resolver() is get_storage_provider().paths


def test_a_provider_sees_open_save_and_close_in_order(tmp_path):
    provider = RecordingProvider()
    folders = provider.open_session(_folders(tmp_path))

    saved = provider.save_session(folders, reason="tool")
    provider.close_session(folders)

    assert saved == SavePoint(revision="rev-1", changed_paths=("a.txt",))
    assert provider.calls == [
        ("open", "t1"),
        ("save", "tool"),
        ("close", "t1"),
    ]
