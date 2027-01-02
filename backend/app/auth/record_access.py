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
"""Keep each caller to their own Tasks, Sessions and Spaces.

Routes name what they work on by id: in the path, the query, the JSON body or
``X-Session-ID``. Where the Brain knows its callers, ``check_record_access``
runs before every route and answers "not found" when one of those ids belongs
to somebody else, the same as for an id that does not exist.

A Session or a Space belongs to the caller who first names it, and everything
else (a Task, a queued message, a memory) to whom its Session or Space belongs
to. A record that nobody owns, because the Brain made it before it knew its
callers, is nobody's: no caller can reach it.

A Brain for one person does none of this.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import Iterable, Iterator
from typing import Any

from fastapi import HTTPException, Request

from app.auth.brain_auth import get_brain_auth_context, get_brain_auth_provider
from app.auth.request_owner import owner_key
from app.utils.record_owner import RecordOwner, current_record_owner

# What an id names, by the name that routes give it. The names in a path must
# all be here or in OPEN_PATH_NAMES; a test holds every route to that.
RECORD_NAMES = {
    "project_id": "session",
    "target_project_id": "session",
    "session": "session",
    "space_id": "space",
    "target_space_id": "space",
    "run_id": "task",
    "new_run_id": "task",
    "target_run_id": "task",
    "task_id": "task",
    "target_task_id": "task",
    "expected_task_id": "task",
    # A queued message becomes a Task with the same id.
    "request_id": "task",
    "source_follow_up_request_id": "task",
    "command_id": "command",
    "source_command_id": "command",
    "memory_id": "memory",
    "reconciliation_id": "reconciliation",
    "proposal_id": "proposal",
}
RECORD_LISTS = {
    "project_ids": "session",
    "active_space_ids": "space",
}
# Path names that do not name a record, or that the route itself looks up
# inside the record that the same path names.
OPEN_PATH_NAMES = {
    "access",
    "artifact_id",
    "domain",
    "file_path",
    "filename",
    "intent_id",
    "interaction_id",
    "name",
    "port",
    "process_id",
    "provider",
    "skill_dir_name",
    "skill_name",
    "tool",
}
# In a path, /chat/{id} and /task/{id} name a Session.
PATH_NAMES = {**RECORD_NAMES, "id": "session"}
# A step of a running Task, which the route looks up inside its Session.
_STEP_ROUTE = "/chat/{project_id}/remove-task/{task_id}"
# Bodies in which a name also stands for something else.
_BODY_NAMES = {
    "/remote-control/commands/inbox": [("id", "command")],
    # Older clients send the Space's id as project_id.
    "/workspace/bind": [("project_id", "space")],
}
_MEMORY_SCOPES = {"project": "session", "space": "space"}
# Records that a caller makes by naming them. The others have to exist.
_NAMED_BY_CALLER = {"session", "space", "upload"}
_FORM_CONTENT_TYPES = ("multipart/", "application/x-www-form-urlencoded")
_MISSING = {
    "session": ("session_not_found", "No such Session."),
    "space": ("space_not_found", "No such Space."),
    "task": ("task_not_found", "No such Task."),
}


def _not_found(kind: str) -> HTTPException:
    code, message = _MISSING.get(kind, ("not_found", "Not found."))
    return HTTPException(
        status_code=404, detail={"code": code, "message": message}
    )


def _names_step(template: str, name: str) -> bool:
    return name == "task_id" and template.endswith(_STEP_ROUTE)


def path_name_known(name: str) -> bool:
    """Whether the check knows what an id in a path stands for."""

    return (
        name in PATH_NAMES
        or name in OPEN_PATH_NAMES
        or name in ("scope_type", "scope_id")
    )


def _nested(value: Any) -> Iterator[tuple[str, Any]]:
    """Every id at any depth of a JSON body."""

    waiting = [value]
    while waiting:
        item = waiting.pop()
        if isinstance(item, list):
            waiting.extend(item)
        elif isinstance(item, dict):
            scope = _MEMORY_SCOPES.get(str(item.get("scope_type")))
            if scope and "scope_id" in item:
                yield scope, item["scope_id"]
            elif item.get("scope_type") == "user" and "scope_id" in item:
                yield "person", item["scope_id"]
            for name, inner in item.items():
                if name in RECORD_NAMES:
                    yield RECORD_NAMES[name], inner
                elif name in RECORD_LISTS and isinstance(inner, list):
                    yield from ((RECORD_LISTS[name], one) for one in inner)
                if isinstance(inner, (dict, list)):
                    waiting.append(inner)


async def _json_body(request: Request) -> Any:
    content_type = request.headers.get("content-type", "").lower()
    if content_type.startswith(_FORM_CONTENT_TYPES):
        return None
    body = await request.body()
    if not body:
        return None
    try:
        return json.loads(body)
    except ValueError:
        return None


def _named_records(
    request: Request, template: str, body: Any
) -> tuple[list[tuple[str, Any]], list[tuple[str, Any]], list[str]]:
    """The records that a request names.

    First those it may make its own by naming them, then those it only
    mentions, then the ids in its path that have to exist.
    """

    direct: list[tuple[str, Any]] = []
    must_exist = []
    for name, value in request.path_params.items():
        if not path_name_known(name):
            # A new route has to say what its ids are before callers use it.
            raise _not_found("")
        if name in PATH_NAMES and not _names_step(template, name):
            kind = PATH_NAMES[name]
            direct.append((kind, value))
            if kind not in _NAMED_BY_CALLER:
                must_exist.append((kind, value))
    for name, value in request.query_params.multi_items():
        if name in RECORD_NAMES:
            direct.append((RECORD_NAMES[name], value))
    if isinstance(body, dict):
        direct.extend(
            (RECORD_NAMES[name], value)
            for name, value in body.items()
            if name in RECORD_NAMES
        )
        for ending, extra in _BODY_NAMES.items():
            if template.endswith(ending):
                direct.extend((kind, body.get(name)) for name, kind in extra)
    for source in (request.path_params, request.query_params):
        scope_type = source.get("scope_type")
        if scope_type in _MEMORY_SCOPES:
            direct.append((_MEMORY_SCOPES[scope_type], source.get("scope_id")))
        elif scope_type is not None:
            direct.append(("person", source.get("scope_id")))
    session_header = request.headers.get("x-session-id")
    if session_header:
        direct.append(("upload", session_header))
    return direct, list(_nested(body)), must_exist


def _check(
    owner: RecordOwner,
    direct: list[tuple[str, Any]],
    mentioned: list[tuple[str, Any]],
    must_exist: list[tuple[str, Any]],
) -> None:
    from app.run_journal.runtime import get_default_run_journal

    journal = get_default_run_journal()
    person = owner_key(owner)
    checked = set()
    for claims, records in ((True, direct), (False, mentioned)):
        for kind, value in records:
            if value is None or value == "" or isinstance(value, (dict, list)):
                # Names no record; the route refuses it if it needs one.
                continue
            record_id = str(value)
            if (kind, record_id) in checked:
                continue
            checked.add((kind, record_id))
            if kind == "person":
                if record_id != person:
                    raise _not_found(kind)
                continue
            # Some routes trim ids, so a padded one could stand for another.
            if record_id != record_id.strip():
                raise _not_found(kind)
            if kind in _NAMED_BY_CALLER:
                allowed = journal.owns_record(
                    kind, record_id, owner, claim=claims
                )
            else:
                parents = journal.record_parents(kind, record_id)
                if not parents and (kind, value) in must_exist:
                    raise _not_found(kind)
                allowed = all(
                    parent_id == person
                    if parent == "person"
                    else journal.owns_record(
                        parent, parent_id, owner, claim=False
                    )
                    for parent, parent_id in parents
                )
            if not allowed:
                raise _not_found(kind)


async def check_record_access(request: Request) -> None:
    """Refuse a request that names a record of somebody else."""

    if not get_brain_auth_provider().identifies_callers:
        return
    caller = await get_brain_auth_context(request)
    template = getattr(request.scope.get("route"), "path", "")
    direct, mentioned, must_exist = _named_records(
        request, template, await _json_body(request)
    )
    if direct or mentioned:
        await asyncio.to_thread(
            _check,
            RecordOwner(tenant_id=caller.tenant_id, user_id=caller.user_id),
            direct,
            mentioned,
            must_exist,
        )


def own_sessions(session_ids: Iterable[str]) -> set[str]:
    """Those of ``session_ids`` that the caller of this request may see.

    For routes that list across Sessions. All of them on a Brain for one
    person.
    """

    ids = set(session_ids)
    if not get_brain_auth_provider().identifies_callers:
        return ids
    owner = current_record_owner()
    if owner is None:
        return set()
    from app.run_journal.runtime import get_default_run_journal

    journal = get_default_run_journal()
    return {
        session_id
        for session_id in ids
        if journal.owns_record("session", session_id, owner, claim=False)
    }
