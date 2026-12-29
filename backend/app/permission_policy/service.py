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

"""Persistence-aware policy evaluation and Approval creation."""

from __future__ import annotations

import logging
import time
import uuid
from dataclasses import dataclass, replace
from typing import Any

from app.permission_policy.engine import PermissionPolicyEngine
from app.permission_policy.models import (
    PRESET_PROFILES,
    ActionDescriptor,
    PermissionProfile,
    PermissionProfileName,
    PolicyDecision,
    PolicyEffect,
    PolicyRule,
    literal_resource_pattern,
    persistent_rule_resource,
)
from app.run_journal import (
    ApprovalRecord,
    IdempotencyConflictError,
    InvalidRunTransitionError,
    OptimisticConcurrencyError,
    SQLiteRunJournal,
)
from app.run_policy import ToolSafetyClass
from app.workspace_config.models import EffectiveEnvironmentSpec

logger = logging.getLogger("permission_policy")

DEFAULT_TOOL_APPROVAL_TTL_SECONDS = 24 * 60 * 60
# How much each mode lets a Task do without asking, narrowest first.
_PROFILE_BREADTH = {
    PermissionProfileName.READ_ONLY: 0,
    PermissionProfileName.REQUEST_APPROVAL: 1,
    PermissionProfileName.AUTO_REVIEWER: 2,
    PermissionProfileName.FULL_ACCESS: 3,
}


@dataclass(frozen=True)
class PolicyEvaluationResult:
    decision: PolicyDecision
    approval: ApprovalRecord | None


