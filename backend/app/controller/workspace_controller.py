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

import asyncio
import logging
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app.auth import require_local_control_if_configured
from app.model.enums import Status
from app.router_layer.hands_resolver import get_environment_hands
from app.run_journal import (
    RUN_ACTIVE_STATES,
    configured_run_journal_path,
    get_default_run_journal,
)
from app.service.task import get_task_lock_if_exists
from app.utils.space_overlay_client import overlay_sync_failure_count
from app.utils.workspace_paths import (
    scratch_space_root as _scratch_space_root,
)
from app.utils.workspace_resolver import (
    _same_workspace_path,
    get_workspace_resolver,
    space_folders_enabled,
    under_space_root,
)
from app.workspace_git import (
    ContentRepositoryError,
    ContentRepositoryService,
    GitBackendError,
    NestedRepositoryError,
)

router = APIRouter(dependencies=[Depends(require_local_control_if_configured)])
logger = logging.getLogger("workspace_controller")


class WorkspaceBindRequest(BaseModel):
    space_id: str | None = None
    project_id: str | None = None
    email: str
    user_id: str | int | None = None
    path: str


class WorkspaceReconcileRequest(BaseModel):
    email: str
    user_id: str | int | None = None
    active_space_ids: list[str]


class LocalSpaceQuery(BaseModel):
    space_id: str
    project_ids: list[str] = Field(default_factory=list, max_length=500)


class LocalSpacesRequest(BaseModel):
    email: str
    user_id: str | int | None = None
    spaces: list[LocalSpaceQuery] = Field(max_length=500)


class WorkspaceScratchRequest(BaseModel):
    space_id: str
    email: str
    user_id: str | int | None = None


class WorkspaceProjectRefreshRequest(BaseModel):
    email: str
    user_id: str | int | None = None
    force: bool = False
    server_refresh_confirmed: bool = False


def _manifest_from_request(request: Request) -> dict[str, Any]:
    hands = getattr(request.state, "hands", None) or get_environment_hands()
    get_manifest = getattr(hands, "get_capability_manifest", None)
    if get_manifest is None:
        return {}
    try:
        manifest = get_manifest()
    except Exception:
        logger.warning(
            "Failed to read hands capability manifest", exc_info=True
        )
        return {}
    return manifest if isinstance(manifest, dict) else {}


def _binding_enabled(manifest: dict[str, Any]) -> bool:
    """Whether a person may choose a folder of their own for a Space."""
    return manifest.get("deployment") == "local"


def _space_folders_enabled(manifest: dict[str, Any]) -> bool:
    """Whether a Space keeps the folder Eigent makes for it."""
    return space_folders_enabled(_binding_enabled(manifest))


def _project_has_active_run(project_id: str) -> bool:
    task_lock = get_task_lock_if_exists(project_id)
    if task_lock is not None and (
        task_lock.status != Status.done
        or any(not task.done() for task in task_lock.background_tasks)
    ):
        return True
    return bool(
        get_default_run_journal().list_runs(
            project_id=project_id,
            statuses=tuple(RUN_ACTIVE_STATES),
            limit=1,
        )
    )


def _capability_payload(manifest: dict[str, Any]) -> dict[str, Any]:
    binding_enabled = _binding_enabled(manifest)
    return {
        **manifest,
        "binding_enabled": binding_enabled,
        "space_folders": _space_folders_enabled(manifest),
        "binding_owner": "space",
        "label": "Local Brain" if binding_enabled else "Cloud workspace",
        "binding_persistence": "brain_local" if binding_enabled else "none",
    }


def _status_for_reason(reason: str | None) -> int:
    if reason in {
        "filesystem_capability_denied",
        "home_root_forbidden",
        "home_resolve_failed",
        "workspace_scope_denied",
        "filesystem_root_forbidden",
        "system_path_forbidden",
        "other_user_home_forbidden",
        "sensitive_path_forbidden",
        "app_data_path_forbidden",
    }:
        return 403
    if reason and reason.startswith("sensitive_path:"):
        return 403
    return 400


