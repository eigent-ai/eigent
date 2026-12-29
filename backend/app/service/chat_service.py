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
import platform
from collections.abc import Awaitable
from functools import partial
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from camel.models import ModelProcessingError
from camel.societies.workforce.workforce import Workforce as BaseWorkforce
from camel.tasks import Task
from camel.toolkits import ToolkitMessageIntegration
from camel.types import ModelPlatformType
from camel.utils.stream_utils import (
    consume_response_content,
    consume_response_content_async,
    is_streaming_response,
)
from fastapi import Request
from inflection import titleize
from pydash import chain

from app.agent.agent_model import agent_model
from app.agent.factory import (
    browser_agent,
    developer_agent,
    document_agent,
    mcp_agent,
    multi_modal_agent,
    question_confirm_agent,
    task_summary_agent,
)
from app.agent.factory.remote_sub_agent import (
    attach_remote_sub_agent_if_enabled,
    remote_sub_agent_enabled,
)
from app.agent.listen_chat_agent import ListenChatAgent
from app.agent.prompt import (
    append_connected_app_mcp_notice,
    build_remote_sub_agent_planning_notice,
)
from app.agent.toolkit.human_toolkit import HumanToolkit
from app.agent.toolkit.note_taking_toolkit import NoteTakingToolkit
from app.agent.toolkit.skill_toolkit import SkillToolkit
from app.agent.toolkit.terminal_toolkit import (
    TerminalToolkit,
    construct_terminal_toolkit,
)
from app.agent.tools import get_mcp_tools, get_toolkits
from app.agent.utils import agent_current_time
from app.hands.interface import IHands
from app.memory import (
    build_durable_context_projection_for_task_lock,
    finalize_task_lock_run_memory,
)
from app.model.chat import Chat, NewAgent, Status, TaskContent, sse_json
from app.model.subscription_runtime import is_subscription_auth
from app.run_journal.context_projection import (
    ResumeContextError,
    build_project_execution_context_projection,
    is_explicit_resume_attempt,
    persist_context_projection_diagnostic,
)
from app.run_journal.runtime import get_default_run_journal
from app.run_runtime.admission import (
    abort_pending_warm_admission,
    activate_improve_admission,
    skip_targets_current_turn,
)
from app.run_runtime.coordinator import RunInterruptedError
from app.service.single_agent_service import (
    single_agent_solve,
    turn_error_payload,
)
from app.service.task import (
    Action,
    ActionDecomposeProgressData,
    ActionDecomposeTextData,
    ActionImproveData,
    ActionInstallMcpData,
    ActionNewAgent,
    ActionStartData,
    ActionTurnFailedData,
    Agents,
    TaskLock,
    delete_task_lock,
    notice_event_payload,
    set_current_task_id,
    write_file_event_payload,
)
from app.utils.agent_memory import (
    build_memory_context,
    estimate_memory_size,
    record_agent_memory_snapshot,
    record_workforce_memory_snapshot,
)
from app.utils.attachments import attachment_labels
from app.utils.event_loop_utils import set_main_event_loop
from app.utils.file_utils import get_working_directory, list_files
from app.utils.server.sync_step import sync_step
from app.utils.telemetry.workforce_metrics import WorkforceMetricsCallback
from app.utils.workforce import Workforce

logger = logging.getLogger("chat_service")

SUMMARY_TASK_NAME_MAX_LENGTH = 80
SUMMARY_TASK_SUMMARY_MAX_LENGTH = 240


async def _activate_improve_admission(
    task_lock: TaskLock,
    item: ActionImproveData,
    *,
    project_id: str,
) -> bool:
    return await activate_improve_admission(
        task_lock,
        item,
        project_id=project_id,
        logger=logger,
    )


def _truncate_summary_part(value: str, max_length: int) -> str:
    text = " ".join((value or "").replace("|", " ").split())
    if len(text) <= max_length:
        return text
    return text[: max_length - 3].rstrip() + "..."


def normalize_summary_task(
    summary_task_content: str,
    fallback_content: str = "",
) -> str:
    raw = " ".join((summary_task_content or "").split())
    if "|" in raw:
        raw_name, raw_summary = raw.split("|", 1)
    else:
        raw_name = "Task"
        raw_summary = raw

    name = _truncate_summary_part(
        raw_name or "Task",
        SUMMARY_TASK_NAME_MAX_LENGTH,
    )
    summary = _truncate_summary_part(
        raw_summary or fallback_content or name,
        SUMMARY_TASK_SUMMARY_MAX_LENGTH,
    )
    return f"{name or 'Task'}|{summary or name or 'Task'}"


async def _summarize_single_agent_task(
    options: Chat,
    question: str,
    task_id: str,
) -> str:
    """Generate Single Agent project metadata with Workforce semantics."""

    task = Task(
        content=question + options.summary_prompt,
        id=task_id,
    )
    try:
        summary_agent = task_summary_agent(options)
        return await asyncio.wait_for(
            summary_task(summary_agent, task),
            timeout=10,
        )
    except TimeoutError:
        logger.warning(
            "Single Agent summary_task timeout",
            extra={
                "project_id": options.project_id,
                "task_id": task_id,
            },
        )
    except Exception:
        logger.exception(
            "Single Agent task summary failed",
            extra={
                "project_id": options.project_id,
                "task_id": task_id,
            },
        )
    fallback_name = _truncate_summary_part(
        question,
        SUMMARY_TASK_NAME_MAX_LENGTH,
    )
    return normalize_summary_task(
        f"{fallback_name or 'Task'}|{question}",
        question,
    )


def _extract_stream_chunk_content(chunk: Any) -> str:
    """Return user-visible text from a streaming chunk.

    Some CAMEL streaming chunks carry planning text in ``reasoning_content``.
    Falling back to ``str(chunk)`` leaks internal ``BaseMessage(...)``
    representations to the UI, so only explicit text fields are displayable.
    """
    if chunk is None:
        return ""
    if isinstance(chunk, str):
        return chunk

    def message_text(message: Any) -> str:
        for attr in ("content", "reasoning_content"):
            value = getattr(message, attr, None)
            if isinstance(value, str) and value:
                return value
        return ""

    msg = getattr(chunk, "msg", None)
    content = message_text(msg)
    if content:
        return content

    msgs = getattr(chunk, "msgs", None)
    if msgs:
        contents = [
            item_content
            for item in msgs
            if (item_content := message_text(item))
        ]
        if contents:
            return "".join(contents)

    return ""


def format_task_context(
    task_data: dict, seen_files: set | None = None, skip_files: bool = False
) -> str:
    """Format structured task data into a readable context string.

    Args:
        task_data: Dictionary containing task content, result,
            and working directory
        seen_files: Optional set to track already-listed files
            and avoid duplicates (deprecated, use skip_files
            instead)
        skip_files: If True, skip the file listing entirely
    """
    context_parts = []

    if task_data.get("task_content"):
        context_parts.append(f"Previous Task: {task_data['task_content']}")

    if task_data.get("task_result"):
        context_parts.append(
            f"Previous Task Result: {task_data['task_result']}"
        )

    # Skip file listing if requested
    if not skip_files:
        working_directory = task_data.get("working_directory")
        if working_directory:
            try:
                generated_files = list_files(
                    working_directory,
                    base=working_directory,
                    skip_dirs={"node_modules", "__pycache__", "venv"},
                    skip_extensions=(".pyc", ".tmp"),
                    skip_prefix=".",
                )
                if seen_files is not None:
                    generated_files = [
                        p for p in generated_files if p not in seen_files
                    ]
                    seen_files.update(generated_files)
                if generated_files:
                    context_parts.append("Generated Files from Previous Task:")
                    for file_path in sorted(generated_files):
                        context_parts.append(f"  - {file_path}")
            except Exception as e:
                logger.warning(f"Failed to collect generated files: {e}")

    return "\n".join(context_parts)


def collect_previous_task_context(
    working_directory: str,
    previous_task_content: str,
    previous_task_result: str,
    previous_summary: str = "",
) -> str:
    """
    Collect context from previous task including content, result,
    summary, and generated files.

    Args:
        working_directory: The working directory to scan for generated files
        previous_task_content: The content of the previous task
        previous_task_result: The result/output of the previous task
        previous_summary: The summary of the previous task

    Returns:
        Formatted context string to prepend to new task
    """

    context_parts = []

    # Add previous task information
    context_parts.append("=== CONTEXT FROM PREVIOUS TASK ===\n")

    # Add previous task content
    if previous_task_content:
        context_parts.append(f"Previous Task:\n{previous_task_content}\n")

    # Add previous task summary
    if previous_summary:
        context_parts.append(f"Previous Task Summary:\n{previous_summary}\n")

    # Add previous task result
    if previous_task_result:
        context_parts.append(
            f"Previous Task Result:\n{previous_task_result}\n"
        )

    # Collect generated files from working directory (safe listing)
    try:
        generated_files = list_files(
            working_directory,
            base=working_directory,
            skip_dirs={"node_modules", "__pycache__", "venv"},
            skip_extensions=(".pyc", ".tmp"),
            skip_prefix=".",
        )
        if generated_files:
            context_parts.append("Generated Files from Previous Task:")
            for file_path in sorted(generated_files):
                context_parts.append(f"  - {file_path}")
            context_parts.append("")
    except Exception as e:
        logger.warning(f"Failed to collect generated files: {e}")

    context_parts.append("=== END OF PREVIOUS TASK CONTEXT ===\n")

    return "\n".join(context_parts)


def check_conversation_history_length(
    task_lock: TaskLock, max_length: int = 200000
) -> tuple[bool, int]:
    """
    Check if conversation history exceeds maximum length

    Returns:
        tuple: (is_exceeded, total_length)
    """
    if (
        not hasattr(task_lock, "conversation_history")
        or not task_lock.conversation_history
    ):
        return False, 0

    total_length = 0
    for entry in task_lock.conversation_history:
        total_length += len(entry.get("content", ""))
    total_length += estimate_memory_size(task_lock)

    is_exceeded = total_length > max_length

    if is_exceeded:
        logger.warning(
            f"Conversation history length {total_length} "
            f"exceeds maximum {max_length}"
        )

    return is_exceeded, total_length


def _trim_in_process_history(task_lock: TaskLock, keep_recent: int = 4) -> int:
    """Compact in-process conversation + agent snapshot history.

    Memory feature already persists the full transcript to
    ``~/.eigent/memory/<...>/conversation.jsonl`` at every Run end; the
    in-process ``conversation_history`` and ``agent_memory_history`` lists
    exist only to feed the next workforce turn's prompt. When they grow past
    the 200K-char guard we drop the older entries here and append a marker
    to ``memory_summary`` so subsequent prompts still know that earlier
    context exists (and where to recover it from).

    Returns the number of entries dropped across both lists. Returns 0 when
    nothing needed trimming, which lets callers distinguish "compaction
    bought us space" from "single turn alone is already over budget".
    """

    convo = getattr(task_lock, "conversation_history", None) or []
    snaps = getattr(task_lock, "agent_memory_history", None) or []
    dropped = 0
    if len(convo) > keep_recent:
        dropped += len(convo) - keep_recent
        task_lock.conversation_history = convo[-keep_recent:]
    if len(snaps) > keep_recent:
        dropped += len(snaps) - keep_recent
        task_lock.agent_memory_history = snaps[-keep_recent:]
    if dropped == 0:
        return 0
    marker = (
        f"\n[memory] Compacted {dropped} older in-process turn(s); the full "
        f"transcript is preserved in ~/.eigent/memory under this Project."
    )
    summary = getattr(task_lock, "memory_summary", "") or ""
    if marker.strip() not in summary:
        task_lock.memory_summary = (summary + marker).strip()
    logger.info(
        f"Compacted {dropped} in-process history entries; "
        f"conversation_history kept={len(task_lock.conversation_history)} "
        f"agent_memory_history kept={len(task_lock.agent_memory_history)}"
    )
    return dropped


