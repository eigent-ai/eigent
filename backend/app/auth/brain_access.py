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
computer only. ``EIGENT_BRAIN_AUTH_PROVIDER`` (``providers.py``) replaces the
one shared token with a provider that checks who each caller is. The desktop
Brain and one started by ``eigent brain start`` have their own rules
(``local_control.py`` and ``cli_background.py``) and ignore both variables.
"""

from __future__ import annotations

import hmac
import logging
import os
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlsplit

from fastapi import FastAPI
from fastapi.routing import APIRoute
from starlette.datastructures import Headers, QueryParams
from starlette.middleware.cors import CORSMiddleware
from starlette.responses import JSONResponse
from starlette.routing import Match
from starlette.types import ASGIApp, Receive, Scope, Send

from app.auth.brain_auth import (
    VERIFIED_IDENTITY_STATE,
    set_brain_auth_provider,
)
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
from app.auth.interface import AuthRefused, IAuthProvider
from app.auth.local_control import (
    _is_loopback as is_loopback_host,
    desktop_brain,
)
from app.auth.providers import BRAIN_AUTH_PROVIDER_ENV, create_auth_provider
from app.auth.request_owner import act_for_caller
from app.utils.record_owner import RecordOwner, record_owner

logger = logging.getLogger("brain_access")

BRAIN_ACCESS_TOKEN_ENV = "EIGENT_BRAIN_ACCESS_TOKEN"
BRAIN_ACCESS_TOKEN_HEADER = "X-Eigent-Brain-Token"
BRAIN_ALLOWED_HOSTS_ENV = "EIGENT_BRAIN_ALLOWED_HOSTS"
CORS_ORIGINS_ENV = "EIGENT_CORS_ORIGINS"
_ORIGIN_NOT_ALLOWED = "brain_origin_not_allowed"
# Names for this computer itself, which a request may always use.
_OWN_HOSTS = ("localhost", "127.0.0.1", "::1")
_FILE_GRANT_STATE = "brain_file_grant"
_FILE_READ_HEADERS = {b"host", b"origin", b"range", b"if-range", b"user-agent"}


@dataclass(frozen=True)
class BrainAccess:
    """How this process admits clients, fixed when it starts."""

    standalone: bool
    token: str = field(default="", repr=False)
    # Checks each caller in place of the shared token.
    provider: IAuthProvider | None = field(default=None, repr=False)
    # With a provider: the host names this Brain answers to, and the web
    # pages that may call it.
    allowed_hosts: tuple[str, ...] = ()
    allowed_origins: tuple[str, ...] = ()


_process_brain_access: BrainAccess | None = None


def _listed(name: str) -> tuple[str, ...]:
    raw = os.environ.get(name, "")
    return tuple(item.strip() for item in raw.split(",") if item.strip())


def auth_provider_selected() -> bool:
    """Whether a setting names an auth provider for this Brain.

    Reads the setting only, so it can be asked before the provider is built.
    """

    name = os.environ.get(BRAIN_AUTH_PROVIDER_ENV, "").strip().lower()
    return (
        name not in {"", "none"}
        and not desktop_brain()
        and not cli_background_brain()
    )


def capture_brain_access() -> BrainAccess:
    """Settle the access rules once and take the token out of ``os.environ``."""

    global _process_brain_access
    if _process_brain_access is None:
        # Importing it loads the env files, which may hold the token too.
        import app.component.environment  # noqa: F401

        token = os.environ.pop(BRAIN_ACCESS_TOKEN_ENV, "").strip()
        standalone = not desktop_brain() and not cli_background_brain()
        # A provider that cannot be built stops the start: serving without
        # the check that was asked for is never the fallback.
        provider = (
            create_auth_provider(os.environ.get(BRAIN_AUTH_PROVIDER_ENV, ""))
            if standalone
            else None
        )
        if provider is not None and token:
            logger.warning(
                "%s is not used while %s is set",
                BRAIN_ACCESS_TOKEN_ENV,
                BRAIN_AUTH_PROVIDER_ENV,
            )
        _process_brain_access = BrainAccess(
            standalone=standalone,
            token=token if standalone and provider is None else "",
            provider=provider,
            allowed_hosts=(
                (
                    *_OWN_HOSTS,
                    *(
                        host.lower()
                        for host in _listed(BRAIN_ALLOWED_HOSTS_ENV)
                    ),
                )
                if provider is not None
                else ()
            ),
            allowed_origins=(
                _listed(CORS_ORIGINS_ENV) if provider is not None else ()
            ),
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

    identifies_callers = False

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
    """Why this request is refused, or None when it may go through.

    Covers a Brain with no auth provider; one with a provider asks it.
    """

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


def _host_name(host: str) -> str:
    """The name in a Host header, without its port."""

    host = host.strip().lower()
    if host.startswith("["):
        return host[1:].partition("]")[0]
    return host.rpartition(":")[0] if host.count(":") == 1 else host


def _host_allowed(host: str, allowed: tuple[str, ...]) -> bool:
    name = _host_name(host)
    return bool(name) and any(
        pattern in ("*", name)
        or (pattern.startswith("*.") and name.endswith(pattern[1:]))
        for pattern in allowed
    )


def _origin_allowed(origin: str, host: str, allowed: tuple[str, ...]) -> bool:
    # Only a web page names an http(s) origin. Other clients are judged by
    # their token alone.
    if not origin.lower().startswith(("http://", "https://")):
        return True
    if "*" in allowed or origin in allowed:
        return True
    return urlsplit(origin).netloc.lower() == host.strip().lower()


async def _provider_refusal(
    scope: Scope, access: BrainAccess
) -> tuple[tuple[int, str, str] | None, Scope]:
    """Ask the provider who is calling, and keep its answer on the request."""

    provider = access.provider
    if _is_open_probe(scope):
        return None, scope
    headers = Headers(scope=scope)
    host = headers.get("host", "")
    if not _host_allowed(host, access.allowed_hosts):
        return (
            400,
            "brain_host_not_allowed",
            "This Eigent does not answer to this host name. Add it to "
            f"{BRAIN_ALLOWED_HOSTS_ENV} and restart.",
        ), scope
    if not _origin_allowed(
        headers.get("origin", ""), host, access.allowed_origins
    ):
        return (
            403,
            _ORIGIN_NOT_ALLOWED,
            "This Eigent does not accept requests from this web page. Add "
            f"its origin to {CORS_ORIGINS_ENV} and restart.",
        ), scope
    if not provider.credential_present(headers):
        return (
            401,
            "brain_access_token_required",
            f"This Eigent needs an access token in {BRAIN_ACCESS_TOKEN_HEADER}.",
        ), scope
    try:
        identity = await provider.authenticate(
            {
                "headers": headers,
                "state": None,
                "authorization_present": "authorization" in headers,
            }
        )
    except AuthRefused as refused:
        return (refused.status_code, refused.code, refused.message), scope
    if not identity.get("user_id"):
        return (
            401,
            "brain_access_token_invalid",
            "The access token is not valid for this Eigent.",
        ), scope
    state = {**(scope.get("state") or {}), VERIFIED_IDENTITY_STATE: identity}
    return None, {**scope, "state": state}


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
        if access.provider is not None:
            refusal, scope = await _provider_refusal(scope, access)
        else:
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
            identity = (scope.get("state") or {}).get(VERIFIED_IDENTITY_STATE)
            if not (identity and access.provider.identifies_callers):
                await self.app(scope, receive, send)
                return
            scope, receive = await act_for_caller(scope, receive, identity)
            # The Tasks that this request starts are recorded as the caller's.
            owner = RecordOwner(
                tenant_id=str(identity.get("tenant_id") or "default"),
                user_id=str(identity["user_id"]),
            )
            with record_owner(owner):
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
        if self.cors_options and code != _ORIGIN_NOT_ALLOWED:
            # Lets a web page read the refusal, and answers the preflight
            # requests that browsers always send without the token.
            response = CORSMiddleware(response, **self.cors_options)
        await response(scope, receive, send)


def install_brain_access(
    app: FastAPI, cors_options: dict[str, Any] | None = None
) -> None:
    """Apply the access rules to ``app``. Call after its other middleware."""

    access = capture_brain_access()
    if access.provider is not None:
        set_brain_auth_provider(access.provider)
    elif access.token:
        set_brain_auth_provider(AccessTokenAuth(access.token))
    if access.standalone:
        logger.info(
            "Clients need an access token that the auth provider accepts"
            if access.provider is not None
            else "Clients need the access token"
            if access.token
            else "Serving this computer only; no access token is set"
        )
    app.add_middleware(BrainAccessGuardMiddleware, cors_options=cors_options)


def listen_host_error(host: str) -> str | None:
    """Why a standalone Brain cannot listen on ``host``, or None if it can."""

    access = capture_brain_access()
    if (
        not access.standalone
        or access.token
        or access.provider is not None
        or is_loopback_host(host)
    ):
        return None
    return (
        f"Cannot listen on {host or 'every address'} without an access token. "
        f"Set {BRAIN_ACCESS_TOKEN_ENV} to a long random value, or set "
        "EIGENT_BRAIN_HOST to 127.0.0.1 to serve this computer only."
    )
