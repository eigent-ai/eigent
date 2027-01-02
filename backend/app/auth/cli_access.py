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
"""Opt-in access for the ``eigent`` command-line client.

The Desktop renderer capability never leaves process memory, so a terminal
cannot use it. When ``EIGENT_CLI_ACCESS`` is on, the Brain keeps a separate
token in ``~/.eigent/cli/token`` and publishes where it listens in
``~/.eigent/cli/brain.json``. A fresh token authorizes only explicit CLI
operations for the lifetime of this process.
"""

from __future__ import annotations

import json
import logging
import os
import secrets
import sys
import tempfile
import time
from pathlib import Path

logger = logging.getLogger("cli_access")

CLI_ACCESS_ENV = "EIGENT_CLI_ACCESS"
CLI_TOKEN_HEADER = "X-Eigent-CLI-Token"
BRAIN_INFO_VERSION = 1

_TRUE_VALUES = {"1", "true", "yes", "on"}
_process_cli_token: str | None = None
CLI_SCOPES = frozenset(
    {"read", "dispatch", "decide", "cancel", "shutdown", "channels"}
)
_process_cli_scopes = CLI_SCOPES


def cli_scope_enabled(scope: str) -> bool:
    """Startup policy, independent of the current Task's environment."""
    return scope in _process_cli_scopes


def _configured_scopes() -> frozenset[str]:
    from app.component.environment import env

    value = env("EIGENT_CLI_SCOPES", None)
    if value is None:
        return CLI_SCOPES
    requested = frozenset(part.strip() for part in str(value).split(","))
    if not requested <= CLI_SCOPES:
        raise ValueError("Unknown command line access scope")
    return requested


def cli_dir() -> Path:
    return Path.home() / ".eigent" / "cli"


def cli_token_path() -> Path:
    return cli_dir() / "token"


def brain_info_path() -> Path:
    return cli_dir() / "brain.json"


def cli_access_enabled() -> bool:
    from app.component.environment import env

    return str(env(CLI_ACCESS_ENV, "") or "").strip().lower() in _TRUE_VALUES


def current_cli_token() -> str | None:
    """The token this Brain accepts, or None when CLI access is off."""

    return _process_cli_token


def write_private(path: Path, content: str) -> None:
    """Atomically publish CLI state below the local settings directory."""
    root = Path.home() / ".eigent"
    if not path.is_relative_to(root) or ".." in path.parts:
        raise OSError("Invalid CLI state path")
    for directory in path.parents:
        if directory.is_symlink():
            raise OSError("Cannot write CLI state through a symlink")
        if directory == root:
            break
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if os.name != "nt":
        os.chmod(path.parent, 0o700)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(content)
        os.replace(tmp, path)
    finally:
        Path(tmp).unlink(missing_ok=True)


def listen_address(argv: list[str] | None = None) -> tuple[str, int | None]:
    """Where this Brain listens.

    Standalone start sets ``EIGENT_BRAIN_PORT``; Desktop starts uvicorn with
    ``--port`` on the command line.
    """

    args = list(sys.argv if argv is None else argv)

    def _flag(name: str) -> str | None:
        for index, arg in enumerate(args):
            if arg == name and index + 1 < len(args):
                return args[index + 1]
            if arg.startswith(f"{name}="):
                return arg.split("=", 1)[1]
        return None

    host = os.environ.get("EIGENT_BRAIN_HOST") or _flag("--host")
    raw_port = os.environ.get("EIGENT_BRAIN_PORT") or _flag("--port")
    try:
        port = int(raw_port) if raw_port else None
    except ValueError:
        port = None
    return host or "127.0.0.1", port


def initialize_cli_access(argv: list[str] | None = None) -> bool:
    """Publish this Brain's CLI token and address.

    A new process makes a new token. A repeated call in the same process
    keeps the one it published, which a CLI may already have read.

    Never raises: the CLI is optional and must not block Brain startup.
    Returns whether CLI access is on.
    """

    global _process_cli_token, _process_cli_scopes
    try:
        if not cli_access_enabled():
            _process_cli_token = None
            return False
        _process_cli_scopes = _configured_scopes()
        if _process_cli_token is not None:
            return True
        token = secrets.token_urlsafe(32)
        write_private(cli_token_path(), token + "\n")
        host, port = listen_address(argv)
        write_private(
            brain_info_path(),
            json.dumps(
                {
                    "version": BRAIN_INFO_VERSION,
                    "pid": os.getpid(),
                    "host": host,
                    "port": port,
                    "started_at": time.time(),
                },
                indent=2,
            )
            + "\n",
        )
        _process_cli_token = token
        logger.info("CLI access is on", extra={"port": port})
        return True
    except Exception:
        logger.exception("CLI access could not be initialized")
        _process_cli_token = None
        return False


def shutdown_cli_access() -> None:
    """Retire this instance without removing a newer Brain's publication."""

    global _process_cli_token
    token, _process_cli_token = _process_cli_token, None
    if not token:
        return
    try:
        info = json.loads(brain_info_path().read_text(encoding="utf-8"))
        if not isinstance(info, dict) or info.get("pid") != os.getpid():
            return
        if cli_token_path().read_text(encoding="utf-8").strip() != token:
            return
        brain_info_path().unlink()
        cli_token_path().unlink(missing_ok=True)
    except (OSError, ValueError):
        return
