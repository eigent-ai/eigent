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

"""Without the desktop app, Chrome opens at the first browser action."""

from __future__ import annotations

import pytest

from app.agent.toolkit.hybrid_browser_toolkit import HybridBrowserToolkit
from app.utils import browser_launcher


@pytest.fixture
def launches(monkeypatch, tmp_path):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    monkeypatch.delenv("EIGENT_RUNTIME", raising=False)
    asked: list[int] = []

    def ensure(port, **_kwargs):
        asked.append(port)
        # 9222 is held by another program, so Chrome took 9223.
        return "http://127.0.0.1:9223"

    monkeypatch.setattr(
        browser_launcher, "ensure_cdp_browser_endpoint", ensure
    )
    return asked


def _toolkit(cdp_url: str) -> HybridBrowserToolkit:
    return HybridBrowserToolkit(
        "project-1", cdp_url=cdp_url, cdp_keep_current_page=True
    )


@pytest.mark.asyncio
async def test_the_toolkit_connects_to_the_port_chrome_got(launches):
    toolkit = _toolkit("http://localhost:9222")

    await toolkit._open_own_browser_if_needed()

    assert launches == [9222]
    assert toolkit._ws_config["cdpUrl"] == "http://127.0.0.1:9223"


@pytest.mark.asyncio
async def test_a_connected_toolkit_does_not_look_again(launches):
    toolkit = _toolkit("http://localhost:9222")
    toolkit._ws_wrapper = object()

    await toolkit._open_own_browser_if_needed()

    assert launches == []


@pytest.mark.asyncio
async def test_the_app_and_remote_browsers_are_left_alone(
    launches, monkeypatch
):
    await _toolkit("http://browser-host:9222")._open_own_browser_if_needed()
    monkeypatch.setenv("EIGENT_RUNTIME", "electron")
    await _toolkit("http://localhost:9222")._open_own_browser_if_needed()

    assert launches == []