class PermissionPolicyService:
    def __init__(
        self,
        journal: SQLiteRunJournal,
        *,
        engine: PermissionPolicyEngine | None = None,
    ) -> None:
        self._journal = journal
        self._engine = engine or PermissionPolicyEngine()

    def profile_for_space(self, space_id: str) -> PermissionProfile:
        record = self._journal.get_space_permission_profile(space_id)
        if record is None:
            return PRESET_PROFILES[PermissionProfileName.REQUEST_APPROVAL]
        return PermissionProfile(
            name=PermissionProfileName(record.profile_name),
            sandbox_mode=record.sandbox_mode,
            approval_mode=record.approval_mode,
            reviewer_mode=record.reviewer_mode,
            revision=f"space:{space_id}:{record.revision}",
        )

    def profile_for_revision(
        self,
        *,
        space_id: str,
        revision: str | None,
    ) -> PermissionProfile:
        if revision is None:
            return self.profile_for_space(space_id)
        for preset in PRESET_PROFILES.values():
            if preset.revision == revision:
                return preset
        record = self._journal.get_space_permission_profile_revision(revision)
        if record is not None and record.space_id == space_id:
            return PermissionProfile(
                name=PermissionProfileName(record.profile_name),
                sandbox_mode=record.sandbox_mode,
                approval_mode=record.approval_mode,
                reviewer_mode=record.reviewer_mode,
                revision=record.revision_id,
            )
        # Legacy EnvironmentSpecs carry the Bundle permission digest rather
        # than a Space profile revision. Preserve the identifier for audit
        # while using the conservative request-approval behavior.
        return replace(
            PRESET_PROFILES[PermissionProfileName.REQUEST_APPROVAL],
            revision=revision,
        )

    def evaluate(
        self,
        descriptor: ActionDescriptor,
        *,
        space_id: str,
        permission_profile_revision: str | None = None,
    ) -> PolicyDecision:
        profile = self._effective_profile(
            space_id=space_id,
            revision=permission_profile_revision,
            attempt_id=descriptor.attempt_id,
        )
        records = self._journal.list_approval_rules(
            space_id=space_id,
            run_id=descriptor.run_id,
        )
        rules = tuple(
            PolicyRule(
                rule_id=record.rule_id,
                effect=PolicyEffect(record.effect),
                action_pattern=record.action_pattern,
                resource_pattern=record.resource_pattern,
                scope=record.scope,
                run_id=record.run_id,
            )
            for record in records
            if record.effect != PolicyEffect.ALLOW.value
            or self._journal.approval_rule_is_trusted(record.rule_id)
        )
        attempt = self._journal.get_run_attempt(descriptor.attempt_id)
        if attempt is not None and attempt.environment_spec_id:
            spec_record = self._journal.get_effective_environment_spec(
                attempt.environment_spec_id
            )
            if spec_record is not None:
                spec = EffectiveEnvironmentSpec.model_validate(
                    spec_record.spec
                )
                if isinstance(
                    spec.semantic_spec.get(
                        "runtime_capability_manifest", {}
                    ).get("workspace_bundle"),
                    dict,
                ):
                    bundle_rules = (
                        spec.semantic_spec.get("bundle", {})
                        .get("spec", {})
                        .get("permissions", {})
                        .get("rules", [])
                    )
                    rules += tuple(
                        PolicyRule(
                            rule_id=(f"bundle:{spec.manifest_digest}:{index}"),
                            # A shared Bundle may only make local policy more
                            # restrictive. Explicit Space/Run approval rules
                            # remain the sole source of durable allow grants.
                            effect=(
                                PolicyEffect.PROMPT
                                if item.get("effect") == "allow"
                                else PolicyEffect(item["effect"])
                            ),
                            action_pattern=str(item["action"]),
                            scope="run",
                            run_id=descriptor.run_id,
                        )
                        for index, item in enumerate(bundle_rules)
                        if isinstance(item, dict)
                        and item.get("effect") in {"allow", "prompt", "deny"}
                        and isinstance(item.get("action"), str)
                    )
        return self._engine.evaluate(
            descriptor,
            profile=profile,
            rules=rules,
        )

    def _effective_profile(
        self,
        *,
        space_id: str,
        revision: str | None,
        attempt_id: str,
    ) -> PermissionProfile:
        profile = self.profile_for_revision(
            space_id=space_id,
            revision=revision,
        )
        if profile.name in {
            PermissionProfileName.AUTO_REVIEWER,
            PermissionProfileName.FULL_ACCESS,
        } and not self._journal.attempt_permission_profile_is_trusted(
            attempt_id,
            profile.revision,
        ):
            profile = replace(
                PRESET_PROFILES[PermissionProfileName.REQUEST_APPROVAL],
                revision=f"untrusted:{profile.revision}",
            )
        live = self._live_space_profile(
            space_id=space_id,
            revision=revision,
            attempt_id=attempt_id,
            current=profile,
        )
        return live if live is not None else profile

    def _live_space_profile(
        self,
        *,
        space_id: str,
        revision: str | None,
        attempt_id: str,
        current: PermissionProfile,
    ) -> PermissionProfile | None:
        """The Space's current mode, when a running Task should follow it.

        A Task records the Space's approval mode when it starts. When the
        person changes that mode while the Task runs, its next requests
        follow the new mode. A narrower mode applies at once. A wider one
        applies only when the person chose it in this process. A Task whose
        mode a Workspace Bundle capped, or that the command line inherited,
        keeps its own.
        """

        if revision is not None and revision.startswith("space:"):
            if not revision.startswith(f"space:{space_id}:"):
                return None
        elif revision is not None and any(
            preset.revision == revision for preset in PRESET_PROFILES.values()
        ):
            return None
        record = self._journal.get_space_permission_profile(space_id)
        if record is None:
            return None
        live_revision = f"space:{space_id}:{record.revision}"
        if live_revision == revision:
            return None
        attempt = self._journal.get_run_attempt(attempt_id)
        if attempt is None:
            return None
        if attempt.environment_spec_id:
            spec_record = self._journal.get_effective_environment_spec(
                attempt.environment_spec_id
            )
            if spec_record is None:
                return None
            manifest = EffectiveEnvironmentSpec.model_validate(
                spec_record.spec
            ).semantic_spec.get("runtime_capability_manifest", {})
            if not isinstance(manifest, dict) or manifest.get(
                "workspace_bundle"
            ):
                return None
        live = PermissionProfile(
            name=PermissionProfileName(record.profile_name),
            sandbox_mode=record.sandbox_mode,
            approval_mode=record.approval_mode,
            reviewer_mode=record.reviewer_mode,
            revision=live_revision,
        )
        if _PROFILE_BREADTH[live.name] > _PROFILE_BREADTH[
            current.name
        ] and not self._journal.space_permission_profile_is_trusted(
            live_revision
        ):
            # Any widening, Read only to Ask too, needs the person's own
            # choice in this process; another process cannot widen a Task.
            return None
        return live

    def evaluate_and_request_approval(
        self,
        descriptor: ActionDescriptor,
        *,
        space_id: str,
        prompt: dict[str, Any],
        step_id: str | None = None,
        approval_id: str | None = None,
        expires_at: float | None = None,
        permission_profile_revision: str | None = None,
    ) -> PolicyEvaluationResult:
        decision = self.evaluate(
            descriptor,
            space_id=space_id,
            permission_profile_revision=permission_profile_revision,
        )
        auto_reviewed = (
            decision.effect is PolicyEffect.PROMPT
            and decision.auto_review_eligible
        )
        if auto_reviewed:
            decision = replace(
                decision,
                effect=PolicyEffect.ALLOW,
                reason="auto_reviewer_approved",
            )
        audit_id = f"policy-evaluation:{descriptor.action_id}:{decision.action_digest}"
        self._journal.append_security_audit_event(
            audit_event_id=audit_id,
            space_id=space_id,
            run_id=descriptor.run_id,
            event_type=f"permission.action.{decision.effect.value}",
            actor_type="auto_reviewer" if auto_reviewed else "system",
            action_digest=descriptor.action_digest,
            details={
                "operation": descriptor.operation,
                "tool_name": descriptor.tool_name,
                "reason": decision.reason,
                "matched_rule_id": decision.matched_rule_id,
                "auto_review_eligible": decision.auto_review_eligible,
                "auto_reviewed": auto_reviewed,
            },
        )
        if decision.effect is not PolicyEffect.PROMPT:
            return PolicyEvaluationResult(decision=decision, approval=None)
        profile = self._effective_profile(
            space_id=space_id,
            revision=permission_profile_revision,
            attempt_id=descriptor.attempt_id,
        )
        identifier = approval_id or f"approval_{uuid.uuid4().hex}"
        if expires_at is None:
            existing = next(
                (
                    item
                    for item in self._journal.list_approvals(descriptor.run_id)
                    if item.approval_id == identifier
                ),
                None,
            )
            expires_at = (
                existing.expires_at
                if existing is not None and existing.expires_at is not None
                else time.time() + DEFAULT_TOOL_APPROVAL_TTL_SECONDS
            )
        rule_resource = (
            persistent_rule_resource(descriptor.target_resources)
            if descriptor.operation != "terminal.execute"
            else None
        )
        persistent_scopes_allowed = rule_resource is not None
        resource_matcher = (
            literal_resource_pattern(rule_resource)
            if rule_resource is not None
            else None
        )
        matcher_kind = (
            "literal_tool"
            if rule_resource is not None
            and rule_resource.startswith("tool-identity:sha256:")
            else "literal_resource"
        )
        approval = self._journal.create_approval(
            approval_id=identifier,
            run_id=descriptor.run_id,
            attempt_id=descriptor.attempt_id,
            prompt={
                **prompt,
                "space_id": space_id,
                "action": descriptor.persistence_payload(),
                # Persistent rules are only sound when the approved action
                # has one exact code-owned matcher. This may be a concrete
                # resource or a registered opaque-tool identity. Shell
                # commands and broad multi-file calls remain approve-once.
                "allowed_scopes": (
                    ["once", "space"]
                    if persistent_scopes_allowed
                    else ["once"]
                ),
                "rule_matcher": {
                    "action_pattern": (
                        descriptor.persistent_rule_action_pattern
                    ),
                    "display_operation": descriptor.operation,
                    "resource_pattern": resource_matcher,
                    "matcher_kind": matcher_kind,
                }
                if resource_matcher is not None
                else None,
                "auto_review_eligible": decision.auto_review_eligible,
            },
            action_digest=descriptor.action_digest,
            policy_revision=profile.revision,
            safety_class=descriptor.safety_class.value,
            decision_scope="once",
            step_id=step_id,
            expires_at=expires_at,
            expiry_action="reject",
        )
        return PolicyEvaluationResult(decision=decision, approval=approval)

    def release_covered_approvals(
        self,
        *,
        run_id: str,
        attempt_id: str,
        space_id: str,
        continue_active_attempt: bool,
        now: float | None = None,
    ) -> list[ApprovalRecord]:
        """Approve the Attempt's waiting requests that policy now allows.

        An agent that makes tool calls in parallel can have several
        requests waiting at once. When the person answers one of them with
        "Always allow", the others that the new rule covers must not ask
        again; nor must those a newly chosen mode allows. Each is evaluated
        again from its persisted action, as the runtime evaluated it, and
        approved only when the policy now allows it.
        """

        released: list[ApprovalRecord] = []
        for approval in self._journal.list_approvals(
            run_id, pending_only=True
        ):
            if (
                approval.attempt_id != attempt_id
                or approval.prompt.get("space_id") != space_id
            ):
                continue
            try:
                descriptor = _descriptor_from_persisted_action(
                    approval.prompt.get("action"),
                    run_id=run_id,
                    attempt_id=attempt_id,
                )
                if descriptor is None:
                    continue
                attempt = self._journal.get_run_attempt(attempt_id)
                decision = self.evaluate(
                    descriptor,
                    space_id=space_id,
                    permission_profile_revision=(
                        attempt.permission_profile_revision
                        if attempt is not None
                        else None
                    ),
                )
                actor_type = "system"
                if (
                    decision.effect is PolicyEffect.PROMPT
                    and decision.auto_review_eligible
                ):
                    # The same routine step the auto-reviewer approves when it
                    # is asked after "Approve for me" was chosen.
                    actor_type = "auto_reviewer"
                    decision = replace(
                        decision,
                        effect=PolicyEffect.ALLOW,
                        reason="auto_reviewer_approved",
                    )
                if decision.effect is not PolicyEffect.ALLOW:
                    continue
                details: dict[str, Any] = {"reason": decision.reason}
                if decision.matched_rule_id is not None:
                    details["matched_rule_id"] = decision.matched_rule_id
                    rule = next(
                        (
                            item
                            for item in self._journal.list_approval_rules(
                                space_id=space_id, run_id=run_id
                            )
                            if item.rule_id == decision.matched_rule_id
                        ),
                        None,
                    )
                    if rule is not None:
                        # Receipts name the grant that answered the request.
                        details["scope"] = rule.scope
                try:
                    released.append(
                        self._journal.decide_approval(
                            approval.approval_id,
                            decision="approved",
                            details=details,
                            expected_version=approval.version,
                            expected_run_id=run_id,
                            continue_active_attempt=continue_active_attempt,
                            decision_request_id=(
                                f"policy:{approval.approval_id}:"
                                f"{approval.version + 1}"
                            ),
                            action_digest=approval.action_digest,
                            actor_type=actor_type,
                            actor_id="permission_policy",
                            source="desktop",
                            decision_scope="once",
                            now=now,
                        )
                    )
                except (
                    IdempotencyConflictError,
                    InvalidRunTransitionError,
                    OptimisticConcurrencyError,
                ):
                    # Answered, expired or cancelled meanwhile: its own outcome
                    # stands.
                    continue
            except Exception:
                # Releasing one request must not lose the others: those
                # already approved are returned below and delivered to their
                # waiting tool calls; this one keeps waiting for an answer.
                logger.exception(
                    "Could not release a waiting approval",
                    extra={
                        "run_id": run_id,
                        "approval_id": approval.approval_id,
                    },
                )
                continue
        return released