def _validate_bind_path(request: Request, path: str) -> Path:
    hands = getattr(request.state, "hands", None) or get_environment_hands()
    validator = getattr(hands, "validate_workspace_binding_path", None)
    if validator is not None:
        ok, reason = validator(path)
        if not ok:
            raise HTTPException(
                status_code=_status_for_reason(reason),
                detail={
                    "code": "invalid_workspace_path",
                    "reason": reason or "path_not_allowed",
                },
            )
    else:
        can_access = getattr(hands, "can_access_filesystem", None)
        if can_access is None or not can_access(path):
            raise HTTPException(
                status_code=403,
                detail={
                    "code": "invalid_workspace_path",
                    "reason": "filesystem_capability_denied",
                },
            )
        candidate = Path(path).expanduser()
        if not candidate.exists() or not candidate.is_dir():
            raise HTTPException(
                status_code=400,
                detail={
                    "code": "invalid_workspace_path",
                    "reason": "path_not_directory",
                },
            )
    try:
        return Path(path).expanduser().resolve()
    except (OSError, RuntimeError) as exc:
        raise HTTPException(
            status_code=400,
            detail={
                "code": "invalid_workspace_path",
                "reason": "path_resolve_failed",
            },
        ) from exc


def _effective_space_id(payload: WorkspaceBindRequest) -> str:
    space_id = payload.space_id or payload.project_id
    if not space_id:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "space_id_required",
                "message": "space_id is required for workspace binding.",
            },
        )
    if not payload.space_id and payload.project_id:
        logger.warning(
            "Workspace bind received project_id without space_id; treating it as a legacy Space binding key",
            extra={"project_id": payload.project_id},
        )
    return space_id


def _content_repository_service() -> ContentRepositoryService:
    return ContentRepositoryService(
        get_default_run_journal(),
        state_root=configured_run_journal_path().parent / "workspace-git",
    )


def _default_version_history(
    *,
    space_id: str,
    workspace_root: Path,
    eigent_owned_space: bool,
) -> dict[str, Any]:
    """Enable the default Content Repository for a newly bound Space.

    Bootstrap is deliberately idempotent. A repository rooted at the selected
    folder is adopted without changing its branch, remotes, or configuration;
    a plain folder is initialized on ``main`` with an empty root commit and
    without staging existing files. A user-selected subfolder can be bound
    without Git history when its repository belongs to a parent folder.
    """

    try:
        service = _content_repository_service()
        existing = service.journal.get_space_git_repository(space_id=space_id)
        if existing is not None:
            if (
                Path(existing.root_path).expanduser().resolve()
                != workspace_root
            ):
                raise ContentRepositoryError(
                    "Version history is bound to a different Space root"
                )
            # Older Eigent scratch Spaces could persist a repository binding
            # while leaving the visible ``main`` branch unborn.  They then
            # used a private anchor as the Run baseline, so files written to
            # the visible checkout could never appear in that Run's Git diff.
            # Heal only Eigent-owned repositories; an unborn repository that
            # the user selected explicitly must remain untouched.
            if (
                existing.ownership == "eigent_owned"
                and service.git.current_head(workspace_root) is None
            ):
                result = service.bootstrap(
                    space_id=space_id,
                    space_root=workspace_root,
                    allow_init=True,
                    eigent_owned_space=True,
                )
                return {
                    "enabled": True,
                    "repository_id": result.repository.repository_id,
                    "initialized": False,
                    "ownership": result.repository.ownership,
                    "state": result.repository.state,
                }
            status = service.status(existing.repository_id)
            return {
                "enabled": True,
                "repository_id": status.repository.repository_id,
                "initialized": False,
                "ownership": status.repository.ownership,
                "state": status.repository.state,
            }
        result = service.bootstrap(
            space_id=space_id,
            space_root=workspace_root,
            allow_init=True,
            eigent_owned_space=eigent_owned_space,
        )
    except NestedRepositoryError as exc:
        if not eigent_owned_space:
            return {
                "enabled": False,
                "reason": "nested_repository_requires_binding",
            }
        raise HTTPException(
            status_code=409,
            detail={
                "code": "nested_repository_requires_binding",
                "message": (
                    "The selected folder is inside another Git repository. "
                    "Select that repository root to reuse its history."
                ),
            },
        ) from exc
    except (ContentRepositoryError, GitBackendError, ValueError) as exc:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "workspace_version_history_init_failed",
                "message": str(exc),
            },
        ) from exc
    return {
        "enabled": True,
        "repository_id": result.repository.repository_id,
        "initialized": result.initialized,
        "ownership": result.repository.ownership,
        "state": result.repository.state,
    }


