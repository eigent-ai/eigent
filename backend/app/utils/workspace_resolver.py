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

import json
import logging
import os
import shutil
import time
from collections.abc import Iterable
from contextlib import contextmanager
from dataclasses import asdict, dataclass, replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal
from uuid import uuid4

from app.file_access.path_resolver import get_path_resolver
from app.file_access.storage import get_storage_provider, session_folders
from app.model.chat import Chat
from app.router_layer.hands_resolver import get_environment_hands
from app.utils.workspace_paths import (
    camel_log_root,
    get_eigent_root,
    legacy_camel_log_root,
    legacy_task_root,
    made_space_roots,
    project_root,
    project_task_root,
    project_workdir_root,
    run_output_root,
    runtime_owner_key,
    sanitize_identity,
    scratch_space_root,
    space_folder_conflict,
    workspace_state_root,
)

try:
    import fcntl
except ImportError:  # pragma: no cover - Windows fallback
    fcntl = None

logger = logging.getLogger("workspace_resolver")
BindingSource = Literal["space_local_brain", "default"]
WORKDIR_MARKER = ".eigent-workdir.json"
COPY_IGNORE_DIRS = {
    ".git",
    ".hg",
    ".svn",
    "node_modules",
    ".venv",
    "venv",
    "dist",
    "build",
    ".next",
    ".cache",
    "__pycache__",
}
MAX_COPY_FILE_SIZE = 25 * 1024 * 1024
# What an unused blank Space folder can hold: its version history and files the
# operating system adds on its own.
UNUSED_FOLDER_NAMES = {".git", ".DS_Store", "Thumbs.db", "desktop.ini"}


@contextmanager
def _filesystem_space_lock(source_root: Path):
    """Cooperate with server-side Apply while copying a live Space root.

    This uses an advisory lock on the root directory itself, so it does not add
    files to the user's repository. It only coordinates with processes that
    take the same lock; unsupported platforms fall back to no-op locking.
    """

    if fcntl is None:
        yield
        return

    fd: int | None = None
    try:
        fd = os.open(source_root, os.O_RDONLY)
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        if fd is not None:
            try:
                fcntl.flock(fd, fcntl.LOCK_UN)
            finally:
                os.close(fd)


def _binding_enabled_for_current_environment() -> bool:
    hands = get_environment_hands()
    get_manifest = getattr(hands, "get_capability_manifest", None)
    if get_manifest is None:
        return False
    try:
        manifest = get_manifest()
    except Exception:
        logger.warning(
            "Failed to read hands capability manifest for workspace binding",
            exc_info=True,
        )
        return False
    if not isinstance(manifest, dict):
        return False
    return manifest.get("deployment") == "local"


SPACE_ROOT_SETTING = "EIGENT_SPACE_ROOT"


def under_space_root(folder: str) -> bool:
    """Whether the person who runs the Brain offers this folder for Spaces.

    Away from a person's own computer nobody can point a Space at a folder of
    their choice, except inside the one folder that ``EIGENT_SPACE_ROOT``
    names. The Brain's own data folder never counts, even inside that one.
    Read from the environment of the Brain alone: a Task or a request cannot
    change it. It does not apply where each caller has data of their own: the
    folder is one for everybody.
    """

    from app.auth.brain_access import auth_provider_selected

    configured = os.environ.get(SPACE_ROOT_SETTING, "").strip()
    if not configured or auth_provider_selected():
        return False
    root = Path(configured).expanduser()
    chosen = Path(folder).expanduser()
    if not root.is_absolute() or not chosen.is_absolute():
        return False
    chosen = chosen.resolve()
    for own in (get_eigent_root(), get_path_resolver().app_data_root()):
        own = own.resolve()
        if chosen == own or own in chosen.parents or chosen in own.parents:
            return False
    return root.resolve() in chosen.parents


def space_folders_enabled(local: bool | None = None) -> bool:
    """Whether a Space keeps one folder from Task to Task.

    Always on a person's own computer (``local``). On a server it depends on
    the storage: a folder that is gone with the machine cannot be a Space's
    folder, so the storage provider says whether it keeps one.
    """

    if local is None:
        local = _binding_enabled_for_current_environment()
    if local:
        return True
    try:
        return bool(get_storage_provider().keeps_space_folders())
    except Exception:
        logger.warning(
            "Failed to ask the storage provider about Space folders",
            exc_info=True,
        )
        return False


