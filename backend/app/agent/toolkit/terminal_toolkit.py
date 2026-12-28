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

import asyncio
import codecs
import contextlib
import contextvars
import functools
import hashlib
import json
import logging
import os
import platform
import re
import shlex
import shutil
import signal
import subprocess
import sys
import threading
import time
import uuid
import weakref
from collections.abc import Callable
from contextlib import AbstractContextManager
from inspect import getdoc
from pathlib import Path
from queue import Full
from typing import Any

from camel.toolkits.function_tool import FunctionTool
from camel.toolkits.terminal_toolkit import (
    TerminalToolkit as BaseTerminalToolkit,
)
from camel.toolkits.terminal_toolkit.terminal_toolkit import _to_plain

from app.agent.toolkit.abstract_toolkit import AbstractToolkit
from app.component.environment import env
from app.hands.sandbox import acquire_session_sandbox
from app.hands.sandbox_interface import (
    ISandbox,
    SandboxError,
    SandboxPathError,
)
from app.permission_policy.protected import is_protected_environment_key
from app.run_journal import (
    OutboxLeaseLostError,
    WorkspaceMutationBlockedError,
)
from app.run_policy import ToolSafetyClass
from app.run_runtime.tool_checkpoint import (
    BackgroundToolResult,
    ToolInvocationNotDispatchedError,
    declare_tool_safety,
    finish_tool_checkpoint,
    get_current_tool_checkpoint,
)
from app.service.task import (
    Action,
    ActionTerminalData,
    Agents,
    get_task_lock_if_exists,
    process_task,
)
from app.service.terminal_processes import terminal_processes
from app.utils.app_version import resolve_app_version
from app.utils.listen.toolkit_listen import (
    _safe_put_queue,
    auto_listen_toolkit,
    listen_toolkit,
)
from app.utils.runtime_storage import runtime_storage
from app.utils.space_overlay_client import run_context_for_task
from app.utils.toolchain_preflight import inspect_toolchain
from app.workspace_git import (
    get_default_workspace_git_lifecycle,
    get_default_workspace_mutation_service,
    workspace_block_hint,
)

logger = logging.getLogger("terminal_toolkit")

# Same string the Electron Host uses for ~/.eigent/venvs/terminal_base-{version}
APP_VERSION = resolve_app_version()


_SECRET_BROKER_ENVIRONMENT_KEY = re.compile(
    r"^EIGENT_[A-Z0-9_]+_SECRET_BROKER_(?:ENDPOINT|CAPABILITY)$"
)

_BUNDLE_RUNTIME_BASE_ENVIRONMENT_KEYS = {
    "APPDATA",
    "COMSPEC",
    "CURL_CA_BUNDLE",
    "HOME",
    "JAVA_HOME",
    "LANG",
    "LOCALAPPDATA",
    "LOGNAME",
    "NODE_EXTRA_CA_CERTS",
    "PATH",
    "PATHEXT",
    "PYTHONIOENCODING",
    "REQUESTS_CA_BUNDLE",
    "SHELL",
    "SSL_CERT_DIR",
    "SSL_CERT_FILE",
    "SYSTEMDRIVE",
    "SYSTEMROOT",
    "TEMP",
    "TERM",
    "TMP",
    "TMPDIR",
    "USER",
    "USERPROFILE",
    "WINDIR",
}

_DEFAULT_SHELL_TIMEOUT_SECONDS = 20.0

# A stopped background command still has to release its broad-write lease and
# finish the workspace Git checkpoint before the Run can be terminalized. A
# five-second budget was too close to normal checkpoint latency on macOS.
_RUN_BACKGROUND_QUIESCE_TIMEOUT_SECONDS = 30.0

_LOCAL_PROCESS_GROUP_BOOTSTRAP = (
    "import os,sys; os.setsid(); "
    'os.execv("/bin/sh", ["/bin/sh", "-c", sys.argv[1]])'
)
# What ``shlex.quote`` returns for text that needs quoting.
_SHELL_QUOTED_WORD = r"""'[^']*'(?:"'"'[^']*')*"""
_COMMAND_ECHO_PATTERN = re.compile(
    r"(?:--- Starting non-blocking session at [^\n]* ---\n)?> "
)
# CAMEL activates the Task's venv in front of every local command, so the
# launcher follows `. "<venv>/bin/activate" && ` in the echo.
_VENV_ACTIVATION_PREFIX = r'\. (?:"[^"\n]*"|' + _SHELL_QUOTED_WORD + r") && "
_LOCAL_PROCESS_GROUP_GRACE_SECONDS = 0.35
_WORKSPACE_LEASE_RETRY_INTERVAL_SECONDS = 0.1
_WORKSPACE_LEASE_WAIT_MAX_SECONDS = 5.0


def _remap_workspace_command(
    command: str,
    *,
    visible_root: str,
    mutation_root: str,
) -> str:
    """Map canonical Space paths into the admitted writable checkout.

    Agent prompts can contain the user-visible Space path even when a
    Workforce Agent owns an isolated checkout.  Merely changing cwd does not
    constrain an absolute shell operand, so remap only complete path-prefix
    tokens before dispatch.  The trailing boundary prevents `/space` from
    matching an unrelated `/space-copy` directory.
    """

    source = str(Path(visible_root).expanduser().resolve())
    destination = str(Path(mutation_root).expanduser().resolve())
    if source == destination:
        return command
    boundary = r"(?=$|[\\/\s'\"`;&|()<>])"
    prefix = r"(?<![A-Za-z0-9_./-])"
    return re.sub(
        prefix + re.escape(source) + boundary,
        lambda _match: destination,
        command,
    )


def is_secret_broker_environment_key(name: str) -> bool:
    return bool(_SECRET_BROKER_ENVIRONMENT_KEY.fullmatch(name.strip().upper()))


def is_control_plane_environment_key(name: str) -> bool:
    normalized = name.strip().upper()
    return (
        normalized == "EIGENT_LOCAL_CONTROL_CAPABILITY"
        or is_secret_broker_environment_key(normalized)
        or normalized == "AUTHORIZATION"
        or normalized.endswith("_AUTHORIZATION")
        or normalized == "PROXY_AUTHORIZATION"
    )


def get_terminal_base_venv_path() -> str:
    """Get the path to the terminal base venv created during app installation."""
    return os.path.join(
        os.path.expanduser("~"),
        ".eigent",
        "venvs",
        f"terminal_base-{APP_VERSION}",
    )


# A Task venv reads terminal_base's packages through this .pth file instead of
# holding its own copy of them.
_BASE_PACKAGES_PTH = "_eigent_terminal_base.pth"


def _venv_site_packages(venv: str, *, windows: bool) -> str | None:
    """Return a venv's existing site-packages directory, if it has one."""

    if windows:
        candidate = os.path.join(venv, "Lib", "site-packages")
        return candidate if os.path.isdir(candidate) else None
    lib = os.path.join(venv, "lib")
    try:
        names = sorted(
            name for name in os.listdir(lib) if name.startswith("python")
        )
    except OSError:
        return None
    for name in names:
        candidate = os.path.join(lib, name, "site-packages")
        if os.path.isdir(candidate):
            return candidate
    return None


def _base_packages_pth(base_site_packages: str) -> str:
    """Build the .pth line that appends the shared packages to ``sys.path``.

    ``site.addsitedir`` also processes the base's own .pth files, so the
    Task venv sees the same packages the base venv sees. The path is written
    with ``ascii()`` so the file stays ASCII: Python before 3.13 reads .pth
    files in the locale encoding, and a Windows user folder can hold
    characters a UTF-8 file would garble there.
    """

    return (
        "# Eigent: shared terminal_base packages. Installs go to this venv.\n"
        f"import site; site.addsitedir({ascii(base_site_packages)})\n"
    )


def _write_base_packages_link(
    target_site_packages: str, base_site_packages: str
) -> None:
    with open(
        os.path.join(target_site_packages, _BASE_PACKAGES_PTH),
        "w",
        encoding="ascii",
    ) as f:
        f.write(_base_packages_pth(base_site_packages))


# The line of each activation script that names its venv, and what a Task venv
# puts there. activate.bat looks up its own folder, so the path needs no
# quoting for a batch file; plain sh cannot do that. activate.ps1 already looks
# up its own folder, and deactivate.bat names no venv.
_VENV_NAME_LINES = {
    "activate": (r"^VIRTUAL_ENV=.*$", "VIRTUAL_ENV={venv}"),
    "activate.csh": (r"^setenv VIRTUAL_ENV .*$", "setenv VIRTUAL_ENV {venv}"),
    "activate.fish": (
        r"^set -gx VIRTUAL_ENV .*$",
        "set -gx VIRTUAL_ENV {venv}",
    ),
    "activate.bat": (
        r'^.*set "VIRTUAL_ENV=.*$',
        '@for %%i in ("%~dp0..") do @set "VIRTUAL_ENV=%%~fi"',
    ),
}


def _write_if_changed(path: str, content: str) -> None:
    """Replace a script as a whole: a shell may be reading a kept one."""

    try:
        with open(path, encoding="utf-8") as f:
            if f.read() == content:
                return
    except (FileNotFoundError, UnicodeError):
        pass
    staged = f"{path}.{uuid.uuid4().hex}"
    try:
        with open(staged, "w", encoding="utf-8") as f:
            f.write(content)
        os.replace(staged, path)
    except OSError:
        with contextlib.suppress(OSError):
            os.unlink(staged)
        raise


def _write_activation_scripts(
    source_venv: str, target_venv: str, *, windows: bool
) -> None:
    """Copy the base's activation scripts and make them name the Task venv.

    The terminal_base in a release was made on a build machine, and its scripts
    still name the folder it had there. Copied as they are, they put a missing
    folder on PATH, and ``python`` is silently the computer's own Python. So
    the line is replaced whatever it holds, and a script without it is an
    error.
    """

    bin_dir = "Scripts" if windows else "bin"
    scripts = (
        ("activate.bat", "activate.ps1", "deactivate.bat")
        if windows
        else ("activate", "activate.csh", "activate.fish")
    )
    # sh, csh and fish all read this form, also with a quote in the path.
    quoted_venv = "'" + target_venv.replace("'", "'\\''") + "'"
    for script in scripts:
        source = os.path.join(source_venv, bin_dir, script)
        if not os.path.exists(source):
            continue
        with open(source, encoding="utf-8") as f:
            content = f.read()
        if script in _VENV_NAME_LINES:
            pattern, line = _VENV_NAME_LINES[script]
            line = line.replace("{venv}", quoted_venv)
            content, replaced = re.subn(
                pattern,
                lambda _match, line=line: line,
                content,
                count=1,
                flags=re.MULTILINE,
            )
            if not replaced:
                raise RuntimeError(f"{source} does not name its venv")
        _write_if_changed(os.path.join(target_venv, bin_dir, script), content)


def _write_pip_launchers(target_venv: str, *, windows: bool) -> None:
    """Make ``pip`` install for the Task venv's Python.

    pip itself is one of terminal_base's packages. Without these launchers
    ``pip`` would be the computer's own, and ``python`` would not find what it
    installs. A pip that the Task installed itself is left alone.
    """

    for name in ("pip", "pip3"):
        if windows:
            path = os.path.join(target_venv, "Scripts", f"{name}.bat")
            content = '@"%~dp0python.exe" -m pip %*\n'
        else:
            path = os.path.join(target_venv, "bin", name)
            content = (
                '#!/bin/sh\nexec "$(dirname -- "$0")/python" -m pip "$@"\n'
            )
        if os.path.lexists(path):
            continue
        with open(path, "w", encoding="utf-8") as f:
            f.write(content)
        if not windows:
            os.chmod(path, 0o700)


def _read_pyvenv_cfg(venv: str) -> dict[str, str]:
    values: dict[str, str] = {}
    with open(os.path.join(venv, "pyvenv.cfg"), encoding="utf-8") as f:
        for line in f:
            key, separator, value = line.partition("=")
            if separator:
                values[key.strip().lower()] = value.strip()
    return values


