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

import sqlite3

import pytest

from app.permission_policy import (
    PRESET_PROFILES,
    ActionDescriptor,
    PermissionPolicyService,
    PermissionProfileName,
    PolicyEffect,
    build_tool_action_descriptor,
    literal_resource_pattern,
)
from app.run_journal import AttemptEnvironmentBinding, SQLiteRunJournal
from app.run_policy import ToolSafetyClass
from app.workspace_config import (
    EnvironmentConfigResolver,
    LocalMaterialization,
    ProviderModelCapability,
    ThinkingEffort,
    parse_workspace_manifest,
)


def _create_bound_attempt(
    journal: SQLiteRunJournal,
    *,
    run_id: str,
    permission_profile_revision: str,
    runtime_capability_manifest: dict | None = None,
):
    manifest = parse_workspace_manifest(
        f"""
apiVersion: eigent.ai/v1alpha1
kind: WorkspaceBundle
metadata:
  id: bundle_{run_id}
  name: Permission test
  revision: 1
spec:
  models:
    default:
      modelRef: provider://default
      thinkingEffort: medium
"""
    )
    journal.put_workspace_config_revision(
        revision_id=manifest.revision_id,
        bundle_id=manifest.metadata.id,
        revision_number=manifest.metadata.revision,
        manifest=manifest.canonical_payload(),
        created_by="test",
    )
    capability = ProviderModelCapability(
        supported_efforts=tuple(ThinkingEffort),
        default_effort=ThinkingEffort.MEDIUM,
        provider_mapping={effort: effort.value for effort in ThinkingEffort},
        capability_revision="capability-v1",
    )
    spec = EnvironmentConfigResolver().resolve(
        manifest=manifest,
        owner_type="run",
        owner_id=run_id,
        local_materialization=LocalMaterialization(),
        provider_capability=capability,
        permission_profile_revision_override=permission_profile_revision,
        runtime_capability_manifest=runtime_capability_manifest,
    )
    journal.put_effective_environment_spec(spec)
    return journal.create_run_attempt(
        run_id,
        request_id="initial",
        reason="initial_execution",
        activate=True,
        environment=AttemptEnvironmentBinding(
            environment_spec_id=spec.spec_id,
            environment_spec_digest=spec.digest,
            bundle_revision_id=spec.bundle_revision_id,
            permission_profile_revision=spec.permission_profile_revision,
            thinking_effort_requested=spec.thinking_effort_requested.value,
            thinking_effort_effective=spec.thinking_effort_effective.value,
            provider_capability_revision=spec.provider_capability_revision,
        ),
    )


def test_policy_service_creates_digest_bound_approval_and_audit(tmp_path):
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        attempt = journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
            now=1,
        )
        descriptor = ActionDescriptor(
            action_id="action-1",
            tool_name="write_file",
            operation="filesystem.write",
            safety_class=ToolSafetyClass.UNSAFE_WRITE,
            normalized_arguments={"path": "report.md"},
            target_resources=("report.md",),
            external_side_effect=True,
            run_id="run-1",
            attempt_id=attempt.attempt_id,
            environment_spec_digest="e" * 64,
        )

        result = PermissionPolicyService(
            journal
        ).evaluate_and_request_approval(
            descriptor,
            space_id="space-1",
            prompt={"title": "Allow file write?"},
            approval_id="approval-1",
        )

        assert result.decision.effect is PolicyEffect.PROMPT
        assert result.approval is not None
        assert result.approval.expires_at is not None
        assert result.approval.expiry_action == "reject"
        assert result.approval.action_digest == descriptor.action_digest
        interaction = journal.get_human_interaction("approval-1")
        assert interaction is not None
        assert interaction.interaction_type == "approval"
        with journal._lock:
            audit = journal._connection.execute(
                "SELECT * FROM security_audit_events"
            ).fetchall()
        assert len(audit) == 1