def _same_workspace_path(left: str, right: str) -> bool:
    try:
        return (
            Path(left).expanduser().resolve()
            == Path(right).expanduser().resolve()
        )
    except (OSError, RuntimeError):
        return False


def _holds_files(folder: Path, ignored: Iterable[str] = ()) -> bool:
    try:
        return any(item.name not in ignored for item in folder.iterdir())
    except (FileNotFoundError, NotADirectoryError):
        return False


def _folder_fingerprint(path: Path) -> dict[str, Any]:
    stat = path.stat()
    return {
        "kind": "local_folder",
        "path": str(path),
        "device": stat.st_dev,
        "inode": stat.st_ino,
        "mtime_ns": stat.st_mtime_ns,
        "ctime_ns": stat.st_ctime_ns,
    }


def _read_workdir_marker(workdir: Path) -> dict[str, Any] | None:
    marker = workdir / WORKDIR_MARKER
    if not marker.exists():
        return None
    try:
        return json.loads(marker.read_text(encoding="utf-8"))
    except Exception:
        logger.warning("Failed to read Project workdir marker: %s", marker)
        return None


def _copy_space_baseline(source_root: Path, workdir: Path) -> str:
    with _filesystem_space_lock(source_root):
        existing_marker = _read_workdir_marker(workdir)
        if existing_marker and existing_marker.get("base_snapshot_id"):
            return str(existing_marker["base_snapshot_id"])

        workdir.mkdir(parents=True, exist_ok=True)
        _copy_tree_limited(source_root, workdir)

        base_snapshot_id = f"snapshot_{uuid4().hex}"
        marker = workdir / WORKDIR_MARKER
        marker.write_text(
            json.dumps(
                {
                    "base_snapshot_id": base_snapshot_id,
                    "source_root": str(source_root),
                    "created_at": datetime.now(UTC).isoformat(),
                    "copy_ignore_dirs": sorted(COPY_IGNORE_DIRS),
                    "max_copy_file_size": MAX_COPY_FILE_SIZE,
                },
                indent=2,
            ),
            encoding="utf-8",
        )
        return base_snapshot_id


def _copy_tree_limited(source_root: Path, target_root: Path) -> None:
    target_root.mkdir(parents=True, exist_ok=True)
    for item in source_root.iterdir():
        if item.name in COPY_IGNORE_DIRS or item.name == WORKDIR_MARKER:
            continue
        target = target_root / item.name
        try:
            if item.is_symlink():
                continue
            if item.is_dir():
                _copy_tree_limited(item, target)
                continue
            if item.is_file() and item.stat().st_size <= MAX_COPY_FILE_SIZE:
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(item, target)
        except OSError:
            logger.warning(
                "Failed to copy Space baseline item into Project workdir: %s",
                item,
                exc_info=True,
            )


@dataclass(frozen=True)
class WorkspaceBinding:
    space_id: str
    workspace_root: str
    source: str
    created_at: str
    updated_at: str
    root_fingerprint: dict[str, Any] | None = None
    version: int = 2


@dataclass(frozen=True)
class TaskSnapshot:
    task_id: str
    project_id: str
    space_id: str
    user_id: str | int | None
    working_directory: str
    task_output_root: str
    task_start_time: float
    binding_source: BindingSource
    created_at: str
    workdir_mode: str | None = None
    base_snapshot_id: str | None = None
    artifact_manifest: tuple[dict[str, Any], ...] | None = None
    artifacts_frozen_at: float | None = None
    version: int = 3


