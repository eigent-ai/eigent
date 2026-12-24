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
"""Client access to a Brain that neither the app nor the CLI started.

With ``EIGENT_BRAIN_ACCESS_TOKEN`` set, every request carries the token in
``X-Eigent-Brain-Token``, or, for a project file that a browser loads by URL, a
file access grant (``file_access.py``). Without it, the Brain serves this
computer only. The desktop Brain and one started by ``eigent brain start`` have
their own rules (``local_control.py`` and ``cli_background.py``) and ignore the
variable.
"""

from __future__ import annotations

import hmac
import logging
import os
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

from fastapi import FastAPI
from fastapi.routing import APIRoute
from starlette.datastructures import Headers, QueryParams
from starlette.middleware.cors import CORSMiddleware
from starlette.responses import JSONResponse
from starlette.routing import Match
from starlette.types import ASGIApp, Receive, Scope, Send

from app.auth.brain_auth import set_brain_auth_provider
from app.auth.cli_background import (
    _WS_POLICY_VIOLATION,
    _is_loopback,
    _is_open_probe,
    cli_background_brain,
)
from app.auth.file_access import (
    FileAccessScope,
    read_file_access_grant,
    require_file_preview_access,
    require_file_stream_access,
)
from app.auth.interface import IAuthProvider
from app.auth.local_control import (
    _is_loopback as is_loopback_host,
    desktop_brain,
)

logger = logging.getLogger("brain_access")

BRAIN_ACCESS_TOKEN_ENV = "EIGENT_BRAIN_ACCESS_TOKEN"
BRAIN_ACCESS_TOKEN_HEADER = "X-Eigent-Brain-Token"
_FILE_GRANT_STATE = "brain_file_grant"
_FILE_READ_HEADERS = {b"host", b"origin", b"range", b"if-range", b"user-agent"}


@dataclass(frozen=True)
class BrainAccess:
    """How this process admits clients, fixed when it starts."""

    standalone: bool
    token: str = field(default="", repr=False)


_process_brain_access: BrainAccess | None = None


def capture_brain_access() -> BrainAccess:
    """Settle the access rules once and take the token out of ``os.environ``."""

    global _process_brain_access
    if _process_brain_access is None:
        # Importing it loads the env files, which may hold the token too.
        import app.component.environment  # noqa: F401

        token = os.environ.pop(BRAIN_ACCESS_TOKEN_ENV, "").strip()
        standalone = not desktop_brain() and not cli_background_brain()
        _process_brain_access = BrainAccess(
            standalone=standalone, token=token if standalone else ""
        )
    return _process_brain_access


def restore_brain_access_token() -> None:
    """Hand the token to a reloader's child, which captures it again."""

    access = capture_brain_access()
    if access.token:
        os.environ[BRAIN_ACCESS_TOKEN_ENV] = access.token


def _token_matches(presented: str | None, expected: str) -> bool:
    # Header values are decoded as latin-1, so encode them back the same way.
    return bool(presented) and hmac.compare_digest(
        presented.encode("latin-1", "replace"), expected.encode()
    )


class AccessTokenAuth(IAuthProvider):
    """Resolve the single local user of a Brain that uses an access token."""

    def __init__(self, token: str) -> None:
        self._token = token

    def credential_present(self, headers: Mapping[str, str]) -> bool:
        return bool(headers.get(BRAIN_ACCESS_TOKEN_HEADER))

    async def authenticate(self, scope: dict[str, Any]) -> dict[str, str]:
        presented = Headers(scope["headers"]).get(BRAIN_ACCESS_TOKEN_HEADER)
        # Only the guard below sets this, after it has checked the grant.
        granted = getattr(scope.get("state"), _FILE_GRANT_STATE, False)
        if not granted and not _token_matches(presented, self._token):
            return {}
        # The same identity as without a token, so existing data keeps its
        # owner when an operator turns the token on.
        return {"user_id": "local", "tenant_id": "default"}


