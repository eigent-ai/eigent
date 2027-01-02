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
"""Whose data a request works on.

Routes name the owner of the files and settings they touch with ``email`` and
``user_id``, in the query or at the top of the JSON body. The desktop app
fills them in for the one person who uses its Brain. A Brain whose auth
provider says who is calling fills them in itself, for that caller, whatever
the request says.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from typing import Any
from urllib.parse import parse_qsl, urlencode

from fastapi import HTTPException, Request
from starlette.datastructures import Headers
from starlette.types import Message, Receive, Scope

from app.auth.brain_auth import get_brain_auth_provider

# The request fields that name an owner. A route gets the caller in every one
# of them; a new field that names an owner belongs here.
OWNER_FIELDS = ("email", "user_id", "legacy_user_id")
# A body that names an owner at all gets both of these.
_OWNER_PAIR = ("email", "user_id")
_OWNER_HEADER = b"x-user-id"
_CHANNEL_HEADER = b"x-channel"
_FORM_CONTENT_TYPES = ("multipart/", "application/x-www-form-urlencoded")
_PLAIN = frozenset("abcdefghijklmnopqrstuvwxyz0123456789-")


def _encode(value: str) -> str:
    """Spell an identifier with characters that every file system keeps.

    Two different identifiers never get the same spelling, also where file
    names ignore case.
    """

    return "".join(
        char
        if char in _PLAIN
        else "".join(f"={byte:02x}" for byte in char.encode())
        for char in value
    )


def owner_key(identity: Mapping[str, Any] | Any) -> str:
    """The one owner name that stands for an authenticated caller.

    ``identity`` is a provider's answer or a BrainAuthContext. The key is used
    for both owner fields, so it also keeps two callers apart in the folders
    that are named after them.
    """

    def read(name: str) -> str:
        if isinstance(identity, Mapping):
            return str(identity.get(name) or "")
        return str(getattr(identity, name, None) or "")

    user_id = read("user_id")
    if not user_id:
        raise ValueError("an owner needs a user")
    return f"{_encode(read('tenant_id') or 'default')}.{_encode(user_id)}"


def owner_of(
    request: Request, email: str, user_id: str | int | None = None
) -> tuple[str, str | int | None]:
    """The owner a route works for: the caller, when the Brain knows who.

    Otherwise the owner that the request names, as before.
    """

    if not get_brain_auth_provider().identifies_callers:
        return email, user_id
    caller = getattr(getattr(request, "state", None), "brain_auth", None)
    if caller is None:
        raise HTTPException(
            status_code=401,
            detail={
                "code": "brain_auth_required",
                "message": "Brain authentication did not resolve a user.",
            },
        )
    key = owner_key(caller)
    return key, key


def _owner_query(query_string: bytes, owner: str) -> bytes:
    # Read as the routes read it, so no spelling of a name slips through.
    pairs = [
        (name, value)
        for name, value in parse_qsl(
            query_string.decode("latin-1"), keep_blank_values=True
        )
        if name not in OWNER_FIELDS
    ]
    pairs.extend((field, owner) for field in OWNER_FIELDS)
    return urlencode(pairs).encode("latin-1")


def _owner_body(body: bytes, owner: str) -> bytes:
    if not body.lstrip().startswith(b"{"):
        return body
    try:
        data = json.loads(body)
    except ValueError:
        return body
    if not isinstance(data, dict) or not any(
        field in data for field in OWNER_FIELDS
    ):
        return body
    for field in (*_OWNER_PAIR, *(f for f in OWNER_FIELDS if f in data)):
        data[field] = owner
    return json.dumps(data, separators=(",", ":")).encode()


async def _read_body(receive: Receive) -> tuple[bytes, Message | None]:
    """Read the whole request body, or stop at the message that ends it."""

    chunks = []
    while True:
        message = await receive()
        if message["type"] != "http.request":
            return b"".join(chunks), message
        chunks.append(message.get("body", b""))
        if not message.get("more_body", False):
            return b"".join(chunks), None


async def act_for_caller(
    scope: Scope, receive: Receive, identity: Mapping[str, Any]
) -> tuple[Scope, Receive]:
    """Make the request name ``identity`` as its owner, everywhere it can."""

    owner = owner_key(identity)
    dropped = {_OWNER_HEADER}
    added = [(_OWNER_HEADER, owner.encode())]
    channel = identity.get("channel")
    if channel:
        dropped.add(_CHANNEL_HEADER)
        added.append((_CHANNEL_HEADER, str(channel).encode()))
    headers = [
        (name, value)
        for name, value in scope["headers"]
        if name.lower() not in dropped
    ]
    scope = {
        **scope,
        "query_string": _owner_query(scope.get("query_string", b""), owner),
    }
    content_type = Headers(raw=headers).get("content-type", "").lower()
    if scope["type"] != "http" or content_type.startswith(_FORM_CONTENT_TYPES):
        return {**scope, "headers": headers + added}, receive

    original, interruption = await _read_body(receive)
    body = _owner_body(original, owner)
    if body != original:
        headers = [
            (name, value)
            for name, value in headers
            if name.lower() != b"content-length"
        ]
        added.append((b"content-length", str(len(body)).encode()))
    pending: list[Message] = [
        {"type": "http.request", "body": body, "more_body": False}
    ]
    if interruption is not None:
        pending = [interruption]

    async def replay() -> Message:
        if pending:
            return pending.pop(0)
        return await receive()

    return {**scope, "headers": headers + added}, replay
