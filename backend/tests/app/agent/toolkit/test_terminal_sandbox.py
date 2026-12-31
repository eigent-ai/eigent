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

"""The terminal runs a Session's commands through its sandbox."""

import asyncio
import json
import os
import threading

import pytest

import app.agent.toolkit.terminal_toolkit as terminal_toolkit_module
from app.agent.toolkit.terminal_toolkit import (
    TerminalToolkit,
    _isolated_local_command,
)
from app.hands.local_sandbox import LocalSandboxProvider
from app.hands.sandbox_interface import (
    ISandbox,
    SandboxCommandResult,
    SandboxError,
    SandboxPathError,
    SandboxSpec,
)
from app.run_runtime.tool_checkpoint import ToolInvocationNotDispatchedError
from app.service.task import TaskLock, task_locks

TASK_ID = "terminal-sandbox-test"

# On Windows the terminal returns no output for these commands even
# without a sandbox, so output is only checked elsewhere.
CHECK_OUTPUT = os.name != "nt"


class FakeSandbox(ISandbox):
    """A sandbox whose wrapper is a command this machine can run.

    ``cd .`` stands in for the command line that enters the sandbox.
    """

    def __init__(self, visible_root: str) -> None:
        self.visible_root = os.path.abspath(visible_root)
        self.wrapped: list[dict] = []
        self.stopped: list[str] = []
        self.closed = 0
        self.stop_error: Exception | None = None

    @property
    def spec(self) -> SandboxSpec:
        return SandboxSpec(session_id=TASK_ID)

    @property
    def in_process(self) -> bool:
        return False

    def to_sandbox_path(self, path: str) -> str:
        absolute = os.path.abspath(path)
        if not absolute.startswith(self.visible_root):
            raise SandboxPathError(
                f"{path} is not in a folder this sandbox was given"
            )
        rest = absolute[len(self.visible_root) :].replace(os.sep, "/")
        return "/workspace" + rest

    def shell_command(self, command, *, cwd, env=None, tag=None):
        self.wrapped.append(
            {
                "command": command,
                "cwd": self.to_sandbox_path(cwd),
                "env": dict(env or {}),
                "tag": tag,
            }
        )
        return f"cd . && {command}"

    def stop_commands(self, tag: str) -> None:
        if self.stop_error is not None:
            raise self.stop_error
        self.stopped.append(tag)

    def run(self, command, *, cwd=None, env=None, timeout=None):
        return SandboxCommandResult(0, "")

    def file_access(self):
        raise NotImplementedError

    def describe(self):
        return {"endpoint": "fake://sandbox"}

    def close(self) -> None:
        self.closed += 1


@pytest.fixture(autouse=True)
def isolated_terminal(tmp_path, monkeypatch):
    original_env = terminal_toolkit_module.env
    monkeypatch.setattr(
        terminal_toolkit_module,
        "env",
        lambda key, default=None: (
            str(tmp_path)
            if key == "file_save_path"
            else original_env(key, default)
        ),
    )
    monkeypatch.setattr(
        terminal_toolkit_module,
        "get_terminal_base_venv_path",
        lambda: str(tmp_path / "unavailable-base-venv"),
    )
    task_locks[TASK_ID] = TaskLock(
        id=TASK_ID, queue=asyncio.Queue(), human_input={}
    )
    yield
    task_locks.pop(TASK_ID, None)


def _toolkit(tmp_path, sandbox, **options) -> TerminalToolkit:
    values = {
        "working_directory": str(tmp_path),
        "session_logs_dir": str(tmp_path / "logs"),
        "safe_mode": False,
        "sandbox": sandbox,
    }
    values.update(options)
    return TerminalToolkit(TASK_ID, **values)


