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
from collections.abc import Generator
from typing import Literal

from camel.agents import ChatAgent
from camel.societies.workforce.base import BaseNode
from camel.societies.workforce.events import (
    TaskAssignedEvent,
    TaskCompletedEvent,
    TaskCreatedEvent,
    TaskFailedEvent,
    WorkerCreatedEvent,
)
from camel.societies.workforce.prompts import TASK_DECOMPOSE_PROMPT
from camel.societies.workforce.task_channel import TaskChannel
from camel.societies.workforce.utils import (
    FailureHandlingConfig,
    TaskAnalysisResult,
    TaskAssignResult,
)
from camel.societies.workforce.workforce import (
    DEFAULT_WORKER_POOL_SIZE,
    Workforce as BaseWorkforce,
    WorkforceState,
)
from camel.societies.workforce.workforce_metrics import WorkforceMetrics
from camel.tasks.task import Task, TaskState, validate_task_content

from app.agent.listen_chat_agent import ListenChatAgent
from app.component import code
from app.exception.exception import UserException
from app.run_context import get_current_run_context
from app.run_journal.runtime import get_default_run_journal
from app.run_runtime.owned_tasks import (
    current_owned_tasks,
    get_task_lock,
    get_task_lock_if_exists,
    run_owned_thread,
)
from app.run_runtime.step_coordinator import stable_step_id
from app.run_runtime.timeout_config import (
    normalize_optional_timeout_seconds,
    optional_timeout_seconds_from_env,
)
from app.service.task import (
    Action,
    ActionAssignTaskData,
    ActionEndData,
    ActionTaskStateData,
    ActionTimeoutData,
    get_camel_task,
)
from app.utils.event_loop_utils import _schedule_async_task
from app.utils.planner_tasks import (
    decode_planner_tasks,
    parse_planner_response,
)
from app.utils.single_agent_worker import SingleAgentWorker
from app.utils.telemetry.workforce_metrics import WorkforceMetricsCallback

logger = logging.getLogger("workforce")

_ANALYZE_TASK_MAX_RETRIES = 3
_WORKFORCE_PROGRESS_POLL_SECONDS = 30.0

_WorkforceStepPhase = Literal[
    "queued", "running", "completed", "failed", "cancelled"
]


async def _persist_workforce_subtask_step(
    task_lock,
    *,
    task_id: str,
    title: str,
    agent_id: str | None,
    phase: _WorkforceStepPhase,
    summary: str | None = None,
) -> str | None:
    """Persist the delegated Step before publishing its UI/runtime fact.

    The TaskLock context is the fallback because CAMEL background tasks may
    outlive the ContextVar scope that admitted the Run. Persistence remains
    fail-open for user experience, but the task is explicitly marked degraded
    so the loss is observable instead of silently mis-correlated.
    """

    context = get_current_run_context() or task_lock.run_context
    if context is None:
        return None
    run_id_value = getattr(context, "run_id", None)
    project_id_value = getattr(context, "project_id", None)
    if not isinstance(run_id_value, str) or not isinstance(
        project_id_value, str
    ):
        return None
    run_id = run_id_value.strip()
    project_id = project_id_value.strip()
    if not run_id or not project_id:
        return None
    step_id = stable_step_id(run_id, f"subtask:{task_id}")

    def persist(persist_phase=phase) -> None:
        get_default_run_journal().persist_workforce_subtask_step(
            run_id=run_id,
            expected_project_id=project_id,
            task_id=task_id,
            title=title,
            agent_id=agent_id,
            phase=persist_phase,
            summary=summary,
        )

    try:
        owner = current_owned_tasks()
        if owner is None:
            await run_owned_thread(persist)
        else:
            pending = owner.create_task(run_owned_thread(persist))
            try:
                await asyncio.shield(pending)
            except asyncio.CancelledError:
                if phase in {"queued", "running"}:
                    # Cancellation here precedes posting the task to CAMEL's
                    # channel. The SQLite thread can still commit afterwards;
                    # close that authored Step only after the commit returns.
                    async def close_unposted_step():
                        await asyncio.shield(pending)
                        await run_owned_thread(persist, "cancelled")

                    owner.create_task(close_unposted_step())
                raise
    except Exception as exc:
        if current_owned_tasks() is not None:
            raise
        task_lock.mark_local_history_degraded(
            f"workforce Step {phase} persistence failed: {exc}"
        )
        logger.exception(
            "Failed to persist Workforce subtask Step",
            extra={
                "run_id": run_id,
                "task_id": task_id,
                "step_id": step_id,
                "phase": phase,
            },
        )
        return None
    return step_id


def default_workforce_task_timeout() -> float | None:
    """Return the opt-in hard cap for waiting on a worker task."""

    return optional_timeout_seconds_from_env("WORKFORCE_TASK_TIMEOUT_SECONDS")


def default_workforce_stall_timeout() -> float | None:
    """Return the sliding no-progress limit for a worker task."""

    return optional_timeout_seconds_from_env(
        "WORKFORCE_STALL_TIMEOUT_SECONDS",
        default=1800,
    )


