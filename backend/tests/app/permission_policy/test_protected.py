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

import pytest

from app.permission_policy import (
    PRESET_PROFILES,
    PermissionPolicyEngine,
    PermissionProfileName,
    PolicyEffect,
    PolicyRule,
    build_tool_action_descriptor,
)
from app.permission_policy.protected import (
    is_protected_environment_key,
    is_protected_path,
)
from app.run_policy import ToolSafetyClass


@pytest.mark.parametrize(
    "path",
    [
        ".env",
        ".env.production",
        "dir/.ENV.local",
        ".envrc",
        "~/.eigent/cli/token",
        ".eigent/cli/brain.json",
        "~/.eigent/.env.account",
        ".eigent/secure/models.json",
        ".eigent/workspaces/user_42/spaces/abc.json",
        ".eigent/dispatch/sessions/session.json",
        ".eigent/user/codex-auth.json",
        ".eigent/mcp.json",
        ".eigent/run-journal.sqlite3-wal",
        ".eigent/policy.sqlite3",
        ".eigent/run-journal.schema-43.sqlite3-shm",
        ".eigent/bin/eigent",
        ".ssh/id_ed25519",
        ".gnupg/private-keys-v1.d/key",
        "file:///home/user/%2Eaws/credentials",
        ".kube/config",
        r"C:\Users\Name\.eigent\CLI\token",
        ".netrc",
        ".npmrc",
        ".pypirc",
        ".git-credentials",
        ".config/gcloud/credentials.db",
        ".docker/config.json",
        ".codex/auth.json",
        "server.pem",
        ".config/gh/hosts.yml",
        "client.p12",
        "private.key",
    ],
)
def test_protected_locations(path, tmp_path):
    assert is_protected_path(path, tmp_path)


@pytest.mark.parametrize(
    "path",
    [
        "notes.txt",
        "docs/token",
        ".env.example",
        ".env.sample",
        ".eigent/user_1/spaces/abc/projects/report.md",
        "src/key.py",
    ],
)
def test_ordinary_files_remain_available(path, tmp_path):
    assert not is_protected_path(path, tmp_path)


@pytest.mark.parametrize(
    "key",
    [
        "EIGENT_CLI_TOKEN",
        "eigent_model_api_key",
        "AWS_SECRET_ACCESS_KEY",
        "EIGENT_LOCAL_CONTROL_CAPABILITY",
        "GITHUB_TOKEN",
        "DATABASE_URL",
        "GOOGLE_APPLICATION_CREDENTIALS",
        "SSH_AUTH_SOCK",
        "SERVICE_PASSWORD",
    ],
)
def test_environment_credentials(key):
    assert is_protected_environment_key(key)
    assert not is_protected_environment_key("PATH")


def _action(root, name, arguments):
    return build_tool_action_descriptor(
        action_id="call",
        tool_name=name,
        toolkit_name="Terminal Toolkit"
        if name == "shell_exec"
        else "File Toolkit",
        safety_class=ToolSafetyClass.SAFE_READ
        if name == "read_file"
        else ToolSafetyClass.UNSAFE_WRITE,
        arguments=arguments,
        run_id="run",
        attempt_id="attempt",
        environment_spec_digest="a" * 64,
        idempotency_key=None,
        workspace_root=root,
    )


@pytest.mark.parametrize(
    "name,arguments",
    [
        ("read_file", {"file_paths": ["notes.txt", ".env"]}),
        ("read_file", {"input": {"filePath": "nested/link"}}),
        ("read_file", {"url": "file:///home/user/.eigent/cli/token"}),
        ("write_file", {"path": ".eigent/secure/models.json"}),
        ("shell_exec", {"command": "cat ~/.eigent/cli/token"}),
        ("shell_exec", {"command": "cd nested && cat link"}),
        ("shell_exec", {"argv": ["cat", ".aws/credentials"]}),
        ("shell_exec", {"command": "sh -c 'cat .env'"}),
    ],
)
def test_no_profile_or_allow_rule_can_override_protected_targets(
    tmp_path, name, arguments
):
    (tmp_path / "nested").mkdir()
    (tmp_path / "nested/link").symlink_to(tmp_path / ".env")
    descriptor = _action(tmp_path, name, arguments)
    assert "protected_resource" in descriptor.risk_tags
    rule = PolicyRule(
        rule_id="allow",
        effect=PolicyEffect.ALLOW,
        action_pattern="*",
        scope="space",
    )
    for profile in PRESET_PROFILES.values():
        decision = PermissionPolicyEngine().evaluate(
            descriptor, profile=profile, rules=(rule,)
        )
        assert decision.effect is PolicyEffect.DENY


def test_ordinary_write_uses_desktop_mode(tmp_path):
    descriptor = _action(
        tmp_path,
        "write_file",
        {
            "path": "notes.md",
            "content": "Never share your ~/.eigent/cli/token",
        },
    )
    engine = PermissionPolicyEngine()
    for mode, effect in [
        (PermissionProfileName.FULL_ACCESS, PolicyEffect.ALLOW),
        (PermissionProfileName.READ_ONLY, PolicyEffect.DENY),
        (PermissionProfileName.REQUEST_APPROVAL, PolicyEffect.PROMPT),
    ]:
        assert (
            engine.evaluate(descriptor, profile=PRESET_PROFILES[mode]).effect
            is effect
        )
