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
"""Which clients a Brain accepts, by how it was started."""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path
from typing import Annotated
from unittest.mock import patch

import pytest
from fastapi import Depends, FastAPI, Request, WebSocket
from fastapi.testclient import TestClient
from starlette.routing import Mount, Route, WebSocketRoute
from starlette.websockets import WebSocketDisconnect

from app.auth.brain_access import (
    BRAIN_ACCESS_TOKEN_ENV,
    BRAIN_ACCESS_TOKEN_HEADER,
    AccessTokenAuth,
    BrainAccess,
    brain_access_refusal,
    capture_brain_access,
    install_brain_access,
    listen_host_error,
    restore_brain_access_token,
)
from app.auth.brain_auth import get_brain_auth_context, get_brain_auth_provider
from app.auth.cli_background import CLI_BACKGROUND_ENV
from app.auth.file_access import FileAccessScope, issue_file_access_grant
from app.auth.interface import NoneAuth
from app.auth.local_control import (
    LOCAL_CONTROL_CAPABILITY_ENV,
    LOCAL_CONTROL_CAPABILITY_HEADER,
    require_local_control_principal,
)
from app.component import environment
from app.controller import file_controller
from app.router import register_routers

BACKEND_DIR = Path(__file__).resolve().parents[3]
TOKEN = "correct-horse-battery-staple"
LOCAL = ("127.0.0.1", 50000)
REMOTE = ("203.0.113.8", 50000)
WITH_TOKEN = {BRAIN_ACCESS_TOKEN_HEADER: TOKEN}
CORS = {
    "allow_origins": ["*"],
    "allow_methods": ["*"],
    "allow_headers": ["*"],
}


@pytest.fixture(autouse=True)
def standalone(monkeypatch):
    for name in (
        "EIGENT_RUNTIME",
        LOCAL_CONTROL_CAPABILITY_ENV,
        CLI_BACKGROUND_ENV,
    ):
        monkeypatch.delenv(name, raising=False)


def _desktop(monkeypatch):
    monkeypatch.setenv("EIGENT_RUNTIME", "electron")
    monkeypatch.setenv(LOCAL_CONTROL_CAPABILITY_ENV, "renderer")


def _desktop_without_capability(monkeypatch):
    monkeypatch.setenv("EIGENT_RUNTIME", "electron")


def _started_by_cli(monkeypatch):
    monkeypatch.setenv(CLI_BACKGROUND_ENV, "1")


OTHER_BRAINS = [_desktop, _desktop_without_capability, _started_by_cli]


def _app() -> FastAPI:
    app = FastAPI()

    @app.websocket("/ws")
    async def ws(websocket: WebSocket):
        await websocket.accept()
        await websocket.send_text("hello")
        await websocket.close()

    register_routers(app)
    install_brain_access(app, CORS)
    return app


def _scope(
    path="/skills",
    *,
    client=LOCAL,
    token=None,
    method="GET",
    query=b"",
    kind="http",
):
    headers = []
    if token is not None:
        headers.append(
            (BRAIN_ACCESS_TOKEN_HEADER.lower().encode(), token.encode())
        )
    scope = {
        "type": kind,
        "path": path,
        "query_string": query,
        "headers": headers,
        "client": client,
    }
    return {**scope, "method": method} if kind == "http" else scope


def _code(scope, access):
    refusal = brain_access_refusal(scope, access)
    return refusal and (refusal[0], refusal[1])


# --- The decision -----------------------------------------------------------


@pytest.mark.parametrize("kind", ["http", "websocket"])
@pytest.mark.parametrize("client", [LOCAL, REMOTE, None])
def test_with_a_token_every_client_must_present_it(kind, client):
    access = BrainAccess(standalone=True, token=TOKEN)

    def code(token):
        return _code(_scope(client=client, token=token, kind=kind), access)

    assert code(TOKEN) is None
    assert code(None) == (401, "brain_access_token_required")
    assert code("") == (401, "brain_access_token_required")
    for wrong in ("nope", TOKEN + "x", TOKEN[:-1], TOKEN.upper(), "caf\u00e9"):
        assert code(wrong) == (401, "brain_access_token_invalid"), wrong


