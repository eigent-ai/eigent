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
"""Whose data a request works on."""

from __future__ import annotations

import inspect
import json
import sys
import types
from typing import Any, get_args
from unittest.mock import MagicMock, patch

import pytest
from fastapi import Depends, FastAPI, Form, HTTPException, Request, WebSocket
from fastapi.dependencies.utils import get_flat_dependant
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from pydantic import BaseModel

from app.auth import owner_key, owner_of, providers
from app.auth.brain_access import (
    BRAIN_ACCESS_TOKEN_ENV,
    BRAIN_ACCESS_TOKEN_HEADER,
    install_brain_access,
)
from app.auth.brain_auth import (
    BrainAuthContext,
    get_brain_auth_context,
    set_brain_auth_provider,
)
from app.auth.cli_background import CLI_BACKGROUND_ENV
from app.auth.file_access import read_file_access_grant
from app.auth.interface import IAuthProvider
from app.auth.local_control import LOCAL_CONTROL_CAPABILITY_ENV
from app.auth.providers import BRAIN_AUTH_PROVIDER_ENV
from app.auth.request_owner import OWNER_FIELDS
from app.controller import workspace_controller
from app.provider_registry import PROVIDER_MODULES_SETTING, ProviderRegistry
from app.router import register_routers
from app.run_journal.runtime import close_default_run_journal
from app.utils.cdp_browser_state import browser_owner_key

REMOTE = ("203.0.113.8", 50000)
PAT = {"X-Badge": "home:pat"}
SAM = {"X-Badge": "home:sam"}
PAT_OWNER = "home.pat"
SAM_OWNER = "home.sam"
SOMEONE_ELSE = {"email": "sam@example.com", "user_id": "42"}


class _BadgeAuth(IAuthProvider):
    """Knows a caller by ``X-Badge: tenant:user[:channel]``."""

    def credential_present(self, headers) -> bool:
        return bool(headers.get("x-badge"))

    async def authenticate(self, scope) -> dict[str, str]:
        parts = (scope["headers"].get("x-badge") or "").split(":")
        if len(parts) < 2:
            return {}
        identity = {"tenant_id": parts[0], "user_id": parts[1]}
        if len(parts) > 2:
            identity["channel"] = parts[2]
        return identity


@pytest.fixture(autouse=True)
def standalone(monkeypatch):
    for name in (
        "EIGENT_RUNTIME",
        LOCAL_CONTROL_CAPABILITY_ENV,
        CLI_BACKGROUND_ENV,
        BRAIN_AUTH_PROVIDER_ENV,
    ):
        monkeypatch.delenv(name, raising=False)


@pytest.fixture(autouse=True)
def settings_of_this_test(monkeypatch):
    """The Brain reads its provider settings once; each test has its own."""

    monkeypatch.setattr(providers, "get_provider_registry", ProviderRegistry)


@pytest.fixture
def knows_callers(monkeypatch, tmp_path):
    monkeypatch.setenv(
        "EIGENT_RUN_JOURNAL_PATH", str(tmp_path / "journal.sqlite3")
    )
    close_default_run_journal()
    module = types.ModuleType("badge_auth")
    module.register_providers = lambda registry: registry.register(
        "auth", "badge", _BadgeAuth
    )
    monkeypatch.setitem(sys.modules, "badge_auth", module)
    monkeypatch.setenv(PROVIDER_MODULES_SETTING, "badge_auth")
    monkeypatch.setenv(BRAIN_AUTH_PROVIDER_ENV, "badge")
    monkeypatch.setenv("EIGENT_BRAIN_ALLOWED_HOSTS", "testserver")
    yield
    close_default_run_journal()


class _Body(BaseModel):
    email: str
    user_id: str | None = None
    note: str = ""


