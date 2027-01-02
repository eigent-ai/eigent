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
"""Which auth provider a standalone Brain uses, chosen by one setting."""

from __future__ import annotations

from typing import Any

from app.auth.interface import IAuthProvider, NoneAuth
from app.provider_registry import AUTH, get_provider_registry

BRAIN_AUTH_PROVIDER_ENV = AUTH.setting
NO_AUTH_PROVIDER = "none"


def register_providers(registry) -> None:
    def signed_token(**options: Any) -> IAuthProvider:
        from app.auth.signed_token import create_provider

        return create_provider(**options)

    registry.register("auth", NO_AUTH_PROVIDER, NoneAuth)
    registry.register("auth", "signed_token", signed_token)


def create_auth_provider() -> IAuthProvider | None:
    """Build the provider that the setting selects, or None for the default."""

    registry = get_provider_registry()
    name = registry.selected(AUTH)
    if name == NO_AUTH_PROVIDER:
        return None
    return registry.create(AUTH, name)