def _descriptor_from_persisted_action(
    action: object, *, run_id: str, attempt_id: str
) -> ActionDescriptor | None:
    """Rebuild the policy view of a waiting action from its Approval.

    Matching reads the operation, tool, safety class, side-effect shape,
    risk tags and targets, all persisted in full. The arguments are only a
    redacted display copy, so this descriptor is never used for dispatch.
    """

    if not isinstance(action, dict):
        return None
    targets = action.get("target_resources")
    risk_tags = action.get("risk_tags")
    arguments = action.get("normalized_arguments")
    if (
        action.get("run_id") != run_id
        or action.get("attempt_id") != attempt_id
        or not isinstance(targets, list)
        or not all(isinstance(item, str) for item in targets)
        or not isinstance(risk_tags, list)
        or not all(isinstance(item, str) for item in risk_tags)
        or not isinstance(action.get("external_side_effect"), bool)
    ):
        return None
    try:
        return ActionDescriptor(
            action_id=str(action["action_id"]),
            tool_name=str(action["tool_name"]),
            operation=str(action["operation"]),
            safety_class=ToolSafetyClass(action["safety_class"]),
            normalized_arguments=(
                arguments if isinstance(arguments, dict) else {}
            ),
            target_resources=tuple(targets),
            external_side_effect=action["external_side_effect"],
            run_id=run_id,
            attempt_id=attempt_id,
            environment_spec_digest=str(action["environment_spec_digest"]),
            idempotency_key=(
                str(action["idempotency_key"])
                if action.get("idempotency_key") is not None
                else None
            ),
            risk_tags=tuple(risk_tags),
        )
    except (KeyError, TypeError, ValueError):
        return None
