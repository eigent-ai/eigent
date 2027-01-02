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

"""The ``container`` sandbox provider: one container for each Session.

The container is started through a container command line (``docker`` by
default) and sees only the folders it is given, each at the same path as on
the Brain's machine unless a target is named. Commands run in it with
``exec``.

It limits which folders a command can see. It is not a security boundary:
it sets no resource limits, and its only network rule is on or off.
"""

from __future__ import annotations

import hashlib
import logging
import os
import posixpath
import re
import shlex
import subprocess
import threading
import time
import uuid
from abc import ABC, abstractmethod
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from app.file_access.interface import IFileAccess
from app.hands.sandbox_interface import (
    NETWORK_DEFAULT,
    NETWORK_NONE,
    NETWORK_RULES,
    ISandbox,
    ISandboxProvider,
    SandboxCommandResult,
    SandboxError,
    SandboxPathError,
    SandboxSpec,
)

logger = logging.getLogger("hands.sandbox.container")

IMAGE_SETTING = "EIGENT_SANDBOX_CONTAINER_IMAGE"
RUNTIME_SETTING = "EIGENT_SANDBOX_CONTAINER_RUNTIME"
SHELL_SETTING = "EIGENT_SANDBOX_CONTAINER_SHELL"
NETWORK_SETTING = "EIGENT_SANDBOX_CONTAINER_NETWORK"
IDLE_SETTING = "EIGENT_SANDBOX_CONTAINER_IDLE_SECONDS"

COMMAND_TAG_VARIABLE = "EIGENT_SANDBOX_COMMAND"

_DEFAULT_IDLE_SECONDS = 900.0
_START_TIMEOUT_SECONDS = 300.0
_CONTROL_TIMEOUT_SECONDS = 30.0
_RUN_TIMEOUT_SECONDS = 120.0

_ENVIRONMENT_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")
_TAG = re.compile(r"[A-Za-z0-9_.-]{1,64}")

# Ends every process that inherited the tag, with tools any image has.
_STOP_SCRIPT = (
    "for d in /proc/[0-9]*; do "
    'if { tr "\\0" "\\n" < "$d/environ"; } 2>/dev/null '
    '| grep -qx "$1"; then kill -KILL "${d#/proc/}" 2>/dev/null; fi; '
    "done; exit 0"
)


@dataclass(frozen=True, slots=True)
class ContainerRunResult:
    returncode: int
    stdout: bytes = b""
    stderr: bytes = b""


class ContainerRunner(ABC):
    """Runs the container command line. Tests replace it with a fake."""

    binary: str = "docker"

    @abstractmethod
    def run(
        self,
        argv: Sequence[str],
        *,
        timeout: float,
        stdin: bytes | None = None,
    ) -> ContainerRunResult:
        """Run ``<binary> <argv...>`` to its end."""


class CliContainerRunner(ContainerRunner):
    def __init__(self, binary: str = "docker") -> None:
        self.binary = binary

    def run(
        self,
        argv: Sequence[str],
        *,
        timeout: float,
        stdin: bytes | None = None,
    ) -> ContainerRunResult:
        try:
            completed = subprocess.run(
                [self.binary, *argv],
                input=stdin,
                capture_output=True,
                timeout=timeout,
                env=dict(os.environ),
                check=False,
            )
        except FileNotFoundError as error:
            raise SandboxError(
                f"The container command {self.binary!r} was not found"
            ) from error
        except subprocess.TimeoutExpired as error:
            raise SandboxError(
                f"{self.binary} {argv[0] if argv else ''} did not finish "
                f"within {timeout:g} seconds"
            ) from error
        return ContainerRunResult(
            returncode=completed.returncode,
            stdout=completed.stdout,
            stderr=completed.stderr,
        )


@dataclass(frozen=True, slots=True)
class _Mount:
    source: str
    target: str
    read_only: bool


def _error_text(result: ContainerRunResult) -> str:
    text = (result.stderr or result.stdout).decode("utf-8", errors="replace")
    return text.strip()[-500:] or f"exit code {result.returncode}"