@pytest.mark.parametrize("kind", ["http", "websocket"])
@pytest.mark.parametrize(
    ("client", "accepted"),
    [
        (LOCAL, True),
        (("::1", 1), True),
        (("127.8.8.8", 1), True),
        (REMOTE, False),
        (("172.17.0.1", 1), False),
        (("testclient", 1), False),
        (None, False),
    ],
)
def test_without_a_token_only_this_computer_is_served(kind, client, accepted):
    access = BrainAccess(standalone=True)
    expected = None if accepted else (403, "brain_access_token_unconfigured")
    assert _code(_scope(client=client, kind=kind), access) == expected
    # A token nobody configured does not open anything.
    guess = _scope(client=client, token="guess", kind=kind)
    assert _code(guess, access) == expected


@pytest.mark.parametrize("access_token", ["", TOKEN])
def test_only_the_plain_health_probe_is_open(access_token):
    access = BrainAccess(standalone=True, token=access_token)

    def refused(*args, **kwargs):
        scope = _scope(*args, client=REMOTE, **kwargs)
        return brain_access_refusal(scope, access) is not None

    assert not refused("/health")
    assert not refused("/health", method="HEAD")
    assert refused("/health", query=b"detail=true")
    assert refused("/health", method="POST")
    assert refused("/health/")
    assert refused("/healthz")
    assert refused("/health", kind="websocket")


@pytest.mark.parametrize("client", [LOCAL, REMOTE])
def test_the_desktop_and_the_cli_keep_their_own_rules(client):
    access = BrainAccess(standalone=False)
    assert brain_access_refusal(_scope(client=client), access) is None


# --- Reading the configuration ----------------------------------------------


def test_the_token_is_read_once_and_leaves_the_environment(monkeypatch):
    monkeypatch.setenv(BRAIN_ACCESS_TOKEN_ENV, f"  {TOKEN}\n")
    access = capture_brain_access()

    assert access == BrainAccess(standalone=True, token=TOKEN)
    assert BRAIN_ACCESS_TOKEN_ENV not in os.environ
    assert TOKEN not in repr(access)
    # What a Task changes later does not change who is admitted.
    monkeypatch.setenv(BRAIN_ACCESS_TOKEN_ENV, "another")
    monkeypatch.setenv("EIGENT_RUNTIME", "electron")
    assert capture_brain_access() is access


@pytest.mark.parametrize("value", ["", "   ", "\n"])
def test_a_blank_token_counts_as_none(monkeypatch, value):
    monkeypatch.setenv(BRAIN_ACCESS_TOKEN_ENV, value)
    assert capture_brain_access() == BrainAccess(standalone=True)


@pytest.mark.parametrize("start", OTHER_BRAINS)
def test_the_desktop_and_the_cli_ignore_the_token(monkeypatch, start):
    start(monkeypatch)
    monkeypatch.setenv(BRAIN_ACCESS_TOKEN_ENV, TOKEN)
    install_brain_access(FastAPI())

    assert capture_brain_access() == BrainAccess(standalone=False)
    assert BRAIN_ACCESS_TOKEN_ENV not in os.environ
    assert isinstance(get_brain_auth_provider(), NoneAuth)


def test_loading_a_user_env_file_does_not_bring_the_token_back(
    monkeypatch, tmp_path
):
    from dotenv import load_dotenv

    monkeypatch.setattr(environment, "env_base_dir", str(tmp_path))
    env_file = tmp_path / ".env"
    env_file.write_text(f"{BRAIN_ACCESS_TOKEN_ENV}={TOKEN}\n")
    monkeypatch.setenv(BRAIN_ACCESS_TOKEN_ENV, TOKEN)
    capture_brain_access()

    environment.set_user_env_path(str(env_file))
    try:
        load_dotenv(dotenv_path=env_file)
        assert not os.environ.get(BRAIN_ACCESS_TOKEN_ENV)
    finally:
        environment.set_user_env_path(None)


def test_a_reloader_can_hand_the_token_to_its_child(monkeypatch):
    monkeypatch.setenv(BRAIN_ACCESS_TOKEN_ENV, TOKEN)
    capture_brain_access()
    restore_brain_access_token()
    assert os.environ[BRAIN_ACCESS_TOKEN_ENV] == TOKEN


# --- Every route ------------------------------------------------------------


