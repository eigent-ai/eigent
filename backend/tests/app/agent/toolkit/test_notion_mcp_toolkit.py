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

import re

import pytest
from camel.toolkits.mcp_toolkit import MCPToolkit

from app.agent.toolkit.notion_mcp_toolkit import NotionMCPToolkit

pytestmark = pytest.mark.unit


def test_launch_arguments_name_an_exact_package_version(monkeypatch):
    captured = {}

    def record(self, *args, config_dict=None, **kwargs):
        captured.update(config_dict)

    monkeypatch.setattr(MCPToolkit, "__init__", record)

    NotionMCPToolkit("task")

    server = captured["mcpServers"]["notionMCP"]
    assert server["command"] == "npx"
    yes_flag, package, url = server["args"]
    assert yes_flag == "-y"
    assert re.fullmatch(r"mcp-remote@\d+\.\d+\.\d+", package)
    assert url == "https://mcp.notion.com/mcp"
