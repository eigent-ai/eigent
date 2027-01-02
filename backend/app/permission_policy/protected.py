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

"""Default exclusions shared by Desktop tools and local Task dispatch.

These checks cover explicit targets at the policy boundary. A native process
running as the user still needs OS isolation for a filesystem sandbox.
"""

from __future__ import annotations

import os
import re
import stat
from pathlib import Path
from urllib.parse import unquote, urlsplit

_PRIVATE_DIRS = {
    ".ssh",
    ".gnupg",
    ".aws",
    ".azure",
    ".kube",
    ".password-store",
    ".1password",
    ".op",
    "keychains",
    # mcp-remote's default sign-in store, used by the Notion connector and
    # by remote tool servers: ~/.mcp-auth/mcp-remote-*/<hash>_tokens.json
    ".mcp-auth",
}
_PRIVATE_NAMES = {
    ".netrc",
    "_netrc",
    ".npmrc",
    ".pypirc",
    ".git-credentials",
    ".gitcookies",
    ".env",
    ".envrc",
    ".envrc.local",
    ".authinfo",
    "credentials.json",
    "application_default_credentials.json",
    "id_rsa",
    "id_ed25519",
    "id_ecdsa",
    "id_dsa",
    ".bash_history",
    ".zsh_history",
    ".python_history",
}
# Names a project and a shell use as ordinary words too. They are protected
# only where they are actually found, never as a bare word in a command.
_COMMON_PRIVATE_NAMES = frozenset({".env", ".envrc", ".envrc.local"})
# Browser stores have generic names ("Cookies"), so a project folder of the
# same name stays ordinary. They count inside a browser or app profile.
_BROWSER_STORE_NAMES = frozenset(
    {"login data", "cookies", "web data", "logins.json", "cookies.sqlite"}
)
_BROWSER_PROFILE_PARTS = frozenset(
    {
        "default",
        "guest profile",
        "system profile",
        "user data",
        "profiles",
        "application support",
        "appdata",
        ".config",
        ".mozilla",
        "browser_profiles",
        "partitions",
    }
)
# Committed defaults and templates. Local and deployment files stay private.
_SHARED_ENV_SUFFIXES = frozenset(
    {
        "example",
        "sample",
        "template",
        "dist",
        "defaults",
        "schema",
        "development",
        "test",
    }
)
# Certificates, bundles and Keynote decks share these suffixes with private
# keys, so an existing file counts only when it holds a private key.
_KEY_OR_CERTIFICATE_SUFFIXES = (".pem", ".key")
_PRIVATE_KEY_MARKER = re.compile(rb"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")
_PRIVATE_KEY_SCAN_BYTES = 1 << 20
# Eigent's own files sit directly in ~/.eigent or in its per-account folder.
# Task working copies live deeper and keep their project files ordinary.
_EIGENT_SETTINGS_DEPTH = 2
_PRIVATE_LOCATIONS = {
    (".docker", "config.json"),
    (".config", "gcloud"),
    (".config", "gh"),
    (".config", "git", "credentials"),
    (".codex", "auth.json"),
    (".eigent", "cli"),
    (".eigent", "secure"),
    (".eigent", "dispatch"),
    (".eigent", "workspaces"),
    (".eigent", "bin"),
    (".eigent", "credentials"),
    (".eigent", "secrets"),
    (".local", "share", "keyrings"),
    (".config", "op"),
    (".config", "rclone"),
    (".config", "doctl"),
}
_SECRET_ENV = re.compile(
    r"(?:^|_)(?:API_KEY|APIKEY|ACCESS_KEY(?:_ID)?|SECRET(?:_KEY|_ACCESS_KEY)?|"
    r"PRIVATE_KEY|TOKEN|PASSWORD|PASSWD|AUTHORIZATION|CAPABILITY|CREDENTIALS?|COOKIE|SESSION_KEY|SIGNING_KEY)$"
)


def is_protected_environment_key(name: str) -> bool:
    key = name.strip().upper()
    return key in {
        "SSH_AUTH_SOCK",
        "SSH_AGENT_PID",
        "GPG_AGENT_INFO",
        "KUBECONFIG",
        "EIGENT_CLI_ACCESS",
        "EIGENT_CLI_SCOPES",
        "EIGENT_MODEL_API_URL",
        "EIGENT_CDP_URL",
        "EIGENT_BRAIN_URL",
        "DATABASE_URL",
    } or bool(_SECRET_ENV.search(key))


def _path_parts(value: str) -> tuple[str, ...]:
    return tuple(
        part.casefold().rstrip(" .").partition(":")[0]
        for part in value.replace("\\", "/").split("/")
        if part and part != "."
    )


def is_distinctive_private_name(value: str) -> bool:
    """A credential file name that is unlikely to be an ordinary word."""

    parts = _path_parts(value)
    return bool(parts) and (
        parts[-1] in _PRIVATE_NAMES and parts[-1] not in _COMMON_PRIVATE_NAMES
    )


def _browser_store(parts: tuple[str, ...]) -> bool:
    if parts[-1] not in _BROWSER_STORE_NAMES:
        return False
    return any(
        part in _BROWSER_PROFILE_PARTS
        or part.startswith("profile ")
        or ".default" in part
        for part in parts[:-1]
    )


def _eigent_settings(parts: tuple[str, ...]) -> bool:
    name = parts[-1]
    for index, part in enumerate(parts[:-1]):
        if part != ".eigent":
            continue
        inside = parts[index + 1 :]
        if any(
            item.startswith("mcp-remote-")
            for item in inside[:_EIGENT_SETTINGS_DEPTH]
        ):
            return True
        if len(inside) > _EIGENT_SETTINGS_DEPTH:
            continue
        if (
            name
            in {
                "desktop-instance-id",
                "codex-auth.json",
                "mcp.json",
                "cdp-browsers.json",
            }
            or name.startswith(".env.")
            or name.startswith(("run-journal.", "policy.sqlite3"))
        ):
            return True
    return False