class ContainerSandbox(ISandbox):
    def __init__(
        self,
        provider: ContainerSandboxProvider,
        spec: SandboxSpec,
        *,
        container: str,
        mounts: tuple[_Mount, ...],
        working_directory: str | None,
        network: str,
    ) -> None:
        self._provider = provider
        self._spec = spec
        self.container = container
        self.mounts = mounts
        self.working_directory = working_directory
        self.network = network
        self.users = 0
        self.idle_since = 0.0

    @property
    def spec(self) -> SandboxSpec:
        return self._spec

    @property
    def in_process(self) -> bool:
        return False

    def to_sandbox_path(self, path: str) -> str:
        normalized = posixpath.normpath(path)
        best: _Mount | None = None
        for mount in self.mounts:
            inside = normalized == mount.source or normalized.startswith(
                mount.source.rstrip("/") + "/"
            )
            if inside and (
                best is None or len(mount.source) > len(best.source)
            ):
                best = mount
        if best is None:
            raise SandboxPathError(
                f"{path} is not in a folder this sandbox was given"
            )
        rest = normalized[len(best.source.rstrip("/")) :].lstrip("/")
        return posixpath.join(best.target, rest) if rest else best.target

    def _exec_options(
        self,
        cwd: str | None,
        env: Mapping[str, str] | None,
        tag: str | None,
    ) -> list[str]:
        options: list[str] = []
        directory = (
            self.to_sandbox_path(cwd)
            if cwd is not None
            else self.working_directory
        )
        if directory:
            options += ["-w", directory]
        environment = dict(env or {})
        if tag is not None:
            if not _TAG.fullmatch(tag):
                raise SandboxError(f"Invalid command tag {tag!r}")
            environment[COMMAND_TAG_VARIABLE] = tag
        for key, value in environment.items():
            if not _ENVIRONMENT_NAME.fullmatch(key):
                raise SandboxError(f"Invalid environment name {key!r}")
            options += ["-e", f"{key}={value}"]
        return options

    def shell_command(
        self,
        command: str,
        *,
        cwd: str,
        env: Mapping[str, str] | None = None,
        tag: str | None = None,
    ) -> str:
        return shlex.join(
            [
                self._provider.runner.binary,
                "exec",
                "-i",
                *self._exec_options(cwd, env, tag),
                self.container,
                self._provider.shell,
                "-c",
                command,
            ]
        )

    def stop_commands(self, tag: str) -> None:
        if not _TAG.fullmatch(tag):
            raise SandboxError(f"Invalid command tag {tag!r}")
        result = self._provider.runner.run(
            [
                "exec",
                self.container,
                "sh",
                "-c",
                _STOP_SCRIPT,
                "sh",
                f"{COMMAND_TAG_VARIABLE}={tag}",
            ],
            timeout=_CONTROL_TIMEOUT_SECONDS,
        )
        if result.returncode != 0:
            raise SandboxError(
                "Could not stop the command in the sandbox: "
                + _error_text(result)
            )

    def run(
        self,
        command: str,
        *,
        cwd: str | None = None,
        env: Mapping[str, str] | None = None,
        timeout: float | None = None,
    ) -> SandboxCommandResult:
        tag = uuid.uuid4().hex
        argv = [
            "exec",
            *self._exec_options(cwd, env, tag),
            self.container,
            self._provider.shell,
            "-c",
            command,
        ]
        try:
            result = self._provider.runner.run(
                argv, timeout=timeout or _RUN_TIMEOUT_SECONDS
            )
        except SandboxError:
            # The command line gave up; what it started may still be running.
            try:
                self.stop_commands(tag)
            except SandboxError:
                logger.warning(
                    "Could not stop a timed-out sandbox command",
                    extra={"container": self.container},
                )
            raise
        return SandboxCommandResult(
            exit_code=result.returncode,
            output=(result.stdout + result.stderr).decode(
                "utf-8", errors="replace"
            ),
        )

    def file_access(self) -> IFileAccess:
        return ContainerFileAccess(self)

    def describe(self) -> dict[str, Any]:
        return {
            "endpoint": f"container://{self.container}",
            "provider": ContainerSandboxProvider.name,
            "session_id": self._spec.session_id,
            "in_process": False,
            "container": self.container,
            "image": self._provider.image,
            "network": self.network,
            "working_directory": self.working_directory,
            "mounts": [
                {
                    "source": mount.source,
                    "target": mount.target,
                    "read_only": mount.read_only,
                }
                for mount in self.mounts
            ],
        }

    def close(self) -> None:
        self._provider.release_use(self)


