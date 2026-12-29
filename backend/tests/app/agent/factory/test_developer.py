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
import threading
import time
from unittest.mock import MagicMock, patch

import pytest

from app.agent.factory import developer_agent
from app.model.chat import Chat
from app.service.task import Agents

pytestmark = pytest.mark.unit


@pytest.mark.asyncio
async def test_developer_agent_creation(sample_chat_data):
    """Test developer_agent creates agent with development tools."""
    options = Chat(**sample_chat_data)

    # Setup task lock in the registry before calling agent function
    from app.service.task import task_locks

    mock_task_lock = MagicMock()
    task_locks[options.task_id] = mock_task_lock

    _mod = "app.agent.factory.developer"
    with (
        patch(f"{_mod}.agent_model") as mock_agent_model,
        patch(
            f"{_mod}.get_working_directory", return_value="/tmp/test_workdir"
        ),
        patch("asyncio.create_task"),
        patch(f"{_mod}.HumanToolkit") as mock_human_toolkit,
        patch(f"{_mod}.NoteTakingToolkit") as mock_note_toolkit,
        patch(f"{_mod}.ScreenshotToolkit") as mock_screenshot_toolkit,
        patch(f"{_mod}.TerminalToolkit") as mock_terminal_toolkit,
        patch(f"{_mod}.ToolkitMessageIntegration"),
    ):
        # Mock all toolkit instances
        mock_human_toolkit.get_can_use_tools.return_value = []
        mock_note_toolkit.return_value.get_tools.return_value = []
        mock_screenshot_toolkit.return_value.get_tools.return_value = []
        mock_terminal_toolkit.return_value.get_tools.return_value = []

        mock_agent = MagicMock()
        mock_agent_model.return_value = mock_agent

        result = await developer_agent(options)

        assert result is mock_agent
        mock_agent_model.assert_called_once()
        mock_screenshot_toolkit.assert_called_once_with(
            options.project_id,
            working_directory="/tmp/test_workdir",
            agent_name=Agents.developer_agent,
        )

        # Should have called with development-related tools
        call_args = mock_agent_model.call_args
        assert "developer_agent" in str(
            call_args[0][0]
        )  # agent_name (enum contains this value)
        tools_arg = call_args[0][3]  # tools argument
        assert isinstance(tools_arg, list)
        assert "Web Deploy Toolkit" not in call_args.kwargs["tool_names"]


@pytest.mark.asyncio
async def test_developer_agent_with_multiple_toolkits(sample_chat_data):
    """Test agent creation with multiple toolkits."""
    options = Chat(**sample_chat_data)

    # Setup task lock in the registry before calling agent function
    from app.service.task import task_locks

    mock_task_lock = MagicMock()
    task_locks[options.task_id] = mock_task_lock

    _mod = "app.agent.factory.developer"
    with (
        patch(f"{_mod}.agent_model") as mock_agent_model,
        patch(
            f"{_mod}.get_working_directory", return_value="/tmp/test_workdir"
        ),
        patch("asyncio.create_task"),
        patch(f"{_mod}.HumanToolkit") as mock_human_toolkit,
        patch(f"{_mod}.NoteTakingToolkit") as mock_note_toolkit,
        patch(f"{_mod}.ScreenshotToolkit") as mock_screenshot_toolkit,
        patch(f"{_mod}.TerminalToolkit") as mock_terminal_toolkit,
        patch(f"{_mod}.ToolkitMessageIntegration"),
    ):
        # Mock all toolkit instances
        mock_human_toolkit.get_can_use_tools.return_value = []
        mock_note_toolkit.return_value.get_tools.return_value = []
        mock_screenshot_toolkit.return_value.get_tools.return_value = []
        mock_terminal_toolkit.return_value.get_tools.return_value = []

        mock_agent = MagicMock()
        mock_agent_model.return_value = mock_agent

        result = await developer_agent(options)

        assert result is mock_agent


@pytest.mark.asyncio
async def test_developer_agent_builds_terminal_toolkit_off_the_event_loop(
    sample_chat_data,
):
    """Terminal venv setup must not stall other Sessions on the Brain loop."""
    options = Chat(**sample_chat_data)
    loop_thread = threading.get_ident()
    built_on = []

    def slow_terminal_toolkit(*args, **kwargs):
        built_on.append(threading.get_ident())
        time.sleep(0.5)
        toolkit = MagicMock()
        toolkit.get_tools.return_value = []
        return toolkit

    gaps = []

    async def heartbeat(stop: asyncio.Event):
        last = time.monotonic()
        while not stop.is_set():
            await asyncio.sleep(0.01)
            now = time.monotonic()
            gaps.append(now - last)
            last = now

    _mod = "app.agent.factory.developer"
    with (
        patch(f"{_mod}.agent_model"),
        patch(
            f"{_mod}.get_working_directory", return_value="/tmp/test_workdir"
        ),
        patch(f"{_mod}.HumanToolkit") as mock_human_toolkit,
        patch(f"{_mod}.NoteTakingToolkit"),
        patch(f"{_mod}.ScreenshotToolkit"),
        patch(f"{_mod}.SkillToolkit"),
        patch(f"{_mod}.SearchToolkit") as mock_search_toolkit,
        patch(f"{_mod}.TerminalToolkit", side_effect=slow_terminal_toolkit),
        patch(f"{_mod}.ToolkitMessageIntegration"),
    ):
        mock_human_toolkit.get_can_use_tools.return_value = []
        mock_search_toolkit.get_can_use_tools.return_value = []
        stop = asyncio.Event()
        ticker = asyncio.ensure_future(heartbeat(stop))
        try:
            await developer_agent(options)
        finally:
            stop.set()
            await ticker

    assert built_on and built_on[0] != loop_thread
    assert max(gaps) < 0.25
