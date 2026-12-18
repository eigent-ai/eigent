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
    "login data",
    "cookies",
    "web data",
    "logins.json",
    "cookies.sqlite",
    ".bash_history",
    ".zsh_history",
    ".python_history",
}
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


def _private_location(value: str) -> bool:
    parts = tuple(
        part.casefold().rstrip(" .").partition(":")[0]
        for part in value.replace("\\", "/").split("/")
        if part and part != "."
    )
    if not parts:
        return False
    name = parts[-1]
    if _PRIVATE_DIRS.intersection(parts) or name in _PRIVATE_NAMES:
        return True
    if name.startswith(".env.") and name not in {
        ".env.example",
        ".env.sample",
        ".env.template",
    }:
        return True
    if name.endswith((".pem", ".key", ".p12", ".pfx", ".kdbx", ".ppk")):
        return True
    if ".eigent" in parts and (
        name
        in {
            "desktop-instance-id",
            "codex-auth.json",
            "mcp.json",
            "cdp-browsers.json",
        }
        or name.startswith(".env.")
        or any(part.startswith("mcp-remote-") for part in parts)
        or name.startswith(("run-journal.", "policy.sqlite3"))
    ):
        return True
    return any(
        parts[index : index + size] in _PRIVATE_LOCATIONS
        for size in (2, 3)
        for index in range(len(parts) - size + 1)
    )


def is_protected_path(
    path: str | os.PathLike[str], workspace_root: str | Path | None = None
) -> bool:
    """Check both the named target and its canonical destination."""
    try:
        raw = os.fspath(path).strip()
        if raw.lower().startswith("file:"):
            url = urlsplit(raw)
            raw = unquote(url.path)
            if os.name == "nt" and re.match(r"^/[a-z]:/", raw, re.I):
                raw = raw[1:]
        if "\0" in raw or _private_location(raw):
            return True
        candidate = Path(os.path.expandvars(raw)).expanduser()
        if workspace_root is not None and not candidate.is_absolute():
            candidate = Path(workspace_root).expanduser() / candidate
        return _private_location(str(candidate)) or _private_location(
            str(candidate.resolve(strict=False))
        )
    except (OSError, RuntimeError, ValueError):
        return True