def _every_route(app: FastAPI) -> list[tuple[str, str]]:
    """Each registered route once per method, WebSockets included."""

    routes = []
    for route in app.routes:
        # A new kind of route has to be added here to be covered.
        assert isinstance(route, Route | WebSocketRoute), route
        assert not isinstance(route, Mount)
        path = re.sub(r"\{[^}]+\}", "probe", route.path)
        if isinstance(route, WebSocketRoute):
            routes.append(("WEBSOCKET", path))
            continue
        routes.extend((method, path) for method in sorted(route.methods))
    return routes


def _refusals(app: FastAPI, client, headers=None) -> dict:
    caller = TestClient(app, client=client, headers=headers)
    seen = {}
    for method, path in _every_route(app):
        if path == "/health":
            continue
        if method == "WEBSOCKET":
            with pytest.raises(WebSocketDisconnect) as closed:
                with caller.websocket_connect(path):
                    pass
            seen[method, path] = closed.value.code
            continue
        response = caller.request(method, path)
        seen[method, path] = (
            response.status_code
            if method == "HEAD"
            else (response.status_code, response.json()["detail"]["code"])
        )
    return seen


def _expected(app: FastAPI, status: int, code: str) -> dict:
    return {
        (method, path): (
            1008
            if method == "WEBSOCKET"
            else status
            if method == "HEAD"
            else (status, code)
        )
        for method, path in _every_route(app)
        if path != "/health"
    }


def test_the_route_walk_covers_every_kind_of_route():
    routes = _every_route(_app())
    assert len(routes) > 100
    for route in (
        ("WEBSOCKET", "/ws"),
        ("GET", "/openapi.json"),
        ("GET", "/docs"),
        ("POST", "/chat"),
        ("GET", "/files/stream"),
        ("GET", "/runs"),
        ("DELETE", "/task/stop-all"),
    ):
        assert route in routes


def test_without_a_token_every_route_refuses_another_computer():
    app = _app()
    assert _refusals(app, REMOTE) == _expected(
        app, 403, "brain_access_token_unconfigured"
    )
    assert TestClient(app, client=REMOTE).get("/health").status_code == 200


@pytest.mark.parametrize("client", [LOCAL, REMOTE])
def test_with_a_token_every_route_needs_it(monkeypatch, client):
    monkeypatch.setenv(BRAIN_ACCESS_TOKEN_ENV, TOKEN)
    app = _app()
    assert _refusals(app, client) == _expected(
        app, 401, "brain_access_token_required"
    )
    # Neither an account token nor another header stands in for it.
    other = {
        "Authorization": f"Bearer {TOKEN}",
        LOCAL_CONTROL_CAPABILITY_HEADER: TOKEN,
        "X-Eigent-CLI-Token": TOKEN,
        "X-Forwarded-For": "127.0.0.1",
    }
    assert _refusals(app, client, other) == _expected(
        app, 401, "brain_access_token_required"
    )
    assert TestClient(app, client=client).get("/health").status_code == 200


def _served(app: FastAPI, client, headers=None):
    caller = TestClient(app, client=client, headers=headers)
    with patch(
        "app.controller.mcp_controller.read_mcp_config",
        return_value={"mcpServers": {}},
    ):
        assert caller.get("/mcp/list").json() == {"mcpServers": {}}
    with caller.websocket_connect("/ws") as websocket:
        assert websocket.receive_text() == "hello"
    return caller


def test_without_a_token_this_computer_works_as_before():
    caller = _served(_app(), LOCAL)
    response = caller.get("/runs/missing")
    assert response.status_code == 503
    assert (
        response.json()["detail"]["code"] == "local_control_auth_unconfigured"
    )


@pytest.mark.parametrize("client", [LOCAL, REMOTE])
def test_the_token_opens_ordinary_and_control_routes(monkeypatch, client):
    monkeypatch.setenv(BRAIN_ACCESS_TOKEN_ENV, TOKEN)
    caller = _served(_app(), client, WITH_TOKEN)
    with patch(
        "app.controller.run_controller.get_default_run_journal"
    ) as journal:
        journal.return_value.get_run.return_value = None
        assert caller.get("/runs/missing").status_code == 404