def test_persistent_approval_uses_literal_matcher_and_shell_is_once_only(
    tmp_path,
):
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        attempt = journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
            now=1,
        )
        common = {
            "safety_class": ToolSafetyClass.UNSAFE_WRITE,
            "external_side_effect": True,
            "run_id": "run-1",
            "attempt_id": attempt.attempt_id,
            "environment_spec_digest": "e" * 64,
        }
        file_result = PermissionPolicyService(
            journal
        ).evaluate_and_request_approval(
            ActionDescriptor(
                action_id="file-action",
                tool_name="write_to_file",
                operation="filesystem.write",
                normalized_arguments={"filename": "out*.txt"},
                target_resources=("out*.txt",),
                **common,
            ),
            space_id="space-1",
            prompt={"title": "write"},
        )
        journal.ensure_run(run_id="run-2", project_id="project-2")
        shell_attempt = journal.create_run_attempt(
            "run-2",
            request_id="shell",
            reason="initial_execution",
            activate=True,
            now=2,
        )
        terminal_result = PermissionPolicyService(
            journal
        ).evaluate_and_request_approval(
            ActionDescriptor(
                action_id="shell-action",
                tool_name="shell_exec",
                operation="terminal.execute",
                normalized_arguments={"command": "ls"},
                target_resources=("terminal-command:sha256:digest",),
                safety_class=ToolSafetyClass.UNSAFE_WRITE,
                external_side_effect=True,
                run_id="run-2",
                attempt_id=shell_attempt.attempt_id,
                environment_spec_digest="e" * 64,
            ),
            space_id="space-1",
            prompt={"title": "shell"},
        )
        journal.ensure_run(run_id="run-3", project_id="project-3")
        mcp_attempt = journal.create_run_attempt(
            "run-3",
            request_id="mcp",
            reason="initial_execution",
            activate=True,
            now=3,
        )
        mcp_result = PermissionPolicyService(
            journal
        ).evaluate_and_request_approval(
            build_tool_action_descriptor(
                action_id="mcp-action",
                tool_name="search_actions",
                toolkit_name="MCPToolkit",
                safety_class=ToolSafetyClass.UNSAFE_WRITE,
                arguments={"query": "calendar"},
                run_id="run-3",
                attempt_id=mcp_attempt.attempt_id,
                environment_spec_digest="e" * 64,
                idempotency_key=None,
            ),
            space_id="space-1",
            prompt={"title": "search actions"},
        )

        assert file_result.approval is not None
        assert file_result.approval.prompt["allowed_scopes"] == [
            "once",
            "space",
        ]
        matcher = file_result.approval.prompt["rule_matcher"]
        assert matcher == {
            "action_pattern": matcher["action_pattern"],
            "display_operation": "filesystem.write",
            "resource_pattern": "out[*].txt",
            "matcher_kind": "literal_resource",
        }
        assert matcher["action_pattern"].startswith("action-identity:sha256:")
        assert terminal_result.approval is not None
        assert terminal_result.approval.prompt["allowed_scopes"] == ["once"]
        assert terminal_result.approval.prompt["rule_matcher"] is None
        assert mcp_result.approval is not None
        assert mcp_result.approval.prompt["allowed_scopes"] == [
            "once",
            "space",
        ]
        mcp_matcher = mcp_result.approval.prompt["rule_matcher"]
        assert mcp_matcher["action_pattern"].startswith(
            "action-identity:sha256:"
        )
        assert mcp_matcher["display_operation"] == "mcp.tool.write"
        assert mcp_matcher["resource_pattern"].startswith(
            "tool-identity:sha256:"
        )
        assert mcp_matcher["matcher_kind"] == "literal_tool"


def test_large_approval_projection_is_bounded_but_digest_is_full(tmp_path):
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        attempt = journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
            now=1,
        )
        descriptor = ActionDescriptor(
            action_id="large-action",
            tool_name="write_to_file",
            operation="filesystem.write",
            safety_class=ToolSafetyClass.UNSAFE_WRITE,
            normalized_arguments={
                "filename": "report.md",
                "content": "x" * 20_000,
            },
            target_resources=("report.md",),
            external_side_effect=True,
            run_id="run-1",
            attempt_id=attempt.attempt_id,
            environment_spec_digest="e" * 64,
        )

        result = PermissionPolicyService(
            journal
        ).evaluate_and_request_approval(
            descriptor,
            space_id="space-1",
            prompt={"title": "write"},
        )

        assert result.approval is not None
        persisted = result.approval.prompt["action"]["normalized_arguments"]
        assert persisted["truncated"] is True
        assert persisted["size_bytes"] > 16 * 1024
        assert result.approval.action_digest == descriptor.action_digest


