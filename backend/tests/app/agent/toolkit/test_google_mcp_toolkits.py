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

from app.agent.toolkit.google_drive_mcp_toolkit import GoogleDriveMCPToolkit
from app.agent.toolkit.google_gmail_mcp_toolkit import GoogleGmailMCPToolkit

pytestmark = pytest.mark.unit

EXACT_VERSION = re.compile(r"@?[^@\s]+@\d+\.\d+\.\d+")


def _launches(toolkit):
    """Command and arguments of each server the toolkit would start."""
    return [
        (client.config.command, list(client.config.args))
        for client in toolkit.clients
    ]


def test_google_drive_starts_only_an_exact_package_version():
    toolkit = GoogleDriveMCPToolkit("task", 10, "/tmp/gdrive-credentials")

    assert _launches(toolkit) == [
        ("npx", ["-y", "@modelcontextprotocol/server-gdrive@2025.1.14"])
    ]
    assert toolkit.clients[0].config.env == {
        "GDRIVE_CREDENTIALS_PATH": "/tmp/gdrive-credentials"
    }


def test_gmail_starts_an_exact_package_version():
    toolkit = GoogleGmailMCPToolkit("task", "/tmp/gmail-credentials", 10)

    [(command, args)] = _launches(toolkit._mcp_toolkit)
    assert command.endswith("bun")
    assert args[:2] == ["x", "-y"]
    assert EXACT_VERSION.fullmatch(args[2])
    assert args[2].startswith("@gongrzhe/server-gmail-autoauth-mcp@")
