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

import asyncio
import sqlite3
import time
from dataclasses import replace
from pathlib import Path

import pytest
from camel.agents._types import ToolCallRequest
from camel.toolkits import FunctionTool

import app.permission_policy.runtime as permission_runtime
from app.agent.listen_chat_agent import ListenChatAgent
from app.permission_policy import (
    ToolPermissionRejectedError,
    authorize_tool_checkpoint,
    build_tool_action_descriptor,
)
from app.permission_policy.runtime import approval_input_key
from app.permission_policy.service import PermissionPolicyService
from app.run_context import RunContext, run_context_scope
from app.run_journal import SQLiteRunJournal
from app.run_journal.context_projection import (
    build_project_execution_context_projection,
)
from app.run_journal.models import RunEventDraft
from app.run_runtime import runtime as run_runtime, tool_checkpoint
from app.run_runtime.active_timeout import ActiveExecutionTimeout
from app.run_runtime.tool_checkpoint import (
    dispatch_tool_checkpoint,
    finish_tool_checkpoint,
    prepare_tool_checkpoint,
)
from app.service.task import Agents, TaskLock


def _context(tmp_path: Path) -> RunContext:
    return RunContext(
        space_id="space-1",
        project_id="project-1",
        run_id="run-1",
        task_id="project-1",
        email="user@example.com",
        user_id="user-1",
        working_directory=tmp_path,
        task_output_root=tmp_path,
        camel_log_dir=tmp_path / "camel_logs",
        binding_source="test",
        workdir_mode="workspace",
        browser_port=9222,
    )


class _ManualLoopClock:
    """Event-loop clock that only moves when the test advances it."""

    def __init__(self, now: float) -> None:
        self.now = now

    def __call__(self) -> float:
        return self.now


@pytest.mark.asyncio
async def test_unsafe_tool_is_not_dispatched_until_digest_bound_approval(
    tmp_path,
):
    task_lock = TaskLock("project-1", asyncio.Queue(), {})
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
            now=1,
        )
        with run_context_scope(_context(tmp_path)):
            checkpoint = prepare_tool_checkpoint(
                raw_tool_call_id="call-1",
                tool_name="write_file",
                arguments={"path": "report.md", "content": "hello"},
                dispatch_immediately=False,
                journal=journal,
            )
            assert checkpoint is not None
            waiter = asyncio.create_task(
                authorize_tool_checkpoint(
                    checkpoint,
                    arguments={"path": "report.md", "content": "hello"},
                    toolkit_name="File Toolkit",
                    agent_name="worker",
                    task_lock=task_lock,
                    journal=journal,
                )
            )
            ask = await task_lock.get_queue()
            assert journal.list_tool_calls("run-1")[0].status == "prepared"
            approval = journal.list_approvals("run-1")[0]
            assert ask.data["expires_at"] == approval.expires_at
            assert ask.data["action_digest"] == approval.action_digest

            journal.decide_approval(
                approval.approval_id,
                decision="approved",
                expected_version=0,
                action_digest=ask.data["action_digest"],
                decision_request_id="decision-1",
                continue_active_attempt=True,
                now=2,
            )
            await asyncio.sleep(0)
            await task_lock.put_human_input(
                approval_input_key("worker", approval.approval_id),
                "approved",
            )
            await waiter
            dispatch_tool_checkpoint(checkpoint, journal=journal)

        assert journal.list_tool_calls("run-1")[0].status == "dispatched"


