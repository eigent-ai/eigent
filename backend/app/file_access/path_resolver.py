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

"""Where the Brain keeps its files.

One resolver decides every folder. A caller says who a folder is for and
which Space, Session and Task it belongs to (a :class:`PathScope`), and the
resolver answers with a path. No other module builds a path from the home
folder; ``tests/app/file_access/test_no_fixed_roots.py`` fails when one does.

:class:`PathResolver` holds the layout of a single-user installation. It
moves nothing: every folder is where earlier versions put it, so an existing
installation finds its data without a migration. A different layout is a
subclass that overrides the folders it keeps somewhere else; the storage
provider in use supplies it (see ``app.file_access.storage``).

This module imports only the standard library when it is loaded, so the
earliest modules of the Brain can use it.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

LOCAL_PRINCIPAL_ID = "local"
DEFAULT_TENANT_ID = "default"

APP_DATA_DIR_NAME = ".eigent"
FILES_DIR_NAME = "eigent"
SKILL_CONFIG_FILENAME = "skills-config.json"

_UNSAFE_NAME_CHARACTERS = re.compile(r'[\\/*?:"<>|\s]')


def sanitize_identity(value: str | int | None) -> str:
    """Make an id safe as one folder name on Windows, macOS and Linux."""

    if value is None:
        return ""
    return _UNSAFE_NAME_CHARACTERS.sub("_", str(value)).strip(".")


def sanitize_email(email: str) -> str:
    """Folder name for an account known only by its email address."""

    return sanitize_identity(email.split("@")[0])


def owner_key(email: str, user_id: str | int | None = None) -> str:
    """Folder name of the account that owns a folder.

    ``user_<id>`` when the account has an id, otherwise the part of the email
    address before ``@``. Older installations wrote folders under the email
    name, so callers that read existing data try both.
    """

    if user_id is not None and str(user_id).strip():
        key = sanitize_identity(user_id)
        if key:
            return f"user_{key}"
    return sanitize_email(email)


def task_dir_name(task_id: str) -> str:
    return f"task_{str(task_id).removeprefix('task_')}"


@dataclass(frozen=True)
class PathScope:
    """Who a folder is for, and which Space, Session and Task it belongs to.

    ``email`` and ``user_id`` name the account whose folders a single-user
    installation already has on disk. ``principal_id`` and ``tenant_id`` are
    the authenticated identity of the caller: set them with
    :meth:`for_identity` from the request's auth context, never from a
    request body, query or header. The single-user layout does not use them.

    ``project_id`` is the Session and ``task_id`` the Task, as elsewhere in
    the Brain.
    """

    email: str = ""
    user_id: str | int | None = None
    space_id: str | None = None
    project_id: str | None = None
    task_id: str | None = None
    principal_id: str = LOCAL_PRINCIPAL_ID
    tenant_id: str = DEFAULT_TENANT_ID

    def for_identity(self, auth: Any) -> PathScope:
        """Return this scope for an authenticated caller.

        ``auth`` is the Brain's auth context: anything with ``user_id`` and
        ``tenant_id``. Both are treated as opaque strings.
        """

        return replace(
            self,
            principal_id=str(auth.user_id),
            tenant_id=str(auth.tenant_id),
        )


def _required(value: str | None, name: str) -> str:
    if value is None:
        raise ValueError(f"{name} is required to resolve this folder")
    return value


def _path_exists(path: Path) -> bool:
    return Path(path).exists()


class PathResolver:
    """Every folder of a single-user installation, under the home folder.

    ``home`` and ``exists`` are for tests: a pure Windows or POSIX path as
    ``home`` shows a folder in that platform's form on any host.
    """

    def __init__(
        self,
        *,
        home: Path | None = None,
        exists: Callable[[Path], bool] | None = None,
    ) -> None:
        self._home = home
        self._exists = exists or _path_exists

    # ------------------------------------------------------------------
    # Roots
    # ------------------------------------------------------------------

    def home(self) -> Path:
        """The home folder. Also the limit that safety checks compare with."""

        return self._home if self._home is not None else Path.home()

    def app_data_root(self) -> Path:
        """Eigent's own data on this computer (``~/.eigent``)."""

        return self.home() / APP_DATA_DIR_NAME

    def new_files_root(self) -> Path:
        """Where the files of a new Task go (``~/eigent``)."""

        return self.home() / FILES_DIR_NAME

    def files_root(self) -> Path:
        """Where files people open are found.

        ``~/eigent`` when it exists; an installation that only ever had
        ``~/.eigent`` keeps using that.
        """

        files = self.new_files_root()
        if self._exists(files):
            return files
        app_data = self.app_data_root()
        if self._exists(app_data):
            return app_data
        return files

    def owner_key(self, scope: PathScope) -> str:
        return owner_key(scope.email, scope.user_id)

    # ------------------------------------------------------------------
    # The account's own folders
    # ------------------------------------------------------------------

    def owner_files_root(self, scope: PathScope) -> Path:
        """The account's own folder for files people open."""

        return self.files_root() / self.owner_key(scope)

    def owner_data_root(self, scope: PathScope) -> Path:
        """The account's own folder for data Eigent keeps about its work."""

        return self.app_data_root() / self.owner_key(scope)

    def workspace_state_root(self, scope: PathScope) -> Path:
        """Records of which folder each Space uses and what each Task used."""

        return self.app_data_root() / "workspaces" / self.owner_key(scope)

    # ------------------------------------------------------------------
    # The Space's folder
    # ------------------------------------------------------------------

    def space_root(self, scope: PathScope) -> Path:
        """The folder Eigent makes for a Space that has no folder of its own."""

        space_id = sanitize_identity(scope.space_id).removeprefix("space_")
        return self.owner_files_root(scope) / f"space_{space_id or 'scratch'}"

    def made_space_roots(self, scope: PathScope) -> list[Path]:
        """Every place where ``space_root`` can have made that folder.

        ``files_root`` answers ``~/.eigent`` until the first Task creates
        ``~/eigent``, so a Space made before that is in the other place.
        """

        current = self.space_root(scope)
        owner = self.owner_key(scope)
        return [
            current,
            self.new_files_root() / owner / current.name,
            self.app_data_root() / owner / current.name,
        ]

    # ------------------------------------------------------------------
    # The Session's and the Task's folders
    # ------------------------------------------------------------------

    def session_files_root(self, scope: PathScope) -> Path:
        project_id = _required(scope.project_id, "project_id")
        return self.owner_files_root(scope) / f"project_{project_id}"

    def task_files_root(self, scope: PathScope) -> Path:
        """Working folder of a Task in a Space without a folder."""

        task_id = _required(scope.task_id, "task_id")
        return self.session_files_root(scope) / task_dir_name(task_id)

    def new_task_files_root(self, scope: PathScope) -> Path:
        """Working folder for a new Task in a Space without a folder."""

        project_id = _required(scope.project_id, "project_id")
        task_id = _required(scope.task_id, "task_id")
        return (
            self.new_files_root()
            / self.owner_key(scope)
            / f"project_{project_id}"
            / task_dir_name(task_id)
        )

    def legacy_task_files_root(self, scope: PathScope) -> Path:
        """Task folder of versions that had no Session level."""

        task_id = _required(scope.task_id, "task_id")
        return self.owner_files_root(scope) / task_dir_name(task_id)

    def task_output_root(self, scope: PathScope) -> Path:
        """What a Task produces beside the Space folder it works in."""

        return (
            self.owner_data_root(scope)
            / "spaces"
            / _required(scope.space_id, "space_id")
            / "projects"
            / _required(scope.project_id, "project_id")
            / "runs"
            / _required(scope.task_id, "task_id")
        )

    def session_workdir_root(self, scope: PathScope) -> Path:
        """A Session's own copy of the Space folder."""

        return (
            self.owner_data_root(scope)
            / "spaces"
            / _required(scope.space_id, "space_id")
            / "projects"
            / _required(scope.project_id, "project_id")
            / "workdir"
        )

    def task_log_root(self, scope: PathScope) -> Path:
        project_id = _required(scope.project_id, "project_id")
        task_id = _required(scope.task_id, "task_id")
        return (
            self.owner_data_root(scope)
            / f"project_{project_id}"
            / task_dir_name(task_id)
            / "camel_logs"
        )

    def legacy_task_log_root(self, scope: PathScope) -> Path:
        task_id = _required(scope.task_id, "task_id")
        return (
            self.owner_data_root(scope) / task_dir_name(task_id) / "camel_logs"
        )

    def runtime_root(self, scope: PathScope) -> Path:
        """Toolchains and caches of the account's Tasks."""

        return self.owner_data_root(scope) / "runtime"

    def task_runtime_root(self, scope: PathScope) -> Path:
        project_id = _required(scope.project_id, "project_id")
        task_id = _required(scope.task_id, "task_id")
        return (
            self.runtime_root(scope)
            / f"project_{project_id}"
            / task_dir_name(task_id)
        )

    # ------------------------------------------------------------------
    # Skills and settings
    # ------------------------------------------------------------------

    def skills_root(self, scope: PathScope | None = None) -> Path:
        """The Skills a person installed."""

        return self.app_data_root() / "skills"

    def personal_skill_roots(
        self, scope: PathScope | None = None
    ) -> list[Path]:
        """Every folder that holds a person's own Skills."""

        home = self.home()
        return [
            self.skills_root(scope),
            home / ".camel" / "skills",
            home / ".config" / "camel" / "skills",
        ]

    def system_skill_roots(self) -> list[Path]:
        """Skills installed for everyone on this computer."""

        return [Path("/etc/camel/skills")]

    def space_settings_root(
        self, space_folder: Path, scope: PathScope | None = None
    ) -> Path:
        """Settings that belong to a Space, kept inside its folder."""

        return space_folder / APP_DATA_DIR_NAME

    def space_skill_roots(
        self, space_folder: Path, scope: PathScope | None = None
    ) -> list[Path]:
        """The Skills of a Space: shared by everyone who works in it."""

        return [
            space_folder / "skills",
            self.space_settings_root(space_folder, scope) / "skills",
            space_folder / ".camel" / "skills",
            space_folder / ".agents" / "skills",
        ]

    def space_skill_config_path(
        self, space_folder: Path, scope: PathScope | None = None
    ) -> Path:
        """Which Skills are on in a Space."""

        return (
            self.space_settings_root(space_folder, scope)
            / SKILL_CONFIG_FILENAME
        )

    def skill_search_roots(
        self,
        working_directory: Path,
        scope: PathScope | None = None,
    ) -> list[tuple[str, Path]]:
        """Where an agent looks for Skills, most specific first.

        ``repo`` folders belong to the Space the Task works in, ``user``
        folders to the person, ``system`` folders to the computer.
        """

        return [
            *(
                ("repo", root)
                for root in self.space_skill_roots(working_directory, scope)
            ),
            *(("user", root) for root in self.personal_skill_roots(scope)),
            *(("system", root) for root in self.system_skill_roots()),
        ]

    def skill_config_root(self, scope: PathScope | None = None) -> Path:
        """Folder that holds one Skills settings folder for each account."""

        return self.app_data_root()

    def skill_config_path(
        self, user_key: str | None, scope: PathScope | None = None
    ) -> Path:
        """Which Skills are on. ``user_key`` is ``None`` for the old file
        that all accounts on the computer shared."""

        root = self.skill_config_root(scope)
        if user_key:
            return root / user_key / SKILL_CONFIG_FILENAME
        return root / SKILL_CONFIG_FILENAME

    def mcp_config_path(self, scope: PathScope | None = None) -> Path:
        """The tool servers a person added."""

        return self.app_data_root() / "mcp.json"

    def mcp_auth_root(self, scope: PathScope | None = None) -> Path:
        """Sign-in data that remote tool servers keep between Tasks."""

        return self.home() / ".mcp-auth"

    def tool_token_root(
        self, tool: str, scope: PathScope | None = None
    ) -> Path:
        """Sign-in tokens of one built-in tool."""

        return self.app_data_root() / "tokens" / tool

    def browser_profiles_root(self, scope: PathScope | None = None) -> Path:
        """Browser profiles, with the sites a person signed in to."""

        return self.app_data_root() / "browser_profiles"

    def rag_storage_root(self, scope: PathScope | None = None) -> Path:
        return self.app_data_root() / "rag_storage"

    def memory_root(self) -> Path:
        return self.app_data_root() / "memory"

    # ------------------------------------------------------------------
    # The Brain's own state on this computer
    # ------------------------------------------------------------------

    def run_journal_path(self) -> Path:
        return self.app_data_root() / "run-journal.sqlite3"

    def dispatch_sessions_root(self) -> Path:
        return self.app_data_root() / "dispatch" / "sessions"

    def upload_root(self) -> Path:
        """Default folder for files sent to the Brain by a client."""

        return self.app_data_root() / "workspace"

    def terminal_root(self) -> Path:
        """Terminal working folder when a Task has none."""

        return self.app_data_root() / "terminal"

    def terminal_session_logs_root(self) -> Path:
        return self.terminal_root() / "session-logs"

    def terminal_base_venv_root(self, app_version: str) -> Path:
        """The Python environment installed with the app for terminals."""

        return self.app_data_root() / "venvs" / f"terminal_base-{app_version}"

    def bin_root(self) -> Path:
        """Tools installed with the app (bun, npx)."""

        return self.app_data_root() / "bin"

    def user_bin_root(self) -> Path:
        """Tools a person installed for their own account (uv)."""

        return self.home() / ".local" / "bin"

    def tmp_root(self) -> Path:
        return self.app_data_root() / "tmp"

    def downloads_root(self) -> Path:
        """Where a tool saves a file when no Task folder is set."""

        return self.home() / "Downloads"