def build_conversation_context(
    task_lock: TaskLock, header: str = "=== CONVERSATION HISTORY ==="
) -> str:
    """Build conversation context from task_lock history
    with files listed only once at the end.

    Args:
        task_lock: TaskLock containing conversation history
        header: Header text for the context section

    Returns:
        Formatted context string with task history
        and files listed once at the end
    """
    context = ""
    working_directories = set()  # Collect all unique working directories

    if task_lock.conversation_history:
        context = f"{header}\n"

        for entry in task_lock.conversation_history:
            if entry["role"] == "task_result":
                if isinstance(entry["content"], dict):
                    formatted_context = format_task_context(
                        entry["content"], skip_files=True
                    )
                    context += formatted_context + "\n\n"
                    if entry["content"].get("working_directory"):
                        working_directories.add(
                            entry["content"]["working_directory"]
                        )
                else:
                    context += entry["content"] + "\n"
            elif entry["role"] == "assistant":
                context += f"Assistant: {entry['content']}\n\n"

        if working_directories:
            all_generated_files: set[str] = set()
            for working_directory in working_directories:
                try:
                    files_list = list_files(
                        working_directory,
                        base=working_directory,
                        skip_dirs={"node_modules", "__pycache__", "venv"},
                        skip_extensions=(".pyc", ".tmp"),
                        skip_prefix=".",
                    )
                    all_generated_files.update(files_list)
                except Exception as e:
                    logger.warning(
                        "Failed to collect generated "
                        f"files from {working_directory}: {e}"
                    )

            if all_generated_files:
                context += "Generated Files from Previous Tasks:\n"
                for file_path in sorted(all_generated_files):
                    context += f"  - {file_path}\n"
                context += "\n"

        context += "\n"

    memory_context = build_memory_context(task_lock)
    if memory_context:
        context += memory_context

    return context


def _build_question_context(
    task_lock: TaskLock,
    project_context: str | None,
    *,
    header: str = "=== Previous Conversation ===",
    recovery_context: str | None = None,
) -> str:
    """Return the best available context for routing and direct answers.

    Explicit Resume uses the validated canonical projection shared by all
    initial Workforce calls. For ordinary questions, preserve legacy routing.

    A Project TaskLock is process-local, so its conversation history is empty
    after an app/backend restart even though the Renderer can rebuild prior
    Runs. Follow-up routing must therefore fall back to the persisted Project
    projection sent with the request instead of classifying an anaphoric
    prompt (for example, "optimize its lighting") in isolation.
    """

    if recovery_context is None:
        recovery_context = _build_workforce_resume_context(task_lock)
    if recovery_context is not None:
        return recovery_context

    in_process = build_conversation_context(task_lock, header=header)
    if getattr(task_lock, "conversation_history", None):
        return in_process

    durable = (project_context or "").strip()
    if not durable:
        return in_process
    return (
        f"{header}\n"
        f"{durable}\n"
        "=== End Previous Conversation ===\n\n"
        f"{in_process}"
    )


async def _answer_simple_question(
    agent: ListenChatAgent,
    *,
    question: str,
    context: str,
    reset_conversation: bool = False,
) -> str:
    """Generate one direct answer and fully consume streaming responses."""

    if reset_conversation:
        agent.reset()
    prompt = (
        f"{context}"
        f"User Query: {question}\n\n"
        "Provide a direct, helpful answer to this simple question."
    )
    response = await _run_agent_step(agent, prompt)
    content = _extract_agent_response_content(response)
    if not content:
        raise RuntimeError("simple answer model returned an empty response")
    return content


def build_context_for_workforce(
    task_lock: TaskLock,
    options: Chat | None = None,
    task_content: str | None = None,
) -> str:
    """Build context information for workforce.

    Prepends durable Project memory (from LocalMemoryStore) when available so
    Workforce recovers cross-restart context the same way Single Agent does
    via _build_single_agent_context. Durable and in-process history are
    alternative projections of the same facts; concatenating both duplicates
    prior turns and gives two components ownership of conversation state.
    """
    run_context = getattr(task_lock, "run_context", None)
    canonical_execution = ""
    execution_event_ids: tuple[str, ...] = ()
    project_id = getattr(run_context, "project_id", None)
    run_id = getattr(run_context, "run_id", None)
    if isinstance(project_id, str) and isinstance(run_id, str):
        try:
            execution_projection = build_project_execution_context_projection(
                get_default_run_journal(),
                project_id=project_id,
                current_run_id=run_id,
                current_attempt_id=getattr(run_context, "attempt_id", None),
            )
            canonical_execution = execution_projection.text
            execution_event_ids = execution_projection.source_event_ids
        except ResumeContextError:
            raise
        except Exception:
            logger.warning(
                "Canonical execution context unavailable; using Memory fallback",
                extra={"project_id": project_id, "run_id": run_id},
                exc_info=True,
            )
    memory_projection = build_durable_context_projection_for_task_lock(
        task_lock,
        mode="workforce_coordinator",
        current_user_prompt=task_content or "",
        include_conversation=not bool(canonical_execution),
    )
    durable = memory_projection.text if memory_projection is not None else None
    in_process = build_conversation_context(
        task_lock, header="=== CONVERSATION HISTORY ==="
    )

    def record_projection(projected_text: str) -> str:
        if isinstance(project_id, str) and isinstance(run_id, str):
            persist_context_projection_diagnostic(
                get_default_run_journal(),
                project_id=project_id,
                run_id=run_id,
                projected_text=projected_text,
                source_event_ids=execution_event_ids,
                source_memory_ids=(
                    memory_projection.source_memory_ids
                    if memory_projection is not None
                    else ()
                ),
            )
        return projected_text

    durable_parts = [
        part.strip()
        for part in (durable, canonical_execution)
        if isinstance(part, str) and part.strip()
    ]
    if durable_parts:
        projected = "\n\n".join(durable_parts) + "\n\n"
        return record_projection(projected)
    return record_projection(in_process)


def _build_workforce_resume_context(task_lock: TaskLock) -> str | None:
    """Validate recovery before any inference; fresh routing stays unchanged.

    The caller holds this projection for one admitted action and passes the
    same text to routing, direct answering, and coordinator decomposition.
    Never cache it on the reusable TaskLock across Attempts or Runs.
    """
    context = getattr(task_lock, "run_context", None)
    if not is_explicit_resume_attempt(
        get_default_run_journal(),
        attempt_id=getattr(context, "attempt_id", None),
        run_id=getattr(context, "run_id", None),
    ):
        return None
    return build_context_for_workforce(task_lock)


def _auto_starts_plan(request: Request) -> bool:
    """Whether this Task starts its workforce plan without the app.

    Set by the dispatcher for Tasks the Brain starts itself (``eigent run``,
    ``eigent send``). A header cannot set it.
    """

    return getattr(request.state, "auto_start_plan", False) is True


def _current_run_id(task_lock: TaskLock) -> str | None:
    return getattr(getattr(task_lock, "run_context", None), "run_id", None)


async def _report_turn_failure(
    task_lock: TaskLock, work: Awaitable[Any]
) -> None:
    """Run detached Workforce work and hand its failure to the Task loop.

    Nothing awaits this work. An error that stays inside it leaves the Run
    waiting forever for a step that will never come.
    """

    run_id = _current_run_id(task_lock)
    try:
        await work
    except Exception as e:
        await task_lock.put_queue(ActionTurnFailedData(error=e, run_id=run_id))


async def _release_failed_turn(
    task_lock: TaskLock, workforce: Workforce | None
) -> None:
    """Stop a failed turn's Workforce and drop its task lock.

    A cleanup error is only logged: it must not replace the error that ended
    the turn.
    """

    if workforce is not None:
        try:
            if workforce._running:
                # Eigent's own stop() also queues Action.end, which would
                # report the failed turn as finished.
                BaseWorkforce.stop(workforce)
            workforce.stop_gracefully()
        except Exception:
            logger.exception(
                "Failed to stop workforce after turn error",
                extra={"task_id": task_lock.id},
            )
    try:
        await delete_task_lock(task_lock.id)
    except Exception:
        logger.exception(
            "Failed to clean task lock after turn error",
            extra={"task_id": task_lock.id},
        )


