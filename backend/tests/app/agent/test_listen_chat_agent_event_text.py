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

"""Event text for tool calls that listen_toolkit does not wrap."""

import asyncio
import json
from inspect import Parameter, Signature
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from camel.agents._types import ToolCallRequest
from camel.toolkits import FunctionTool

from app.agent import listen_chat_agent
from app.agent.listen_chat_agent import ListenChatAgent
from app.utils.listen.toolkit_listen import MASK, MAX_LENGTH

pytestmark = pytest.mark.unit

# Made-up values, assembled from parts.
_UUID = "-".join(["0a1b2c3d", "4e5f", "6a7b", "8c9d", "0e1f2a3b4c5d"])
UUID_VALUE = "sk" + "-" + _UUID
LONG_VALUE = "sk" + "-" + "proj" + "-" + "Ab1" * 10
CLOUD_ID_VALUE = "AK" + "IA" + "ABCDEFGH" + "12345678"


def _schema(name, *parameters):
    return {
        "type": "function",
        "function": {
            "name": name,
            "description": "Look up a record.",
            "parameters": {
                "type": "object",
                "properties": {
                    parameter: {"type": "string", "description": parameter}
                    for parameter in parameters
                },
                "required": list(parameters),
            },
        },
    }


def _mcp_style_tool(result, received, parameters=("query", "api_key")):
    """A tool shaped like the ones CAMEL builds for an MCP server."""

    async def async_call(**kwargs):
        received.append(kwargs)
        return result

    def lookup_record(**kwargs):
        received.append(kwargs)
        return result

    lookup_record.async_call = async_call
    lookup_record.__signature__ = Signature(
        [
            Parameter(name, Parameter.KEYWORD_ONLY, annotation=str)
            for name in parameters
        ]
    )
    return FunctionTool(
        lookup_record,
        openai_tool_schema=_schema("lookup_record", *parameters),
    )


def _plain_function_tool(result, received):
    def lookup_record(query: str, api_key: str):
        received.append({"query": query, "api_key": api_key})
        return result

    return FunctionTool(
        lookup_record,
        openai_tool_schema=_schema("lookup_record", "query", "api_key"),
    )


@pytest.fixture
def run_tool(monkeypatch):
    """Run one tool call through the agent and return (result, messages)."""
    lock = SimpleNamespace(put_queue=AsyncMock())
    monkeypatch.setattr(listen_chat_agent, "get_task_lock", lambda _id: lock)
    monkeypatch.setattr(
        listen_chat_agent, "prepare_tool_checkpoint", lambda **_: MagicMock()
    )
    monkeypatch.setattr(
        listen_chat_agent, "authorize_tool_checkpoint", AsyncMock()
    )
    monkeypatch.setattr(
        listen_chat_agent, "dispatch_tool_checkpoint", MagicMock()
    )
    monkeypatch.setattr(
        listen_chat_agent, "finish_tool_checkpoint", MagicMock()
    )
    # The events are read from the put_queue calls; nothing consumes them.
    monkeypatch.setattr(
        listen_chat_agent,
        "_schedule_async_task",
        lambda coroutine: coroutine.close(),
    )

    def run(tool, arguments, asynchronous):
        agent = object.__new__(ListenChatAgent)
        agent._internal_tools = {tool.get_function_name(): tool}
        agent.api_task_id = "project-1"
        agent.agent_name = "test_agent"
        agent.process_task_id = "task-1"
        agent.mask_tool_output = False
        agent._secure_result_store = {}
        agent._record_tool_calling = MagicMock(
            side_effect=lambda name, args, result, *a, **kw: result
        )
        request = ToolCallRequest(
            tool_name=tool.get_function_name(),
            args=arguments,
            tool_call_id="call-1",
        )
        if asynchronous:
            result = asyncio.run(agent._aexecute_tool(request))
        else:
            result = agent._execute_tool(request)
        events = [call.args[0] for call in lock.put_queue.call_args_list]
        assert [event.action.value for event in events] == [
            "activate_toolkit",
            "deactivate_toolkit",
        ]
        assert {event.data["method_name"] for event in events} == {
            tool.get_function_name()
        }
        return result, [event.data["message"] for event in events]

    return run


@pytest.mark.parametrize("asynchronous", [False, True])
@pytest.mark.parametrize("make_tool", [_mcp_style_tool, _plain_function_tool])
def test_unwrapped_tool_events_are_masked_and_values_are_kept(
    run_tool, make_tool, asynchronous
):
    arguments = {"query": f"find {UUID_VALUE}", "api_key": "plain-value-1"}
    tool_result = f"record {LONG_VALUE}\nowner {CLOUD_ID_VALUE}"
    received = []

    result, messages = run_tool(
        make_tool(tool_result, received), dict(arguments), asynchronous
    )

    assert received == [arguments]
    assert result == tool_result
    activate, deactivate = messages
    assert json.loads(activate) == {"query": f"find {MASK}", "api_key": MASK}
    assert deactivate == f"record {MASK}\nowner {MASK}"


@pytest.mark.parametrize("asynchronous", [False, True])
def test_unwrapped_tool_result_that_is_not_text_is_masked(
    run_tool, asynchronous
):
    arguments = {"query": "plain text", "api_key": UUID_VALUE}
    tool_result = {"value": UUID_VALUE, "rows": ["r" * 600]}
    received = []

    result, messages = run_tool(
        _mcp_style_tool(tool_result, received), dict(arguments), asynchronous
    )

    assert received == [arguments]
    assert result == {"value": UUID_VALUE, "rows": ["r" * 600]}
    activate, deactivate = messages
    assert json.loads(activate) == {"query": "plain text", "api_key": MASK}
    shown = repr({"value": MASK, "rows": ["r" * 600]})
    assert deactivate == (
        f"{shown[:MAX_LENGTH]}... "
        f"(truncated, total length: {len(shown)} chars)"
    )


@pytest.mark.parametrize("asynchronous", [False, True])
def test_unwrapped_tool_text_without_masked_values_is_not_changed(
    run_tool, asynchronous
):
    arguments = {"query": f"open task-{_UUID}", "note": "café"}
    tool_result = "t" * 1200 + f" task-{_UUID}"
    received = []

    result, messages = run_tool(
        _mcp_style_tool(tool_result, received, ("query", "note")),
        dict(arguments),
        asynchronous,
    )

    assert received == [arguments]
    assert result == tool_result
    assert messages == [json.dumps(arguments, ensure_ascii=False), tool_result]


@pytest.mark.parametrize("asynchronous", [False, True])
def test_unwrapped_tool_argument_named_key_is_shown(run_tool, asynchronous):
    arguments = {"key": "Enter", "file_key": "plain-value-1"}
    received = []

    result, messages = run_tool(
        _mcp_style_tool("pressed", received, ("key", "file_key")),
        dict(arguments),
        asynchronous,
    )

    assert received == [arguments]
    assert result == "pressed"
    assert json.loads(messages[0]) == {"key": "Enter", "file_key": MASK}
    assert messages[1] == "pressed"