_current_scope: ContextVar[PathScope | None] = ContextVar(
    "eigent_path_scope", default=None
)


def current_path_scope() -> PathScope:
    """Who and what the running code works for.

    The scope set with :func:`path_scope`; otherwise the Run that is running
    (its account, Space, Session and Task); otherwise nobody in particular.
    """

    scope = _current_scope.get()
    if scope is not None:
        return scope
    from app.run_context import get_current_run_context

    context = get_current_run_context()
    if context is None:
        return PathScope()
    return PathScope(
        email=context.email,
        user_id=context.user_id,
        space_id=context.space_id,
        project_id=context.project_id,
        task_id=context.run_id,
    )


@contextmanager
def path_scope(scope: PathScope) -> Iterator[PathScope]:
    """Resolve folders for ``scope`` while the block runs."""

    token = _current_scope.set(scope)
    try:
        yield scope
    finally:
        _current_scope.reset(token)


def settings_root() -> Path:
    """Folder of the Brain's settings files (``.env``).

    The settings are read before anything else is decided, so this folder is
    always the single-user one and does not depend on the resolver in use.
    """

    return PathResolver().app_data_root()


_resolver: PathResolver | None = None


def get_path_resolver() -> PathResolver:
    """The resolver every module asks: the storage provider's folders."""

    if _resolver is not None:
        return _resolver
    from app.file_access.storage import get_storage_provider

    return get_storage_provider().paths


def set_path_resolver(resolver: PathResolver | None) -> None:
    """Use ``resolver`` from now on; ``None`` goes back to the provider's."""

    global _resolver
    _resolver = resolver


@contextmanager
def with_path_resolver(resolver: PathResolver) -> Iterator[PathResolver]:
    global _resolver
    previous = _resolver
    _resolver = resolver
    try:
        yield resolver
    finally:
        _resolver = previous