@pytest.mark.parametrize("start", OTHER_BRAINS)
@pytest.mark.parametrize("client", [LOCAL, REMOTE])
def test_the_desktop_and_cli_answers_are_unchanged(monkeypatch, start, client):
    start(monkeypatch)
    monkeypatch.setenv(BRAIN_ACCESS_TOKEN_ENV, TOKEN)
    guarded = _app()
    plain = FastAPI()
    register_routers(plain)
    for path in ("/skills", "/runs/missing", "/files", "/openapi.json"):
        for headers in (None, WITH_TOKEN):
            before = TestClient(plain, client=client).get(
                path, headers=headers
            )
            after = TestClient(guarded, client=client).get(
                path, headers=headers
            )
            assert after.status_code == before.status_code, path
            if path != "/openapi.json":
                assert after.json() == before.json(), path


# --- File links -------------------------------------------------------------

FILES_OF = {"email": "user@example.com", "project_id": "project-1"}


def _grant(*, issued=None, **other) -> str:
    scope = FileAccessScope.of(**{**FILES_OF, **other})
    return issue_file_access_grant(scope, now=issued)[0]


@pytest.fixture
def project(monkeypatch, tmp_path):
    root = tmp_path / "project"
    (root / "site" / "assets").mkdir(parents=True)
    (root / "clip.mp4").write_bytes(b"0123456789")
    (root / "site" / "index.html").write_text(
        '<link rel="stylesheet" href="assets/app.css"><img src="../logo.png">'
    )
    (root / "site" / "assets" / "app.css").write_text("p{}")
    (root / "logo.png").write_bytes(b"png")
    (tmp_path / "outside.txt").write_text("outside")
    monkeypatch.setattr(
        file_controller, "_resolve_file_root", lambda *args: root
    )
    monkeypatch.setenv(BRAIN_ACCESS_TOKEN_ENV, TOKEN)
    return root


def _refused(response) -> bool:
    return (
        response.status_code == 401
        and response.json()["detail"]["code"] == "brain_access_token_required"
    )


@pytest.mark.parametrize("client", [LOCAL, REMOTE])
@pytest.mark.parametrize("route", ["/files/stream", "/files/stream/clip.mp4"])
def test_a_browser_plays_and_seeks_media_with_a_grant(project, client, route):
    caller = TestClient(_app(), client=client)
    assert _refused(caller.post("/files/access", json=FILES_OF))
    access = caller.post(
        "/files/access", json=FILES_OF, headers=WITH_TOKEN
    ).json()["access"]
    query = {**FILES_OF, "path": "clip.mp4", "access": access}

    whole = caller.get(route, params=query)
    assert (whole.status_code, whole.content) == (200, b"0123456789")
    assert caller.head(route, params=query).headers["content-length"] == "10"
    for wanted, content, content_range in (
        ("bytes=0-", b"0123456789", "bytes 0-9/10"),
        ("bytes=4-6", b"456", "bytes 4-6/10"),
        ("bytes=-2", b"89", "bytes 8-9/10"),
    ):
        part = caller.get(route, params=query, headers={"Range": wanted})
        assert (part.status_code, part.content) == (206, content)
        assert part.headers["content-range"] == content_range


@pytest.mark.parametrize("client", [LOCAL, REMOTE])
def test_relative_links_of_a_previewed_page_keep_the_grant(project, client):
    caller = TestClient(_app(), client=client)
    page = caller.get(f"/files/preview/{_grant()}/site/index.html")
    assert page.status_code == 200
    links = re.findall(r'(?:href|src)="([^"]+)"', page.text)
    loaded = [caller.get(page.url.join(link)) for link in links]
    assert [(r.status_code, r.content) for r in loaded] == [
        (200, b"p{}"),
        (200, b"png"),
    ]
    part = caller.get(
        f"/files/preview/{_grant()}/clip.mp4", headers={"Range": "bytes=4-6"}
    )
    assert (part.status_code, part.content) == (206, b"456")