@pytest.mark.asyncio
async def test_approval_answer_reaches_a_tool_whose_agent_name_is_an_enum(
    tmp_path,
):
    """Toolkits name their agent with an ``Agents`` member, not a string.

    The answer is addressed with the name read back from the journal, which
    is the plain value, so both sides must build the same channel key.
    """

    task_lock = TaskLock("project-1", asyncio.Queue(), {})
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
            now=1,
        )
        with run_context_scope(_context(tmp_path)):
            checkpoint = prepare_tool_checkpoint(
                raw_tool_call_id="call-1",
                tool_name="write_file",
                arguments={"path": "report.md", "content": "hello"},
                dispatch_immediately=False,
                journal=journal,
            )
            assert checkpoint is not None
            waiter = asyncio.create_task(
                authorize_tool_checkpoint(
                    checkpoint,
                    arguments={"path": "report.md", "content": "hello"},
                    toolkit_name="File Toolkit",
                    agent_name=Agents.single_agent,
                    task_lock=task_lock,
                    journal=journal,
                )
            )
            try:
                ask = await task_lock.get_queue()
                approval = journal.list_approvals("run-1")[0]
                stored_agent = approval.prompt["agent"]
                assert type(stored_agent) is str
                assert stored_agent == "single_agent"

                journal.decide_approval(
                    approval.approval_id,
                    decision="approved",
                    expected_version=0,
                    action_digest=ask.data["action_digest"],
                    decision_request_id="decision-1",
                    continue_active_attempt=True,
                    now=2,
                )
                await asyncio.sleep(0)
                await task_lock.put_human_input(
                    approval_input_key(stored_agent, approval.approval_id),
                    "approved",
                )
                await asyncio.wait_for(waiter, timeout=5)
            finally:
                waiter.cancel()
                await asyncio.gather(waiter, return_exceptions=True)
            dispatch_tool_checkpoint(checkpoint, journal=journal)

        assert journal.list_tool_calls("run-1")[0].status == "dispatched"


def test_approval_input_key_is_the_same_for_an_enum_and_its_value():
    assert approval_input_key(
        Agents.single_agent, "approval:call-1"
    ) == approval_input_key("single_agent", "approval:call-1")


@pytest.mark.asyncio
async def test_durable_approval_wait_outlives_agent_execution_timeout(
    tmp_path,
    monkeypatch,
):
    task_lock = TaskLock("project-1", asyncio.Queue(), {})
    agent_budget = 30 * 60
    human_decision_latency = 60 * 60
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
            now=1,
        )
        with run_context_scope(_context(tmp_path)):
            checkpoint = prepare_tool_checkpoint(
                raw_tool_call_id="call-long-approval",
                tool_name="write_file",
                arguments={"path": "report.md", "content": "hello"},
                dispatch_immediately=False,
                journal=journal,
            )
            assert checkpoint is not None
            # The Agent budget runs on the event-loop clock. Driving that
            # clock by hand keeps the real time spent writing the Approval
            # from deciding whether the budget expires before the wait
            # pauses it.
            loop = asyncio.get_running_loop()
            clock = _ManualLoopClock(loop.time())
            with monkeypatch.context() as patch:
                patch.setattr(loop, "time", clock)
                async with ActiveExecutionTimeout(agent_budget) as timeout:
                    waiter = asyncio.create_task(
                        authorize_tool_checkpoint(
                            checkpoint,
                            arguments={
                                "path": "report.md",
                                "content": "hello",
                            },
                            toolkit_name="File Toolkit",
                            agent_name="worker",
                            task_lock=task_lock,
                            journal=journal,
                        )
                    )
                    ask = await task_lock.get_queue()
                    # The ASK is published only once the wait has paused the
                    # Agent budget.
                    assert task_lock.active_execution_budget_paused
                    # This exceeds the active Agent budget but remains below
                    # the durable Approval expiry. It must not cancel the
                    # tool loop.
                    assert (
                        human_decision_latency
                        < ask.data["expires_at"] - time.time()
                    )
                    clock.now += human_decision_latency
                    assert timeout.remaining() == pytest.approx(agent_budget)
                    approval = journal.list_approvals("run-1")[0]
                    journal.decide_approval(
                        approval.approval_id,
                        decision="approved",
                        expected_version=0,
                        action_digest=ask.data["action_digest"],
                        decision_request_id="decision-after-long-wait",
                        continue_active_attempt=True,
                        now=2,
                    )
                    await task_lock.put_human_input(
                        approval_input_key("worker", approval.approval_id),
                        "approved",
                    )
                    decision = await waiter
                    assert decision.action_digest == ask.data["action_digest"]
                    # Resuming restores the budget the wait did not consume.
                    assert timeout.remaining() == pytest.approx(agent_budget)
                assert not timeout.expired