def test_space_tool_rule_allows_only_the_same_opaque_tool(tmp_path):
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        attempt = journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
            now=1,
        )
        search = build_tool_action_descriptor(
            action_id="search-1",
            tool_name="search_actions",
            toolkit_name="MCPToolkit",
            safety_class=ToolSafetyClass.UNSAFE_WRITE,
            arguments={"query": "calendar"},
            run_id="run-1",
            attempt_id=attempt.attempt_id,
            environment_spec_digest="e" * 64,
            idempotency_key=None,
        )
        journal.create_approval_rule(
            rule_id="allow-search-actions",
            space_id="space-1",
            effect="allow",
            action_pattern="mcp.tool.write",
            resource_pattern=search.target_resources[0],
            scope="space",
            run_id=None,
            source_interaction_id=None,
            expires_at=None,
            created_by="user-1",
            now=2,
        )
        repeated_search = build_tool_action_descriptor(
            action_id="search-2",
            tool_name="search_actions",
            toolkit_name="MCPToolkit",
            safety_class=ToolSafetyClass.UNSAFE_WRITE,
            arguments={"query": "email"},
            run_id="run-1",
            attempt_id=attempt.attempt_id,
            environment_spec_digest="e" * 64,
            idempotency_key=None,
        )
        execute = build_tool_action_descriptor(
            action_id="execute-1",
            tool_name="execute_action",
            toolkit_name="MCPToolkit",
            safety_class=ToolSafetyClass.UNSAFE_WRITE,
            arguments={"action": "send"},
            run_id="run-1",
            attempt_id=attempt.attempt_id,
            environment_spec_digest="e" * 64,
            idempotency_key=None,
        )
        service = PermissionPolicyService(journal)

        assert (
            service.evaluate(repeated_search, space_id="space-1").effect
            is PolicyEffect.ALLOW
        )
        assert (
            service.evaluate(execute, space_id="space-1").effect
            is PolicyEffect.PROMPT
        )


def _profile_values(profile_name):
    preset = PRESET_PROFILES[PermissionProfileName(profile_name)]
    return {
        "profile_name": preset.name.value,
        "sandbox_mode": preset.sandbox_mode,
        "approval_mode": preset.approval_mode,
        "reviewer_mode": preset.reviewer_mode,
    }


def _write_descriptor(attempt):
    return ActionDescriptor(
        action_id="action-1",
        tool_name="write_file",
        operation="filesystem.write",
        safety_class=ToolSafetyClass.UNSAFE_WRITE,
        normalized_arguments={"path": "report.md"},
        target_resources=("report.md",),
        external_side_effect=True,
        run_id=attempt.run_id,
        attempt_id=attempt.attempt_id,
        environment_spec_digest="e" * 64,
    )


@pytest.mark.parametrize(
    ("started_in", "changed_to", "expected"),
    [
        # Switching to Full access used to keep asking until the next Task.
        ("request_approval", "full_access", PolicyEffect.ALLOW),
        ("read_only", "full_access", PolicyEffect.ALLOW),
        # A narrower mode applies at once.
        ("full_access", "request_approval", PolicyEffect.PROMPT),
        ("request_approval", "read_only", PolicyEffect.DENY),
    ],
)
def test_running_task_follows_the_mode_the_person_changes(
    tmp_path, started_in, changed_to, expected
):
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        first = journal.put_space_permission_profile(
            space_id="space-1",
            updated_by="user-1",
            now=2,
            **_profile_values(started_in),
        )
        pinned_revision = f"space:space-1:{first.revision}"
        attempt = _create_bound_attempt(
            journal,
            run_id="run-1",
            permission_profile_revision=pinned_revision,
        )
        journal.put_space_permission_profile(
            space_id="space-1",
            updated_by="user-1",
            expected_revision=first.revision,
            now=3,
            **_profile_values(changed_to),
        )

        decision = PermissionPolicyService(journal).evaluate(
            _write_descriptor(attempt),
            space_id="space-1",
            permission_profile_revision=pinned_revision,
        )

    assert decision.effect is expected


def test_running_task_follows_a_mode_chosen_after_the_default(tmp_path):
    # A Space that never had a mode starts its Task on the default.
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        attempt = _create_bound_attempt(
            journal,
            run_id="run-1",
            permission_profile_revision="legacy-bundle-digest",
        )
        before = PermissionPolicyService(journal).evaluate(
            _write_descriptor(attempt),
            space_id="space-1",
            permission_profile_revision="legacy-bundle-digest",
        )
        journal.put_space_permission_profile(
            space_id="space-1",
            updated_by="user-1",
            now=3,
            **_profile_values("full_access"),
        )
        after = PermissionPolicyService(journal).evaluate(
            _write_descriptor(attempt),
            space_id="space-1",
            permission_profile_revision="legacy-bundle-digest",
        )

    assert before.effect is PolicyEffect.PROMPT
    assert after.effect is PolicyEffect.ALLOW


