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

"""Durable Run read and replay endpoints.

Live RuntimeHandle notifications are wake-ups only. Every event returned to a
client is reread from SQLite by sequence, so reconnect correctness never
depends on an in-memory queue.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from collections.abc import Mapping, Sequence
from contextlib import suppress
from dataclasses import asdict
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from app.auth import allow_cli_token, require_local_control_principal
from app.auth.cli_access import cli_scope_enabled
from app.auth.local_control import ChatPrincipal
from app.permission_policy import (
    PermissionPolicyService,
    literal_resource_pattern,
    persistent_rule_resource,
)
from app.permission_policy.runtime import (
    approval_input_key,
    deliver_released_approvals,
)
from app.run_journal import (
    CommittedRunEvent,
    IdempotencyConflictError,
    InvalidRunTransitionError,
    OptimisticConcurrencyError,
    RunNotFoundError,
    RunRecord,
    SQLiteRunJournal,
    UnsafeResumeError,
    get_default_run_journal,
)
from app.run_journal.models import (
    EffectiveEnvironmentSpecRecord,
    RunAttemptRecord,
    latest_environment_attempt,
)
from app.run_journal.transitions import (
    ATTEMPT_ACTIVE_STATES,
    RUN_TERMINAL_STATES,
)
from app.run_policy import (
    RunTimeoutPolicy,
    TimeoutOutcome,
    TimeoutScope,
    ToolSafetyClass,
)
from app.run_runtime import (
    RunExecutionError,
    SubscriberLaggedError,
    get_default_run_coordinator,
)
from app.run_runtime.tool_checkpoint import build_tool_display_projection
from app.workspace_git.content import ContentRepositoryError
from app.workspace_runtime.entry_guard import guard_legacy_execution_entry
from app.workspace_runtime.runtime import get_default_execution_service

router = APIRouter(dependencies=[Depends(require_local_control_principal)])


def _request_principal(request: Request) -> Any:
    return getattr(request.state, "local_control_principal", None)


logger = logging.getLogger("run_controller")

_EVENT_PAGE_SIZE = 500
_DEFAULT_HEARTBEAT_SECONDS = 15.0
_TERMINAL_EVENT_TYPES = {
    "run.completed",
    "run.failed",
    "run.cancelled",
    "run.deadline_reached",
}


class ResumeRunBody(BaseModel):
    request_id: str = Field(min_length=1)
    reason: str = Field(default="explicit_resume", min_length=1)


class ForkRunBody(BaseModel):
    request_id: str = Field(min_length=1)
    new_run_id: str = Field(
        default_factory=lambda: str(uuid.uuid4()), min_length=1
    )


class CancelRunBody(BaseModel):
    request_id: str = Field(min_length=1)
    reason: str = Field(default="explicit_cancel", min_length=1)


class RunSignalBody(BaseModel):
    signal_type: str = Field(min_length=1)
    signal_id: str = Field(
        default_factory=lambda: str(uuid.uuid4()), min_length=1
    )
    payload: dict[str, Any] = Field(default_factory=dict)


class InteractionDecisionBody(BaseModel):
    decision_request_id: str = Field(min_length=1)
    decision: dict[str, Any]
    expected_version: int = Field(ge=0)
    action_digest: str | None = None
    actor_type: str = "user"
    actor_id: str | None = None
    source: str = "desktop"
    continue_active_attempt: bool = True


def _event_payload(
    event: CommittedRunEvent,
    *,
    project_id: str,
    origin: str,
) -> dict[str, Any]:
    return {
        "schema_version": 1,
        "event_id": event.event_id,
        "project_id": project_id,
        "run_id": event.run_id,
        # Keep the legacy key during the renderer migration while exposing the
        # transport-neutral contract consumed by RunDomainEventIngress.
        "sequence": event.sequence,
        "run_sequence": event.sequence,
        "run_version": event.run_version,
        "event_type": event.event_type,
        "legacy_step": event.legacy_step,
        "payload": event.payload,
        "created_at": event.created_at,
        "occurred_at": event.created_at,
        "origin": origin,
    }


def _sse(
    event: str,
    data: dict[str, Any],
    *,
    event_id: int | None = None,
) -> str:
    lines = []
    if event_id is not None:
        lines.append(f"id: {event_id}")
    lines.append(f"event: {event}")
    lines.append(
        "data: " + json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    )
    return "\n".join(lines) + "\n\n"


def _is_terminal(event: CommittedRunEvent | None) -> bool:
    if event is None:
        return False
    if event.event_type == "assistant.final":
        # This typed result carries legacy_step=end only so old UI projectors
        # can render it. The Coordinator's run.completed event owns the
        # lifecycle transition and must remain observable on this stream.
        return False
    return (
        event.legacy_step == "end" or event.event_type in _TERMINAL_EVENT_TYPES
    )


async def _read_events(
    run_id: str,
    *,
    after_sequence: int,
    limit: int,
) -> list[CommittedRunEvent]:
    return await asyncio.to_thread(
        get_default_run_journal().list_events,
        run_id,
        after_sequence=after_sequence,
        limit=limit,
    )


async def _durable_event_stream(
    run_id: str,
    *,
    project_id: str,
    origin: str,
    after_sequence: int,
    heartbeat_seconds: float = _DEFAULT_HEARTBEAT_SECONDS,
):
    """Subscribe first, then drain SQLite; sequence is the dedupe boundary."""

    coordinator = get_default_run_coordinator()
    subscription = await coordinator.attach_if_running(run_id)
    pending_notification: asyncio.Task[str] | None = None
    cursor = after_sequence
    last_event: CommittedRunEvent | None = None
    runtime_error: str | None = None
    subscriber_lagged = False
    replay_caught_up = False

    try:
        while True:
            while True:
                events = await _read_events(
                    run_id,
                    after_sequence=cursor,
                    limit=_EVENT_PAGE_SIZE,
                )
                if not events:
                    break
                for event in events:
                    cursor = event.sequence
                    last_event = event
                    yield _sse(
                        "run_event",
                        _event_payload(
                            event,
                            project_id=project_id,
                            origin=origin,
                        ),
                        event_id=event.sequence,
                    )
                if len(events) < _EVENT_PAGE_SIZE:
                    break

            if not replay_caught_up:
                # This marker is deliberately not a canonical Run event. It
                # lets the application-owned ingress distinguish replayed
                # SQLite facts from subsequently arriving live facts without
                # guessing from timing. Legacy EventSource consumers ignore
                # unknown event names.
                replay_caught_up = True
                yield _sse(
                    "replay_caught_up",
                    {"run_id": run_id, "after_sequence": cursor},
                )

            if subscription is None:
                if subscriber_lagged:
                    yield _sse(
                        "replay_required",
                        {"run_id": run_id, "after_sequence": cursor},
                    )
                elif runtime_error is not None:
                    yield _sse(
                        "runtime_error",
                        {
                            "run_id": run_id,
                            "after_sequence": cursor,
                            "message": runtime_error,
                        },
                    )
                elif not _is_terminal(last_event):
                    yield _sse(
                        "runtime_detached",
                        {
                            "run_id": run_id,
                            "after_sequence": cursor,
                            "message": "No live consumer; explicit resume may be required.",
                        },
                    )
                return

            if pending_notification is None:
                pending_notification = asyncio.create_task(
                    subscription.__anext__()
                )
            done, _ = await asyncio.wait(
                {pending_notification},
                timeout=heartbeat_seconds,
                return_when=asyncio.FIRST_COMPLETED,
            )
            if not done:
                yield _sse(
                    "heartbeat",
                    {"run_id": run_id, "after_sequence": cursor},
                )
                continue

            try:
                pending_notification.result()
            except StopAsyncIteration:
                subscription = None
            except SubscriberLaggedError:
                subscriber_lagged = True
                subscription = None
            except RunExecutionError:
                logger.warning(
                    "Run execution stream detached after runtime failure",
                    extra={"run_id": run_id},
                )
                runtime_error = "Run execution stopped unexpectedly."
                subscription = None
            finally:
                pending_notification = None
    finally:
        if (
            pending_notification is not None
            and not pending_notification.done()
        ):
            pending_notification.cancel()
            with suppress(asyncio.CancelledError):
                await pending_notification
        if subscription is not None:
            await subscription.aclose()


async def _load_run_or_404(run_id: str):
    run = await asyncio.to_thread(get_default_run_journal().get_run, run_id)
    if run is None:
        raise HTTPException(
            status_code=404, detail=f"Run {run_id!r} not found"
        )
    return run


UserWaits = Mapping[str, Sequence[tuple[float, float | None]]]


def _user_wait_seconds(
    waits: Sequence[tuple[float, float | None]], *, start: float, end: float
) -> float:
    """Return how long the union of ``waits`` covers ``[start, end]``.

    Overlapping waits, e.g. parallel workers asking at once, count once. An
    open wait (no end yet) lasts until ``end``.
    """

    clipped = sorted(
        (
            max(wait_start, start),
            min(end if wait_end is None else wait_end, end),
        )
        for wait_start, wait_end in waits
    )
    covered = 0.0
    cursor = start
    for wait_start, wait_end in clipped:
        wait_start = max(wait_start, cursor)
        if wait_end > wait_start:
            covered += wait_end - wait_start
            cursor = wait_end
    return covered


def _user_waits_by_attempt(interactions: list[Any]) -> UserWaits:
    """Group already loaded HumanInteractions as ``list_attempt_user_waits``."""

    waits: dict[str, list[tuple[float, float | None]]] = {}
    for interaction in interactions:
        if interaction.attempt_id is not None:
            waits.setdefault(interaction.attempt_id, []).append(
                (interaction.created_at, interaction.resolved_at)
            )
    return waits


def _total_attempt_elapsed_ms(
    attempts: list[Any], *, now: float, user_waits: UserWaits | None = None
) -> int:
    """Return how long a Run's attempts worked, leaving out user waits.

    Each Attempt counts from its start to its end, or to ``now`` while it is
    live, minus the time it spent waiting for an approval or for an answer
    to a question (``user_waits``, keyed by attempt id). An open wait lasts
    until ``now``, so an Attempt that is waiting for the user reports a value
    that does not grow. ``elapsed_active_ms`` only advances on heartbeats
    while running, so it is only the fallback for legacy rows that never
    recorded an end. Startup recovery ends every active Attempt, so a live
    one never spans a process-down interval. Summing each attempt separately
    deliberately excludes the offline interval between an interruption and a
    later Resume.
    """

    waits_by_attempt = user_waits or {}
    total = 0
    for attempt in attempts:
        if attempt.ended_at is not None:
            end = attempt.ended_at
        elif attempt.status in ATTEMPT_ACTIVE_STATES:
            end = now
        else:
            total += max(0, int(attempt.elapsed_active_ms))
            continue
        waited = _user_wait_seconds(
            waits_by_attempt.get(attempt.attempt_id, ()),
            start=attempt.started_at,
            end=end,
        )
        total += max(0, round((end - attempt.started_at - waited) * 1000))
    return total


async def _unsafe_resume_blockers(
    journal: SQLiteRunJournal, run: RunRecord
) -> list[dict[str, Any]]:
    """Name the Tool calls an explicit Resume of this Run refuses to replay.

    Derived from the same fail-closed rule as Resume admission. Only an
    interrupted Run offers Resume, so every other state reports none.
    """
    if run.status != "interrupted":
        return []
    calls = await asyncio.to_thread(
        journal.list_unsafe_resume_blockers, run.run_id
    )
    return [
        {
            "tool_call_id": call.tool_call_id,
            "tool_name": call.tool_name,
            "display_title": build_tool_display_projection(
                tool_name=call.tool_name,
                request=call.request,
                status=call.status,
            ).title,
        }
        for call in calls
    ]


def _resolved_model_for_attempt(
    spec: EffectiveEnvironmentSpecRecord | None,
    attempt: RunAttemptRecord | None,
) -> dict[str, str] | None:
    """Expose only the model identity from an attempt's immutable binding."""

    if spec is None or attempt is None:
        return None
    if spec.owner_type == "run":
        expected_owner = attempt.run_id
    elif spec.owner_type == "run_attempt":
        expected_owner = attempt.attempt_id
    else:
        return None
    if (
        spec.owner_id != expected_owner
        or spec.environment_spec_id != attempt.environment_spec_id
        or spec.environment_spec_digest != attempt.environment_spec_digest
    ):
        return None
    return spec.bound_model()


