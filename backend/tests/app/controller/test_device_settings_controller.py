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

import pytest
from pydantic import ValidationError

from app.component import device_settings
from app.controller import (
    device_settings_controller,
    remote_sub_agent_controller,
)
from app.controller.device_settings_controller import (
    RefreshDeviceSettingsRequest,
    refresh_device_settings,
)
from app.controller.remote_sub_agent_controller import (
    ValidateRemoteSubAgentRequest,
    validate_remote_sub_agent,
)
from app.router import register_routers

pytestmark = pytest.mark.unit

SCOPE = "a" * 64
KEY = "unit-test-agent-value-0003"


@pytest.fixture(autouse=True)
def _forget():
    device_settings.reset_for_tests()
    yield
    device_settings.reset_for_tests()


@pytest.mark.asyncio
async def test_refresh_reads_the_named_account_and_answers_without_values(
    monkeypatch,
):
    seen: list[str] = []

    def fake_refresh(account):
        seen.append(account)
        return True

    monkeypatch.setattr(
        device_settings_controller, "refresh_connector_values", fake_refresh
    )

    answer = await refresh_device_settings(
        RefreshDeviceSettingsRequest(device_account=SCOPE)
    )

    assert seen == [SCOPE]
    assert answer == {"refreshed": True}


def test_refresh_refuses_a_name_that_is_not_an_account():
    with pytest.raises(ValidationError):
        RefreshDeviceSettingsRequest(device_account="../etc")


def test_the_refresh_route_is_registered():
    from fastapi import FastAPI

    app = FastAPI()
    register_routers(app)

    assert "/device-settings/refresh" in {
        route.path for route in app.routes if hasattr(route, "path")
    }


@pytest.mark.asyncio
async def test_the_connection_check_uses_the_key_saved_for_the_account(
    monkeypatch,
):
    used: list[str] = []
    built: dict[str, object] = {}

    def fake_use_account(account):
        used.append(account)

    async def fake_validate(config, *, options=None):
        built["config"] = config
        return {"id": "agent-1", "status": "ready"}

    monkeypatch.setattr(
        remote_sub_agent_controller, "use_account", fake_use_account
    )
    monkeypatch.setattr(
        remote_sub_agent_controller,
        "validate_remote_sub_agent_provider",
        fake_validate,
    )

    answer = await validate_remote_sub_agent(
        ValidateRemoteSubAgentRequest(
            provider="modelark_agents",
            api_key=device_settings.SAVED_VALUE_MARKER,
            base_url="https://agents.example.test/api/v3",
            agent_name="agent-1",
            environment_id="env-1",
            device_account=SCOPE,
        )
    )

    assert used == [SCOPE]
    assert answer.is_valid is True
    # The marker travels on; the key is read where the provider is built.
    assert (
        built["config"]["modelark_agents"]["api_key"]
        == device_settings.SAVED_VALUE_MARKER
    )
    assert KEY not in answer.model_dump_json()


@pytest.mark.asyncio
async def test_the_connection_check_reports_a_key_that_is_not_saved():
    answer = await validate_remote_sub_agent(
        ValidateRemoteSubAgentRequest(
            provider="modelark_agents",
            api_key=device_settings.SAVED_VALUE_MARKER,
            base_url="https://agents.example.test/api/v3",
            agent_name="agent-1",
            environment_id="env-1",
        )
    )

    assert answer.is_valid is False
    assert "not saved on this device" in answer.message