@sync_step
async def step_solve(options: Chat, request: Request, task_lock: TaskLock):
    """Main task execution loop. Called when POST /chat endpoint
    is hit to start a new chat session.

    Processes task queue, manages workforce lifecycle, and streams
    responses back to the client via SSE.

    Args:
        options (Chat): Chat configuration containing task details and
            model settings.
        request (Request): FastAPI request object for client connection
            management.
        task_lock (TaskLock): Shared task state and queue for the project.

    Yields:
        SSE formatted responses for task progress, errors, and results
    """
    start_event_loop = True

    # Initialize task_lock attributes
    if not hasattr(task_lock, "conversation_history"):
        task_lock.conversation_history = []
    if not hasattr(task_lock, "agent_memory_history"):
        task_lock.agent_memory_history = []
    if not hasattr(task_lock, "memory_summary"):
        task_lock.memory_summary = ""
    if not hasattr(task_lock, "question_agent"):
        task_lock.question_agent = None
    if not hasattr(task_lock, "summary_generated"):
        task_lock.summary_generated = False

    # Create or reuse persistent question_agent
    if task_lock.question_agent is None:
        task_lock.question_agent = question_confirm_agent(options)
    else:
        hist_len = len(task_lock.conversation_history)
        logger.debug(
            f"Reusing existing question_agent with {hist_len} history entries"
        )

    question_agent = task_lock.question_agent

    # Other variables
    camel_task = None
    workforce = None
    workforce_options = options
    mcp = None
    summary_task_content = ""  # Track task summary
    loop_iteration = 0
    event_loop = asyncio.get_running_loop()
    sub_tasks: list[Task] = []

    # Phase 4: hands from ChannelSessionMiddleware (desktop=full, web=sandbox, etc.)
    hands = getattr(request.state, "hands", None)

    logger.info("=" * 80)
    logger.info(
        "🚀 [LIFECYCLE] step_solve STARTED",
        extra={"project_id": options.project_id, "task_id": options.task_id},
    )
    logger.info("=" * 80)
    logger.debug(
        "Step solve options",
        extra={
            "task_id": options.task_id,
            "model_platform": options.model_platform,
            "session_mode": options.session_mode,
        },
    )

    if options.session_mode == "single-agent":
        async for chunk in single_agent_solve(
            options,
            request,
            task_lock,
            hands=hands,
            summarize_task=partial(_summarize_single_agent_task, options),
        ):
            yield chunk
        return

    while True:
        loop_iteration += 1
        logger.debug(
            f"[LIFECYCLE] step_solve loop iteration #{loop_iteration}",
            extra={
                "project_id": options.project_id,
                "task_id": options.task_id,
            },
        )

        try:
            item = await task_lock.get_queue()
        except Exception as e:
            logger.error(
                "Error getting item from queue",
                extra={
                    "project_id": options.project_id,
                    "task_id": options.task_id,
                    "error": str(e),
                },
                exc_info=True,
            )
            # Continue waiting instead of breaking on queue error
            continue

        if isinstance(item, ActionImproveData):
            if not await _activate_improve_admission(
                task_lock,
                item,
                project_id=options.project_id,
            ):
                continue

        try:
            if item.action == Action.improve or start_event_loop:
                logger.info("=" * 80)
                logger.info(
                    "[NEW-QUESTION] Action.improve "
                    "received or start_event_loop",
                    extra={
                        "project_id": options.project_id,
                        "start_event_loop": start_event_loop,
                    },
                )
                wf_state = (
                    "None"
                    if workforce is None
                    else f"exists(id={id(workforce)})"
                )
                logger.info(
                    "[NEW-QUESTION] Current workforce"
                    f" state: workforce={wf_state}"
                )
                ct_state = (
                    "None"
                    if camel_task is None
                    else f"exists(id={camel_task.id})"
                )
                logger.info(
                    "[NEW-QUESTION] Current "
                    "camel_task state: "
                    f"camel_task={ct_state}"
                )
                logger.info("=" * 80)
                # from viztracer import VizTracer

                # tracer = VizTracer()
                # tracer.start()
                # Resolve once before routing (or the attachments shortcut).
                # Resume uses the controller's queued recovery instruction;
                # its original objective is already in canonical context.
                recovery_context = _build_workforce_resume_context(task_lock)
                if start_event_loop is True and recovery_context is None:
                    question = options.question
                    attaches_to_use = options.attaches
                    project_context = options.project_context
                    logger.info(
                        "[NEW-QUESTION] Initial question"
                        " from options.question: "
                        f"'{question[:100]}...'"
                    )
                else:
                    assert isinstance(item, ActionImproveData)
                    question = item.data.question
                    project_context = (
                        item.data.project_context or options.project_context
                    )
                    attaches_to_use = (
                        item.data.attaches
                        if item.data.attaches
                        else options.attaches
                    )
                    logger.info(
                        "[NEW-QUESTION] Follow-up "
                        "question from "
                        "ActionImproveData: "
                        f"'{question[:100]}...'"
                    )

                # Warm streams keep the initial Chat; factories need the
                # admitted task identity to use its immutable clock snapshot.
                workforce_options = options.model_copy(
                    update={
                        "task_id": getattr(item, "new_task_id", None)
                        or options.task_id
                    }
                )
                start_event_loop = False

                is_exceeded, total_length = check_conversation_history_length(
                    task_lock
                )
                if is_exceeded:
                    # The durable transcript on disk already has everything;
                    # drop older in-process turns and try again before we
                    # refuse the user's prompt.
                    dropped = _trim_in_process_history(task_lock)
                    if dropped:
                        is_exceeded, total_length = (
                            check_conversation_history_length(task_lock)
                        )
                if is_exceeded:
                    logger.error(
                        "Conversation history too long even after compaction",
                        extra={
                            "project_id": options.project_id,
                            "current_length": total_length,
                            "max_length": 200000,
                        },
                    )
                    ctx_msg = (
                        "This single turn is larger than the per-Run budget."
                        " Try breaking the prompt into smaller steps."
                    )
                    yield sse_json(
                        "context_too_long",
                        {
                            "message": ctx_msg,
                            "current_length": total_length,
                            "max_length": 200000,
                        },
                    )
                    finalize_task_lock_run_memory(
                        task_lock,
                        state="failed",
                        error="conversation_history_too_long",
                    )
                    continue

                # Determine task complexity: attachments
                # mean workforce, otherwise let agent decide
                is_complex_task: bool
                if len(attaches_to_use) > 0:
                    is_complex_task = True
                    logger.info(
                        "[NEW-QUESTION] Has attachments"
                        ", treating as complex task"
                    )
                else:
                    is_complex_task = await question_confirm(
                        question_agent,
                        question,
                        task_lock,
                        project_context=project_context,
                        recovery_context=recovery_context,
                    )
                    logger.info(
                        "[NEW-QUESTION] question_confirm"
                        " result: is_complex="
                        f"{is_complex_task}"
                    )

                if not is_complex_task:
                    logger.info(
                        "[NEW-QUESTION] Simple question"
                        ", providing direct answer "
                        "without workforce"
                    )
                    conv_ctx = _build_question_context(
                        task_lock,
                        project_context,
                        recovery_context=recovery_context,
                    )

                    try:
                        answer_content = await _answer_simple_question(
                            question_agent,
                            question=question,
                            context=conv_ctx,
                            reset_conversation=recovery_context is not None,
                        )

                        record_agent_memory_snapshot(
                            task_lock,
                            question_agent,
                            scope="question_agent",
                            task_id=options.task_id,
                            task_content=question,
                            task_result=answer_content,
                        )
                        task_lock.add_conversation("assistant", answer_content)
                        task_lock.status = Status.done
                        finalize_task_lock_run_memory(
                            task_lock,
                            state="done",
                            final_result=answer_content,
                        )

                        yield sse_json(
                            "wait_confirm",
                            {"content": answer_content, "question": question},
                        )
                    except Exception:
                        logger.exception("Error generating simple answer")
                        raise

                    # Clean up empty folder if it was created for this task
                    if (
                        hasattr(task_lock, "new_folder_path")
                        and task_lock.new_folder_path
                    ):
                        try:
                            folder_path = Path(task_lock.new_folder_path)
                            if folder_path.exists() and folder_path.is_dir():
                                # Check if folder is empty
                                if not any(folder_path.iterdir()):
                                    folder_path.rmdir()
                                    logger.info(
                                        "Cleaned up empty"
                                        " folder: "
                                        f"{folder_path}"
                                    )
                                    # Also clean up parent
                                    # project folder if empty
                                    project_folder = folder_path.parent
                                    if project_folder.exists() and not any(
                                        project_folder.iterdir()
                                    ):
                                        project_folder.rmdir()
                                        logger.info(
                                            "Cleaned up "
                                            "empty project"
                                            " folder: "
                                            f"{project_folder}"
                                        )
                                else:
                                    logger.info(
                                        "Folder not empty"
                                        ", keeping: "
                                        f"{folder_path}"
                                    )
                            # Reset the folder path
                            task_lock.new_folder_path = None
                        except Exception as e:
                            logger.error(f"Error cleaning up folder: {e}")
                else:
                    logger.info(
                        "[NEW-QUESTION] Complex task, "
                        "creating workforce and "
                        "decomposing"
                    )
                    # Update the sync_step with new task_id
                    if hasattr(item, "new_task_id") and item.new_task_id:
                        set_current_task_id(
                            options.project_id, item.new_task_id
                        )
                        task_lock.summary_generated = False

                    yield sse_json("confirmed", {"question": question})

                    context_for_coordinator = (
                        recovery_context
                        if recovery_context is not None
                        else build_context_for_workforce(task_lock, options)
                    )

                    # Check if workforce exists - reuse
                    # it; otherwise create new one
                    if workforce is not None:
                        logger.debug(
                            "[NEW-QUESTION] Reusing "
                            "existing workforce "
                            f"(id={id(workforce)})"
                        )
                    else:
                        logger.info(
                            "[NEW-QUESTION] Creating NEW workforce instance"
                        )
                        (workforce, mcp) = await construct_workforce(
                            workforce_options, hands=hands
                        )
                        for new_agent in options.new_agents:
                            workforce.add_single_agent_worker(
                                format_agent_description(new_agent),
                                await new_agent_model(
                                    new_agent, workforce_options, hands=hands
                                ),
                            )
                    task_lock.status = Status.confirmed

                    # Create camel_task for the question
                    clean_task_content = question + options.summary_prompt
                    camel_task = Task(
                        content=clean_task_content, id=options.task_id
                    )
                    if len(attaches_to_use) > 0:
                        # Name -> path, with unique names so a second
                        # same-named attachment is not dropped. Workers read
                        # these in place (the user_attachments notice).
                        camel_task.additional_info = attachment_labels(
                            attaches_to_use
                        )

                    # Stream decomposition in background
                    stream_state = {
                        "subtasks": [],
                        "seen_ids": set(),
                        "last_content": "",
                    }
                    state_holder: dict[str, Any] = {
                        "sub_tasks": [],
                        "summary_task": "",
                    }

                    def on_stream_batch(
                        new_tasks: list[Task], is_final: bool = False
                    ):
                        fresh_tasks = [
                            t
                            for t in new_tasks
                            if t.id not in stream_state["seen_ids"]
                        ]
                        for t in fresh_tasks:
                            stream_state["seen_ids"].add(t.id)
                        stream_state["subtasks"].extend(fresh_tasks)

                    def on_stream_text(chunk):
                        try:
                            accumulated_content = (
                                _extract_stream_chunk_content(chunk)
                            )
                            if not accumulated_content:
                                return
                            last_content = stream_state["last_content"]

                            # Calculate delta: new content
                            # not in the previous chunk
                            if accumulated_content.startswith(last_content):
                                delta_content = accumulated_content[
                                    len(last_content) :
                                ]
                            else:
                                delta_content = accumulated_content

                            stream_state["last_content"] = accumulated_content

                            if delta_content:
                                asyncio.run_coroutine_threadsafe(
                                    task_lock.put_queue(
                                        ActionDecomposeTextData(
                                            data={
                                                "project_id": options.project_id,
                                                "task_id": options.task_id,
                                                "content": delta_content,
                                            }
                                        )
                                    ),
                                    event_loop,
                                )
                        except Exception as e:
                            logger.warning(
                                f"Failed to stream decomposition text: {e}"
                            )

                    async def run_decomposition():
                        nonlocal summary_task_content
                        try:
                            sub_tasks = await asyncio.to_thread(
                                workforce.eigent_make_sub_tasks,
                                camel_task,
                                context_for_coordinator,
                                on_stream_batch,
                                on_stream_text,
                            )

                            if stream_state["subtasks"]:
                                sub_tasks = stream_state["subtasks"]
                            state_holder["sub_tasks"] = sub_tasks
                            logger.info(
                                "Task decomposed into "
                                f"{len(sub_tasks)} subtasks"
                            )
                            try:
                                task_lock.decompose_sub_tasks = sub_tasks
                            except Exception:
                                pass

                            # Generate task summary
                            summary_task_agent = task_summary_agent(options)
                            try:
                                summary_task_content = await asyncio.wait_for(
                                    summary_task(
                                        summary_task_agent, camel_task
                                    ),
                                    timeout=10,
                                )
                                task_lock.summary_generated = True
                            except TimeoutError:
                                logger.warning(
                                    "summary_task timeout",
                                    extra={
                                        "project_id": options.project_id,
                                        "task_id": options.task_id,
                                    },
                                )
                                task_lock.summary_generated = True
                                content_preview = getattr(
                                    camel_task, "content", ""
                                )
                                summary_task_content = normalize_summary_task(
                                    f"Task|{content_preview}",
                                    content_preview,
                                )
                            except Exception:
                                task_lock.summary_generated = True
                                content_preview = getattr(
                                    camel_task, "content", ""
                                )
                                summary_task_content = normalize_summary_task(
                                    f"Task|{content_preview}",
                                    content_preview,
                                )

                            state_holder["summary_task"] = summary_task_content
                            try:
                                task_lock.summary_task_content = (
                                    summary_task_content
                                )
                            except Exception:
                                pass

                            payload = {
                                "project_id": options.project_id,
                                "task_id": options.task_id,
                                "sub_tasks": tree_sub_tasks(
                                    camel_task.subtasks
                                ),
                                "delta_sub_tasks": tree_sub_tasks(sub_tasks),
                                "is_final": True,
                                "summary_task": summary_task_content,
                            }
                            await task_lock.put_queue(
                                ActionDecomposeProgressData(data=payload)
                            )
                        except Exception as e:
                            logger.error(
                                f"Error in background decomposition: {e}",
                                exc_info=True,
                            )
                            raise

                    bg_task = asyncio.create_task(
                        _report_turn_failure(task_lock, run_decomposition())
                    )
                    task_lock.add_background_task(bg_task)

            elif item.action == Action.update_task:
                assert camel_task is not None
                update_tasks = {item.id: item for item in item.data.task}
                # Use stored decomposition results if available
                if not sub_tasks:
                    sub_tasks = getattr(task_lock, "decompose_sub_tasks", [])
                sub_tasks = update_sub_tasks(sub_tasks, update_tasks)
                # Also update camel_task.subtasks
                # to remove deleted tasks
                # (used by to_sub_tasks)
                update_sub_tasks(camel_task.subtasks, update_tasks)
                # Add new tasks (with empty id)
                # to both camel_task and sub_tasks
                new_tasks = add_sub_tasks(camel_task, item.data.task)
                # Also add new tasks to sub_tasks so
                # workforce.eigent_start uses correct list
                sub_tasks.extend(new_tasks)
                # Save updated sub_tasks back to
                # task_lock so Action.start uses
                # the correct list
                task_lock.decompose_sub_tasks = sub_tasks
                summary_task_content_local = getattr(
                    task_lock, "summary_task_content", summary_task_content
                )
                yield to_sub_tasks(camel_task, summary_task_content_local)
            elif item.action == Action.add_task:
                # Check if this might be a misrouted second question
                if camel_task is None and workforce is None:
                    logger.error(
                        "Cannot add task: both "
                        "camel_task and workforce "
                        "are None for project "
                        f"{options.project_id}"
                    )
                    yield sse_json(
                        "error",
                        {
                            "message": "Cannot add task: task not "
                            "initialized. Please start"
                            " a task first."
                        },
                    )
                    continue

                assert camel_task is not None
                if workforce is None:
                    logger.error(
                        "Cannot add task: workforce"
                        " not initialized for "
                        "project "
                        f"{options.project_id}"
                    )
                    yield sse_json(
                        "error",
                        {
                            "message": "Workforce not initialized."
                            " Please start the task "
                            "first."
                        },
                    )
                    continue

                # Add task to the workforce queue
                workforce.add_task(
                    item.content, item.task_id, item.additional_info
                )

                returnData = {
                    "project_id": item.project_id,
                    "task_id": item.task_id or (len(camel_task.subtasks) + 1),
                }
                yield sse_json("add_task", returnData)
            elif item.action == Action.remove_task:
                if workforce is None:
                    logger.error(
                        "Cannot remove task: "
                        "workforce not initialized "
                        "for project "
                        f"{options.project_id}"
                    )
                    yield sse_json(
                        "error",
                        {
                            "message": "Workforce not initialized."
                            " Please start the task "
                            "first."
                        },
                    )
                    continue

                workforce.remove_task(item.task_id)
                returnData = {
                    "project_id": item.project_id,
                    "task_id": item.task_id,
                }
                yield sse_json("remove_task", returnData)
            elif item.action == Action.skip_task:
                if not skip_targets_current_turn(task_lock, item):
                    logger.info(
                        "Ignoring stop for a task that is no longer current"
                    )
                    continue
                if await abort_pending_warm_admission(task_lock):
                    yield sse_json(
                        "end",
                        "<summary>Task stopped</summary>Task stopped by user",
                    )
                    continue
                logger.info("=" * 80)
                logger.info(
                    "🛑 [LIFECYCLE] SKIP_TASK action "
                    "received (User clicked "
                    "Stop button)",
                    extra={
                        "project_id": options.project_id,
                        "item_project_id": item.project_id,
                    },
                )
                logger.info("=" * 80)

                # Prevent duplicate skip processing
                if task_lock.status == Status.done:
                    logger.warning(
                        "[LIFECYCLE] SKIP_TASK "
                        "received but task already "
                        "marked as done. Ignoring."
                    )
                    continue

                wf_match = (
                    workforce is not None
                    and item.project_id == options.project_id
                )
                if wf_match:
                    logger.info(
                        "[LIFECYCLE] Workforce exists"
                        f" (id={id(workforce)}), "
                        "state="
                        f"{workforce._state.name}, "
                        f"_running={workforce._running}"
                    )

                    # Stop workforce completely
                    logger.info("[LIFECYCLE] 🛑 Stopping workforce")
                    if workforce._running:
                        BaseWorkforce.stop(workforce)
                        logger.info(
                            "[LIFECYCLE] "
                            "BaseWorkforce.stop() "
                            "completed, state="
                            f"{workforce._state.name}, "
                            f"_running={workforce._running}"
                        )

                    workforce.stop_gracefully()
                    logger.info("[LIFECYCLE] ✅ Workforce stopped gracefully")

                    # Clear workforce to avoid state issues
                    # Next question will create fresh workforce
                    workforce = None
                    logger.info(
                        "[LIFECYCLE] Workforce set "
                        "to None, will be recreated"
                        " on next question"
                    )
                else:
                    logger.warning(
                        "[LIFECYCLE] Cannot skip: "
                        "workforce is None or "
                        "project_id mismatch"
                    )

                # Mark task as done and preserve context (like Action.end does)
                task_lock.status = Status.done
                end_message = (
                    "<summary>Task stopped</summary>Task stopped by user"
                )
                # Add to conversation history (like normal end does)
                if camel_task is not None:
                    task_content: str = camel_task.content
                    if "=== CURRENT TASK ===" in task_content:
                        task_content = task_content.split(
                            "=== CURRENT TASK ==="
                        )[-1].strip()
                else:
                    task_content: str = f"Task {options.task_id}"

                if workforce is not None:
                    record_workforce_memory_snapshot(
                        task_lock,
                        workforce,
                        task_id=camel_task.id
                        if camel_task
                        else options.task_id,
                        task_content=task_content,
                        task_result=end_message,
                    )

                task_lock.add_conversation(
                    "task_result",
                    {
                        "task_content": task_content,
                        "task_result": end_message,
                        "working_directory": get_working_directory(
                            options, task_lock
                        ),
                    },
                )
                finalize_task_lock_run_memory(
                    task_lock,
                    state="cancelled",
                    final_result=end_message,
                    summary=getattr(task_lock, "summary_task_content", ""),
                )

                from app.service.run_cancellation import (
                    cancel_current_turn_durable,
                )

                await cancel_current_turn_durable(task_lock)

                # Clear camel_task as well
                # (workforce is cleared, so
                # camel_task should be too)
                camel_task = None
                logger.info(
                    "[LIFECYCLE] Task marked as "
                    "done, workforce and "
                    "camel_task cleared, "
                    "ready for multi-turn"
                )

                # Send end event to frontend with
                # string format (matching normal
                # end event format)
                yield sse_json("end", end_message)
                logger.info("[LIFECYCLE] Sent 'end' SSE event to frontend")

                # Continue loop to accept new
                # questions (don't break, don't
                # delete task_lock)
            elif item.action == Action.start:
                # Check conversation history length before starting task
                is_exceeded, total_length = check_conversation_history_length(
                    task_lock
                )
                if is_exceeded:
                    dropped = _trim_in_process_history(task_lock)
                    if dropped:
                        is_exceeded, total_length = (
                            check_conversation_history_length(task_lock)
                        )
                if is_exceeded:
                    logger.error(
                        "Cannot start task: conversation history too long"
                        f" even after compaction ({total_length} chars)"
                        f" for project {options.project_id}"
                    )
                    ctx_msg = (
                        "This single turn is larger than the per-Run budget."
                        " Try breaking the prompt into smaller steps."
                    )
                    yield sse_json(
                        "context_too_long",
                        {
                            "message": ctx_msg,
                            "current_length": total_length,
                            "max_length": 200000,
                        },
                    )
                    finalize_task_lock_run_memory(
                        task_lock,
                        state="failed",
                        error="conversation_history_too_long",
                    )
                    continue

                if workforce is not None:
                    if workforce._state.name == "PAUSED":
                        # Resume paused workforce -
                        # subtasks should already
                        # be loaded
                        workforce.resume()
                        continue
                else:
                    continue

                task_lock.status = Status.processing
                if not sub_tasks:
                    sub_tasks = getattr(task_lock, "decompose_sub_tasks", [])
                task = asyncio.create_task(
                    _report_turn_failure(
                        task_lock, workforce.eigent_start(sub_tasks)
                    )
                )
                task_lock.add_background_task(task)
            elif item.action == Action.task_state:
                yield sse_json("task_state", item.data)
            elif item.action == Action.new_task_state:
                logger.info("=" * 80)
                logger.info(
                    "[LIFECYCLE] NEW_TASK_STATE action received (Multi-turn)",
                    extra={"project_id": options.project_id},
                )
                logger.info("=" * 80)

                # Log new task state details
                new_task_id = item.data.get("task_id", "unknown")
                new_task_state = item.data.get("state", "unknown")
                logger.info(
                    "[LIFECYCLE] New task details"
                    f": task_id={new_task_id}, "
                    f"state={new_task_state}"
                )

                if camel_task is None:
                    logger.error(
                        "NEW_TASK_STATE action "
                        "received but camel_task "
                        "is None for project "
                        f"{options.project_id}, "
                        f"task {new_task_id}"
                    )
                    yield sse_json(
                        "error",
                        {
                            "message": "Cannot process new task "
                            "state: current task not "
                            "initialized."
                        },
                    )
                    continue

                old_task_content: str = camel_task.content
                get_result = get_task_result_with_optional_summary
                old_task_result: str = await get_result(camel_task, options)

                old_task_content_clean: str = old_task_content
                if "=== CURRENT TASK ===" in old_task_content_clean:
                    old_task_content_clean = old_task_content_clean.split(
                        "=== CURRENT TASK ==="
                    )[-1].strip()

                if workforce is not None:
                    record_workforce_memory_snapshot(
                        task_lock,
                        workforce,
                        task_id=camel_task.id,
                        task_content=old_task_content_clean,
                        task_result=old_task_result,
                    )

                task_lock.add_conversation(
                    "task_result",
                    {
                        "task_content": old_task_content_clean,
                        "task_result": old_task_result,
                        "working_directory": get_working_directory(
                            options, task_lock
                        ),
                    },
                )

                new_task_content = item.data.get("content", "")

                if new_task_content:
                    import time

                    task_id = item.data.get(
                        "task_id", f"{int(time.time() * 1000)}-multi"
                    )
                    new_camel_task = Task(content=new_task_content, id=task_id)
                    if (
                        hasattr(camel_task, "additional_info")
                        and camel_task.additional_info
                    ):
                        new_camel_task.additional_info = (
                            camel_task.additional_info
                        )
                    camel_task = new_camel_task

                # Now trigger end of previous task using stored result
                yield sse_json("end", old_task_result)

                # Always yield new_task_state first - this is not optional
                yield sse_json("new_task_state", item.data)
                # Trigger Queue Removal
                yield sse_json(
                    "remove_task", {"task_id": item.data.get("task_id")}
                )

                # Then handle multi-turn processing
                if workforce is not None and new_task_content:
                    logger.info(
                        "[LIFECYCLE] Multi-turn: "
                        "workforce exists "
                        f"(id={id(workforce)}), "
                        "pausing for question "
                        "confirmation"
                    )
                    task_lock.status = Status.confirming
                    workforce.pause()
                    logger.info(
                        "[LIFECYCLE] Multi-turn: "
                        "workforce paused, state="
                        f"{workforce._state.name}"
                    )

                    try:
                        logger.info(
                            "[LIFECYCLE] Multi-turn: "
                            "calling question_confirm "
                            "for new task"
                        )
                        is_multi_turn_complex = await question_confirm(
                            question_agent,
                            new_task_content,
                            task_lock,
                            project_context=(
                                item.data.get("project_context")
                                if isinstance(item.data, dict)
                                else None
                            ),
                        )
                        logger.info(
                            "[LIFECYCLE] Multi-turn: "
                            "question_confirm result:"
                            " is_complex="
                            f"{is_multi_turn_complex}"
                        )

                        if not is_multi_turn_complex:
                            logger.info(
                                "[LIFECYCLE] Multi-turn: "
                                "task is simple, providing"
                                " direct answer without "
                                "workforce"
                            )
                            conv_ctx = _build_question_context(
                                task_lock,
                                (
                                    item.data.get("project_context")
                                    if isinstance(item.data, dict)
                                    else None
                                ),
                            )

                            try:
                                answer_content = await _answer_simple_question(
                                    question_agent,
                                    question=new_task_content,
                                    context=conv_ctx,
                                )

                                record_agent_memory_snapshot(
                                    task_lock,
                                    question_agent,
                                    scope="question_agent",
                                    task_id=options.task_id,
                                    task_content=new_task_content,
                                    task_result=answer_content,
                                )
                                task_lock.add_conversation(
                                    "assistant", answer_content
                                )
                                task_lock.status = Status.done
                                finalize_task_lock_run_memory(
                                    task_lock,
                                    state="done",
                                    final_result=answer_content,
                                )

                                # Send response to user
                                # (don't send confirmed
                                # if simple response)
                                yield sse_json(
                                    "wait_confirm",
                                    {
                                        "content": answer_content,
                                        "question": new_task_content,
                                    },
                                )
                            except Exception as e:
                                logger.exception(
                                    "Error generating simple answer in "
                                    "multi-turn"
                                )
                                yield sse_json(
                                    "error",
                                    {
                                        "message": "I encountered an error "
                                        "while processing your question.",
                                        "type": "simple_answer_failed",
                                    },
                                )
                                raise RuntimeError(
                                    "simple answer generation failed"
                                ) from e

                            logger.info(
                                "[LIFECYCLE] Multi-turn: "
                                "simple answer provided, "
                                "resuming workforce"
                            )
                            workforce.resume()
                            logger.info(
                                "[LIFECYCLE] Multi-turn: "
                                "workforce resumed, "
                                "continuing to next "
                                "iteration"
                            )
                            # Continue the main while loop,
                            # waiting for next action
                            continue

                        # Update the sync_step with new
                        # task_id before sending new
                        # task sse events
                        logger.info(
                            "[LIFECYCLE] Multi-turn: "
                            "task is complex, setting "
                            f"new task_id={task_id}"
                        )
                        set_current_task_id(options.project_id, task_id)

                        yield sse_json(
                            "confirmed", {"question": new_task_content}
                        )
                        task_lock.status = Status.confirmed

                        logger.info(
                            "[LIFECYCLE] Multi-turn: "
                            "building context for "
                            "workforce"
                        )
                        context_for_multi_turn = build_context_for_workforce(
                            task_lock, options
                        )

                        stream_state = {
                            "subtasks": [],
                            "seen_ids": set(),
                            "last_content": "",
                        }

                        def on_stream_batch(
                            new_tasks: list[Task], is_final: bool = False
                        ):
                            fresh_tasks = [
                                t
                                for t in new_tasks
                                if t.id not in stream_state["seen_ids"]
                            ]
                            for t in fresh_tasks:
                                stream_state["seen_ids"].add(t.id)
                            stream_state["subtasks"].extend(fresh_tasks)

                        def on_stream_text(chunk):
                            try:
                                accumulated_content = (
                                    _extract_stream_chunk_content(chunk)
                                )
                                if not accumulated_content:
                                    return
                                last_content = stream_state["last_content"]

                                if accumulated_content.startswith(
                                    last_content
                                ):
                                    delta_content = accumulated_content[
                                        len(last_content) :
                                    ]
                                else:
                                    delta_content = accumulated_content

                                stream_state["last_content"] = (
                                    accumulated_content
                                )

                                if delta_content:
                                    asyncio.run_coroutine_threadsafe(
                                        task_lock.put_queue(
                                            ActionDecomposeTextData(
                                                data={
                                                    "project_id": options.project_id,
                                                    "task_id": options.task_id,
                                                    "content": delta_content,
                                                }
                                            )
                                        ),
                                        event_loop,
                                    )
                            except Exception as e:
                                logger.warning(
                                    f"Failed to stream decomposition text: {e}"
                                )

                        wf = workforce
                        new_sub_tasks = await wf.handle_decompose_append_task(
                            camel_task,
                            reset=False,
                            coordinator_context=context_for_multi_turn,
                            on_stream_batch=on_stream_batch,
                            on_stream_text=on_stream_text,
                        )
                        if stream_state["subtasks"]:
                            new_sub_tasks = stream_state["subtasks"]
                        n = len(new_sub_tasks)
                        logger.info(
                            "[LIFECYCLE] Multi-turn: "
                            "task decomposed into "
                            f"{n} subtasks"
                        )

                        # Generate proper LLM summary
                        # for multi-turn tasks instead
                        # of hardcoded fallback
                        try:
                            multi_turn_summary_agent = task_summary_agent(
                                options
                            )
                            new_summary_content = await asyncio.wait_for(
                                summary_task(
                                    multi_turn_summary_agent, camel_task
                                ),
                                timeout=10,
                            )
                            logger.info(
                                "Generated LLM summary for multi-turn task",
                                extra={"project_id": options.project_id},
                            )
                        except TimeoutError:
                            logger.warning(
                                "Multi-turn summary_task timeout",
                                extra={
                                    "project_id": options.project_id,
                                    "task_id": task_id,
                                },
                            )
                            # Fallback to descriptive but not generic summary
                            task_content_for_summary = new_task_content
                            new_summary_content = normalize_summary_task(
                                f"Follow-up Task|{task_content_for_summary}",
                                task_content_for_summary,
                            )
                        except Exception as e:
                            logger.error(
                                "Error generating multi-turn "
                                f"task summary: {e}"
                            )
                            # Fallback to descriptive but not generic summary
                            task_content_for_summary = new_task_content
                            new_summary_content = normalize_summary_task(
                                f"Follow-up Task|{task_content_for_summary}",
                                task_content_for_summary,
                            )

                        # Emit final subtasks once when
                        # decomposition is complete
                        final_payload = {
                            "project_id": options.project_id,
                            "task_id": options.task_id,
                            "sub_tasks": tree_sub_tasks(camel_task.subtasks),
                            "delta_sub_tasks": tree_sub_tasks(new_sub_tasks),
                            "is_final": True,
                            "summary_task": new_summary_content,
                        }
                        await task_lock.put_queue(
                            ActionDecomposeProgressData(data=final_payload)
                        )

                        # Update the context with new task data
                        sub_tasks = new_sub_tasks
                        summary_task_content = new_summary_content

                    except Exception as e:
                        import traceback

                        logger.error(
                            f"[TRACE] Traceback: {traceback.format_exc()}"
                        )
                        # Continue with existing context if decomposition fails
                        yield sse_json(
                            "error",
                            {"message": f"Failed to process task: {str(e)}"},
                        )
                else:
                    if workforce is None:
                        logger.warning(
                            "[TRACE] Workforce is None "
                            "- this might be the issue"
                        )
                    if not new_task_content:
                        logger.warning("[TRACE] No new task content provided")
            elif item.action == Action.create_agent:
                yield sse_json("create_agent", item.data)
            elif item.action == Action.activate_agent:
                yield sse_json("activate_agent", item.data)
            elif item.action == Action.deactivate_agent:
                yield sse_json("deactivate_agent", dict(item.data))
            elif item.action == Action.request_usage:
                yield sse_json("request_usage", dict(item.data))
            elif item.action == Action.assign_task:
                yield sse_json("assign_task", item.data)
            elif item.action == Action.activate_toolkit:
                yield sse_json("activate_toolkit", item.data)
            elif item.action == Action.deactivate_toolkit:
                yield sse_json("deactivate_toolkit", item.data)
            elif item.action == Action.write_file:
                yield sse_json("write_file", write_file_event_payload(item))
            elif item.action == Action.ask:
                yield sse_json("ask", item.data)
            elif item.action == Action.notice:
                yield sse_json("notice", notice_event_payload(item))
            elif item.action == Action.search_mcp:
                yield sse_json("search_mcp", item.data)
            elif item.action == Action.install_mcp:
                if mcp is None:
                    logger.error(
                        "Cannot install MCP: mcp "
                        "agent not initialized for "
                        "project "
                        f"{options.project_id}"
                    )
                    yield sse_json(
                        "error",
                        {
                            "message": "MCP agent not initialized."
                            " Please start a complex "
                            "task first."
                        },
                    )
                    continue
                task = asyncio.create_task(install_mcp(mcp, item))
                task_lock.add_background_task(task)
            elif item.action == Action.terminal:
                yield sse_json(
                    "terminal",
                    {
                        "output": item.data,
                        "process_task_id": item.process_task_id,
                    },
                )
            elif item.action == Action.pause:
                if workforce is not None:
                    workforce.pause()
                    logger.info(
                        f"Workforce paused for project {options.project_id}"
                    )
                else:
                    logger.warning(
                        "Cannot pause: workforce is "
                        "None for project "
                        f"{options.project_id}"
                    )
            elif item.action == Action.resume:
                if workforce is not None:
                    workforce.resume()
                    logger.info(
                        f"Workforce resumed for project {options.project_id}"
                    )
                else:
                    logger.warning(
                        "Cannot resume: workforce "
                        "is None for project "
                        f"{options.project_id}"
                    )
            elif item.action == Action.decompose_text:
                yield sse_json("decompose_text", item.data)
            elif item.action == Action.decompose_progress:
                yield sse_json("to_sub_tasks", item.data)
                if item.data.get("is_final") and _auto_starts_plan(request):
                    # The app starts a final plan with POST /task/{id}/start.
                    # A Task the Brain started itself has no app to do that.
                    await task_lock.put_queue(ActionStartData())
            elif item.action == Action.new_agent:
                if workforce is not None:
                    workforce.pause()
                    workforce.add_single_agent_worker(
                        format_agent_description(item),
                        await new_agent_model(
                            item, workforce_options, hands=hands
                        ),
                    )
                    workforce.resume()
            elif item.action == Action.timeout:
                logger.info("=" * 80)
                logger.info(
                    "[LIFECYCLE] TIMEOUT action "
                    "received for project "
                    f"{options.project_id}, "
                    f"task {options.task_id}"
                )
                logger.info(f"[LIFECYCLE] Timeout data: {item.data}")
                logger.info("=" * 80)

                # Send timeout error to frontend
                timeout_message = item.data.get(
                    "message", "Task execution timeout"
                )
                in_flight = item.data.get("in_flight_tasks", 0)
                pending = item.data.get("pending_tasks", 0)
                timeout_seconds = item.data.get("timeout_seconds", 0)

                yield sse_json(
                    "error",
                    {
                        "message": timeout_message,
                        "type": "timeout",
                        "details": {
                            "in_flight_tasks": in_flight,
                            "pending_tasks": pending,
                            "timeout_seconds": timeout_seconds,
                        },
                    },
                )

            elif item.action == Action.end:
                logger.info("=" * 80)
                logger.info(
                    "[LIFECYCLE] END action "
                    "received for project "
                    f"{options.project_id}, "
                    f"task {options.task_id}"
                )
                logger.info(
                    "[LIFECYCLE] camel_task "
                    f"exists: {camel_task is not None}"
                    ", current status: "
                    f"{task_lock.status}, workforce"
                    f" exists: {workforce is not None}"
                )
                if workforce is not None:
                    logger.info(
                        "[LIFECYCLE] Workforce state"
                        " at END: _state="
                        f"{workforce._state.name}"
                        ", _running="
                        f"{workforce._running}"
                    )
                logger.info("=" * 80)

                # Prevent duplicate end processing
                if task_lock.status == Status.done:
                    logger.warning(
                        "[LIFECYCLE] END action "
                        "received but task already "
                        "marked as done. Ignoring "
                        "duplicate END action."
                    )
                    continue

                if camel_task is None:
                    logger.warning(
                        "END action received but "
                        "camel_task is None for "
                        "project "
                        f"{options.project_id}, "
                        f"task {options.task_id}. "
                        "This may indicate multiple "
                        "END actions or improper "
                        "task lifecycle management."
                    )
                    # Use item data as final result
                    # if camel_task is None
                    final_result: str = (
                        str(item.data) if item.data else "Task completed"
                    )
                else:
                    get_result = get_task_result_with_optional_summary
                    final_result: str = await get_result(camel_task, options)

                task_lock.status = Status.done

                # Handle task content - use fallback if camel_task is None
                if camel_task is not None:
                    task_content: str = camel_task.content
                    if "=== CURRENT TASK ===" in task_content:
                        task_content = task_content.split(
                            "=== CURRENT TASK ==="
                        )[-1].strip()
                else:
                    task_content: str = f"Task {options.task_id}"

                if workforce is not None:
                    record_workforce_memory_snapshot(
                        task_lock,
                        workforce,
                        task_id=camel_task.id
                        if camel_task
                        else options.task_id,
                        task_content=task_content,
                        task_result=final_result,
                    )

                task_lock.add_conversation(
                    "task_result",
                    {
                        "task_content": task_content,
                        "task_result": final_result,
                        "working_directory": get_working_directory(
                            options, task_lock
                        ),
                    },
                )
                finalize_task_lock_run_memory(
                    task_lock,
                    state="done",
                    final_result=final_result,
                    summary=getattr(task_lock, "summary_task_content", ""),
                )

                yield sse_json("end", final_result)

                if workforce is not None:
                    logger.info(
                        "[LIFECYCLE] Calling "
                        "workforce.stop_gracefully()"
                        " for project "
                        f"{options.project_id}, "
                        f"workforce id={id(workforce)}"
                    )
                    workforce.stop_gracefully()
                    logger.info(
                        "[LIFECYCLE] Workforce "
                        "stopped gracefully for "
                        "project "
                        f"{options.project_id}"
                    )
                    workforce = None
                    logger.info("[LIFECYCLE] Workforce set to None")
                else:
                    logger.warning(
                        "[LIFECYCLE] Workforce "
                        "already None at end "
                        "action for project "
                        f"{options.project_id}"
                    )

                camel_task = None
                logger.info("[LIFECYCLE] camel_task set to None")

                if question_agent is not None:
                    question_agent.reset()
                    logger.info(
                        "[LIFECYCLE] question_agent"
                        " reset for project "
                        f"{options.project_id}"
                    )
            elif item.action == Action.supplement:
                # Check if this might be a misrouted second question
                if camel_task is None:
                    logger.warning(
                        "SUPPLEMENT action received "
                        "but camel_task is None for "
                        f"project {options.project_id}"
                    )
                    yield sse_json(
                        "error",
                        {
                            "message": "Cannot supplement task: "
                            "task not initialized. "
                            "Please start a task "
                            "first."
                        },
                    )
                    continue
                else:
                    task_lock.status = Status.processing
                    camel_task.add_subtask(
                        Task(
                            content=item.data.question,
                            id=f"{camel_task.id}.{len(camel_task.subtasks)}",
                        )
                    )
                    if workforce is not None:
                        task = asyncio.create_task(
                            _report_turn_failure(
                                task_lock,
                                workforce.eigent_start(camel_task.subtasks),
                            )
                        )
                        task_lock.add_background_task(task)
            elif item.action == Action.turn_failed:
                if (
                    item.run_id != _current_run_id(task_lock)
                    or task_lock.status == Status.done
                ):
                    logger.info(
                        "Ignoring a failure from a Task that already ended"
                    )
                    continue
                raise item.error
            elif item.action == Action.budget_not_enough:
                if workforce is not None:
                    workforce.pause()
                yield sse_json(
                    Action.budget_not_enough, {"message": "budget not enouth"}
                )
            elif item.action == Action.stop:
                if await abort_pending_warm_admission(task_lock):
                    await delete_task_lock(task_lock.id)
                    break
                logger.info("=" * 80)
                logger.info(
                    "[LIFECYCLE] STOP action received"
                    " for project "
                    f"{options.project_id}"
                )
                logger.info("=" * 80)
                if workforce is not None:
                    logger.info(
                        "[LIFECYCLE] Workforce exists "
                        f"(id={id(workforce)}), "
                        f"_running={workforce._running}"
                        ", _state="
                        f"{workforce._state.name}"
                    )
                    if workforce._running:
                        logger.info(
                            "[LIFECYCLE] Calling "
                            "workforce.stop() because"
                            " _running=True"
                        )
                        workforce.stop()
                        logger.info("[LIFECYCLE] workforce.stop() completed")
                    logger.info(
                        "[LIFECYCLE] Calling workforce.stop_gracefully()"
                    )
                    workforce.stop_gracefully()
                    logger.info(
                        "[LIFECYCLE] Workforce stopped"
                        " for project "
                        f"{options.project_id}"
                    )
                else:
                    logger.warning(
                        "[LIFECYCLE] Workforce is None"
                        " at stop action for project"
                        f" {options.project_id}"
                    )
                finalize_task_lock_run_memory(
                    task_lock,
                    state="cancelled",
                    final_result="<summary>Task stopped</summary>Task stopped by user",
                )
                from app.service.run_cancellation import (
                    cancel_current_turn_durable,
                )

                await cancel_current_turn_durable(task_lock)
                logger.info("[LIFECYCLE] Deleting task lock")
                await delete_task_lock(task_lock.id)
                logger.info(
                    "[LIFECYCLE] Task lock deleted, breaking out of loop"
                )
                break
            else:
                logger.warning(f"Unknown action: {item.action}")
        except Exception as e:
            if isinstance(
                e, ModelProcessingError
            ) and "Budget has been exceeded" in str(e):
                logger.warning(
                    "Budget exceeded for task "
                    f"{options.task_id}, action: "
                    f"{item.action}"
                )
                # workforce decompose task don't use
                # ListenAgent, this need return sse
                if workforce is not None:
                    workforce.pause()
                yield sse_json(
                    Action.budget_not_enough, {"message": "budget not enouth"}
                )
                continue

            logger.error(
                f"Workforce turn failed for task {options.task_id}, "
                f"action {item.action}: {e}",
                exc_info=True,
            )
            # The error ends this turn, exactly as in Single Agent. Raising it
            # lets the coordinator record the Run as failed or interrupted; a
            # loop that kept waiting could only end as stopped by the user.
            error_payload = turn_error_payload(e)
            task_lock.status = Status.confirming
            finalize_task_lock_run_memory(
                task_lock,
                state=(
                    "interrupted" if error_payload["retryable"] else "failed"
                ),
                error=str(e),
            )
            # Routing fails before any other step names the Run, and a follow-up
            # shares the stream of the finished Run before it.
            yield sse_json(
                "error",
                {**error_payload, "task_id": _current_run_id(task_lock)},
            )
            await _release_failed_turn(task_lock, workforce)
            if error_payload["retryable"]:
                raise RunInterruptedError(
                    str(e), reason=error_payload["reason"]
                ) from e
            raise


