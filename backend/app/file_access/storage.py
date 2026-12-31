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

"""The storage behind the folders the Brain works in.

The path resolver says which folder a Task uses. A storage provider says
where the files in that folder really live. It opens the folders before a
Task works in them, saves them at a save point, and closes them when the
Task ends.

``local`` is the default: the folders on this computer are the storage, so
opening, saving and closing do nothing more.

The setting ``EIGENT_STORAGE_PROVIDER`` chooses the provider by its name in
``app.provider_registry``. A provider in a module of its own is registered
there by naming the module in ``EIGENT_PROVIDER_MODULES``.
"""

from __future__ import annotations

import os
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from app.file_access.interface import (
    IStorageProvider,
    SavePoint,
    SessionFolders,
)
from app.file_access.local_file_access import LocalFileAccess
from app.file_access.path_resolver import PathResolver, PathScope

SPACE_BINDING_SOURCE = "space_local_brain"
DIRECT_WRITE_MODES = (None, "direct-write")

SPACE_FOLDERS_SETTING = "EIGENT_SPACE_FOLDERS"
LOCAL_STORAGE_PROVIDER = "local"

_TRUE_VALUES = {"1", "true", "yes", "on"}


class LocalStorageProvider(LocalFileAccess, IStorageProvider):
    """The folders on this computer are the storage."""

    name = LOCAL_STORAGE_PROVIDER

    def __init__(self, paths: PathResolver | None = None) -> None:
        self._paths = paths or PathResolver()
        super().__init__(str(self._paths.upload_root()))

    @property
    def paths(self) -> PathResolver:
        return self._paths

    def keeps_space_folders(self) -> bool:
        """Whether a Space's folder is still there for the next Task.

        Always true on a person's own computer, which the caller checks
        first. On a server the disk may be thrown away with the machine, so
        the person who runs the Brain says so with ``EIGENT_SPACE_FOLDERS``.
        """

        # Read from the Brain's own environment: a request or a Task that
        # brings settings of its own cannot turn this on.
        value = os.environ.get(SPACE_FOLDERS_SETTING, "")
        return value.strip().lower() in _TRUE_VALUES

    def open_session(self, folders: SessionFolders) -> SessionFolders:
        return folders

    def save_session(
        self, folders: SessionFolders, *, reason: str
    ) -> SavePoint | None:
        return None

    def close_session(self, folders: SessionFolders) -> None:
        return None


def register_providers(registry) -> None:
    registry.register("storage", LOCAL_STORAGE_PROVIDER, LocalStorageProvider)


def session_folders(
    *,
    email: str,
    user_id: str | int | None,
    space_id: str | None,
    project_id: str,
    task_id: str,
    working_directory: Path | str,
    task_output_root: Path | str,
    binding_source: str | None = None,
    workdir_mode: str | None = None,
    space_root: Path | str | None = None,
) -> SessionFolders:
    """Describe the folders one Task works in, for the storage provider.

    When the Task writes straight into the Space's folder, that folder is
    its working folder, so ``space_root`` is known without a lookup.
    """

    if (
        space_root is None
        and binding_source == SPACE_BINDING_SOURCE
        and workdir_mode in DIRECT_WRITE_MODES
    ):
        space_root = working_directory
    return SessionFolders(
        scope=PathScope(
            email=email,
            user_id=user_id,
            space_id=space_id,
            project_id=project_id,
            task_id=task_id,
        ),
        working_directory=Path(working_directory),
        task_output_root=Path(task_output_root),
        space_root=None if space_root is None else Path(space_root),
    )


def save_run_folders(context: Any, *, reason: str) -> SavePoint | None:
    """A save point of the Run that ``context`` describes.

    ``context`` is the Run's context (``app.run_context.RunContext``), or
    ``None`` when no Run is active, in which case nothing is saved.
    """

    if context is None:
        return None
    return get_storage_provider().save_session(
        session_folders(
            email=context.email,
            user_id=context.user_id,
            space_id=context.space_id,
            project_id=context.project_id,
            task_id=context.run_id,
            working_directory=context.working_directory,
            task_output_root=context.task_output_root,
            binding_source=context.binding_source,
            workdir_mode=context.workdir_mode,
        ),
        reason=reason,
    )


_provider: IStorageProvider | None = None
_provider_lock = threading.Lock()


def get_storage_provider() -> IStorageProvider:
    """The storage provider of this Brain, chosen once from the setting."""

    global _provider
    provider = _provider
    if provider is not None:
        return provider
    from app.provider_registry import STORAGE, get_provider_registry

    # The registry builds one instance. Its lock is never taken inside ours:
    # a provider's module may ask for a folder while the registry loads it.
    chosen = get_provider_registry().get(STORAGE)
    with _provider_lock:
        if _provider is None:
            _provider = chosen
        return _provider


def set_storage_provider(provider: IStorageProvider | None) -> None:
    """Use ``provider`` from now on; ``None`` goes back to the setting's."""

    global _provider
    with _provider_lock:
        _provider = provider


@contextmanager
def with_storage_provider(
    provider: IStorageProvider,
) -> Iterator[IStorageProvider]:
    global _provider
    with _provider_lock:
        previous = _provider
        _provider = provider
    try:
        yield provider
    finally:
        with _provider_lock:
            _provider = previous