@pytest.mark.parametrize(
    "wider", ["request_approval", "auto_reviewer", "full_access"]
)
def test_running_task_keeps_its_mode_when_another_process_widens_it(
    tmp_path, wider
):
    path = tmp_path / "journal.sqlite3"
    with SQLiteRunJournal(path) as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        first = journal.put_space_permission_profile(
            space_id="space-1",
            updated_by="user-1",
            now=2,
            **_profile_values("read_only"),
        )
        pinned_revision = f"space:space-1:{first.revision}"
        attempt = _create_bound_attempt(
            journal,
            run_id="run-1",
            permission_profile_revision=pinned_revision,
        )
        # Another process (here, another store on the same file) widens the
        # Space while this Task runs.
        with SQLiteRunJournal(path) as other:
            other.put_space_permission_profile(
                space_id="space-1",
                updated_by="user-1",
                expected_revision=first.revision,
                now=3,
                **_profile_values(wider),
            )

        decision = PermissionPolicyService(journal).evaluate(
            _write_descriptor(attempt),
            space_id="space-1",
            permission_profile_revision=pinned_revision,
        )

    assert decision.effect is PolicyEffect.DENY


def test_task_in_a_bundle_space_keeps_its_mode(tmp_path):
    # A Workspace Bundle may cap the Space's mode when a Task starts. A
    # live change must not lift that cap, so such a Task keeps its mode.
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        first = journal.put_space_permission_profile(
            space_id="space-1",
            updated_by="user-1",
            now=2,
            **_profile_values("request_approval"),
        )
        pinned_revision = f"space:space-1:{first.revision}"
        attempt = _create_bound_attempt(
            journal,
            run_id="run-1",
            permission_profile_revision=pinned_revision,
            runtime_capability_manifest={
                "workspace_bundle": {"revision_id": "bundle-revision-1"}
            },
        )
        journal.put_space_permission_profile(
            space_id="space-1",
            updated_by="user-1",
            expected_revision=first.revision,
            now=3,
            **_profile_values("full_access"),
        )

        decision = PermissionPolicyService(journal).evaluate(
            _write_descriptor(attempt),
            space_id="space-1",
            permission_profile_revision=pinned_revision,
        )

    assert decision.effect is PolicyEffect.PROMPT


def test_task_with_a_preset_mode_keeps_it(tmp_path):
    # A Bundle-capped or command-line Task records a preset, not the Space.
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        pinned_revision = PRESET_PROFILES[
            PermissionProfileName.REQUEST_APPROVAL
        ].revision
        attempt = _create_bound_attempt(
            journal,
            run_id="run-1",
            permission_profile_revision=pinned_revision,
        )
        journal.put_space_permission_profile(
            space_id="space-1",
            updated_by="user-1",
            now=3,
            **_profile_values("full_access"),
        )

        decision = PermissionPolicyService(journal).evaluate(
            _write_descriptor(attempt),
            space_id="space-1",
            permission_profile_revision=pinned_revision,
        )

    assert decision.effect is PolicyEffect.PROMPT


def test_auto_reviewer_approves_routine_actions_and_prompts_for_danger(
    tmp_path,
):
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        profile = journal.put_space_permission_profile(
            space_id="space-1",
            profile_name="auto_reviewer",
            sandbox_mode="workspace-write",
            approval_mode="on-request",
            reviewer_mode="auto_reviewer",
            updated_by="user-1",
            now=2,
        )
        revision = f"space:space-1:{profile.revision}"
        attempt = _create_bound_attempt(
            journal,
            run_id="run-1",
            permission_profile_revision=revision,
        )
        service = PermissionPolicyService(journal)

        eligible = ActionDescriptor(
            action_id="action-write",
            tool_name="write_file",
            operation="filesystem.write",
            safety_class=ToolSafetyClass.UNSAFE_WRITE,
            normalized_arguments={"path": "report.md"},
            target_resources=("report.md",),
            external_side_effect=True,
            run_id="run-1",
            attempt_id=attempt.attempt_id,
            environment_spec_digest="e" * 64,
        )
        forbidden = ActionDescriptor(
            action_id="action-delete",
            tool_name="delete_file",
            operation="filesystem.delete",
            safety_class=ToolSafetyClass.UNSAFE_WRITE,
            normalized_arguments={"path": "report.md"},
            target_resources=("report.md",),
            external_side_effect=True,
            run_id="run-1",
            attempt_id=attempt.attempt_id,
            environment_spec_digest="e" * 64,
        )
        routine_mcp_write = ActionDescriptor(
            action_id="action-mcp",
            tool_name="todo_write",
            operation="mcp.tool.write",
            safety_class=ToolSafetyClass.UNSAFE_WRITE,
            normalized_arguments={"todo": "finish report"},
            target_resources=("tool-identity:sha256:todo-write",),
            external_side_effect=True,
            run_id="run-1",
            attempt_id=attempt.attempt_id,
            environment_spec_digest="e" * 64,
        )

        allowed = service.evaluate_and_request_approval(
            eligible,
            space_id="space-1",
            prompt={"title": "write"},
            permission_profile_revision=revision,
        )
        prompted = service.evaluate_and_request_approval(
            forbidden,
            space_id="space-1",
            prompt={"title": "delete"},
            permission_profile_revision=revision,
        )
        mcp_allowed = service.evaluate_and_request_approval(
            routine_mcp_write,
            space_id="space-1",
            prompt={"title": "update todo"},
            permission_profile_revision=revision,
        )

        assert allowed.decision.effect is PolicyEffect.ALLOW
        assert allowed.decision.reason == "auto_reviewer_approved"
        assert allowed.approval is None
        assert prompted.decision.effect is PolicyEffect.PROMPT
        assert prompted.approval is not None
        assert mcp_allowed.decision.effect is PolicyEffect.ALLOW
        assert mcp_allowed.decision.reason == "auto_reviewer_approved"
        assert mcp_allowed.approval is None