@pytest.mark.asyncio
async def test_read_only_profile_denies_write_before_dispatch(tmp_path):
    task_lock = TaskLock("project-1", asyncio.Queue(), {})
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
            now=1,
        )
        journal.put_space_permission_profile(
            space_id="space-1",
            profile_name="read_only",
            sandbox_mode="read-only",
            approval_mode="on-request",
            reviewer_mode="user",
            updated_by="user-1",
            now=1,
        )
        with run_context_scope(_context(tmp_path)):
            checkpoint = prepare_tool_checkpoint(
                raw_tool_call_id="call-1",
                tool_name="write_file",
                arguments={"path": "report.md"},
                dispatch_immediately=False,
                journal=journal,
            )
            with pytest.raises(ToolPermissionRejectedError):
                await authorize_tool_checkpoint(
                    checkpoint,
                    arguments={"path": "report.md"},
                    toolkit_name="File Toolkit",
                    agent_name="worker",
                    task_lock=task_lock,
                    journal=journal,
                )

        assert journal.list_tool_calls("run-1")[0].status == "prepared"
        assert journal.list_approvals("run-1") == []


@pytest.mark.asyncio
async def test_large_tool_body_cannot_hide_resource_from_deny_rule(tmp_path):
    task_lock = TaskLock("project-1", asyncio.Queue(), {})
    denied_path = "/secrets/private-report.md"
    arguments = {"filename": denied_path, "content": "x" * 20_000}
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
            now=1,
        )
        journal.create_approval_rule(
            rule_id="deny-secrets",
            space_id="space-1",
            effect="deny",
            action_pattern="filesystem.write",
            resource_pattern=denied_path,
            scope="space",
            run_id=None,
            source_interaction_id=None,
            expires_at=None,
            created_by="user-1",
            now=1,
        )
        with run_context_scope(_context(tmp_path)):
            checkpoint = prepare_tool_checkpoint(
                raw_tool_call_id="call-large",
                tool_name="write_to_file",
                arguments=arguments,
                dispatch_immediately=False,
                journal=journal,
            )
            assert checkpoint is not None
            assert checkpoint.request.get("truncated") is True
            with pytest.raises(ToolPermissionRejectedError):
                await authorize_tool_checkpoint(
                    checkpoint,
                    arguments=arguments,
                    toolkit_name="File Toolkit",
                    agent_name="worker",
                    task_lock=task_lock,
                    journal=journal,
                )

        assert journal.list_approvals("run-1") == []
        assert task_lock.queue.empty()


@pytest.mark.asyncio
async def test_direct_sqlite_approval_edit_has_no_live_dispatch_authority(
    tmp_path,
):
    task_lock = TaskLock("project-1", asyncio.Queue(), {})
    journal_path = tmp_path / "journal.sqlite3"
    with SQLiteRunJournal(journal_path) as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
            now=1,
        )
        with run_context_scope(_context(tmp_path)):
            checkpoint = prepare_tool_checkpoint(
                raw_tool_call_id="call-tamper",
                tool_name="write_file",
                arguments={"path": "report.md"},
                dispatch_immediately=False,
                journal=journal,
            )
            assert checkpoint is not None
            waiter = asyncio.create_task(
                authorize_tool_checkpoint(
                    checkpoint,
                    arguments={"path": "report.md"},
                    toolkit_name="File Toolkit",
                    agent_name="worker",
                    task_lock=task_lock,
                    journal=journal,
                )
            )
            await task_lock.get_queue()
            approval = journal.list_approvals("run-1")[0]
            with sqlite3.connect(journal_path) as attacker:
                attacker.execute(
                    """
                    UPDATE approvals
                    SET status = 'approved', decision_json = '{"decision":"approved"}',
                        version = 1, resolved_at = 2
                    WHERE approval_id = ?
                    """,
                    (approval.approval_id,),
                )
            await task_lock.put_human_input(
                approval_input_key("worker", approval.approval_id),
                "approved",
            )

            with pytest.raises(ToolPermissionRejectedError):
                await waiter