def _echo() -> FastAPI:
    """Routes that answer with what reached them."""

    app = FastAPI()

    @app.api_route("/query", methods=["GET", "DELETE"])
    async def query(request: Request, email: str = "", user_id: str = ""):
        return {
            "email": email,
            "user_id": user_id,
            "all": [list(pair) for pair in request.query_params.multi_items()],
            "x-user-id": request.headers.get("x-user-id"),
            "x-channel": request.headers.get("x-channel"),
            "channel": getattr(request.state, "channel", None),
        }

    @app.post("/model")
    async def model(body: _Body):
        return body.model_dump()

    @app.post("/raw")
    async def raw(request: Request):
        body = await request.body()
        return {
            "text": body.decode(),
            "length": request.headers.get("content-length"),
        }

    @app.post("/form")
    async def form(email: str = Form(""), note: str = Form("")):
        return {"email": email, "note": note}

    @app.websocket("/ws")
    async def ws(websocket: WebSocket):
        await websocket.accept()
        await websocket.send_json(dict(websocket.query_params))
        await websocket.close()

    from app.router_layer import ChannelSessionMiddleware

    app.add_middleware(ChannelSessionMiddleware)
    install_brain_access(app)
    return app


# --- The owner name ---------------------------------------------------------


def test_each_caller_gets_one_owner_name_of_its_own():
    assert owner_key({"tenant_id": "home", "user_id": "pat"}) == PAT_OWNER
    assert owner_key({"user_id": "pat"}) == "default.pat"
    context = BrainAuthContext("pat", "home", False, True)
    assert owner_key(context) == PAT_OWNER
    with pytest.raises(ValueError):
        owner_key({"tenant_id": "home"})

    callers = [
        ("home", "pat"),
        ("home", "Pat"),
        ("home", "PAT"),
        ("Home", "pat"),
        ("home.pat", "x"),
        ("home", "pat.x"),
        ("home", "pat_x"),
        ("home", "pat=5fx"),
        ("home", "pat|x"),
        ("home", "pat:x"),
        ("home", "pat x"),
        ("home", "pat@example.com"),
        ("home", "user_42"),
        ("user_42", "pat"),
        ("5f42", "pat"),
        ("h", "ome.pat"),
        ("home", "\u00e9"),
        ("home", "e\u0301"),
        ("default", "pat"),
    ]
    keys = [owner_key({"tenant_id": t, "user_id": u}) for t, u in callers]
    # Also where file names ignore case, and after the folder code has
    # replaced what it does not allow.
    assert len({key.lower() for key in keys}) == len(callers)
    for key in keys:
        assert set(key) <= set("abcdefghijklmnopqrstuvwxyz0123456789-=.")
        assert key.count(".") == 1 and not key.startswith(".")
    # A folder named after a caller is never another caller's folder.
    folders = {key for key in keys} | {f"user_{key}" for key in keys}
    assert len(folders) == 2 * len(callers)


# --- Requests ---------------------------------------------------------------


@pytest.mark.parametrize(
    "query",
    [
        "",
        "email=sam%40example.com&user_id=42",
        "email=sam%40example.com",
        "user_id=42",
        "email=&user_id=",
        "email=a&email=sam&user_id=1&user_id=42",
        "%65mail=sam&user%5Fid=42",
        "user_id=42&email=sam&legacy_user_id=sam",
        f"email={PAT_OWNER}&user_id={SAM_OWNER}",
    ],
)
def test_a_request_works_for_its_caller_whatever_owner_it_names(
    knows_callers, query
):
    caller = TestClient(_echo(), client=REMOTE)
    for method in ("GET", "DELETE"):
        seen = caller.request(
            method, f"/query?keep=1&{query}", headers=PAT
        ).json()
        assert (seen["email"], seen["user_id"]) == (PAT_OWNER, PAT_OWNER)
        owners = [pair for pair in seen["all"] if pair[0] != "keep"]
        assert sorted(owners) == sorted(
            [field, PAT_OWNER] for field in OWNER_FIELDS
        )
        assert ["keep", "1"] in seen["all"]
    other = caller.get(f"/query?{query}", headers=SAM).json()
    assert (other["email"], other["user_id"]) == (SAM_OWNER, SAM_OWNER)