@router.get("/runs")
@allow_cli_token("read")
async def list_project_runs(
    project_id: str = Query(min_length=1),
    status: Annotated[list[str] | None, Query()] = None,
    limit: int = Query(default=20, ge=1, le=100),
):
    """Return canonical Run state for the main Desktop Project UI."""

    # Local SQLite is the Desktop read authority and must remain available
    # while the independent CloudSyncWorker repairs its replica in the
    # background. Awaiting the account-wide bootstrap here made the first
    # Project open wait on every Cloud Project (often for many seconds), even
    # when this Project was already fully durable on disk.
    from app.run_sync.runtime import (
        is_default_cloud_history_bootstrap_pending,
        notify_default_cloud_sync_worker,
    )

    notify_default_cloud_sync_worker()
    journal = get_default_run_journal()
    runs = await asyncio.to_thread(
        journal.list_runs,
        project_id=project_id,
        statuses=tuple(status) if status else None,
        limit=limit,
    )
    items: list[dict[str, Any]] = []
    user_waits = await asyncio.to_thread(
        journal.list_attempt_user_waits, [run.run_id for run in runs]
    )
    now = time.time()
    attempts_by_run = await asyncio.to_thread(
        journal.list_attempts_for_runs, [run.run_id for run in runs]
    )
    bound_attempts = {
        run_id: latest_environment_attempt(attempts)
        for run_id, attempts in attempts_by_run.items()
    }
    specs = await asyncio.to_thread(
        journal.get_effective_environment_specs,
        [
            attempt.environment_spec_id
            for attempt in bound_attempts.values()
            if attempt is not None and attempt.environment_spec_id is not None
        ],
    )
    for run in runs:
        attempts = attempts_by_run[run.run_id]
        bound_attempt = bound_attempts[run.run_id]
        items.append(
            {
                **asdict(run),
                "latest_attempt": (asdict(attempts[-1]) if attempts else None),
                "resolved_model": _resolved_model_for_attempt(
                    specs.get(bound_attempt.environment_spec_id)
                    if bound_attempt
                    else None,
                    bound_attempt,
                ),
                "total_attempt_elapsed_ms": (
                    _total_attempt_elapsed_ms(
                        attempts, now=now, user_waits=user_waits
                    )
                    if attempts
                    else None
                ),
                "unsafe_resume_blockers": await _unsafe_resume_blockers(
                    journal, run
                ),
            }
        )
    return {
        "project_id": project_id,
        "runs": items,
        "cloud_restore_pending": (
            is_default_cloud_history_bootstrap_pending()
        ),
    }