def test_sqlite_tampering_cannot_enable_profile_or_allow_rule(tmp_path):
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        attempt = journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
        )
        descriptor = ActionDescriptor(
            action_id="action-1",
            tool_name="write_file",
            operation="filesystem.write",
            safety_class=ToolSafetyClass.UNSAFE_WRITE,
            normalized_arguments={"path": "report.md"},
            target_resources=("report.md",),
            external_side_effect=True,
            run_id="run-1",
            attempt_id=attempt.attempt_id,
            environment_spec_digest="e" * 64,
        )
        with journal._lock:
            journal._connection.execute(
                """
                UPDATE run_attempts
                SET permission_profile_revision = 'preset:full_access:v1'
                WHERE attempt_id = ?
                """,
                (attempt.attempt_id,),
            )
            journal._connection.execute(
                """
                INSERT INTO approval_rules(
                    rule_id, space_id, effect, action_pattern,
                    resource_pattern, scope, run_id,
                    source_interaction_id, expires_at, created_by, created_at
                ) VALUES (
                    'forged-rule', 'space-1', 'allow', '*', NULL, 'space',
                    NULL, NULL, NULL, 'sqlite-tamper', 1
                )
                """
            )

        # Idempotent recovery reads must not turn forged rows into live
        # control-plane attestations.
        journal.create_approval_rule(
            rule_id="forged-rule",
            space_id="space-1",
            effect="allow",
            action_pattern="*",
            resource_pattern=None,
            scope="space",
            run_id=None,
            source_interaction_id=None,
            expires_at=None,
            created_by="sqlite-tamper",
            now=1,
        )

        decision = PermissionPolicyService(journal).evaluate(
            descriptor,
            space_id="space-1",
            permission_profile_revision="preset:full_access:v1",
        )

        assert decision.effect is PolicyEffect.PROMPT
        assert decision.matched_rule_id is None


def _gateway_call(attempt, tool_name, arguments, action_id, workspace):
    return build_tool_action_descriptor(
        action_id=action_id,
        tool_name=tool_name,
        toolkit_name="MCP Toolkit",
        safety_class=ToolSafetyClass.UNSAFE_WRITE,
        arguments=arguments,
        run_id=attempt.run_id,
        attempt_id=attempt.attempt_id,
        environment_spec_digest="e" * 64,
        idempotency_key=None,
        workspace_root=workspace,
    )


def _always_allow(journal, descriptor, *, actor_type="user"):
    """Ask, then answer the request as the decision endpoint does."""

    asked = PermissionPolicyService(journal).evaluate_and_request_approval(
        descriptor,
        space_id="space-1",
        prompt={"title": descriptor.tool_name},
        approval_id=f"approval:{descriptor.action_id}",
    )
    assert asked.approval is not None
    assert asked.approval.prompt["allowed_scopes"] == ["once", "space"]
    matcher = asked.approval.prompt["rule_matcher"]
    journal.decide_approval(
        asked.approval.approval_id,
        decision="approved",
        details={"scope": "space"},
        expected_version=asked.approval.version,
        action_digest=asked.approval.action_digest,
        decision_request_id=f"decision:{descriptor.action_id}",
        actor_type=actor_type,
        decision_scope="space",
        rule_space_id="space-1",
        rule_id=f"approval-rule:{asked.approval.approval_id}:space",
        rule_action_pattern=matcher["action_pattern"],
        rule_resource_pattern=matcher["resource_pattern"],
        continue_active_attempt=True,
    )