def test_a_grant_that_is_missing_expired_or_changed_is_refused(project):
    caller = TestClient(_app(), client=LOCAL)
    grant = _grant()
    body, signature = grant.split(".")
    other = _grant(project_id="project-2").split(".")[0]
    for access in (
        None,
        "",
        "not-a-grant",
        TOKEN,
        _grant(issued=time.time() - 60 * 60 - 1),
        body,
        f"{grant}x",
        f"{other}.{signature}",
    ):
        query = {**FILES_OF, "path": "clip.mp4"}
        if access is not None:
            query["access"] = access
        for route in ("/files/stream", "/files/stream/clip.mp4"):
            assert _refused(caller.get(route, params=query)), access
            assert caller.head(route, params=query).status_code == 401
        if access:
            preview = f"/files/preview/{access}/clip.mp4"
            assert _refused(caller.get(preview)), access


def test_a_grant_reads_only_the_files_it_was_issued_for(project):
    caller = TestClient(_app(), client=LOCAL)
    query = {**FILES_OF, "path": "clip.mp4", "access": _grant()}
    for other in (
        {"project_id": "project-2"},
        {"email": "other@example.com"},
        {"space_id": "space-1"},
        {"user_id": "7"},
    ):
        assert _refused(caller.get("/files/stream", params={**query, **other}))
        granted = {**query, **other, "access": _grant(**other)}
        assert caller.get("/files/stream", params=granted).status_code == 200
    # The endpoint reads the last of a repeated parameter, and so does this.
    url = "/files/stream?" + "&".join(f"{k}={v}" for k, v in query.items())
    assert _refused(caller.get(f"{url}&project_id=project-2"))

    # Nothing outside the project's own folder.
    for path in ("../outside.txt", "%2e%2e/outside.txt"):
        away = caller.get("/files/stream", params={**query, "path": path})
        assert away.status_code in {400, 404}
    away = caller.get(f"/files/preview/{_grant()}/%2e%2e/outside.txt")
    assert away.status_code in {400, 401, 404}


def test_a_grant_does_not_make_up_for_a_wrong_token(project):
    response = TestClient(_app(), client=LOCAL).get(
        "/files/stream",
        params={**FILES_OF, "path": "clip.mp4", "access": _grant()},
        headers={BRAIN_ACCESS_TOKEN_HEADER: "nope"},
    )
    assert response.status_code == 401
    assert response.json()["detail"]["code"] == "brain_access_token_invalid"


def test_a_grant_carries_no_account_or_session_headers(project):
    from app.run_sync.middleware import cloud_sync_configuration_middleware

    seen = []
    app = FastAPI()
    register_routers(app)
    app.middleware("http")(cloud_sync_configuration_middleware)

    @app.middleware("http")
    async def record(request, call_next):
        seen.append(set(request.headers))
        return await call_next(request)

    install_brain_access(app, CORS)
    caller = TestClient(app, client=REMOTE)
    query = {**FILES_OF, "path": "clip.mp4"}
    account = {
        "Authorization": "Bearer account",
        "X-Desktop-Instance-Id": "desktop",
        "X-Session-ID": "session",
        "X-User-ID": "7",
        "Cookie": "a=b",
        "Range": "bytes=4-6",
    }
    with patch(
        "app.run_sync.middleware.configure_default_cloud_sync_worker"
    ) as configure:
        for route in ("/files/stream", f"/files/preview/{_grant()}/clip.mp4"):
            part = caller.get(
                route, params={**query, "access": _grant()}, headers=account
            )
            assert (part.status_code, part.content) == (206, b"456")
            assert seen.pop() == {"host", "range", "user-agent"}
        configure.assert_not_called()

        # With the token, the same request keeps all of them.
        caller.get(
            "/files/stream", params=query, headers={**account, **WITH_TOKEN}
        )
        configure.assert_called_once()


def test_no_other_route_accepts_a_grant(project):
    app = _app()
    caller = TestClient(app, client=LOCAL)
    grant = _grant()
    query = {**FILES_OF, "path": "clip.mp4", "access": grant}
    accepted = set()
    for route in app.routes:
        if route.path == "/health":
            continue
        path = re.sub(r"\{[^}]+\}", grant, route.path)
        if isinstance(route, WebSocketRoute):
            with pytest.raises(WebSocketDisconnect) as closed:
                with caller.websocket_connect(f"{path}?access={grant}"):
                    pass
            assert closed.value.code == 1008
            continue
        for method in {*route.methods, "POST", "PUT", "DELETE"}:
            response = caller.request(
                method,
                path,
                params=query,
                headers={"Authorization": f"Bearer {grant}"},
            )
            if response.status_code != 401:
                accepted.add((method, route.path))
    assert accepted == {
        ("GET", "/files/stream"),
        ("HEAD", "/files/stream"),
        ("GET", "/files/stream/{filename}"),
        ("HEAD", "/files/stream/{filename}"),
        ("GET", "/files/preview/{access}/{file_path:path}"),
    }


