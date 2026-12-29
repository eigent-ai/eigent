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

import zipfile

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
        ".config/gh/hosts.yml",
        "client.p12",
        ".env.development.local",
        ".eigent/user_1/mcp-remote-0.1.22/tokens.json",
        ".eigent/user_1/mcp-remote-v1/abc_tokens.json",
        "~/.mcp-auth/mcp-remote-v1/abc_tokens.json",
        ".mcp-auth/mcp-remote-0.1.22/abc_client_info.json",
        ".config/google-chrome/Default/Cookies",
        "AppData/Local/Google/Chrome/User Data/Default/Network/Cookies",
        ".mozilla/firefox/abcd.default-release/cookies.sqlite",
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
        ".env.development",
        ".env.test",
        "src/cookies",
        "fix/cookies",
        # Task working copies live under ~/.eigent but hold project files.
        ".eigent/workspace-git/worktrees/runs/abc/.env.example",
        ".eigent/workspace-git/worktrees/runs/abc/.vscode/mcp.json",
        ".eigent/user_1/spaces/s/projects/p/workdir/.env.example",
        ".eigent/user_1/spaces/s/projects/p/workdir/codex-auth.json",
    ],
)
def test_ordinary_files_remain_available(path, tmp_path):
    assert not is_protected_path(path, tmp_path)


def test_key_and_certificate_files_are_judged_by_content(tmp_path):
    (tmp_path / "certs").mkdir()
    certificate = (
        "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n"
    )
    (tmp_path / "certs/fullchain.pem").write_text(certificate)
    (tmp_path / "certs/privkey.pem").write_text(
        certificate + "-----BEGIN PRIVATE KEY-----\nMIIE\n"
    )
    (tmp_path / "server.key").write_text("-----BEGIN RSA PRIVATE KEY-----\n")
    (tmp_path / "id_key.pem").write_text(
        "-----BEGIN OPENSSH PRIVATE KEY-----\n"
    )
    with zipfile.ZipFile(tmp_path / "slides.key", "w") as deck:
        deck.writestr("Index/Document.iwa", b"keynote")
    (tmp_path / "alias.txt").symlink_to(tmp_path / "server.key")

    for path in ("certs/fullchain.pem", "slides.key", "new.pem", "new.key"):
        assert not is_protected_path(path, tmp_path), path
    for path in ("certs/privkey.pem", "server.key", "id_key.pem", "alias.txt"):
        assert is_protected_path(path, tmp_path), path


def test_names_found_on_disk_are_checked_as_written(tmp_path, monkeypatch):
    home = tmp_path / "home"
    (home / ".ssh").mkdir(parents=True)
    (home / ".ssh/id_rsa").write_text("-----BEGIN OPENSSH PRIVATE KEY-----")
    monkeypatch.setenv("HOME", str(home))
    docs = tmp_path / "project/docs"
    docs.mkdir(parents=True)
    for name in ("notes$HOME.md", "notes${HOME}.md", "~notes.md"):
        (docs / name).symlink_to(home / ".ssh/id_rsa")
        assert is_protected_path(docs / name), name
        assert is_protected_path(f"docs/{name}", tmp_path / "project"), name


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
        ("shell_exec", {"command": "echo KEY=1 >> .env"}),
        ("shell_exec", {"command": "echo $(cat ~/.ssh/id_rsa)"}),
        ("shell_exec", {"command": "cat < ~/.ssh/id_rsa"}),
        ("shell_exec", {"command": "find ~ -name id_ed25519"}),
        ("shell_exec", {"command": "cp $HOME/.netrc ."}),
        ("shell_exec", {"command": "cat ~/.mcp-auth/mcp-remote-v1/*"}),
        ("shell_exec", {"command": "cd nested && cat ../.env"}),
        ("grep_files", {"pattern": "KEY", "path": "~/.ssh"}),
        ("edit_file", {"file_path": ".env", "old_content": "a"}),
    ],
)
def test_no_profile_or_allow_rule_can_override_protected_targets(
    tmp_path, name, arguments
):
    (tmp_path / ".env").write_text("SECRET=1")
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


@pytest.mark.parametrize(
    "name,arguments",
    [
        ("shell_exec", {"command": 'echo ".env" >> .gitignore'}),
        ("shell_exec", {"command": "cp .env.example .env.local.sample"}),
        ("shell_exec", {"command": 'grep -rn "process\\.env" src/'}),
        ("shell_exec", {"command": "jq '.key' data.json"}),
        ("shell_exec", {"command": 'python -c "print(config.key)"'}),
        ("shell_exec", {"command": "npm install cookies"}),
        ("shell_exec", {"command": "ls src/cookies"}),
        ("shell_exec", {"command": "git checkout -b fix/cookies"}),
        ("shell_exec", {"command": "curl https://example.org/cookies"}),
        ("shell_exec", {"command": "curl --cacert=ca.pem https://x.org"}),
        ("shell_exec", {"command": "export SSL_CERT_FILE=/etc/ssl/cert.pem"}),
        ("shell_exec", {"command": 'git commit -m "Ignore .env files"'}),
        ("shell_exec", {"command": "make test 2>&1 | tee build.log"}),
        ("grep_files", {"pattern": "process\\.env", "path": "src"}),
        ("search_files", {"pattern": ".env"}),
        ("search_files", {"pattern": "credentials.json"}),
        ("glob_files", {"pattern": "**/.env*"}),
        (
            "edit_file",
            {
                "file_path": ".gitignore",
                "old_content": ".env",
                "new_content": ".env\n.env.local",
            },
        ),
        ("write_file", {"path": "notes.md", "title": ".env"}),
    ],
)
def test_ordinary_commands_and_searches_follow_the_mode(
    tmp_path, name, arguments
):
    """Words that only resemble a protected name are not protected targets."""

    (tmp_path / "src/cookies").mkdir(parents=True)
    (tmp_path / ".env.example").write_text("KEY=")
    (tmp_path / "ca.pem").write_text("-----BEGIN CERTIFICATE-----")
    descriptor = _action(tmp_path, name, arguments)
    assert "protected_resource" not in descriptor.risk_tags
    decision = PermissionPolicyEngine().evaluate(
        descriptor,
        profile=PRESET_PROFILES[PermissionProfileName.FULL_ACCESS],
    )
    assert decision.effect is PolicyEffect.ALLOW