@router.get("/runs/active")
async def active_local_execution():
    """One local registry read across every Space and Session.

    A Run that is still being admitted has no Attempt yet, so the journal
    alone cannot tell it apart from a row a refused admission left behind.
    """
    if get_default_run_coordinator().has_admission_in_progress():
        return {"active": True}
    service = get_default_execution_service()
    active = await asyncio.to_thread(
        get_default_run_journal().has_active_local_execution,
        admission_owner_id=service.owner_id if service is not None else None,
    )
    return {"active": active}


@router.get("/runs/attention")
@allow_cli_token("read")
async def project_attention():
    """Which Sessions have active work, across every Space.

    Read-only. ``waiting`` means a Run waits for the user's reply or decision;
    it outranks ``running`` when a Session has both.
    """
    rows = await asyncio.to_thread(
        get_default_run_journal().list_project_attention
    )
    return [
        {"project_id": project_id, "state": state}
        for project_id, state in rows
    ]


@router.get("/runs/{run_id}")
@allow_cli_token("read")
async def get_run(
    run_id: str,
    include_browser_evidence: Annotated[bool, Query()] = False,
):
    run = await _load_run_or_404(run_id)
    handle = await get_default_run_coordinator().get_handle(run_id)
    journal = get_default_run_journal()
    attempts, approvals, interactions, tool_calls = await asyncio.gather(
        asyncio.to_thread(journal.list_run_attempts, run_id),
        asyncio.to_thread(journal.list_approvals, run_id),
        asyncio.to_thread(journal.list_human_interactions, run_id),
        asyncio.to_thread(journal.list_tool_calls, run_id),
    )
    bound_attempt = latest_environment_attempt(attempts)
    spec = (
        await asyncio.to_thread(
            journal.get_effective_environment_spec,
            bound_attempt.environment_spec_id,
        )
        if bound_attempt and bound_attempt.environment_spec_id is not None
        else None
    )
    # Only Resume reads browser evidence; other summary readers skip the scan.
    browser_evidence = (
        {
            "used_browser": bool(
                await asyncio.to_thread(journal.browser_tool_attempts, run_id)
            )
        }
        if include_browser_evidence
        else {}
    )
    return {
        **asdict(run),
        **browser_evidence,
        "attempts": [asdict(attempt) for attempt in attempts],
        "latest_attempt": asdict(attempts[-1]) if attempts else None,
        "resolved_model": _resolved_model_for_attempt(spec, bound_attempt),
        "total_attempt_elapsed_ms": (
            _total_attempt_elapsed_ms(
                attempts,
                now=time.time(),
                user_waits=_user_waits_by_attempt(interactions),
            )
            if attempts
            else None
        ),
        "approvals": [asdict(approval) for approval in approvals],
        "interactions": [asdict(interaction) for interaction in interactions],
        "tool_calls": [asdict(tool_call) for tool_call in tool_calls],
        "unsafe_resume_blockers": await _unsafe_resume_blockers(journal, run),
        "runtime": {
            "consumer_alive": bool(handle and handle.consumer_alive),
            "subscriber_count": handle.subscriber_count if handle else 0,
            "consumer_heartbeat_at": (
                handle.consumer_heartbeat_at if handle else None
            ),
        },
    }


