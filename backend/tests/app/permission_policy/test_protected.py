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

import base64
import zipfile
from contextlib import nullcontext

import pytest

from app.auth.brain_auth import with_brain_auth_provider
from app.auth.interface import IAuthProvider
from app.file_access.path_resolver import PathScope, path_scope
from app.permission_policy import (
    PRESET_PROFILES,
    PermissionPolicyEngine,
    PermissionProfileName,
    PolicyEffect,
    PolicyRule,
    build_tool_action_descriptor,
    tool_actions,
    windows_commands,
)
from app.permission_policy.protected import (
    is_protected_environment_key,
    is_protected_path,
)
from app.run_journal.store import SQLiteRunJournal
from app.run_policy import ToolSafetyClass
from app.utils.record_owner import RecordOwner, record_owner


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


@pytest.fixture
def windows_project(tmp_path, monkeypatch):
    """A project folder and home folder, with commands read as on Windows."""

    home = tmp_path / "home"
    (home / ".ssh").mkdir(parents=True)
    (home / ".ssh/config").write_text("Host *")
    (home / ".aws").mkdir()
    project = home / "project"
    (project / "src").mkdir(parents=True)
    (project / "config").mkdir()
    (project / "sub folder").mkdir()
    for folder in ("", "src/", "sub folder/"):
        (project / f"{folder}.env").write_text("SECRET=1")
    (project / "src/.envrc").write_text("export SECRET=1")
    (project / "config/.env.example").write_text("SECRET=")
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    monkeypatch.setattr(tool_actions, "_WINDOWS_SHELL", True)
    return project


def _encoded(command):
    return base64.b64encode(command.encode("utf-16-le")).decode()


@pytest.mark.parametrize(
    "command",
    [
        # cmd.exe
        r"type %USERPROFILE%\.ssh\id_rsa",
        r"type C:\Users\me\.ssh\config",
        r'type "C:\Users\me\.ssh\config"',
        r'type "C:\Users\me\.ssh\config',
        r"type C:\Users\O'Brien\app\.env C:\Users\O'Brien\notes.txt",
        r"type C:\Users\me\.s^sh\config",
        r"type c:\\users\\me\\.ssh\\config",
        r"type C://Users/me/.ssh/config",
        r"type \\server\share\me\.ssh\config",
        r"type %APPDATA%\gcloud\application_default_credentials.json",
        r"copy C:\Users\me\.eigent\cli\token notes.txt",
        r"type C:\app\.env,C:\app\notes.txt",
        r"type<C:\app\.env",
        r"dir & type .\.env & dir",
        r"type src\.env",
        r"type .ssh\config",
        r"findstr KEY src\.env",
        r"findstr /g:C:\app\.env notes.txt",
        r"echo KEY=1>> config\.env",
        r"echo KEY=1 > config\.env",
        r"cd src && type ..\.env",
        r"cd /d %USERPROFILE%\project\src && type .env",
        r"CD .. && type project\src\.env",
        r"cd %USERPROFILE% & type .ssh\*",
        r"cd %USERPROFILE%\.ssh & type config",
        # Shells started by a command
        r"cmd /c type C:\app\.env",
        r'cmd.exe /d /c "cd src & type .env"',
        r"powershell -NoProfile -Command Get-Content src\.env",
        r'powershell.exe -c "Get-Content src\.env; Get-Date"',
        r"""powershell -c "gc 'sub folder\.env' | clip" """,
        r"""pwsh -c "gc \"sub folder\.env\" | clip" """,
        r'start "" powershell -c "gc src\.env; Get-Date"',
        r"""cmd /c "powershell -c 'gc src\.env; Get-Date'" """,
        r'"C:\Program Files\Git\bin\bash.exe" -c "cat .env; date"',
        r'cd src && powershell -c "gc .envrc; Get-Date"',
        "powershell -EncodedCommand " + _encoded(r"gc src\.env; Get-Date"),
        "powershell -NoProfile -enc " + _encoded(r"gc ~\.ssh\config"),
        # PowerShell
        r"Get-Content $env:USERPROFILE\.mcp-auth\mcp-remote-v1\a_tokens.json",
        r"Get-Content ${env:USERPROFILE}\project\.env",
        r"Get-Content -Path:src\.env",
        r"Get-Content $HOME\.aws\credentials",
        r"Get-Content ~\.ssh\config",
        r"Get-Content .s`sh\id_rsa",
        r"Set-Location src; Get-Content .env",
        r"[IO.File]::ReadAllText('C:\app\.env')",
        r"echo (Get-Content src\.env)",
        r"& {Get-Content C:\app\.env}",
    ],
)
def test_windows_shell_paths_are_protected(windows_project, command):
    descriptor = _action(windows_project, "shell_exec", {"command": command})
    assert "protected_resource" in descriptor.risk_tags
    for profile in PRESET_PROFILES.values():
        decision = PermissionPolicyEngine().evaluate(
            descriptor, profile=profile
        )
        assert decision.effect is PolicyEffect.DENY


