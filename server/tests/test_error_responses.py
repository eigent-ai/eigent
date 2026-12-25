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

import json
import logging
import socket
import ssl
from types import SimpleNamespace

import pytest
import requests
import urllib3
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from loguru import logger
from urllib3.connection import HTTPSConnection

from app.core import redis_utils
from app.domains.mcp.api import proxy_controller
from app.domains.trigger.api import webhook_controller
from app.shared.auth.user_auth import key_must
from app.shared.types.trigger_types import TriggerStatus, TriggerType

ERROR_TEXT = "connection to internal-host-1234 refused"
FAKE_KEY = "fake-google-key-1234"
FAKE_ENGINE = "fake-engine-1234"
SEARCH_FAILED = [{"error": "Google search failed. Check server logs for details."}]


@pytest.fixture
def log_text(caplog):
    """Everything logged so far, through loguru or the standard library."""
    caplog.set_level(logging.DEBUG)
    lines = []
    sink = logger.add(lines.append, level="DEBUG", format="{message}", diagnose=False)
    yield lambda: "".join(lines) + caplog.text
    logger.remove(sink)


@pytest.fixture
def search(monkeypatch):
    monkeypatch.setenv("GOOGLE_API_KEY", FAKE_KEY)
    monkeypatch.setenv("SEARCH_ENGINE_ID", FAKE_ENGINE)
    app = FastAPI()
    app.include_router(proxy_controller.router)
    app.dependency_overrides[key_must] = lambda: SimpleNamespace(user_id=1)
    with TestClient(app) as client:
        yield lambda **params: client.get("/proxy/google", params={"query": "weather in Leeds", **params})


def _raise(error):
    def fail(*_args, **_kwargs):
        raise error

    return fail


def _google_replies(monkeypatch, body, status=200):
    reply = requests.Response()
    reply.status_code = status
    reply._content = body if isinstance(body, bytes) else json.dumps(body).encode()
    monkeypatch.setattr(proxy_controller.requests, "get", lambda _url: reply)


# The failure happens at the socket, so the exception text is the one the HTTP library really writes.
@pytest.mark.parametrize(
    ("error", "logged_type"),
    [
        (socket.gaierror(11001, "getaddrinfo failed"), "NameResolutionError"),
        (ConnectionRefusedError(111, "Connection refused"), "NewConnectionError"),
        (TimeoutError("timed out"), "ConnectTimeout"),
        (ssl.SSLCertVerificationError(1, "certificate verify failed"), "SSLError"),
    ],
)
def test_google_search_connection_failure(monkeypatch, search, log_text, error, logged_type):
    if isinstance(error, ssl.SSLError):
        monkeypatch.setattr(HTTPSConnection, "connect", _raise(error))
    else:
        monkeypatch.setattr(urllib3.util.connection, "create_connection", _raise(error))

    response = search()

    assert response.status_code == 200
    assert response.json() == SEARCH_FAILED
    log = log_text()
    assert "Google search failed" in log
    assert "Traceback" in log
    assert logged_type in log
    assert "/customsearch/v1?*** (Caused by" in log
    for value in (FAKE_KEY, FAKE_ENGINE, "weather%20in%20Leeds"):
        assert value not in log


def test_google_search_reply_that_is_not_json(monkeypatch, search, log_text):
    _google_replies(monkeypatch, b"<html>Bad gateway</html>", status=502)

    response = search()

    assert response.status_code == 200
    assert response.json() == SEARCH_FAILED
    assert "Traceback" in log_text()


def test_google_search_error_reply(monkeypatch, search, log_text):
    message = "Request for 'api_key:{}' was not accepted."
    _google_replies(monkeypatch, {"error": {"code": 403, "message": message.format(FAKE_KEY)}}, status=403)

    response = search()

    expected = f"Google search failed - API response: { ({'code': 403, 'message': message.format('***')}) }"
    assert response.status_code == 200
    assert response.json() == [{"error": expected}]
    log = log_text()
    assert expected in log
    assert FAKE_KEY not in log


def test_successful_web_search(monkeypatch, search):
    item = {
        "title": "Weather",
        "snippet": "Rain",
        "link": "https://example.com/weather",
        "pagemap": {"metatags": [{"og:description": "Rain all day"}]},
    }
    _google_replies(monkeypatch, {"items": [item, {"title": "No page map"}]})

    assert search().json() == [
        {
            "result_id": 1,
            "title": "Weather",
            "description": "Rain",
            "long_description": "Rain all day",
            "url": "https://example.com/weather",
        }
    ]


def test_successful_image_search(monkeypatch, search):
    item = {
        "title": "Rain",
        "link": "https://example.com/rain.png",
        "displayLink": "example.com",
        "image": {"contextLink": "https://example.com/weather", "width": 640, "height": 480},
    }
    _google_replies(monkeypatch, {"items": [item]})

    assert search(search_type="image").json() == [
        {
            "result_id": 1,
            "title": "Rain",
            "image_url": "https://example.com/rain.png",
            "display_link": "example.com",
            "context_url": "https://example.com/weather",
            "width": 640,
            "height": 480,
        }
    ]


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
async def test_webhook_notification_failure(monkeypatch, log_text):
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
    log = log_text()
    assert "Traceback" in log
    assert ERROR_TEXT in log
