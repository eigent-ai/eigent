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

"""The first browser setup must not stop Eigent from answering requests."""

from __future__ import annotations

import asyncio
import threading
import time

import pytest

from app.agent.toolkit import hybrid_browser_toolkit
from app.agent.toolkit.hybrid_browser_toolkit import (
    HybridBrowserToolkit,
    WebSocketBrowserWrapper,
)


class _SetupDone(Exception):
    """Ends the browser start once its setup has returned."""


@pytest.fixture
def setup(monkeypatch):
    """CAMEL's setup, blocking its thread the way ``npm install`` does."""

    class Setup:
        started = threading.Event()
        finish = threading.Event()
        running = 0
        overlapped = False
        calls = 0

    state = Setup()

    async def blocking_setup(_ts_dir: str) -> tuple[str, str]:
        state.calls += 1
        state.running += 1
        state.overlapped |= state.running > 1
        state.started.set()
        state.finish.wait(10)
        state.running -= 1
        raise _SetupDone

    async def no_cleanup(_self) -> None:
        return None

    # Without this wiring the tests below would run the real npm install.
    assert (
        hybrid_browser_toolkit.camel_ws_wrapper.check_and_install_dependencies
        is hybrid_browser_toolkit._set_up_browser_in_a_thread
    )
    monkeypatch.setattr(
        hybrid_browser_toolkit, "_camel_browser_setup", blocking_setup
    )
    monkeypatch.setattr(
        WebSocketBrowserWrapper, "_cleanup_existing_processes", no_cleanup
    )
    yield state
    state.finish.set()


async def _until_started(setup) -> None:
    assert await asyncio.to_thread(setup.started.wait, 5)


@pytest.mark.asyncio
async def test_the_event_loop_keeps_running_during_the_setup(setup):
    start = asyncio.create_task(WebSocketBrowserWrapper({}).start())
    await _until_started(setup)

    # Only a free loop gets here while the setup is still blocked.
    await asyncio.sleep(0)
    assert not start.done()

    setup.finish.set()
    with pytest.raises(_SetupDone):
        await start


@pytest.mark.asyncio
async def test_a_stopped_task_does_not_let_two_setups_overlap(setup):
    first = asyncio.create_task(WebSocketBrowserWrapper({}).start())
    await _until_started(setup)
    first.cancel()
    with pytest.raises(asyncio.CancelledError):
        await first

    second = asyncio.create_task(WebSocketBrowserWrapper({}).start())
    await asyncio.sleep(0.2)
    assert setup.calls == 1 and not second.done()

    setup.finish.set()
    with pytest.raises(_SetupDone):
        await second
    assert setup.calls == 2 and not setup.overlapped


@pytest.mark.asyncio
async def test_a_second_session_outwaits_a_long_first_setup(monkeypatch):
    """The first setup can take longer than the wait for a shared browser."""

    setups: list[str] = []

    async def first_one_is_slow(ts_dir: str) -> tuple[str, str]:
        setups.append(ts_dir)
        if len(setups) == 1:
            time.sleep(0.6)
        return "npm", "node"

    class Pool:
        async def get_connection(self, _session_id, _config):
            wrapper = WebSocketBrowserWrapper({})
            # What CAMEL does first when it starts a connection.
            await hybrid_browser_toolkit._set_up_browser_in_a_thread(
                wrapper.ts_dir
            )
            wrapper.websocket = object()
            wrapper._eigent_interim_shared_browser_primed = True
            return wrapper

    monkeypatch.setattr(
        hybrid_browser_toolkit, "_camel_browser_setup", first_one_is_slow
    )
    monkeypatch.setattr(
        hybrid_browser_toolkit, "_browser_set_up", threading.Event()
    )
    monkeypatch.setattr(
        hybrid_browser_toolkit, "websocket_connection_pool", Pool()
    )
    monkeypatch.setenv("BROWSER_BRINGUP_LOCK_TIMEOUT_SECONDS", "0.2")
    sessions = [
        HybridBrowserToolkit(
            "project-1", cdp_url="http://browser-host:9222", session_id=name
        )
        for name in ("one", "two")
    ]

    await asyncio.gather(*(s._ensure_ws_wrapper() for s in sessions))

    assert all(s._ws_wrapper is not None for s in sessions)
    # Every setup is for the folder CAMEL starts its browser server from.
    assert len(set(setups)) == 1
