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

import logging
from types import SimpleNamespace
from typing import Literal

from dotenv import load_dotenv
from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel

from app.auth import require_local_control_if_configured
from app.component.device_settings import refresh_connector_values
from app.component.environment import sanitize_env_path, set_user_env_path
from app.model.chat import NewAgent, UpdateData
from app.model.local_model_configuration import (
    LocalModelConfigurationError,
    apply_local_model_configurations,
)
from app.service.task import (
    Action,
    ActionNewAgent,
    ActionStartData,
    ActionStopData,
    ActionTakeControl,
    ActionUpdateTaskData,
    get_task_lock,
    get_task_lock_if_exists,
    task_locks,
)
from app.utils.event_loop_utils import schedule_async_task_from_worker

logger = logging.getLogger("task_controller")

router = APIRouter(dependencies=[Depends(require_local_control_if_configured)])


def _queue_action_from_worker(task_lock, action, description: str) -> None:
    schedule_async_task_from_worker(
        task_lock.put_queue(action),
        timeout=5.0,
        description=description,
    )


@router.post("/v1/tasks", name="dispatch task placeholder")
def create_dispatch_task():
    return Response(status_code=501, content="Not implemented yet")


@router.get("/v1/tasks/{task_id}", name="dispatch task status placeholder")
def get_dispatch_task(task_id: str):
    _ = task_id
    return Response(status_code=501, content="Not implemented yet")


@router.post("/task/{id}/start", name="start task")
def start(id: str):
    task_lock = get_task_lock(id)
    logger.info("Starting task", extra={"task_id": id})
    _queue_action_from_worker(
        task_lock,
        ActionStartData(action=Action.start),
        "start task queue action",
    )
    logger.info("Task started successfully", extra={"task_id": id})
    return Response(status_code=201)


@router.put("/task/{id}", name="update task")
def put(id: str, data: UpdateData):
    logger.info(
        "Updating task",
        extra={"task_id": id, "task_items_count": len(data.task)},
    )
    logger.debug(
        "Update task data",
        extra={"task_id": id, "data": data.model_dump_json()},
    )
    task_lock = get_task_lock(id)
    _queue_action_from_worker(
        task_lock,
        ActionUpdateTaskData(action=Action.update_task, data=data),
        "update task queue action",
    )
    logger.info("Task updated successfully", extra={"task_id": id})
    return Response(status_code=201)


class TakeControl(BaseModel):
    action: Literal[Action.pause, Action.resume, Action.stop]


@router.put(
    "/task/{id}/take-control", name="take control pause, resume or stop"
)
def take_control(id: str, data: TakeControl):
    logger.info(
        "Task control action", extra={"task_id": id, "action": data.action}
    )
    task_lock = get_task_lock_if_exists(id)
    if task_lock is None:
        logger.warning(
            "Task lock not found for take-control, may already be stopped",
            extra={"task_id": id},
        )
        return Response(status_code=204)
    if data.action == Action.stop:
        _queue_action_from_worker(
            task_lock,
            ActionStopData(action=Action.stop),
            "take-control stop queue action",
        )
    else:
        _queue_action_from_worker(
            task_lock,
            ActionTakeControl(action=data.action),
            "take-control queue action",
        )
    logger.info(
        "Task control action completed",
        extra={"task_id": id, "action": data.action},
    )
    return Response(status_code=204)


@router.post("/task/{id}/add-agent", name="add new agent")
def add_agent(id: str, data: NewAgent):
    logger.info(
        "Adding new agent to task",
        extra={"task_id": id, "agent_name": data.name},
    )
    logger.debug(
        "New agent data",
        extra={
            "task_id": id,
            "agent_name": data.name,
            "tools": list(data.tools),
            "has_mcp_tools": bool(data.mcp_tools),
            "has_custom_model_config": data.custom_model_config is not None,
        },
    )
    try:
        # A model saved on this device arrives as a reference; read its key
        # from the desktop app for this agent only.
        apply_local_model_configurations(
            SimpleNamespace(model_credential=None, new_agents=[data])
        )
    except LocalModelConfigurationError as exc:
        raise HTTPException(
            status_code=409,
            detail={"code": exc.code, "message": str(exc)},
        ) from None
    refresh_connector_values(data.device_account)
    # Set user-specific environment path for this thread
    set_user_env_path(data.env_path)
    # Load environment with validated path
    safe_env_path = sanitize_env_path(data.env_path)
    if safe_env_path:
        load_dotenv(dotenv_path=safe_env_path)
    _queue_action_from_worker(
        get_task_lock(id),
        ActionNewAgent(**data.model_dump()),
        "add agent queue action",
    )
    logger.info(
        "Agent added to task", extra={"task_id": id, "agent_name": data.name}
    )
    return Response(status_code=204)


@router.delete("/task/stop-all", name="stop all tasks")
def stop_all():
    logger.warning("Stopping all tasks", extra={"task_count": len(task_locks)})
    for task_lock in task_locks.values():
        _queue_action_from_worker(
            task_lock,
            ActionStopData(),
            "stop all queue action",
        )
    logger.info("All tasks stopped", extra={"task_count": len(task_locks)})
    return Response(status_code=204)