def _file_grant_admits(scope: Scope) -> bool:
    """Whether the URL carries a grant for the project file it reads.

    The first route that serves the request decides, so a grant counts only on
    the endpoints that declare one of the two grant dependencies.
    """

    if scope["type"] != "http":
        return False
    for route in scope["app"].routes:
        match, matched = route.matches(scope)
        if match is not Match.FULL:
            continue
        if not isinstance(route, APIRoute):
            return False
        calls = {dep.call for dep in route.dependant.dependencies}
        if require_file_preview_access in calls:
            # The preview reads the project that its grant names.
            access = matched["path_params"].get("access")
            return read_file_access_grant(access) is not None
        if require_file_stream_access in calls:
            query = QueryParams(scope.get("query_string", b""))
            return read_file_access_grant(
                query.get("access")
            ) == FileAccessScope.of(
                query.get("email"),
                query.get("project_id"),
                query.get("space_id"),
                query.get("user_id"),
            )
        return False
    return False


def brain_access_refusal(
    scope: Scope, access: BrainAccess
) -> tuple[int, str, str] | None:
    """Why this request is refused, or None when it may go through."""

    if not access.standalone or _is_open_probe(scope):
        return None
    if not access.token:
        if _is_loopback(scope):
            return None
        return (
            403,
            "brain_access_token_unconfigured",
            "This Eigent only accepts requests from its own computer. To use "
            f"it from another one, set {BRAIN_ACCESS_TOKEN_ENV} and restart.",
        )
    presented = Headers(scope=scope).get(BRAIN_ACCESS_TOKEN_HEADER)
    if not presented:
        return (
            401,
            "brain_access_token_required",
            f"This Eigent needs its access token in {BRAIN_ACCESS_TOKEN_HEADER}.",
        )
    if not _token_matches(presented, access.token):
        return (
            401,
            "brain_access_token_invalid",
            "The access token does not match this Eigent.",
        )
    return None


class BrainAccessGuardMiddleware:
    """Admit clients before anything else handles an HTTP or WebSocket call."""

    def __init__(
        self, app: ASGIApp, cors_options: dict[str, Any] | None = None
    ) -> None:
        self.app = app
        self.cors_options = cors_options

    async def __call__(self, scope: Scope, receive: Receive, send: Send):
        if scope["type"] not in {"http", "websocket"}:
            await self.app(scope, receive, send)
            return
        access = capture_brain_access()
        refusal = brain_access_refusal(scope, access)
        if (
            refusal is not None
            and access.token
            and BRAIN_ACCESS_TOKEN_HEADER not in Headers(scope=scope)
            and _file_grant_admits(scope)
        ):
            # A grant reads a file and nothing else, so account and session
            # headers, which other middleware acts on, stay behind.
            scope = {
                **scope,
                "headers": [
                    (name, value)
                    for name, value in scope["headers"]
                    if name.lower() in _FILE_READ_HEADERS
                ],
                "state": {
                    **(scope.get("state") or {}),
                    _FILE_GRANT_STATE: True,
                },
            }
            refusal = None
        if refusal is None:
            await self.app(scope, receive, send)
            return
        if scope["type"] == "websocket":
            await send(
                {"type": "websocket.close", "code": _WS_POLICY_VIOLATION}
            )
            return
        status_code, code, message = refusal
        response: ASGIApp = JSONResponse(
            {"detail": {"code": code, "message": message}},
            status_code=status_code,
        )
        if self.cors_options:
            # Lets a web page read the refusal, and answers the preflight
            # requests that browsers always send without the token.
            response = CORSMiddleware(response, **self.cors_options)
        await response(scope, receive, send)


def install_brain_access(
    app: FastAPI, cors_options: dict[str, Any] | None = None
) -> None:
    """Apply the access rules to ``app``. Call after its other middleware."""

    access = capture_brain_access()
    if access.token:
        set_brain_auth_provider(AccessTokenAuth(access.token))
    if access.standalone:
        logger.info(
            "Clients need the access token"
            if access.token
            else "Serving this computer only; no access token is set"
        )
    app.add_middleware(BrainAccessGuardMiddleware, cors_options=cors_options)


def listen_host_error(host: str) -> str | None:
    """Why a standalone Brain cannot listen on ``host``, or None if it can."""

    access = capture_brain_access()
    if not access.standalone or access.token or is_loopback_host(host):
        return None
    return (
        f"Cannot listen on {host or 'every address'} without an access token. "
        f"Set {BRAIN_ACCESS_TOKEN_ENV} to a long random value, or set "
        "EIGENT_BRAIN_HOST to 127.0.0.1 to serve this computer only."
    )
