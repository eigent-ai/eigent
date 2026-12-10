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
"""The credential boundary of an Eigent started by ``eigent brain start``.

The desktop app guards its Brain with a renderer capability, and routes that
only the app calls check it with ``require_local_control_if_configured``. A
Brain the CLI starts has no app and no capability, so those checks pass
everything through. Its only client is the ``eigent`` CLI, which sends the
CLI token on every request, so this Brain requires that token on every route
and every connection. The one exception is a plain ``GET /health``, which the
CLI uses to see whether Eigent is up before it has read the token.
"""

from __future__ import annotations

import hmac
import os
from urllib.parse import parse_qs

from starlette.datastructures import Headers
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from app.auth.cli_access import CLI_TOKEN_HEADER, current_cli_token

CLI_BACKGROUND_ENV = "EIGENT_CLI_BACKGROUND"
_TRUE_VALUES = {"1", "true", "yes", "on"}
# RFC 6455 "policy violation", the close code for a refused credential.
_WS_POLICY_VIOLATION = 1008


def cli_background_brain() -> bool:
    """Whether ``eigent brain start`` launched this Brain."""

    return (
        os.environ.get(CLI_BACKGROUND_ENV, "").strip().lower() in _TRUE_VALUES
    )


def _health_paths() -> set[str]:
    from app.component.environment import env

    prefix = str(env("url_prefix", "") or "").rstrip("/")
    return {"/health", f"{prefix}/health"}


def _is_open_probe(scope: Scope) -> bool:
    if scope["type"] != "http" or scope.get("method") not in {"GET", "HEAD"}:
        return False
    if scope.get("path") not in _health_paths():
        return False
    # ``?detail=true`` describes this computer's capabilities: token only.
    query = parse_qs(scope.get("query_string", b"").decode("latin-1"))
    return "detail" not in query


def _is_loopback(scope: Scope) -> bool:
    from app.auth.local_control import _is_loopback as is_loopback_host

    client = scope.get("client")
    return is_loopback_host(client[0] if client else None)


def cli_background_refusal(scope: Scope) -> tuple[int, str, str] | None:
    """Why this request is refused, or None when it may go through."""

    if _is_open_probe(scope):
        return None
    expected = current_cli_token()
    if not expected:
        return (
            503,
            "cli_access_unavailable",
            "This Eigent was started by the CLI but has no CLI token. "
            "Restart it with: eigent brain stop, then eigent brain start.",
        )
    if not _is_loopback(scope):
        return (
            403,
            "local_control_loopback_required",
            "This Eigent only accepts requests from this computer.",
        )
    presented = Headers(scope=scope).get(CLI_TOKEN_HEADER)
    if not presented:
        return (
            401,
            "cli_token_required",
            "This Eigent only accepts the eigent CLI, with its token.",
        )
    if not hmac.compare_digest(presented, expected):
        return (
            401,
            "cli_token_invalid",
            "The CLI token does not match this Eigent.",
        )
    return None


class CliBackgroundGuardMiddleware:
    """Refuse every request without the CLI token on a CLI-started Brain.

    Does nothing in the desktop app or in a Brain started any other way.
    Applies to every route, including ones added later and FastAPI's own
    ``/docs`` and ``/openapi.json``, so no route can be left open by a
    missing dependency.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send):
        if scope["type"] not in {"http", "websocket"} or not (
            cli_background_brain()
        ):
            await self.app(scope, receive, send)
            return
        refusal = cli_background_refusal(scope)
        if refusal is None:
            await self.app(scope, receive, send)
            return
        status_code, code, message = refusal
        if scope["type"] == "websocket":
            await send(
                {"type": "websocket.close", "code": _WS_POLICY_VIOLATION}
            )
            return
        response = JSONResponse(
            {"detail": {"code": code, "message": message}},
            status_code=status_code,
        )
        await response(scope, receive, send)
