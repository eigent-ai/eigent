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

"""The browser logs stay out of the backend's working folder.

In the packaged Mac app that folder is inside the signed bundle, where two
new log files broke the signature after the first browser Task.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from camel.toolkits.hybrid_browser_toolkit.ws_wrapper import (
    WebSocketBrowserWrapper,
)

from app.agent.toolkit.hybrid_browser_toolkit import HybridBrowserToolkit


@pytest.fixture
def home(monkeypatch, tmp_path):
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    monkeypatch.setattr(Path, "home", lambda: home)
    # The working folder, as the bundle's backend folder was.
    working = tmp_path / "Eigent.app" / "Contents" / "Resources" / "backend"
    working.mkdir(parents=True)
    monkeypatch.chdir(working)
    return home


def _toolkit(**options) -> HybridBrowserToolkit:
    return HybridBrowserToolkit(
        "project-1",
        cdp_url="http://localhost:9222",
        cdp_keep_current_page=True,
        browser_log_to_file=True,
        session_id="s1",
        **options,
    )


def test_the_logs_go_under_eigent_home(home):
    toolkit = _toolkit()
    wrapper = WebSocketBrowserWrapper(toolkit._ws_config)

    log_dir = home / ".eigent" / "browser_logs"
    assert toolkit._ws_config["log_dir"] == str(log_dir)
    assert Path(wrapper.log_file_path).parent == log_dir
    assert Path(wrapper.ts_log_file_path).parent == log_dir
    assert not Path("browser_log").exists()
    assert list(Path.cwd().iterdir()) == []


def test_a_given_log_folder_is_kept(home, tmp_path):
    chosen = tmp_path / "chosen"

    toolkit = _toolkit(log_dir=str(chosen))

    assert toolkit._ws_config["log_dir"] == str(chosen)


def test_a_clone_keeps_the_folder(home):
    clone = _toolkit().clone_for_new_session("s2")

    assert clone._ws_config["log_dir"] == str(
        home / ".eigent" / "browser_logs"
    )


def test_no_folder_without_file_logs(home):
    toolkit = HybridBrowserToolkit(
        "project-1",
        cdp_url="http://localhost:9222",
        cdp_keep_current_page=True,
    )

    WebSocketBrowserWrapper(toolkit._ws_config)

    assert not (home / ".eigent" / "browser_logs").exists()
    assert list(Path.cwd().iterdir()) == []