class WorkspaceStore:
    def get_canonical_binding(
        self, user_id: str, space_id: str
    ) -> WorkspaceBinding | None:
        """Read only an authenticated account's primary record; no legacy lookup."""
        if not user_id.isdecimal() or sanitize_identity(space_id) != space_id:
            return None
        path = self._space_path("", space_id, user_id)
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            binding = WorkspaceBinding(**data)
        except (OSError, ValueError, TypeError):
            return None
        return (
            binding
            if binding.space_id == space_id and binding.version == 2
            else None
        )

    def desktop_bindings_for_folder(
        self, folder: Path
    ) -> list[tuple[str, WorkspaceBinding, bool]]:
        """Find matching account bindings, including stale directory identities."""
        fingerprint = _folder_fingerprint(folder)
        directory = workspace_state_root("")
        matches = []
        complete = True
        # An unreadable account or binding cannot establish that a grant
        # is unique. Avoid glob(), which can silently ignore IO errors.
        try:
            for account in directory.iterdir():
                owner = account.name.removeprefix("user_")
                if (
                    not account.name.startswith("user_")
                    or not owner.isdecimal()
                ):
                    continue
                spaces = account / "spaces"
                if account.is_symlink() or spaces.is_symlink():
                    complete = False
                    continue
                try:
                    paths = list(spaces.iterdir())
                except FileNotFoundError:
                    continue
                for path in paths:
                    if path.suffix != ".json":
                        continue
                    if path.is_symlink():
                        complete = False
                        continue
                    binding = self.get_canonical_binding(owner, path.stem)
                    if binding is None or not isinstance(
                        binding.workspace_root, str
                    ):
                        complete = False
                        continue
                    if not _same_workspace_path(
                        binding.workspace_root, str(folder)
                    ):
                        continue
                    matches.append((owner, binding))
        except (OSError, ValueError):
            complete = False

        def verified(binding: WorkspaceBinding) -> bool:
            original = binding.root_fingerprint
            return (
                complete
                and not directory.is_symlink()
                and isinstance(original, dict)
                and bool(fingerprint["inode"])
                and all(
                    fingerprint[key] == original.get(key)
                    for key in ("kind", "path", "device", "inode")
                )
            )

        return [
            (owner, binding, verified(binding)) for owner, binding in matches
        ]

    def _state_roots(
        self, email: str, user_id: str | int | None = None
    ) -> tuple[Path, ...]:
        primary = workspace_state_root(email, user_id)
        legacy = workspace_state_root(email)
        if user_id is not None and primary != legacy:
            return (primary, legacy)
        return (primary,)

    def _space_path(
        self, email: str, space_id: str, user_id: str | int | None = None
    ) -> Path:
        return (
            self._state_roots(email, user_id)[0]
            / "spaces"
            / f"{space_id}.json"
        )

    def _space_paths(
        self, email: str, space_id: str, user_id: str | int | None = None
    ) -> tuple[Path, ...]:
        return tuple(
            root / "spaces" / f"{space_id}.json"
            for root in self._state_roots(email, user_id)
        )

    def _task_path(
        self, email: str, task_id: str, user_id: str | int | None = None
    ) -> Path:
        return (
            self._state_roots(email, user_id)[0] / "tasks" / f"{task_id}.json"
        )

    def _task_paths(
        self, email: str, task_id: str, user_id: str | int | None = None
    ) -> tuple[Path, ...]:
        return tuple(
            root / "tasks" / f"{task_id}.json"
            for root in self._state_roots(email, user_id)
        )

    def get_binding(
        self, email: str, space_id: str, user_id: str | int | None = None
    ) -> WorkspaceBinding | None:
        for path in self._space_paths(email, space_id, user_id):
            if not path.exists():
                continue
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
                if "space_id" not in data and "project_id" in data:
                    data["space_id"] = data.pop("project_id")
                return WorkspaceBinding(**data)
            except Exception:
                logger.warning("Failed to read workspace binding: %s", path)
        return None

    def save_binding(
        self,
        email: str,
        space_id: str,
        workspace_root: str,
        *,
        user_id: str | int | None = None,
        root_fingerprint: dict[str, Any] | None = None,
    ) -> WorkspaceBinding:
        now = datetime.now(UTC).isoformat()
        existing = self.get_binding(email, space_id, user_id)
        binding = WorkspaceBinding(
            space_id=space_id,
            workspace_root=workspace_root,
            source="space_local_brain",
            created_at=existing.created_at if existing else now,
            updated_at=now,
            root_fingerprint=root_fingerprint,
        )
        primary_path = self._space_path(email, space_id, user_id)
        self._atomic_write(primary_path, asdict(binding))
        for legacy_path in self._space_paths(email, space_id, user_id)[1:]:
            if legacy_path != primary_path and legacy_path.exists():
                legacy_path.unlink()
        return binding

    def _promote_binding_to_user_path(
        self,
        email: str,
        user_id: str | int | None,
        binding: WorkspaceBinding,
    ) -> None:
        if user_id is None:
            return
        primary_path = self._space_path(email, binding.space_id, user_id)
        self._atomic_write(primary_path, asdict(binding))
        for legacy_path in self._space_paths(email, binding.space_id, user_id)[
            1:
        ]:
            if legacy_path != primary_path and legacy_path.exists():
                legacy_path.unlink()

    def delete_binding(
        self, email: str, space_id: str, user_id: str | int | None = None
    ) -> None:
        for path in self._space_paths(email, space_id, user_id):
            if path.exists():
                path.unlink()

    def reconcile_bindings(
        self,
        email: str,
        active_space_ids: set[str],
        user_id: str | int | None = None,
    ) -> list[WorkspaceBinding]:
        if not active_space_ids:
            logger.warning(
                "Skipping workspace binding reconciliation with no active Space ids",
                extra={"email": email},
            )
            return []

        removed: list[WorkspaceBinding] = []
        for binding in self.list_bindings(email, user_id):
            if binding.space_id in active_space_ids:
                self._promote_binding_to_user_path(email, user_id, binding)
                continue
            self.delete_binding(email, binding.space_id, user_id)
            removed.append(binding)
        return removed

    def list_bindings(
        self, email: str, user_id: str | int | None = None
    ) -> list[WorkspaceBinding]:
        bindings_by_space: dict[str, WorkspaceBinding] = {}
        for root in self._state_roots(email, user_id):
            spaces_dir = root / "spaces"
            if not spaces_dir.exists():
                continue
            for path in spaces_dir.glob("*.json"):
                try:
                    data = json.loads(path.read_text(encoding="utf-8"))
                    if "space_id" not in data and "project_id" in data:
                        data["space_id"] = data.pop("project_id")
                    binding = WorkspaceBinding(**data)
                    bindings_by_space.setdefault(binding.space_id, binding)
                except Exception:
                    logger.warning(
                        "Failed to read workspace binding: %s", path
                    )
        return list(bindings_by_space.values())

    @staticmethod
    def _read_snapshot(path: Path) -> TaskSnapshot | None:
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if "space_id" not in data:
                data["space_id"] = data.get("project_id", "")
            data.setdefault("user_id", None)
            data.setdefault("workdir_mode", None)
            data.setdefault("base_snapshot_id", None)
            manifest = data.setdefault("artifact_manifest", None)
            if manifest is not None:
                data["artifact_manifest"] = tuple(manifest)
            data.setdefault("artifacts_frozen_at", None)
            return TaskSnapshot(**data)
        except Exception:
            logger.warning("Failed to read task snapshot: %s", path)
        return None

    def get_snapshot(
        self, email: str, task_id: str, user_id: str | int | None = None
    ) -> TaskSnapshot | None:
        for path in self._task_paths(email, task_id, user_id):
            if not path.exists():
                continue
            snapshot = self._read_snapshot(path)
            if snapshot is not None:
                return snapshot
        return None

    def find_snapshot(self, task_id: str) -> tuple[str, TaskSnapshot] | None:
        """Resolve an immutable Run snapshot without mutable TaskLock state.

        Startup reconciliation has no active RunContext and must still be able
        to finalize the Run that owned a workspace. Task ids are generated
        identifiers, so reject path-shaped input before performing the bounded
        one-level owner lookup under ``~/.eigent/workspaces``.
        """

        if (
            not task_id
            or Path(task_id).name != task_id
            or task_id in {".", ".."}
        ):
            return None
        workspaces_root = workspace_state_root("_snapshot_lookup_").parent
        if not workspaces_root.exists():
            return None

        matches: list[tuple[str, TaskSnapshot]] = []
        try:
            owner_roots = list(workspaces_root.iterdir())
        except OSError:
            logger.warning("Failed to enumerate workspace snapshot owners")
            return None
        for owner_root in owner_roots:
            if not owner_root.is_dir():
                continue
            path = owner_root / "tasks" / f"{task_id}.json"
            if not path.is_file():
                continue
            snapshot = self._read_snapshot(path)
            if snapshot is not None and snapshot.task_id == task_id:
                matches.append((owner_root.name, snapshot))

        if not matches:
            return None
        if len(matches) == 1:
            return matches[0]

        # A user-id snapshot can coexist briefly with its legacy email-keyed
        # copy during migration. Prefer the canonical user owner only when all
        # copies describe the same immutable workspace; conflicting copies are
        # never guessed between.
        identity = {
            (
                item.project_id,
                item.space_id,
                item.user_id,
                item.working_directory,
                item.task_output_root,
            )
            for _, item in matches
        }
        if len(identity) == 1:
            snapshot = matches[0][1]
            if snapshot.user_id is not None:
                canonical_owner = runtime_owner_key("", snapshot.user_id)
                for owner, item in matches:
                    if owner == canonical_owner:
                        return owner, item
            return matches[0]

        logger.error(
            "Ambiguous workspace snapshots for Run %s across owners %s",
            task_id,
            [owner for owner, _ in matches],
        )
        return None

    def save_snapshot(self, email: str, snapshot: TaskSnapshot) -> None:
        self._atomic_write(
            self._task_path(email, snapshot.task_id, snapshot.user_id),
            asdict(snapshot),
        )

    def freeze_artifact_manifest(
        self,
        email: str,
        snapshot: TaskSnapshot,
        artifacts: list[dict[str, Any]],
    ) -> TaskSnapshot:
        """Persist artifacts so later Runs cannot alter a terminal Run's index."""
        frozen = replace(
            snapshot,
            artifact_manifest=tuple(dict(item) for item in artifacts),
            artifacts_frozen_at=time.time(),
            version=max(snapshot.version, 3),
        )
        self.save_snapshot(email, frozen)
        return frozen

    def _atomic_write(self, path: Path, data: dict) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = path.with_suffix(path.suffix + ".tmp")
        tmp_path.write_text(
            json.dumps(data, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        tmp_path.replace(path)


class SpaceFolderNotUsableError(Exception):
    """A Task cannot start in its Space folder on this computer.

    ``code`` is the stable reason a client branches on; the message is the
    English fallback for clients that do not know the code.
    """

    _MESSAGES = {
        "space_folder_is_home": (
            "Eigent can't work directly in your home folder. Create a Space "
            "from a folder inside it, such as Documents."
        ),
        "space_folder_holds_app_data": (
            "Eigent can't work in a folder that holds its own app data. "
            "Create a Space from another folder, such as Documents."
        ),
        "space_folder_missing": (
            "Eigent can't find this Space's folder on this computer. It may "
            "have been moved or deleted, or it may be on another computer."
        ),
    }

    def __init__(self, code: str) -> None:
        self.code = code
        super().__init__(self._MESSAGES.get(code, code))


class SpaceFolderMissingError(SpaceFolderNotUsableError, ValueError):
    """The Space's folder path does not lead to a folder on this computer."""

    def __init__(self) -> None:
        super().__init__("space_folder_missing")


@dataclass(frozen=True)
class FrozenTaskDirectories:
    working_directory: Path
    task_output_root: Path
    task_start_time: float
    binding_source: BindingSource
    workdir_mode: str | None
    base_snapshot_id: str | None
    snapshot: TaskSnapshot


class WorkspaceResolver:
    def __init__(self, store: WorkspaceStore | None = None) -> None:
        self.store = store or WorkspaceStore()

    def ensure_space_binding(
        self,
        email: str,
        space_id: str,
        root_path: str,
        user_id: str | int | None = None,
    ) -> WorkspaceBinding:
        local = _binding_enabled_for_current_environment()
        chosen = local or under_space_root(root_path)
        if not (chosen or space_folders_enabled(local)):
            raise ValueError(
                "Workspace folder binding is disabled in this deployment"
            )

        # A path from another computer must never resolve against this one: on
        # Windows "/Users/me/app" would mean "C:\\Users\\me\\app", and on a Mac
        # "C:\\app" would be a name inside the Brain's own working folder.
        candidate = Path(root_path).expanduser()
        if not candidate.is_absolute():
            raise SpaceFolderMissingError
        resolved = candidate.resolve()
        if not chosen and resolved not in {
            made.resolve()
            for made in made_space_roots(email, space_id, user_id)
        }:
            # On a server a person cannot point a Space at any other folder
            # they chose: apart from the folders the person who runs the
            # Brain offers, a Space uses the one made for it.
            raise ValueError(
                "Workspace folder binding is disabled in this deployment"
            )
        if not resolved.exists() or not resolved.is_dir():
            raise SpaceFolderMissingError

        existing = self.store.get_binding(email, space_id, user_id)
        if existing is not None:
            if _same_workspace_path(existing.workspace_root, str(resolved)):
                return existing
            raise ValueError("Space is already bound to a different folder")

        return self.store.save_binding(
            email,
            space_id,
            str(resolved),
            user_id=user_id,
            root_fingerprint=_folder_fingerprint(resolved),
        )

    def space_used_here(
        self,
        email: str,
        space_id: str,
        project_ids: Iterable[str] = (),
        user_id: str | int | None = None,
    ) -> bool:
        """Whether this computer holds a folder or Session files of the Space.

        An empty folder of a blank Space does not count: opening a Space that
        another computer uses was enough to create one.
        """
        if not space_id or sanitize_identity(space_id) != space_id:
            return False
        # Older versions keyed folders by email instead of the user id, and
        # the data folder can be ~/eigent or ~/.eigent.
        owners = [
            root / runtime_owner_key(email, owner_id)
            for root in {
                get_eigent_root(),
                get_path_resolver().app_data_root(),
            }
            for owner_id in {user_id, None}
        ]
        scratch_name = scratch_space_root(email, space_id, user_id).name
        scratch_roots = [owner / scratch_name for owner in owners]
        binding = self.store.get_binding(email, space_id, user_id)
        if binding is not None and not any(
            _same_workspace_path(binding.workspace_root, str(root))
            for root in scratch_roots
        ):
            return True

        session_folders = [
            f"project_{project_id}"
            for project_id in project_ids
            if project_id and sanitize_identity(project_id) == project_id
        ]
        return any(
            _holds_files(root, UNUSED_FOLDER_NAMES) for root in scratch_roots
        ) or any(
            _holds_files(owner / "spaces" / space_id / "projects")
            or any(_holds_files(owner / name) for name in session_folders)
            for owner in owners
        )

    def space_root(
        self,
        space_id: str,
        project_id: str,
        email: str,
        user_id: str | int | None = None,
    ) -> Path | None:
        binding = self.store.get_binding(email, space_id, user_id)
        if binding:
            bound_path = Path(binding.workspace_root).expanduser()
            if bound_path.is_dir():
                return bound_path

        legacy_project = project_root(email, project_id, user_id)
        if user_id is not None and not legacy_project.exists():
            legacy_project = project_root(email, project_id)
        if legacy_project.exists():
            return legacy_project
        return None

    def task_output_root(
        self,
        space_id: str,
        project_id: str,
        task_id: str,
        email: str,
        user_id: str | int | None = None,
    ) -> Path:
        snapshot = self.store.get_snapshot(email, task_id, user_id)
        if snapshot:
            return Path(snapshot.task_output_root).expanduser()

        old_project_task = project_task_root(
            email, project_id, task_id, user_id
        )
        if old_project_task.exists():
            return old_project_task
        if user_id is not None:
            legacy_project_task = project_task_root(email, project_id, task_id)
            if legacy_project_task.exists():
                return legacy_project_task

        old_legacy_task = legacy_task_root(email, task_id, user_id)
        if old_legacy_task.exists():
            return old_legacy_task
        if user_id is not None:
            legacy_email_task = legacy_task_root(email, task_id)
            if legacy_email_task.exists():
                return legacy_email_task

        binding = self.store.get_binding(email, space_id, user_id)
        if binding:
            bound_path = Path(binding.workspace_root).expanduser()
            if bound_path.is_dir():
                return run_output_root(
                    email, space_id, project_id, task_id, user_id
                )

        return old_project_task

    def log_root(
        self,
        project_id: str,
        task_id: str,
        email: str,
        user_id: str | int | None = None,
    ) -> Path:
        root = camel_log_root(email, project_id, task_id, user_id)
        if root.exists():
            return root
        if user_id is not None:
            legacy_project_root = camel_log_root(email, project_id, task_id)
            if legacy_project_root.exists():
                return legacy_project_root
        legacy = legacy_camel_log_root(email, task_id, user_id)
        if legacy.exists():
            return legacy
        if user_id is not None:
            legacy_email = legacy_camel_log_root(email, task_id)
            if legacy_email.exists():
                return legacy_email
        return root

    def freeze_task_directories(
        self, options: Chat, task_lock
    ) -> FrozenTaskDirectories:
        space_id = options.space_id or options.project_id
        task_lock.workdir_mode = options.workdir_mode
        if options.space_root_path:
            self.ensure_space_binding(
                options.email,
                space_id,
                options.space_root_path,
                user_id=options.user_id,
            )
        return self.freeze_task_directories_for(
            space_id=space_id,
            project_id=options.project_id,
            task_id=options.task_id,
            email=options.email,
            task_lock=task_lock,
            fallback_task_root=options.file_save_path(),
            user_id=options.user_id,
        )

    def freeze_task_directories_for(
        self,
        space_id: str,
        project_id: str,
        task_id: str,
        email: str,
        task_lock,
        fallback_task_root: str | Path | None = None,
        user_id: str | int | None = None,
    ) -> FrozenTaskDirectories:
        binding = self.store.get_binding(email, space_id, user_id)
        space_folder: Path | None = None
        if binding and Path(binding.workspace_root).expanduser().is_dir():
            source_root = Path(binding.workspace_root).expanduser().resolve()
            space_folder = source_root
            task_output = run_output_root(
                email, space_id, project_id, task_id, user_id
            )
            workdir_mode = (
                getattr(task_lock, "workdir_mode", None) or "direct-write"
            )
            if workdir_mode == "artifact-only":
                working_directory = task_output
                base_snapshot_id = None
            elif workdir_mode == "direct-write":
                working_directory = source_root
                base_snapshot_id = None
            else:
                working_directory = project_workdir_root(
                    email,
                    space_id,
                    project_id,
                    user_id,
                )
                base_snapshot_id = _copy_space_baseline(
                    source_root, working_directory
                )
            binding_source: BindingSource = "space_local_brain"
        elif fallback_task_root is not None:
            working_directory = Path(fallback_task_root).expanduser()
            task_output = working_directory
            binding_source = "default"
            workdir_mode = getattr(task_lock, "workdir_mode", None)
            base_snapshot_id = None
        else:
            working_directory = project_task_root(
                email, project_id, task_id, user_id
            )
            task_output = working_directory
            binding_source = "default"
            workdir_mode = getattr(task_lock, "workdir_mode", None)
            base_snapshot_id = None

        # Refuse before anything is created, so the Task never gets as far as
        # building agents whose runtime storage would overlap this folder.
        conflict = space_folder_conflict(working_directory, email, user_id)
        if conflict is not None:
            raise SpaceFolderNotUsableError(conflict)

        # The storage provider makes the folders ready and answers with the
        # folders to work in. Local storage returns them as they are.
        provider = get_storage_provider()
        requested = session_folders(
            email=email,
            user_id=user_id,
            space_id=space_id,
            project_id=project_id,
            task_id=task_id,
            working_directory=working_directory,
            task_output_root=task_output,
            space_root=space_folder,
        )
        opened = provider.open_session(requested)
        if opened.working_directory != working_directory:
            conflict = space_folder_conflict(
                opened.working_directory, email, user_id
            )
            if conflict is not None:
                provider.close_session(opened)
                raise SpaceFolderNotUsableError(conflict)
        working_directory = opened.working_directory
        task_output = opened.task_output_root

        working_directory.mkdir(parents=True, exist_ok=True)
        task_output.mkdir(parents=True, exist_ok=True)
        task_start_time = time.time()
        snapshot = TaskSnapshot(
            task_id=task_id,
            project_id=project_id,
            space_id=space_id,
            user_id=user_id,
            working_directory=str(working_directory),
            task_output_root=str(task_output),
            task_start_time=task_start_time,
            binding_source=binding_source,
            workdir_mode=workdir_mode,
            base_snapshot_id=base_snapshot_id,
            created_at=datetime.now(UTC).isoformat(),
        )

        task_lock.working_directory = str(working_directory)
        task_lock.task_output_root = str(task_output)
        task_lock.task_start_time = task_start_time
        task_lock.email = email
        task_lock.user_id = user_id
        task_lock.project_id = project_id
        task_lock.space_id = space_id
        task_lock.current_task_id = task_id
        task_lock.workdir_mode = workdir_mode
        task_lock.base_snapshot_id = base_snapshot_id

        return FrozenTaskDirectories(
            working_directory=working_directory,
            task_output_root=task_output,
            task_start_time=task_start_time,
            binding_source=binding_source,
            workdir_mode=workdir_mode,
            base_snapshot_id=base_snapshot_id,
            snapshot=snapshot,
        )

    def write_task_snapshot(self, email: str, snapshot: TaskSnapshot) -> None:
        self.store.save_snapshot(email, snapshot)

    def refresh_project_workdir(
        self,
        *,
        space_id: str,
        project_id: str,
        email: str,
        user_id: str | int | None = None,
    ) -> str:
        binding = self.store.get_binding(email, space_id, user_id)
        if binding is None:
            raise ValueError("Space is not bound in this Brain")
        source_root = Path(binding.workspace_root).expanduser().resolve()
        if not source_root.is_dir():
            raise ValueError("Bound Space root is not available")
        workdir = project_workdir_root(email, space_id, project_id, user_id)
        if workdir.exists():
            shutil.rmtree(workdir)
        return _copy_space_baseline(source_root, workdir)

    def owned_project_workdir(
        self,
        *,
        space_id: str,
        project_id: str,
        email: str,
        user_id: str | int | None = None,
    ) -> Path | None:
        """Return the Project's Eigent-created workdir copy, if one exists.

        The workdir is user-visible work, so callers that delete it rely on
        every check here: owner-scoped path without symlinks, the copy marker,
        and no overlap with any folder this owner has bound to a Space.
        """

        if (
            sanitize_identity(space_id) != space_id
            or sanitize_identity(project_id) != project_id
        ):
            raise ValueError("Invalid Project workdir identifier")
        workdir = project_workdir_root(email, space_id, project_id, user_id)
        if not workdir.exists() and not workdir.is_symlink():
            return None
        owner_root = workdir.parents[4]
        resolved = workdir.resolve()
        owned = owner_root.resolve() / workdir.relative_to(owner_root)
        if workdir.is_symlink() or not resolved.is_dir() or resolved != owned:
            raise ValueError("Project workdir is not an owned directory")
        marker = workdir / WORKDIR_MARKER
        marker_data = (
            None if marker.is_symlink() else _read_workdir_marker(workdir)
        )
        if not marker_data or not marker_data.get("base_snapshot_id"):
            raise ValueError("Project workdir has no Eigent workdir marker")
        for binding in self.store.list_bindings(email, user_id):
            root = Path(binding.workspace_root).expanduser().resolve()
            if (
                root == resolved
                or root in resolved.parents
                or resolved in root.parents
            ):
                raise ValueError("Project workdir overlaps a bound Space root")
        return workdir

    def delete_project_workdir(
        self,
        *,
        space_id: str,
        project_id: str,
        email: str,
        user_id: str | int | None = None,
    ) -> bool:
        workdir = self.owned_project_workdir(
            space_id=space_id,
            project_id=project_id,
            email=email,
            user_id=user_id,
        )
        if workdir is None:
            return False
        shutil.rmtree(workdir)
        return True


_resolver: WorkspaceResolver | None = None


def get_workspace_resolver() -> WorkspaceResolver:
    global _resolver
    if _resolver is None:
        _resolver = WorkspaceResolver()
    return _resolver
