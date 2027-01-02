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

from abc import ABC, abstractmethod
from collections.abc import Mapping
from typing import Any


class AuthRefused(Exception):
    """A provider's reason for refusing a caller, as the client sees it."""

    def __init__(self, code: str, message: str, status_code: int = 401):
        super().__init__(code)
        self.code = code
        self.message = message
        self.status_code = status_code


class IAuthProvider(ABC):
    """
    Auth provider interface.

    NoneAuth is the default. AccessTokenAuth (brain_access.py) serves a Brain
    that has an access token, and SignedTokenAuth (signed_token.py) one that
    checks signed tokens. ``EIGENT_BRAIN_AUTH_PROVIDER`` (providers.py) can
    name any other implementation, with no change to router or middleware
    call sites.
    """

    # Whether the identity it returns is the caller's own. A request then
    # works on that caller's data, whatever owner it names (request_owner.py).
    identifies_callers = True

    def credential_present(self, headers: Mapping[str, str]) -> bool:
        """Whether the request carries the credential this provider reads."""
        return bool(headers.get("authorization"))

    @abstractmethod
    async def authenticate(self, scope: dict[str, Any]) -> dict[str, Any]:
        """
        Authenticate request context.

        Returns:
            {"user_id": "<id>", "tenant_id": "<id>"}, optionally with "role"
            and "channel". An empty dict, or AuthRefused, refuses the caller.
        """
        ...


class NoneAuth(IAuthProvider):
    """
    Local deployment default auth provider.
    Trusts inbound requests and emits a fixed local identity.
    """

    identifies_callers = False

    async def authenticate(self, scope: dict[str, Any]) -> dict[str, str]:
        _ = scope
        return {"user_id": "local", "tenant_id": "default"}