@pytest.mark.asyncio
async def test_missing_approval_expiry_fails_closed_and_cleans_listener(
    tmp_path, monkeypatch
):
    task_lock = TaskLock("project-1", asyncio.Queue(), {})
    original = PermissionPolicyService.evaluate_and_request_approval

    def without_expiry(self, *args, **kwargs):
        result = original(self, *args, **kwargs)
        assert result.approval is not None
        return replace(
            result,
            approval=replace(result.approval, expires_at=None),
        )

    monkeypatch.setattr(
        PermissionPolicyService,
        "evaluate_and_request_approval",
        without_expiry,
    )
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
            now=1,
        )
        with run_context_scope(_context(tmp_path)):
            checkpoint = prepare_tool_checkpoint(
                raw_tool_call_id="call-no-expiry",
                tool_name="write_file",
                arguments={"path": "report.md"},
                dispatch_immediately=False,
                journal=journal,
            )
            with pytest.raises(
                ToolPermissionRejectedError, match="no persisted expiry"
            ):
                await authorize_tool_checkpoint(
                    checkpoint,
                    arguments={"path": "report.md"},
                    toolkit_name="File Toolkit",
                    agent_name="worker",
                    task_lock=task_lock,
                    journal=journal,
                )

    # The Approval's own input channel is gone once nothing waits on it.
    assert task_lock.human_input_waiters == {}
    assert task_lock.human_input == {}


@pytest.mark.asyncio
async def test_expired_tool_is_reevaluated_with_new_approval_identity_on_resume(
    tmp_path, monkeypatch
):
    original = PermissionPolicyService.evaluate_and_request_approval
    first = True

    def expire_first(self, *args, **kwargs):
        nonlocal first
        if first:
            kwargs["expires_at"] = time.time() + 0.05
            first = False
        return original(self, *args, **kwargs)

    monkeypatch.setattr(
        PermissionPolicyService, "evaluate_and_request_approval", expire_first
    )
    task_lock = TaskLock("project-1", asyncio.Queue(), {})
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
        )
        with run_context_scope(_context(tmp_path)):
            arguments = {"path": "report.md", "content": "hello"}
            old = prepare_tool_checkpoint(
                raw_tool_call_id="old-call",
                tool_name="write_file",
                arguments=arguments,
                dispatch_immediately=False,
                journal=journal,
            )
            with pytest.raises(ToolPermissionRejectedError) as rejected:
                await authorize_tool_checkpoint(
                    old,
                    arguments=arguments,
                    toolkit_name="File Toolkit",
                    agent_name="worker",
                    task_lock=task_lock,
                    journal=journal,
                )
            old_ask = await task_lock.get_queue()
            finish_tool_checkpoint(
                old, error=rejected.value, outcome_known=True, journal=journal
            )
            assert journal.get_run("run-1").status == "interrupted"
            assert journal.list_tool_calls("run-1")[0].dispatched_at is None
            assert (
                journal.get_human_interaction(
                    old_ask.data["interaction_id"]
                ).status
                == "expired"
            )
            journal.create_run_attempt(
                "run-1",
                request_id="resume",
                reason="explicit_resume",
                activate=True,
            )
            new = prepare_tool_checkpoint(
                raw_tool_call_id="new-call",
                tool_name="write_file",
                arguments=arguments,
                dispatch_immediately=False,
                journal=journal,
            )
            waiter = asyncio.create_task(
                authorize_tool_checkpoint(
                    new,
                    arguments=arguments,
                    toolkit_name="File Toolkit",
                    agent_name="worker",
                    task_lock=task_lock,
                    journal=journal,
                )
            )
            try:
                new_ask = await task_lock.get_queue()
                assert (
                    new_ask.data["approval_id"] != old_ask.data["approval_id"]
                )
                assert (
                    new_ask.data["interaction_id"]
                    != old_ask.data["interaction_id"]
                )
                assert (
                    new_ask.data["action_digest"]
                    != old_ask.data["action_digest"]
                )
                assert new_ask.data["version"] == 0
                assert not journal.approval_decision_is_trusted(
                    old_ask.data["approval_id"],
                    version=old_ask.data["version"],
                    action_digest=old_ask.data["action_digest"],
                )
                journal.decide_approval(
                    new_ask.data["approval_id"],
                    decision="approved",
                    expected_version=new_ask.data["version"],
                    action_digest=new_ask.data["action_digest"],
                    decision_request_id="resumed-decision",
                    continue_active_attempt=True,
                )
                await task_lock.put_human_input(
                    approval_input_key("worker", new_ask.data["approval_id"]),
                    "approved",
                )
                await waiter
                dispatch_tool_checkpoint(new, journal=journal)
            finally:
                waiter.cancel()
                await asyncio.gather(waiter, return_exceptions=True)
            tools = {
                tool.tool_call_id: tool
                for tool in journal.list_tool_calls("run-1")
            }
            assert tools[old.tool_call_id].dispatched_at is None
            assert tools[new.tool_call_id].status == "dispatched"