def _effect(journal, descriptor):
    return (
        PermissionPolicyService(journal)
        .evaluate(descriptor, space_id="space-1")
        .effect
    )


def test_always_allow_covers_later_calls_of_the_same_connector_action(
    tmp_path,
):
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        attempt = journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
            now=1,
        )

        def call(name, arguments):
            call.count += 1
            return _gateway_call(
                attempt, name, arguments, f"call-{call.count}", workspace
            )

        call.count = 0
        _always_allow(
            journal,
            call(
                "execute_action",
                {"actionId": "gmail.fetch_emails", "input": {"max": 5}},
            ),
        )

        # The same action with any other input is the same kind of request.
        assert (
            _effect(
                journal,
                call(
                    "execute_action",
                    {
                        "actionId": "gmail.fetch_emails",
                        "input": {
                            "query": "from:boss@company.com",
                            "label": "INBOX",
                        },
                    },
                ),
            )
            is PolicyEffect.ALLOW
        )
        # Another action, another gateway tool, or the same action reaching
        # a file outside the workspace still asks.
        for name, arguments in (
            ("execute_action", {"actionId": "gmail.list_labels"}),
            ("execute_action", {"actionId": "gmail.send_email"}),
            ("get_action_guide", {"actionId": "gmail.fetch_emails"}),
            (
                "execute_action",
                {
                    "actionId": "gmail.fetch_emails",
                    "input": {"save_to": str(tmp_path / "out.txt")},
                },
            ),
        ):
            assert _effect(journal, call(name, arguments)) is (
                PolicyEffect.PROMPT
            ), (name, arguments)


@pytest.mark.parametrize(
    ("tool_name", "action", "other_action", "key", "value", "other_value"),
    [
        ("manage_notes", "append", "replace", "path", "notes.md", "todo.md"),
        (
            "web_actions",
            "navigate",
            "click",
            "url",
            "https://example.org/",
            "https://example.com/",
        ),
    ],
)
def test_always_allow_for_an_action_on_one_resource(
    tmp_path, tool_name, action, other_action, key, value, other_value
):
    # A tool that names an action and one file or URL keeps "Always allow".
    # The rule covers that action on that resource only.
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        attempt = journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
            now=1,
        )

        def call(arguments):
            call.count += 1
            return _gateway_call(
                attempt, tool_name, arguments, f"call-{call.count}", workspace
            )

        call.count = 0
        first = call({"action": action, key: value})
        assert len(first.target_resources) == 2
        _always_allow(journal, first)
        rule = journal.list_approval_rules(space_id="space-1")[0]
        concrete = next(
            item
            for item in first.target_resources
            if not item.startswith("connector-action:")
        )

        same = call({"action": action, key: value})
        other_action_call = call({"action": other_action, key: value})
        other_resource_call = call({"action": action, key: other_value})
        effects = {
            "same": _effect(journal, same),
            "other action": _effect(journal, other_action_call),
            "other resource": _effect(journal, other_resource_call),
        }

    # The resource matcher is the concrete resource; the action identity
    # carries the action.
    assert rule.resource_pattern == literal_resource_pattern(concrete)
    assert other_action_call.risk_tags == first.risk_tags
    assert effects == {
        "same": PolicyEffect.ALLOW,
        "other action": PolicyEffect.PROMPT,
        "other resource": PolicyEffect.PROMPT,
    }


def test_action_on_two_resources_stays_approve_once(tmp_path):
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        attempt = journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
            now=1,
        )
        asked = PermissionPolicyService(journal).evaluate_and_request_approval(
            _gateway_call(
                attempt,
                "manage_notes",
                {
                    "action": "move",
                    "source_path": "notes.md",
                    "destination_path": "archive/notes.md",
                },
                "call-1",
                workspace,
            ),
            space_id="space-1",
            prompt={"title": "manage_notes"},
            approval_id="approval:call-1",
        )

    assert asked.approval is not None
    assert asked.approval.prompt["allowed_scopes"] == ["once"]
    assert asked.approval.prompt["rule_matcher"] is None