def test_without_a_token_a_grant_does_not_admit_another_computer(
    monkeypatch, project
):
    monkeypatch.delenv(BRAIN_ACCESS_TOKEN_ENV)
    app = _app()
    query = {**FILES_OF, "path": "clip.mp4", "access": _grant()}
    for path in ("/files/stream", f"/files/preview/{_grant()}/clip.mp4"):
        remote = TestClient(app, client=REMOTE).get(path, params=query)
        assert remote.status_code == 403
        local = TestClient(app, client=LOCAL).get(path, params=query)
        assert local.status_code == 200


@pytest.mark.parametrize("start", OTHER_BRAINS)
def test_grants_on_the_desktop_and_the_cli_are_unchanged(
    monkeypatch, project, start
):
    start(monkeypatch)
    guarded = _app()
    plain = FastAPI()
    register_routers(plain)
    query = {**FILES_OF, "path": "clip.mp4"}
    for client in (LOCAL, REMOTE):
        for path, params in (
            ("/files/stream", query),
            ("/files/stream", {**query, "access": _grant()}),
            (f"/files/preview/{_grant()}/clip.mp4", {}),
            ("/files/preview/not-a-grant/clip.mp4", {}),
        ):
            before, after = (
                TestClient(app, client=client).get(path, params=params)
                for app in (plain, guarded)
            )
            assert after.status_code == before.status_code, path
            assert after.content == before.content, path


# --- Browsers ---------------------------------------------------------------


def test_preflight_is_answered_without_reaching_the_app(monkeypatch):
    monkeypatch.setenv(BRAIN_ACCESS_TOKEN_ENV, TOKEN)
    reached = []
    app = FastAPI()

    @app.middleware("http")
    async def record(request, call_next):
        reached.append(request.method)
        return await call_next(request)

    install_brain_access(app, CORS)
    caller = TestClient(app, client=REMOTE)
    preflight = caller.options(
        "/chat",
        headers={
            "Origin": "https://web.example",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": BRAIN_ACCESS_TOKEN_HEADER,
            "Authorization": "Bearer anything",
        },
    )
    assert preflight.status_code == 200
    allowed = preflight.headers["access-control-allow-headers"].lower()
    assert BRAIN_ACCESS_TOKEN_HEADER.lower() in allowed

    # An OPTIONS request that is not a preflight is an ordinary request.
    assert caller.options("/chat").status_code == 401
    refused = caller.post("/chat", headers={"Origin": "https://web.example"})
    assert refused.status_code == 401
    assert refused.headers["access-control-allow-origin"] == "*"
    assert reached == []


# --- The provider -----------------------------------------------------------


@pytest.mark.asyncio
async def test_the_provider_resolves_the_local_user_from_the_token():
    provider = AccessTokenAuth(TOKEN)
    for name in (BRAIN_ACCESS_TOKEN_HEADER, BRAIN_ACCESS_TOKEN_HEADER.lower()):
        assert await provider.authenticate({"headers": {name: TOKEN}}) == {
            "user_id": "local",
            "tenant_id": "default",
        }
    for headers in (
        {},
        {BRAIN_ACCESS_TOKEN_HEADER: "nope"},
        {"authorization": f"Bearer {TOKEN}"},
    ):
        assert await provider.authenticate({"headers": headers}) == {}


