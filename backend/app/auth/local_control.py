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

"""Authentication boundary for Desktop-local Run and Command control APIs."""

from __future__ import annotations

import hmac
import ipaddress
import os
from collections.abc import Callable
from dataclasses import dataclass
from typing import TypeVar

from fastapi import HTTPException, Request

from app.auth.brain_auth import (
    get_brain_auth_context,
    get_brain_auth_provider,
)
from app.auth.cli_access import (
    CLI_SCOPES,
    CLI_TOKEN_HEADER,
    cli_scope_enabled,
    current_cli_token,
)
from app.auth.interface import NoneAuth

LOCAL_CONTROL_CAPABILITY_ENV = "EIGENT_LOCAL_CONTROL_CAPABILITY"
LOCAL_CONTROL_CAPABILITY_HEADER = "X-Eigent-Local-Capability"
_CAPABILITY_UNSET = object()
_process_local_control_capability: str | object = _CAPABILITY_UNSET


def capture_local_control_capability() -> None:
    """Move the one-process renderer capability out of the OS environment."""

    global _process_local_control_capability
    if _process_local_control_capability is not _CAPABILITY_UNSET:
        return
    candidate = os.environ.pop(LOCAL_CONTROL_CAPABILITY_ENV, "")
    if candidate or os.environ.get("EIGENT_RUNTIME", "").lower() == "electron":
        _process_local_control_capability = candidate


def _expected_local_control_capability() -> str:
    capture_local_control_capability()
    if _process_local_control_capability is _CAPABILITY_UNSET:
        return ""
    return str(_process_local_control_capability or "")


@dataclass(frozen=True)
class LocalControlPrincipal:
    kind: str
    user_id: str


@dataclass(frozen=True)
class ChatPrincipal(LocalControlPrincipal):
    """A person in a paired chat, for whom the Brain itself acts.

    No request header can produce this principal. ``user_id`` names the
    channel and the person on it, for example ``telegram:12345``.
    """

    # Whether this chat may allow every action a Task asks about.
    approve_all: bool = False


def _is_loopback(host: str | None) -> bool:
    if not host:
        return False
    if host.lower() == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def desktop_brain() -> bool:
    """Whether the desktop app runs this Brain."""

    return bool(_expected_local_control_capability()) or (
        os.environ.get("EIGENT_RUNTIME", "").lower() == "electron"
    )


def desktop_control_configured(request: Request) -> bool:
    """Return whether this Brain enforces the Desktop control boundary.

    When it does, only loopback clients are accepted. An Electron Brain that
    lost its capability fails closed instead of reporting an open boundary.
    """

    if _expected_local_control_capability():
        if not _is_loopback(getattr(request.client, "host", None)):
            raise HTTPException(
                status_code=403,
                detail={
                    "code": "local_control_loopback_required",
                    "message": "Desktop control APIs only accept loopback clients.",
                },
            )
        return True

    if os.environ.get("EIGENT_RUNTIME", "").lower() == "electron":
        raise HTTPException(
            status_code=503,
            detail={
                "code": "local_control_capability_unconfigured",
                "message": "Desktop control capability is not configured.",
            },
        )
    return False


def _authorize_desktop_renderer(
    request: Request,
) -> LocalControlPrincipal | None:
    """Authorize the renderer capability whenever this Brain has one.

    Electron injects a random capability into the child Brain process and gives
    it to the trusted renderer through IPC. It is deliberately separate from
    Cloud device credentials, user bearer tokens, and Remote Control link tokens.
    A Brain started outside Electron without a capability returns None.
    """

    if not desktop_control_configured(request):
        return None
    expected = _expected_local_control_capability()
    presented = request.headers.get(LOCAL_CONTROL_CAPABILITY_HEADER, "")
    if not presented or not hmac.compare_digest(presented, expected):
        raise HTTPException(
            status_code=401,
            detail={
                "code": "local_control_capability_required",
                "message": "A valid Desktop control capability is required.",
            },
        )
    principal = LocalControlPrincipal(kind="desktop_renderer", user_id="local")
    request.state.local_control_principal = principal
    return principal


