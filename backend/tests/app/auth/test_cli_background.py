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
"""An Eigent started by ``eigent brain start`` requires the CLI token."""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi import FastAPI, WebSocket
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.auth.cli_access import CLI_TOKEN_HEADER, initialize_cli_access
from app.auth.cli_background import (
    CLI_BACKGROUND_ENV,
    CliBackgroundGuardMiddleware,
)
from app.auth.local_control import (
    LOCAL_CONTROL_CAPABILITY_HEADER,
    cli_operation_allowed,
    require_local_control_principal,
)
from app.router import register_routers

BACKEND_DIR = Path(__file__).resolve().parents[3]
UVICORN_ARGV = ["main.py"]


@pytest.fixture
def home(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.setenv("EIGENT_BRAIN_PORT", "5151")
    monkeypatch.delenv("EIGENT_BRAIN_HOST", raising=False)
    monkeypatch.delenv("EIGENT_RUNTIME", raising=False)
    monkeypatch.delenv("EIGENT_LOCAL_CONTROL_CAPABILITY", raising=False)
    return tmp_path


def _background_brain(monkeypatch) -> str:
    """Model ``eigent brain start``: CLI access on, launched by the CLI."""

    monkeypatch.setenv("EIGENT_CLI_ACCESS", "1")
    monkeypatch.setenv(CLI_BACKGROUND_ENV, "1")
    assert initialize_cli_access(UVICORN_ARGV)
    return (Path.home() / ".eigent" / "cli" / "token").read_text().strip()


def _app() -> FastAPI:
    app = FastAPI()
    register_routers(app)
    app.add_middleware(CliBackgroundGuardMiddleware)
    return app


def _every_route(app: FastAPI) -> list[tuple[str, str]]:
    routes = []
    for route in app.routes:
        if not isinstance(route, APIRoute):
            continue
        path = re.sub(r"\{[^}]+\}", "probe", route.path)
        for method in sorted(route.methods):
            routes.append((method, path))
    return routes


def test_every_route_but_health_refuses_a_request_without_the_token(
    home, monkeypatch
):
    _background_brain(monkeypatch)
    app = _app()
    client = TestClient(app, client=("127.0.0.1", 50000))
    routes = _every_route(app)
    assert ("DELETE", "/task/stop-all") in routes
    assert ("GET", "/browser/cookies") in routes

    opened = []
    for method, path in routes:
        if path == "/health":
            continue
        response = client.request(method, path)
        if response.status_code != 401:
            opened.append((method, path, response.status_code))
        elif method != "HEAD":
            assert response.json()["detail"]["code"] == "cli_token_required"
    assert opened == []
    for path in ("/", "/docs", "/openapi.json"):
        assert client.get(path).status_code == 401


def test_non_cli_routes_reject_even_a_valid_cli_token(home, monkeypatch):
    token = _background_brain(monkeypatch)
    client = TestClient(_app(), client=("127.0.0.1", 50000))

    with patch("app.controller.task_controller.task_locks", {}):
        assert client.delete("/task/stop-all").status_code == 401
        assert (
            client.delete(
                "/task/stop-all", headers={CLI_TOKEN_HEADER: token}
            ).status_code
            == 403
        )
    for path in ("/skills", "/tools/available", "/browser/cookies"):
        assert client.get(path).status_code == 401, path
        assert (
            client.get(path, headers={CLI_TOKEN_HEADER: token}).status_code
            == 403
        )


def test_health_answers_without_the_token_but_not_its_detail(
    home, monkeypatch
):
    token = _background_brain(monkeypatch)
    client = TestClient(_app(), client=("127.0.0.1", 50000))

    assert client.get("/health").json()["status"] == "ok"
    assert client.get("/health", params={"detail": "true"}).status_code == 401
    assert client.post("/health").status_code == 401
    with patch(
        "app.controller.health_controller.get_environment_hands"
    ) as hands:
        hands.return_value.get_capability_manifest.return_value = {}
        response = client.get(
            "/health",
            params={"detail": "true"},
            headers={CLI_TOKEN_HEADER: token},
        )
    assert response.status_code == 403
    hands.assert_not_called()


def test_cli_operation_inventory():
    granted = set()
    for route in _app().routes:
        if not isinstance(route, APIRoute) or not cli_operation_allowed(
            route.endpoint
        ):
            continue
        assert any(
            dep.call is require_local_control_principal
            for dep in route.dependant.dependencies
        )
        granted.update((method, route.path) for method in route.methods)
    assert granted == {
        ("GET", "/runs"),
        ("GET", "/runs/attention"),
        ("GET", "/runs/{run_id}"),
        ("GET", "/runs/{run_id}/interactions"),
        ("POST", "/runs/{run_id}/interactions/{interaction_id}/decisions"),
        ("GET", "/runs/{run_id}/events"),
        ("GET", "/runs/{run_id}/stream"),
        ("POST", "/runs/{run_id}/cancel"),
        ("GET", "/v1/tasks"),
        ("POST", "/v1/tasks"),
        ("GET", "/v1/tasks/{task_id}"),
        ("POST", "/v1/tasks/{task_id}/resume"),
        ("POST", "/v1/tasks/{task_id}/cancel"),
        ("POST", "/v1/brain/shutdown"),
        ("GET", "/channels"),
        ("PUT", "/channels/{channel}"),
        ("DELETE", "/channels/{channel}"),
        ("POST", "/channels/{channel}/pairing-code"),
        ("DELETE", "/channels/{channel}/pairing-code"),
        ("PATCH", "/channels/{channel}/chats/{chat_id}"),
        ("DELETE", "/channels/{channel}/chats/{chat_id}"),
    }


@pytest.mark.parametrize("background", [True, False])
def test_cli_grants_are_narrow_in_both_modes(home, monkeypatch, background):
    token = _background_brain(monkeypatch)
    if not background:
        monkeypatch.delenv(CLI_BACKGROUND_ENV)
        monkeypatch.setenv("EIGENT_RUNTIME", "electron")
        monkeypatch.setenv("EIGENT_LOCAL_CONTROL_CAPABILITY", "renderer")
    app = FastAPI()
    register_routers(app, prefix="/api")
    app.add_middleware(CliBackgroundGuardMiddleware)
    client = TestClient(app, client=("127.0.0.1", 50000))
    headers = {CLI_TOKEN_HEADER: token}

    for method, path in _every_route(app):
        if path.endswith("/health"):
            continue
        route = next(
            route
            for route in app.routes
            if isinstance(route, APIRoute)
            and method in route.methods
            and route.path_regex.fullmatch(path)
        )
        if cli_operation_allowed(route.endpoint):
            continue
        response = client.request(method, path, headers=headers)
        assert response.status_code == 403, (method, path)
    with patch(
        "app.controller.run_controller.get_default_run_journal"
    ) as journal:
        journal.return_value.get_run.return_value = None
        assert (
            client.get("/api/runs/missing", headers=headers).status_code == 404
        )
    assert client.get("/api/runs/active", headers=headers).status_code == 403
    if not background:
        # Missing signal data gets past control auth only for Desktop.
        response = client.post(
            "/api/runs/example/signals",
            headers={LOCAL_CONTROL_CAPABILITY_HEADER: "renderer"},
            json={},
        )
        assert response.status_code == 422


def test_a_wrong_token_or_a_remote_client_is_refused(home, monkeypatch):
    token = _background_brain(monkeypatch)
    app = _app()
    local = TestClient(app, client=("127.0.0.1", 50000))
    remote = TestClient(app, client=("203.0.113.8", 50000))

    wrong = local.get("/skills", headers={CLI_TOKEN_HEADER: "nope"})
    assert wrong.status_code == 401
    assert wrong.json()["detail"]["code"] == "cli_token_invalid"
    far = remote.get("/skills", headers={CLI_TOKEN_HEADER: token})
    assert far.status_code == 403
    assert far.json()["detail"]["code"] == "local_control_loopback_required"


def test_a_brain_without_its_token_refuses_everything(home, monkeypatch):
    monkeypatch.setenv(CLI_BACKGROUND_ENV, "1")
    monkeypatch.delenv("EIGENT_CLI_ACCESS", raising=False)
    initialize_cli_access(UVICORN_ARGV)
    client = TestClient(_app(), client=("127.0.0.1", 50000))

    response = client.get("/skills", headers={CLI_TOKEN_HEADER: "guess"})
    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "cli_access_unavailable"


def test_websockets_are_closed_without_the_token(home, monkeypatch):
    token = _background_brain(monkeypatch)
    app = FastAPI()

    @app.websocket("/ws")
    async def ws(websocket: WebSocket):
        await websocket.accept()
        await websocket.send_text("hello")
        await websocket.close()

    app.add_middleware(CliBackgroundGuardMiddleware)
    client = TestClient(app, client=("127.0.0.1", 50000))

    with pytest.raises(WebSocketDisconnect) as closed:
        with client.websocket_connect("/ws"):
            pass
    assert closed.value.code == 1008
    with pytest.raises(WebSocketDisconnect) as refused:
        with client.websocket_connect(
            "/ws", headers={CLI_TOKEN_HEADER: token}
        ):
            pass
    assert refused.value.code == 1008


def test_other_brains_are_unchanged(home, monkeypatch):
    # CLI access turned on in a Brain the CLI did not start, such as a Web
    # dev Brain: the guard stays out of the way.
    monkeypatch.setenv("EIGENT_CLI_ACCESS", "1")
    monkeypatch.delenv(CLI_BACKGROUND_ENV, raising=False)
    assert initialize_cli_access(UVICORN_ARGV)
    client = TestClient(_app())

    with patch(
        "app.controller.mcp_controller.read_mcp_config",
        return_value={"mcpServers": {}},
    ):
        assert client.get("/mcp/list").json() == {"mcpServers": {}}


def _cors_options(extra_env: dict[str, str]) -> dict:
    env = {
        key: value
        for key, value in os.environ.items()
        if key not in {CLI_BACKGROUND_ENV, "EIGENT_CORS_ORIGINS"}
    }
    env.update(extra_env)
    script = (
        "import json\n"
        "from fastapi.middleware.cors import CORSMiddleware\n"
        "from app import api\n"
        "found = [m.kwargs for m in api.user_middleware"
        " if m.cls is CORSMiddleware]\n"
        "print(json.dumps(found and {k: found[0][k] for k in"
        " ('allow_origins', 'allow_credentials')}))\n"
    )
    result = subprocess.run(  # noqa: S603 - fixed argv
        [sys.executable, "-c", script],
        cwd=str(BACKEND_DIR),
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
        check=True,
    )
    return json.loads(result.stdout.strip().splitlines()[-1])


def test_a_background_brain_allows_no_browser_origin():
    # No CORS middleware at all, so no Access-Control-* header is sent to
    # any origin.
    assert _cors_options({CLI_BACKGROUND_ENV: "1"}) == []
    # An origin named on purpose is still honoured.
    assert _cors_options(
        {
            CLI_BACKGROUND_ENV: "1",
            "EIGENT_CORS_ORIGINS": "http://localhost:5173",
        }
    ) == {
        "allow_origins": ["http://localhost:5173"],
        "allow_credentials": True,
    }
    # Desktop and Web dev keep their current default.
    assert _cors_options({})["allow_origins"] == ["*"]