def test_other_query_values_arrive_as_they_were_sent(knows_callers):
    caller = TestClient(_echo(), client=REMOTE)
    sent = [
        ("path", "a b/c&d=e"),
        ("q", "caf\u00e9"),
        ("empty", ""),
        ("q", "2"),
    ]
    seen = caller.get("/query", params=sent, headers=PAT).json()
    kept = [tuple(pair) for pair in seen["all"] if pair[0] not in OWNER_FIELDS]
    assert sorted(kept) == sorted(sent)


@pytest.mark.parametrize(
    "content_type",
    ["application/json", "application/x+json", "text/plain", ""],
)
def test_a_body_works_for_its_caller_too(knows_callers, content_type):
    caller = TestClient(_echo(), client=REMOTE)
    headers = {**PAT, "Content-Type": content_type}
    if not content_type:
        del headers["Content-Type"]
    for sent in (
        {**SOMEONE_ELSE, "note": "hi"},
        {"email": "sam@example.com", "note": "hi"},
        {"user_id": 42, "note": "hi"},
        {"email": None, "user_id": None, "note": "hi"},
        {"legacy_user_id": "sam", "email": "sam@example.com", "note": "hi"},
    ):
        answer = caller.post(
            "/raw", content=json.dumps(sent, indent=2), headers=headers
        ).json()
        seen = json.loads(answer["text"])
        assert seen.pop("note") == "hi"
        assert seen.pop("legacy_user_id", PAT_OWNER) == PAT_OWNER
        assert seen == {"email": PAT_OWNER, "user_id": PAT_OWNER}
        assert int(answer["length"]) == len(answer["text"].encode())
    if "json" in content_type:
        model = caller.post(
            "/model",
            content=json.dumps({**SOMEONE_ELSE, "note": "hi"}),
            headers=headers,
        ).json()
        assert model == {
            "email": PAT_OWNER,
            "user_id": PAT_OWNER,
            "note": "hi",
        }


@pytest.mark.parametrize(
    "body",
    [
        b"",
        b'{"note": "hi",  "n": 1}',
        b'[{"email": "sam@example.com"}]',
        b'{"email": "sam@example.com"',
        b'"email"',
        b"\x00\x01binary",
        '{"note": "caf\u00e9"}'.encode(),
    ],
)
def test_a_body_that_names_no_owner_arrives_unchanged(knows_callers, body):
    caller = TestClient(_echo(), client=REMOTE)
    answer = caller.post(
        "/raw",
        content=body,
        headers={**PAT, "Content-Type": "application/json"},
    ).json()
    assert answer["text"].encode() == body
    assert int(answer["length"]) == len(body)


def test_headers_that_name_a_caller_are_replaced(knows_callers):
    caller = TestClient(_echo(), client=REMOTE)
    claimed = {"X-User-ID": "sam", "X-Channel": "slack"}
    seen = caller.get("/query", headers={**PAT, **claimed}).json()
    assert seen["x-user-id"] == PAT_OWNER
    # The channel is the caller's word, unless the credential names one.
    assert (seen["x-channel"], seen["channel"]) == ("slack", "slack")
    seen = caller.get(
        "/query", headers={"X-Badge": "home:pat:cli", **claimed}
    ).json()
    assert seen["x-user-id"] == PAT_OWNER
    assert (seen["x-channel"], seen["channel"]) == ("cli", "cli")


def test_a_form_is_passed_on_and_a_websocket_query_is_not(knows_callers):
    caller = TestClient(_echo(), client=REMOTE)
    form = caller.post(
        "/form", data={"email": "as-sent", "note": "hi"}, headers=PAT
    )
    # No route reads an owner from a form: see the route check below.
    assert form.json() == {"email": "as-sent", "note": "hi"}
    with caller.websocket_connect("/ws?email=sam&x=1", headers=PAT) as ws:
        seen = ws.receive_json()
    assert seen == {
        "x": "1",
        **{field: PAT_OWNER for field in OWNER_FIELDS},
    }


