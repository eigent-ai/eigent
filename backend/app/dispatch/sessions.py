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
"""Records of the Sessions (Projects) the Brain started itself.

A Session started from Desktop is described by the renderer on every request.
One started through ``/v1/tasks`` has no renderer, so the Brain keeps what it
needs to start the next Task in it, including after a restart: the Space, its
folder, the Session mode and where its model comes from. No credentials are
stored here.

The record also marks ownership. The Brain dispatches queued follow-ups only
for Sessions that have one; every other Session is left to the renderer.
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
import time
from dataclasses import asdict, dataclass, replace
from pathlib import Path

from app.auth.cli_access import write_private

logger = logging.getLogger("dispatch.sessions")

RECORD_VERSION = 1
CLI_SESSION_PREFIX = "cli-"
_SAFE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")


def is_safe_id(value: str) -> bool:
    """IDs become file names and URL segments."""

    return bool(_SAFE_ID.match(value)) and ".." not in value


@dataclass(frozen=True)
class DispatchSession:
    project_id: str
    space_id: str
    space_root_path: str
    session_mode: str
    email: str
    model_type: str | None = None
    # "account" (an Eigent account's models) or "own" (the Brain's model
    # settings). Records from before accounts have none: own.
    model_source: str | None = None
    # Which account, as a digest: a Session's Tasks are charged to one.
    account_id: str | None = None
    language: str = "en"
    timezone: str | None = None
    created_at: float = 0.0
    version: int = RECORD_VERSION

    def with_account(
        self, account_id: str | None, model_type: str
    ) -> DispatchSession:
        return replace(self, account_id=account_id, model_type=model_type)


def sessions_dir() -> Path:
    return Path.home() / ".eigent" / "dispatch" / "sessions"


def legacy_session_ids() -> set[str] | None:
    """Old Session IDs were bare UUIDs. Even an unreadable record is private."""

    try:
        return {
            path.stem
            for path in sessions_dir().iterdir()
            if path.suffix == ".json"
            and not path.stem.startswith(CLI_SESSION_PREFIX)
        }
    except FileNotFoundError:
        return set()
    except OSError:
        logger.warning("Cannot identify older command-line Sessions")
        return None


def _queue_pin_path(project_id: str, request_id: str) -> Path:
    key = hashlib.sha256(f"{project_id}\0{request_id}".encode()).hexdigest()
    return sessions_dir().parent / "queue" / key


def pin_destination(project_id: str, request_id: str, digest: str) -> None:
    write_private(_queue_pin_path(project_id, request_id), digest)


def pinned_destination(project_id: str, request_id: str) -> str | None:
    try:
        return _queue_pin_path(project_id, request_id).read_text(
            encoding="utf-8"
        )
    except FileNotFoundError:
        return None
    except (OSError, UnicodeError):
        # An unreadable pin must not qualify as a pre-pin Task.
        return ""


def forget_destination(project_id: str, request_id: str) -> None:
    try:
        _queue_pin_path(project_id, request_id).unlink(missing_ok=True)
    except OSError:
        logger.warning("Could not remove the queued Task destination")


def _path(project_id: str) -> Path:
    if not is_safe_id(project_id):
        raise ValueError("invalid Session id")
    return sessions_dir() / f"{project_id}.json"


def load_session(project_id: str) -> DispatchSession | None:
    try:
        path = _path(project_id)
    except ValueError:
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except (OSError, ValueError):
        logger.warning("Unreadable Session record: %s", path)
        return None
    if not isinstance(data, dict) or data.get("project_id") != project_id:
        return None
    known = DispatchSession.__dataclass_fields__
    try:
        return DispatchSession(
            **{key: value for key, value in data.items() if key in known}
        )
    except TypeError:
        logger.warning("Incomplete Session record: %s", path)
        return None


def save_session(session: DispatchSession) -> DispatchSession:
    path = _path(session.project_id)
    if not session.created_at:
        session = DispatchSession(
            **{**asdict(session), "created_at": time.time()}
        )
    write_private(path, json.dumps(asdict(session), indent=2))
    return session


def delete_session(project_id: str) -> None:
    try:
        _path(project_id).unlink()
    except (OSError, ValueError):
        pass
