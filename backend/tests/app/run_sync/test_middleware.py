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
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from app.run_sync import middleware, runtime

HOSTED_SERVER = "https://dev.eigent.ai"


@pytest.fixture
def run_sync_server(monkeypatch):
    """Name the one server that may receive Task records."""

    def name(value: str | None) -> None:
        if value is None:
            monkeypatch.delenv(runtime.RUN_SYNC_SERVER_ENV, raising=False)
        else:
            monkeypatch.setenv(runtime.RUN_SYNC_SERVER_ENV, value)
        runtime._run_sync_server.cache_clear()

    name(None)
    yield name
    runtime._run_sync_server.cache_clear()


@pytest.mark.asyncio
async def test_authorized_traffic_uses_process_owned_desktop_identity(
    monkeypatch,
):
    configure = Mock(return_value=True)
    monkeypatch.setattr(
        middleware, "configure_default_cloud_sync_worker", configure
    )
    response = object()
    call_next = AsyncMock(return_value=response)
    request = SimpleNamespace(
        headers={"authorization": "Bearer cloud-token"},
        url=SimpleNamespace(path="/chat"),
    )

    result = await middleware.cloud_sync_configuration_middleware(
        request, call_next
    )

    assert result is response
    configure.assert_called_once_with(
        server_url=None,
        authorization="Bearer cloud-token",
        desktop_instance_id=None,
    )
    call_next.assert_awaited_once_with(request)


@pytest.mark.asyncio
async def test_unauthorized_traffic_does_not_configure_cloud_sync(monkeypatch):
    configure = Mock()
    monkeypatch.setattr(
        middleware, "configure_default_cloud_sync_worker", configure
    )
    call_next = AsyncMock(return_value=object())
    request = SimpleNamespace(headers={}, url=SimpleNamespace(path="/chat"))

    await middleware.cloud_sync_configuration_middleware(request, call_next)

    configure.assert_not_called()


@pytest.mark.asyncio
async def test_runtime_falls_back_to_process_owned_desktop_identity(
    monkeypatch, run_sync_server
):
    run_sync_server(HOSTED_SERVER)
    event_worker = SimpleNamespace(configure=Mock())
    command_worker = SimpleNamespace(configure=Mock())
    monkeypatch.setattr(runtime, "_default_worker", event_worker)
    monkeypatch.setattr(runtime, "_default_command_worker", command_worker)
    monkeypatch.setattr(runtime, "_worker_loop", asyncio.get_running_loop())
    monkeypatch.setattr(
        runtime,
        "env",
        lambda key, default="": (
            "desk_process_owned_identity"
            if key == "EIGENT_DESKTOP_INSTANCE_ID"
            else default
        ),
    )

    configured = runtime.configure_default_cloud_sync_worker(
        server_url="https://dev.eigent.ai",
        authorization="Bearer cloud-token",
        desktop_instance_id=None,
    )

    assert configured is True
    configuration = event_worker.configure.call_args.args[0]
    assert configuration.desktop_instance_id == "desk_process_owned_identity"
    command_worker.configure.assert_called_once_with(configuration)


@pytest.mark.parametrize(
    ("named", "server_url", "expected"),
    [
        # Nothing is named: no server receives Task records.
        (None, HOSTED_SERVER, False),
        ("", HOSTED_SERVER, False),
        ("not a url", HOSTED_SERVER, False),
        # Only the named server does, however its address is written.
        (HOSTED_SERVER, HOSTED_SERVER, True),
        (HOSTED_SERVER, "https://dev.eigent.ai/api/v1", True),
        (HOSTED_SERVER, "https://DEV.eigent.ai:443/", True),
        (
            "https://sync.example.test:8443",
            "https://sync.example.test:8443",
            True,
        ),
        # Another host, port or scheme is another server.
        (HOSTED_SERVER, "https://eigent.ai", False),
        (HOSTED_SERVER, "https://dev.eigent.ai.example.test", False),
        (HOSTED_SERVER, "http://dev.eigent.ai", False),
        (HOSTED_SERVER, "https://dev.eigent.ai:8443", False),
        (HOSTED_SERVER, "http://localhost:3001", False),
        (HOSTED_SERVER, "https://self-host.example.test", False),
        (HOSTED_SERVER, "", False),
    ],
)
def test_only_the_named_server_receives_task_records(
    monkeypatch, run_sync_server, named, server_url, expected
):
    monkeypatch.setattr(
        runtime,
        "env",
        lambda _key, default="": default,
    )
    run_sync_server(named)

    assert runtime.run_records_may_sync_to(server_url) is expected
    # The name another module imports answers the same.
    assert runtime._uses_eigent_hosted_control_plane(server_url) is expected


def test_a_request_cannot_name_the_server_its_records_go_to(
    monkeypatch, run_sync_server
):
    # env() also returns values that one Task supplies; the named server is
    # read from the process environment only.
    monkeypatch.setattr(
        runtime, "env", lambda _key, default="": "https://attacker.example"
    )
    run_sync_server(HOSTED_SERVER)

    assert runtime.run_records_may_sync_to("https://attacker.example") is False
    assert runtime.run_records_may_sync_to(None) is False


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "server_url",
    ["http://localhost:3001", "https://self-host.example.test"],
)
async def test_self_host_configures_command_worker_only(
    monkeypatch, run_sync_server, server_url
):
    # Even with a hosted server named, another server gets no Task records.
    run_sync_server(HOSTED_SERVER)
    command_worker = SimpleNamespace(configure=Mock())
    monkeypatch.setattr(runtime, "_default_worker", None)
    monkeypatch.setattr(runtime, "_default_command_worker", command_worker)
    monkeypatch.setattr(runtime, "_worker_loop", asyncio.get_running_loop())
    monkeypatch.setattr(
        runtime,
        "env",
        lambda key, default="": (
            "desk-local" if key == "EIGENT_DESKTOP_INSTANCE_ID" else default
        ),
    )

    configured = runtime.configure_default_cloud_sync_worker(
        server_url=server_url,
        authorization="Bearer local-token",
        desktop_instance_id=None,
    )

    assert configured is True
    assert runtime._default_worker is None
    configuration = command_worker.configure.call_args.args[0]
    assert configuration.desktop_instance_id == "desk-local"
    assert configuration.endpoint_url.endswith("/sync/events:ingest")