async def install_mcp(
    mcp: ListenChatAgent,
    install_mcp: ActionInstallMcpData,
):
    mcp_keys = list(install_mcp.data.get("mcpServers", {}).keys())
    logger.info(f"Installing MCP tools: {mcp_keys}")
    try:
        mcp.add_tools(await get_mcp_tools(install_mcp.data))
        logger.info("MCP tools installed successfully")
    except Exception as e:
        logger.error(f"Error installing MCP tools: {e}", exc_info=True)
        raise


def to_sub_tasks(task: Task, summary_task_content: str):
    logger.info("[TO-SUB-TASKS] 📋 Creating to_sub_tasks SSE event")
    logger.info(
        f"[TO-SUB-TASKS] task.id={task.id}"
        f", summary={summary_task_content[:50]}"
        f"..., subtasks_count="
        f"{len(task.subtasks)}"
    )
    result = sse_json(
        "to_sub_tasks",
        {
            "summary_task": summary_task_content,
            "sub_tasks": tree_sub_tasks(task.subtasks),
        },
    )
    logger.info("[TO-SUB-TASKS] ✅ to_sub_tasks SSE event created")
    return result


def tree_sub_tasks(sub_tasks: list[Task], depth: int = 0):
    if depth > 5:
        return []

    result = (
        chain(sub_tasks)
        .filter(lambda x: x.content != "")
        .map(
            lambda x: {
                "id": x.id,
                "content": x.content,
                "state": x.state,
                "subtasks": tree_sub_tasks(x.subtasks, depth + 1),
            }
        )
        .value()
    )

    return result