class ContainerFileAccess(IFileAccess):
    """File actions that run inside the container, on its own paths."""

    def __init__(self, sandbox: ContainerSandbox) -> None:
        self._sandbox = sandbox

    def _exec(
        self, argv: Sequence[str], *, stdin: bytes | None = None
    ) -> ContainerRunResult:
        options = ["-i"] if stdin is not None else []
        return self._sandbox._provider.runner.run(
            ["exec", *options, self._sandbox.container, *argv],
            timeout=_RUN_TIMEOUT_SECONDS,
            stdin=stdin,
        )

    def read_file_binary(self, path: str) -> bytes:
        result = self._exec(["cat", "--", path])
        if result.returncode != 0:
            raise FileNotFoundError(f"{path}: {_error_text(result)}")
        return result.stdout

    def read_file(self, path: str) -> str:
        return self.read_file_binary(path).decode("utf-8")

    def write_file(self, path: str, content: str | bytes) -> None:
        data = content.encode("utf-8") if isinstance(content, str) else content
        result = self._exec(
            [
                "sh",
                "-c",
                'mkdir -p -- "$(dirname -- "$1")" && cat > "$1"',
                "sh",
                path,
            ],
            stdin=data,
        )
        if result.returncode != 0:
            raise OSError(f"Cannot write {path}: {_error_text(result)}")

    def exists(self, path: str) -> bool:
        return self._exec(["test", "-e", path]).returncode == 0

    def list_dir(self, path: str) -> list[str]:
        result = self._exec(["ls", "-1A", "--", path])
        if result.returncode != 0:
            raise FileNotFoundError(f"{path}: {_error_text(result)}")
        return [
            line
            for line in result.stdout.decode(
                "utf-8", errors="replace"
            ).splitlines()
            if line
        ]

    def get_working_directory(self, session_id: str) -> str:
        return self._sandbox.working_directory or "/"

    def resolve_path(self, path_or_id: str, session_id: str) -> str:
        if path_or_id.startswith("upload://"):
            file_id = posixpath.basename(path_or_id.removeprefix("upload://"))
            return posixpath.join(
                self.get_working_directory(session_id), "uploads", file_id
            )
        return path_or_id