class Workforce(BaseWorkforce):
    def __init__(
        self,
        api_task_id: str,
        description: str,
        children: list[BaseNode] | None = None,
        coordinator_agent: ChatAgent | None = None,
        task_agent: ChatAgent | None = None,
        new_worker_agent: ChatAgent | None = None,
        graceful_shutdown_timeout: float = 3,
        share_memory: bool = False,
        use_structured_output_handler: bool = True,
        task_timeout_seconds: float | None = None,
        stall_timeout_seconds: float | None = None,
    ) -> None:
        self.api_task_id = api_task_id
        logger.info("=" * 80)
        logger.info(
            "🏭 [WF-LIFECYCLE] Workforce.__init__ STARTED",
            extra={"api_task_id": api_task_id},
        )
        logger.info(f"[WF-LIFECYCLE] Workforce id will be: {id(self)}")
        logger.info(
            f"[WF-LIFECYCLE] Init params: graceful_shutdown_timeout="
            f"{graceful_shutdown_timeout}, share_memory={share_memory}"
        )
        logger.info("=" * 80)
        if task_timeout_seconds is None:
            task_timeout_seconds = default_workforce_task_timeout()
        else:
            task_timeout_seconds = normalize_optional_timeout_seconds(
                task_timeout_seconds
            )
        if stall_timeout_seconds is None:
            stall_timeout_seconds = default_workforce_stall_timeout()
        else:
            stall_timeout_seconds = normalize_optional_timeout_seconds(
                stall_timeout_seconds
            )
        self.stall_timeout_seconds = stall_timeout_seconds

        super().__init__(
            description=description,
            children=children,
            coordinator_agent=coordinator_agent,
            task_agent=task_agent,
            new_worker_agent=new_worker_agent,
            graceful_shutdown_timeout=graceful_shutdown_timeout,
            share_memory=share_memory,
            use_structured_output_handler=use_structured_output_handler,
            task_timeout_seconds=task_timeout_seconds,
            failure_handling_config=FailureHandlingConfig(
                enabled_strategies=["retry", "replan"],
            ),
        )
        # CAMEL currently treats ``None`` as falsy and replaces it with its
        # built-in 600-second default. Eigent's explicit non-positive setting
        # means unlimited, so restore the normalized policy after BaseWorkforce
        # has finished initializing its other state.
        self.task_timeout_seconds = task_timeout_seconds
        self.task_agent.stream_accumulate = True
        self.task_agent._stream_accumulate_explicit = True
        logger.info(
            f"[WF-LIFECYCLE] ✅ Workforce.__init__ COMPLETED, id={id(self)}"
        )

    def _analyze_task(
        self,
        task: Task,
        *,
        for_failure: bool,
        error_message: str | None = None,
    ) -> TaskAnalysisResult:
        """Override to retry when the base class returns None.

        The base class can return None when the LLM fails to produce
        valid structured output. We retry up to _ANALYZE_TASK_MAX_RETRIES
        times before falling back.
        """
        last_exception: Exception | None = None

        for attempt in range(1, _ANALYZE_TASK_MAX_RETRIES + 1):
            try:
                result = super()._analyze_task(
                    task,
                    for_failure=for_failure,
                    error_message=error_message,
                )

                if result is not None:
                    return result

                logger.warning(
                    f"[WF-RETRY] _analyze_task returned None "
                    f"(attempt {attempt}/{_ANALYZE_TASK_MAX_RETRIES}), "
                    f"task_id={task.id}, for_failure={for_failure}"
                )

            except Exception as e:
                last_exception = e
                logger.warning(
                    f"[WF-RETRY] _analyze_task raised "
                    f"{type(e).__name__}: {e} "
                    f"(attempt {attempt}/{_ANALYZE_TASK_MAX_RETRIES}), "
                    f"task_id={task.id}, for_failure={for_failure}"
                )

        # All retries exhausted
        logger.error(
            f"[WF-BUG] _analyze_task failed after "
            f"{_ANALYZE_TASK_MAX_RETRIES} retries, "
            f"task_id={task.id}, for_failure={for_failure}"
        )

        if for_failure:
            # Task already failed + analysis failed — raise to halt
            raise RuntimeError(
                f"_analyze_task returned None after "
                f"{_ANALYZE_TASK_MAX_RETRIES} retries for "
                f"failed task {task.id}"
            ) from last_exception

        # Quality evaluation failed — accept the task result as-is
        return TaskAnalysisResult(
            reasoning=(
                f"_analyze_task returned None after "
                f"{_ANALYZE_TASK_MAX_RETRIES} retries, "
                f"accepting task result"
            ),
            quality_score=80,
        )

    def eigent_make_sub_tasks(
        self,
        task: Task,
        coordinator_context: str = "",
        on_stream_batch=None,
        on_stream_text=None,
    ):
        """Split process_task method to eigent_make_sub_tasks
        and eigent_start method.

        Args:
            task: The main task to decompose
            coordinator_context: Optional context ONLY for coordinator
                agent during decomposition. This context will NOT
                be passed to subtasks or worker agents.
            on_stream_batch: Optional callback for streaming
                batches signature (List[Task], bool)
            on_stream_text: Optional callback for raw
                streaming text chunks
        """
        logger.debug(
            "[DECOMPOSE] eigent_make_sub_tasks called",
            extra={"api_task_id": self.api_task_id, "task_id": task.id},
        )

        if not validate_task_content(task.content, task.id):
            task.state = TaskState.FAILED
            task.result = "Task failed: Invalid or empty content provided"
            logger.warning(
                "[DECOMPOSE] Task rejected: Invalid or empty content",
                extra={
                    "task_id": task.id,
                    "content_preview": task.content[:50] + "..."
                    if len(task.content) > 50
                    else task.content,
                },
            )
            raise UserException(code.error, task.result)

        self.reset()
        self._task = task
        self.set_channel(TaskChannel())
        self._state = WorkforceState.RUNNING
        task.state = TaskState.OPEN
        subtasks = asyncio.run(
            self.handle_decompose_append_task(
                task,
                reset=False,
                coordinator_context=coordinator_context,
                on_stream_batch=on_stream_batch,
                on_stream_text=on_stream_text,
            )
        )

        logger.info(
            "[DECOMPOSE] Task decomposition completed",
            extra={
                "api_task_id": self.api_task_id,
                "task_id": task.id,
                "subtasks_count": len(subtasks),
            },
        )
        return subtasks

    async def eigent_start(self, subtasks: list[Task]):
        """start the workforce"""
        logger.debug(
            (
                f"[WF-LIFECYCLE] eigent_start called with "
                f"{len(subtasks)} subtasks"
            ),
            extra={"api_task_id": self.api_task_id},
        )
        # Clear existing pending tasks to use the user-edited task list
        # (tasks may have been added during decomposition before user edits)
        self._pending_tasks.clear()

        self._pending_tasks.extendleft(reversed(subtasks))
        self.save_snapshot("Initial task decomposition")

        try:
            await self.start()
        except Exception as e:
            logger.error(
                f"[WF-LIFECYCLE] Error in workforce execution: {e}",
                extra={"api_task_id": self.api_task_id, "error": str(e)},
                exc_info=True,
            )
            self._state = WorkforceState.STOPPED
            raise
        finally:
            if self._state != WorkforceState.STOPPED:
                self._state = WorkforceState.IDLE

    def _decompose_task(self, task: Task, stream_callback=None):
        """Decompose task with optional streaming text callback."""
        decompose_prompt = str(
            TASK_DECOMPOSE_PROMPT.format(
                content=task.content,
                child_nodes_info=self._get_child_nodes_info(),
                additional_info=task.additional_info,
            )
        )

        self.task_agent.reset()
        # The final parse (task.subtasks) decodes the planner's XML escapes;
        # the streamed batches are parsed by CAMEL and decoded below.
        result = task.decompose(
            self.task_agent,
            decompose_prompt,
            task_parser=parse_planner_response,
            stream_callback=stream_callback,
        )

        if isinstance(result, Generator):

            def streaming_with_dependencies():
                all_subtasks = []
                for new_tasks in result:
                    decode_planner_tasks(new_tasks)
                    all_subtasks.extend(new_tasks)
                    if new_tasks:
                        self._update_dependencies_for_decomposition(
                            task, all_subtasks
                        )
                    yield new_tasks

            return streaming_with_dependencies()
        else:
            subtasks = result
            if subtasks:
                self._update_dependencies_for_decomposition(task, subtasks)
            return subtasks

    async def handle_decompose_append_task(
        self,
        task: Task,
        reset: bool = True,
        coordinator_context: str = "",
        on_stream_batch=None,
        on_stream_text=None,
    ) -> list[Task]:
        """Override to support coordinator_context parameter.
        Handle task decomposition and validation,
        then append to pending tasks.

        Args:
            task: The task to be processed
            reset: Should trigger workforce reset
                (Workforce must not be running)
            coordinator_context: Optional context ONLY for
                coordinator during decomposition
            on_stream_batch: Optional callback for streaming
                batches signature (List[Task], bool)
            on_stream_text: Optional callback for raw streaming text chunks

        Returns:
            List[Task]: The decomposed subtasks or the original task
        """
        logger.debug(
            f"[DECOMPOSE] handle_decompose_append_task called, "
            f"task_id={task.id}, reset={reset}"
        )

        if not validate_task_content(task.content, task.id):
            task.state = TaskState.FAILED
            task.result = "Task failed: Invalid or empty content provided"
            logger.warning(
                f"[DECOMPOSE] Task {task.id} rejected: "
                f"Invalid or empty content. "
                f"Content preview: '{task.content}'"
            )
            return [task]

        if reset and self._state != WorkforceState.RUNNING:
            self.reset()

        self._task = task
        task.state = TaskState.FAILED

        if coordinator_context:
            original_content = task.content
            task_with_context = (
                coordinator_context
                + "\n=== CURRENT TASK ===\n"
                + original_content
            )
            task.content = task_with_context
            subtasks_result = self._decompose_task(
                task, stream_callback=on_stream_text
            )
            task.content = original_content
        else:
            subtasks_result = self._decompose_task(
                task, stream_callback=on_stream_text
            )

        if isinstance(subtasks_result, Generator):
            subtasks = []
            for new_tasks in subtasks_result:
                subtasks.extend(new_tasks)
                if on_stream_batch:
                    try:
                        on_stream_batch(new_tasks, False)
                    except Exception as e:
                        logger.warning(f"Streaming callback failed: {e}")

            # After consuming the generator, check task.subtasks
            # for final result as fallback
            if not subtasks and task.subtasks:
                subtasks = task.subtasks
        else:
            subtasks = subtasks_result

        if subtasks:
            self._pending_tasks.extendleft(reversed(subtasks))
            # Log task created events
            metrics_callbacks = [
                cb
                for cb in self._callbacks
                if isinstance(cb, WorkforceMetrics)
            ]
            if metrics_callbacks:
                for subtask in subtasks:
                    event = TaskCreatedEvent(
                        task_id=subtask.id,
                        description=subtask.content,
                        parent_task_id=task.id if task else None,
                        task_type=None,
                    )
                    metrics_callbacks[0].log_task_created(event)

        if not subtasks:
            logger.warning(
                "[DECOMPOSE] No subtasks returned, creating fallback task"
            )
            fallback_task = Task(
                content=task.content,
                id=f"{task.id}.1",
                parent=task,
            )
            task.subtasks = [fallback_task]
            subtasks = [fallback_task]

            # Log fallback task created event
            metrics_callbacks = [
                cb
                for cb in self._callbacks
                if isinstance(cb, WorkforceMetrics)
            ]
            if metrics_callbacks:
                event = TaskCreatedEvent(
                    task_id=fallback_task.id,
                    description=fallback_task.content,
                    parent_task_id=task.id if task else None,
                    task_type=None,
                )
                metrics_callbacks[0].log_task_created(event)

        if on_stream_batch:
            try:
                on_stream_batch(subtasks, True)
            except Exception as e:
                logger.warning(f"Final streaming callback failed: {e}")

        logger.debug(
            f"[DECOMPOSE] handle_decompose_append_task completed, "
            f"returned {len(subtasks)} subtasks"
        )
        return subtasks

    def _get_agent_id_from_node_id(self, node_id: str) -> str | None:
        """Map worker node_id to the actual agent_id for
        frontend communication.

        The CAMEL base class uses node_id for task assignment,
        but the frontend uses agent_id to identify agents.
        This method provides the mapping.
        """
        for child in self._children:
            if hasattr(child, "node_id") and child.node_id == node_id:
                if hasattr(child, "worker") and hasattr(
                    child.worker, "agent_id"
                ):
                    return child.worker.agent_id
        return None

    def _extract_model_type(self, agent: ChatAgent) -> str | None:
        """Extract model type from agent's model_backend.

        Handles both ModelManager (multiple models) and single model cases.

        Args:
            agent: The chat agent to extract model type from

        Returns:
            Model type as string, or None if not found
        """
        if not hasattr(agent, "model_backend") or not agent.model_backend:
            return None

        model_obj = agent.model_backend

        # Handle ModelManager case (multiple models)
        if hasattr(model_obj, "models") and model_obj.models:
            first_model = model_obj.models[0] if model_obj.models else None
            if first_model:
                mt = getattr(first_model, "model_type", None)
                return (
                    str(mt.value if hasattr(mt, "value") else mt)
                    if mt
                    else None
                )

        # Handle single model case
        mt = getattr(model_obj, "model_type", None)
        return str(mt.value if hasattr(mt, "value") else mt) if mt else None

    async def _assign_tasks(self, tasks: list[Task]) -> TaskAssignResult:
        return await super()._find_assignee(tasks)

    async def _find_assignee(self, tasks: list[Task]) -> TaskAssignResult:
        # Task assignment phase: send "waiting for execution" notification
        # to the frontend, and send "start execution" notification when the
        # task actually begins execution
        assigned = await self._assign_tasks(tasks)

        task_lock = get_task_lock(self.api_task_id)
        for item in assigned.assignments:
            # DEBUG ▶ Task has been assigned to which worker
            # and its dependencies
            logger.debug(
                f"[WF] ASSIGN {item.task_id} -> {item.assignee_id} "
                f"deps={item.dependencies}"
            )
            # The main task itself does not need notification
            if self._task and item.task_id == self._task.id:
                continue
            # Find task content
            task_obj = get_camel_task(item.task_id, tasks)
            if task_obj is None:
                logger.warning(
                    f"[WF] WARN: Task {item.task_id} not found in "
                    f"tasks list during ASSIGN phase. This may indicate "
                    f"a task tree inconsistency."
                )
                content = ""
            else:
                content = task_obj.content

            # Skip sending notification if this is a retry/replan for
            # an already assigned task
            # This prevents the frontend from showing "Reassigned"
            # when a task is being retried with the same or different
            # worker due to failure recovery
            if task_obj and task_obj.assigned_worker_id:
                logger.debug(
                    f"[WF] ASSIGN Skip notification for task {item.task_id}: "
                    f"already has assigned_worker_id="
                    f"{task_obj.assigned_worker_id}, "
                    f"new assignee={item.assignee_id} (retry/replan scenario)"
                )
                continue

            # Map node_id to agent_id for frontend communication
            # The CAMEL base class returns node_id as assignee_id,
            # but the frontend uses agent_id to identify agents
            agent_id = self._get_agent_id_from_node_id(item.assignee_id)
            if agent_id is None:
                workers = [
                    c.node_id for c in self._children if hasattr(c, "node_id")
                ]
                logger.error(
                    f"[WF] ERROR: Could not find agent_id for "
                    f"node_id={item.assignee_id}. Task {item.task_id} "
                    f"will not be properly tracked on frontend. "
                    f"Available workers: {workers}"
                )
                continue  # Skip sending notification for unmapped worker

            await _persist_workforce_subtask_step(
                task_lock,
                task_id=item.task_id,
                title=content,
                agent_id=agent_id,
                phase="queued",
            )
            # Asynchronously send waiting notification
            owner = current_owned_tasks()
            create_task = owner.create_task if owner else asyncio.create_task
            task = create_task(
                task_lock.put_queue(
                    ActionAssignTaskData(
                        action=Action.assign_task,
                        data={
                            "assignee_id": agent_id,
                            "task_id": item.task_id,
                            "content": content,
                            "state": "waiting",  # Mark as waiting state
                            "failure_count": 0,
                        },
                    )
                )
            )
            # Track the task for cleanup
            task_lock.add_background_task(task)

            metrics_callbacks = [
                cb
                for cb in self._callbacks
                if isinstance(cb, WorkforceMetrics)
            ]
            if metrics_callbacks:
                event = TaskAssignedEvent(
                    task_id=item.task_id,
                    worker_id=agent_id,
                    dependencies=item.dependencies,
                )
                metrics_callbacks[0].log_task_assigned(event)
        return assigned

    async def _post_task(self, task: Task, assignee_id: str) -> None:
        # DEBUG ▶ Dependencies are met, the task really starts to execute
        logger.debug(f"[WF] POST  {task.id} -> {assignee_id}")
        """Override the _post_task method to notify the frontend
        when the task really starts to execute
        """
        # When the dependency check is passed and the task is
        # about to be published to the execution queue, send a
        # notification to the frontend
        task_lock = get_task_lock(self.api_task_id)
        if self._task and task.id != self._task.id:
            # Skip the main task itself
            # Map node_id to agent_id for frontend communication
            agent_id = self._get_agent_id_from_node_id(assignee_id)
            workers = [
                c.node_id for c in self._children if hasattr(c, "node_id")
            ]
            if agent_id is None:
                logger.error(
                    f"[WF] ERROR: Could not find agent_id "
                    f"for node_id={assignee_id}. "
                    f"Task {task.id} will not be properly "
                    f"tracked on frontend. "
                    f"Available workers: "
                    f"{workers}"
                )
            await _persist_workforce_subtask_step(
                task_lock,
                task_id=task.id,
                title=task.content,
                agent_id=agent_id,
                phase="running",
            )
            if agent_id is not None:
                await task_lock.put_queue(
                    ActionAssignTaskData(
                        action=Action.assign_task,
                        data={
                            "assignee_id": agent_id,
                            "task_id": task.id,
                            "content": task.content,
                            "state": "running",  # running state
                            "failure_count": task.failure_count,
                        },
                    )
                )
        # Call the parent class method to continue the
        # normal task publishing process
        await super()._post_task(task, assignee_id)

    def add_single_agent_worker(
        self,
        description: str,
        worker: ListenChatAgent,
        pool_max_size: int = DEFAULT_WORKER_POOL_SIZE,
        enable_workflow_memory: bool = False,
    ) -> BaseWorkforce:
        if self._state == WorkforceState.RUNNING:
            raise RuntimeError(
                "Cannot add workers while workforce is running. "
                "Pause the workforce first."
            )

        # Validate worker agent compatibility
        self._validate_agent_compatibility(worker, "Worker agent")

        # Ensure the worker agent shares this workforce's pause control
        self._attach_pause_event_to_agent(worker)

        worker_node = SingleAgentWorker(
            description=description,
            worker=worker,
            pool_max_size=pool_max_size,
            use_structured_output_handler=self.use_structured_output_handler,
            context_utility=None,
            enable_workflow_memory=enable_workflow_memory,
        )
        self._children.append(worker_node)

        # If we have a channel set up, set it for the new worker
        if hasattr(self, "_channel") and self._channel is not None:
            worker_node.set_channel(self._channel)

        # If workforce is paused, start the worker's listening task
        self._start_child_node_when_paused(worker_node.start())

        # Use proper CAMEL pattern for metrics logging
        metrics_callbacks = [
            cb for cb in self._callbacks if isinstance(cb, WorkforceMetrics)
        ]
        if metrics_callbacks:
            # Collect agent metadata for telemetry
            agent_class_name = getattr(
                worker, "agent_name", worker.__class__.__name__
            )
            model_type = self._extract_model_type(worker)

            # Log worker created event
            event = WorkerCreatedEvent(
                worker_id=worker_node.node_id,
                worker_type="SingleAgentWorker",
                role=worker_node.description,
            )

            # Call log_worker_created for all callbacks
            for cb in self._callbacks:
                if isinstance(cb, WorkforceMetricsCallback):
                    cb.log_worker_created(
                        event,
                        agent_class=agent_class_name,
                        model_type=model_type,
                    )
                else:
                    cb.log_worker_created(event)

        return self

    def _sync_subtask_to_parent(self, task: Task) -> None:
        """Sync completed subtask's :obj:`result` and :obj:`state`
        back to its :obj:`parent.subtasks` list. CAMEL stores results
        in :obj:`_completed_tasks` but doesn't update
        :obj:`parent.subtasks`, causing :obj:`parent.subtasks[i].result`
        to remain :obj:`None`. This ensures consistency.

        Args:
            task (Task): The completed subtask whose result/state should
                be synced to :obj:`parent.subtasks`.
        """
        parent: Task = task.parent
        if not parent or not parent.subtasks:
            return

        for sub in parent.subtasks:
            if sub.id == task.id:
                sub.result = task.result
                sub.state = task.state
                logger.debug(
                    f"[SYNC] Synced subtask {task.id} "
                    f"result to parent.subtasks"
                )
                return

        logger.warning(
            f"[SYNC] Subtask {task.id} not found in parent.subtasks"
        )

    async def _notify_task_completion(self, task: Task) -> None:
        """Send task completion notification to frontend.

        Args:
            task (Task): The completed task to notify the frontend about.
        """
        task_lock = get_task_lock(self.api_task_id)

        # Log task completion
        is_main_task = self._task and task.id == self._task.id
        task_type = "MAIN TASK" if is_main_task else "SUB-TASK"
        logger.info(f"[TASK-RESULT] {task_type} COMPLETED: {task.id}")

        # Build preview strings for logging (with None safety)
        if task.content and len(task.content) > 200:
            content_preview = task.content[:200] + "..."
        else:
            content_preview = task.content or ""

        if task.result and len(str(task.result)) > 500:
            result_preview = str(task.result)[:500] + "..."
        else:
            result_preview = task.result

        logger.info(f"[TASK-RESULT] Content: {content_preview}")
        logger.info(f"[TASK-RESULT] Result: {result_preview}")

        if not is_main_task:
            assigned_worker_id = getattr(task, "assigned_worker_id", None)
            agent_id = (
                self._get_agent_id_from_node_id(assigned_worker_id)
                if assigned_worker_id
                else None
            )
            await _persist_workforce_subtask_step(
                task_lock,
                task_id=task.id,
                title=task.content or "Subtask",
                agent_id=agent_id,
                phase="completed",
                summary=str(task.result or "") or None,
            )

        # Send to frontend
        task_data = {
            "task_id": task.id,
            "content": task.content or "",
            "state": task.state,
            "result": task.result or "",
            "failure_count": task.failure_count,
        }
        await task_lock.put_queue(ActionTaskStateData(data=task_data))

        # Log task completion to metrics
        metrics_callbacks = [
            cb for cb in self._callbacks if isinstance(cb, WorkforceMetrics)
        ]
        if metrics_callbacks:
            # worker_id is required and cannot be None
            worker_id = getattr(task, "assigned_worker_id", None) or "unknown"
            event = TaskCompletedEvent(
                task_id=task.id,
                worker_id=worker_id,
            )
            metrics_callbacks[0].log_task_completed(event)

    async def _handle_completed_task(self, task: Task) -> None:
        """Handle task completion: log, notify frontend, sync to parent,
        and delegate to CAMEL.

        Args:
            task (Task): The completed task to process.
        """
        logger.debug(f"[WF] DONE  {task.id}")
        # Sync and fix internal at first before sending task state
        # TODO: CAMEL should handle this task sync or have a more
        # efficient sync
        self._sync_subtask_to_parent(task)
        await self._notify_task_completion(task)
        await super()._handle_completed_task(task)

    async def _handle_failed_task(self, task: Task) -> bool:
        # DEBUG ▶ Task failed
        logger.debug(f"[WF] FAIL  {task.id} retry={task.failure_count}")

        result = await super()._handle_failed_task(task)

        # Only send completion report to frontend when all
        # retries are exhausted
        max_retries = self.failure_handling_config.max_retries
        if task.failure_count < max_retries:
            return result

        # Keep parent.subtasks in sync for terminal failures as well so
        # downstream result summarization can see that a subtask failed.
        self._sync_subtask_to_parent(task)

        error_message = ""
        # Use proper CAMEL pattern for metrics logging
        metrics_callbacks = [
            cb for cb in self._callbacks if isinstance(cb, WorkforceMetrics)
        ]
        if metrics_callbacks and hasattr(metrics_callbacks[0], "log_entries"):
            for entry in reversed(metrics_callbacks[0].log_entries):
                if (
                    entry.get("event_type") == "task_failed"
                    and entry.get("task_id") == task.id
                ):
                    error_message = entry.get("error_message")
                    break

        task_lock = get_task_lock(self.api_task_id)
        is_main_task = self._task and task.id == self._task.id
        if not is_main_task:
            assigned_worker_id = getattr(task, "assigned_worker_id", None)
            agent_id = (
                self._get_agent_id_from_node_id(assigned_worker_id)
                if assigned_worker_id
                else None
            )
            await _persist_workforce_subtask_step(
                task_lock,
                task_id=task.id,
                title=task.content or "Subtask",
                agent_id=agent_id,
                phase="failed",
                summary=str(error_message or task.result or "") or None,
            )
        await task_lock.put_queue(
            ActionTaskStateData(
                data={
                    "task_id": task.id,
                    "content": task.content,
                    "state": task.state,
                    "failure_count": task.failure_count,
                    "result": str(error_message),
                }
            )
        )

        if metrics_callbacks:
            error_msg = error_message or str(task.result or "Unknown error")
            # Pass all values during construction since TaskFailedEvent is frozen
            worker_id = (
                task.assigned_worker_id
                if hasattr(task, "assigned_worker_id")
                else None
            )
            event = TaskFailedEvent(
                task_id=task.id,
                error_message=error_msg,
                worker_id=worker_id,
            )
            metrics_callbacks[0].log_task_failed(event)

        return result

    async def _get_returned_task(self) -> Task | None:
        r"""Override to handle timeout and send notification to frontend.

        A worker may legitimately make progress for hours or days, so the
        cumulative wait cap defaults off. The sliding stall watchdog observes
        TaskLock activity and only fails when the worker stops publishing any
        progress for the configured interval.

        Raises:
            asyncio.TimeoutError: If a configured hard or stall limit expires.
        """
        returned_task = asyncio.create_task(
            self._channel.get_returned_task_by_publisher(self.node_id)
        )
        hard_timeout = self.task_timeout_seconds
        stall_timeout = self.stall_timeout_seconds
        if hard_timeout is None and stall_timeout is None:
            return await returned_task

        loop = asyncio.get_running_loop()
        started_at = loop.time()
        task_lock = get_task_lock_if_exists(self.api_task_id)
        paused_at_start = (
            task_lock.active_execution_paused_seconds()
            if task_lock is not None
            else 0.0
        )
        last_progress_elapsed = 0.0
        progress_marker = self._progress_marker()

        def active_elapsed(now: float) -> float:
            paused_seconds = (
                task_lock.active_execution_paused_seconds() - paused_at_start
                if task_lock is not None
                else 0.0
            )
            return max(0.0, now - started_at - paused_seconds)

        try:
            while True:
                now = loop.time()
                elapsed = active_elapsed(now)
                remaining = [_WORKFORCE_PROGRESS_POLL_SECONDS]
                is_paused = bool(
                    task_lock is not None
                    and task_lock.active_execution_budget_paused
                )
                if hard_timeout is not None and not is_paused:
                    remaining.append(max(0.0, hard_timeout - elapsed))
                if stall_timeout is not None and not is_paused:
                    remaining.append(
                        max(
                            0.0,
                            stall_timeout - (elapsed - last_progress_elapsed),
                        )
                    )
                done, _ = await asyncio.wait(
                    {returned_task},
                    timeout=min(remaining),
                    return_when=asyncio.FIRST_COMPLETED,
                )
                if done:
                    return returned_task.result()

                now = loop.time()
                elapsed = active_elapsed(now)
                current_marker = self._progress_marker()
                if current_marker != progress_marker:
                    progress_marker = current_marker
                    last_progress_elapsed = elapsed
                    continue

                if (
                    task_lock is not None
                    and task_lock.active_execution_budget_paused
                ):
                    continue

                if hard_timeout is not None and elapsed >= hard_timeout:
                    await self._report_wait_timeout(
                        timeout_scope="workforce_hard_limit",
                        timeout_seconds=hard_timeout,
                        message=(
                            "Task execution exceeded the configured Workforce "
                            "hard limit"
                        ),
                    )
                    raise TimeoutError(
                        "Workforce task exceeded hard limit of "
                        f"{hard_timeout}s"
                    )
                if stall_timeout is not None and (
                    elapsed - last_progress_elapsed >= stall_timeout
                ):
                    await self._report_wait_timeout(
                        timeout_scope="workforce_stall",
                        timeout_seconds=stall_timeout,
                        message="Task execution stopped reporting progress",
                    )
                    raise TimeoutError(
                        f"Workforce task made no progress for {stall_timeout}s"
                    )
        except asyncio.CancelledError:
            returned_task.cancel()
            await asyncio.gather(returned_task, return_exceptions=True)
            raise
        except TimeoutError:
            returned_task.cancel()
            await asyncio.gather(returned_task, return_exceptions=True)
            raise
        except Exception as e:
            logger.error(
                f"Error getting returned task {e} in "
                f"workforce {self.node_id}. "
                f"Current pending tasks: {len(self._pending_tasks)}, "
                f"In-flight tasks: {self._in_flight_tasks}"
            )
            raise

    def _progress_marker(self):
        task_lock = get_task_lock_if_exists(self.api_task_id)
        return (
            task_lock.execution_progress_revision
            if task_lock is not None
            else None
        )

    async def _report_wait_timeout(
        self,
        *,
        timeout_scope: str,
        timeout_seconds: float,
        message: str,
    ) -> None:
        logger.warning(
            "⏰ [WF-TIMEOUT] %s in workforce %s. Timeout: %ss, "
            "pending tasks: %s, in-flight tasks: %s",
            timeout_scope,
            self.node_id,
            timeout_seconds,
            len(self._pending_tasks),
            self._in_flight_tasks,
        )
        try:
            task_lock = get_task_lock(self.api_task_id)
            await task_lock.put_queue(
                ActionTimeoutData(
                    data={
                        "message": (
                            f"{message} after {timeout_seconds:g} seconds"
                        ),
                        "in_flight_tasks": self._in_flight_tasks,
                        "pending_tasks": len(self._pending_tasks),
                        "timeout_seconds": timeout_seconds,
                        "timeout_scope": timeout_scope,
                    }
                )
            )
        except Exception as notify_err:
            logger.error("Failed to send timeout notification: %s", notify_err)

    def stop(self) -> None:
        logger.info("=" * 80)
        logger.info(
            "⏹️  [WF-LIFECYCLE] stop() CALLED",
            extra={"api_task_id": self.api_task_id, "workforce_id": id(self)},
        )
        logger.info(
            f"[WF-LIFECYCLE] Current state before stop: "
            f"{self._state.name}, _running: {self._running}"
        )
        logger.info("=" * 80)
        super().stop()
        logger.info(
            f"[WF-LIFECYCLE] super().stop() completed, "
            f"new state: {self._state.name}"
        )
        task_lock = get_task_lock(self.api_task_id)
        # Use thread-safe scheduling: stop() may be called from worker thread
        # when task fails (e.g. max retries exceeded)
        task = _schedule_async_task(task_lock.put_queue(ActionEndData()))
        if task is not None:
            task_lock.add_background_task(task)
        logger.info("[WF-LIFECYCLE] ✅ ActionEndData queued")

    def stop_gracefully(self) -> None:
        logger.info("=" * 80)
        logger.info(
            "🛑 [WF-LIFECYCLE] stop_gracefully() CALLED",
            extra={"api_task_id": self.api_task_id, "workforce_id": id(self)},
        )
        logger.info(
            f"[WF-LIFECYCLE] Current state before stop_gracefully: "
            f"{self._state.name}, _running: {self._running}"
        )
        logger.info("=" * 80)
        self._cleanup_all_agents()
        super().stop_gracefully()
        logger.info(
            f"[WF-LIFECYCLE] ✅ super().stop_gracefully() completed, "
            f"new state: {self._state.name}, _running: {self._running}"
        )

    def _cleanup_all_agents(self) -> None:
        """Release CDP browser resources for all agents."""
        cleanup_count = 0
        children_count = (
            len(self._children) if hasattr(self, "_children") else 0
        )
        logger.info(
            f"[WF-CLEANUP] Starting cleanup, "
            f"children={children_count}, api_task_id={self.api_task_id}"
        )

        if hasattr(self, "_children") and self._children:
            for child in self._children:
                # Cleanup base worker agent
                if hasattr(child, "worker"):
                    agent = child.worker
                    has_cb = hasattr(agent, "_cdp_release_callback")
                    port = getattr(agent, "_cdp_port", None)
                    logger.info(
                        f"[WF-CLEANUP] Child worker: "
                        f"agent_id={getattr(agent, 'agent_id', '?')}, "
                        f"has_release_cb={has_cb}, cdp_port={port}"
                    )
                    cb = getattr(agent, "_cdp_release_callback", None)
                    if callable(cb):
                        try:
                            cb(agent)
                            cleanup_count += 1
                            logger.info(
                                f"[WF-CLEANUP] Released CDP via callback: "
                                f"port={port}"
                            )
                        except Exception as e:
                            logger.error(
                                f"[WF-CLEANUP] Error releasing CDP for "
                                f"agent: {e}"
                            )

                # Cleanup agents in AgentPool
                if hasattr(child, "agent_pool") and child.agent_pool:
                    pool = child.agent_pool
                    available = list(getattr(pool, "_available_agents", []))
                    logger.info(
                        f"[WF-CLEANUP] AgentPool available_agents={len(available)}"
                    )
                    for agent in available:
                        cb = getattr(agent, "_cdp_release_callback", None)
                        if callable(cb):
                            try:
                                cb(agent)
                                cleanup_count += 1
                            except Exception as e:
                                logger.error(
                                    f"[WF-CLEANUP] Error releasing CDP for "
                                    f"pooled agent: {e}"
                                )

        # Force-clear all occupied ports as a safety net
        try:
            from app.agent.factory.browser import _cdp_pool_manager

            task_ids: set[str] = set()
            # Use workforce's own api_task_id as the primary source
            if self.api_task_id:
                task_ids.add(self.api_task_id)
            # Also collect from child agents
            if hasattr(self, "_children") and self._children:
                for child in self._children:
                    if hasattr(child, "worker"):
                        tid = getattr(child.worker, "_cdp_task_id", None)
                        if tid is not None:
                            task_ids.add(tid)
                    if hasattr(child, "agent_pool") and child.agent_pool:
                        for agent in list(child.agent_pool._available_agents):
                            tid = getattr(agent, "_cdp_task_id", None)
                            if tid is not None:
                                task_ids.add(tid)
            if hasattr(self, "coordinator_agent") and self.coordinator_agent:
                tid = getattr(self.coordinator_agent, "_cdp_task_id", None)
                if tid is not None:
                    task_ids.add(tid)

            if not task_ids:
                logger.debug(
                    "[WF-CLEANUP] No task_id found for CDP release; skipping pool cleanup"
                )
            else:
                logger.info(
                    f"[WF-CLEANUP] Force releasing CDP resources for task_ids: {sorted(task_ids)}"
                )
            released_ports = []
            for task_id in task_ids:
                released_ports.extend(
                    _cdp_pool_manager.release_by_task(task_id)
                )

            logger.info(
                f"[WF-CLEANUP] Released {len(released_ports)} CDP browser(s), remaining: {_cdp_pool_manager.get_occupied_ports()}"
            )
        except Exception as e:
            logger.error(f"[WF-CLEANUP] Error clearing CDP pool: {e}")

        logger.info(
            f"[WF-CLEANUP] Cleanup completed, "
            f"{cleanup_count} agent(s) released"
        )

    def skip_gracefully(self) -> None:
        logger.info("=" * 80)
        logger.info(
            "⏭️  [WF-LIFECYCLE] skip_gracefully() CALLED",
            extra={"api_task_id": self.api_task_id, "workforce_id": id(self)},
        )
        logger.info(
            f"[WF-LIFECYCLE] Current state before skip_gracefully: "
            f"{self._state.name}, _running: {self._running}"
        )
        logger.info("=" * 80)
        super().skip_gracefully()
        logger.info(
            f"[WF-LIFECYCLE] ✅ super().skip_gracefully() completed, "
            f"new state: {self._state.name}, _running: {self._running}"
        )

    def pause(self) -> None:
        logger.info("=" * 80)
        logger.info(
            "⏸️  [WF-LIFECYCLE] pause() CALLED",
            extra={"api_task_id": self.api_task_id, "workforce_id": id(self)},
        )
        logger.info(
            f"[WF-LIFECYCLE] Current state before pause: "
            f"{self._state.name}, _running: {self._running}"
        )
        logger.info("=" * 80)
        super().pause()
        logger.info(
            f"[WF-LIFECYCLE] ✅ super().pause() completed, "
            f"new state: {self._state.name}, _running: {self._running}"
        )

    def resume(self) -> None:
        logger.info("=" * 80)
        logger.info(
            "▶️  [WF-LIFECYCLE] resume() CALLED",
            extra={"api_task_id": self.api_task_id, "workforce_id": id(self)},
        )
        logger.info(
            f"[WF-LIFECYCLE] Current state before resume: "
            f"{self._state.name}, _running: {self._running}"
        )
        logger.info("=" * 80)
        super().resume()
        logger.info(
            f"[WF-LIFECYCLE] ✅ super().resume() completed, "
            f"new state: {self._state.name}, _running: {self._running}"
        )

    async def cleanup(self) -> None:
        r"""Clean up resources when workforce is done"""
        try:
            # Clean up the task lock
            from app.service.task import delete_task_lock

            await delete_task_lock(self.api_task_id)
        except Exception as e:
            logger.error(f"Error cleaning up workforce resources: {e}")