def update_sub_tasks(
    sub_tasks: list[Task], update_tasks: dict[str, TaskContent], depth: int = 0
):
    if depth > 5:  # limit the depth of the recursion
        return []

    i = 0
    while i < len(sub_tasks):
        item = sub_tasks[i]
        if item.id in update_tasks:
            item.content = update_tasks[item.id].content
            update_sub_tasks(item.subtasks, update_tasks, depth + 1)
            i += 1
        else:
            sub_tasks.pop(i)
    return sub_tasks


def add_sub_tasks(
    camel_task: Task, update_tasks: list[TaskContent]
) -> list[Task]:
    """Add new tasks (with empty id) to camel_task
    and return the list of added tasks."""
    added_tasks = []
    for item in update_tasks:
        if item.id == "":
            new_task = Task(
                content=item.content,
                id=f"{camel_task.id}.{len(camel_task.subtasks) + 1}",
            )
            camel_task.add_subtask(new_task)
            added_tasks.append(new_task)
    return added_tasks


async def question_confirm(
    agent: ListenChatAgent,
    prompt: str,
    task_lock: TaskLock | None = None,
    *,
    project_context: str | None = None,
    recovery_context: str | None = None,
) -> bool:
    """Simple question confirmation - returns True
    for complex tasks, False for simple questions."""

    context_prompt = ""
    if task_lock:
        if recovery_context is None:
            recovery_context = _build_workforce_resume_context(task_lock)
        context_prompt = _build_question_context(
            task_lock,
            project_context,
            recovery_context=recovery_context,
        )

    if recovery_context is not None:
        # A warm routing agent may retain the prior Attempt. The next direct
        # answer also resets before receiving this projection, exactly once.
        reset = getattr(agent, "reset", None)
        if callable(reset):
            reset()

    full_prompt = f"""{context_prompt}User Query: {prompt}

Determine if this user query is a complex task or a simple question.

**Complex task** (answer "yes"): Requires tools, code execution, \
file operations, multi-step planning, or creating/modifying content
- Examples: "create a file", "search for X", \
"implement feature Y", "write code", "analyze data"

**Simple question** (answer "no"): Can be answered directly \
with knowledge or conversation history, no action needed
- Examples: greetings ("hello", "hi"), \
fact queries ("what is X?"), clarifications, status checks

A follow-up that asks you to inspect, review, optimize, fix, or modify an \
existing Project artifact is a complex task, even when it is phrased as a \
question. If the intent is ambiguous but may require reading files or using \
tools, answer "yes".

Answer only "yes" or "no". Do not provide any explanation.

Is this a complex task? (yes/no):"""

    try:
        resp = await _run_agent_step(agent, full_prompt)

        content = _extract_agent_response_content(resp)
        if not content:
            logger.warning(
                "No response from agent, defaulting to complex task"
            )
            return True

        normalized = content.strip().lower()
        is_complex = "yes" in normalized

        result_str = "complex task" if is_complex else "simple question"
        logger.info(
            f"Question confirm result: {result_str}",
            extra={"response": content, "is_complex": is_complex},
        )

        return is_complex

    except Exception as e:
        logger.error(f"Error in question_confirm: {e}")
        raise