async def require_local_control_principal(
    request: Request,
) -> LocalControlPrincipal:
    """Authorize the renderer capability or an authenticated remote Brain user.

    Routes that declared ``allow_cli_token`` also accept the CLI token.
    """

    endpoint = request.scope.get("endpoint")
    if cli_operation_allowed(endpoint):
        principal = _authorize_cli_token(request)
        if principal is not None:
            if not cli_scope_enabled(endpoint.__eigent_cli_scope__):
                raise HTTPException(
                    status_code=403,
                    detail={
                        "code": "cli_scope_required",
                        "message": "This command is disabled by EIGENT_CLI_SCOPES.",
                    },
                )
            return principal

    principal = _authorize_desktop_renderer(request)
    if principal is not None:
        return principal

    # Non-Electron deployments must configure a real Brain auth provider.
    # Header presence alone is not authentication while NoneAuth is active.
    if isinstance(get_brain_auth_provider(), NoneAuth):
        raise HTTPException(
            status_code=503,
            detail={
                "code": "local_control_auth_unconfigured",
                "message": "Control API authentication is not configured.",
            },
        )
    brain_auth = await get_brain_auth_context(request)
    if not brain_auth.credential_present:
        raise HTTPException(
            status_code=401,
            detail={
                "code": "brain_auth_required_for_control",
                "message": "Brain authentication is required for control APIs.",
            },
        )
    principal = LocalControlPrincipal(
        kind="brain_user", user_id=brain_auth.user_id
    )
    request.state.local_control_principal = principal
    return principal


def _authorize_cli_token(request: Request) -> LocalControlPrincipal | None:
    """Authorize the opt-in ``eigent`` CLI token, if one was presented.

    Returns None when the request carries no CLI token, so other credentials
    are checked as before. A presented token never falls through: it is
    either valid or the request is refused.
    """

    presented = request.headers.get(CLI_TOKEN_HEADER)
    if presented is None:
        return None
    expected = current_cli_token()
    if not expected:
        raise HTTPException(
            status_code=403,
            detail={
                "code": "cli_access_disabled",
                "message": "CLI access is turned off.",
            },
        )
    if not _is_loopback(getattr(request.client, "host", None)):
        raise HTTPException(
            status_code=403,
            detail={
                "code": "local_control_loopback_required",
                "message": "CLI access only accepts loopback clients.",
            },
        )
    if not hmac.compare_digest(presented.encode(), expected.encode()):
        raise HTTPException(
            status_code=401,
            detail={
                "code": "cli_token_invalid",
                "message": "The CLI token does not match this Eigent.",
            },
        )
    principal = LocalControlPrincipal(kind="cli", user_id="local")
    request.state.local_control_principal = principal
    return principal


_Endpoint = TypeVar("_Endpoint", bound=Callable)


def allow_cli_token(scope: str) -> Callable[[_Endpoint], _Endpoint]:
    """Assign a single operation to a supported command-line grant."""
    if scope not in CLI_SCOPES:
        raise ValueError("Unknown command line access scope")

    def decorate(endpoint: _Endpoint) -> _Endpoint:
        endpoint.__eigent_cli_scope__ = scope  # type: ignore[attr-defined]
        return endpoint

    return decorate


def cli_operation_allowed(endpoint: object) -> bool:
    return getattr(endpoint, "__eigent_cli_scope__", None) in CLI_SCOPES


async def require_local_control_if_configured(request: Request) -> None:
    """Guard Brain routes that Web and standalone clients still call.

    Desktop always configures the capability, and then these routes accept only
    the trusted renderer, like the control APIs. For a Brain started without
    one (Web dev, standalone), brain_access.py admits clients instead.
    """

    _authorize_desktop_renderer(request)