@pytest.mark.parametrize("shared_token", [None, "correct-horse-battery"])
def test_a_brain_for_one_person_takes_the_owner_from_the_request(
    monkeypatch, shared_token
):
    headers = {"X-User-ID": "7", "X-Channel": "web"}
    if shared_token:
        monkeypatch.setenv(BRAIN_ACCESS_TOKEN_ENV, shared_token)
        headers[BRAIN_ACCESS_TOKEN_HEADER] = shared_token
    caller = TestClient(_echo(), client=("127.0.0.1", 50000), headers=headers)
    seen = caller.get("/query?email=pat%40example.com&user_id=7").json()
    assert (seen["email"], seen["user_id"]) == ("pat@example.com", "7")
    assert seen["all"] == [["email", "pat@example.com"], ["user_id", "7"]]
    assert (seen["x-user-id"], seen["x-channel"]) == ("7", "web")
    sent = json.dumps({**SOMEONE_ELSE, "note": "hi"}, indent=2)
    assert caller.post("/raw", content=sent).json()["text"] == sent


# --- Routes -----------------------------------------------------------------


def _request(caller: BrainAuthContext | None) -> Request:
    request = MagicMock()
    request.state = types.SimpleNamespace()
    if caller is not None:
        request.state.brain_auth = caller
    return request


def test_a_route_resolves_its_owner_from_the_caller():
    pat = BrainAuthContext("pat", "home", False, True)
    # A Brain for one person: the owner is the one the request names.
    for request in (None, _request(None), _request(pat)):
        assert owner_of(request, "sam@example.com", 42) == (
            "sam@example.com",
            42,
        )
        assert owner_of(request, "sam@example.com") == (
            "sam@example.com",
            None,
        )

    set_brain_auth_provider(_BadgeAuth())
    assert owner_of(_request(pat), "sam@example.com", 42) == (
        PAT_OWNER,
        PAT_OWNER,
    )
    # Without a caller there is no owner, rather than the one that was named.
    for request in (None, _request(None)):
        with pytest.raises(HTTPException) as refused:
            owner_of(request, "sam@example.com", 42)
        assert refused.value.status_code == 401
    assert browser_owner_key(_request(pat)) == PAT_OWNER


def _brain() -> FastAPI:
    app = FastAPI()
    register_routers(app)
    install_brain_access(app)
    return app


def test_workspace_and_file_routes_work_for_the_caller(knows_callers):
    caller = TestClient(_brain(), client=REMOTE)
    resolver = MagicMock()
    resolver.store.get_binding.return_value = None
    with patch.object(
        workspace_controller, "get_workspace_resolver", return_value=resolver
    ):
        current = caller.get(
            "/workspace/current",
            params={"space_id": "space-1", **SOMEONE_ELSE},
            headers=PAT,
        )
        assert current.status_code == 200
        resolver.store.get_binding.assert_called_once_with(
            PAT_OWNER, "space-1", PAT_OWNER
        )
        assert current.json()["email"] == PAT_OWNER

        caller.delete("/workspace/space-2", params=SOMEONE_ELSE, headers=SAM)
        resolver.store.delete_binding.assert_called_once_with(
            SAM_OWNER, "space-2", SAM_OWNER
        )

        resolver.store.reconcile_bindings.return_value = []
        caller.post(
            "/workspace/reconcile",
            json={**SOMEONE_ELSE, "active_space_ids": ["space-1"]},
            headers=PAT,
        )
        resolver.store.reconcile_bindings.assert_called_once_with(
            PAT_OWNER, {"space-1"}, PAT_OWNER
        )

    grant = caller.post(
        "/files/access",
        json={**SOMEONE_ELSE, "project_id": "project-1"},
        headers=PAT,
    ).json()["access"]
    scope = read_file_access_grant(grant)
    assert (scope.email, scope.user_id) == (PAT_OWNER, PAT_OWNER)
    assert scope.project_id == "project-1"


