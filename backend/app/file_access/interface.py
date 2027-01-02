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

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass
from pathlib import Path

from app.file_access.path_resolver import PathResolver, PathScope


class IFileAccess(ABC):
    """File access abstraction, implementation selected by client type"""

    @abstractmethod
    def read_file(self, path: str) -> str:
        """Read file content, return text"""
        pass

    @abstractmethod
    def read_file_binary(self, path: str) -> bytes:
        """Read file as binary"""
        pass

    @abstractmethod
    def write_file(self, path: str, content: str | bytes) -> None:
        """Write file"""
        pass

    @abstractmethod
    def exists(self, path: str) -> bool:
        """Check if path exists"""
        pass

    @abstractmethod
    def list_dir(self, path: str) -> list[str]:
        """List directory contents"""
        pass

    @abstractmethod
    def get_working_directory(self, session_id: str) -> str:
        """Return session working directory absolute path"""
        pass

    @abstractmethod
    def resolve_path(self, path_or_id: str, session_id: str) -> str:
        """Resolve path or file_id to actual path"""
        pass


@dataclass(frozen=True)
class SessionFolders:
    """The folders one Task of a Session works in.

    ``working_directory`` is where the agent's tools read and write,
    ``task_output_root`` is where the Task's results are kept, and
    ``space_root`` is the Space's folder when the Space has one.
    """

    scope: PathScope
    working_directory: Path
    task_output_root: Path
    space_root: Path | None = None


@dataclass(frozen=True)
class SavePoint:
    """What a provider kept when it saved a Task's folders.

    ``revision`` names the saved state in the provider's own terms, so the
    same state can be opened again later.
    """

    revision: str
    changed_paths: tuple[str, ...] = ()


class IStorageProvider(IFileAccess):
    """Where the files in the Brain's folders really live.

    The path resolver decides which folder a Task uses. A storage provider
    makes that folder ready, keeps what is written to it, and lets go of it:

    * ``open_session`` before a Task works in its folders,
    * ``save_session`` at a save point, while the Task may still be running,
    * ``close_session`` when the Task stops: it ended or was interrupted.

    A provider that keeps files somewhere else (a working copy that is
    copied out, a snapshot store) returns the folders to work in from
    ``open_session`` and keeps its own handle for them, found again by the
    scope. The Brain may call ``save_session`` and ``close_session`` after a
    restart, for folders this process did not open, and may open folders
    that are already open; a provider accepts both.
    """

    name: str

    @property
    @abstractmethod
    def paths(self) -> PathResolver:
        """The folders this provider gives the Brain."""
        ...

    @abstractmethod
    def keeps_space_folders(self) -> bool:
        """Whether a Space's folder is still there for the next Task."""
        ...

    @abstractmethod
    def open_session(self, folders: SessionFolders) -> SessionFolders:
        """Make a Task's folders ready and return the folders to work in."""
        ...

    @abstractmethod
    def save_session(
        self, folders: SessionFolders, *, reason: str
    ) -> SavePoint | None:
        """Keep what the folders hold now.

        Returns ``None`` when the folders themselves are the storage.
        """
        ...

    @abstractmethod
    def close_session(self, folders: SessionFolders) -> None:
        """The Task stopped: keep its last state and let go of the folders."""
        ...