def test_control_routes_accept_the_token_without_the_middleware(monkeypatch):
    monkeypatch.setenv(BRAIN_ACCESS_TOKEN_ENV, TOKEN)
    install_brain_access(FastAPI())
    app = FastAPI()

    @app.get("/control")
    async def control(
        principal: Annotated[object, Depends(require_local_control_principal)],
    ):
        return principal

    @app.get("/plain", dependencies=[Depends(get_brain_auth_context)])
    async def plain(request: Request):
        return request.state.brain_auth

    caller = TestClient(app, client=REMOTE)
    assert caller.get("/control", headers=WITH_TOKEN).json() == {
        "kind": "brain_user",
        "user_id": "local",
    }
    identity = caller.get("/plain", headers=WITH_TOKEN).json()
    assert (identity["user_id"], identity["tenant_id"]) == ("local", "default")
    for path in ("/control", "/plain"):
        for headers in (
            None,
            {BRAIN_ACCESS_TOKEN_HEADER: "nope"},
            {"Authorization": f"Bearer {TOKEN}"},
        ):
            assert caller.get(path, headers=headers).status_code == 401


# --- Starting ---------------------------------------------------------------


@pytest.mark.parametrize(
    "host", ["0.0.0.0", "::", "192.168.1.20", "brain.internal", ""]
)
def test_a_network_address_needs_a_token(host):
    message = listen_host_error(host)
    assert BRAIN_ACCESS_TOKEN_ENV in message
    assert "EIGENT_BRAIN_HOST" in message


@pytest.mark.parametrize("host", ["127.0.0.1", "::1", "localhost"])
def test_a_loopback_address_needs_no_token(host):
    assert listen_host_error(host) is None


def test_a_token_allows_a_network_address(monkeypatch):
    monkeypatch.setenv(BRAIN_ACCESS_TOKEN_ENV, TOKEN)
    assert listen_host_error("0.0.0.0") is None


@pytest.mark.parametrize("start", OTHER_BRAINS)
def test_the_desktop_and_the_cli_choose_their_own_address(monkeypatch, start):
    start(monkeypatch)
    assert listen_host_error("0.0.0.0") is None


_RUN_MAIN = """
import json, sys
from unittest.mock import patch
import main

outer = main.api.user_middleware[0].cls.__name__
code = None
with patch("uvicorn.Server.run") as run, patch("uvicorn.run") as reload_run:
    try:
        main.run_standalone()
    except SystemExit as exc:
        code = exc.code
import os
print("RESULT " + json.dumps({
    "outer": outer,
    "code": code,
    "served": run.called or reload_run.called,
    "token_in_env": bool(os.environ.get("EIGENT_BRAIN_ACCESS_TOKEN")),
}))
"""


@pytest.mark.parametrize(
    ("extra", "served", "token_in_env"),
    [
        ({"EIGENT_BRAIN_HOST": "0.0.0.0"}, False, False),
        ({}, True, False),
        (
            {"EIGENT_BRAIN_HOST": "0.0.0.0", BRAIN_ACCESS_TOKEN_ENV: TOKEN},
            True,
            False,
        ),
        # The reloader's child reads the token from the environment again.
        (
            {
                "EIGENT_BRAIN_HOST": "0.0.0.0",
                BRAIN_ACCESS_TOKEN_ENV: TOKEN,
                "EIGENT_DEBUG": "1",
            },
            True,
            True,
        ),
    ],
)
def test_run_standalone(tmp_path, extra, served, token_in_env):
    env = {
        key: value
        for key, value in os.environ.items()
        if key != BRAIN_ACCESS_TOKEN_ENV and not key.startswith("EIGENT_")
    }
    env.update({"HOME": str(tmp_path), "USERPROFILE": str(tmp_path)})
    env.update(extra)
    result = subprocess.run(
        [sys.executable, "-X", "utf8", "-c", _RUN_MAIN],
        cwd=BACKEND_DIR,
        env=env,
        text=True,
        encoding="utf-8",
        capture_output=True,
        timeout=120,
    )
    line = next(
        (
            line
            for line in result.stdout.splitlines()
            if line.startswith("RESULT ")
        ),
        None,
    )
    assert line, result.stdout + result.stderr
    outcome = json.loads(line.removeprefix("RESULT "))
    assert outcome["outer"] == "BrainAccessGuardMiddleware"
    assert outcome["served"] is served
    # Exit code 3: a launcher can tell a failed start from a normal stop. The
    # patched server never reports that it started, which also ends in 3; the
    # reloader returns.
    assert outcome["code"] == (None if "EIGENT_DEBUG" in extra else 3)
    assert outcome["token_in_env"] is token_in_env
    refusal = "without an access token" in result.stderr
    assert refusal is not served
    assert TOKEN not in result.stdout + result.stderr
