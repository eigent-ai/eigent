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
"""Run Eigent in the background for hosts with no desktop app.

This starts the same backend the desktop app starts, as a separate process.
It is launched, never imported: the CLI stays a plain HTTP client.
"""

from __future__ import annotations

import os
import signal
import socket
import subprocess
import sys
import time
from pathlib import Path

import click
import httpx

from eigent_cli.client import (
    BRAIN_URL_ENV,
    CLI_TOKEN_ENV,
    EXIT_FAILED,
    EXIT_UNREACHABLE,
    BrainClient,
    CliError,
    Connection,
    NoRunningEigent,
    _read_brain_info,
    cli_dir,
    resolve_connection,
)

# Outside 5001-5050: the desktop app clears that range for its own backend.
DEFAULT_PORT_RANGE = range(5151, 5200)
START_TIMEOUT_SECONDS = 120.0
STOP_TIMEOUT_SECONDS = 30.0
ALREADY_RUNNING_MARKER = "is already using"


def backend_dir() -> Path:
    """The backend this CLI ships with."""

    folder = Path(__file__).resolve().parent.parent
    if not (folder / "main.py").is_file():
        raise CliError(
            "This install has no Eigent backend to start. Start the Eigent "
            "app instead, with CLI access turned on."
        )
    return folder


def working_dir(backend: Path) -> Path:
    """The folder the Brain runs in.

    Anything written to a relative path lands there. An installed app's
    backend folder is inside the app (the signed bundle on macOS), so the
    Brain runs under ~/.eigent instead, as the desktop app starts it. A
    source checkout keeps its backend folder.
    """

    if (backend.parent / "vite.config.ts").is_file():
        return backend
    folder = Path.home() / ".eigent" / "backend_cwd"
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def log_path() -> Path:
    return cli_dir() / "brain.log"


def is_reachable(connection: Connection, *, timeout: float = 3.0) -> bool:
    try:
        with httpx.Client(trust_env=False) as client:
            response = client.send(connection.probe(timeout))
    except httpx.HTTPError:
        return False
    connection.verify(response)
    return True


def find_running(url: str | None = None) -> Connection | None:
    """The Eigent this CLI would talk to, if it answers."""

    try:
        connection = resolve_connection(url)
    except NoRunningEigent:
        return None
    if is_reachable(connection) or _finishes_starting(connection):
        return connection
    if url or os.environ.get(BRAIN_URL_ENV) or os.environ.get(CLI_TOKEN_ENV):
        raise CliError("Cannot reach the requested Eigent.", EXIT_UNREACHABLE)
    return None


def _finishes_starting(connection: Connection) -> bool:
    """Wait for an Eigent that is starting, such as the app after a restart.

    It publishes its address before it answers there. A second Eigent
    started in that moment could only exit again.
    """

    info = _read_brain_info() or {}
    started_at = info.get("started_at")
    if info.get("pid") != connection.pid or not isinstance(
        started_at, int | float
    ):
        return False
    remaining = started_at + START_TIMEOUT_SECONDS - time.time()
    if remaining <= 0:
        return False
    click.echo("Eigent is still starting. Waiting for it...", err=True)
    deadline = time.monotonic() + min(remaining, START_TIMEOUT_SECONDS)
    while time.monotonic() < deadline and published_pid() == connection.pid:
        if is_reachable(connection):
            return True
        time.sleep(0.5)
    return False