def _private_location(value: str) -> bool:
    parts = _path_parts(value)
    if not parts:
        return False
    name = parts[-1]
    if _PRIVATE_DIRS.intersection(parts) or name in _PRIVATE_NAMES:
        return True
    if name.startswith(".env.") and name[5:] not in _SHARED_ENV_SUFFIXES:
        return True
    if name.endswith((".p12", ".pfx", ".kdbx", ".ppk")):
        return True
    if _browser_store(parts) or _eigent_settings(parts):
        return True
    return any(
        parts[index : index + size] in _PRIVATE_LOCATIONS
        for size in (2, 3)
        for index in range(len(parts) - size + 1)
    )


def is_protected_location(path: str) -> bool:
    """Check only how a path is written, without reading the disk."""

    return _private_location(path)


def _holds_private_key(path: Path) -> bool:
    """Whether an existing key or certificate file holds a private key."""

    try:
        info = path.stat()
    except (FileNotFoundError, NotADirectoryError):
        return False
    except OSError:
        return True
    if not stat.S_ISREG(info.st_mode):
        return False
    try:
        with path.open("rb") as stream:
            head = stream.read(_PRIVATE_KEY_SCAN_BYTES)
    except OSError:
        return True
    return bool(_PRIVATE_KEY_MARKER.search(head))


def _spellings(raw: str) -> tuple[Path, ...]:
    """The path as written and as a shell would expand it.

    A name found on disk can contain ``$NAME`` or start with ``~``. Checking
    only the expanded form would miss the file that is actually opened.
    """

    spellings = [Path(raw)]
    expanded = os.path.expandvars(raw)
    try:
        spellings.append(Path(expanded).expanduser())
    except RuntimeError:
        # An unknown ``~user`` stays literal, as in a shell.
        spellings.append(Path(expanded))
    return tuple(dict.fromkeys(spellings))


def _inside(path: Path, root: Path) -> tuple[str, ...] | None:
    try:
        return path.relative_to(root.expanduser().resolve()).parts
    except (OSError, RuntimeError, ValueError):
        return None


def is_somebody_elses_path(
    path: Path, workspace_root: str | Path | None = None
) -> bool:
    """Whether a resolved path is in the folders of another person.

    Eigent keeps each person's files in a folder of their own. On a Brain that
    knows its callers, a Task may use only the folder of the person it works
    for. The logs of everybody's commands are nobody's. A Brain for one person
    has no other people.
    """

    from app.auth.brain_auth import get_brain_auth_provider

    if not get_brain_auth_provider().identifies_callers:
        return False
    from app.auth.request_owner import owner_key
    from app.file_access.path_resolver import (
        current_path_scope,
        get_path_resolver,
        owner_key as folder_name,
    )
    from app.run_journal.runtime import get_default_run_journal
    from app.utils.record_owner import current_record_owner
    from app.utils.workspace_paths import get_workspace_root

    resolver = get_path_resolver()
    files, data = resolver.new_files_root(), resolver.app_data_root()
    own = set()
    scope = current_path_scope()
    if scope.user_id is not None:
        own.add(folder_name(scope.email, scope.user_id))
    caller = current_record_owner()
    if caller is not None:
        own.add(folder_name("", owner_key(caller)))
    if not own and workspace_root is not None:
        # Nobody is named; a Task works in a folder of its person's.
        root = Path(workspace_root).expanduser().resolve()
        for parts in (_inside(root, files), _inside(root, data)):
            own.update((parts or ())[:1])

    parts = _inside(path, get_workspace_root())
    if parts and (parts[1:2] == ("uploads",) or (path / "uploads").is_dir()):
        # What somebody sent, in a folder named by its sender.
        return caller is None or not get_default_run_journal().owns_record(
            "upload", parts[0], caller, claim=False
        )
    parts = _inside(path, files)
    if parts is not None:
        return not parts or parts[0] not in own
    parts = _inside(path, data)
    if parts is not None:
        return (
            not parts
            or parts[0] == "terminal"
            or any(
                part.startswith("user_") and part not in own
                for part in parts[:2]
            )
        )
    return False


def is_protected_path(
    path: str | os.PathLike[str], workspace_root: str | Path | None = None
) -> bool:
    """Check the named target, its expansion and their destinations."""
    try:
        raw = os.fspath(path).strip()
        if raw.lower().startswith("file:"):
            url = urlsplit(raw)
            raw = unquote(url.path)
            if os.name == "nt" and re.match(r"^/[a-z]:/", raw, re.I):
                raw = raw[1:]
        if "\0" in raw or _private_location(raw):
            return True
        base = (
            Path(workspace_root).expanduser()
            if workspace_root is not None
            else None
        )
        for candidate in _spellings(raw):
            if base is not None and not candidate.is_absolute():
                candidate = base / candidate
            resolved = candidate.resolve(strict=False)
            if _private_location(str(candidate)) or _private_location(
                str(resolved)
            ):
                return True
            if is_somebody_elses_path(resolved, base):
                return True
            if (
                candidate.name.casefold().endswith(
                    _KEY_OR_CERTIFICATE_SUFFIXES
                )
                or resolved.name.casefold().endswith(
                    _KEY_OR_CERTIFICATE_SUFFIXES
                )
            ) and _holds_private_key(resolved):
                return True
        return False
    except (OSError, RuntimeError, ValueError):
        return True
