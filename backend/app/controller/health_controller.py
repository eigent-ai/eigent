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

import functools
import logging
import os
import re

from fastapi import APIRouter, Depends, Query, Request, Response
from pydantic import BaseModel

from app.auth.cli_access import current_cli_token
from app.auth.local_control import _is_loopback
from app.component.environment import env
from app.dispatch.account import account_server
from app.router_layer.hands_resolver import get_environment_hands
from app.utils.app_version import resolve_app_version
from app.utils.browser_launcher import _is_cdp_available, is_cdp_url_available
from eigent_cli.discovery import CHALLENGE_HEADER, PROOF_HEADER, instance_proof

logger = logging.getLogger("health_controller")

router = APIRouter(tags=["Health"])

# The version of docs/channel-protocol.md that this Brain speaks. Raise it
# only for a change that a client built for the previous version cannot use.
PROTOCOL_VERSION = 1


@functools.cache
def brain_version() -> str:
    """The version of this Brain, read once."""

    return resolve_app_version()


class HealthResponse(BaseModel):
    status: str
    service: str
    version: str
    protocol_version: int
    # The Eigent server whose account sign-in this Brain can use for a Task.
    account_server: str | None = None
    capabilities: dict | None = None


async def _confirm_cli_instance(request: Request, response: Response) -> None:
    challenge = request.headers.get(CHALLENGE_HEADER)
    if not challenge or not re.fullmatch(r"[0-9a-f]{64}", challenge):
        return
    token = current_cli_token()
    server = request.scope.get("server")
    if (
        token
        and _is_loopback(getattr(request.client, "host", None))
        and server
        and isinstance(server[1], int)
    ):
        # Use the listening socket, never the HTTP Host header.
        response.headers[PROOF_HEADER] = instance_proof(
            token, challenge, os.getpid(), server[1]
        )
        response.headers["Cache-Control"] = "no-store"


@router.get(
    "/health",
    name="health check",
    response_model=HealthResponse,
    dependencies=[Depends(_confirm_cli_instance)],
)
async def health_check(detail: bool = Query(False)):
    """Health check endpoint for verifying backend
    is ready to accept requests."""
    logger.debug("Health check requested")
    response = HealthResponse(
        status="ok",
        service="eigent",
        version=brain_version(),
        protocol_version=PROTOCOL_VERSION,
        account_server=account_server(),
    )
    if detail:
        hands = get_environment_hands()
        capabilities = hands.get_capability_manifest()
        cdp_url = env("EIGENT_CDP_URL", "").strip()
        if cdp_url:
            cdp_reachable = is_cdp_url_available(cdp_url)
        else:
            try:
                browser_port = int(env("browser_port", "9222"))
            except ValueError:
                browser_port = 9222
            cdp_reachable = _is_cdp_available(browser_port)
        capabilities["browser_cdp_reachable"] = cdp_reachable
        response.capabilities = capabilities
    logger.debug(
        "Health check completed",
        extra={
            "status": response.status,
            "service": response.service,
            "detail": detail,
        },
    )
    return response