@pytest.mark.asyncio
async def test_a_route_called_without_the_guard_does_not_trust_the_request():
    set_brain_auth_provider(_BadgeAuth())
    with patch.object(workspace_controller, "get_workspace_resolver") as get:
        with pytest.raises(HTTPException) as refused:
            await workspace_controller.workspace_unbind(
                "space-1", email="sam@example.com", user_id="42"
            )
    assert refused.value.status_code == 401
    get.assert_not_called()

    app = FastAPI()
    seen = {}

    @app.get("/owner", dependencies=[Depends(get_brain_auth_context)])
    async def owner(request: Request, email: str, user_id: str | None = None):
        seen["owner"] = owner_of(request, email, user_id)
        return {}

    TestClient(app).get("/owner", params=SOMEONE_ELSE, headers=PAT)
    assert seen["owner"] == (PAT_OWNER, PAT_OWNER)


# Fields that sound like an owner and are not one, with the reason.
_NOT_AN_OWNER = {
    # The account a relayed command was issued for, as a number. A Brain that
    # knows its callers puts the caller's owner name there, which is not a
    # number, so it refuses such a command instead of running it for someone.
    ("RemoteCommandInboxIn", "user_id"),
}
_SOUNDS_LIKE_AN_OWNER = ("email", "user_id", "owner", "tenant", "account_id")


def _sounds_like_an_owner(name: str) -> bool:
    name = name.lower().replace("-", "_")
    return any(word in name for word in _SOUNDS_LIKE_AN_OWNER)


def _models(annotation: Any) -> list[type[BaseModel]]:
    if inspect.isclass(annotation) and issubclass(annotation, BaseModel):
        return [annotation]
    return [m for arg in get_args(annotation) for m in _models(arg)]


def _nested_owner_fields(model: type[BaseModel], seen=None) -> list[str]:
    seen = seen or {model}
    found = []
    for field in model.model_fields.values():
        for nested in _models(field.annotation):
            if nested in seen:
                continue
            seen.add(nested)
            found += [
                f"{nested.__name__}.{name}"
                for name in nested.model_fields
                if _sounds_like_an_owner(name)
            ]
            found += _nested_owner_fields(nested, seen)
    return found


def test_every_route_names_an_owner_only_where_the_caller_replaces_it():
    """A new way to name an owner has to be covered before it can ship."""

    app = FastAPI()
    register_routers(app)
    problems = []
    owner_routes = 0
    for route in app.routes:
        if not isinstance(route, APIRoute):
            continue
        flat = get_flat_dependant(route.dependant)
        where = f"{sorted(route.methods)} {route.path}"
        for kind, params in (
            ("path", flat.path_params),
            ("header", flat.header_params),
            ("cookie", flat.cookie_params),
        ):
            problems += [
                f"{where}: {kind} {param.alias}"
                for param in params
                if _sounds_like_an_owner(param.alias)
            ]
        for param in flat.query_params:
            if _sounds_like_an_owner(param.alias):
                owner_routes += 1
                if param.alias not in OWNER_FIELDS:
                    problems.append(f"{where}: query {param.alias}")
        for param in flat.body_params:
            models = _models(param.field_info.annotation)
            if not models and _sounds_like_an_owner(param.alias):
                problems.append(f"{where}: form or body value {param.alias}")
            for model in models:
                for name, field in model.model_fields.items():
                    if not _sounds_like_an_owner(name):
                        continue
                    if (model.__name__, name) in _NOT_AN_OWNER:
                        continue
                    owner_routes += 1
                    if name not in OWNER_FIELDS:
                        problems.append(
                            f"{where}: body {model.__name__}.{name}"
                        )
                    elif str not in (
                        field.annotation,
                        *get_args(field.annotation),
                    ):
                        problems.append(
                            f"{where}: {model.__name__}.{name} is not text"
                        )
                if model.model_config.get("extra") == "forbid" and any(
                    name in model.model_fields for name in ("email", "user_id")
                ):
                    missing = {"email", "user_id"} - set(model.model_fields)
                    problems += [
                        f"{where}: {model.__name__} lacks {name}"
                        for name in missing
                    ]
                problems += [
                    f"{where}: nested {name}"
                    for name in _nested_owner_fields(model)
                ]
    assert problems == []
    # The check looks at the routes it is meant for.
    assert owner_routes > 50