def _interaction_receipt(journal, interaction):
    """Return committed decision data, never echo a retry's proposed decision."""
    receipt = asdict(interaction)
    decisions = journal.list_human_interaction_decisions(
        interaction.interaction_id
    )
    receipt["response"] = (
        decisions[-1].decision
        if interaction.status == "resolved" and decisions
        else None
    )
    if interaction.interaction_type == "approval":
        approval = next(
            (
                item
                for item in journal.list_approvals(interaction.run_id)
                if item.approval_id == interaction.interaction_id
            ),
            None,
        )
        receipt["action_digest"] = approval.action_digest if approval else None
    return receipt


def chat_can_approve(request: dict[str, Any], *, approve_all: bool) -> bool:
    """Whether a paired chat may allow this action.

    A routine file write inside the Space always. Anything else, terminal
    commands included, only once that was turned on for the chat.
    """

    return approve_all or _cli_can_approve(request)


def _cli_can_approve(request: dict[str, Any]) -> bool:
    """Use only the permission service's persisted action descriptor."""
    action = request.get("action")
    if not isinstance(action, dict):
        return False
    # The policy builder tags paths outside the workspace, including when
    # the workspace root is unknown. Older unclassified requests stay gated.
    if (
        action.get("operation") != "filesystem.write"
        or action.get("risk_tags") != []
    ):
        return False
    targets = action.get("target_resources")
    arguments = action.get("normalized_arguments")
    if (
        not isinstance(targets, list)
        or len(targets) != 1
        or not isinstance(targets[0], str)
        or not targets[0].strip()
        or not isinstance(arguments, dict)
    ):
        return False
    # A target can also be a URL or an opaque identity. Require the exact
    # path argument of a known file operation, even after display redaction.
    tool = action.get("tool_name")
    if not isinstance(tool, str):
        return False
    path_key = {
        "write_to_file": "filename",
        "write_file": "path",
        "edit_file": "file_path",
    }.get(tool)
    return path_key is not None and arguments.get(path_key) == targets[0]


@router.get("/runs/{run_id}/interactions")
@allow_cli_token("read")
async def list_run_interactions(
    run_id: str,
    status: str = Query(default="pending"),
    principal: Annotated[Any, Depends(_request_principal)] = None,
):
    await _load_run_or_404(run_id)
    if status not in {"pending", "all"}:
        raise HTTPException(
            status_code=422, detail="status must be 'pending' or 'all'"
        )
    journal = get_default_run_journal()
    interactions = await asyncio.to_thread(
        journal.list_human_interactions,
        run_id,
        pending_only=status == "pending",
    )
    items: list[dict[str, Any]] = []
    for interaction in interactions:
        options = await asyncio.to_thread(
            journal.list_human_interaction_options,
            interaction.interaction_id,
        )
        item = await asyncio.to_thread(
            _interaction_receipt, journal, interaction
        )
        if (
            getattr(principal, "kind", None) == "cli"
            and interaction.interaction_type == "approval"
        ):
            scopes = item["request"].get("allowed_scopes", ["once"])
            item["request"]["allowed_scopes"] = (
                ["once"]
                if isinstance(scopes, list) and "once" in scopes
                else []
            )
            item["cli_can_approve"] = (
                cli_scope_enabled("decide")
                and interaction.status in {"requested", "presented"}
                and bool(item["request"]["allowed_scopes"])
                and _cli_can_approve(interaction.request)
            )
        items.append(
            {**item, "options": [asdict(option) for option in options]}
        )
    return {"run_id": run_id, "interactions": items}


