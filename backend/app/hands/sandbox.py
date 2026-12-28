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

"""The sandbox the Brain was configured with, and a Session's use of it."""

from __future__ import annotations

import logging
import os
from collections.abc import Sequence
from typing import Any

from app.hands.sandbox_interface import (
    ISandbox,
    ISandboxProvider,
    SandboxMount,
    SandboxSpec,
)

logger = logging.getLogger("hands.sandbox")


def register_providers(registry) -> None:
    def local(**options: Any) -> ISandboxProvider:
        from app.hands.local_sandbox import LocalSandboxProvider

        return LocalSandboxProvider(**options)

    def container(**options: Any) -> ISandboxProvider:
        from app.hands.container_sandbox import ContainerSandboxProvider

        return ContainerSandboxProvider.from_settings(
            registry.settings("sandbox"), **options
        )

    registry.register("sandbox", "local", local)
    registry.register("sandbox", "container", container)


def get_sandbox_provider() -> ISandboxProvider:
    """The provider ``EIGENT_SANDBOX_PROVIDER`` selects; ``local`` if unset."""

    from app.provider_registry import SANDBOX, get_provider_registry

    return get_provider_registry().get(SANDBOX)


def acquire_session_sandbox(
    session_id: str,
    *,
    folders: Sequence[str],
    tenant_id: str = "default",
) -> ISandbox | None:
    """The Session's sandbox, seeing ``folders``; the first is its cwd.

    Returns None when tools run as the Brain's own process, so a caller
    changes nothing in that case. Otherwise the caller ends its use with
    ``close()``. A sandbox that cannot be created raises: tools never fall
    back to the Brain's own process.
    """

    provider = get_sandbox_provider()
    if provider.in_process:
        return None
    visible = [folder for folder in folders if folder]
    for folder in visible:
        # A sandbox cannot show a folder that does not exist yet.
        os.makedirs(folder, exist_ok=True)
    return provider.create(
        SandboxSpec(
            session_id=session_id,
            tenant_id=tenant_id,
            mounts=tuple(SandboxMount(source=folder) for folder in visible),
            working_directory=visible[0] if visible else None,
        )
    )


def shutdown_sandboxes() -> None:
    """Destroy every sandbox when the Brain stops."""

    try:
        get_sandbox_provider().destroy_all()
    except Exception:
        logger.warning("Could not destroy the sandboxes", exc_info=True)
