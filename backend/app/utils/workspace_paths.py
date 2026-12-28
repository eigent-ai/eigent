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

"""Folders of Spaces, Sessions and Tasks, named by the account that owns them.

Every function here asks the path resolver; none builds a path itself.
"""

from pathlib import Path

from app.component.environment import env
from app.file_access.path_resolver import (
    PathScope,
    get_path_resolver,
    owner_key,
    sanitize_email,
    sanitize_identity,
    task_dir_name,
)

__all__ = [
    "SPACE_FOLDER_HOLDS_APP_DATA",
    "SPACE_FOLDER_IS_HOME",
    "camel_log_root",
    "get_eigent_root",
    "get_workspace_root",
    "legacy_camel_log_root",
    "legacy_task_root",
    "project_root",
    "project_task_root",
    "project_workdir_root",
    "run_output_root",
    "runtime_owner_key",
    "runtime_owner_root",
    "runtime_task_root",
    "sanitize_email",
    "sanitize_identity",
    "scratch_space_root",
    "space_folder_conflict",
    "task_dir_name",
    "workspace_state_root",
]


def _scope(
    email: str,
    user_id: str | int | None = None,
    *,
    space_id: str | None = None,
    project_id: str | None = None,
    task_id: str | None = None,
) -> PathScope:
    return PathScope(
        email=email,
        user_id=user_id,
        space_id=space_id,
        project_id=project_id,
        task_id=task_id,
    )


def get_workspace_root() -> Path:
    return Path(
        env("EIGENT_WORKSPACE", str(get_path_resolver().upload_root()))
    ).expanduser()


def get_eigent_root() -> Path:
    return get_path_resolver().files_root()


def runtime_owner_key(email: str, user_id: str | int | None = None) -> str:
    return owner_key(email, user_id)


def project_root(
    email: str, project_id: str, user_id: str | int | None = None
) -> Path:
    return get_path_resolver().session_files_root(
        _scope(email, user_id, project_id=project_id)
    )


def project_task_root(
    email: str,
    project_id: str,
    task_id: str,
    user_id: str | int | None = None,
) -> Path:
    return get_path_resolver().task_files_root(
        _scope(email, user_id, project_id=project_id, task_id=task_id)
    )


def legacy_task_root(
    email: str, task_id: str, user_id: str | int | None = None
) -> Path:
    return get_path_resolver().legacy_task_files_root(
        _scope(email, user_id, task_id=task_id)
    )


def camel_log_root(
    email: str,
    project_id: str,
    task_id: str,
    user_id: str | int | None = None,
) -> Path:
    return get_path_resolver().task_log_root(
        _scope(email, user_id, project_id=project_id, task_id=task_id)
    )


def legacy_camel_log_root(
    email: str, task_id: str, user_id: str | int | None = None
) -> Path:
    return get_path_resolver().legacy_task_log_root(
        _scope(email, user_id, task_id=task_id)
    )


def runtime_owner_root(email: str, user_id: str | int | None = None) -> Path:
    return get_path_resolver().runtime_root(_scope(email, user_id))


def runtime_task_root(
    email: str,
    project_id: str,
    task_id: str,
    user_id: str | int | None = None,
) -> Path:
    return get_path_resolver().task_runtime_root(
        _scope(email, user_id, project_id=project_id, task_id=task_id)
    )


def scratch_space_root(
    email: str, space_id: str | None, user_id: str | int | None = None
) -> Path:
    """The folder Eigent makes for a Space that has no folder of its own."""

    return get_path_resolver().space_root(
        _scope(email, user_id, space_id=space_id)
    )


def scratch_space_root(
    email: str, space_id: str, user_id: str | int | None = None
) -> Path:
    """Folder Eigent makes for a blank Space on this computer."""
    safe_space_id = sanitize_identity(space_id).removeprefix("space_")
    return (
        get_eigent_root()
        / runtime_owner_key(email, user_id)
        / f"space_{safe_space_id or 'scratch'}"
    )


SPACE_FOLDER_IS_HOME = "space_folder_is_home"
SPACE_FOLDER_HOLDS_APP_DATA = "space_folder_holds_app_data"


def space_folder_conflict(
    folder: Path | str,
    email: str,
    user_id: str | int | None = None,
) -> str | None:
    """Return why Tasks cannot work directly in ``folder``, or ``None``.

    Every Run keeps its toolchains and caches in Eigent's per-user runtime
    folder, which must stay separate from the folder Tasks write to (see
    ``app.utils.runtime_storage``). A folder that contains that runtime
    folder, such as the home folder or Eigent's own data folder, or a folder
    inside it, can therefore never be used. Other folders inside Eigent's
    data folder, such as a blank Space's own folder, are not affected.
    """

    resolved = Path(folder).expanduser().resolve()
    if resolved == get_path_resolver().home().resolve():
        return SPACE_FOLDER_IS_HOME
    runtime = runtime_owner_root(email, user_id)
    # Runtime storage compares its unresolved absolute path; also compare the
    # resolved one so a linked home or data folder cannot slip through.
    for root in {runtime.absolute(), runtime.resolve()}:
        if root.is_relative_to(resolved) or resolved.is_relative_to(root):
            return SPACE_FOLDER_HOLDS_APP_DATA
    return None


def run_output_root(
    email: str,
    space_id: str,
    project_id: str,
    run_id: str,
    user_id: str | int | None = None,
) -> Path:
    return get_path_resolver().task_output_root(
        _scope(
            email,
            user_id,
            space_id=space_id,
            project_id=project_id,
            task_id=run_id,
        )
    )


def project_workdir_root(
    email: str,
    space_id: str,
    project_id: str,
    user_id: str | int | None = None,
) -> Path:
    return get_path_resolver().session_workdir_root(
        _scope(email, user_id, space_id=space_id, project_id=project_id)
    )


def workspace_state_root(email: str, user_id: str | int | None = None) -> Path:
    return get_path_resolver().workspace_state_root(_scope(email, user_id))
