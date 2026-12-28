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

"""The ``local`` sandbox provider: tools run as the Brain's own process.

This is how the Brain has always run tools, and it is the default. Nothing is
isolated: a command sees whatever the Brain's own user can see.
"""

from __future__ import annotations

import os
import subprocess
import threading
from collections.abc import Mapping
from typing import Any

from app.file_access.interface import IFileAccess
from app.hands.sandbox_interface import (
    NETWORK_DEFAULT,
    ISandbox,
    ISandboxProvider,
    SandboxCommandResult,
    SandboxError,
    SandboxSpec,
)

# What a command needs to start at all. Nothing else of the Brain's own
# environment is handed to a command that ``run`` starts.
_BASE_ENVIRONMENT_KEYS = (
    "COMSPEC",
    "HOME",
    "LANG",
    "PATH",
    "PATHEXT",
    "SYSTEMDRIVE",
    "SYSTEMROOT",
    "TEMP",
    "TMP",
    "TMPDIR",
    "USERPROFILE",
)


class LocalSandbox(ISandbox):
    def __init__(self, spec: SandboxSpec) -> None:
        self._spec = spec

    @property
    def spec(self) -> SandboxSpec:
        return self._spec

    @property
    def in_process(self) -> bool:
        return True

    def to_sandbox_path(self, path: str) -> str:
        return path

    def shell_command(
        self,
        command: str,
        *,
        cwd: str,
        env: Mapping[str, str] | None = None,
        tag: str | None = None,
    ) -> str:
        return command

    def stop_commands(self, tag: str) -> None:
        return None

    def run(
        self,
        command: str,
        *,
        cwd: str | None = None,
        env: Mapping[str, str] | None = None,
        timeout: float | None = None,
    ) -> SandboxCommandResult:
        environment = {
            key: os.environ[key]
            for key in _BASE_ENVIRONMENT_KEYS
            if key in os.environ
        }
        environment.update(env or {})
        argv = (
            [os.environ.get("COMSPEC") or "cmd.exe", "/d", "/s", "/c", command]
            if os.name == "nt"
            else ["/bin/sh", "-c", command]
        )
        try:
            completed = subprocess.run(
                argv,
                cwd=cwd or self._spec.working_directory,
                env=environment,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                timeout=timeout,
                check=False,
            )
        except subprocess.TimeoutExpired as error:
            raise SandboxError(
                f"The command did not finish within {timeout} seconds"
            ) from error
        return SandboxCommandResult(
            exit_code=completed.returncode,
            output=completed.stdout.decode("utf-8", errors="replace"),
        )

    def file_access(self) -> IFileAccess:
        from app.file_access.local_file_access import LocalFileAccess

        return LocalFileAccess()

    def describe(self) -> dict[str, Any]:
        return {
            "endpoint": "local://brain",
            "provider": LocalSandboxProvider.name,
            "session_id": self._spec.session_id,
            "in_process": True,
            "working_directory": self._spec.working_directory,
        }

    def close(self) -> None:
        return None


class LocalSandboxProvider(ISandboxProvider):
    name = "local"

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._sandboxes: dict[str, LocalSandbox] = {}

    @property
    def in_process(self) -> bool:
        return True

    def create(self, spec: SandboxSpec) -> ISandbox:
        if spec.network != NETWORK_DEFAULT:
            raise SandboxError(
                "The local sandbox runs tools as the Brain's own process "
                f"and cannot apply the network rule {spec.network!r}"
            )
        sandbox = LocalSandbox(spec)
        with self._lock:
            self._sandboxes[spec.session_id] = sandbox
        return sandbox

    def destroy(self, session_id: str) -> None:
        with self._lock:
            self._sandboxes.pop(session_id, None)

    def destroy_all(self) -> None:
        with self._lock:
            self._sandboxes.clear()

    def status(self) -> dict[str, Any]:
        with self._lock:
            count = len(self._sandboxes)
        return {
            "provider": self.name,
            "status": "ok",
            "in_process": True,
            "sandboxes": count,
        }
