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

"""Failed calls answer with a fixed message and log the details."""

from types import SimpleNamespace

import pytest
import requests
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from loguru import logger

from app.core import redis_utils
from app.domains.mcp.api import proxy_controller
from app.domains.trigger.api import webhook_controller
from app.shared.auth.user_auth import key_must
from app.shared.types.trigger_types import TriggerStatus, TriggerType

ERROR_TEXT = "connection to internal-host-1234 refused"


@pytest.fixture
def log_lines():
    lines = []
    sink = logger.add(lines.append, level="DEBUG", format="{message}")
    yield lines
    logger.remove(sink)


def test_google_search_failure(monkeypatch, log_lines):
    monkeypatch.setenv("GOOGLE_API_KEY", "google-key-1234")
    monkeypatch.setenv("SEARCH_ENGINE_ID", "engine-1234")

    def fail(url):
        raise requests.ConnectionError(f"{ERROR_TEXT}: {url}")

    monkeypatch.setattr(proxy_controller.requests, "get", fail)
    app = FastAPI()
    app.include_router(proxy_controller.router)
    app.dependency_overrides[key_must] = lambda: SimpleNamespace(user_id=1)

    with TestClient(app) as client:
        response = client.get("/proxy/google", params={"query": "weather"})

    assert response.status_code == 200
    assert response.json() == [{"error": "Google search failed. Check server logs for details."}]
    log = "".join(log_lines)
    assert "Traceback" in log
    assert ERROR_TEXT in log
    assert "google-key-1234" not in log


class _TriggerSession:
    def __init__(self, trigger):
        self.trigger = trigger

    def exec(self, _statement):
        return SimpleNamespace(first=lambda: self.trigger)

    def add(self, _row):
        pass

    def refresh(self, _row):
        pass

    def commit(self):
        pass


@pytest.mark.asyncio
async def test_webhook_notification_failure(monkeypatch, log_lines):
    trigger = SimpleNamespace(
        id=1,
        user_id=2,
        project_id="project-1",
        trigger_type=TriggerType.webhook,
        status=TriggerStatus.active,
        webhook_method=None,
        max_executions_per_hour=None,
        max_executions_per_day=None,
        is_single_execution=False,
        task_prompt="Say hello",
    )

    def fail():
        raise RuntimeError(ERROR_TEXT)

    async def receive():
        return {"type": "http.request", "body": b'{"hello": "world"}', "more_body": False}

    monkeypatch.setattr(webhook_controller, "get_app_handler", lambda _type: None)
    monkeypatch.setattr(redis_utils, "get_redis_manager", fail)
    request = Request(
        {
            "type": "http",
            "method": "POST",
            "scheme": "http",
            "server": ("testserver", 80),
            "path": "/webhook/trigger/abc",
            "query_string": b"",
            "headers": [],
        },
        receive,
    )

    result = await webhook_controller.webhook_trigger("abc", request, _TriggerSession(trigger))

    assert result.pop("execution_id")
    assert result == {
        "success": True,
        "message": "Webhook trigger processed but WebSocket notification failed",
        "delivered": False,
        "reason": "notification_failed",
    }
    log = "".join(log_lines)
    assert "Traceback" in log
    assert ERROR_TEXT in log