@router.post("/runs/{run_id}/interactions/{interaction_id}/decisions")
@allow_cli_token("decide")
async def decide_run_interaction(
    run_id: str,
    interaction_id: str,
    body: InteractionDecisionBody,
    principal: Annotated[Any, Depends(_request_principal)] = None,
):
    from app.service.task import commit_and_deliver, get_task_lock_if_exists

    is_cli = getattr(principal, "kind", None) == "cli"
    is_chat = isinstance(principal, ChatPrincipal)
    # Neither is proof of a person at this computer: a local program holds
    # the CLI token, and a chat is as safe as the phone it is open on.
    is_limited = is_cli or is_chat
    if is_limited:
        if body.decision.get("scope", "once") != "once":
            raise HTTPException(
                status_code=403,
                detail=(
                    "Command line decisions apply to this action only."
                    if is_cli
                    else "Decisions from a chat apply to this action only."
                ),
            )
        body = body.model_copy(
            update={
                "source": "desktop",
                "actor_type": "system",
                "actor_id": "cli",
            }
            if is_cli
            else {
                "source": "remote_control",
                "actor_type": "user",
                "actor_id": principal.user_id,
            }
        )

    journal = get_default_run_journal()

    async def answer_waiter() -> None:
        run = await asyncio.to_thread(journal.get_run, run_id)
        agent = interaction.request.get("agent")
        if run is None or not isinstance(agent, str) or not agent:
            return
        task_lock = get_task_lock_if_exists(run.project_id)
        if task_lock is None:
            return
        reply_value = body.decision.get("reply")
        if reply_value is None:
            reply_value = body.decision.get("decision")
        if reply_value is None and body.decision:
            reply_value = json.dumps(
                body.decision,
                ensure_ascii=False,
                separators=(",", ":"),
                sort_keys=True,
            )
        if reply_value is not None:
            # An Approval waits on its own channel: one agent can wait on
            # several tool calls at once.
            input_key = (
                approval_input_key(agent, interaction_id)
                if interaction.interaction_type == "approval"
                else agent
            )
            try:
                await task_lock.put_human_input(input_key, str(reply_value))
            except KeyError:
                logger.info(
                    "Interaction decision persisted without a live waiter",
                    extra={
                        "run_id": run_id,
                        "interaction_id": interaction_id,
                    },
                )
        if (
            interaction.interaction_type == "approval"
            and body.decision.get("decision") == "approved"
            and body.decision.get("scope") in {"run", "space"}
            and interaction.attempt_id
            and isinstance(interaction.request.get("space_id"), str)
        ):
            await release_covered_waiters(task_lock)

    async def release_covered_waiters(task_lock: Any) -> None:
        """Answer the agent's other waiting requests the new rule covers."""

        try:
            released = await asyncio.to_thread(
                PermissionPolicyService(journal).release_covered_approvals,
                run_id=run_id,
                attempt_id=str(interaction.attempt_id),
                space_id=str(interaction.request["space_id"]),
                continue_active_attempt=body.continue_active_attempt,
            )
        except Exception:
            # The person's own decision is committed and delivered. A failed
            # release leaves the other requests waiting for their answer.
            logger.exception(
                "Could not release requests covered by a new approval rule",
                extra={"run_id": run_id, "interaction_id": interaction_id},
            )
            return
        await deliver_released_approvals(task_lock, released)

    try:
        interaction = await asyncio.to_thread(
            journal.get_human_interaction, interaction_id
        )
        if interaction is None:
            raise RunNotFoundError(
                f"interaction_id {interaction_id!r} does not exist"
            )
        if interaction.run_id != run_id:
            raise IdempotencyConflictError(
                f"interaction {interaction_id!r} does not belong to run "
                f"{run_id!r}"
            )
        if interaction.status not in {"requested", "presented"}:
            # Decision delivery is an idempotent convergence endpoint. A
            # restart, another client, or a lost response may leave a stale UI
            # holding a terminal interaction. Return its canonical state so
            # the client can replay the durable terminal event; never inject
            # the stale decision into a newly resumed live waiter.
            result = interaction
        elif interaction.interaction_type == "approval":
            if not body.action_digest:
                raise ValueError(
                    "action_digest is required for approval decisions"
                )
            approval_decision = str(body.decision.get("decision") or "")
            if (
                is_cli
                and approval_decision == "approved"
                and not _cli_can_approve(interaction.request)
            ):
                raise HTTPException(
                    status_code=403,
                    detail=(
                        "This action requires Desktop approval. You can "
                        "deny it or stop the Task from the command line."
                    ),
                )
            if (
                is_chat
                and approval_decision == "approved"
                and not chat_can_approve(
                    interaction.request, approve_all=principal.approve_all
                )
            ):
                raise HTTPException(
                    status_code=403,
                    detail="This chat may not allow this action.",
                )
            # The journal also includes decision details in the event. Keep
            # its actor, scope and action metadata under server control.
            if is_limited and body.decision.keys() - {"decision", "scope"}:
                raise ValueError("Unexpected approval decision fields")
            decision_scope = str(body.decision.get("scope") or "once")
            action = interaction.request.get("action")
            action = action if isinstance(action, dict) else {}
            target_resources = action.get("target_resources")
            target_resources = (
                target_resources if isinstance(target_resources, list) else []
            )
            allowed_scopes = interaction.request.get("allowed_scopes")
            allowed_scopes = (
                {str(item) for item in allowed_scopes}
                if isinstance(allowed_scopes, list)
                else {"once"}
            )
            if decision_scope not in allowed_scopes:
                raise ValueError(
                    f"approval scope {decision_scope!r} was not offered"
                )
            rule_resource = persistent_rule_resource(
                [str(item) for item in target_resources]
            )
            resource_pattern = (
                literal_resource_pattern(rule_resource)
                if decision_scope in {"run", "space"}
                and rule_resource is not None
                else None
            )
            if (
                approval_decision == "approved"
                and decision_scope in {"run", "space"}
                and resource_pattern is None
            ):
                raise ValueError(
                    "persistent approval requires one exact resource matcher"
                )
            rule_space_id = interaction.request.get("space_id")
            offered_matcher = interaction.request.get("rule_matcher")
            offered_action_pattern = (
                str(offered_matcher.get("action_pattern"))
                if isinstance(offered_matcher, dict)
                and offered_matcher.get("action_pattern") is not None
                else None
            )
            details = {
                key: value
                for key, value in body.decision.items()
                if key != "decision"
            }
            await commit_and_deliver(
                answer_waiter,
                journal.decide_approval,
                interaction_id,
                include_transition=True,
                decision=approval_decision,
                details=details,
                expected_version=body.expected_version,
                expected_run_id=run_id,
                continue_active_attempt=body.continue_active_attempt,
                decision_request_id=body.decision_request_id,
                action_digest=body.action_digest,
                actor_type=body.actor_type,
                actor_id=body.actor_id,
                source=body.source,
                decision_scope=decision_scope,
                rule_space_id=(
                    str(rule_space_id) if rule_space_id is not None else None
                ),
                rule_id=(
                    f"approval-rule:{interaction_id}:{decision_scope}"
                    if approval_decision == "approved"
                    and decision_scope in {"run", "space"}
                    else None
                ),
                rule_action_pattern=(
                    offered_action_pattern
                    if decision_scope in {"run", "space"}
                    else None
                ),
                rule_resource_pattern=(resource_pattern),
            )
            result = await asyncio.to_thread(
                journal.get_human_interaction, interaction_id
            )
            assert result is not None
        else:
            if is_limited and interaction.interaction_type not in {
                "question",
                "choice",
            }:
                raise HTTPException(
                    status_code=403,
                    detail="This request requires Desktop review.",
                )
            if is_limited and (
                len(body.decision) != 1
                or body.decision.keys() - {"reply", "option_id"}
                or not isinstance(next(iter(body.decision.values())), str)
            ):
                raise ValueError("Provide one text reply or option ID")
            result, decision_applied, _ = await commit_and_deliver(
                answer_waiter,
                journal.resolve_human_interaction,
                interaction_id,
                include_transition=True,
                decision_request_id=body.decision_request_id,
                decision=body.decision,
                expected_version=body.expected_version,
                expected_run_id=run_id,
                actor_type=body.actor_type,
                actor_id=body.actor_id,
                source=body.source,
                continue_active_attempt=body.continue_active_attempt,
            )
            if (
                decision_applied
                and interaction.interaction_type == "merge_conflict"
            ):
                from app.workspace_git import (
                    get_default_workforce_git_service,
                )

                await asyncio.to_thread(
                    get_default_workforce_git_service().resolve_merge_conflict,
                    interaction_id,
                )
    except HTTPException:
        raise
    except Exception as exc:
        raise _control_error(exc) from exc
    return await asyncio.to_thread(_interaction_receipt, journal, result)


