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
import ntpath
import os
import posixpath
import shlex
import signal
import subprocess
import sys
import threading
import time
from unittest.mock import MagicMock

import pytest

import app.agent.toolkit.terminal_toolkit as terminal_toolkit_module
from app.agent.toolkit.terminal_toolkit import (
    BaseTerminalToolkit,
    TerminalToolkit,
    _isolated_local_command,
    _original_isolated_local_command,
    _restore_activated_command_for_log,
    _restore_isolated_commands_for_log,
    _without_venv_activation,
)
from app.service.task import TaskLock, task_locks


@pytest.mark.unit
class TestTerminalToolkit:
    """Test to verify the RuntimeError: no running event loop."""

    @pytest.fixture(autouse=True)
    def isolated_terminal_directories(self, tmp_path, monkeypatch):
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

    def test_failed_force_kill_does_not_claim_session_stopped(self):
        toolkit = TerminalToolkit.__new__(TerminalToolkit)
        toolkit._session_lock = threading.RLock()
        toolkit._output_condition = threading.Condition(toolkit._session_lock)
        process = MagicMock()
        process.poll.return_value = None
        process.wait.side_effect = subprocess.TimeoutExpired("fixture", 0)
        session = {"running": True, "backend": "local", "process": process}
        toolkit.shell_sessions = {"stuck": session}
        assert toolkit._kill_registered_process("stuck").startswith("Error")
        assert session["running"] is True
        assert not session.get("eigent_group_stopped", False)

    def test_no_runtime_error_in_sync_context(self, tmp_path):
        """Test  no running event loop."""
        test_api_task_id = "test_api_task_123"

        if test_api_task_id not in task_locks:
            task_locks[test_api_task_id] = TaskLock(
                id=test_api_task_id, queue=asyncio.Queue(), human_input={}
            )
        toolkit = TerminalToolkit("test_api_task_123")

        # This should NOT raise RuntimeError: no running event loop
        # This simulates the exact scenario from the error traceback
        try:
            toolkit._write_to_log(str(tmp_path / "test.log"), "Test output")
            time.sleep(0.1)  # Give thread time to complete

        except RuntimeError as e:
            if "no running event loop" in str(e):
                pytest.fail(
                    "RuntimeError: no running event loop should not be raised - the fix is not working!"
                )
            else:
                raise  # Re-raise if it's a different RuntimeError

    def test_multiple_calls_no_runtime_error(self, tmp_path):
        """Test that multiple calls don't raise RuntimeError."""
        test_api_task_id = "test_api_task_123"

        if test_api_task_id not in task_locks:
            task_locks[test_api_task_id] = TaskLock(
                id=test_api_task_id, queue=asyncio.Queue(), human_input={}
            )
        toolkit = TerminalToolkit("test_api_task_123")

        # Make multiple calls - none should raise RuntimeError
        try:
            for i in range(5):
                toolkit._write_to_log(
                    str(tmp_path / f"test_{i}.log"), f"Output {i}"
                )
            time.sleep(0.2)  # Give threads time to complete
        except RuntimeError as e:
            if "no running event loop" in str(e):
                pytest.fail(
                    "RuntimeError: no running event loop should not be raised!"
                )
            else:
                raise

    def test_thread_safety_no_runtime_error(self, tmp_path):
        """Test thread safety without RuntimeError."""
        test_api_task_id = "test_api_task_123"

        if test_api_task_id not in task_locks:
            task_locks[test_api_task_id] = TaskLock(
                id=test_api_task_id, queue=asyncio.Queue(), human_input={}
            )
        toolkit = TerminalToolkit("test_api_task_123")

        # Create multiple threads that call _write_to_log
        threads = []
        for i in range(5):
            thread = threading.Thread(
                target=toolkit._write_to_log,
                args=(str(tmp_path / f"test_{i}.log"), f"Thread {i} output"),
            )
            threads.append(thread)
            thread.start()

        # Wait for all threads to complete
        for thread in threads:
            thread.join()

        time.sleep(0.2)  # Give async operations time to complete

        # Should not have raised any RuntimeError

    def test_async_context_still_works(self, tmp_path):
        """Test that async context still works without RuntimeError."""
        test_api_task_id = "test_api_task_123"

        if test_api_task_id not in task_locks:
            task_locks[test_api_task_id] = TaskLock(
                id=test_api_task_id, queue=asyncio.Queue(), human_input={}
            )
        toolkit = TerminalToolkit("test_api_task_123")

        async def test_async_context():
            toolkit._write_to_log(
                str(tmp_path / "async_test.log"), "Async context test"
            )
            await asyncio.sleep(0.1)

        # Should work in async context without RuntimeError
        try:
            asyncio.run(test_async_context())
        except RuntimeError as e:
            if "no running event loop" in str(e):
                pytest.fail(
                    "RuntimeError: no running event loop should not be raised in async context!"
                )
            else:
                raise

    def test_agent_process_environment_excludes_control_credentials(
        self, monkeypatch
    ):
        monkeypatch.setattr(
            BaseTerminalToolkit,
            "_get_env_vars",
            lambda _self: {
                "PATH": "/usr/bin",
                "EIGENT_LOCAL_CONTROL_CAPABILITY": "desktop-secret",
                "EIGENT_WORKSPACE_SECRET_BROKER_ENDPOINT": (
                    "http://127.0.0.1:1234"
                ),
                "EIGENT_WORKSPACE_SECRET_BROKER_CAPABILITY": "broker-secret",
                "EIGENT_OBSOLETE_SECRET_BROKER_ENDPOINT": (
                    "http://127.0.0.1:5678"
                ),
                "EIGENT_OBSOLETE_SECRET_BROKER_CAPABILITY": "obsolete-secret",
                "AUTHORIZATION": "Bearer secret",
                "SERVICE_AUTHORIZATION": "Bearer service-secret",
                "NORMAL_API_KEY": "allowed-tool-secret",
            },
        )
        toolkit = TerminalToolkit("test_api_task_123")

        environment = toolkit._get_env_vars()

        assert environment["PATH"] == "/usr/bin"
        assert "NORMAL_API_KEY" not in environment
        assert environment["EIGENT_AGENT_PROCESS"] == "1"
        assert environment["CAMEL_WORKDIR"] == str(toolkit.working_dir)
        assert environment["file_save_path"] == str(toolkit.working_dir)
        assert "EIGENT_LOCAL_CONTROL_CAPABILITY" not in environment
        assert "EIGENT_WORKSPACE_SECRET_BROKER_ENDPOINT" not in environment
        assert "EIGENT_WORKSPACE_SECRET_BROKER_CAPABILITY" not in environment
        assert "EIGENT_OBSOLETE_SECRET_BROKER_ENDPOINT" not in environment
        assert "EIGENT_OBSOLETE_SECRET_BROKER_CAPABILITY" not in environment
        assert "AUTHORIZATION" not in environment
        assert "SERVICE_AUTHORIZATION" not in environment

    def test_isolated_command_is_sanitized_as_original_user_command(
        self, monkeypatch
    ):
        toolkit = TerminalToolkit.__new__(TerminalToolkit)
        observed: list[str] = []

        def fake_sanitize(_self, command):
            observed.append(command)
            return True, command + " --sanitized"

        monkeypatch.setattr(
            BaseTerminalToolkit,
            "_sanitize_command",
            fake_sanitize,
        )

        is_safe, command = toolkit._sanitize_command(
            _isolated_local_command("sleep 30")
        )

        assert is_safe is True
        assert observed == ["sleep 30"]
        assert "sleep 30 --sanitized" in command

    def test_process_group_bootstrap_is_removed_from_durable_log(self):
        wrapped = _isolated_local_command("python3 report.py")

        restored = _restore_isolated_commands_for_log(
            f"--- Executing ---\n> {wrapped}\n--- Output ---\nok\n"
        )

        assert "> python3 report.py\n" in restored
        assert "os.setsid" not in restored
        assert "sys.executable" not in restored

    @pytest.mark.parametrize(
        "command",
        [
            "pwd",
            "",
            "python3 -c \"print('hello')\"",
            "python3 - <<'PY'\nname = 'Ada'\n\nprint(f'hi {name}')\nPY",
            "python3 -c '\nimport os\nprint(os.name)\n'\n",
        ],
    )
    def test_command_of_any_shape_is_restored_in_durable_log(self, command):
        restored = _restore_isolated_commands_for_log(
            f"--- Starting ---\n> {_isolated_local_command(command)}\nok\n"
        )

        assert restored == f"--- Starting ---\n> {command}\nok\n"

    @pytest.mark.parametrize(
        "command",
        [
            'python -c "import sys; print(sys.prefix)"',
            "python3 - <<'PY'\nprint('hi')\nPY",
        ],
    )
    def test_venv_activation_is_removed_with_the_bootstrap(self, command):
        # CAMEL puts the Task venv's activation in front of what it runs.
        activate = "/Users/me/.eigent/task/.venv/bin/activate"
        launched = f'. "{activate}" && {_isolated_local_command(command)}'

        restored = _restore_isolated_commands_for_log(
            f"--- Starting ---\n> {launched}\nok\n"
        )

        assert restored == f"--- Starting ---\n> {command}\nok\n"
        assert _original_isolated_local_command(launched) == command

    @pytest.mark.parametrize(
        "command",
        [
            'python -c "import pandas as pd; print(pd.__version__)"',
            'python -c "\nimport sys\nprint(sys.prefix)\n"',
        ],
    )
    def test_windows_venv_activation_is_removed_from_the_echo(self, command):
        # Windows has no launcher, so only the activation goes.
        venv = r"C:\Users\me\.eigent\task\toolchains\agents\b6f\.venv"
        activate = ntpath.join(venv, "Scripts", "activate.bat")
        header = "--- Starting non-blocking session at Thu Dec 31 2026 ---\n"

        restored = _restore_activated_command_for_log(
            f'{header}> call "{activate}" && {command}\n',
            (venv,),
            path_module=ntpath,
        )

        assert restored == f"{header}> {command}\n"

    def test_protected_bundle_echo_loses_its_activation(self):
        venv = "/Users/me/my tasks/.venv"
        activate = shlex.quote(posixpath.join(venv, "bin", "activate"))
        header = "--- Executing protected Bundle command at Thu Dec 31 ---\n"

        restored = _restore_activated_command_for_log(
            f"{header}> . {activate} && make test\n--- Output ---\nok\n",
            (venv,),
            path_module=posixpath,
        )

        assert restored == f"{header}> make test\n--- Output ---\nok\n"

    def test_only_the_task_venv_activation_is_removed_once(self):
        venv = r"C:\eigent\task\.venv"
        ours = f'call "{ntpath.join(venv, "Scripts", "activate.bat")}" && '
        theirs = 'call "C:\\work\\env\\Scripts\\activate.bat" && pytest'

        def strip(command):
            return _without_venv_activation(
                command, (None, venv), path_module=ntpath
            )

        assert strip(ours + theirs) == theirs
        assert strip(ours + ours + "pytest") == ours + "pytest"
        assert strip(theirs) == theirs
        assert _without_venv_activation(ours + "pytest", ()) == (
            ours + "pytest"
        )

    def test_echo_and_events_show_the_command_without_activation(
        self, tmp_path
    ):
        task_id = "test-activation-echo"
        queue = asyncio.Queue()
        task_locks[task_id] = TaskLock(id=task_id, queue=queue, human_input={})
        try:
            toolkit = TerminalToolkit(task_id)
            venv = tmp_path / "task" / ".venv"
            toolkit.cloned_env_path = str(venv)
            # Built the way CAMEL's shell_exec builds it on this system.
            if os.name == "nt":
                activate = os.path.join(venv, "Scripts", "activate.bat")
                launched = f'call "{activate}" && python -V'
            else:
                activate = os.path.join(venv, "bin", "activate")
                launched = f'. "{activate}" && python -V'
            log = tmp_path / "session.log"
            header = "--- Starting non-blocking session at Thu Dec 31 ---\n"

            toolkit._write_to_log(str(log), f"{header}> {launched}\n")
            # Process output is never rewritten, even when it looks alike.
            toolkit._write_to_log(
                str(log), f"> {launched}\n", preserve_chunk=True
            )

            assert log.read_text(encoding="utf-8") == (
                f"{header}> python -V\n\n> {launched}\n"
            )
            events = []
            while not queue.empty():
                events.append(queue.get_nowait())
            assert [(e.data, e.command_echo) for e in events] == [
                (header, True),
                ("> python -V\n", True),
                (f"> {launched}\n", False),
            ]
        finally:
            task_locks.pop(task_id, None)

    @pytest.mark.skipif(os.name == "nt", reason="POSIX process groups only")
    def test_process_group_force_kill_reaps_direct_child(self, monkeypatch):
        toolkit = TerminalToolkit.__new__(TerminalToolkit)
        process = MagicMock(pid=4321)
        sent_signals: list[signal.Signals] = []
        monkeypatch.setattr(
            terminal_toolkit_module,
            "_LOCAL_PROCESS_GROUP_GRACE_SECONDS",
            0,
        )
        monkeypatch.setattr(
            os,
            "killpg",
            lambda _process_group, sent_signal: sent_signals.append(
                sent_signal
            ),
        )
        monkeypatch.setattr(
            toolkit,
            "_process_group_exists",
            lambda _process_group: True,
        )

        toolkit._terminate_local_session(
            {"process": process, "eigent_process_group": process.pid}
        )

        assert sent_signals == [signal.SIGTERM, signal.SIGKILL]
        process.wait.assert_called_once_with(timeout=0)

    @pytest.mark.skipif(os.name == "nt", reason="POSIX process groups only")
    def test_kill_process_terminates_descendants_without_stream_deadlock(
        self, tmp_path
    ):
        task_id = "terminal-process-group-kill"
        task_locks[task_id] = TaskLock(
            id=task_id,
            queue=asyncio.Queue(),
            human_input={},
        )
        toolkit = TerminalToolkit(
            task_id,
            working_directory=str(tmp_path),
            session_logs_dir=str(tmp_path / "logs"),
            safe_mode=False,
        )
        process_group: int | None = None
        try:
            result = toolkit.shell_exec(
                command="sleep 30 & wait",
                id="descendant-holds-stdout",
                block=False,
            )
            assert "started" in result
            session = toolkit.shell_sessions["descendant-holds-stdout"]
            process_group = session["eigent_process_group"]
            assert session["command_history"] == ["sleep 30 & wait"]
            assert os.getpgid(session["process"].pid) == process_group

            started = time.monotonic()
            result = toolkit.shell_kill_process("descendant-holds-stdout")
            elapsed = time.monotonic() - started

            assert result == (
                "Process in session 'descendant-holds-stdout' "
                "has been terminated."
            )
            assert elapsed < 1.5
            assert session["running"] is False

            deadline = time.monotonic() + 1.0
            while time.monotonic() < deadline:
                try:
                    os.killpg(process_group, 0)
                except (PermissionError, ProcessLookupError):
                    break
                time.sleep(0.02)
            else:
                pytest.fail("terminal process group survived force kill")
        finally:
            if process_group is not None:
                try:
                    os.killpg(process_group, signal.SIGKILL)
                except (PermissionError, ProcessLookupError):
                    pass
            toolkit.cleanup(remove_venv=False)
            task_locks.pop(task_id, None)

    @pytest.mark.skipif(os.name == "nt", reason="POSIX shell command")
    @pytest.mark.parametrize(
        "options",
        [
            {"timeout": None},
            {"block": None},
            {"block": None, "timeout": None},
        ],
    )
    def test_null_options_run_a_blocking_command_with_the_defaults(
        self, tmp_path, options
    ):
        task_id = "terminal-null-options"
        task_locks[task_id] = TaskLock(
            id=task_id,
            queue=asyncio.Queue(),
            human_input={},
        )
        toolkit = TerminalToolkit(
            task_id,
            working_directory=str(tmp_path),
            session_logs_dir=str(tmp_path / "logs"),
            safe_mode=False,
        )
        try:
            result = toolkit.shell_exec(
                command="echo ran >> marker.txt; echo finished",
                id="null-options",
                **options,
            )

            # A blocking call returns the output, not a background session.
            assert result == "finished\n"
            assert (tmp_path / "marker.txt").read_text() == "ran\n"
            assert toolkit.shell_sessions["null-options"]["running"] is False
        finally:
            toolkit.cleanup(remove_venv=False)
            task_locks.pop(task_id, None)

    @pytest.mark.parametrize(
        ("program", "expected", "logged"),
        [
            pytest.param(
                "write(b'one\\r\\ntwo\\r\\n')",
                "one\ntwo\n",
                "one\ntwo\n",
                id="windows-lines",
            ),
            pytest.param(
                "write(b'not found\\r\\n'); sys.exit(1)",
                "Error: Command exited with code 1.\nnot found\n",
                "not found\n",
                id="failed-command",
            ),
            pytest.param(
                "write(b'one\\ntwo\\r'); time.sleep(0.5); "
                "write(b'\\nthree\\r\\n')",
                "one\ntwo\nthree\n",
                "one\ntwo\nthree\n",
                id="crlf-split-between-reads",
            ),
            pytest.param(
                "write(b'10%\\r'); time.sleep(0.5); "
                "write(b'50%\\r100%\\r\\ndone\\r')",
                "100%\ndone",
                "100%\ndone",
                id="progress-bar",
            ),
        ],
    )
    def test_output_with_carriage_returns_is_kept(
        self, tmp_path, monkeypatch, program, expected, logged
    ):
        """A Windows program ends each line in CRLF; none may be lost."""
        script = tmp_path / "program.py"
        script.write_text(
            "import sys, time\n"
            "def write(data):\n"
            "    sys.stdout.buffer.write(data)\n"
            "    sys.stdout.buffer.flush()\n"
            f"{program}\n",
            encoding="utf-8",
        )
        argv = [sys.executable, str(script)]
        command = (
            subprocess.list2cmdline(argv)
            if os.name == "nt"
            else shlex.join(argv)
        )
        live = []
        monkeypatch.setattr(
            terminal_toolkit_module,
            "_safe_put_queue",
            lambda _lock, event: live.append(event.data),
        )
        task_id = "terminal-carriage-returns"
        task_locks[task_id] = TaskLock(
            id=task_id,
            queue=asyncio.Queue(),
            human_input={},
        )
        toolkit = TerminalToolkit(
            task_id,
            working_directory=str(tmp_path),
            session_logs_dir=str(tmp_path / "logs"),
            safe_mode=False,
        )
        try:
            result = toolkit.shell_exec(command=command, id="carriage-returns")

            assert result == expected
            log_file = toolkit.shell_sessions["carriage-returns"]["log_file"]
            with open(log_file, encoding="utf-8") as log:
                assert log.read().endswith(f"{command}\n\n{logged}")
            assert "".join(live).endswith(f"{command}\n{logged}")
        finally:
            toolkit.cleanup(remove_venv=False)
            task_locks.pop(task_id, None)