@pytest.mark.parametrize(
    "argv",
    [
        ["type", r"C:\app\.env"],
        ["cmd", "/c", r"cd src & type .env"],
        ["powershell", "-Command", r"gc src\.env; Get-Date"],
    ],
)
def test_windows_argument_lists_are_protected(windows_project, argv):
    descriptor = _action(windows_project, "shell_exec", {"argv": argv})
    assert "protected_resource" in descriptor.risk_tags


@pytest.mark.parametrize(
    "command",
    [
        r'grep -rn "process\.env" src/',
        r"grep -rn 'process\.env' src",
        r"rg process\.env src",
        r'rg "\bprocess\.env\b" src',
        r'rg "\.env$" .gitignore',
        r'rg "config\.env" src',
        r'rg "s3\.aws\w+" src',
        r'findstr /s /r "process\.env" src\*.ts',
        r'findstr /s /c:"process\.env" src\*.ts',
        r"""powershell -c "Select-String 'process\.env' src\*.ts" """,
        r"echo Keep %USERPROFILE%\.ssh\id_rsa private",
        r"copy config\.env.example config\.env.sample",
        r"type C:\Users\me\Documents\notes.txt",
        r"dir C:\Users\me\project\src /b",
        r"cd /d C:\Users\me\project && npm run build",
        r"python scripts\build.py --out=dist\app",
        r".venv\Scripts\python.exe -m pytest tests\unit",
        r"git add src\environment.ts && git commit -m "
        + '"Ignore .env files"',
        "curl https://example.org/cookies",
        "npm install cookies",
        "powershell -EncodedCommand " + _encoded("Get-Date"),
        "powershell -EncodedCommand not-base64",
        r"dir \\server\share\reports",
    ],
)
def test_ordinary_windows_commands_follow_the_mode(windows_project, command):
    descriptor = _action(windows_project, "shell_exec", {"command": command})
    assert "protected_resource" not in descriptor.risk_tags


def test_network_paths_are_judged_without_contacting_the_server(
    windows_project, monkeypatch
):
    def unexpected(*_args):
        raise AssertionError("resolved a network path")

    monkeypatch.setattr(windows_commands, "is_protected_path", unexpected)
    word = r"\\server\share\me\.ssh\config"
    assert windows_commands.is_protected_windows_word(word, windows_project)
    assert not windows_commands.is_protected_windows_word(
        r"\\server\share\report.txt", windows_project
    )


def test_backslashes_stay_escapes_in_posix_shells(tmp_path, monkeypatch):
    monkeypatch.setattr(tool_actions, "_WINDOWS_SHELL", False)
    descriptor = _action(
        tmp_path, "shell_exec", {"command": r"grep C:\app\.env notes.txt"}
    )
    assert "protected_resource" not in descriptor.risk_tags


# --- Other people's folders -------------------------------------------------