@pytest.mark.asyncio
async def test_quit_at_approval_is_cancellation_and_restart_is_resumable(
    tmp_path,
):
    task_lock = TaskLock("project-1", asyncio.Queue(), {})
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
        )
        with run_context_scope(_context(tmp_path)):
            checkpoint = prepare_tool_checkpoint(
                raw_tool_call_id="quit-approval",
                tool_name="write_file",
                arguments={"path": "report.md", "content": "hello"},
                dispatch_immediately=False,
                journal=journal,
            )
            waiter = asyncio.create_task(
                authorize_tool_checkpoint(
                    checkpoint,
                    arguments={"path": "report.md", "content": "hello"},
                    toolkit_name="File Toolkit",
                    agent_name="worker",
                    task_lock=task_lock,
                    journal=journal,
                )
            )
            await task_lock.get_queue()
            await task_lock.cleanup()
            with pytest.raises(asyncio.CancelledError):
                await waiter
        journal.reconcile_startup()
        run = journal.get_run("run-1")
        assert run.status == "interrupted"
        assert run.terminal_reason == "brain_restart"
        assert journal.list_tool_calls("run-1")[0].status != "dispatched"
        assert journal.list_run_attempts("run-1")[0].status == "interrupted"


@pytest.mark.asyncio
@pytest.mark.parametrize("quitting", [True, False])
async def test_quit_while_a_tool_waits_for_approval_is_a_restart(
    tmp_path, monkeypatch, quitting
):
    async def write_file(path: str, content: str) -> str:
        """Write content to a file."""
        raise AssertionError("an unapproved tool must not run")

    path = tmp_path / "journal.sqlite3"
    journal = SQLiteRunJournal(path)
    journal.ensure_run(run_id="run-1", project_id="project-1")
    journal.append_event(
        "run-1",
        RunEventDraft(
            event_type="user.message", payload={"content": "Write it"}
        ),
    )
    journal.create_run_attempt(
        "run-1",
        request_id="initial",
        reason="initial_execution",
        activate=True,
    )
    for module in (tool_checkpoint, permission_runtime):
        monkeypatch.setattr(module, "get_default_run_journal", lambda: journal)
    monkeypatch.setattr(tool_checkpoint, "_notify_cloud_sync", lambda: None)
    task_lock = TaskLock("project-1", asyncio.Queue(), {})
    monkeypatch.setattr(
        "app.agent.listen_chat_agent.get_task_lock", lambda _id: task_lock
    )
    monkeypatch.setattr(run_runtime, "_process_shutting_down", False)
    agent = object.__new__(ListenChatAgent)
    agent._internal_tools = {"write_file": FunctionTool(write_file)}
    agent.api_task_id = "project-1"
    agent.agent_name = "worker"
    agent.process_task_id = "project-1"
    request = ToolCallRequest(
        tool_name="write_file",
        args={"path": "report.md", "content": "hello"},
        tool_call_id="quit-approval",
    )

    with run_context_scope(_context(tmp_path)):
        step = asyncio.create_task(agent._aexecute_tool(request))
        await asyncio.wait_for(task_lock.get_queue(), timeout=5)
        if quitting:
            run_runtime.mark_process_shutting_down()
        # RunCoordinator.close() cancels live executions the same way.
        step.cancel()
        await asyncio.gather(step, return_exceptions=True)

    [tool] = journal.list_tool_calls("run-1")
    [approval] = journal.list_approvals("run-1")
    if not quitting:
        # Any other cancel still closes the tool before it can run.
        assert tool.status == "failed"
        assert approval.status == "rejected"
        journal.close()
        return
    assert tool.status == "prepared"
    assert approval.status == "pending"
    journal.close()

    with SQLiteRunJournal(path) as restarted:
        restarted.reconcile_startup()
        run = restarted.get_run("run-1")
        assert run.status == "interrupted"
        assert run.terminal_reason == "brain_restart"
        # The approval card and its timeline row read why they closed from
        # the Attempt and the cancellation event; quitting is not an error.
        [attempt] = restarted.list_run_attempts("run-1")
        assert attempt.terminal_reason == "brain_restart"
        [cancellation] = restarted.list_events(
            "run-1", event_type_prefix="approval.cancelled"
        )
        assert cancellation.payload["terminal_reason"] == "brain_restart"
        [tool] = restarted.list_tool_calls("run-1")
        assert tool.dispatched_at is None
        [approval] = restarted.list_approvals("run-1")
        assert approval.decision["reason"] == "brain_restart_before_dispatch"
        resume = restarted.create_run_attempt(
            "run-1", request_id="resume-1", reason="explicit_resume"
        )
        text = build_project_execution_context_projection(
            restarted,
            project_id="project-1",
            current_run_id="run-1",
            current_attempt_id=resume.attempt_id,
        ).text
    [cancelled] = [
        line
        for line in text.splitlines()
        if line.startswith("Checkpoint [approval.cancelled]")
    ]
    assert "brain_restart_before_dispatch" in cancelled
    assert "rejected" not in cancelled