def _python_identity(cfg: dict[str, str]) -> tuple[str, str, str | None]:
    """The parts of pyvenv.cfg that decide which interpreter a venv runs.

    Returns the interpreter home, the implementation and the major.minor
    version (None when the file does not name one). Build metadata such as
    ``uv = 0.6.10`` is ignored: it changes with every uv release.
    """

    home = cfg.get("home", "")
    home = os.path.normcase(os.path.normpath(home)) if home else ""
    implementation = cfg.get("implementation", "CPython").lower()
    version = cfg.get("version_info") or cfg.get("version")
    minor = ".".join(version.split(".")[:2]) if version else None
    return home, implementation, minor


# What to do with an existing Task venv before a toolkit uses it.
_VENV_PLAIN = "plain"  # not a layered venv (none yet, or an old full copy)
_VENV_CURRENT = "current"  # layered and runs the base's interpreter
_VENV_REPAIR = "repair"  # same Python release line, interpreter moved/missing
_VENV_REBUILD = "rebuild"  # proven to be for another Python release line
_VENV_UNKNOWN = "unknown"  # could not tell; never delete on a guess


def _layered_venv_state(
    base_venv: str, task_venv: str, task_python: str
) -> str:
    """Decide whether a kept layered Task venv still fits terminal_base.

    An app update replaces terminal_base-{version}. Task installs in a kept
    venv (needed by Resume) survive unless the base moved to another Python
    release line, where packages built for the old one cannot load. A new
    home for the same release line (or a removed old interpreter) is repaired
    in place. An unreadable pyvenv.cfg is not proof of anything.
    """

    site_packages = _venv_site_packages(
        task_venv, windows=platform.system() == "Windows"
    )
    if site_packages is None or not os.path.isfile(
        os.path.join(site_packages, _BASE_PACKAGES_PTH)
    ):
        return _VENV_PLAIN
    try:
        base_home, base_implementation, base_minor = _python_identity(
            _read_pyvenv_cfg(base_venv)
        )
        task_home, task_implementation, task_minor = _python_identity(
            _read_pyvenv_cfg(task_venv)
        )
    except (OSError, UnicodeError):
        return _VENV_UNKNOWN
    if base_minor and task_minor:
        if (base_implementation, base_minor) != (
            task_implementation,
            task_minor,
        ):
            return _VENV_REBUILD
        if base_home == task_home and os.path.exists(task_python):
            return _VENV_CURRENT
        return _VENV_REPAIR
    if base_home == task_home and os.path.exists(task_python):
        return _VENV_CURRENT
    return _VENV_UNKNOWN


def _link_task_interpreter(
    source_venv: str, target_venv: str, *, windows: bool, replace: bool
) -> None:
    """Point a Task venv at the base's interpreter.

    POSIX links ``bin/python`` to ``python3`` in the base's home; Windows
    copies the base's ``python.exe`` launcher, which reads ``home`` from the
    Task venv's own pyvenv.cfg. With ``replace`` an existing link is swapped
    atomically.
    """

    home = _read_pyvenv_cfg(source_venv).get("home")
    if not home:
        raise RuntimeError(
            f"Could not determine Python home from {source_venv}"
        )
    if windows:
        scripts = os.path.join(target_venv, "Scripts")
        os.makedirs(scripts, exist_ok=True)
        for exe in ("python.exe", "pythonw.exe"):
            source = os.path.join(source_venv, "Scripts", exe)
            if os.path.exists(source):
                shutil.copy2(source, os.path.join(scripts, exe))
        return
    bin_dir = os.path.join(target_venv, "bin")
    os.makedirs(bin_dir, exist_ok=True)
    interpreter = os.path.join(home, "python3")
    if not os.path.exists(interpreter):
        interpreter = os.path.join(home, "python")
    link = os.path.join(bin_dir, "python")
    if replace:
        staged = f"{link}.{uuid.uuid4().hex}"
        os.symlink(interpreter, staged)
        os.replace(staged, link)
    else:
        os.symlink(interpreter, link)
    if not os.path.lexists(os.path.join(bin_dir, "python3")):
        os.symlink("python", os.path.join(bin_dir, "python3"))


class _PathLocks:
    """One lock per venv path, dropped once nobody holds or waits for it.

    Toolkits are built in worker threads, so two Agents (or two Sessions with
    no Run, which share ~/.eigent/terminal/<agent>) can set up the same venv
    at once; one must not delete the other's venv. Every Run and Agent has
    its own path, so entries are reclaimed instead of kept for the life of
    the Brain.
    """

    def __init__(self) -> None:
        self._guard = threading.Lock()
        # path -> [lock, holders and waiters]
        self._entries: dict[str, list] = {}

    @contextlib.contextmanager
    def hold(self, path: str):
        key = os.path.normcase(os.path.abspath(path))
        with self._guard:
            entry = self._entries.get(key)
            if entry is None:
                entry = self._entries[key] = [threading.Lock(), 0]
            entry[1] += 1
        try:
            with entry[0]:
                yield
        finally:
            with self._guard:
                entry[1] -= 1
                if entry[1] == 0:
                    del self._entries[key]

    def __len__(self) -> int:
        with self._guard:
            return len(self._entries)


_VENV_SETUP_LOCKS = _PathLocks()


def _plain_output(text: str) -> str:
    """Convert command output to plain text, keeping lines that end in CRLF.

    CAMEL's converter keeps only what follows the last carriage return of a
    line. That is right for a progress bar, but it empties every line that a
    Windows program writes, because those end in CRLF.
    """

    return _to_plain("\n".join(line.rstrip("\r") for line in text.split("\n")))


def _hold_carriage_return(text: str) -> tuple[str, str]:
    """Split output into what can be converted now and what has to wait.

    One read can end between the two characters of a CRLF. Until the next
    read shows what follows, a last line that ends in a carriage return is
    either finished or about to be drawn over.
    """

    if not text.endswith("\r"):
        return text, ""
    start = text.rfind("\n") + 1
    # Earlier redraws of the same line can no longer be shown.
    line = text[start:].rstrip("\r").rsplit("\r", 1)[-1]
    return text[:start], f"{line}\r"


def _shell_command_argv(
    command: str,
    *,
    os_name: str,
    comspec: str | None = None,
) -> list[str]:
    """Build an explicit shell invocation without ``Popen(shell=True)``."""

    if os_name == "nt":
        return [comspec or "cmd.exe", "/d", "/s", "/c", command]
    return ["/bin/sh", "-c", command]


def _isolated_local_command(command: str) -> str:
    """Run a command in a process group owned by its terminal session."""

    return " ".join(
        (
            "exec",
            shlex.quote(sys.executable),
            "-c",
            shlex.quote(_LOCAL_PROCESS_GROUP_BOOTSTRAP),
            shlex.quote(command),
        )
    )


def _original_isolated_local_command(command: str) -> str | None:
    """Return the user command from our exact process-group bootstrap."""

    try:
        argv = shlex.split(command)
    except ValueError:
        return None
    # A background session's history keeps CAMEL's venv activation too.
    if len(argv) > 3 and argv[0] == "." and argv[2] == "&&":
        argv = argv[3:]
    if (
        argv[:4]
        != [
            "exec",
            sys.executable,
            "-c",
            _LOCAL_PROCESS_GROUP_BOOTSTRAP,
        ]
        or len(argv) != 5
    ):
        return None
    return argv[4]


def _restore_isolated_commands_for_log(content: str) -> str:
    """Keep the process bootstrap and local Python path out of durable logs."""

    if _LOCAL_PROCESS_GROUP_BOOTSTRAP not in content:
        return content
    # A quoted command can span lines, so match the whole shell word instead
    # of parsing the echo line by line.
    bootstrap = re.escape(_isolated_local_command("").removesuffix("''"))
    return re.sub(
        rf"^> (?:{_VENV_ACTIVATION_PREFIX})?{bootstrap}"
        rf"(?P<command>{_SHELL_QUOTED_WORD}|[^\s'\"]+)(?=\s|$)",
        lambda match: "> " + shlex.split(match["command"])[0],
        content,
        flags=re.MULTILINE,
    )


