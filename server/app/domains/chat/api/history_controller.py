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

"""Chat History controller. Uses ChatService for grouping."""

from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from fastapi_pagination import Page
from fastapi_pagination.ext.sqlmodel import paginate
from loguru import logger
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, case, delete, desc, func, select
from fastapi_babel import _

from app.core.database import session
from app.domains.space.service import SpaceService
from app.model.chat.chat_history import ChatHistory, ChatHistoryIn, ChatHistoryOut, ChatHistoryUpdate, ChatStatus
from app.model.project import Project
from app.model.chat.chat_history_grouped import GroupedHistoryResponse, ProjectGroup
from app.model.trigger.trigger import Trigger
from app.model.trigger.trigger_execution import TriggerExecution
from app.model.user.key import Key
from app.shared.auth import auth_must
from app.shared.auth.user_auth import V1UserAuth
from app.domains.chat.service.chat_service import ChatService

router = APIRouter(prefix="/chat", tags=["Chat History"])


def _sync_project_display_name(
    db_session: Session,
    *,
    user_id: int | str,
    project_id: str | None,
    project_name: str | None,
    explicit_rename: bool = False,
) -> str | None:
    name = (project_name or "").strip()
    if not project_id or not name:
        return
    canonical_user_id = SpaceService.canonical_user_id(user_id)
    project = db_session.exec(
        select(Project).where(
            Project.id == project_id,
            Project.user_id == canonical_user_id,
        )
    ).first()
    if not project:
        return
    if explicit_rename:
        project.name = name[:255]
        project.metadata_json = {**(project.metadata_json or {}), "nameSource": "manual"}
        project.updated_at = datetime.now()
        db_session.add(project)
    else:
        SpaceService.initialize_project_name(project, name, db_session)
    return project.name