@router.get("/runs/{run_id}/events")
@allow_cli_token("read")
async def get_run_events(
    run_id: str,
    after_sequence: int = Query(default=0, ge=0),
    limit: int = Query(default=500, ge=1, le=5000),
):
    run = await _load_run_or_404(run_id)
    events = await _read_events(
        run_id,
        after_sequence=after_sequence,
        limit=limit + 1,
    )
    has_more = len(events) > limit
    page = events[:limit]
    return {
        "run_id": run_id,
        "after_sequence": after_sequence,
        "next_sequence": page[-1].sequence if page else after_sequence,
        "has_more": has_more,
        "events": [
            _event_payload(
                event,
                project_id=run.project_id,
                origin=run.origin,
            )
            for event in page
        ],
    }


@router.get("/runs/{run_id}/stream")
@allow_cli_token("read")
async def stream_run_events(
    run_id: str,
    after_sequence: int = Query(default=0, ge=0),
    last_event_id: str | None = Header(default=None, alias="Last-Event-ID"),
):
    run = await _load_run_or_404(run_id)
    reconnect_sequence = after_sequence
    if isinstance(last_event_id, str):
        try:
            parsed_last_event_id = int(last_event_id)
        except ValueError:
            parsed_last_event_id = -1
        if parsed_last_event_id >= 0:
            reconnect_sequence = max(reconnect_sequence, parsed_last_event_id)
    return StreamingResponse(
        _durable_event_stream(
            run_id,
            project_id=run.project_id,
            origin=run.origin,
            after_sequence=reconnect_sequence,
        ),
        media_type="text/event-stream",
    )