async def summary_task(agent: ListenChatAgent, task: Task) -> str:
    prompt = f"""The user's task is:
---
{task.to_string()}
---
Your instructions are:
1.  Come up with a short and descriptive name for this task, max {SUMMARY_TASK_NAME_MAX_LENGTH} characters.
2.  Create a concise summary of the task's main points and objectives, max {SUMMARY_TASK_SUMMARY_MAX_LENGTH} characters.
3.  Return the task name and the summary, separated by a vertical bar (|).

Example format: "Task Name|This is the summary of the task."
Do not include any other text or formatting. Keep the output on one line.
"""
    logger.debug("Generating task summary", extra={"task_id": task.id})
    try:
        res = await _run_agent_step(agent, prompt)
        summary = normalize_summary_task(
            _extract_agent_response_content(res) or "",
            getattr(task, "content", ""),
        )
        logger.info("Task summary generated", extra={"summary": summary})
        return summary
    except Exception as e:
        logger.error(
            "Error generating task summary",
            extra={"error": str(e)},
            exc_info=True,
        )
        raise


async def summary_subtasks_result(agent: ListenChatAgent, task: Task) -> str:
    """
    Summarize the aggregated results from all subtasks into a concise summary.

    Args:
        agent: The summary agent to use
        task: The main task containing subtasks and their aggregated results

    Returns:
        A concise summary of all subtask results
    """
    subtasks_info = ""
    for i, subtask in enumerate(task.subtasks, 1):
        subtasks_info += f"\n**Subtask {i}**\n"
        subtasks_info += f"Description: {subtask.content}\n"
        subtasks_info += f"Result: {subtask.result or 'No result'}\n"
        subtasks_info += "---\n"

    prompt = f"""You are a professional summarizer. \
Summarize the results of the following subtasks.

Main Task: {task.content}

Subtasks (with descriptions and results):
---
{subtasks_info}
---

Instructions:
1. Provide a concise summary of what was accomplished
2. Highlight key findings or outputs from each subtask
3. Mention any important files created or actions taken
4. Use bullet points or sections for clarity
5. DO NOT repeat the task name in your summary - go straight to the results
6. Keep it professional but conversational

Summary:
"""

    res = await _run_agent_step(agent, prompt)
    summary = _extract_agent_response_content(res) or ""

    logger.info(
        "Generated subtasks summary for "
        f"task {task.id} with "
        f"{len(task.subtasks)} subtasks"
    )

    return summary


