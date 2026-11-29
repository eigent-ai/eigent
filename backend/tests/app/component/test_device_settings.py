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

from __future__ import annotations

import copy
import json
import logging
import os
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

from app.component import device_settings
from app.component.device_settings import (
    SAVED_VALUE_MARKER,
    DeviceSettingsError,
    fill_search_settings,
    fill_sub_agent_key,
    fill_tool_server_values,
    refresh_connector_values,
    use_account,
)
from app.component.environment import env
from app.remote_sub_agent.config import (
    ModelArkRemoteSubAgentConfig,
    RemoteSubAgentConfig,
)
from app.remote_sub_agent.provider_registry import (
    build_remote_sub_agent_provider,
)
from app.workspace_bundle import secrets as broker_client

SCOPE = "a" * 64
OTHER_SCOPE = "b" * 64
CAPABILITY = "c" * 43
VALUE = "unit-test-connector-value-0001"
ENV_VALUE = "unit-test-tool-value-0002"
KEY = "unit-test-agent-value-0003"
NAME = "UNIT_TEST_CONNECTOR_SETTING"


class _Desktop:
    """Stands in for the desktop app's private loopback channel."""

    def __init__(self, monkeypatch, answer):
        self.requests: list[dict] = []
        desktop = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                request = {
                    "path": self.path,
                    "authorization": self.headers.get("Authorization"),
                    "body": json.loads(self.rfile.read(length)),
                }
                desktop.requests.append(request)
                status, body = answer(request)
                encoded = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(encoded)))
                self.end_headers()
                self.wfile.write(encoded)

            def log_message(self, format, *args):
                return

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(
            target=self.server.serve_forever, daemon=True
        )
        self.thread.start()
        monkeypatch.setattr(
            broker_client,
            "_BROKER_ENDPOINT",
            f"http://127.0.0.1:{self.server.server_port}",
        )
        monkeypatch.setattr(broker_client, "_BROKER_CAPABILITY", CAPABILITY)

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)


class _Saved:
    """What the stand-in desktop app has saved, by account."""

    def __init__(self):
        self.connectors: dict[str, dict] = {
            SCOPE: {"values": {NAME: VALUE}, "runtime_names": [NAME]}
        }
        self.servers: dict[str, dict] = {
            "toolbox": {
                "env": {"TOOLBOX_TOKEN": ENV_VALUE},
                "server_url": "",
                "url": "",
            },
            "remote": {
                "env": {},
                "server_url": "https://mcp.example.test/mcp",
                "url": f"https://mcp.example.test/mcp?token={ENV_VALUE}",
            },
        }
        self.provider: dict | None = {
            "provider_name": "modelark_agents",
            "enabled": True,
            "api_key": KEY,
            "endpoint_url": "https://agents.example.test/api/v3",
            "agent_name": "agent-1",
            "config": {"environment_id": "env-1"},
        }

    def answer(self, request):
        body = request["body"]
        scope = body.get("account_scope")
        if request["path"] == device_settings.CONNECTOR_VALUES_PATH:
            return 200, self.connectors.get(
                scope, {"values": {}, "runtime_names": []}
            )
        if request["path"] == device_settings.TOOL_SERVERS_PATH:
            found = self.servers if scope == SCOPE else {}
            return 200, {
                "servers": {
                    key: found[key] for key in body["keys"] if key in found
                }
            }
        if self.provider is None or scope != SCOPE:
            return 404, {"error_code": "not_found"}
        return 200, {"provider": self.provider}


@pytest.fixture(autouse=True)
def _forget():
    device_settings.reset_for_tests()
    yield
    device_settings.reset_for_tests()


@pytest.fixture
def saved(monkeypatch):
    state = _Saved()
    desktop = _Desktop(monkeypatch, state.answer)
    state.requests = desktop.requests
    yield state
    desktop.close()


@pytest.fixture
def no_desktop(monkeypatch):
    monkeypatch.setattr(broker_client, "_BROKER_ENDPOINT", "")
    monkeypatch.setattr(broker_client, "_BROKER_CAPABILITY", "")


# ---- Connector settings ----


def test_a_run_reads_connector_settings_from_the_desktop_app(saved):
    assert env(NAME) is None

    assert refresh_connector_values(SCOPE) is True

    assert env(NAME) == VALUE
    # Libraries that read the process environment see the value too.
    assert os.environ[NAME] == VALUE
    assert saved.requests[0]["path"] == device_settings.CONNECTOR_VALUES_PATH
    assert saved.requests[0]["authorization"] == f"Bearer {CAPABILITY}"
    assert saved.requests[0]["body"] == {"account_scope": SCOPE}


def test_a_removed_setting_leaves_the_process_environment(saved):
    refresh_connector_values(SCOPE)
    saved.connectors[SCOPE] = {"values": {}, "runtime_names": []}

    refresh_connector_values(SCOPE)

    assert env(NAME) is None
    assert NAME not in os.environ


def test_another_account_does_not_inherit_the_values(saved):
    refresh_connector_values(SCOPE)

    refresh_connector_values(OTHER_SCOPE)

    assert env(NAME) is None
    assert NAME not in os.environ
    assert device_settings.active_account() == OTHER_SCOPE


