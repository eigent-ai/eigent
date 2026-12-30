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

from types import SimpleNamespace
from unittest.mock import MagicMock

import app.agent.toolkit.terminal_toolkit as terminal_toolkit_module
from app.agent.toolkit.terminal_toolkit import (
    TerminalToolkit,
    _isolated_local_command,
)
from app.service.task import (
    Action,
    ActionTerminalData,
    process_task,
    terminal_event_payload,
)


def test_terminal_output_uses_threadsafe_tasklock_queue(monkeypatch):
    """Terminal output must not leave a coroutine owned by a worker thread."""
    task_lock = MagicMock()
    safe_put_queue = MagicMock()
    monkeypatch.setattr(
        terminal_toolkit_module,
        "get_task_lock_if_exists",
        lambda _task_id: task_lock,
    )
    monkeypatch.setattr(
        terminal_toolkit_module,
        "_safe_put_queue",
        safe_put_queue,
    )
    toolkit = object.__new__(TerminalToolkit)
    toolkit.api_task_id = "project-1"
    token = process_task.set("subtask-1")

    try:
        toolkit._update_terminal_output("hello")
    finally:
        process_task.reset(token)

    safe_put_queue.assert_called_once()
    assert safe_put_queue.call_args.args[0] is task_lock
    event = safe_put_queue.call_args.args[1]
    assert event.action == Action.terminal
    assert event.process_task_id == "subtask-1"
    assert event.data == "hello"
    task_lock.put_queue.assert_not_called()


def test_terminal_reader_after_task_removal_does_not_raise(monkeypatch):
    monkeypatch.setattr(
        terminal_toolkit_module, "get_task_lock_if_exists", lambda _: None
    )
    toolkit = object.__new__(TerminalToolkit)
    toolkit.api_task_id = "removed-project"
    toolkit._update_terminal_output("late output")


def _capture_terminal_events(monkeypatch):
    events = []
    monkeypatch.setattr(
        terminal_toolkit_module,
        "get_task_lock_if_exists",
        lambda _task_id: MagicMock(),
    )
    monkeypatch.setattr(
        terminal_toolkit_module,
        "_safe_put_queue",
        lambda _task_lock, event: events.append(event),
    )
    monkeypatch.setattr(
        terminal_toolkit_module,
        "get_current_tool_checkpoint",
        lambda: SimpleNamespace(tool_call_id="call-1"),
    )
    toolkit = object.__new__(TerminalToolkit)
    toolkit.api_task_id = "project-1"
    return toolkit, events


def test_terminal_events_name_their_call_and_mark_the_command(
    monkeypatch, tmp_path
):
    toolkit, events = _capture_terminal_events(monkeypatch)
    log_file = str(tmp_path / "session.log")
    command = "python3 - <<'PY'\nprint('> quoted')\nPY"

    toolkit._write_to_log(
        log_file,
        "--- Starting non-blocking session at Tue Dec 29 20:00:00 2026 ---\n"
        f"> {_isolated_local_command(command)}\n",
    )
    toolkit._write_to_log(
        log_file, "> quoted\nno newline", preserve_chunk=True
    )
    toolkit._update_terminal_output("", log_file=log_file, final=True)

    assert [
        (event.data, event.command_echo, event.tool_call_id)
        for event in events
    ] == [
        (
            "--- Starting non-blocking session at Tue Dec 29 20:00:00 2026 "
            "---\n",
            True,
            "call-1",
        ),
        ("> python3 - <<'PY'\n", True, "call-1"),
        ("print('> quoted')\n", True, "call-1"),
        ("PY\n", True, "call-1"),
        ("> quoted\n", False, "call-1"),
        ("no newline", False, "call-1"),
    ]


def test_prompt_waiting_for_input_stays_output(monkeypatch, tmp_path):
    toolkit, events = _capture_terminal_events(monkeypatch)
    log_file = str(tmp_path / "session.log")

    toolkit._write_to_log(log_file, "Name? ", preserve_chunk=True)
    toolkit._write_to_log(log_file, "> Ada\nLovelace\n")

    assert [(event.data, event.command_echo) for event in events] == [
        ("Name? > Ada\n", False),
        ("Lovelace\n", True),
    ]


def test_terminal_payload_only_adds_known_call_facts():
    plain = ActionTerminalData(process_task_id="task-1", data="hello\n")
    echo = ActionTerminalData(
        process_task_id="task-1",
        data="> ls\n",
        tool_call_id="call-1",
        command_echo=True,
    )

    assert terminal_event_payload(plain) == {
        "output": "hello\n",
        "process_task_id": "task-1",
    }
    assert terminal_event_payload(echo) == {
        "output": "> ls\n",
        "process_task_id": "task-1",
        "tool_call_id": "call-1",
        "command_echo": True,
    }