def _extract_agent_response_content(resp) -> str | None:
    if resp is None:
        return None

    msg = getattr(resp, "msg", None)
    if msg is not None:
        content = getattr(msg, "content", None)
        if content:
            return content

    msgs = getattr(resp, "msgs", None)
    if msgs:
        first = msgs[0]
        content = getattr(first, "content", None)
        if content:
            return content

    return None


def _response_with_content(resp, content: str):
    if not content:
        return resp

    msg = getattr(resp, "msg", None)
    if msg is not None:
        try:
            msg.content = content
            return resp
        except Exception:
            pass

    msgs = getattr(resp, "msgs", None)
    if msgs:
        try:
            msgs[0].content = content
            return resp
        except Exception:
            pass

    msg = SimpleNamespace(content=content)
    return SimpleNamespace(
        msg=msg,
        msgs=[msg],
        info=getattr(resp, "info", {}),
    )


async def _materialize_agent_step_result(result):
    if asyncio.iscoroutine(result):
        result = await result

    if not is_streaming_response(result):
        return result

    from camel.agents.chat_agent import AsyncStreamingChatAgentResponse

    if isinstance(result, AsyncStreamingChatAgentResponse):
        response, content = await consume_response_content_async(result)
    else:
        response, content = await asyncio.to_thread(
            consume_response_content,
            result,
        )

    return _response_with_content(response, content)


async def _run_agent_step(agent: ListenChatAgent, prompt: str):
    """Run one model step with backward-compatible priority.

    Some call sites and tests still stub synchronous ``step`` while newer paths
    provide ``astep``. Prefer ``step`` when available to preserve existing
    behavior, but run it off the event loop because real model calls are
    blocking. Fall back to ``astep``.
    """
    step_fn = getattr(agent, "step", None)
    if callable(step_fn):
        result = await asyncio.to_thread(step_fn, prompt)
        return await _materialize_agent_step_result(result)

    astep_fn = getattr(agent, "astep", None)
    if callable(astep_fn):
        return await _materialize_agent_step_result(astep_fn(prompt))

    raise AttributeError("Agent has neither step nor astep")


def _render_subtask_report(task: Task, *, is_failure: bool) -> str:
    """Build a per-subtask report.

    Used in two places:
    - Partial-failure aggregation when Workforce stops on a failed subtask --
      ``task.result`` is often empty there and the UI would otherwise render
      nothing. ``is_failure=True`` adds the warning banner.
    - Successful single-subtask fallback when Workforce leaves ``task.result``
      empty even though the lone subtask succeeded. ``is_failure=False``
      keeps the banner off so the user does not see a misleading
      "partially failed" header on a healthy run.
    """

    def _state_name(state: object) -> str:
        if state is None:
            return "UNKNOWN"
        return str(getattr(state, "name", state) or "UNKNOWN")

    def _is_failed(state: object) -> bool:
        return "fail" in _state_name(state).lower()

    subtasks = list(task.subtasks or [])
    lines: list[str] = []
    if is_failure:
        lines.append(
            "⚠️ Task partially failed — showing the subtasks that did finish:"
        )
        lines.append("")
    for idx, subtask in enumerate(subtasks, 1):
        state = getattr(subtask, "state", None)
        state_label = _state_name(state)
        emoji = "❌" if _is_failed(state) else "✅"
        content = str(getattr(subtask, "content", "") or "").strip()
        sub_result = str(getattr(subtask, "result", "") or "").strip()
        lines.append(f"{emoji} **Subtask {idx} ({state_label})**")
        if content:
            preview = content if len(content) <= 200 else content[:200] + "…"
            lines.append(f"_Task:_ {preview}")
        if sub_result:
            lines.append("")
            lines.append(sub_result)
        else:
            lines.append("_No output captured._")
        lines.append("")
    parent_result = str(task.result or "").strip()
    if parent_result:
        lines.append("---")
        lines.append("**Overall task result**")
        lines.append("")
        lines.append(parent_result)
    return "\n".join(lines).rstrip() + "\n"


async def get_task_result_with_optional_summary(
    task: Task, options: Chat
) -> str:
    """
    Get the task result, with LLM summary if there are multiple subtasks.

    Args:
        task: The task to get result from
        options: Chat options for creating summary agent

    Returns:
        The task result (summarized if multiple subtasks, raw otherwise)
    """
    result = str(task.result or "")

    def _is_failed_state(state) -> bool:
        if state is None:
            return False
        state_name = getattr(state, "name", str(state))
        return "fail" in str(state_name).lower()

    has_failed_subtask = any(
        _is_failed_state(getattr(subtask, "state", None))
        for subtask in (task.subtasks or [])
    )

    if has_failed_subtask:
        logger.info(
            "Task %s has failed subtasks, concatenating per-subtask results",
            task.id,
        )
        return _render_subtask_report(task, is_failure=True)

    if task.subtasks and len(task.subtasks) > 1:
        logger.info(
            f"Task {task.id} has "
            f"{len(task.subtasks)} subtasks, "
            "generating summary"
        )
        try:
            summary_agent = task_summary_agent(options)
            summarized_result = await summary_subtasks_result(
                summary_agent, task
            )
            result = summarized_result
            logger.info(f"Successfully generated summary for task {task.id}")
        except Exception as e:
            logger.error(f"Failed to generate summary for task {task.id}: {e}")
    elif task.subtasks and len(task.subtasks) == 1:
        logger.info(f"Task {task.id} has only 1 subtask, skipping LLM summary")
        if result and "--- Subtask" in result and "Result ---" in result:
            parts = result.split("Result ---", 1)
            if len(parts) > 1:
                result = parts[1].strip()
        if not result.strip():
            # Workforce sometimes leaves task.result empty even when the lone
            # subtask succeeded -- the user then sees a "Done 1" task card with
            # no body text and memory skips the assistant turn. Fall back to
            # the per-subtask render so the UI always gets something.
            logger.info(
                "Task %s has empty task.result; falling back to subtask render",
                task.id,
            )
            result = _render_subtask_report(task, is_failure=False)

    return result