class ContainerSandboxProvider(ISandboxProvider):
    name = "container"

    def __init__(
        self,
        *,
        image: str,
        runner: ContainerRunner | None = None,
        runtime: str = "docker",
        shell: str = "sh",
        network: str = NETWORK_DEFAULT,
        idle_seconds: float = _DEFAULT_IDLE_SECONDS,
        host_os: str = os.name,
        folder_exists: Callable[[str], bool] = os.path.isdir,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        if host_os == "nt":
            raise SandboxError(
                "The container sandbox needs a Linux or macOS machine: it "
                "shows each folder at the same path inside the container"
            )
        if not image.strip():
            raise SandboxError(
                f"The container sandbox needs an image: set {IMAGE_SETTING}"
            )
        if network not in NETWORK_RULES:
            raise SandboxError(
                f"{NETWORK_SETTING} must be one of "
                f"{', '.join(NETWORK_RULES)}, got {network!r}"
            )
        if idle_seconds < 0:
            raise SandboxError(f"{IDLE_SETTING} must not be negative")
        self.image = image.strip()
        self.runner = runner or CliContainerRunner(runtime.strip() or "docker")
        self.shell = shell.strip() or "sh"
        self.network = network
        self._idle_seconds = idle_seconds
        self._folder_exists = folder_exists
        self._clock = clock
        self._lock = threading.RLock()
        self._sandboxes: dict[str, list[ContainerSandbox]] = {}

    @classmethod
    def from_settings(
        cls, settings: Mapping[str, str], **options: Any
    ) -> ContainerSandboxProvider:
        raw_idle = settings.get(IDLE_SETTING, "").strip()
        try:
            idle_seconds = (
                float(raw_idle) if raw_idle else _DEFAULT_IDLE_SECONDS
            )
        except ValueError as error:
            raise SandboxError(
                f"{IDLE_SETTING} must be a number of seconds, got {raw_idle!r}"
            ) from error
        values: dict[str, Any] = {
            "image": settings.get(IMAGE_SETTING, ""),
            "runtime": settings.get(RUNTIME_SETTING, "") or "docker",
            "shell": settings.get(SHELL_SETTING, "") or "sh",
            "network": (
                settings.get(NETWORK_SETTING, "").strip().lower()
                or NETWORK_DEFAULT
            ),
            "idle_seconds": idle_seconds,
        }
        values.update(options)
        return cls(**values)

    @property
    def in_process(self) -> bool:
        return False

    # -- create -----------------------------------------------------------

    def create(self, spec: SandboxSpec) -> ISandbox:
        if not spec.session_id:
            raise SandboxError("A sandbox belongs to a Session")
        if spec.network not in NETWORK_RULES:
            raise SandboxError(f"Unknown network rule {spec.network!r}")
        network = (
            self.network if spec.network == NETWORK_DEFAULT else spec.network
        )
        mounts = self._mounts(spec)
        with self._lock:
            self._remove_idle()
            for sandbox in list(self._sandboxes.get(spec.session_id, ())):
                if sandbox.network != network or not set(mounts) <= set(
                    sandbox.mounts
                ):
                    continue
                if self._is_running(sandbox):
                    sandbox.users += 1
                    return sandbox
                # Stopped behind our back: forget it and start a new one.
                self._forget(sandbox)
            sandbox = self._start(spec, mounts, network)
            sandbox.users = 1
            self._sandboxes.setdefault(spec.session_id, []).append(sandbox)
            return sandbox

    def _mounts(self, spec: SandboxSpec) -> tuple[_Mount, ...]:
        mounts: dict[str, _Mount] = {}
        for mount in spec.mounts:
            source = mount.source
            target = mount.target or source
            for label, value in (("folder", source), ("target", target)):
                if not posixpath.isabs(value):
                    raise SandboxPathError(
                        f"The sandbox {label} {value!r} is not an absolute path"
                    )
                if "," in value or '"' in value:
                    raise SandboxPathError(
                        f"The sandbox {label} {value!r} holds a character "
                        "the container mount syntax cannot carry"
                    )
            source = posixpath.normpath(source)
            target = posixpath.normpath(target)
            if not self._folder_exists(source):
                raise SandboxPathError(f"{source} is not an existing folder")
            normalized = _Mount(source, target, bool(mount.read_only))
            existing = mounts.get(target)
            if existing is not None and existing != normalized:
                raise SandboxPathError(
                    f"Two different folders were given for {target}"
                )
            mounts[target] = normalized
        return tuple(mounts[target] for target in sorted(mounts))

    def _start(
        self, spec: SandboxSpec, mounts: tuple[_Mount, ...], network: str
    ) -> ContainerSandbox:
        session = hashlib.sha256(
            f"{spec.tenant_id}\0{spec.session_id}".encode()
        ).hexdigest()[:12]
        shape = hashlib.sha256(repr((mounts, network)).encode()).hexdigest()[
            :8
        ]
        container = f"eigent-sandbox-{session}-{shape}"
        sandbox = ContainerSandbox(
            self,
            spec,
            container=container,
            mounts=mounts,
            working_directory=None,
            network=network,
        )
        if spec.working_directory:
            sandbox.working_directory = sandbox.to_sandbox_path(
                spec.working_directory
            )
        # A container a stopped Brain left behind has the same name.
        self._remove(container)
        argv = [
            "run",
            "--detach",
            "--init",
            "--name",
            container,
            "--label",
            "eigent.sandbox=1",
            "--label",
            f"eigent.sandbox.session={session}",
        ]
        if network == NETWORK_NONE:
            argv += ["--network", "none"]
        for mount in mounts:
            argv += [
                "--mount",
                f"type=bind,source={mount.source},target={mount.target}"
                + (",readonly" if mount.read_only else ""),
            ]
        if sandbox.working_directory:
            argv += ["--workdir", sandbox.working_directory]
        argv += [self.image, "tail", "-f", "/dev/null"]
        try:
            result = self.runner.run(argv, timeout=_START_TIMEOUT_SECONDS)
        except SandboxError:
            self._remove(container)
            raise
        if result.returncode != 0:
            self._remove(container)
            raise SandboxError(
                "Could not start the sandbox container: " + _error_text(result)
            )
        logger.info(
            "Sandbox container started",
            extra={"container": container, "folders": len(mounts)},
        )
        return sandbox

    def _is_running(self, sandbox: ContainerSandbox) -> bool:
        try:
            result = self.runner.run(
                [
                    "inspect",
                    "--format",
                    "{{.State.Running}}",
                    sandbox.container,
                ],
                timeout=_CONTROL_TIMEOUT_SECONDS,
            )
        except SandboxError:
            return False
        return result.returncode == 0 and result.stdout.strip() == b"true"

    # -- destroy ----------------------------------------------------------

    def _remove(self, container: str) -> None:
        try:
            self.runner.run(
                ["rm", "--force", container], timeout=_CONTROL_TIMEOUT_SECONDS
            )
        except SandboxError as error:
            logger.warning(
                "Could not remove a sandbox container: %s",
                error,
                extra={"container": container},
            )

    def _forget(self, sandbox: ContainerSandbox) -> None:
        remaining = [
            other
            for other in self._sandboxes.get(sandbox.spec.session_id, ())
            if other is not sandbox
        ]
        if remaining:
            self._sandboxes[sandbox.spec.session_id] = remaining
        else:
            self._sandboxes.pop(sandbox.spec.session_id, None)
        self._remove(sandbox.container)

    def _remove_idle(self) -> None:
        now = self._clock()
        for sandboxes in list(self._sandboxes.values()):
            for sandbox in list(sandboxes):
                if (
                    sandbox.users <= 0
                    and now - sandbox.idle_since >= self._idle_seconds
                ):
                    self._forget(sandbox)

    def release_use(self, sandbox: ContainerSandbox) -> None:
        """One user of the sandbox is done; remove it once it has been idle."""

        with self._lock:
            if sandbox.users > 0:
                sandbox.users -= 1
            if sandbox.users == 0:
                sandbox.idle_since = self._clock()
            self._remove_idle()

    def destroy(self, session_id: str) -> None:
        with self._lock:
            for sandbox in self._sandboxes.pop(session_id, ()):
                self._remove(sandbox.container)

    def destroy_all(self) -> None:
        with self._lock:
            for session_id in list(self._sandboxes):
                self.destroy(session_id)

    def status(self) -> dict[str, Any]:
        report: dict[str, Any] = {
            "provider": self.name,
            "in_process": False,
            "runtime": self.runner.binary,
            "image": self.image,
        }
        with self._lock:
            report["sandboxes"] = sum(
                len(sandboxes) for sandboxes in self._sandboxes.values()
            )
        try:
            result = self.runner.run(
                ["version", "--format", "{{.Server.Version}}"],
                timeout=_CONTROL_TIMEOUT_SECONDS,
            )
        except SandboxError as error:
            report.update(status="unavailable", error=str(error))
            return report
        if result.returncode != 0:
            report.update(status="unavailable", error=_error_text(result))
        else:
            report.update(
                status="ok",
                version=result.stdout.decode("utf-8", "replace").strip(),
            )
        return report
