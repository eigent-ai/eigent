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

"""Where a Session's tools run.

A sandbox provider is a Hands cluster whose resource is a sandbox: it creates
one for a Session with the folders the Session may see and a network rule,
runs commands and file actions in it, and destroys it.

A sandbox limits which folders a command can see. It is not a security
boundary: it sets no resource limits and does not filter the network beyond
the rule it is given.
"""

from __future__ import annotations

import asyncio
from abc import ABC, abstractmethod
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from app.file_access.interface import IFileAccess
from app.hands.cluster_interface import IHandsCluster

SANDBOX_RESOURCE = "sandbox"

NETWORK_DEFAULT = "default"
"""The provider's own default; for the built-in providers, network allowed."""
NETWORK_NONE = "none"
"""No network inside the sandbox."""
NETWORK_RULES = (NETWORK_DEFAULT, NETWORK_NONE)


class SandboxError(RuntimeError):
    """A sandbox could not be created, used or destroyed."""


class SandboxPathError(SandboxError):
    """A folder is not visible inside the sandbox."""


@dataclass(frozen=True, slots=True)
class SandboxMount:
    """A folder on the Brain's machine that the sandbox may see."""

    source: str
    target: str | None = None
    """Path inside the sandbox. None keeps the same path as ``source``."""
    read_only: bool = False


@dataclass(frozen=True, slots=True)
class SandboxSpec:
    session_id: str
    tenant_id: str = "default"
    mounts: tuple[SandboxMount, ...] = ()
    working_directory: str | None = None
    """A folder on the Brain's machine, inside one of the mounts."""
    network: str = NETWORK_DEFAULT


@dataclass(frozen=True, slots=True)
class SandboxCommandResult:
    exit_code: int
    output: str


class ISandbox(ABC):
    """One Session's sandbox."""

    @property
    @abstractmethod
    def spec(self) -> SandboxSpec: ...

    @property
    @abstractmethod
    def in_process(self) -> bool:
        """True when commands run as the Brain's own process does."""

    @abstractmethod
    def to_sandbox_path(self, path: str) -> str:
        """Map a folder on the Brain's machine to its path in the sandbox."""

    @abstractmethod
    def shell_command(
        self,
        command: str,
        *,
        cwd: str,
        env: Mapping[str, str] | None = None,
        tag: str | None = None,
    ) -> str:
        """The command line, for the Brain's machine, that runs ``command``
        inside the sandbox. ``cwd`` is a folder on the Brain's machine.
        ``tag`` names the command so that ``stop_commands`` can end it."""

    @abstractmethod
    def stop_commands(self, tag: str) -> None:
        """End what a tagged ``shell_command`` started inside the sandbox."""

    @abstractmethod
    def run(
        self,
        command: str,
        *,
        cwd: str | None = None,
        env: Mapping[str, str] | None = None,
        timeout: float | None = None,
    ) -> SandboxCommandResult:
        """Run a command to its end and return its output."""

    @abstractmethod
    def file_access(self) -> IFileAccess:
        """File actions on paths as the sandbox sees them."""

    @abstractmethod
    def describe(self) -> dict[str, Any]:
        """Serializable facts about the sandbox, with an ``endpoint``."""

    @abstractmethod
    def close(self) -> None:
        """Say one user is done. The provider decides when to destroy."""


class ISandboxProvider(IHandsCluster):
    """Creates and destroys the sandboxes of Sessions.

    The blocking methods are the contract; the ``IHandsCluster`` methods are
    the same actions for callers that hold a cluster.
    """

    name: str = ""

    @property
    @abstractmethod
    def in_process(self) -> bool:
        """True when its sandboxes run tools as the Brain's own process."""

    @abstractmethod
    def create(self, spec: SandboxSpec) -> ISandbox:
        """Return a sandbox for the Session that sees the spec's folders.

        A Session's existing sandbox is returned again when it already sees
        them. Every call is one use; end it with ``ISandbox.close``.
        """

    @abstractmethod
    def destroy(self, session_id: str) -> None:
        """Destroy every sandbox of the Session."""

    @abstractmethod
    def destroy_all(self) -> None:
        """Destroy every sandbox this provider created."""

    @abstractmethod
    def status(self) -> dict[str, Any]:
        """Whether the provider can create sandboxes, and how many exist."""

    async def acquire(
        self,
        resource_type: str,
        session_id: str,
        tenant_id: str = "default",
        **kwargs: Any,
    ) -> dict[str, Any]:
        if resource_type != SANDBOX_RESOURCE:
            raise ValueError(
                f"A sandbox provider has no {resource_type!r} resource"
            )
        spec = SandboxSpec(
            session_id=session_id,
            tenant_id=tenant_id,
            mounts=_mounts(kwargs.get("mounts") or ()),
            working_directory=kwargs.get("working_directory"),
            network=kwargs.get("network") or NETWORK_DEFAULT,
        )
        sandbox = await asyncio.to_thread(self.create, spec)
        return sandbox.describe()

    async def release(self, session_id: str) -> None:
        await asyncio.to_thread(self.destroy, session_id)

    async def health(self) -> dict[str, Any]:
        return await asyncio.to_thread(self.status)


def _mounts(raw: Sequence[Any]) -> tuple[SandboxMount, ...]:
    mounts: list[SandboxMount] = []
    for item in raw:
        if isinstance(item, SandboxMount):
            mounts.append(item)
        elif isinstance(item, str):
            mounts.append(SandboxMount(source=item))
        elif isinstance(item, Mapping):
            mounts.append(
                SandboxMount(
                    source=str(item["source"]),
                    target=item.get("target"),
                    read_only=bool(item.get("read_only", False)),
                )
            )
        else:
            raise ValueError(f"Not a sandbox mount: {item!r}")
    return tuple(mounts)