def _control_error(exc: Exception) -> HTTPException:
    if isinstance(exc, RunNotFoundError):
        return HTTPException(status_code=404, detail=str(exc))
    if isinstance(exc, UnsafeResumeError):
        return HTTPException(
            status_code=409,
            detail={
                "code": "unsafe_resume_blocked",
                "tool_call_ids": list(exc.tool_call_ids),
            },
        )
    if isinstance(exc, ContentRepositoryError):
        return HTTPException(
            status_code=409,
            detail={"code": "git_needs_attention", "message": str(exc)},
        )
    if isinstance(
        exc,
        (
            InvalidRunTransitionError,
            OptimisticConcurrencyError,
            IdempotencyConflictError,
        ),
    ):
        return HTTPException(status_code=409, detail=str(exc))
    if isinstance(exc, (ValueError, KeyError, TypeError)):
        return HTTPException(status_code=422, detail=str(exc))
    return HTTPException(status_code=500, detail="Run control failed")


@router.post("/runs/{run_id}/resume", status_code=202)
async def resume_run(run_id: str, body: ResumeRunBody):
    coordinator = get_default_run_coordinator()
    await guard_legacy_execution_entry(
        coordinator._run_journal(), run_id=run_id
    )
    try:
        attempt = await coordinator.resume(
            run_id,
            request_id=body.request_id,
            reason=body.reason,
        )
    except Exception as exc:
        raise _control_error(exc) from exc
    return {
        "run_id": run_id,
        "attempt": asdict(attempt),
        "execution_state": "awaiting_execution_context",
        "message": "Attempt is durable; execution requires fresh credentials and workspace binding.",
    }


@router.post("/runs/{run_id}/fork", status_code=201)
async def fork_run(run_id: str, body: ForkRunBody):
    try:
        forked, checkpoint = await get_default_run_coordinator().fork(
            run_id,
            new_run_id=body.new_run_id,
            request_id=body.request_id,
        )
    except Exception as exc:
        raise _control_error(exc) from exc
    return {
        "run": asdict(forked),
        "checkpoint_attempt": asdict(checkpoint),
        "requires_resume": True,
    }


_SESSION_STOP_WAIT_SECONDS = 15.0
_SESSION_STOP_POLL_SECONDS = 0.2


async def _stop_through_live_session(
    run_id: str, journal: SQLiteRunJournal
) -> Any | None:
    """Stop a Run an open Session is running the way its Stop button does.

    Cancelling the Run underneath the Session's consumer ends the Run, but the
    app is never told: it keeps showing the Task as running and holds new
    messages until the Session is reopened. The Stop button (and Remote
    Control) instead asks the consumer to stop its current turn, which ends
    the Run, tells the app, and keeps the Session ready for the next message.

    Returns the stopped Run, or None when no live Session runs it or the stop
    did not land in time; the caller then cancels the Run directly.
    """

    from app.service.task import ActionSkipTaskData, get_task_lock_if_exists

    run = await asyncio.to_thread(journal.get_run, run_id)
    if run is None or run.status in RUN_TERMINAL_STATES:
        return None
    task_lock = get_task_lock_if_exists(run.project_id)
    if task_lock is None or task_lock.current_task_id != run_id:
        return None
    owner = await get_default_run_coordinator().get_queue_owner(
        task_lock.queue
    )
    if owner is None or owner.run_id != run_id:
        return None

    action = ActionSkipTaskData(
        project_id=run.project_id, expected_task_id=run_id
    )
    # Same target freeze as POST /chat/{id}/skip-task.
    action._warm_admission = getattr(task_lock, "_warm_admission", None)
    await task_lock.put_queue(action)

    deadline = time.monotonic() + _SESSION_STOP_WAIT_SECONDS
    while time.monotonic() < deadline:
        await asyncio.sleep(_SESSION_STOP_POLL_SECONDS)
        run = await asyncio.to_thread(journal.get_run, run_id)
        if run is not None and run.status in RUN_TERMINAL_STATES:
            return run
    logger.warning(
        "Session did not stop its Run in time; cancelling it directly",
        extra={"run_id": run_id},
    )
    return None


@router.post("/runs/{run_id}/cancel")
@allow_cli_token("cancel")
async def cancel_run(
    run_id: str,
    body: CancelRunBody,
    principal: Annotated[Any, Depends(_request_principal)] = None,
):
    coordinator = get_default_run_coordinator()
    journal = coordinator._run_journal()
    await guard_legacy_execution_entry(journal, run_id=run_id)
    through_session = getattr(principal, "kind", None) == "cli" or isinstance(
        principal, ChatPrincipal
    )
    if through_session:
        # The app's own Stop goes through the Session; do the same for
        # "eigent stop" and a chat, so an open app sees the Task end.
        stopped = await _stop_through_live_session(run_id, journal)
        if stopped is not None:
            return asdict(stopped)
    try:
        run = await coordinator.cancel_durable(
            run_id,
            request_id=body.request_id,
            reason=body.reason,
        )
    except Exception as exc:
        if through_session:
            # A Session stop that landed after the wait already ended it.
            run = await asyncio.to_thread(journal.get_run, run_id)
            if run is not None and run.status in RUN_TERMINAL_STATES:
                return asdict(run)
        raise _control_error(exc) from exc
    return asdict(run)