@router.get("/workspace/capabilities")
async def workspace_capabilities(request: Request) -> dict[str, Any]:
    return _capability_payload(_manifest_from_request(request))


@router.get("/workspace/diagnostics")
async def workspace_diagnostics() -> dict[str, Any]:
    return {
        "overlay_sync_failures": overlay_sync_failure_count(),
    }


@router.get("/workspace/current")
async def workspace_current(
    space_id: str = Query(..., description="Space ID"),
    email: str = Query(..., description="User email"),
    user_id: str | None = Query(None, description="Canonical user ID"),
) -> dict[str, Any]:
    # TODO(brain-auth): Phase B should derive canonical user_id from
    # request.state.brain_auth and treat this email only as a legacy/display key.
    resolver = get_workspace_resolver()
    binding = resolver.store.get_binding(email, space_id, user_id)
    binding_active = (
        binding is not None
        and Path(binding.workspace_root).expanduser().is_dir()
    )
    return {
        "space_id": space_id,
        "email": email,
        "user_id": user_id,
        "bound": binding_active,
        "workspace_root": None if binding is None else binding.workspace_root,
        "binding": None if binding is None else binding.__dict__.copy(),
    }


@router.post("/workspace/scratch")
async def workspace_scratch(
    payload: WorkspaceScratchRequest, request: Request
) -> dict[str, Any]:
    # Creates a Brain-owned local folder for a blank Space. This keeps
    # frontend/backend separation intact: renderers ask Brain for a workspace
    # root instead of relying on Electron-only filesystem IPC.
    manifest = _manifest_from_request(request)
    if not _space_folders_enabled(manifest):
        raise HTTPException(
            status_code=412,
            detail={
                "code": "workspace_binding_disabled",
                "capabilities": _capability_payload(manifest),
            },
        )

    resolver = get_workspace_resolver()
    existing = resolver.store.get_binding(
        payload.email, payload.space_id, payload.user_id
    )
    if existing is not None:
        existing_path = Path(existing.workspace_root).expanduser()
        existing_path.mkdir(parents=True, exist_ok=True)
        version_history = _default_version_history(
            space_id=payload.space_id,
            workspace_root=existing_path.resolve(),
            eigent_owned_space=True,
        )
        return {
            "space_id": payload.space_id,
            "email": payload.email,
            "user_id": payload.user_id,
            "bound": existing_path.is_dir(),
            "workspace_root": existing.workspace_root,
            "binding": existing.__dict__.copy(),
            "version_history": version_history,
        }

    root = _scratch_space_root(
        payload.email, payload.space_id, payload.user_id
    ).resolve()
    root.mkdir(parents=True, exist_ok=True)
    binding = resolver.ensure_space_binding(
        payload.email,
        payload.space_id,
        str(root),
        user_id=payload.user_id,
    )
    try:
        version_history = _default_version_history(
            space_id=payload.space_id,
            workspace_root=root,
            eigent_owned_space=True,
        )
    except Exception:
        resolver.store.delete_binding(
            payload.email,
            payload.space_id,
            payload.user_id,
        )
        raise
    return {
        "space_id": payload.space_id,
        "email": payload.email,
        "user_id": payload.user_id,
        "bound": True,
        "workspace_root": binding.workspace_root,
        "binding": binding.__dict__.copy(),
        "version_history": version_history,
    }