def _port_is_free(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        try:
            probe.bind(("127.0.0.1", port))
        except OSError:
            return False
    return True


def pick_port(preferred: int | None = None) -> int:
    if preferred is not None:
        if not _port_is_free(preferred):
            raise CliError(f"Port {preferred} is already in use.")
        return preferred
    for port in DEFAULT_PORT_RANGE:
        if _port_is_free(port):
            return port
    raise CliError(
        f"No free port between {DEFAULT_PORT_RANGE.start} and "
        f"{DEFAULT_PORT_RANGE.stop - 1}. Choose one with --port."
    )


def _log_tail(lines: int = 15) -> str:
    try:
        text = log_path().read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""
    return "\n".join(text.splitlines()[-lines:])


def _start_failure(code: int | None) -> CliError:
    tail = _log_tail(40)
    if ALREADY_RUNNING_MARKER in tail:
        return CliError(
            "Eigent is already running on this computer, but without CLI "
            "access (most likely the desktop app). Turn on Command line "
            "access in its Settings > General (or set EIGENT_CLI_ACCESS=1 "
            "in your environment or in ~/.eigent/.env) and restart it.",
            EXIT_UNREACHABLE,
        )
    reason = (
        f"exited with code {code}" if code is not None else "did not answer"
    )
    return CliError(
        f"Eigent {reason} while starting. See {log_path()}.",
        EXIT_UNREACHABLE,
    )


def spawn(port: int) -> subprocess.Popen[bytes]:
    folder = backend_dir()
    env = dict(os.environ)
    for key in ("PYTHONPATH", "PYTHONHOME", CLI_TOKEN_ENV):
        env.pop(key, None)
    env["EIGENT_BRAIN_HOST"] = "127.0.0.1"
    env["EIGENT_CLI_ACCESS"] = "1"
    # The CLI is this Eigent's only client: require its token on every route.
    env["EIGENT_CLI_BACKGROUND"] = "1"
    env["EIGENT_BRAIN_PORT"] = str(port)
    log_path().parent.mkdir(parents=True, exist_ok=True)
    options: dict[str, object] = {}
    if sys.platform == "win32":
        # A hidden console of its own: the commands a Task runs inherit it
        # instead of each opening a window.
        options["creationflags"] = (
            subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW
        )
    else:
        options["start_new_session"] = True
    with open(log_path(), "ab") as log:
        # By its full path: Python puts the script's folder, not the working
        # folder, first on sys.path, as before.
        return subprocess.Popen(  # noqa: S603 - fixed argv, no shell
            [
                sys.executable,
                "-E",
                "-s",
                "-X",
                "utf8",
                str(folder / "main.py"),
            ],
            cwd=str(working_dir(folder)),
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=subprocess.STDOUT,
            close_fds=True,
            **options,
        )


def start_background(
    port: int | None = None, *, timeout: float = START_TIMEOUT_SECONDS
) -> Connection:
    """Start Eigent in the background and wait until it answers."""

    chosen_port = pick_port(port)
    # Not the process id: on Windows a virtual environment's python.exe is
    # a launcher, and the backend runs in its child.
    spawned_at = time.time() - 1.0
    process = spawn(chosen_port)
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        code = process.poll()
        if code is not None:
            # The app may have started at the same moment and won.
            running = find_running()
            if running is not None:
                return running
            raise _start_failure(code)
        info = _read_brain_info() or {}
        started_at = info.get("started_at")
        if (
            info.get("port") == chosen_port
            and isinstance(started_at, int | float)
            and started_at >= spawned_at
        ):
            connection = resolve_connection()
            if is_reachable(connection, timeout=2.0):
                return connection
        time.sleep(0.5)
    raise _start_failure(None)


def published_pid() -> int | None:
    info = _read_brain_info()
    pid = info.get("pid") if info else None
    return pid if isinstance(pid, int) else None


def stop(
    client: BrainClient,
    connection: Connection,
    *,
    force: bool = False,
    timeout: float = STOP_TIMEOUT_SECONDS,
) -> None:
    """Ask a background Eigent to stop, and wait until it has."""

    pid = published_pid()
    client.post("/v1/brain/shutdown")
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if not is_reachable(connection, timeout=1.0):
            return
        time.sleep(0.5)
    if force and pid == connection.pid and pid == published_pid():
        try:
            os.kill(pid, getattr(signal, "SIGKILL", signal.SIGTERM))
        except OSError as exc:
            raise CliError(f"Could not stop process {pid}: {exc}") from exc
        return
    raise CliError(
        "Eigent is still shutting down. Try again in a moment, or use "
        "--force.",
        EXIT_FAILED,
    )


__all__ = [
    "backend_dir",
    "find_running",
    "is_reachable",
    "log_path",
    "pick_port",
    "start_background",
    "stop",
]