@router.post("/runs/{run_id}/signals")
async def signal_run(run_id: str, body: RunSignalBody):
    journal = get_default_run_journal()
    payload = body.payload
    if body.signal_type == "attempt.activated":
        await guard_legacy_execution_entry(journal, run_id=run_id)
    try:
        if body.signal_type == "runtime.heartbeat":
            result = await asyncio.to_thread(
                journal.heartbeat_attempt,
                str(payload["attempt_id"]),
                expected_run_id=run_id,
            )
        elif body.signal_type == "attempt.activated":
            result = await asyncio.to_thread(
                journal.activate_run_attempt,
                str(payload["attempt_id"]),
                expected_run_id=run_id,
            )
        elif body.signal_type == "timeout.policy_configured":
            result = await asyncio.to_thread(
                journal.set_timeout_policy,
                run_id,
                RunTimeoutPolicy.from_dict(payload),
            )
            await get_default_run_coordinator().notify_deadline_changed(run_id)
        elif body.signal_type == "approval.requested":
            result = await asyncio.to_thread(
                journal.create_approval,
                approval_id=str(payload["approval_id"]),
                run_id=run_id,
                attempt_id=payload.get("attempt_id"),
                prompt=dict(payload.get("prompt") or {}),
                expires_at=payload.get("expires_at"),
                expiry_action=str(
                    payload.get("expiry_action") or "keep_pending"
                ),
                action_digest=payload.get("action_digest"),
                policy_revision=str(
                    payload.get("policy_revision") or "legacy"
                ),
                safety_class=str(payload.get("safety_class") or "unknown"),
                decision_scope=str(payload.get("decision_scope") or "once"),
            )
        elif body.signal_type == "approval.decided":
            result = await asyncio.to_thread(
                journal.decide_approval,
                str(payload["approval_id"]),
                decision=str(payload["decision"]),
                details=dict(payload.get("details") or {}),
                expected_version=int(payload["expected_version"]),
                expected_run_id=run_id,
                decision_request_id=payload.get("decision_request_id"),
                action_digest=payload.get("action_digest"),
                actor_type=str(payload.get("actor_type") or "user"),
                actor_id=payload.get("actor_id"),
                source=str(payload.get("source") or "desktop"),
            )
        elif (
            "scope" in payload
            and "policy_version" in payload
            and (
                body.signal_type.endswith(".timed_out")
                or body.signal_type
                in {
                    "runtime.interrupted",
                    "run.deadline_reached",
                    "approval.expired",
                    "tool.outcome_unknown",
                }
            )
        ):
            scope = TimeoutScope(str(payload["scope"]))
            result = await asyncio.to_thread(
                journal.record_timeout_outcome,
                TimeoutOutcome(
                    scope=scope,
                    policy_version=str(payload["policy_version"]),
                    reason=str(payload["reason"]),
                    started_at=float(payload["started_at"]),
                    ended_at=float(payload.get("ended_at", time.time())),
                    run_id=run_id,
                    attempt_id=payload.get("attempt_id"),
                    activity_id=payload.get("activity_id"),
                    tool_call_id=payload.get("tool_call_id"),
                    approval_id=payload.get("approval_id"),
                ),
            )
        elif body.signal_type.startswith("tool."):
            result = await asyncio.to_thread(
                journal.checkpoint_tool_call,
                tool_call_id=str(payload["tool_call_id"]),
                run_id=run_id,
                attempt_id=payload.get("attempt_id"),
                tool_name=str(payload["tool_name"]),
                safety_class=ToolSafetyClass(str(payload["safety_class"])),
                status=body.signal_type.removeprefix("tool."),
                request=dict(payload.get("request") or {}),
                result=(
                    dict(payload["result"])
                    if payload.get("result") is not None
                    else None
                ),
                idempotency_key=payload.get("idempotency_key"),
                outcome=payload.get("outcome"),
                timeout_reason=payload.get("timeout_reason"),
            )
        else:
            raise ValueError(f"unsupported signal_type {body.signal_type!r}")
    except Exception as exc:
        raise _control_error(exc) from exc
    return {"signal_id": body.signal_id, "result": asdict(result)}


@router.get("/projects/{project_id}/terminal-processes")
def list_terminal_processes(project_id: str, versions: str = "{}"):
    from app.service.terminal_processes import terminal_processes

    try:
        known = json.loads(versions)
        if not isinstance(known, dict) or len(known) > 1000:
            raise ValueError()
    except (ValueError, TypeError):
        raise HTTPException(status_code=422, detail="Invalid output versions")
    return {"processes": terminal_processes.list(project_id, known)}


@router.post("/projects/{project_id}/terminal-processes/{process_id}/stop")
def stop_terminal_process(project_id: str, process_id: str):
    from app.service.terminal_processes import terminal_processes

    try:
        return terminal_processes.stop(project_id, process_id)
    except KeyError:
        raise HTTPException(
            status_code=404, detail="Terminal process unavailable"
        )