@router.post("/workspace/bind")
async def workspace_bind(
    payload: WorkspaceBindRequest, request: Request
) -> dict[str, Any]:
    # TODO(brain-auth): Phase B must cross-check payload.email against
    # request.state.brain_auth.user_id before writing any binding mirror.
    manifest = _manifest_from_request(request)
    if not (_binding_enabled(manifest) or under_space_root(payload.path)):
        raise HTTPException(
            status_code=412,
            detail={
                "code": "workspace_binding_disabled",
                "capabilities": _capability_payload(manifest),
            },
        )

    space_id = _effective_space_id(payload)
    resolver = get_workspace_resolver()
    existing = resolver.store.get_binding(
        payload.email, space_id, payload.user_id
    )
    if existing is not None:
        if _same_workspace_path(existing.workspace_root, payload.path):
            existing_root = (
                Path(existing.workspace_root).expanduser().resolve()
            )
            version_history = _default_version_history(
                space_id=space_id,
                workspace_root=existing_root,
                eigent_owned_space=False,
            )
            return {
                "space_id": space_id,
                "email": payload.email,
                "user_id": payload.user_id,
                "bound": Path(existing.workspace_root).expanduser().is_dir(),
                "workspace_root": existing.workspace_root,
                "binding": existing.__dict__.copy(),
                "version_history": version_history,
            }
        raise HTTPException(
            status_code=409,
            detail={
                "code": "workspace_already_bound",
                "message": (
                    "This Space already has a workspace folder. "
                    "Create a new Space to select another folder."
                ),
            },
        )

    resolved = _validate_bind_path(request, payload.path)

    conflict = next(
        (
            b
            for b in resolver.store.list_bindings(
                payload.email, payload.user_id
            )
            if b.space_id != space_id
            and _same_workspace_path(b.workspace_root, str(resolved))
        ),
        None,
    )
    if conflict is not None:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "folder_already_bound_to_other_space",
                "other_space_id": conflict.space_id,
                "workspace_root": conflict.workspace_root,
                "message": (
                    "This folder is already used by another Space. "
                    "Open that Space to continue, or pick a different folder."
                ),
            },
        )

    binding = resolver.ensure_space_binding(
        payload.email,
        space_id,
        str(resolved),
        user_id=payload.user_id,
    )
    try:
        version_history = _default_version_history(
            space_id=space_id,
            workspace_root=resolved,
            eigent_owned_space=False,
        )
    except Exception:
        resolver.store.delete_binding(payload.email, space_id, payload.user_id)
        raise
    return {
        "space_id": space_id,
        "email": payload.email,
        "user_id": payload.user_id,
        "bound": True,
        "workspace_root": binding.workspace_root,
        "binding": binding.__dict__.copy(),
        "version_history": version_history,
    }


@router.delete("/workspace/{space_id}")
async def workspace_unbind(
    space_id: str,
    email: str = Query(..., description="User email"),
    user_id: str | None = Query(None, description="Canonical user ID"),
) -> dict[str, Any]:
    # TODO(brain-auth): Phase B must derive the binding owner from
    # request.state.brain_auth.user_id instead of trusting the email query.
    resolver = get_workspace_resolver()
    resolver.store.delete_binding(email, space_id, user_id)
    return {
        "space_id": space_id,
        "email": email,
        "user_id": user_id,
        "bound": False,
        "workspace_root": None,
        "binding": None,
    }


@router.post("/workspace/reconcile")
async def workspace_reconcile(
    payload: WorkspaceReconcileRequest,
) -> dict[str, Any]:
    # TODO(brain-auth): Phase B should enforce auth-context ownership here
    # first; reconcile is destructive and must not trust payload.email.
    resolver = get_workspace_resolver()
    removed = resolver.store.reconcile_bindings(
        payload.email,
        set(payload.active_space_ids),
        payload.user_id,
    )
    return {
        "email": payload.email,
        "user_id": payload.user_id,
        "active_space_ids": payload.active_space_ids,
        "removed_space_ids": [binding.space_id for binding in removed],
        "removed_count": len(removed),
    }


def _project_ran_here(project_id: str) -> bool:
    """Whether a Run of this Project started here, not restored from cloud."""
    if not project_id.strip():
        return False
    return any(
        run.origin == "local"
        for run in get_default_run_journal().list_runs(project_id=project_id)
    )


def _spaces_used_here(payload: LocalSpacesRequest) -> list[dict[str, Any]]:
    resolver = get_workspace_resolver()
    results: list[dict[str, Any]] = []
    for space in payload.spaces:
        try:
            used_here = resolver.space_used_here(
                payload.email,
                space.space_id,
                space.project_ids,
                user_id=payload.user_id,
            ) or any(_project_ran_here(pid) for pid in space.project_ids)
        except Exception:
            # No answer is safer than a wrong one: the client keeps treating
            # the Space as it did before.
            logger.warning(
                "Failed to check whether a Space was used on this computer",
                extra={"space_id": space.space_id},
                exc_info=True,
            )
            continue
        results.append({"space_id": space.space_id, "used_here": used_here})
    return results


