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

import json
import logging
import subprocess
import threading
import time

import pytest

from app.utils import browser_launcher
from app.utils.browser_launcher import (
    _is_supported_cdp_version,
    has_eigent_embedded_browser_target,
    normalize_cdp_url,
    unused_eigent_embedded_browser_target_urls,
)


class _FakeWebSocket:
    def __init__(self, response: dict):
        self.response = response
        self.sent: dict | None = None

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return None

    def send(self, message: str):
        self.sent = json.loads(message)

    def recv(self, timeout: int):
        assert timeout == 2
        return json.dumps(self.response)


@pytest.mark.unit
def test_normalize_cdp_url_accepts_host_port_without_scheme():
    assert normalize_cdp_url("worker-17:9333") == (
        "http://worker-17:9333",
        "worker-17",
        9333,
    )


@pytest.mark.unit
def test_normalize_cdp_url_accepts_bare_port():
    assert normalize_cdp_url("9333") == (
        "http://127.0.0.1:9333",
        "127.0.0.1",
        9333,
    )


@pytest.mark.unit
def test_embedded_browser_target_requires_eigent_owned_webview(monkeypatch):
    class _Response:
        status_code = 200

        @staticmethod
        def json():
            return [
                {"type": "page", "url": "http://localhost:5173/"},
                {
                    "type": "page",
                    "url": "about:blank#eigent-browser-toolkit=1",
                },
            ]

    monkeypatch.setattr("httpx.get", lambda *args, **kwargs: _Response())

    assert has_eigent_embedded_browser_target("http://127.0.0.1:9222")
    assert has_eigent_embedded_browser_target(
        "http://127.0.0.1:9222",
        "about:blank#eigent-browser-toolkit=1",
    )
    assert not has_eigent_embedded_browser_target(
        "http://127.0.0.1:9222",
        "about:blank#eigent-browser-toolkit=2",
    )


@pytest.mark.unit
def test_embedded_browser_target_rejects_main_renderer_only(monkeypatch):
    class _Response:
        status_code = 200

        @staticmethod
        def json():
            return [
                {"type": "page", "url": "http://localhost:5173/"},
                {
                    "type": "other",
                    "url": "about:blank#eigent-browser-toolkit=1",
                },
            ]

    monkeypatch.setattr("httpx.get", lambda *args, **kwargs: _Response())

    assert not has_eigent_embedded_browser_target("http://127.0.0.1:9222")


@pytest.mark.unit
def test_unused_embedded_targets_leave_out_pages_already_opened(monkeypatch):
    class _Response:
        status_code = 200

        @staticmethod
        def json():
            return [
                {"type": "page", "url": "http://localhost:5173/"},
                # A WebView an earlier Task opened a page in.
                {"type": "page", "url": "https://www.python.org/"},
                {
                    "type": "page",
                    "url": "about:blank#eigent-browser-toolkit=2",
                },
                {
                    "type": "other",
                    "url": "about:blank#eigent-browser-toolkit=3",
                },
            ]

    monkeypatch.setattr("httpx.get", lambda *args, **kwargs: _Response())

    assert unused_eigent_embedded_browser_target_urls(
        "http://127.0.0.1:9222"
    ) == {"about:blank#eigent-browser-toolkit=2"}


@pytest.mark.unit
def test_unused_embedded_targets_are_unknown_when_not_listed(monkeypatch):
    def refuse(*args, **kwargs):
        raise OSError("connection refused")

    monkeypatch.setattr("httpx.get", refuse)

    assert (
        unused_eigent_embedded_browser_target_urls("http://127.0.0.1:9222")
        is None
    )
    # Never list a browser on another machine.
    assert (
        unused_eigent_embedded_browser_target_urls("http://10.0.0.5:9222")
        is None
    )


@pytest.mark.unit
def test_supported_cdp_version_requires_context_management(monkeypatch):
    fake_ws = _FakeWebSocket({"id": 1, "result": {}})
    monkeypatch.setattr(
        "websockets.sync.client.connect",
        lambda *args, **kwargs: fake_ws,
    )

    assert _is_supported_cdp_version(
        {
            "Browser": "Chrome/147.0.7727.102",
            "User-Agent": "Chrome/147.0.7727.102",
            "webSocketDebuggerUrl": "ws://127.0.0.1:9223/devtools/browser/id",
        },
        "http://127.0.0.1:9223",
    )
    assert fake_ws.sent == {
        "id": 1,
        "method": "Browser.setDownloadBehavior",
        "params": {"behavior": "default"},
    }


@pytest.mark.unit
def test_supported_cdp_version_rejects_context_management_error(monkeypatch):
    fake_ws = _FakeWebSocket(
        {
            "id": 1,
            "error": {
                "code": -32000,
                "message": "Browser context management is not supported.",
            },
        }
    )
    monkeypatch.setattr(
        "websockets.sync.client.connect",
        lambda *args, **kwargs: fake_ws,
    )

    assert not _is_supported_cdp_version(
        {
            "Browser": "Chrome/147.0.7727.102",
            "User-Agent": "Chrome/147.0.7727.102",
            "webSocketDebuggerUrl": "ws://127.0.0.1:9222/devtools/browser/id",
        },
        "http://127.0.0.1:9222",
    )


class _FakeBrowser:
    """A launched browser process: exits at once, or runs until stopped."""

    _next_pid = 1000

    def __init__(self, *, exit_code: int | None = None):
        _FakeBrowser._next_pid += 1
        self.pid = _FakeBrowser._next_pid
        self._exit_code = exit_code
        self.terminated = False

    def poll(self):
        return self._exit_code

    def terminate(self):
        self.terminated = True
        self._exit_code = -15

    def kill(self):
        self.terminate()

    def wait(self, timeout=None):
        if self._exit_code is None:
            raise subprocess.TimeoutExpired("chrome", timeout)
        return self._exit_code


