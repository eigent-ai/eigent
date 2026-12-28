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

from importlib import import_module

from app.auth.interface import IAuthProvider

BRAIN_AUTH_PROVIDER_ENV = "EIGENT_BRAIN_AUTH_PROVIDER"

# Name -> "module:factory". The factory takes no arguments and reads its own
# settings.
_BUILT_IN = {"signed_token": "app.auth.signed_token:create_provider"}
_DEFAULT = {"", "none"}


def create_auth_provider(name: str) -> IAuthProvider | None:
    """Build the provider that ``name`` selects, or None for the default.

    ``name`` is a built-in name, or ``package.module:factory`` for a provider
    of your own.
    """

    name = name.strip()
    if name.lower() in _DEFAULT:
        return None
    module_name, _, factory_name = _BUILT_IN.get(name, name).partition(":")
    if not module_name or not factory_name:
        known = ", ".join(sorted(_BUILT_IN))
        raise ValueError(
            f"{BRAIN_AUTH_PROVIDER_ENV}={name!r} is not a known provider "
            f"({known}) or a module:factory path."
        )
    provider = getattr(import_module(module_name), factory_name)()
    if not isinstance(provider, IAuthProvider):
        raise TypeError(
            f"{BRAIN_AUTH_PROVIDER_ENV}={name!r} did not build an auth "
            "provider."
        )
    return provider