@router.post("/workspace/local-spaces")
async def workspace_local_spaces(
    payload: LocalSpacesRequest, request: Request
) -> dict[str, Any]:
    """Tell which Spaces already have a folder or Runs on this computer.

    A Space record has no computer of its own until a desktop app claims it,
    and the server lists every Space on every computer. The desktop app asks
    this before it claims an older Space. Read only.
    """
    if not _binding_enabled(_manifest_from_request(request)):
        return {"spaces": []}
    return {"spaces": await asyncio.to_thread(_spaces_used_here, payload)}


@router.post("/workspace/{space_id}/projects/{project_id}/refresh")
async def workspace_project_refresh(
    space_id: str,
    project_id: str,
    payload: WorkspaceProjectRefreshRequest,
) -> dict[str, Any]:
    # TODO(brain-auth): Phase B must derive the binding owner from
    # request.state.brain_auth.user_id instead of trusting payload.email.
    # TODO(cloud-brain): replace the client-provided boolean with a short-lived
    # server-signed refresh token that Brain verifies before deleting workdirs.
    if not payload.server_refresh_confirmed:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "server_refresh_precondition_required",
                "message": (
                    "Brain workdir refresh must be called only after the "
                    "control server has checked pending overlays."
                ),
            },
        )
    if _project_has_active_run(project_id):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "project_running",
                "message": "Project workdir cannot be refreshed while a run is active.",
            },
        )
    resolver = get_workspace_resolver()
    try:
        base_snapshot_id = resolver.refresh_project_workdir(
            space_id=space_id,
            project_id=project_id,
            email=payload.email,
            user_id=payload.user_id,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "workspace_refresh_failed",
                "message": str(exc),
            },
        ) from exc
    return {
        "space_id": space_id,
        "project_id": project_id,
        "base_snapshot_id": base_snapshot_id,
    }


@router.get("/workspace/{space_id}/projects/{project_id}/workdir")
async def workspace_project_workdir(
    space_id: str,
    project_id: str,
    email: str = Query(..., description="User email"),
    user_id: str | None = Query(None, description="Canonical user ID"),
) -> dict[str, Any]:
    # TODO(brain-auth): Phase B must derive the owner from
    # request.state.brain_auth.user_id instead of trusting the email query.
    try:
        workdir = get_workspace_resolver().owned_project_workdir(
            space_id=space_id,
            project_id=project_id,
            email=email,
            user_id=user_id,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=409,
            detail={"code": "workspace_workdir_unsafe", "message": str(exc)},
        ) from exc
    return {
        "space_id": space_id,
        "project_id": project_id,
        "exists": workdir is not None,
    }


@router.delete("/workspace/{space_id}/projects/{project_id}/workdir")
async def workspace_project_workdir_delete(
    space_id: str,
    project_id: str,
    email: str = Query(..., description="User email"),
    user_id: str | None = Query(None, description="Canonical user ID"),
) -> dict[str, Any]:
    # TODO(brain-auth): Phase B must derive the owner from
    # request.state.brain_auth.user_id instead of trusting the email query.
    if _project_has_active_run(project_id):
        raise HTTPException(
            status_code=409,
            detail={
                "code": "project_running",
                "message": "Project workdir cannot be deleted while a run is active.",
            },
        )
    try:
        deleted = get_workspace_resolver().delete_project_workdir(
            space_id=space_id,
            project_id=project_id,
            email=email,
            user_id=user_id,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=409,
            detail={"code": "workspace_workdir_unsafe", "message": str(exc)},
        ) from exc
    return {
        "space_id": space_id,
        "project_id": project_id,
        "deleted": deleted,
    }


@router.delete("/projects/{project_id}/runtime")
async def project_runtime_delete(
    project_id: str,
    email: str = Query(...),
    user_id: str | None = Query(None),
) -> dict[str, Any]:
    # TODO(brain-auth): Phase B must derive the owner from
    # request.state.brain_auth.user_id instead of trusting the email query.
    if _project_has_active_run(project_id):
        raise HTTPException(
            status_code=409, detail={"code": "project_running"}
        )
    try:
        from app.utils.runtime_environment_cleanup import (
            delete_project_runtime,
        )

        lock = get_task_lock_if_exists(project_id)
        if lock is not None:
            await lock.cleanup()
        deleted = await asyncio.to_thread(
            delete_project_runtime, email, user_id, project_id
        )
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(
            status_code=409,
            detail={"code": "runtime_cleanup_unsafe", "message": str(exc)},
        ) from exc
    return {"project_id": project_id, "deleted": deleted}