@pytest.fixture
def launcher(monkeypatch):
    """No real browser, sockets or HTTP: every port starts out free."""

    monkeypatch.setattr(
        browser_launcher, "_shutdown_requested", threading.Event()
    )
    monkeypatch.delenv("EIGENT_BRAIN_LAUNCH_BROWSER", raising=False)
    monkeypatch.setattr(browser_launcher, "CDP_READY_POLL_SECONDS", 0.01)
    monkeypatch.setattr(browser_launcher, "CDP_READY_TIMEOUT_SECONDS", 0.3)
    monkeypatch.setattr(
        browser_launcher, "_find_chrome_executable", lambda: "/fake/chrome"
    )

    class State:
        busy_ports: set[int] = set()
        cdp_ports: set[int] = set()
        launches: list[int] = []
        browsers: list[_FakeBrowser] = []
        # What the next launched browser does: "exit", "hang" or "ready".
        behaviour = "exit"

    state = State()
    state.busy_ports = set()
    state.cdp_ports = set()
    state.launches = []
    state.browsers = []

    def launch(executable, port, user_data_dir):
        state.launches.append(port)
        if state.behaviour == "exit":
            browser = _FakeBrowser(exit_code=1)
        else:
            browser = _FakeBrowser()
            if state.behaviour == "ready":
                state.cdp_ports.add(port)
        state.browsers.append(browser)
        return browser

    monkeypatch.setattr(browser_launcher, "_launch_browser", launch)
    monkeypatch.setattr(
        browser_launcher,
        "_is_cdp_available",
        lambda port: port in state.cdp_ports,
    )
    monkeypatch.setattr(
        browser_launcher,
        "_is_port_in_use",
        lambda port: port in state.busy_ports or port in state.cdp_ports,
    )
    return state


@pytest.mark.unit
def test_a_browser_that_cannot_start_is_not_retried_on_other_ports(launcher):
    """No display, for example: Chrome exits at once on every port."""

    started = time.monotonic()
    endpoint = browser_launcher.ensure_cdp_browser_endpoint(9222)

    assert endpoint is None
    assert launcher.launches == [9222]
    assert time.monotonic() - started < 0.25


@pytest.mark.unit
def test_a_browser_that_never_opens_cdp_is_stopped_and_not_retried(launcher):
    launcher.behaviour = "hang"

    assert browser_launcher.ensure_cdp_browser_endpoint(9222) is None

    assert launcher.launches == [9222]
    assert launcher.browsers[0].terminated


@pytest.mark.unit
def test_an_occupied_port_still_moves_the_launch_to_the_next_port(launcher):
    launcher.behaviour = "ready"
    launcher.busy_ports = {9222, 9223}

    endpoint = browser_launcher.ensure_cdp_browser_endpoint(9222)

    assert endpoint == "http://127.0.0.1:9224"
    assert launcher.launches == [9224]
    assert not launcher.browsers[0].terminated


@pytest.mark.unit
def test_shutdown_stops_a_launch_in_progress_and_its_browser(launcher):
    launcher.behaviour = "hang"
    browser_launcher.CDP_READY_TIMEOUT_SECONDS = 30.0
    result: list[str | None] = []
    worker = threading.Thread(
        target=lambda: result.append(
            browser_launcher.ensure_cdp_browser_endpoint(9222)
        )
    )
    worker.start()
    deadline = time.monotonic() + 5
    while not launcher.launches and time.monotonic() < deadline:
        time.sleep(0.01)

    browser_launcher.cancel_browser_launches()
    worker.join(timeout=2)

    assert not worker.is_alive()
    assert result == [None]
    assert launcher.launches == [9222]
    assert launcher.browsers[0].terminated


@pytest.mark.unit
def test_nothing_is_launched_after_shutdown(launcher):
    launcher.behaviour = "ready"
    browser_launcher.cancel_browser_launches()

    assert browser_launcher.ensure_cdp_browser_endpoint(9222) is None
    assert browser_launcher.ensure_cdp_browser_available(9222) is False
    assert launcher.launches == []


@pytest.mark.unit
def test_with_auto_launch_off_an_existing_browser_is_still_found(
    launcher, monkeypatch
):
    monkeypatch.setenv("EIGENT_BRAIN_LAUNCH_BROWSER", "false")
    launcher.cdp_ports = {9230}

    endpoint = browser_launcher.ensure_cdp_browser_endpoint(9222)

    assert endpoint == "http://127.0.0.1:9230"
    assert launcher.launches == []


@pytest.mark.unit
def test_looking_for_a_browser_launches_none(launcher, caplog):
    launcher.behaviour = "ready"

    with caplog.at_level(logging.INFO, logger="browser_launcher"):
        assert (
            browser_launcher.ensure_cdp_browser_endpoint(9222, launch=False)
            is None
        )

    assert launcher.launches == []
    # No browser open yet is normal for a Task that does not browse.
    assert not [r for r in caplog.records if r.levelno >= logging.ERROR]


@pytest.mark.unit
def test_stopping_closes_only_the_browsers_this_eigent_launched(
    launcher, monkeypatch
):
    monkeypatch.setattr(browser_launcher, "_launched_browsers", [])
    launcher.behaviour = "ready"
    launcher.cdp_ports = {9230}  # a Chrome someone else started

    assert (
        browser_launcher.ensure_cdp_browser_endpoint(9222)
        == "http://127.0.0.1:9222"
    )
    (ours,) = launcher.browsers

    browser_launcher.close_launched_browsers()

    assert ours.terminated
    assert browser_launcher._launched_browsers == []
    # Nothing else was started or stopped.
    assert launcher.launches == [9222]