async def construct_workforce(
    options: Chat,
    hands: IHands | None = None,
) -> tuple[Workforce, ListenChatAgent]:
    """Construct a workforce with all required agents.

    This function creates all agents in PARALLEL to minimize startup time.
    Sync functions are run in thread pool, async functions
    are awaited concurrently.

    When hands is passed, base agents add tools based on Brain capabilities:
    hands.can_execute_terminal(), hands.can_use_browser(), etc. determine whether terminal/browser hands are enabled.
    """
    logger.debug(
        "construct_workforce started",
        extra={"project_id": options.project_id, "task_id": options.task_id},
    )

    # Store main event loop reference for thread-safe async task scheduling
    # This allows agent_model() to schedule tasks
    # when called from worker threads
    set_main_event_loop(asyncio.get_running_loop())

    working_directory = get_working_directory(options)
    remote_sub_agent_planning_notice = (
        build_remote_sub_agent_planning_notice()
        if remote_sub_agent_enabled(options, working_directory)
        else ""
    )

    # ========================================================================
    # Define agent creation functions
    # ========================================================================

    def _create_coordinator_and_task_agents() -> list[ListenChatAgent]:
        """Create coordinator and task agents (sync, runs in thread pool)."""
        return [
            agent_model(
                key,
                prompt,
                options,
                [],
            )
            for key, prompt in {
                Agents.coordinator_agent: f"""
You are a helpful coordinator.
- You are now working in system {platform.system()} with architecture
{platform.machine()} at working directory \
`{working_directory}`. All local file operations \
must occur here, but you can access files from any \
place in the file system. For all file system \
operations, you MUST use absolute paths to ensure \
precision and avoid ambiguity.
The current date is {agent_current_time(options)}. \
For any date-related tasks, you MUST use this as \
the current date.
{remote_sub_agent_planning_notice}
            """,
                Agents.task_agent: f"""
You are a helpful task planner.
- You are now working in system {platform.system()} with architecture
{platform.machine()} at working directory \
`{working_directory}`. All local file operations \
must occur here, but you can access files from any \
place in the file system. For all file system \
operations, you MUST use absolute paths to ensure \
precision and avoid ambiguity.
The current date is {agent_current_time(options)}. \
For any date-related tasks, you MUST use this as \
the current date.
{remote_sub_agent_planning_notice}
        """,
            }.items()
        ]

    def _create_new_worker_agent() -> ListenChatAgent:
        """Create new worker agent (sync, runs in thread pool)."""
        message_integration = ToolkitMessageIntegration(
            message_handler=HumanToolkit(
                options.project_id, Agents.new_worker_agent
            ).send_message_to_user
        )
        note_toolkit = NoteTakingToolkit(
            options.project_id,
            agent_name=Agents.new_worker_agent,
            working_directory=working_directory,
        )
        note_toolkit = message_integration.register_toolkits(note_toolkit)
        skill_toolkit = SkillToolkit(
            options.project_id,
            Agents.new_worker_agent,
            working_directory=working_directory,
            user_id=options.skill_config_user_id(),
        )
        tools = [
            *HumanToolkit.get_can_use_tools(
                options.project_id, Agents.new_worker_agent
            ),
            *note_toolkit.get_tools(),
            *skill_toolkit.get_tools(),
        ]
        tool_names = [
            HumanToolkit.toolkit_name(),
            NoteTakingToolkit.toolkit_name(),
            SkillToolkit.toolkit_name(),
        ]
        system_message = f"""
        You are a helpful assistant.
- You are now working in system {platform.system()} with architecture
{platform.machine()} at working directory \
`{working_directory}`. All local file operations \
must occur here, but you can access files from any \
place in the file system. For all file system \
operations, you MUST use absolute paths to ensure \
precision and avoid ambiguity.
The current date is {agent_current_time(options)}. \
For any date-related tasks, you MUST use this as \
the current date.
        """
        system_message = attach_remote_sub_agent_if_enabled(
            options=options,
            agent_name=Agents.new_worker_agent,
            working_directory=working_directory,
            tools=tools,
            tool_names=tool_names,
            system_message=system_message,
            local_tool_description="local note, terminal, or skill tools",
            message_integration=message_integration,
        )
        return agent_model(
            Agents.new_worker_agent,
            system_message,
            options,
            tools,
            tool_names=tool_names,
        )

    # ========================================================================
    # Execute all agent creations in PARALLEL
    # ========================================================================

    try:
        # asyncio.gather runs all coroutines concurrently
        # asyncio.to_thread runs sync functions in
        # thread pool without blocking event loop
        results = await asyncio.gather(
            asyncio.to_thread(_create_coordinator_and_task_agents),
            asyncio.to_thread(_create_new_worker_agent),
            asyncio.to_thread(partial(browser_agent, options, hands=hands)),
            developer_agent(options, hands=hands),
            document_agent(options, hands=hands),
            asyncio.to_thread(
                partial(multi_modal_agent, options, hands=hands)
            ),
            mcp_agent(options),
        )
    except Exception as e:
        logger.error(
            f"Failed to create agents in parallel: {e}", exc_info=True
        )
        raise
    # Unpack results
    (
        coord_task_agents,
        new_worker_agent,
        searcher,
        developer,
        documenter,
        multi_modaler,
        mcp,
    ) = results

    coordinator_agent, task_agent = coord_task_agents

    # ========================================================================
    # Create Workforce instance and add workers (must be sequential)
    # ========================================================================

    try:
        model_platform_enum = ModelPlatformType(options.model_platform.lower())
    except (ValueError, AttributeError):
        model_platform_enum = None

    # Create workforce metrics callback for workforce analytics
    workforce_metrics = WorkforceMetricsCallback(
        project_id=options.project_id, task_id=options.task_id
    )
    use_native_structured_output = (
        model_platform_enum == ModelPlatformType.OPENAI
        and not is_subscription_auth(options)
    )

    workforce = Workforce(
        options.project_id,
        "A workforce",
        graceful_shutdown_timeout=3,
        share_memory=False,
        coordinator_agent=coordinator_agent,
        task_agent=task_agent,
        new_worker_agent=new_worker_agent,
        use_structured_output_handler=not use_native_structured_output,
    )

    # Register workforce metrics callback
    workforce._callbacks.append(workforce_metrics)
    workforce.add_single_agent_worker(
        "Developer Agent: A master-level coding assistant with a powerful "
        "terminal. It can write and execute code, manage files, automate "
        "desktop tasks, and solve complex technical challenges.",
        developer,
    )
    workforce.add_single_agent_worker(
        "Browser Agent: Can search the web, extract webpage content, "
        "simulate browser actions, and provide relevant information to "
        "solve the given task.",
        searcher,
    )
    workforce.add_single_agent_worker(
        "Document Agent: A document processing assistant skilled in creating "
        "and modifying a wide range of file formats. It can generate "
        "text-based files/reports (Markdown, JSON, YAML, HTML), "
        "office documents (Word, PDF), presentations (PowerPoint), and "
        "data files (Excel, CSV).",
        documenter,
    )
    workforce.add_single_agent_worker(
        "Multi-Modal Agent: A specialist in media processing. It can "
        "analyze images and audio, transcribe speech, download videos, and "
        "generate new images from text prompts.",
        multi_modaler,
    )

    return workforce, mcp


def format_agent_description(agent_data: NewAgent | ActionNewAgent) -> str:
    r"""Format a comprehensive agent description including name, tools, and
    description.
    """
    description_parts = [f"{agent_data.name}:"]

    # Add description if available
    if hasattr(agent_data, "description") and agent_data.description:
        description_parts.append(agent_data.description.strip())
    else:
        description_parts.append("A specialized agent")

    # Add tools information
    tool_names = []
    if hasattr(agent_data, "tools") and agent_data.tools:
        for tool in agent_data.tools:
            tool_names.append(titleize(tool))

    if hasattr(agent_data, "mcp_tools") and agent_data.mcp_tools:
        for mcp_server in agent_data.mcp_tools.get("mcpServers", {}).keys():
            tool_names.append(titleize(mcp_server))

    if tool_names:
        description_parts.append(
            f"with access to {', '.join(tool_names)} tools : <{tool_names}>"
        )

    return " ".join(description_parts)


async def new_agent_model(
    data: NewAgent | ActionNewAgent,
    options: Chat,
    hands: IHands | None = None,
):
    logger.info(
        "Creating new agent",
        extra={
            "agent_name": data.name,
            "project_id": options.project_id,
            "task_id": options.task_id,
        },
    )
    logger.debug(
        "New agent data",
        extra={
            "agent_name": data.name,
            "tools": list(data.tools),
            "has_mcp_tools": bool(data.mcp_tools),
            "has_custom_model_config": (
                getattr(data, "custom_model_config", None) is not None
            ),
        },
    )
    working_directory = get_working_directory(options)
    tool_names = []
    requested_tools = [
        item for item in data.tools if item != "remote_sub_agent_toolkit"
    ]
    tools = [
        *await get_toolkits(
            requested_tools, data.name, options.project_id, hands=hands
        )
    ]
    for item in requested_tools:
        tool_names.append(titleize(item))
    # Add terminal_toolkit when terminal hand is available
    if hands is None or hands.can_execute_terminal():
        # Setting up the Task venv touches the disk; keep it off the loop.
        terminal_toolkit = await construct_terminal_toolkit(
            TerminalToolkit,
            options.project_id,
            agent_name=data.name,
            working_directory=working_directory,
            safe_mode=True,
            clone_current_env=True,
        )
        tools.extend(terminal_toolkit.get_tools())
        tool_names.append(titleize("terminal_toolkit"))
    if data.mcp_tools is not None:
        tools = [*tools, *await get_mcp_tools(data.mcp_tools, hands=hands)]
        for item in data.mcp_tools["mcpServers"].keys():
            tool_names.append(titleize(item))
    for item in tools:
        logger.debug(f"Agent {data.name} tool: {item.func.__name__}")
    logger.info(
        f"Agent {data.name} created with {len(tools)} tools: {tool_names}"
    )
    # Enhanced system message with platform information
    enhanced_description = f"""{data.description}
- You are now working in system {platform.system()} with architecture
{platform.machine()} at working directory \
`{working_directory}`. All local file operations \
must occur here, but you can access files from any \
place in the file system. For all file system \
operations, you MUST use absolute paths to ensure \
precision and avoid ambiguity.
The current date is {agent_current_time(options)}. \
For any date-related tasks, you MUST use this as \
the current date.
"""
    enhanced_description = append_connected_app_mcp_notice(
        enhanced_description
    )
    message_integration = ToolkitMessageIntegration(
        message_handler=HumanToolkit(
            options.project_id, data.name
        ).send_message_to_user
    )
    enhanced_description = attach_remote_sub_agent_if_enabled(
        options=options,
        agent_name=data.name,
        working_directory=working_directory,
        tools=tools,
        tool_names=tool_names,
        system_message=enhanced_description,
        local_tool_description="local custom-agent tools or terminal actions",
        message_integration=message_integration,
    )

    # Pass per-agent custom model config if available
    custom_model_config = getattr(data, "custom_model_config", None)
    return agent_model(
        data.name,
        enhanced_description,
        options,
        tools,
        tool_names=tool_names,
        custom_model_config=custom_model_config,
    )