def test_values_are_forgotten_when_the_next_account_cannot_be_read(
    saved, monkeypatch
):
    refresh_connector_values(SCOPE)
    monkeypatch.setattr(broker_client, "_BROKER_ENDPOINT", "")

    assert refresh_connector_values(OTHER_SCOPE) is False

    assert env(NAME) is None
    assert NAME not in os.environ


def test_a_setting_never_replaces_a_name_the_process_started_with(
    saved, monkeypatch
):
    monkeypatch.setenv("PATH", os.environ["PATH"])
    before = os.environ["PATH"]
    saved.connectors[SCOPE] = {
        "values": {"PATH": "overwritten", NAME: VALUE},
        "runtime_names": ["PATH", NAME],
    }

    refresh_connector_values(SCOPE)

    assert os.environ["PATH"] == before
    assert env("PATH") == before
    assert env(NAME) == VALUE


def test_only_values_that_tools_read_by_name_are_published(saved):
    saved.connectors[SCOPE] = {
        "values": {NAME: VALUE, "GOOGLE_API_KEY": "search-value"},
        "runtime_names": [NAME],
    }

    refresh_connector_values(SCOPE)

    assert env("GOOGLE_API_KEY") != "search-value"
    assert os.environ.get("GOOGLE_API_KEY") != "search-value"


def test_nothing_is_read_without_an_account_or_without_the_desktop_app(
    no_desktop,
):
    assert refresh_connector_values(None) is False
    assert refresh_connector_values("not-an-account") is False
    assert refresh_connector_values(SCOPE) is False
    assert env(NAME) is None


def test_values_never_reach_the_log(saved, caplog):
    caplog.set_level(logging.DEBUG)

    refresh_connector_values(SCOPE)
    env(NAME)

    assert VALUE not in caplog.text


def test_use_account_reads_only_when_the_account_changes(saved):
    use_account(SCOPE)
    use_account(SCOPE)
    use_account("")

    assert len(saved.requests) == 1
    assert env(NAME) == VALUE


# ---- Search settings of a run ----


def test_search_markers_are_replaced_by_saved_values(saved):
    saved.connectors[SCOPE] = {
        "values": {"GOOGLE_API_KEY": "search-value"},
        "runtime_names": [],
    }
    refresh_connector_values(SCOPE)

    assert fill_search_settings(
        {
            "QUERIT_ENABLED": "false",
            "GOOGLE_API_KEY": SAVED_VALUE_MARKER,
            "SEARCH_ENGINE_ID": SAVED_VALUE_MARKER,
        }
    ) == {"QUERIT_ENABLED": "false", "GOOGLE_API_KEY": "search-value"}


def test_search_settings_without_markers_pass_through():
    assert fill_search_settings(None) == {}
    assert fill_search_settings({"GOOGLE_API_KEY": "typed"}) == {
        "GOOGLE_API_KEY": "typed"
    }


# ---- Tool servers ----


def test_tool_server_markers_are_filled_on_a_copy(saved):
    refresh_connector_values(SCOPE)
    servers = {
        "toolbox": {
            "command": "npx",
            "env": {"TOOLBOX_TOKEN": SAVED_VALUE_MARKER, "REGION": "eu"},
        },
        "remote": {"url": "https://mcp.example.test/mcp"},
        "gateway": {"url": "https://gateway.example.test/mcp"},
        "plain": {"command": "uvx"},
    }
    before = copy.deepcopy(servers)

    filled = fill_tool_server_values(servers)

    assert filled["toolbox"]["env"] == {
        "TOOLBOX_TOKEN": ENV_VALUE,
        "REGION": "eu",
    }
    assert filled["remote"]["url"] == (
        f"https://mcp.example.test/mcp?token={ENV_VALUE}"
    )
    assert filled["gateway"] == before["gateway"]
    assert filled["plain"] is servers["plain"]
    # The request itself keeps its markers.
    assert servers == before
    assert saved.requests[-1]["body"] == {
        "account_scope": SCOPE,
        "keys": ["toolbox", "remote", "gateway"],
    }


def test_a_saved_address_is_not_given_to_another_address(saved):
    refresh_connector_values(SCOPE)

    filled = fill_tool_server_values(
        {"remote": {"url": "https://elsewhere.example.test/mcp"}}
    )

    assert filled["remote"]["url"] == "https://elsewhere.example.test/mcp"


def test_a_marker_is_never_handed_to_a_tool_server(saved, no_desktop):
    servers = {
        "toolbox": {"env": {"TOOLBOX_TOKEN": SAVED_VALUE_MARKER, "A": "b"}}
    }

    assert fill_tool_server_values(servers) == {"toolbox": {"env": {"A": "b"}}}


def test_a_marker_without_a_saved_value_is_left_out(saved):
    refresh_connector_values(SCOPE)

    filled = fill_tool_server_values(
        {"unknown": {"env": {"TOKEN": SAVED_VALUE_MARKER}}}
    )

    assert filled == {"unknown": {"env": {}}}