@pytest.mark.asyncio
async def test_always_allow_releases_the_agents_other_waiting_calls(
    tmp_path,
):
    """Parallel calls must not keep asking after "Always allow".

    The agent asks for several connector calls at once. Answering the newest
    one with "Always allow" must also answer the waiting call that the new
    rule covers, and wake each call on its own channel: the decision used to
    wake whichever call of the agent started waiting first.
    """

    from unittest.mock import patch

    from app.controller.run_controller import (
        InteractionDecisionBody,
        decide_run_interaction,
    )

    task_lock = TaskLock("project-1", asyncio.Queue(), {})
    calls = {
        "call-fetch-1": {
            "actionId": "gmail.fetch_emails",
            "input": {"query": "from:boss@company.com"},
        },
        "call-send": {"actionId": "gmail.send_email"},
        "call-fetch-2": {"actionId": "gmail.fetch_emails", "input": {}},
    }
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
            now=1,
        )
        waiters = {}
        asks = {}
        with run_context_scope(_context(tmp_path)):
            for call_id, arguments in calls.items():
                checkpoint = prepare_tool_checkpoint(
                    raw_tool_call_id=call_id,
                    tool_name="execute_action",
                    arguments=arguments,
                    dispatch_immediately=False,
                    journal=journal,
                )
                waiters[call_id] = asyncio.create_task(
                    authorize_tool_checkpoint(
                        checkpoint,
                        arguments=arguments,
                        toolkit_name="MCP Toolkit",
                        agent_name="worker",
                        task_lock=task_lock,
                        journal=journal,
                    )
                )
                asks[call_id] = (await task_lock.get_queue()).data
            try:
                assert asks["call-fetch-2"]["target_resources"] == [
                    "connector-action:gmail.fetch_emails"
                ]
                assert asks["call-fetch-2"]["allowed_scopes"] == [
                    "once",
                    "space",
                ]
                with (
                    patch(
                        "app.controller.run_controller."
                        "get_default_run_journal",
                        return_value=journal,
                    ),
                    patch(
                        "app.service.task.get_task_lock_if_exists",
                        return_value=task_lock,
                    ),
                ):
                    await decide_run_interaction(
                        "run-1",
                        asks["call-fetch-2"]["interaction_id"],
                        InteractionDecisionBody(
                            decision_request_id="always-allow",
                            decision={
                                "decision": "approved",
                                "scope": "space",
                            },
                            expected_version=0,
                            action_digest=asks["call-fetch-2"][
                                "action_digest"
                            ],
                        ),
                    )
                fetched = await asyncio.wait_for(
                    asyncio.gather(
                        waiters["call-fetch-1"], waiters["call-fetch-2"]
                    ),
                    1,
                )
                await asyncio.sleep(0)
                statuses = {
                    item.approval_id: item.status
                    for item in journal.list_approvals("run-1")
                }
                assert not waiters["call-send"].done()
            finally:
                for waiter in waiters.values():
                    waiter.cancel()
                await asyncio.gather(*waiters.values(), return_exceptions=True)

    assert [decision.effect.value for decision in fetched] == [
        "prompt",
        "prompt",
    ]
    assert statuses == {
        asks["call-fetch-1"]["approval_id"]: "approved",
        asks["call-send"]["approval_id"]: "pending",
        asks["call-fetch-2"]["approval_id"]: "approved",
    }


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("profile_name", "actor_type", "reason"),
    [
        ("full_access", "system", "full_access_profile"),
        ("auto_reviewer", "auto_reviewer", "auto_reviewer_approved"),
    ],
)
async def test_switching_mode_answers_the_waiting_request(
    tmp_path, monkeypatch, profile_name, actor_type, reason
):
    """A request waiting when the person switches mode gets its answer."""

    from unittest.mock import patch

    from app.controller.permission_controller import (
        PermissionProfileBody,
        put_permission_profile,
    )
    from app.service import task as task_service

    task_lock = TaskLock("project-1", asyncio.Queue(), {})
    task_lock.run_context = _context(tmp_path)
    monkeypatch.setitem(task_service.task_locks, "project-1", task_lock)
    arguments = {"path": "report.md", "content": "hello"}
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
            now=1,
        )
        with run_context_scope(_context(tmp_path)):
            checkpoint = prepare_tool_checkpoint(
                raw_tool_call_id="call-1",
                tool_name="write_file",
                arguments=arguments,
                dispatch_immediately=False,
                journal=journal,
            )
            waiter = asyncio.create_task(
                authorize_tool_checkpoint(
                    checkpoint,
                    arguments=arguments,
                    toolkit_name="File Toolkit",
                    agent_name="worker",
                    task_lock=task_lock,
                    journal=journal,
                )
            )
            ask = await task_lock.get_queue()
            try:
                with patch(
                    "app.controller.permission_controller."
                    "get_default_run_journal",
                    return_value=journal,
                ):
                    await put_permission_profile(
                        "space-1",
                        PermissionProfileBody(
                            profile_name=profile_name,
                            request_id="switch-1",
                            updated_by="user-1",
                            expected_revision=0,
                        ),
                    )
                await asyncio.wait_for(waiter, 1)
                dispatch_tool_checkpoint(checkpoint, journal=journal)
                # The Task's later requests no longer ask either.
                later = PermissionPolicyService(journal).evaluate(
                    build_tool_action_descriptor(
                        action_id="call-2",
                        tool_name="write_file",
                        toolkit_name="File Toolkit",
                        safety_class=checkpoint.safety_class,
                        arguments={"path": "other.md"},
                        run_id="run-1",
                        attempt_id=checkpoint.attempt_id,
                        environment_spec_digest="legacy-unbound:run-1",
                        idempotency_key=None,
                        workspace_root=tmp_path,
                    ),
                    space_id="space-1",
                )
            finally:
                waiter.cancel()
                await asyncio.gather(waiter, return_exceptions=True)
        approval = journal.list_approvals("run-1")[0]
        decisions = journal.list_human_interaction_decisions(
            ask.data["approval_id"]
        )
        tool_status = journal.list_tool_calls("run-1")[0].status

    assert approval.status == "approved"
    assert approval.decision["reason"] == reason
    assert [(item.actor_type, item.actor_id) for item in decisions] == [
        (actor_type, "permission_policy")
    ]
    assert tool_status == "dispatched"
    # The Task's later requests follow the new mode too.
    assert later.effect.value == (
        "allow" if profile_name == "full_access" else "prompt"
    )
    assert later.auto_review_eligible is (profile_name == "auto_reviewer")


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("profile_name", "actor_type"),
    [("full_access", "system"), ("auto_reviewer", "auto_reviewer")],
)
async def test_cancelled_mode_change_still_answers_the_approved_request(
    tmp_path, monkeypatch, profile_name, actor_type
):
    """A mode change cancelled mid-release must not strand an approved call.

    A later scan skips approved requests, so the answer has to reach the
    waiting call before the cancellation does.
    """

    from unittest.mock import patch

    from app.controller.permission_controller import (
        PermissionProfileBody,
        put_permission_profile,
    )
    from app.permission_policy.runtime import (
        release_waiting_approvals_in_space,
    )
    from app.service import task as task_service

    loop = asyncio.get_running_loop()
    task_lock = TaskLock("project-1", asyncio.Queue(), {})
    task_lock.run_context = _context(tmp_path)
    monkeypatch.setitem(task_service.task_locks, "project-1", task_lock)
    deliveries: list[str] = []
    put_human_input = task_lock.put_human_input

    async def record_delivery(key: str, value: str) -> None:
        deliveries.append(key)
        await put_human_input(key, value)

    monkeypatch.setattr(task_lock, "put_human_input", record_delivery)
    arguments = {"path": "report.md", "content": "hello"}
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
            now=1,
        )
        request: asyncio.Task | None = None
        decide_approval = journal.decide_approval

        def decide_then_cancel(*args, **kwargs):
            # The decision commits, then the request that changed the mode
            # is cancelled before the answer is delivered.
            result = decide_approval(*args, **kwargs)
            assert request is not None
            loop.call_soon_threadsafe(request.cancel)
            return result

        monkeypatch.setattr(journal, "decide_approval", decide_then_cancel)
        with run_context_scope(_context(tmp_path)):
            checkpoint = prepare_tool_checkpoint(
                raw_tool_call_id="call-1",
                tool_name="write_file",
                arguments=arguments,
                dispatch_immediately=False,
                journal=journal,
            )
            waiter = asyncio.create_task(
                authorize_tool_checkpoint(
                    checkpoint,
                    arguments=arguments,
                    toolkit_name="File Toolkit",
                    agent_name="worker",
                    task_lock=task_lock,
                    journal=journal,
                )
            )
            ask = await task_lock.get_queue()
            try:
                with patch(
                    "app.controller.permission_controller."
                    "get_default_run_journal",
                    return_value=journal,
                ):
                    request = asyncio.create_task(
                        put_permission_profile(
                            "space-1",
                            PermissionProfileBody(
                                profile_name=profile_name,
                                request_id="switch-1",
                                updated_by="user-1",
                                expected_revision=0,
                            ),
                        )
                    )
                    with pytest.raises(asyncio.CancelledError):
                        await request
                await asyncio.wait_for(waiter, 1)
                retried = await release_waiting_approvals_in_space(
                    "space-1", journal=journal
                )
            finally:
                waiter.cancel()
                await asyncio.gather(waiter, return_exceptions=True)
        approval = journal.list_approvals("run-1")[0]
        decisions = journal.list_human_interaction_decisions(
            ask.data["approval_id"]
        )

    # The cancellation still reaches the caller once the answer is out.
    assert request.cancelled()
    assert approval.status == "approved"
    assert [item.actor_type for item in decisions] == [actor_type]
    assert retried == 0
    assert deliveries == [approval_input_key("worker", approval.approval_id)]