def test_always_allow_still_applies_after_the_app_restarts(tmp_path):
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    path = tmp_path / "journal.sqlite3"
    with SQLiteRunJournal(path) as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        attempt = journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
            now=1,
        )
        _always_allow(
            journal,
            _gateway_call(
                attempt,
                "execute_action",
                {"actionId": "gmail.fetch_emails"},
                "call-1",
                workspace,
            ),
        )

    # The grant used to be trusted only by the process that recorded it,
    # so every "Always allow" was forgotten when Eigent restarted.
    with SQLiteRunJournal(path) as journal:
        journal.ensure_run(run_id="run-2", project_id="project-2")
        later = journal.create_run_attempt(
            "run-2",
            request_id="initial",
            reason="initial_execution",
            activate=True,
            now=10,
        )
        decision = PermissionPolicyService(journal).evaluate(
            _gateway_call(
                later,
                "execute_action",
                {"actionId": "gmail.fetch_emails", "input": {"max": 20}},
                "call-2",
                workspace,
            ),
            space_id="space-1",
        )
        other_space = PermissionPolicyService(journal).evaluate(
            _gateway_call(
                later,
                "execute_action",
                {"actionId": "gmail.fetch_emails"},
                "call-3",
                workspace,
            ),
            space_id="space-2",
        )

    assert decision.effect is PolicyEffect.ALLOW
    assert decision.reason == "matched_allow_rule"
    assert other_space.effect is PolicyEffect.PROMPT


def test_rule_written_by_another_process_waits_for_a_restart(tmp_path):
    # Saved rules are re-trusted only when the store opens. A rule another
    # process writes while the app runs never widens a live Task.
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    path = tmp_path / "journal.sqlite3"
    with SQLiteRunJournal(path) as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        attempt = journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
            now=1,
        )
        with SQLiteRunJournal(path) as other:
            _always_allow(
                other,
                _gateway_call(
                    attempt,
                    "execute_action",
                    {"actionId": "gmail.fetch_emails"},
                    "call-1",
                    workspace,
                ),
            )
        live = PermissionPolicyService(journal).evaluate(
            _gateway_call(
                attempt,
                "execute_action",
                {"actionId": "gmail.fetch_emails"},
                "call-2",
                workspace,
            ),
            space_id="space-1",
        )

    with SQLiteRunJournal(path) as journal:
        attempt = journal.list_run_attempts("run-1")[-1]
        restarted = PermissionPolicyService(journal).evaluate(
            _gateway_call(
                attempt,
                "execute_action",
                {"actionId": "gmail.fetch_emails"},
                "call-3",
                workspace,
            ),
            space_id="space-1",
        )

    assert live.effect is PolicyEffect.PROMPT
    assert restarted.effect is PolicyEffect.ALLOW


@pytest.mark.parametrize(
    "tamper",
    ["system_actor", "widened_resource", "unoffered_scope", "other_space"],
)
def test_persisted_rule_without_the_persons_decision_stays_inert(
    tmp_path, tamper
):
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    path = tmp_path / "journal.sqlite3"
    with SQLiteRunJournal(path) as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        attempt = journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
            now=1,
        )
        _always_allow(
            journal,
            _gateway_call(
                attempt,
                "execute_action",
                {"actionId": "gmail.fetch_emails"},
                "call-1",
                workspace,
            ),
            actor_type="system" if tamper == "system_actor" else "user",
        )
    with sqlite3.connect(path) as connection:
        if tamper == "widened_resource":
            connection.execute(
                "UPDATE approval_rules SET resource_pattern = '*'"
            )
        elif tamper == "unoffered_scope":
            connection.execute(
                """
                UPDATE approvals SET prompt_json = json_set(
                    prompt_json, '$.allowed_scopes', json('["once"]')
                )
                """
            )
        elif tamper == "other_space":
            connection.execute(
                "UPDATE approval_rules SET space_id = 'space-2'"
            )

    with SQLiteRunJournal(path) as journal:
        attempt = journal.list_run_attempts("run-1")[-1]
        for space_id in ("space-1", "space-2"):
            decision = PermissionPolicyService(journal).evaluate(
                _gateway_call(
                    attempt,
                    "execute_action",
                    {"actionId": "gmail.fetch_emails"},
                    "call-2",
                    workspace,
                ),
                space_id=space_id,
            )
            assert decision.effect is PolicyEffect.PROMPT