def test_servers_without_saved_values_are_not_looked_up(saved):
    refresh_connector_values(SCOPE)
    servers = {"plain": {"command": "uvx", "env": {"A": "b"}}}

    assert fill_tool_server_values(servers) is servers
    assert fill_tool_server_values({}) == {}
    assert len(saved.requests) == 1


# ---- Sub-agent providers ----


def _marked(**overrides):
    return {
        "api_key": SAVED_VALUE_MARKER,
        "base_url": "https://agents.example.test/api/v3",
        "agent_name": "agent-1",
        "environment_id": "env-1",
        **overrides,
    }


def test_a_sub_agent_marker_is_replaced_by_the_saved_key(saved):
    refresh_connector_values(SCOPE)
    config = _marked()

    filled = fill_sub_agent_key("modelark_agents", config)

    assert filled["api_key"] == KEY
    assert filled["agent_name"] == "agent-1"
    assert config["api_key"] == SAVED_VALUE_MARKER
    assert saved.requests[-1]["body"] == {
        "account_scope": SCOPE,
        "provider_name": "modelark_agents",
    }


def test_a_typed_sub_agent_key_is_used_as_it_is(saved):
    config = _marked(api_key="typed-key")

    assert fill_sub_agent_key("modelark_agents", config) is config
    assert saved.requests == []


def test_a_saved_sub_agent_key_stays_with_its_host(saved):
    refresh_connector_values(SCOPE)

    with pytest.raises(DeviceSettingsError) as error:
        fill_sub_agent_key(
            "modelark_agents",
            _marked(base_url="https://elsewhere.example.test/api/v3"),
        )

    assert KEY not in str(error.value)
    assert "different address" in str(error.value)


def test_a_missing_sub_agent_key_is_reported_without_a_value(saved):
    refresh_connector_values(SCOPE)
    saved.provider = None

    with pytest.raises(DeviceSettingsError) as error:
        fill_sub_agent_key("modelark_agents", _marked())

    assert "not saved on this device" in str(error.value)


def test_a_sub_agent_marker_needs_an_account():
    with pytest.raises(DeviceSettingsError):
        fill_sub_agent_key("modelark_agents", _marked())


def test_the_provider_is_built_with_the_saved_key(saved):
    refresh_connector_values(SCOPE)
    config = RemoteSubAgentConfig(
        enabled=True,
        provider="modelark_agents",
        modelark_agents=ModelArkRemoteSubAgentConfig(**_marked()),
    )

    provider = build_remote_sub_agent_provider(config)

    assert provider.api_key == KEY
    # The settings of the run still hold the marker, not the key.
    assert config.modelark_agents.api_key == SAVED_VALUE_MARKER
    assert KEY not in config.model_dump_json()


# ---- Where a run uses them ----


@pytest.mark.asyncio
async def test_tool_servers_start_with_saved_values_and_the_request_keeps_markers(
    saved, monkeypatch
):
    from unittest.mock import AsyncMock, MagicMock

    from app.agent import tools

    refresh_connector_values(SCOPE)
    request = {
        "mcpServers": {
            "toolbox": {
                "command": "npx",
                "env": {"TOOLBOX_TOKEN": SAVED_VALUE_MARKER},
            }
        }
    }
    started: dict = {}

    def fake_toolkit(config_dict, timeout):
        started.update(copy.deepcopy(config_dict))
        toolkit = MagicMock()
        toolkit.connect = AsyncMock()
        toolkit.get_tools.return_value = []
        return toolkit

    monkeypatch.setattr(tools, "MCPToolkit", fake_toolkit)

    await tools.get_mcp_tools(request)

    assert (
        started["mcpServers"]["toolbox"]["env"]["TOOLBOX_TOKEN"] == ENV_VALUE
    )
    assert request["mcpServers"]["toolbox"]["env"] == {
        "TOOLBOX_TOKEN": SAVED_VALUE_MARKER
    }


def test_a_run_gets_search_values_and_its_request_keeps_markers(saved):
    from pathlib import Path
    from types import SimpleNamespace

    from app.controller.chat_controller import _build_run_context
    from app.model.chat import Chat

    saved.connectors[SCOPE] = {
        "values": {"QUERIT_API_KEY": "search-value"},
        "runtime_names": [],
    }
    refresh_connector_values(SCOPE)
    data = Chat(
        task_id="task-1",
        project_id="project-1",
        question="hello",
        email="person@example.test",
        model_platform="openai",
        model_type="gpt-test",
        api_key="",
        device_account=SCOPE,
        search_config={
            "QUERIT_ENABLED": "true",
            "QUERIT_API_KEY": SAVED_VALUE_MARKER,
        },
    )
    frozen = SimpleNamespace(
        working_directory=Path("."),
        task_output_root=Path("."),
        binding_source=None,
        workdir_mode=None,
        base_snapshot_id=None,
    )
    request = SimpleNamespace(state=SimpleNamespace(), headers={})

    context = _build_run_context(data, frozen, request, Path("."))

    assert context.search_config == {
        "QUERIT_ENABLED": "true",
        "QUERIT_API_KEY": "search-value",
    }
    assert data.search_config["QUERIT_API_KEY"] == SAVED_VALUE_MARKER