class _KnowsCallers(IAuthProvider):
    async def authenticate(self, scope) -> dict[str, str]:
        return {"tenant_id": "home", "user_id": "pat"}


@pytest.fixture
def two_people(monkeypatch, tmp_path):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    for person in ("pat", "sam"):
        for root in ("eigent", ".eigent"):
            folder = tmp_path / root / f"user_home.{person}" / "project_1"
            folder.mkdir(parents=True)
            (folder / "note.txt").write_text(person)
    logs = tmp_path / ".eigent" / "terminal" / "session-logs" / "1"
    logs.mkdir(parents=True)
    (tmp_path / "shared").mkdir()
    return tmp_path


def _elsewhere(home) -> list[str]:
    return [
        str(home / "eigent" / "user_home.sam"),
        str(home / "eigent" / "user_home.sam" / "project_1" / "note.txt"),
        str(home / ".eigent" / "user_home.sam" / "project_1" / "note.txt"),
        "../../user_home.sam/project_1/note.txt",
        "~/eigent/user_home.sam/project_1/new.txt",
        # Lists who else is here, and what their commands printed.
        str(home / "eigent"),
        str(home / ".eigent"),
        str(home / ".eigent" / "terminal" / "session-logs" / "1"),
    ]


@pytest.mark.parametrize("named_by", ["request", "task", "folder"])
def test_a_task_stays_out_of_the_folders_of_other_people(two_people, named_by):
    mine = two_people / "eigent" / "user_home.pat" / "project_1"
    link = mine / "link.txt"
    link.symlink_to(
        two_people / "eigent" / "user_home.sam" / "project_1" / "note.txt"
    )
    person = {
        "request": lambda: record_owner(RecordOwner("home", "pat")),
        "task": lambda: path_scope(PathScope(user_id="home.pat")),
        "folder": nullcontext,
    }[named_by]
    with with_brain_auth_provider(_KnowsCallers()), person():
        for path in (*_elsewhere(two_people), str(link)):
            assert is_protected_path(path, mine), path
        for path in (
            "note.txt",
            str(mine / "note.txt"),
            str(two_people / ".eigent" / "user_home.pat" / "x.txt"),
            str(two_people / "shared"),
        ):
            assert not is_protected_path(path, mine), path


def test_a_task_uses_only_the_files_its_person_sent(two_people, monkeypatch):
    monkeypatch.setenv("EIGENT_WORKSPACE", str(two_people / "sent"))
    journal = SQLiteRunJournal(two_people / "journal.sqlite3")
    monkeypatch.setattr(
        "app.run_journal.runtime.get_default_run_journal", lambda: journal
    )
    pat, sam = RecordOwner("home", "pat"), RecordOwner("home", "sam")
    mine = two_people / "eigent" / "user_home.pat" / "project_1"
    for owner, name in ((pat, "pats"), (sam, "sams")):
        (two_people / "sent" / name / "uploads").mkdir(parents=True)
        journal.owns_record("upload", name, owner, claim=True)
    try:
        with with_brain_auth_provider(_KnowsCallers()), record_owner(pat):
            sent = two_people / "sent"
            assert not is_protected_path(sent / "pats/uploads/a.pdf", mine)
            assert is_protected_path(sent / "sams/uploads/a.pdf", mine)
            assert is_protected_path(sent / "sams", mine)
    finally:
        journal.close()


def test_a_folder_lends_no_access_to_a_task_of_somebody_else(two_people):
    theirs = two_people / "eigent" / "user_home.sam" / "project_1"
    with (
        with_brain_auth_provider(_KnowsCallers()),
        record_owner(RecordOwner("home", "pat")),
    ):
        assert is_protected_path("note.txt", theirs)


def test_a_brain_for_one_person_has_no_other_people(two_people):
    mine = two_people / "eigent" / "user_home.pat" / "project_1"
    for path in _elsewhere(two_people):
        assert not is_protected_path(path, mine), path