def test_a_command_runs_through_the_sessions_sandbox(tmp_path):
    sandbox = FakeSandbox(str(tmp_path))
    toolkit = _toolkit(tmp_path, sandbox)
    try:
        result = toolkit.shell_exec(command="echo inside", id="one")

        if CHECK_OUTPUT:
            assert "inside" in result
        (wrapped,) = sandbox.wrapped
        assert wrapped["command"] == "echo inside"
        assert wrapped["cwd"] == "/workspace"
        # Only what the sandbox can see is named; nothing of this machine's
        # own environment is handed in.
        assert wrapped["env"] == {
            "EIGENT_AGENT_PROCESS": "1",
            "PYTHONUNBUFFERED": "1",
            "CAMEL_WORKDIR": "/workspace",
            "file_save_path": "/workspace",
        }
        session = toolkit.shell_sessions["one"]
        assert session["eigent_sandbox"] is sandbox
        assert session["eigent_sandbox_tag"] == wrapped["tag"]
        assert session["command_history"][0] == "echo inside"
        # No Python environment of this machine is prepared for a sandbox.
        assert toolkit.cloned_env_path is None
        assert toolkit._get_venv_path() is None
    finally:
        toolkit.cleanup(remove_venv=False)
    toolkit.cleanup(remove_venv=False)
    assert sandbox.closed == 1


def test_safe_mode_checks_the_command_not_the_sandbox_wrapper(tmp_path):
    sandbox = FakeSandbox(str(tmp_path))
    # ``cd`` is not allowed: the wrapper would be refused if it were checked.
    toolkit = _toolkit(
        tmp_path, sandbox, safe_mode=True, allowed_commands=["echo"]
    )
    try:
        allowed = toolkit.shell_exec(command="echo allowed", id="ok")
        refused = toolkit.shell_exec(command="whoami", id="no")

        assert "rejected" not in allowed
        assert "ok" in toolkit.shell_sessions
        if CHECK_OUTPUT:
            assert "allowed" in allowed
        assert "rejected by TerminalToolkit safe mode" in refused
        assert "whoami" in refused
        assert "no" not in toolkit.shell_sessions

        # The same holds under the process-group wrapper used on POSIX.
        wrapped = "cd . && echo allowed"
        spawned = _isolated_local_command(wrapped)
        toolkit._sandbox_commands[wrapped] = "echo allowed"
        assert toolkit._sanitize_command(spawned) == (True, spawned)
        toolkit._sandbox_commands[wrapped] = "whoami"
        is_safe, message = toolkit._sanitize_command(spawned)
        assert not is_safe and "whoami" in message
        toolkit._sandbox_commands.clear()
    finally:
        toolkit.cleanup(remove_venv=False)


def test_a_command_outside_the_sandbox_is_not_started(tmp_path):
    visible = tmp_path / "visible"
    visible.mkdir()
    hidden = tmp_path / "hidden"
    hidden.mkdir()
    sandbox = FakeSandbox(str(visible))
    toolkit = _toolkit(tmp_path, sandbox, working_directory=str(hidden))
    try:
        with pytest.raises(ToolInvocationNotDispatchedError, match="sandbox"):
            toolkit.shell_exec(command="echo never", id="hidden")

        assert sandbox.wrapped == []
        assert "hidden" not in toolkit.shell_sessions
    finally:
        toolkit.cleanup(remove_venv=False)


def test_a_command_in_another_folder_gets_the_sandbox_that_sees_it(
    tmp_path, monkeypatch
):
    first_folder = tmp_path / "space"
    first_folder.mkdir()
    checkout = tmp_path / "agent-checkout"
    checkout.mkdir()
    first = FakeSandbox(str(first_folder))
    second = FakeSandbox(str(checkout))
    asked: list[list[str]] = []

    def acquire(session_id, *, folders):
        asked.append(list(folders))
        return second

    monkeypatch.setattr(
        terminal_toolkit_module, "acquire_session_sandbox", acquire
    )
    toolkit = _toolkit(tmp_path, first, working_directory=str(first_folder))
    try:
        toolkit.working_dir = str(checkout)
        toolkit.shell_exec(command="echo moved", id="moved")
        toolkit.shell_exec(command="echo again", id="again")

        # Asked once; the second command reuses what the terminal holds.
        assert asked == [[str(checkout)]]
        assert first.wrapped == []
        assert [item["command"] for item in second.wrapped] == [
            "echo moved",
            "echo again",
        ]
        assert toolkit.shell_sessions["moved"]["eigent_sandbox"] is second
    finally:
        toolkit.cleanup(remove_venv=False)
    assert (first.closed, second.closed) == (1, 1)


