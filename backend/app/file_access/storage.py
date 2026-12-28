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

The setting ``EIGENT_STORAGE_PROVIDER`` chooses the provider. It is ``local``
or ``<module>:<name>``, where ``<module>`` is a module of the Brain and
``<name>`` is a provider class or a function that returns a provider.
"""

from __future__ import annotations

import importlib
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

STORAGE_PROVIDER_SETTING = "EIGENT_STORAGE_PROVIDER"
SPACE_FOLDERS_SETTING = "EIGENT_SPACE_FOLDERS"
LOCAL_STORAGE_PROVIDER = "local"

_TRUE_VALUES = {"1", "true", "yes", "on"}
# Only code that ships with the Brain may be chosen: a setting must not be a
# way to run a module from somewhere else.
_PROVIDER_MODULE_PREFIXES = ("app.",)


class StorageProviderError(RuntimeError):
    """The storage setting does not name a provider the Brain can use."""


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

        from app.component.environment import env

        value = str(env(SPACE_FOLDERS_SETTING, "") or "")
        return value.strip().lower() in _TRUE_VALUES

    def open_session(self, folders: SessionFolders) -> SessionFolders:
        return folders

    def save_session(
        self, folders: SessionFolders, *, reason: str
    ) -> SavePoint | None:
        return None

    def close_session(self, folders: SessionFolders) -> None:
        return None


def create_storage_provider(name: str | None) -> IStorageProvider:
    """Turn the value of the storage setting into a provider.

    This is the one place that maps a setting to a provider. A provider that
    ships in its own file is chosen as ``<module>:<name>``; nothing here has
    to change for it.
    """

    choice = (name or "").strip()
    if choice.lower() in {"", LOCAL_STORAGE_PROVIDER}:
        return LocalStorageProvider()

    module_name, separator, attribute = choice.partition(":")
    if (
        not separator
        or not attribute
        or not module_name.startswith(_PROVIDER_MODULE_PREFIXES)
    ):
        raise StorageProviderError(
            f"{STORAGE_PROVIDER_SETTING}={choice!r} is not a storage "
            f"provider. Use {LOCAL_STORAGE_PROVIDER!r} or "
            "'app.<module>:<name>'."
        )
    try:
        factory = getattr(importlib.import_module(module_name), attribute)
    except (ImportError, AttributeError) as exc:
        raise StorageProviderError(
            f"{STORAGE_PROVIDER_SETTING}={choice!r} could not be loaded: {exc}"
        ) from exc
    provider = factory()
    if not isinstance(provider, IStorageProvider):
        raise StorageProviderError(
            f"{STORAGE_PROVIDER_SETTING}={choice!r} did not give a storage "
            "provider."
        )
    return provider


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
# Re-entrant: a provider's module that asks for a folder while it is being
# loaded gets a clear error instead of a Brain that hangs.
_provider_lock = threading.RLock()


def get_storage_provider() -> IStorageProvider:
    """The storage provider of this Brain, chosen once from the setting."""

    global _provider
    provider = _provider
    if provider is not None:
        return provider
    with _provider_lock:
        if _provider is None:
            from app.component.environment import env

            _provider = create_storage_provider(
                env(STORAGE_PROVIDER_SETTING, LOCAL_STORAGE_PROVIDER)
            )
        return _provider


def set_storage_provider(provider: IStorageProvider | None) -> None:
    """Use ``provider`` from now on; ``None`` reads the setting again."""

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