@pytest.mark.parametrize("failing_call", [1, 2])
def test_release_keeps_approved_requests_when_one_fails(
    tmp_path, monkeypatch, failing_call
):
    # Requests approved before or after an unexpected error are returned, so
    # their waiting tool calls are told; only the failed one keeps waiting.
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        attempt = journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
            now=1,
        )
        service = PermissionPolicyService(journal)
        waiting = {}
        for action_id in ("first", "second", "third"):
            result = service.evaluate_and_request_approval(
                _gateway_call(
                    attempt,
                    "execute_action",
                    {"actionId": "gmail.fetch_emails", "input": {"n": 1}},
                    action_id,
                    workspace,
                ),
                space_id="space-1",
                prompt={"title": action_id, "agent": "worker"},
                approval_id=f"approval:{action_id}",
            )
            assert result.approval is not None
            waiting[action_id] = result.approval
        first = waiting["first"]
        matcher = first.prompt["rule_matcher"]
        journal.decide_approval(
            first.approval_id,
            decision="approved",
            details={"scope": "space"},
            expected_version=first.version,
            action_digest=first.action_digest,
            decision_request_id="decision-first",
            decision_scope="space",
            rule_space_id="space-1",
            rule_id=f"approval-rule:{first.approval_id}:space",
            rule_action_pattern=matcher["action_pattern"],
            rule_resource_pattern=matcher["resource_pattern"],
            continue_active_attempt=True,
        )
        decide = journal.decide_approval
        calls = []

        def flaky_decide(approval_id, **kwargs):
            calls.append(approval_id)
            if len(calls) == failing_call:
                raise sqlite3.OperationalError("database is locked")
            return decide(approval_id, **kwargs)

        monkeypatch.setattr(journal, "decide_approval", flaky_decide)
        released = service.release_covered_approvals(
            run_id="run-1",
            attempt_id=attempt.attempt_id,
            space_id="space-1",
            continue_active_attempt=True,
        )
        statuses = {
            item.approval_id: item.status
            for item in journal.list_approvals("run-1")
        }

    assert len(calls) == 2
    failed = calls[failing_call - 1]
    succeeded = calls[2 - failing_call]
    assert [item.approval_id for item in released] == [succeeded]
    assert statuses[failed] == "pending"
    assert statuses[succeeded] == "approved"


def test_release_approves_only_waiting_requests_the_new_rule_covers(
    tmp_path,
):
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        attempt = journal.create_run_attempt(
            "run-1",
            request_id="initial",
            reason="initial_execution",
            activate=True,
            now=1,
        )
        service = PermissionPolicyService(journal)
        waiting = {}
        for action_id, arguments in (
            ("first", {"actionId": "gmail.fetch_emails", "input": {"n": 1}}),
            ("second", {"actionId": "gmail.fetch_emails", "input": {"n": 2}}),
            ("send", {"actionId": "gmail.send_email"}),
        ):
            result = service.evaluate_and_request_approval(
                _gateway_call(
                    attempt, "execute_action", arguments, action_id, workspace
                ),
                space_id="space-1",
                prompt={"title": action_id, "agent": "worker"},
                approval_id=f"approval:{action_id}",
            )
            assert result.approval is not None
            waiting[action_id] = result.approval
        first = waiting["first"]
        matcher = first.prompt["rule_matcher"]
        journal.decide_approval(
            first.approval_id,
            decision="approved",
            details={"scope": "space"},
            expected_version=first.version,
            action_digest=first.action_digest,
            decision_request_id="decision-first",
            decision_scope="space",
            rule_space_id="space-1",
            rule_id=f"approval-rule:{first.approval_id}:space",
            rule_action_pattern=matcher["action_pattern"],
            rule_resource_pattern=matcher["resource_pattern"],
            continue_active_attempt=True,
        )

        released = service.release_covered_approvals(
            run_id="run-1",
            attempt_id=attempt.attempt_id,
            space_id="space-1",
            continue_active_attempt=True,
        )
        again = service.release_covered_approvals(
            run_id="run-1",
            attempt_id=attempt.attempt_id,
            space_id="space-1",
            continue_active_attempt=True,
        )
        statuses = {
            item.approval_id: item.status
            for item in journal.list_approvals("run-1")
        }
        decisions = journal.list_human_interaction_decisions("approval:second")

    assert [item.approval_id for item in released] == ["approval:second"]
    assert again == []
    assert statuses == {
        "approval:first": "approved",
        "approval:second": "approved",
        "approval:send": "pending",
    }
    assert released[0].decision == {
        "decision": "approved",
        "matched_rule_id": "approval-rule:approval:first:space",
        "reason": "matched_allow_rule",
        "scope": "space",
    }
    assert [(item.actor_type, item.actor_id) for item in decisions] == [
        ("system", "permission_policy")
    ]
    assert journal.approval_decision_is_trusted(
        "approval:second",
        version=released[0].version,
        action_digest=released[0].action_digest,
    )