@auto_listen_toolkit(BaseTerminalToolkit)
class TerminalToolkit(BaseTerminalToolkit, AbstractToolkit):
    agent_name: str = Agents.developer_agent

    def __init__(
        self,
        api_task_id: str,
        agent_name: str | None = None,
        timeout: float | None = None,
        working_directory: str | None = None,
        use_docker_backend: bool = False,
        docker_container_name: str | None = None,
        session_logs_dir: str | None = None,
        safe_mode: bool = True,
        allowed_commands: list[str] | None = None,
        clone_current_env: bool = True,
        runtime_env_provider: (
            Callable[[], AbstractContextManager[dict[str, str]]] | None
        ) = None,
        register_with_task_lock: bool = True,
        sandbox: ISandbox | None = None,
    ):
        self.api_task_id = api_task_id
        self._sandbox: ISandbox | None = None
        self._sandboxes: list[ISandbox] = []
        self._sandbox_commands: dict[str, str] = {}
        self._runtime_env_provider = runtime_env_provider
        self._runtime_env_overlay: dict[str, str] | None = None
        self._active_runtime_secret_values: tuple[str, ...] = ()
        self._runtime_env_lock = threading.RLock()
        # One Agent can issue multiple shell calls in parallel. Keep each
        # prepare -> execute -> checkpoint interval atomic so the calls do not
        # compete for the same Git ChangeSet (including the shared terminal
        # log file).
        self._terminal_mutation_lock = threading.RLock()
        self._terminal_lifecycle_lock = threading.RLock()
        self._closing = False
        self._quiescing_runs = set()
        self._workspace_checkpoint_failures = {}
        if agent_name is not None:
            self.agent_name = agent_name

        # Get base directory from environment
        base_dir = env(
            "file_save_path", os.path.expanduser("~/.eigent/terminal/")
        )

        if working_directory is None:
            working_directory = base_dir
        # Where this Session's commands run. None keeps them in the Brain's
        # own process. A sandbox that cannot be created raises here: the
        # terminal never falls back to running commands outside it.
        if sandbox is None:
            sandbox = acquire_session_sandbox(
                api_task_id, folders=[os.path.abspath(working_directory)]
            )
        if sandbox is not None and not sandbox.in_process:
            self._sandbox = sandbox
            self._sandboxes.append(sandbox)
        self._agent_venv_dir = os.path.join(base_dir, self.agent_name)
        context = run_context_for_task(api_task_id)
        self._environment_context = context
        self._workspace_run_id = (
            context.run_id if context is not None else None
        )
        if context is not None:
            self._agent_venv_dir = self._run_agent_environment_dir(context)

        if session_logs_dir is None:
            # CAMEL creates and clears its log directory during construction.
            # Toolkit construction must not mutate a checkout another writer
            # owns, or delete another agent's live output log.
            session_logs_dir = str(
                Path.home()
                / ".eigent"
                / "terminal"
                / "session-logs"
                / uuid.uuid4().hex
            )

        logger.debug(
            f"Initializing TerminalToolkit for agent={self.agent_name}",
            extra={
                "api_task_id": api_task_id,
                "working_directory": working_directory,
                "agent_venv_dir": self._agent_venv_dir,
            },
        )

        try:
            super().__init__(
                timeout=timeout,
                working_directory=working_directory,
                use_docker_backend=use_docker_backend,
                docker_container_name=docker_container_name,
                session_logs_dir=session_logs_dir,
                safe_mode=safe_mode,
                allowed_commands=allowed_commands,
                clone_current_env=True,
                install_dependencies=[],
            )
        except BaseException:
            self._close_sandbox()
            raise

        # Auto-register with TaskLock for cleanup when task ends.
        # construct_terminal_toolkit registers on the event loop instead.
        from app.service.task import get_task_lock_if_exists

        task_lock = (
            get_task_lock_if_exists(api_task_id)
            if register_with_task_lock
            else None
        )
        if task_lock:
            task_lock.register_toolkit(self)
            logger.info(
                "TerminalToolkit registered for cleanup",
                extra={
                    "api_task_id": api_task_id,
                    "working_directory": working_directory,
                },
            )

    def _get_env_vars(self) -> dict[str, str]:
        """Build an agent environment without Desktop control credentials."""

        if self._runtime_env_provider is None:
            environment = super()._get_env_vars()
        else:
            if self._runtime_env_overlay is None:
                raise RuntimeError(
                    "Workspace Bundle environment is only available during "
                    "an authorized process spawn"
                )
            environment = {
                key: value
                for key, value in os.environ.items()
                if key.upper() in _BUNDLE_RUNTIME_BASE_ENVIRONMENT_KEYS
                or key.upper().startswith("LC_")
            }
            environment.update(self._runtime_env_vars)
            environment.update(self._runtime_env_overlay)
            environment["PYTHONUNBUFFERED"] = "1"
        for key in tuple(environment):
            if is_control_plane_environment_key(key) or (
                is_protected_environment_key(key)
                and (
                    key.upper().startswith("EIGENT_")
                    or self._runtime_env_provider is None
                    or key not in (self._runtime_env_overlay or {})
                )
            ):
                environment.pop(key, None)
        environment["EIGENT_AGENT_PROCESS"] = "1"
        # RunContext is frozen before a lazy Git checkout is materialized.
        # Process-facing workspace variables must follow the actual cwd so a
        # script cannot escape isolation through a stale visible-Space path.
        environment["CAMEL_WORKDIR"] = str(self.working_dir)
        environment["file_save_path"] = str(self.working_dir)
        context = run_context_for_task(self.api_task_id)
        if context is not None:
            environment.update(
                runtime_storage(context, create=True).environment()
            )
        return environment

    def _sanitize_command(self, command: str) -> tuple[bool, str]:
        """Apply CAMEL safe-mode checks to the user command, not our shim."""

        original_command = _original_isolated_local_command(command)
        sandboxed = getattr(self, "_sandbox_commands", {}).get(
            command if original_command is None else original_command
        )
        if sandboxed is not None:
            is_safe, message = super()._sanitize_command(sandboxed)
            return (True, command) if is_safe else (False, message)
        if original_command is None:
            return super()._sanitize_command(command)
        is_safe, sanitized = super()._sanitize_command(original_command)
        if not is_safe:
            return False, sanitized
        return True, _isolated_local_command(sanitized)

    @listen_toolkit()
    def terminal_preflight(
        self,
        commands: list[str],
        directory: str | None = None,
        filename_pattern: str | None = None,
        start_number: int = 1,
        end_number: int | None = None,
    ) -> str:
        """Inspect toolchain and recovery-file metadata without executing commands.

        Call before dependency-dependent work or resuming numbered output files.
        This never installs, downloads, copies, renders, starts a login shell,
        or grants execution/access permission. External recovery locations and
        symlinks return guidance only. A complete sequence should be reused
        after confirming provenance/settings and validating its contents with
        authorized tools. Ask for explicit user confirmation for installation,
        copying, PATH changes or new access roots; do not bypass a refusal.

        Args:
            commands: Executable names to find on the worker PATH, or explicit
                in-workspace executable paths. Each item is a whole name/path,
                not shell syntax; paths with spaces do not need shell quotes.
                Use an empty list for directory/sequence inspection only.
            directory: Existing real recovery directory in the current workspace,
                absolute or relative to working_directory. Defaults to cwd.
            filename_pattern: Optional numbered filename, e.g. frame_%04d.png.
                One %d or %0Nd placeholder (N=1..9); no directory components.
            start_number: First expected file number, inclusive. Defaults to 1.
            end_number: Last expected file number, inclusive. Required with a
                filename_pattern; at most 10000 files may be checked.

        Returns:
            str: JSON diagnostics, bounded gap samples and next-step guidance.
        """
        if (
            self.use_docker_backend
            or getattr(self, "_sandbox", None) is not None
        ):
            return json.dumps(
                {
                    "status": "unavailable",
                    "execution_authorized": False,
                    "reason": "Container metadata cannot be inferred from the host.",
                }
            )
        # Opening a Bundle environment provider retrieves protected values and
        # is reserved for authorized spawn. Never do it for discovery or fall
        # back to host PATH while claiming to have inspected that environment.
        environment = None
        venv = None
        if self._runtime_env_provider is None:
            # Spawn getters may materialize runtime storage or clone a venv.
            # Read only the configured keys this metadata probe consumes.
            environment = {}
            runtime_environment = self._runtime_env_vars
            for key in (
                "PATH",
                "EIGENT_RUNTIME_DIR",
                "EIGENT_CACHE_DIR",
                "EIGENT_INTERMEDIATE_DIR",
            ):
                if key in runtime_environment:
                    environment[key] = runtime_environment[key]
                elif key in os.environ:
                    environment[key] = os.environ[key]
            selection = getattr(self, "_preflight_venv_selection", None)
            if selection is not None:
                context = run_context_for_task(self.api_task_id)
                owner = (
                    (context.project_id, context.run_id) if context else None
                )
                candidate, selected_owner = selection
                if (
                    selected_owner == owner
                    and candidate == self.cloned_env_path
                    and Path(candidate).is_dir()
                ):
                    venv = candidate
            if venv:
                bin_dir = "Scripts" if self.os_type == "Windows" else "bin"
                environment["PATH"] = os.pathsep.join(
                    [str(Path(venv) / bin_dir)]
                    + ([environment["PATH"]] if "PATH" in environment else [])
                )
        report = inspect_toolchain(
            working_directory=Path(self.working_dir),
            worker_environment=environment,
            commands=commands,
            directory=directory,
            filename_pattern=filename_pattern,
            start_number=start_number,
            end_number=end_number,
        )
        if environment is None:
            report["environment_source"] = (
                "protected_spawn_environment_unavailable"
            )
        elif venv:
            report["environment_source"] = (
                "worker_environment_with_selected_venv_bin"
            )
        report["venv_selection"] = {
            "status": "confirmed" if venv else "unconfirmed"
        }
        if not venv:
            report["venv_selection"]["reason"] = (
                "The virtual environment for the current Task has not been "
                "confirmed; no environment setup was attempted."
            )
        report["activation_scripts_evaluated"] = False
        return json.dumps(report, sort_keys=True)

    # CAMEL message integration re-creates FunctionTool instances. Keep the
    # declaration on this code-owned callable too so wraps preserves it.
    declare_tool_safety(terminal_preflight, ToolSafetyClass.SAFE_READ)

    def get_tools(self) -> list[FunctionTool]:
        preflight = declare_tool_safety(
            FunctionTool(self.terminal_preflight), ToolSafetyClass.SAFE_READ
        )
        return [*super().get_tools(), preflight]

    def _scrub_runtime_output(self, content: str) -> str:
        scrubbed = content
        for value in getattr(self, "_active_runtime_secret_values", ()):
            scrubbed = scrubbed.replace(
                value,
                "[REDACTED_WORKSPACE_SECRET]",
            )
        return scrubbed

    def _runtime_shell_exec(
        self,
        *,
        command: str,
        block: bool,
        timeout: float,
        session_id: str | None = None,
        run_id: str | None = None,
    ) -> str:
        """Run one secret-bearing Bundle command without background sessions.

        A background process can emit after its vault values have left the
        authorized spawn scope. Until per-session streaming redaction exists,
        secret-bearing Bundle commands are therefore blocking-only and are
        given a dedicated process group that is cleaned on return or timeout.

        This is lifecycle hygiene, not an OS sandbox: a same-UID command that
        deliberately starts a new session is inside the documented
        ``shell == full access`` trust boundary.
        """

        if not block:
            return (
                "Error: Background terminal sessions are unavailable when "
                "this Workspace injects protected environment values. Run "
                "a bounded command instead."
            )
        if self.use_docker_backend:
            return (
                "Error: Docker terminal execution is unavailable when this "
                "Workspace injects protected environment values."
            )
        if getattr(self, "_sandbox", None) is not None:
            return (
                "Error: Terminal commands that need this Workspace's "
                "protected environment values cannot run in a sandbox yet."
            )
        if self.safe_mode:
            is_safe, sanitized = self._sanitize_command(command)
            if not is_safe:
                return (
                    "Error: Command rejected by TerminalToolkit safe mode. "
                    f"{sanitized}"
                )
            command = sanitized
        env_path = self._get_venv_path()
        if env_path:
            if self.os_type == "Windows":
                activate = os.path.join(env_path, "Scripts", "activate.bat")
                command = f'call "{activate}" && {command}'
            else:
                activate = os.path.join(env_path, "bin", "activate")
                command = f". {shlex.quote(activate)} && {command}"

        log_entry = (
            f"--- Executing protected Bundle command at {time.ctime()} ---\n"
            f"> {command}\n"
        )
        output = ""
        process: subprocess.Popen[str] | None = None
        timed_out = False
        try:
            with self._terminal_lifecycle_lock:
                if self._closing or run_id in self._quiescing_runs:
                    raise ToolInvocationNotDispatchedError(
                        "Terminal is closing"
                    )
                process = subprocess.Popen(
                    _shell_command_argv(
                        command,
                        os_name=os.name,
                        comspec=os.environ.get("COMSPEC"),
                    ),
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    stdin=subprocess.PIPE,
                    text=True,
                    cwd=self.working_dir,
                    encoding="utf-8",
                    env=self._get_env_vars(),
                    start_new_session=os.name != "nt",
                    creationflags=(
                        getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
                        if os.name == "nt"
                        else 0
                    ),
                )
                if session_id is not None:
                    if not hasattr(self, "_terminal_session_runs"):
                        self._terminal_session_runs = {}
                    self._terminal_session_runs[session_id] = run_id
                    with self._session_lock:
                        self.shell_sessions[session_id] = {
                            "process": process,
                            "backend": "local",
                            "running": True,
                            "eigent_process_group": process.pid
                            if os.name != "nt"
                            else None,
                        }
            try:
                output, _ = process.communicate(timeout=timeout)
            except subprocess.TimeoutExpired:
                timed_out = True
                self._terminate_runtime_process_tree(process)
                try:
                    output, _ = process.communicate(timeout=1.0)
                except subprocess.TimeoutExpired:
                    process.kill()
                    output, _ = process.communicate()
            output = output or ""
            log_entry += f"--- Output ---\n{output}\n"
            if timed_out:
                return self._scrub_runtime_output(
                    "Error: Protected Bundle command exceeded the timeout "
                    "and was terminated.\n" + _plain_output(output)
                )
            if output.strip():
                return self._scrub_runtime_output(_plain_output(output))
            return "Command executed successfully (no output)."
        except Exception as exc:
            message = self._scrub_runtime_output(
                f"Error executing command: {exc}"
            )
            log_entry += f"--- Error ---\n{message}\n"
            return message
        finally:
            cleanup_failure: Exception | None = None
            if process is not None:
                try:
                    self._terminate_runtime_process_tree(process)
                except Exception as exc:
                    cleanup_failure = exc
                    cleanup_error = self._scrub_runtime_output(str(exc))
                    log_entry += (
                        f"--- Process cleanup error ---\n{cleanup_error}\n"
                    )
                    logger.exception(
                        "Failed to terminate protected Bundle process tree",
                        extra={"api_task_id": self.api_task_id},
                    )
            if session_id is not None and cleanup_failure is None:
                with self._session_lock:
                    session = self.shell_sessions.get(session_id)
                    if session is not None:
                        session["running"] = False
                        session["eigent_group_stopped"] = True
            self._write_to_log(self.blocking_log_file, log_entry + "\n")
            if cleanup_failure is not None:
                raise RuntimeError(
                    "Protected Bundle process cleanup failed"
                ) from cleanup_failure

    def _terminate_runtime_process_tree(
        self,
        process: subprocess.Popen[str],
    ) -> None:
        """Best-effort cleanup for descendants in the command process group."""

        if os.name == "nt":
            completed = subprocess.run(
                [
                    "taskkill",
                    "/PID",
                    str(process.pid),
                    "/T",
                    "/F",
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            if completed.returncode not in {0, 128}:
                raise RuntimeError(
                    "Protected Bundle process tree cleanup failed: "
                    + (completed.stderr or completed.stdout).strip()
                )
            return

        # The session leader may already have exited while ordinary children
        # remain. Its process group still uses the leader PID, so signal that
        # stable id directly instead of asking getpgid() about the dead leader.
        process_group = process.pid
        try:
            os.killpg(process_group, signal.SIGTERM)
        except ProcessLookupError:
            return
        except PermissionError as exc:
            try:
                process_group_detail = os.getpgid(process.pid)
            except ProcessLookupError:
                # macOS may report EPERM for killpg() after the session leader
                # and its final child have become unreapable zombies. A dead
                # leader proves there is no live root left to supervise.
                return
            except OSError:
                process_group_detail = None
            raise RuntimeError(
                "Protected Bundle process tree could not be terminated "
                f"(pid={process.pid}, pgid={process_group_detail})"
            ) from exc

        time.sleep(0.1)
        try:
            os.killpg(process_group, signal.SIGKILL)
        except ProcessLookupError:
            return
        except PermissionError as exc:
            try:
                os.getpgid(process.pid)
            except ProcessLookupError:
                return
            raise RuntimeError(
                "Protected Bundle process tree could not be force-terminated"
            ) from exc

    def _setup_cloned_environment(self):
        """Override to layer on terminal_base instead of cloning this process.

        Creates a small Task-owned venv whose own site-packages takes the
        Task's installs and which reads terminal_base's packages in place.
        """
        # A cwd/Run rebind is not proof of which venv was selected. Publish
        # only after this existing setup path successfully selects an environment.
        self._preflight_venv_selection: (
            tuple[str, tuple[str, str] | None] | None
        ) = None
        if getattr(self, "_sandbox", None) is not None:
            # The sandbox brings its own tools; a venv built on this machine
            # would not run inside it.
            self._cloned_env_ready = False
            self.cloned_env_path = None
            return
        # Only an environment that was selected can later be rebuilt after a
        # release; a missing base or failed clone keeps falling back silently.
        self._cloned_env_ready = False
        self.cloned_env_path = os.path.join(self._agent_venv_dir, ".venv")
        context = run_context_for_task(self.api_task_id)
        selection = (
            self.cloned_env_path,
            (context.project_id, context.run_id) if context else None,
        )
        terminal_base_path = get_terminal_base_venv_path()

        # Check if terminal_base exists
        if platform.system() == "Windows":
            base_python = os.path.join(
                terminal_base_path, "Scripts", "python.exe"
            )
        else:
            base_python = os.path.join(terminal_base_path, "bin", "python")

        if not os.path.exists(base_python):
            logger.warning(
                f"Terminal base venv not found at {terminal_base_path}, "
                "falling back to system Python"
            )
            return

        # Check if cloned env already exists
        if platform.system() == "Windows":
            cloned_python = os.path.join(
                self.cloned_env_path, "Scripts", "python.exe"
            )
        else:
            cloned_python = os.path.join(self.cloned_env_path, "bin", "python")

        with _VENV_SETUP_LOCKS.hold(self.cloned_env_path):
            state = _layered_venv_state(
                terminal_base_path, self.cloned_env_path, cloned_python
            )
            if state == _VENV_REPAIR:
                try:
                    self._repair_layered_venv(
                        terminal_base_path, self.cloned_env_path
                    )
                    logger.info(
                        "Re-linked kept Task venv to the current base "
                        f"Python: {self.cloned_env_path}"
                    )
                except OSError:
                    logger.warning(
                        "Could not re-link kept Task venv %s; keeping it",
                        self.cloned_env_path,
                        exc_info=True,
                    )
                    state = _VENV_UNKNOWN
            elif state == _VENV_REBUILD:
                # Packages built for another Python release line cannot load
                # here; only this case gives up the Task's own installs.
                logger.warning(
                    "Task venv %s was made for another Python; rebuilding it",
                    self.cloned_env_path,
                )

            if state != _VENV_REBUILD and os.path.exists(cloned_python):
                logger.info(
                    f"Using existing cloned environment: {self.cloned_env_path}"
                )
                # A retained venv can outlive the terminal_base it was
                # layered on (an app update replaces terminal_base-{version}).
                self._refresh_base_packages_link(
                    terminal_base_path, self.cloned_env_path
                )
                self._refresh_scripts(terminal_base_path, self.cloned_env_path)
                self.python_executable = cloned_python
                self._preflight_venv_selection = selection
                self._cloned_env_ready = True
                return
            if state == _VENV_UNKNOWN:
                # Keep the Task's files for a later attempt; never delete on
                # an unreadable configuration.
                logger.warning(
                    "Task venv %s could not be checked; using system Python",
                    self.cloned_env_path,
                )
                return

            logger.info(
                f"Creating Task venv on terminal_base at: {self.cloned_env_path}"
            )

            try:
                # A venv for another Python, or an old full copy whose
                # interpreter link dangles (creating over it would fail on
                # the old link), is replaced as a whole.
                if state == _VENV_REBUILD or os.path.lexists(cloned_python):
                    shutil.rmtree(self.cloned_env_path)
                os.makedirs(self.cloned_env_path, exist_ok=True)
                self._create_layered_venv(
                    terminal_base_path, self.cloned_env_path
                )

                self.python_executable = cloned_python
                self._preflight_venv_selection = selection
                self._cloned_env_ready = True
                logger.info(f"Created Task venv at: {self.cloned_env_path}")

            except Exception as e:
                logger.error(
                    f"Failed to create Task venv on terminal_base: {e}",
                    exc_info=True,
                )
                # Cleanup partial clone
                if os.path.exists(self.cloned_env_path):
                    shutil.rmtree(self.cloned_env_path, ignore_errors=True)
                logger.warning("Falling back to system Python")

    def _run_agent_environment_dir(self, context) -> str:
        storage = runtime_storage(context, create=True)
        agent_key = hashlib.sha256(self.agent_name.encode()).hexdigest()[:24]
        directory = storage.runtime / "agents" / agent_key
        for path in (
            directory.parent,
            directory,
            directory / ".venv",
            directory / ".venv" / "lib",
            directory / ".venv" / "Lib",
        ):
            if path.is_symlink() or not path.resolve().is_relative_to(
                storage.runtime
            ):
                raise ValueError(
                    "Task environment may not redirect to another root"
                )
        return str(directory)

    def _get_venv_path(self):
        """Return the cloned venv path for shell activation."""
        context = run_context_for_task(self.api_task_id)
        if context is not None and hasattr(self, "_agent_venv_dir"):
            directory = self._run_agent_environment_dir(context)
            # A completed Run releases its copy and retention may remove an
            # interrupted one; rebuild either before the next command.
            if directory != self._agent_venv_dir or (
                getattr(self, "_cloned_env_ready", False)
                and not Path(directory, ".venv").exists()
            ):
                self._environment_context = context
                self._agent_venv_dir = directory
                self._setup_cloned_environment()
        cloned_env_path = getattr(self, "cloned_env_path", None)
        if cloned_env_path and os.path.exists(cloned_env_path):
            return cloned_env_path
        return None

    def _create_layered_venv(self, source_venv: str, target_venv: str):
        """Create a Task venv that reads terminal_base's packages in place.

        terminal_base holds thousands of files (pandas, numpy, matplotlib,
        plotly...). Copying them into every Agent's venv stalled the first
        Workforce Task for minutes and failed on Windows once a copied path
        passed MAX_PATH (numpy/f2py/tests). The Task venv now holds only
        interpreter references, activation scripts and an empty
        site-packages, plus a .pth file that appends terminal_base's
        site-packages after its own.

        Installs still never write into the shared base: pip and uv install
        into the Task venv (its sys.prefix), and pip will not uninstall a
        distribution outside that prefix, so an upgrade lands in the Task's
        site-packages and shadows the shared copy. uv reads only the Task
        venv's own site-packages, so it does not see the shared packages and
        may install its own copies of them (for example numpy) there.
        """
        is_windows = platform.system() == "Windows"

        source_site_packages = _venv_site_packages(
            source_venv, windows=is_windows
        )
        if source_site_packages is None:
            raise RuntimeError(f"No site-packages found in {source_venv}")

        _link_task_interpreter(
            source_venv, target_venv, windows=is_windows, replace=False
        )
        shutil.copy2(
            os.path.join(source_venv, "pyvenv.cfg"),
            os.path.join(target_venv, "pyvenv.cfg"),
        )

        _write_activation_scripts(source_venv, target_venv, windows=is_windows)
        _write_pip_launchers(target_venv, windows=is_windows)

        if is_windows:
            target_site_packages = os.path.join(
                target_venv, "Lib", "site-packages"
            )
        else:
            # Same pythonX.Y directory name as the interpreter expects.
            target_site_packages = os.path.join(
                target_venv,
                "lib",
                os.path.basename(os.path.dirname(source_site_packages)),
                "site-packages",
            )

        # The Task's own, writable package directory: a real directory, never
        # a link back into the shared base.
        os.makedirs(target_site_packages, exist_ok=True)
        _write_base_packages_link(target_site_packages, source_site_packages)

    def _repair_layered_venv(self, source_venv: str, target_venv: str):
        """Re-point a kept layered venv at the base's interpreter.

        For the same Python release line only: the Task's own installs stay.
        """
        _link_task_interpreter(
            source_venv,
            target_venv,
            windows=platform.system() == "Windows",
            replace=True,
        )
        shutil.copy2(
            os.path.join(source_venv, "pyvenv.cfg"),
            os.path.join(target_venv, "pyvenv.cfg"),
        )

    def _refresh_base_packages_link(
        self, source_venv: str, target_venv: str
    ) -> None:
        """Point a retained layered venv at the current terminal_base.

        Leaves venvs without the link (full copies made by older versions)
        untouched. Failure is not fatal: the venv keeps its own packages.
        """
        is_windows = platform.system() == "Windows"
        target_site_packages = _venv_site_packages(
            target_venv, windows=is_windows
        )
        if target_site_packages is None:
            return
        link = os.path.join(target_site_packages, _BASE_PACKAGES_PTH)
        if not os.path.isfile(link):
            return
        source_site_packages = _venv_site_packages(
            source_venv, windows=is_windows
        )
        if source_site_packages is None:
            return
        expected = _base_packages_pth(source_site_packages)
        try:
            with open(link, encoding="ascii", errors="replace") as f:
                if f.read() == expected:
                    return
            _write_base_packages_link(
                target_site_packages, source_site_packages
            )
            logger.info(
                "Re-linked retained Task venv to %s", source_site_packages
            )
        except OSError:
            logger.warning(
                "Could not re-link Task venv %s to terminal_base",
                target_venv,
                exc_info=True,
            )

    def _refresh_scripts(self, source_venv: str, target_venv: str) -> None:
        """Repair the scripts of a retained Task venv.

        Up to 1.0.14 its activation scripts named a folder of the build
        machine. Failure is not fatal: the venv keeps the scripts it has.
        """
        is_windows = platform.system() == "Windows"
        try:
            _write_activation_scripts(
                source_venv, target_venv, windows=is_windows
            )
            site_packages = _venv_site_packages(
                target_venv, windows=is_windows
            )
            # A full copy made by an older version has no pip to launch.
            if site_packages and os.path.isfile(
                os.path.join(site_packages, _BASE_PACKAGES_PTH)
            ):
                _write_pip_launchers(target_venv, windows=is_windows)
        except (OSError, RuntimeError, UnicodeError):
            logger.warning(
                "Could not repair the scripts of Task venv %s",
                target_venv,
                exc_info=True,
            )

    def _write_to_log(
        self, log_file: str, content: str, *, preserve_chunk: bool = False
    ) -> None:
        r"""Write content to log file with optional ANSI stripping.

        Args:
            log_file (str): Path to the log file
            content (str): Content to write
        """
        # ANSI controls can split one secret into fragments. Normalize first,
        # then scrub the exact runtime values before logging or SSE emission.
        content = _restore_isolated_commands_for_log(content)
        content = self._scrub_runtime_output(_plain_output(content))
        # CAMEL's line-oriented writer appends a newline for every call. Local
        # readers now deliver arbitrary chunks, so write the normalized chunk
        # exactly or partial writes become separate lines.
        with Path(log_file).open("a", encoding="utf-8") as log:
            log.write(content if preserve_chunk else f"{content}\n")
        logger.debug(
            "Terminal output logged",
            extra={
                "api_task_id": self.api_task_id,
                "log_file": log_file,
                "content_length": len(content),
            },
        )
        self._update_terminal_output(
            content,
            log_file=log_file,
            # CAMEL logs a command before its output; process output itself
            # always arrives through ``preserve_chunk``.
            command_echo=not preserve_chunk
            and _COMMAND_ECHO_PATTERN.match(content) is not None,
        )
        process_id = getattr(self, "_preview_log_processes", {}).get(log_file)
        if process_id:
            terminal_processes.append(process_id, content)

    def _update_terminal_output(
        self,
        output: str,
        *,
        log_file: str | None = None,
        final: bool = False,
        command_echo: bool = False,
    ):
        task_lock = get_task_lock_if_exists(self.api_task_id)
        if task_lock is None:
            return
        events = [output]
        pending = ""
        if log_file is not None:
            if not hasattr(self, "_legacy_terminal_output_buffers"):
                self._legacy_terminal_output_buffers = {}
            pending = self._legacy_terminal_output_buffers.get(log_file, "")
            combined = pending + output
            if final:
                events = [combined] if combined else []
                self._legacy_terminal_output_buffers.pop(log_file, None)
            else:
                boundary = combined.rfind("\n")
                if boundary < 0:
                    self._legacy_terminal_output_buffers[log_file] = combined
                    events = []
                else:
                    complete = combined[: boundary + 1]
                    self._legacy_terminal_output_buffers[log_file] = combined[
                        boundary + 1 :
                    ]
                    events = [
                        f"{line}\n" for line in complete[:-1].split("\n")
                    ]
        process_task_id = process_task.get("")
        checkpoint = get_current_tool_checkpoint()
        for index, event in enumerate(events):
            _safe_put_queue(
                task_lock,
                ActionTerminalData(
                    action=Action.terminal,
                    process_task_id=process_task_id,
                    data=event,
                    tool_call_id=checkpoint.tool_call_id
                    if checkpoint is not None
                    else None,
                    # Output that was waiting for its line ending shares the
                    # first event with the echo, so that event stays output.
                    command_echo=command_echo and not (pending and index == 0),
                ),
            )

    @listen_toolkit(BaseTerminalToolkit.shell_exec)
    def shell_exec(
        self,
        command: str,
        id: str | None = None,
        block: bool | None = True,
        timeout: float | None = _DEFAULT_SHELL_TIMEOUT_SECONDS,
    ) -> str:
        r"""Executes a shell command in blocking or non-blocking mode.

        Use $EIGENT_RUNTIME_DIR for venvs, installers and toolchains,
        $EIGENT_CACHE_DIR for caches, and $EIGENT_INTERMEDIATE_DIR for
        recoverable render frames. These Run-scoped directories survive
        commands and are excluded from workspace checkpoints and Artifacts.
        Write final MP4/.blend deliverables in the working directory. Never
        move existing user files or create escape symlinks to reduce a budget.
        Command execution remains subject to the existing permission policy.
        Install Python packages with the selected venv's python -m pip.

        Args:
            command (str): The shell command to execute.
            id (str, optional): A unique identifier for the command's session.
                If not provided, a unique ID will be automatically generated.
            block (bool, optional): Determines the execution mode. Defaults to True.
            timeout (float, optional): Timeout in seconds for blocking mode. Defaults to 20.0.

        Returns:
            str: The output of the command execution.
        """
        # The published schema lets a tool call send an explicit null for
        # an option it leaves at its default. A null block is falsy, so
        # without this it would start the command in the background.
        if block is None:
            block = True
        if timeout is None:
            timeout = _DEFAULT_SHELL_TIMEOUT_SECONDS

        mutation_lock = getattr(self, "_terminal_mutation_lock", None)
        if mutation_lock is None:
            # Compatibility for older tests/adapters that construct the
            # Toolkit without calling __init__. Production instances always
            # initialize the lock above.
            mutation_lock = threading.RLock()
            self._terminal_mutation_lock = mutation_lock
        with mutation_lock:
            if not hasattr(self, "_terminal_lifecycle_lock"):
                self._terminal_lifecycle_lock = threading.RLock()
                self._closing = False
                self._quiescing_runs = set()
                self._workspace_checkpoint_failures = {}
            if self._closing:
                raise ToolInvocationNotDispatchedError("Terminal is closing")
            self._active_workspace_execution = None
            try:
                return self._shell_exec_with_workspace_checkpoint(
                    command=command,
                    id=id,
                    block=block,
                    timeout=timeout,
                )
            except Exception as error:
                active = self._active_workspace_execution
                if active is not None:
                    session_id, service, prepared = active
                    if self._workspace_session_running(session_id):
                        self._kill_registered_process(session_id)
                    self._workspace_checkpoint_failures[session_id] = (
                        prepared.context.run_id,
                        error,
                    )
                    if not self._workspace_session_running(session_id):
                        service.mark_broad_write_needs_attention(prepared)
                raise
            finally:
                self._active_workspace_execution = None

    # Preserve CAMEL's parameter contract while documenting Run storage.
    shell_exec.__doc__ = (
        "Use $EIGENT_RUNTIME_DIR for venvs, installers and toolchains, "
        "$EIGENT_CACHE_DIR for caches, and $EIGENT_INTERMEDIATE_DIR for "
        "recoverable render frames. These Run-scoped directories survive "
        "commands and are excluded from workspace checkpoints and Artifacts. "
        "Write final MP4/.blend deliverables in the working directory. Never "
        "move existing user files or create escape symlinks to reduce a budget. "
        "These paths do not bypass command permissions or the 500-path "
        "workspace checkpoint budget. Install Python packages with the "
        "selected venv's python -m pip.\n\n"
        f"{getdoc(BaseTerminalToolkit.shell_exec)}"
    )

    def _shell_exec_with_workspace_checkpoint(
        self,
        command: str,
        id: str | None = None,
        block: bool = True,
        timeout: float = _DEFAULT_SHELL_TIMEOUT_SECONDS,
    ) -> str:
        runtime_env_provider = getattr(self, "_runtime_env_provider", None)
        if runtime_env_provider is not None and not block:
            return (
                "Error: Background terminal sessions are unavailable when "
                "this Workspace injects protected environment values. Run "
                "a bounded command instead."
            )

        # Auto-generate ID if not provided
        if id is None:
            id = f"auto_{uuid.uuid4().hex}"

        if id in getattr(self, "_workspace_checkpoint_watchers", ()):
            raise ToolInvocationNotDispatchedError(
                "Terminal session is still checkpointing; use a new session ID"
            )
        if id in getattr(
            self, "shell_sessions", {}
        ) and self._workspace_session_running(id):
            raise ToolInvocationNotDispatchedError(
                "Terminal session is still active"
            )
        run_context = run_context_for_task(self.api_task_id)
        # A code-owned pwd response cannot launch a shell, source a profile,
        # redirect output or mutate files. Do not exempt arbitrary commands
        # based on an LLM-provided read-only claim or a shell prefix.
        if run_context is not None and command.strip() in {"pwd", "pwd -P"}:
            root = (
                Path(self.working_dir)
                if getattr(self, "_workspace_run_id", None)
                == run_context.run_id
                else run_context.working_directory
            )
            return str(root.resolve())
        mutation_service = None
        prepared = None
        request_id = None
        if run_context is not None:
            checkpoint = get_current_tool_checkpoint()
            request_id = (
                checkpoint.tool_call_id
                if checkpoint is not None
                else f"local-terminal:{uuid.uuid4().hex}"
            )
            mutation_service = get_default_workspace_mutation_service()
            try:
                prepared = self._prepare_terminal_workspace(
                    mutation_service=mutation_service,
                    run_context=run_context,
                    operation_request_id=request_id,
                )
            except Exception as error:
                # Workspace admission happens before CAMEL can spawn the
                # command. Preserve that boundary even though FunctionTool
                # later wraps this exception in a generic ValueError.
                recovery_hint = workspace_block_hint(error) or (
                    " Wait for or stop the active background Terminal "
                    "session, then retry."
                    if self._block_may_be_a_live_session(error)
                    else ""
                )
                raise ToolInvocationNotDispatchedError(
                    "Terminal command was not started because its Workspace "
                    f"could not be prepared: {error}.{recovery_hint}"
                ) from error
            if prepared is not None:
                # CAMEL reads this field immediately before process spawn.
                # Existing sessions keep their original cwd; a new command is
                # never started in the User Worktree once Git is enabled.
                mutation_root = getattr(prepared, "mutation_root", None)
                if mutation_root is None:
                    # Compatibility for injected/test mutation adapters that
                    # still expose only the legacy Agent workspace shape.
                    mutation_root = prepared.agent_workspace.agent_worktree
                self.working_dir = str(mutation_root)
                self._workspace_run_id = run_context.run_id
                command = _remap_workspace_command(
                    command,
                    visible_root=str(run_context.working_directory),
                    mutation_root=str(mutation_root),
                )
            elif (
                getattr(self, "_workspace_run_id", None) != run_context.run_id
            ):
                self.working_dir = str(run_context.working_directory)
                self._workspace_run_id = run_context.run_id

        if prepared is not None:
            self._active_workspace_execution = (id, mutation_service, prepared)

        managed_local_session = runtime_env_provider is None and not getattr(
            self, "use_docker_backend", False
        )
        isolate_local_session = managed_local_session and os.name != "nt"
        sandbox_command = command
        sandbox_tag = None
        command_sandbox = None
        if (
            getattr(self, "_sandbox", None) is not None
            and runtime_env_provider is None
        ):
            sandbox_tag = uuid.uuid4().hex
            try:
                command_sandbox = self._sandbox_for(str(self.working_dir))
                sandbox_command = command_sandbox.shell_command(
                    command,
                    cwd=str(self.working_dir),
                    env=self._sandbox_environment(command_sandbox),
                    tag=sandbox_tag,
                )
            except SandboxError as error:
                # Nothing was started, so the Workspace has nothing to settle.
                self._active_workspace_execution = None
                if (
                    prepared is not None
                    and mutation_service is not None
                    and request_id is not None
                ):
                    mutation_service.complete_broad_write(
                        prepared,
                        operation_request_id=request_id,
                        actor_id=self.agent_name,
                        trigger="terminal.execute",
                    )
                raise ToolInvocationNotDispatchedError(
                    "Terminal command was not started because it cannot "
                    f"run in this Session's sandbox: {error}"
                ) from error
        command_for_spawn = (
            _isolated_local_command(sandbox_command)
            if isolate_local_session
            else sandbox_command
        )

        if runtime_env_provider is None:
            with self._terminal_lifecycle_lock:
                if self._closing or (
                    run_context is not None
                    and run_context.run_id in self._quiescing_runs
                ):
                    if (
                        prepared is not None
                        and mutation_service is not None
                        and request_id is not None
                    ):
                        mutation_service.complete_broad_write(
                            prepared,
                            operation_request_id=request_id,
                            actor_id=self.agent_name,
                            trigger="terminal.execute",
                        )
                    raise ToolInvocationNotDispatchedError(
                        "Terminal is closing"
                    )
                if not hasattr(self, "_terminal_session_runs"):
                    self._terminal_session_runs = {}
                self._terminal_session_runs[id] = (
                    run_context.run_id if run_context is not None else None
                )
                if not hasattr(self, "_preview_background_sessions"):
                    self._preview_background_sessions = set()
                if block:
                    self._preview_background_sessions.discard(id)
                else:
                    self._preview_background_sessions.add(id)
                previous = getattr(self, "shell_sessions", {}).get(id)
                if previous:
                    getattr(self, "_preview_log_processes", {}).pop(
                        previous.get("log_file"), None
                    )
                if sandbox_tag is not None:
                    # Lets the safe-mode check and the process label read
                    # the command itself instead of the sandbox wrapper.
                    self._sandbox_commands[sandbox_command] = command
                try:
                    result = super().shell_exec(
                        id=id,
                        command=command_for_spawn,
                        block=False if managed_local_session else block,
                        timeout=timeout,
                    )
                finally:
                    if sandbox_tag is not None:
                        self._sandbox_commands.pop(sandbox_command, None)
                if sandbox_tag is not None:
                    self._record_sandbox_command(
                        id,
                        command_sandbox,
                        sandbox_tag,
                        original_command=command,
                    )
                if isolate_local_session:
                    self._record_local_process_group(
                        id, original_command=command
                    )
            if managed_local_session and block:
                result = self._wait_local_command(id, result, timeout=timeout)
        else:
            with self._runtime_env_lock:
                with runtime_env_provider() as runtime_environment:
                    self._runtime_env_overlay = dict(runtime_environment)
                    self._active_runtime_secret_values = tuple(
                        sorted(
                            {
                                value
                                for value in runtime_environment.values()
                                if value
                            },
                            key=len,
                            reverse=True,
                        )
                    )
                    try:
                        result = self._runtime_shell_exec(
                            command=command,
                            block=block,
                            timeout=timeout,
                            session_id=id,
                            run_id=run_context.run_id if run_context else None,
                        )
                    finally:
                        self._runtime_env_overlay.clear()
                        self._runtime_env_overlay = None
                        self._active_runtime_secret_values = ()

        process_continues = (
            not block
            or self._workspace_session_running(id)
            or (
                isinstance(result, str)
                and "Process continues in background" in result
            )
        )
        if (
            prepared is not None
            and mutation_service is not None
            and request_id is not None
            and block
            and not process_continues
        ):
            mutation_service.complete_broad_write(
                prepared,
                operation_request_id=request_id,
                actor_id=self.agent_name,
                trigger="terminal.execute",
            )
        elif (
            prepared is not None
            and mutation_service is not None
            and request_id is not None
            and process_continues
        ):
            self._watch_background_workspace_mutation(
                session_id=id,
                mutation_service=mutation_service,
                prepared=prepared,
                operation_request_id=request_id,
                checkpoint=get_current_tool_checkpoint(),
            )
            return BackgroundToolResult(
                str(result)
                + "\nDispatch accepted; process exit and workspace "
                "checkpoint are still pending."
            )

        # If the command executed successfully but returned empty output,
        # provide a clear success message to help the AI agent understand
        # that the command completed without error.
        if block and result == "":
            return "Command executed successfully (no output)."

        return result

    def _wait_local_command(self, session_id, dispatch_result, *, timeout):
        """Wait on a registered process, keeping cancellation able to find it."""
        session_lock = getattr(self, "_session_lock", None)
        if session_lock is None:
            return dispatch_result
        with session_lock:
            session = self.shell_sessions.get(session_id)
        if session is None:  # Injected adapters may return a result directly.
            return dispatch_result
        # Match communicate()'s foreground EOF without sharing stdout with
        # the reader. Only explicitly background calls keep interactive stdin.
        self._close_local_stdin(session)
        deadline = time.monotonic() + max(0.0, timeout)
        while self._workspace_session_running(session_id):
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return f"Process continues in background as session '{session_id}'."
            with self._output_condition:
                self._output_condition.wait(min(0.05, remaining))
        reader = session.get("eigent_reader_thread")
        if reader is not None:
            reader.join(timeout=1.0)
            if reader.is_alive():
                return f"Process continues in background as session '{session_id}'."
        output = []
        stream = session.get("output_stream")
        if stream is not None:
            while not stream.empty():
                output.append(stream.get_nowait())
        if session.get("error"):
            raise RuntimeError(session["error"])
        exit_code = session["process"].poll()
        text = _plain_output("".join(output))
        if exit_code != 0:
            return f"Error: Command exited with code {exit_code}.\n{text}"
        return text

    def _close_local_stdin(self, session: dict) -> None:
        """Release our input pipe; stdout belongs exclusively to its reader."""
        if session.get("backend") != "local":
            return
        stdin = getattr(session.get("process"), "stdin", None)
        if stdin is not None and not stdin.closed:
            try:
                stdin.close()
            except BrokenPipeError:
                # Like communicate(), tolerate a child that closed its input.
                pass

    def _stop_preview_process(self, session_id, session):
        # Serialize against dispatch so a reused CAMEL id cannot change owners
        # between identity validation and termination.
        with getattr(self, "_terminal_lifecycle_lock", self._session_lock):
            with self._session_lock:
                if self.shell_sessions.get(session_id) is not session:
                    return "Process ended"
            return self._kill_registered_process(session_id)

    def _start_output_reader_thread(self, session_id):
        """Retain reader ownership; stdout EOF alone is not process exit."""
        with self._session_lock:
            session = self.shell_sessions[session_id]
        context = run_context_for_task(self.api_task_id)
        process_id = None
        if context is not None and session_id in getattr(
            self, "_preview_background_sessions", ()
        ):
            owner_ref = weakref.ref(self)

            def observe():
                owner = owner_ref()
                if owner is None:
                    raise RuntimeError("Terminal owner unavailable")
                return (
                    owner.shell_sessions.get(session_id) is session
                    and (
                        session["process"].poll() is None
                        or bool(session.get("running"))
                    )
                    if session.get("backend") == "local"
                    else bool(session.get("running")),
                    owner._session_exit_code(session),
                    bool(session.get("eigent_stop_requested")),
                )

            def terminate():
                owner = owner_ref()
                if owner is None:
                    return "Process owner unavailable"
                return owner._stop_preview_process(session_id, session)

            checkpoint = get_current_tool_checkpoint()
            history = session.get("command_history") or []
            command = history[0] if history else ""
            command = _original_isolated_local_command(command) or command
            command = getattr(self, "_sandbox_commands", {}).get(
                command, command
            )
            command = " ".join(command.strip().split())
            process_id = terminal_processes.register(
                project_id=context.project_id,
                run_id=context.run_id,
                tool_call_id=checkpoint.tool_call_id if checkpoint else "",
                session_id=session_id,
                agent_name=self.agent_name,
                label=f"{self.agent_name} · {command or 'Background command'}",
                observe=observe,
                terminate=terminate,
            )
            if not hasattr(self, "_preview_log_processes"):
                self._preview_log_processes = {}
            self._preview_log_processes[session["log_file"]] = process_id
        if session.get("backend") != "local":
            return super()._start_output_reader_thread(session_id)

        def read_output():
            try:
                process = session["process"]

                def chunks():
                    # read1 returns available bytes without waiting for newline
                    # or a full buffer. Decode across reads to preserve Unicode.
                    if not hasattr(process.stdout, "buffer"):
                        yield from iter(process.stdout.readline, "")
                        return
                    decoder = codecs.getincrementaldecoder("utf-8")("replace")
                    for data in iter(
                        lambda: process.stdout.buffer.read1(4096), b""
                    ):
                        yield decoder.decode(data)
                    tail = decoder.decode(b"", final=True)
                    if tail:
                        yield tail

                held = ""
                for line in chunks():
                    ready, held = _hold_carriage_return(held + line)
                    if ready:
                        self._write_to_log(
                            session["log_file"], ready, preserve_chunk=True
                        )
                    try:
                        session["output_stream"].put_nowait(line)
                    except Full:
                        pass
                    with self._output_condition:
                        self._output_condition.notify_all()
                if held:
                    self._write_to_log(
                        session["log_file"], held, preserve_chunk=True
                    )
                process.wait()
                self._close_local_stdin(session)
            except Exception as error:
                session["error"] = str(error)
            finally:
                self._update_terminal_output(
                    "", log_file=session["log_file"], final=True
                )
                getattr(self, "_preview_background_sessions", set()).discard(
                    session_id
                )
                session["process"].stdout.close()
                with self._output_condition:
                    session["running"] = False
                    self._output_condition.notify_all()
                if process_id is not None:
                    terminal_processes.refresh(process_id)
                wakeup = getattr(
                    self, "_workspace_checkpoint_wakeups", {}
                ).get(session_id)
                if wakeup is not None:
                    wakeup.set()

        # ContextVars do not propagate into Python threads. Keep the Task/Run
        # identity captured at dispatch so live output reaches its owning stream.
        reader_context = contextvars.copy_context()
        reader = threading.Thread(
            target=lambda: reader_context.run(read_output), daemon=True
        )
        session["eigent_reader_thread"] = reader
        reader.start()

    def _prepare_terminal_workspace(
        self,
        *,
        mutation_service,
        run_context,
        operation_request_id: str,
    ):
        """Serialize adjacent Terminal writes without killing the Run.

        A blocking command that reaches its CAMEL timeout can remain alive as
        a managed background session. Its workspace lease is normally released
        moments later by the session watcher. Give that hand-off a bounded
        chance to finish before surfacing a known pre-dispatch failure.
        """

        deadline = time.monotonic() + _WORKSPACE_LEASE_WAIT_MAX_SECONDS
        while True:
            if getattr(
                self, "_closing", False
            ) or run_context.run_id in getattr(self, "_quiescing_runs", set()):
                raise ToolInvocationNotDispatchedError("Terminal is closing")
            try:
                return mutation_service.prepare_broad_write(
                    context=run_context,
                    operation_request_id=operation_request_id,
                    actor_id=self.agent_name,
                    trigger="terminal.execute",
                )
            except OutboxLeaseLostError as error:
                remaining = deadline - time.monotonic()
                if remaining <= 0 or (
                    # A quarantined operation waits for the user, not for a
                    # background session hand-off.
                    isinstance(error, WorkspaceMutationBlockedError)
                    and error.status == "needs_attention"
                ):
                    raise
                time.sleep(
                    min(_WORKSPACE_LEASE_RETRY_INTERVAL_SECONDS, remaining)
                )

    def shell_write_content_to_file(self, content: str, file_path: str) -> str:
        """Write content through the same workspace admission as shell writers.

        Args:
            content: Text to write.
            file_path: Destination relative to the workspace, or an absolute path.
        """
        with self._terminal_mutation_lock:
            context = run_context_for_task(self.api_task_id)
            if self._closing or (
                context is not None and context.run_id in self._quiescing_runs
            ):
                raise ToolInvocationNotDispatchedError("Terminal is closing")
            service = get_default_workspace_mutation_service()
            checkpoint = get_current_tool_checkpoint()
            request_id = (
                checkpoint.tool_call_id
                if checkpoint is not None
                else f"local-terminal:{uuid.uuid4().hex}"
            )
            prepared = None
            if context is not None:
                try:
                    prepared = service.prepare_file_write(
                        context=context,
                        filename=file_path,
                        operation_request_id=request_id,
                        actor_id=self.agent_name,
                        trigger="terminal.write_file",
                    )
                except Exception as error:
                    raise ToolInvocationNotDispatchedError(
                        "Terminal file write was not started: "
                        + str(error)
                        + workspace_block_hint(error)
                    ) from error
            if prepared is None:
                return super().shell_write_content_to_file(content, file_path)
            self.working_dir = str(prepared.mutation_root)
            file_path = str(prepared.target_path)
            try:
                result = super().shell_write_content_to_file(
                    content, file_path
                )
            finally:
                # Every prepared write gets exactly one completion, even when
                # the write itself failed; an unsettled completion is
                # quarantined instead of fencing the checkout forever.
                try:
                    service.complete_file_write(
                        prepared,
                        operation_request_id=request_id,
                        actor_id=self.agent_name,
                        trigger="terminal.write_file",
                    )
                except Exception as error:
                    self._workspace_checkpoint_failures[request_id] = (
                        prepared.context.run_id,
                        error,
                    )
                    try:
                        service.mark_file_write_needs_attention(prepared)
                    except Exception:
                        logger.exception(
                            "Failed to quarantine an unsettled Terminal write",
                            extra={"operation_request_id": request_id},
                        )
                    raise
            return result

    def _sandbox_for(self, directory: str) -> ISandbox:
        """The Session's sandbox that can see ``directory``.

        A command can run in a folder the terminal was not built with,
        such as an agent's own checkout. A running sandbox cannot be
        given more folders, so the Session gets another one for it.
        """

        for sandbox in self._sandboxes:
            try:
                sandbox.to_sandbox_path(directory)
            except SandboxPathError:
                continue
            return sandbox
        sandbox = acquire_session_sandbox(
            self.api_task_id, folders=[directory]
        )
        if sandbox is None or sandbox.in_process:
            raise SandboxPathError(
                f"{directory} is not in a folder this sandbox was given"
            )
        self._sandboxes.append(sandbox)
        return sandbox

    def _sandbox_environment(self, sandbox: ISandbox) -> dict[str, str]:
        """What a command sees inside the sandbox.

        Nothing of this machine's environment is passed in, only the
        working directory and the Run's own folders the sandbox can see.
        """

        directory = sandbox.to_sandbox_path(str(self.working_dir))
        environment = {
            "EIGENT_AGENT_PROCESS": "1",
            "PYTHONUNBUFFERED": "1",
            "CAMEL_WORKDIR": directory,
            "file_save_path": directory,
        }
        context = run_context_for_task(self.api_task_id)
        if context is not None:
            for key, value in runtime_storage(context).environment().items():
                try:
                    environment[key] = sandbox.to_sandbox_path(value)
                except SandboxPathError:
                    continue
        return environment

    def _record_sandbox_command(
        self,
        session_id: str,
        sandbox: ISandbox,
        tag: str,
        *,
        original_command: str,
    ) -> None:
        """Remember how to end the command inside the sandbox."""

        session_lock = getattr(self, "_session_lock", None)
        if session_lock is None:
            return
        with session_lock:
            session = self.shell_sessions.get(session_id)
            if session is None:
                return
            session["eigent_sandbox"] = sandbox
            session["eigent_sandbox_tag"] = tag
            history = session.get("command_history")
            if history:
                history[0] = original_command

    def _close_sandbox(self) -> None:
        """End this terminal's use of the Session's sandboxes, once."""

        sandboxes = getattr(self, "_sandboxes", None)
        while sandboxes:
            sandbox = sandboxes.pop()
            try:
                sandbox.close()
            except Exception:
                logger.warning(
                    "Failed to release the terminal's sandbox",
                    extra={"api_task_id": self.api_task_id},
                    exc_info=True,
                )

    def _record_local_process_group(
        self,
        session_id: str,
        *,
        original_command: str,
    ) -> None:
        """Remember the stable process-group id for a tracked local session."""

        session_lock = getattr(self, "_session_lock", None)
        if session_lock is None:
            return
        with session_lock:
            session = self.shell_sessions.get(session_id)
            if (
                session is None
                or session.get("backend") != "local"
                or session.get("process") is None
            ):
                return
            process_group = session["process"].pid

        # The bootstrap calls setsid immediately, but a non-blocking spawn can
        # return to this thread before the child has executed it.  Never record
        # an unverified pgid: killpg() must not target the Brain's own group.
        deadline = time.monotonic() + 0.25
        owns_process_group = False
        while time.monotonic() < deadline:
            try:
                owns_process_group = os.getpgid(process_group) == process_group
            except ProcessLookupError:
                # The leader may have exited while a descendant still owns the
                # group and its stdout pipe.
                owns_process_group = self._process_group_exists(process_group)
            if owns_process_group:
                break
            time.sleep(0.005)
        if not owns_process_group:
            logger.warning(
                "Terminal process did not establish an isolated process group",
                extra={"session_id": session_id, "pid": process_group},
            )
            return

        with session_lock:
            current = self.shell_sessions.get(session_id)
            if current is session:
                current["eigent_process_group"] = process_group
                history = current.get("command_history")
                if history:
                    history[0] = original_command

    def _process_group_exists(self, process_group: int) -> bool:
        try:
            os.killpg(process_group, 0)
        except ProcessLookupError:
            return False
        except PermissionError:
            return True
        return True

    def _terminate_local_session(self, session: dict) -> None:
        """Terminate a local session without touching its reader's streams.

        New sessions have a dedicated process group.  Killing the entire group
        closes every descendant's copy of stdout, allowing the reader thread to
        observe EOF and close the stream itself.  Legacy sessions fall back to
        a bounded terminate/kill of the recorded process.
        """

        sandbox = session.get("eigent_sandbox")
        sandbox_tag = session.get("eigent_sandbox_tag")
        if sandbox_tag is not None and sandbox is not None:
            # Ending only the local process that is attached to the sandbox
            # would leave the command running inside it.
            sandbox.stop_commands(sandbox_tag)
        process = session.get("process")
        process_group = session.get("eigent_process_group")
        if os.name == "nt" and process is not None:
            completed = subprocess.run(
                ["taskkill", "/PID", str(process.pid), "/T", "/F"],
                capture_output=True,
                text=True,
                timeout=1.0,
                check=False,
            )
            if completed.returncode not in {0, 128}:
                raise RuntimeError(
                    "Terminal process tree cleanup failed: "
                    + (completed.stderr or completed.stdout).strip()
                )
            return
        if process_group is not None and os.name != "nt":
            try:
                os.killpg(process_group, signal.SIGTERM)
            except ProcessLookupError:
                return
            except PermissionError:
                if process is not None and process.poll() is not None:
                    return
                raise

            deadline = time.monotonic() + _LOCAL_PROCESS_GROUP_GRACE_SECONDS
            while time.monotonic() < deadline and self._process_group_exists(
                process_group
            ):
                time.sleep(0.02)
            if self._process_group_exists(process_group):
                try:
                    os.killpg(process_group, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                except PermissionError:
                    # macOS can report EPERM once the session leader and its
                    # final descendants are zombies awaiting reap.  The dead
                    # Popen leader proves there is no live root left to manage.
                    if process is None or process.poll() is None:
                        raise
            if process is not None:
                try:
                    # The Popen leader is our direct child. On Linux an
                    # unreaped zombie keeps its process-group id alive, so a
                    # successful killpg() alone is not complete cleanup.
                    process.wait(timeout=_LOCAL_PROCESS_GROUP_GRACE_SECONDS)
                except subprocess.TimeoutExpired:
                    logger.error(
                        "Terminal process-group leader was not reaped after "
                        "force kill",
                        extra={
                            "pid": process.pid,
                            "process_group": process_group,
                        },
                    )
                    raise RuntimeError(
                        "Terminal process-group leader is still alive"
                    )
            return

        if process is None or process.poll() is not None:
            return
        process.terminate()
        try:
            process.wait(timeout=_LOCAL_PROCESS_GROUP_GRACE_SECONDS)
        except subprocess.TimeoutExpired:
            process.kill()
            try:
                process.wait(timeout=_LOCAL_PROCESS_GROUP_GRACE_SECONDS)
            except subprocess.TimeoutExpired:
                logger.error(
                    "Terminal session process did not exit after force kill",
                    extra={"pid": process.pid},
                )
                raise RuntimeError("Terminal session process is still alive")

    def _kill_registered_process(self, id: str) -> str:
        """Terminate a tracked process without emitting a Tool event."""

        with self._session_lock:
            session = self.shell_sessions.get(id)
            if session is None:
                return f"Error: No active session found with ID '{id}'."
            if session.get("backend") != "local":
                if session.get("running"):
                    session["eigent_stop_requested"] = True
                return super().shell_kill_process(id)
            session["stopping"] = True
            session["eigent_stop_requested"] = True

        try:
            self._terminate_local_session(session)
        except Exception as exc:
            with self._session_lock:
                current = self.shell_sessions.get(id)
                if current is not None:
                    current["stopping"] = False
            logger.exception(
                "Failed to terminate local terminal session",
                extra={"session_id": id},
            )
            return f"Error killing process in session '{id}': {exc}"

        self._close_local_stdin(session)
        # Do not close stdout here.  The output reader owns stdout and
        # closes it after every process in the isolated group has released the
        # pipe.  Cross-thread TextIOWrapper.close() is the deadlock fixed here.
        with self._output_condition:
            current = self.shell_sessions.get(id)
            if current is not None:
                current["eigent_group_stopped"] = True
                current["running"] = False
                current["stopping"] = False
            self._output_condition.notify_all()
        return f"Process in session '{id}' has been terminated."

    def shell_kill_process(self, id: str) -> str:
        """Terminate a tracked process within a bounded amount of time."""

        return self._kill_registered_process(id)

    def _session_exit_code(self, session: dict) -> int | None:
        """Read an observed exit from the existing local or Docker backend."""
        if session.get("backend") == "docker":
            exec_id = session.get("exec_id")
            if exec_id is None:
                return None
            state = self.docker_api_client.exec_inspect(exec_id)
            exit_code = (
                state.get("ExitCode")
                if state.get("Running") is False
                else None
            )
        elif session.get("backend") == "local":
            process = session.get("process")
            exit_code = process.poll() if process is not None else None
        else:
            return None
        # Missing/malformed state is not evidence of a completed command.
        return exit_code if type(exit_code) is int else None

    def _watch_background_workspace_mutation(
        self,
        *,
        session_id: str,
        mutation_service,
        prepared,
        operation_request_id: str,
        checkpoint=None,
    ) -> None:
        """Checkpoint a background process only after its session exits."""

        lock = getattr(self, "_workspace_checkpoint_watchers_lock", None)
        if lock is None:
            lock = threading.Lock()
            self._workspace_checkpoint_watchers_lock = lock
            self._workspace_checkpoint_watchers = set()
            self._workspace_checkpoint_runs = {}
            self._workspace_checkpoint_wakeups = {}
            self._workspace_checkpoint_completions = {}
        if not hasattr(self, "_workspace_checkpoint_failures"):
            self._workspace_checkpoint_failures = {}
        wakeup = threading.Event()
        completion = threading.Event()
        with lock:
            if session_id in self._workspace_checkpoint_watchers:
                return
            self._workspace_checkpoint_watchers.add(session_id)
            self._workspace_checkpoint_runs[session_id] = (
                prepared.context.run_id
            )
            self._workspace_checkpoint_wakeups[session_id] = wakeup
            self._workspace_checkpoint_completions[session_id] = completion

        def wait_and_checkpoint() -> None:
            try:
                lease_seconds = float(
                    getattr(
                        getattr(mutation_service, "workforce", None),
                        "lease_seconds",
                        300.0,
                    )
                )
                renew_interval = max(0.05, min(30.0, lease_seconds / 3.0))
                next_renewal = time.monotonic() + renew_interval
                while self._workspace_session_running(session_id):
                    wakeup.wait(min(0.1, renew_interval))
                    wakeup.clear()
                    if (
                        self._workspace_session_running(session_id)
                        and time.monotonic() >= next_renewal
                    ):
                        mutation_service.renew_broad_write(prepared)
                        next_renewal = time.monotonic() + renew_interval
                session = getattr(self, "shell_sessions", {}).get(
                    session_id, {}
                )
                reader = session.get("eigent_reader_thread")
                if reader is not None:
                    reader.join(timeout=1.0)
                    if reader.is_alive():
                        raise RuntimeError(
                            "Terminal output reader did not stop"
                        )
                mutation_service.complete_broad_write(
                    prepared,
                    operation_request_id=operation_request_id,
                    actor_id=self.agent_name,
                    trigger="terminal.execute",
                )
                store = getattr(mutation_service, "journal", None)
                tool_is_pending = checkpoint is not None and (
                    store is None
                    or any(
                        item.tool_call_id == checkpoint.tool_call_id
                        and item.status == "dispatched"
                        for item in store.list_tool_calls(checkpoint.run_id)
                    )
                )
                if tool_is_pending:
                    exit_code = self._session_exit_code(session)
                    stopped = session.get("eigent_stop_requested", False)
                    failure = stopped or exit_code != 0 or session.get("error")
                    finish_tool_checkpoint(
                        checkpoint,
                        result={
                            "session_id": session_id,
                            "exit_code": exit_code,
                            "stopped": stopped,
                            "workspace_checkpointed": True,
                        },
                        error=RuntimeError(
                            "Background command stopped or failed"
                        )
                        if failure
                        else None,
                        outcome_known=exit_code is not None,
                        journal=getattr(mutation_service, "journal", None),
                    )
                try:
                    get_default_workspace_git_lifecycle().finalize_run(
                        prepared.context.run_id
                    )
                except Exception:
                    logger.exception(
                        "Background terminal Git finalization needs attention"
                    )
            except Exception as error:
                with lock:
                    self._workspace_checkpoint_failures[session_id] = (
                        prepared.context.run_id,
                        error,
                    )
                try:
                    if self._workspace_session_running(session_id):
                        self._kill_registered_process(session_id)
                    if not self._workspace_session_running(session_id):
                        mutation_service.mark_broad_write_needs_attention(
                            prepared
                        )
                    if checkpoint is not None:
                        finish_tool_checkpoint(
                            checkpoint,
                            error=error,
                            journal=getattr(mutation_service, "journal", None),
                        )
                except Exception:
                    logger.exception(
                        "Background mutation needs explicit reconciliation"
                    )
                logger.exception(
                    "Background terminal workspace checkpoint failed",
                    extra={"session_id": session_id},
                )
            finally:
                with lock:
                    self._workspace_checkpoint_watchers.discard(session_id)
                    self._workspace_checkpoint_runs.pop(session_id, None)
                    self._workspace_checkpoint_wakeups.pop(session_id, None)
                    self._workspace_checkpoint_completions.pop(
                        session_id, None
                    )
                completion.set()

        threading.Thread(
            target=wait_and_checkpoint,
            name=f"workspace-checkpoint-{session_id}",
            daemon=True,
        ).start()

    def quiesce_run_background_sessions(
        self,
        run_id: str,
        *,
        timeout: float = _RUN_BACKGROUND_QUIESCE_TIMEOUT_SECONDS,
    ) -> tuple[str, ...]:
        """Stop one Run's background processes before Git promotion.

        A background Terminal command owns a broad-write lease until it
        exits. A logical Run must not be marked complete while that lease can
        still change its Agent worktree, otherwise the Run has no immutable
        commit to promote or review. Stop only sessions admitted for this Run
        and wait for their checkpoint watchers to release the mutation.
        """

        lingering = list(self._stop_owned_sessions(run_id, timeout=timeout))
        lock = getattr(self, "_workspace_checkpoint_watchers_lock", None)
        if lock is None:
            return tuple(
                sorted(
                    set(lingering)
                    | {
                        session_id
                        for session_id, (owner, _error) in getattr(
                            self, "_workspace_checkpoint_failures", {}
                        ).items()
                        if owner == run_id
                    }
                )
            )
        with lock:
            run_by_session = dict(
                getattr(self, "_workspace_checkpoint_runs", {})
            )
            wakeups = dict(getattr(self, "_workspace_checkpoint_wakeups", {}))
            completions = dict(
                getattr(self, "_workspace_checkpoint_completions", {})
            )
        targets = tuple(
            session_id
            for session_id, owner_run_id in run_by_session.items()
            if owner_run_id == run_id
        )
        for session_id in targets:
            if self._workspace_session_running(session_id):
                self._kill_registered_process(session_id)
            wakeup = wakeups.get(session_id)
            if wakeup is not None:
                wakeup.set()

        deadline = time.monotonic() + max(0.0, timeout)
        for session_id in targets:
            completion = completions.get(session_id)
            remaining = deadline - time.monotonic()
            if completion is None or not completion.wait(max(0.0, remaining)):
                lingering.append(session_id)
        with lock:
            lingering.extend(
                session_id
                for session_id, (owner, _error) in getattr(
                    self, "_workspace_checkpoint_failures", {}
                ).items()
                if owner == run_id
            )
        return tuple(sorted(set(lingering)))

    def _stop_owned_sessions(self, run_id, *, timeout):
        """Fence new dispatch, stop process groups, then join foreground work."""
        lifecycle_lock = getattr(self, "_terminal_lifecycle_lock", None)
        if lifecycle_lock is not None:
            with lifecycle_lock:
                if run_id is None:
                    self._closing = True
                else:
                    self._quiescing_runs.add(run_id)
                owners = dict(getattr(self, "_terminal_session_runs", {}))
        else:
            owners = {}
        targets = [
            session_id
            for session_id in getattr(self, "shell_sessions", {})
            if run_id is None or owners.get(session_id) == run_id
        ]
        lingering = []
        for session_id in targets:
            if self._workspace_session_running(session_id):
                result = self._kill_registered_process(session_id)
                if result.startswith("Error"):
                    lingering.append(session_id)
        mutation_lock = getattr(self, "_terminal_mutation_lock", None)
        if mutation_lock is not None:
            if mutation_lock.acquire(timeout=max(0.0, timeout)):
                mutation_lock.release()
            else:
                lingering.append("foreground-terminal")
        for session_id in targets:
            session = self.shell_sessions.get(session_id, {})
            reader = session.get("eigent_reader_thread")
            if reader is not None and reader is not threading.current_thread():
                reader.join(timeout=1.0)
                if reader.is_alive():
                    lingering.append(session_id)
            if session.get("backend") == "local":
                process = session.get("process")
                if process is not None and process.poll() is not None:
                    self._close_local_stdin(session)
        return tuple(lingering)

    def _block_may_be_a_live_session(self, error: BaseException) -> bool:
        """Only blame a background session when one could hold the block."""
        if not isinstance(error, OutboxLeaseLostError):
            return False
        if any(
            self._workspace_session_running(session_id)
            for session_id in tuple(getattr(self, "shell_sessions", {}) or {})
        ):
            return True
        # Another Terminal's still-running command holds a prepared broad
        # operation; a failed or settled file write never does.
        return (
            isinstance(error, WorkspaceMutationBlockedError)
            and error.status == "prepared"
            and error.mutation_scope == "broad_process"
        )

    def _workspace_session_running(self, session_id: str) -> bool:
        session_lock = getattr(self, "_session_lock", None)
        if session_lock is None:
            return bool(
                getattr(self, "shell_sessions", {})
                .get(session_id, {})
                .get("running", False)
            )
        with session_lock:
            session = self.shell_sessions.get(session_id, {})
            process = session.get("process")
            if session.get("backend") == "local" and process is not None:
                if process.poll() is None:
                    return True
                # An exited shell can leave a silent descendant writing files.
                # Stop the group before capturing any workspace delta.
                group = session.get("eigent_process_group")
                if group is not None and not session.get(
                    "eigent_group_stopped"
                ):
                    self._terminate_local_session(session)
                    session["eigent_group_stopped"] = True
            return bool(session.get("running", False))

    def release_run_environment(self, run_id: str):
        """Release a completed Run without closing the warm toolkit for follow-ups."""
        context = getattr(self, "_environment_context", None)
        if context is None or context.run_id != run_id:
            return
        lingering = self.quiesce_run_background_sessions(run_id)
        if lingering:
            raise RuntimeError(f"Terminal sessions did not stop: {lingering}")
        from app.utils.runtime_environment_cleanup import validate_runtime_path

        with self._terminal_mutation_lock:
            if self._environment_context is not context:
                return
            # Eigent always clones (CAMEL's initial_env_path stays unset), and
            # only the Run-owned clone is released here.
            value = getattr(self, "cloned_env_path", None)
            if not value:
                return
            root = runtime_storage(context).runtime
            path = validate_runtime_path(Path(value))
            if not path.is_relative_to(root):
                raise ValueError("Terminal environment is outside its Run")
            if path.exists():
                shutil.rmtree(path)
                logger.info("Removed terminal environment for Run %s", run_id)

    def cleanup(
        self, remove_venv: bool = True, *, keep_run_environment: bool = False
    ):
        """Clean up all active sessions and optionally remove the virtual environment.

        Args:
            remove_venv: If True, removes the .venv or .initial_env folder created
                        by this toolkit. Defaults to True to prevent disk bloat.
            keep_run_environment: Keep a Run-owned copy for Resume after a
                        Brain restart. Later cleanups, including CAMEL's
                        destructor fallback, keep it too; retention or a
                        terminal Run removes it.
        """
        if keep_run_environment:
            self._keep_run_environment = True
        lingering = self._stop_owned_sessions(
            None, timeout=_RUN_BACKGROUND_QUIESCE_TIMEOUT_SECONDS
        )
        runs = set(getattr(self, "_workspace_checkpoint_runs", {}).values())
        for run_id in runs:
            self.quiesce_run_background_sessions(run_id)
        with getattr(
            self, "_workspace_checkpoint_watchers_lock", threading.Lock()
        ):
            active_watchers = tuple(
                getattr(self, "_workspace_checkpoint_watchers", ())
            )
        lingering = tuple(lingering) + active_watchers
        self._close_sandbox()
        if lingering:
            raise RuntimeError(f"Terminal sessions did not stop: {lingering}")

        if not remove_venv:
            return
        if (
            getattr(self, "_keep_run_environment", False)
            and getattr(self, "_environment_context", None) is not None
        ):
            return

        # Remove cloned env (.venv) if it exists
        cloned_env_path = getattr(self, "cloned_env_path", None)
        if cloned_env_path and os.path.exists(cloned_env_path):
            try:
                shutil.rmtree(cloned_env_path)
                logger.info(
                    "Removed cloned venv",
                    extra={
                        "api_task_id": self.api_task_id,
                        "path": cloned_env_path,
                    },
                )
            except Exception as e:
                logger.warning(
                    "Failed to remove cloned venv",
                    extra={
                        "api_task_id": self.api_task_id,
                        "path": cloned_env_path,
                        "error": str(e),
                    },
                )

        # Remove initial env (.initial_env) if it exists
        initial_env_path = getattr(self, "initial_env_path", None)
        if initial_env_path and os.path.exists(initial_env_path):
            try:
                shutil.rmtree(initial_env_path)
                logger.info(
                    "Removed initial env",
                    extra={
                        "api_task_id": self.api_task_id,
                        "path": initial_env_path,
                    },
                )
            except Exception as e:
                logger.warning(
                    "Failed to remove initial env",
                    extra={
                        "api_task_id": self.api_task_id,
                        "path": initial_env_path,
                        "error": str(e),
                    },
                )


async def _await_to_completion(future: asyncio.Future) -> bool:
    """Await ``future`` until it is done; return whether we were cancelled."""

    cancelled = False
    while not future.done():
        try:
            await asyncio.shield(future)
        except asyncio.CancelledError:
            cancelled = True
        except Exception:
            # Read by the caller from the future itself.
            pass
    return cancelled


async def _discard_toolkit(toolkit: TerminalToolkit) -> None:
    """Clean up a toolkit nobody will use, once, keeping its venv.

    The venv belongs to the Run (Resume and later Agents reuse it); Run
    release and retention remove it, not an abandoned construction.
    """

    cleanup = asyncio.ensure_future(
        asyncio.to_thread(toolkit.cleanup, remove_venv=False)
    )
    await _await_to_completion(cleanup)
    if not cleanup.cancelled() and cleanup.exception() is not None:
        logger.warning(
            "Abandoned TerminalToolkit cleanup failed",
            exc_info=cleanup.exception(),
        )


async def construct_terminal_toolkit(
    factory: Callable[..., TerminalToolkit],
    api_task_id: str,
    /,
    *args: Any,
    **kwargs: Any,
) -> TerminalToolkit:
    """Build a TerminalToolkit off the event loop for the Task that asked.

    Setting up the Task venv touches the disk, so ``factory`` (the toolkit
    class) runs in a worker thread. Ownership is settled on the loop: the
    TaskLock that owns the caller is read before dispatch, and the finished
    toolkit is registered with it only while it is still that Task's lock,
    never with a later Task that reused the project id. The worker is
    awaited to the end, also through repeated cancellation; a toolkit that
    nobody will use is cleaned up once before the cancellation (or the end
    of its Task) is raised.
    """

    owner = get_task_lock_if_exists(api_task_id)
    construction = asyncio.ensure_future(
        asyncio.to_thread(
            functools.partial(
                factory,
                api_task_id,
                *args,
                register_with_task_lock=False,
                **kwargs,
            )
        )
    )
    cancelled = await _await_to_completion(construction)
    toolkit = (
        construction.result()
        if not construction.cancelled() and construction.exception() is None
        else None
    )
    if cancelled or construction.cancelled():
        if toolkit is not None:
            await _discard_toolkit(toolkit)
        raise asyncio.CancelledError
    if toolkit is None:
        construction.result()  # raises the constructor's error
    if owner is not None:
        if get_task_lock_if_exists(api_task_id) is not owner:
            await _discard_toolkit(toolkit)
            raise RuntimeError(
                "The Task ended while its terminal was being prepared"
            )
        owner.register_toolkit(toolkit)
    return toolkit
