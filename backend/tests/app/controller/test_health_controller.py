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

import os
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.controller import health_controller
from eigent_cli.client import BrainClient, Connection
from eigent_cli.discovery import CHALLENGE_HEADER, PROOF_HEADER

pytestmark = pytest.mark.unit


class _FakeHands:
    def get_capability_manifest(self):
        return {"deployment": "remote_cluster"}


@pytest.mark.asyncio
async def test_health_detail_prefers_configured_cdp_url(monkeypatch):
    monkeypatch.setenv("EIGENT_CDP_URL", "http://worker-17:9222")
    monkeypatch.setenv("browser_port", "9222")

    with (
        patch(
            "app.controller.health_controller.get_environment_hands",
            return_value=_FakeHands(),
        ),
        patch(
            "app.controller.health_controller.is_cdp_url_available",
            return_value=True,
        ) as is_cdp_url_available,
        patch(
            "app.controller.health_controller._is_cdp_available"
        ) as is_cdp_available,
    ):
        response = await health_controller.health_check(detail=True)

    assert response.capabilities["browser_cdp_reachable"] is True
    is_cdp_url_available.assert_called_once_with("http://worker-17:9222")
    is_cdp_available.assert_not_called()


def test_health_states_the_brain_version_and_the_protocol_version(
    monkeypatch,
):
    app = FastAPI()
    app.include_router(health_controller.router)
    monkeypatch.setattr(health_controller, "brain_version", lambda: "9.8.7")
    monkeypatch.setattr(
        health_controller, "account_server", lambda: "https://eigent.test"
    )

    body = TestClient(app).get("/health").json()

    assert body == {
        "status": "ok",
        "service": "eigent",
        "version": "9.8.7",
        "protocol_version": 1,
        "account_server": "https://eigent.test",
        "capabilities": None,
    }


def test_cli_proof_is_only_for_valid_local_challenges(monkeypatch):
    app = FastAPI()
    app.include_router(health_controller.router)
    token = "t" * 43
    url = "http://127.0.0.1:5007"
    monkeypatch.setattr(health_controller, "current_cli_token", lambda: token)
    local = TestClient(app, base_url=url, client=("127.0.0.1", 41001))
    remote = TestClient(app, base_url=url, client=("203.0.113.8", 41001))
    headers = {CHALLENGE_HEADER: "a" * 64}

    assert PROOF_HEADER not in local.get("/health").headers
    assert (
        PROOF_HEADER
        not in local.get("/health", headers={CHALLENGE_HEADER: "bad"}).headers
    )
    assert PROOF_HEADER not in remote.get("/health", headers=headers).headers
    response = local.get("/health", headers=headers)
    assert response.headers["Cache-Control"] == "no-store"
    assert PROOF_HEADER in response.headers
    connection = Connection(base_url=url, token=token, pid=os.getpid())
    with BrainClient(connection, transport=local._transport) as client:
        assert client.get("/health")["service"] == "eigent"

    monkeypatch.setattr(health_controller, "current_cli_token", lambda: None)
    assert PROOF_HEADER not in local.get("/health", headers=headers).headers