def test_stopping_a_command_ends_it_inside_the_sandbox(tmp_path):
    sandbox = FakeSandbox(str(tmp_path))
    toolkit = _toolkit(tmp_path, sandbox)
    try:
        toolkit._terminate_local_session(
            {
                "eigent_sandbox": sandbox,
                "eigent_sandbox_tag": "tag-1",
                "process": None,
            }
        )
        assert sandbox.stopped == ["tag-1"]

        # A command the sandbox could not end is not reported as stopped.
        sandbox.stop_error = SandboxError("container is gone")
        toolkit._session_lock = threading.RLock()
        toolkit._output_condition = threading.Condition(toolkit._session_lock)
        session = {
            "running": True,
            "backend": "local",
            "process": None,
            "eigent_sandbox": sandbox,
            "eigent_sandbox_tag": "tag-2",
        }
        toolkit.shell_sessions = {"stuck": session}
        assert toolkit._kill_registered_process("stuck").startswith("Error")
        assert session["running"] is True
        toolkit.shell_sessions = {}
    finally:
        toolkit.cleanup(remove_venv=False)


def test_preflight_does_not_describe_this_machine_as_the_sandbox(tmp_path):
    toolkit = _toolkit(tmp_path, FakeSandbox(str(tmp_path)))
    try:
        report = json.loads(toolkit.terminal_preflight(commands=["python"]))

        assert report["status"] == "unavailable"
        assert report["execution_authorized"] is False
    finally:
        toolkit.cleanup(remove_venv=False)


def test_a_terminal_that_cannot_be_built_gives_the_sandbox_back(tmp_path):
    sandbox = FakeSandbox(str(tmp_path))

    with pytest.raises(Exception):  # noqa: B017 - the base toolkit's error
        _toolkit(tmp_path, sandbox, use_docker_backend=True)

    assert sandbox.closed == 1


def test_the_terminal_asks_for_the_sessions_sandbox_itself(
    tmp_path, monkeypatch
):
    sandbox = FakeSandbox(str(tmp_path))
    asked: list[tuple[str, list[str]]] = []

    def acquire(session_id, *, folders):
        asked.append((session_id, list(folders)))
        return sandbox

    monkeypatch.setattr(
        terminal_toolkit_module, "acquire_session_sandbox", acquire
    )
    toolkit = _toolkit(tmp_path, None)
    try:
        assert asked == [(TASK_ID, [os.path.abspath(str(tmp_path))])]
        assert toolkit._sandbox is sandbox
    finally:
        toolkit.cleanup(remove_venv=False)
    assert sandbox.closed == 1


def test_a_sandbox_that_cannot_be_created_stops_the_terminal(
    tmp_path, monkeypatch
):
    def acquire(session_id, *, folders):
        raise SandboxError("Could not start the sandbox container")

    monkeypatch.setattr(
        terminal_toolkit_module, "acquire_session_sandbox", acquire
    )

    # No terminal that would quietly run commands outside the sandbox.
    with pytest.raises(SandboxError, match="Could not start"):
        _toolkit(tmp_path, None)


def test_without_a_sandbox_setting_nothing_changes(tmp_path):
    toolkit = _toolkit(tmp_path, None)
    try:
        assert toolkit._sandbox is None
        result = toolkit.shell_exec(command="echo plain", id="plain")

        if CHECK_OUTPUT:
            assert "plain" in result
        assert "eigent_sandbox_tag" not in toolkit.shell_sessions["plain"]
        # A command that ends at once can keep the terminal's own process
        # wrapper as its label. What ran is the command itself.
        (recorded,) = toolkit.shell_sessions["plain"]["command_history"]
        assert recorded in {
            "echo plain",
            _isolated_local_command("echo plain"),
        }
    finally:
        toolkit.cleanup(remove_venv=False)


def test_an_in_process_sandbox_is_the_same_as_none(tmp_path):
    local = LocalSandboxProvider().create(SandboxSpec(session_id=TASK_ID))
    toolkit = _toolkit(tmp_path, local)
    try:
        assert toolkit._sandbox is None
    finally:
        toolkit.cleanup(remove_venv=False)