def _chat_status_value(value: object) -> int | None:
    if isinstance(value, ChatStatus):
        return value.value
    try:
        return int(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None


def _clamp_chat_history_string_fields(data: dict) -> None:
    for field_name in ("project_name", "summary"):
        value = data.get(field_name)
        if not isinstance(value, str):
            continue
        limit = getattr(getattr(ChatHistory, field_name).type, "length", None)
        if isinstance(limit, int) and limit > 0:
            data[field_name] = value[:limit]


def _drop_stale_ongoing_status(history: ChatHistory, update_data: dict) -> None:
    if (
        _chat_status_value(history.status) == ChatStatus.done.value
        and _chat_status_value(update_data.get("status")) == ChatStatus.ongoing.value
    ):
        update_data.pop("status", None)


@router.post("/history", name="save chat history", response_model=ChatHistoryOut)
def create_chat_history(data: ChatHistoryIn, db_session: Session = Depends(session), auth: V1UserAuth = Depends(auth_must)):
    data.user_id = auth.id
    data.project_id = data.project_id or data.task_id
    data.run_id = data.run_id or data.task_id
    data.space_id = data.space_id or SpaceService.legacy_space_id(auth.id)
    project_display_name = (data.project_name or data.question or "").strip()
    try:
        project = SpaceService.ensure_project(
            auth.id,
            data.project_id,
            data.space_id,
            project_display_name,
            db_session,
            mode=data.mode,
            workdir_mode=data.workdir_mode,
            metadata={"createdFrom": "chat_history"},
            commit=False,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    history_data = data.model_dump(exclude={"workdir_mode", "mode"})
    history_data["project_name"] = project.name
    _clamp_chat_history_string_fields(history_data)
    chat_history = ChatHistory(**history_data)
    db_session.add(chat_history)
    try:
        db_session.commit()
    except IntegrityError as exc:
        db_session.rollback()
        raise HTTPException(status_code=409, detail="Chat history already exists") from exc
    db_session.refresh(chat_history)
    return chat_history


@router.get("/histories", name="get chat history")
def list_chat_history(db_session: Session = Depends(session), auth: V1UserAuth = Depends(auth_must)) -> Page[ChatHistoryOut]:
    stmt = (
        select(ChatHistory)
        .where(ChatHistory.user_id == auth.id)
        .order_by(
            desc(case((ChatHistory.created_at.is_(None), 0), else_=1)),
            desc(ChatHistory.created_at),
            desc(ChatHistory.id),
        )
    )
    return paginate(db_session, stmt)


@router.get("/histories/grouped", name="get grouped chat history")
def list_grouped_chat_history(
    include_tasks: Optional[bool] = Query(True, description="Whether to include individual tasks in groups"),
    space_id: Optional[str] = Query(None, description="Optional Space ID filter"),
    db_session: Session = Depends(session),
    auth: V1UserAuth = Depends(auth_must),
) -> GroupedHistoryResponse:
    return ChatService.get_grouped_histories(auth.id, include_tasks, db_session, space_id)


@router.get("/histories/grouped/{project_id}", name="get single grouped project")
def get_grouped_project(
    project_id: str,
    include_tasks: Optional[bool] = Query(True, description="Whether to include individual tasks in the project"),
    db_session: Session = Depends(session),
    auth: V1UserAuth = Depends(auth_must),
) -> ProjectGroup:
    result = ChatService.get_grouped_project(auth.id, project_id, include_tasks, db_session)
    if result is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return result


@router.delete("/history/{history_id}", name="delete chat history")
def delete_chat_history(history_id: int, db_session: Session = Depends(session), auth: V1UserAuth = Depends(auth_must)):
    history = db_session.exec(select(ChatHistory).where(ChatHistory.id == history_id)).first()
    if not history:
        raise HTTPException(status_code=404, detail="Chat History not found")
    if history.user_id != auth.id:
        raise HTTPException(status_code=403, detail="You are not allowed to delete this chat history")

    project_id = history.project_id if history.project_id else history.task_id

    sibling_count = (
        db_session.exec(
            select(func.count(ChatHistory.id)).where(
                ChatHistory.id != history_id,
                ChatHistory.project_id == project_id if history.project_id else ChatHistory.task_id == project_id,
            )
        ).first()
        or 0
    )

    db_session.delete(history)

    if sibling_count == 0:
        triggers = db_session.exec(select(Trigger).where(Trigger.project_id == project_id)).all()
        for trigger in triggers:
            db_session.exec(delete(TriggerExecution).where(TriggerExecution.trigger_id == trigger.id))
            db_session.delete(trigger)
        logger.info(
            "Deleted triggers for removed project", extra={"project_id": project_id, "trigger_count": len(triggers)}
        )

    db_session.commit()
    return Response(status_code=204)


@router.put("/history/{history_id}", name="update chat history", response_model=ChatHistoryOut)
async def update_chat_history(
    history_id: int, data: ChatHistoryUpdate, db_session: Session = Depends(session), auth: V1UserAuth = Depends(auth_must)
):
    history = db_session.exec(select(ChatHistory).where(ChatHistory.id == history_id)).first()
    if not history:
        raise HTTPException(status_code=404, detail="Chat History not found")
    if history.user_id != auth.id:
        raise HTTPException(status_code=403, detail="You are not allowed to update this chat history")

    update_data = data.model_dump(exclude_unset=True)
    # Chat history text fields are length-bounded; clamp defensively so an
    # over-long value from any client cannot roll back the whole update.
    _clamp_chat_history_string_fields(update_data)
    _drop_stale_ongoing_status(history, update_data)
    if "project_name" in update_data:
        stable_name = _sync_project_display_name(
            db_session,
            user_id=auth.id,
            project_id=history.project_id or history.task_id,
            project_name=update_data["project_name"],
        )
        if stable_name:
            update_data["project_name"] = stable_name
    # Project names can exceed the history column limit. Bound the history
    # projection after substituting the stable name, without changing Project.
    _clamp_chat_history_string_fields(update_data)
    history.update_fields(update_data)
    history.save(db_session)

    db_session.refresh(history)
    return history


@router.put("/project/{project_id}/name", name="update project name")
def update_project_name(
    project_id: str, new_name: str, db_session: Session = Depends(session), auth: V1UserAuth = Depends(auth_must)
):
    user_id = auth.id
    stmt = select(ChatHistory).where(ChatHistory.project_id == project_id).where(ChatHistory.user_id == user_id)
    histories = db_session.exec(stmt).all()

    if not histories:
        raise HTTPException(status_code=404, detail="Project not found or access denied")

    try:
        for history in histories:
            history.project_name = new_name
            db_session.add(history)
        _sync_project_display_name(
            db_session,
            user_id=user_id,
            project_id=project_id,
            project_name=new_name,
            explicit_rename=True,
        )
        db_session.commit()
        return Response(status_code=200)
    except Exception as e:
        db_session.rollback()
        logger.error("Project name update failed", extra={"user_id": user_id, "project_id": project_id, "error": str(e)})
        raise HTTPException(status_code=500, detail="Internal server error")


def _automation_rename_conflict(code: str, current_name: str | None) -> HTTPException:
    return HTTPException(status_code=409, detail={"code": code, "name": current_name})


@router.put("/project/{project_id}/name/automation", name="rename automation session if unchanged")
def rename_automation_session(
    project_id: str,
    expected_name: str,
    new_name: str,
    trigger_id: int,
    db_session: Session = Depends(session),
    auth: V1UserAuth = Depends(auth_must),
):
    """Give an Automation's Session the Automation's name, if nothing renamed it since.

    Earlier app versions named these Sessions "Automation: <name>". A device
    that still has that name cached asks for the plain name here, and the
    Session changes only while every saved copy of its name is still
    `expected_name` (or already the Automation's name) and the Automation
    still owns it under `new_name`. The
    check and the write hold the same row locks, in the same order, as the
    manual rename, so a rename from another device either lands first (and
    this one is refused with the newer name) or lands after (and wins).
    """
    user_id = auth.id
    expected = expected_name.strip()
    histories = db_session.exec(
        select(ChatHistory)
        .where(ChatHistory.project_id == project_id)
        .where(ChatHistory.user_id == user_id)
        .order_by(ChatHistory.id)
        .with_for_update()
    ).all()
    project = db_session.exec(
        select(Project)
        .where(
            Project.id == project_id,
            Project.user_id == SpaceService.canonical_user_id(user_id),
        )
        .with_for_update()
    ).first()
    history_names = [history.project_name.strip() for history in histories if (history.project_name or "").strip()]
    current_name = project.name if project else (history_names[0] if history_names else None)
    if not histories and not project:
        raise _automation_rename_conflict("session_not_found", None)

    trigger = db_session.exec(
        select(Trigger)
        .where(
            Trigger.id == trigger_id,
            Trigger.user_id == str(user_id),
            Trigger.project_id == project_id,
        )
        .with_for_update(read=True)
    ).first()
    if not trigger:
        raise _automation_rename_conflict("automation_not_linked", current_name)
    automation_name = (trigger.name or "").strip()
    if not automation_name or automation_name != new_name.strip():
        raise _automation_rename_conflict("automation_renamed", current_name)

    # A copy that already has the Automation's name (the Session row the
    # server named when the Automation was created) is not a newer name.
    saved_names = ([project.name.strip()] if project else []) + history_names
    if not expected or any(name not in (expected, automation_name) for name in saved_names):
        raise _automation_rename_conflict("name_changed", current_name)

    try:
        for history in histories:
            history.project_name = automation_name
            db_session.add(history)
        _sync_project_display_name(
            db_session,
            user_id=user_id,
            project_id=project_id,
            project_name=automation_name,
            explicit_rename=True,
        )
        db_session.commit()
    except Exception as e:
        db_session.rollback()
        logger.error(
            "Automation Session rename failed",
            extra={"user_id": user_id, "project_id": project_id, "error": str(e)},
        )
        raise HTTPException(status_code=500, detail="Internal server error")
    return {"name": automation_name}
