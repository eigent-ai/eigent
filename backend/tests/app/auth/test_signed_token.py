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
"""A Brain that checks signed access tokens."""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import os
import re
import subprocess
import sys
import time
import types
from pathlib import Path
from unittest.mock import patch

import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec, ed25519, rsa
from fastapi import Depends, FastAPI, Request, WebSocket
from fastapi.testclient import TestClient
from starlette.routing import Route, WebSocketRoute
from starlette.websockets import WebSocketDisconnect

from app.auth import providers, signed_token
from app.auth.brain_access import (
    BRAIN_ACCESS_TOKEN_ENV,
    BRAIN_ACCESS_TOKEN_HEADER,
    BRAIN_ALLOWED_HOSTS_ENV,
    CORS_ORIGINS_ENV,
    BrainAccess,
    auth_provider_selected,
    capture_brain_access,
    install_brain_access,
    listen_host_error,
)
from app.auth.brain_auth import get_brain_auth_context, get_brain_auth_provider
from app.auth.cli_background import CLI_BACKGROUND_ENV
from app.auth.file_access import FileAccessScope, issue_file_access_grant
from app.auth.interface import AuthRefused, IAuthProvider, NoneAuth
from app.auth.local_control import (
    LOCAL_CONTROL_CAPABILITY_ENV,
    LOCAL_CONTROL_CAPABILITY_HEADER,
)
from app.auth.providers import BRAIN_AUTH_PROVIDER_ENV, create_auth_provider
from app.auth.signed_token import (
    TOKEN_ALGORITHMS_ENV,
    TOKEN_AUDIENCE_ENV,
    TOKEN_CLAIMS_ENV,
    TOKEN_ISSUER_ENV,
    TOKEN_KEYS_FILE_ENV,
    TOKEN_KEYS_URL_ENV,
    SignedTokenAuth,
)
from app.provider_registry import (
    PROVIDER_MODULES_SETTING,
    ProviderConfigError,
    ProviderRegistry,
)
from app.router import register_routers

BACKEND_DIR = Path(__file__).resolve().parents[3]
ISSUER = "https://signin.example"
AUDIENCE = "brain-1"
SHARED_TOKEN = "correct-horse-battery-staple"
LOCAL = ("127.0.0.1", 50000)
REMOTE = ("203.0.113.8", 50000)
CORS = {
    "allow_origins": ["*"],
    "allow_methods": ["*"],
    "allow_headers": ["*"],
}
SETTINGS = (
    BRAIN_AUTH_PROVIDER_ENV,
    TOKEN_ISSUER_ENV,
    TOKEN_AUDIENCE_ENV,
    TOKEN_KEYS_FILE_ENV,
    TOKEN_KEYS_URL_ENV,
    TOKEN_ALGORITHMS_ENV,
    TOKEN_CLAIMS_ENV,
    BRAIN_ALLOWED_HOSTS_ENV,
    CORS_ORIGINS_ENV,
)
# The host name that the test client calls.
TEST_HOST = "testserver"


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


class Signer:
    """A sign-in service with a key pair that exists only in this test."""

    def __init__(self, algorithm: str = "ES256", kid: str | None = "key-1"):
        self.algorithm = algorithm
        self.kid = kid
        if algorithm == "ES256":
            self.private = ec.generate_private_key(ec.SECP256R1())
            jwk_of = jwt.algorithms.ECAlgorithm.to_jwk
        elif algorithm == "RS256":
            self.private = rsa.generate_private_key(65537, 2048)
            jwk_of = jwt.algorithms.RSAAlgorithm.to_jwk
        else:
            self.private = ed25519.Ed25519PrivateKey.generate()
            jwk_of = jwt.algorithms.OKPAlgorithm.to_jwk
        self.public_jwk = jwk_of(self.private.public_key(), as_dict=True)
        self.private_jwk = jwk_of(self.private, as_dict=True)
        if kid:
            self.public_jwk["kid"] = kid
            self.private_jwk["kid"] = kid

    def public_pem(self) -> bytes:
        return self.private.public_key().public_bytes(
            serialization.Encoding.PEM,
            serialization.PublicFormat.SubjectPublicKeyInfo,
        )

    def private_pem(self) -> bytes:
        return self.private.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.PKCS8,
            serialization.NoEncryption(),
        )

    def claims(self, **changed) -> dict:
        now = int(time.time())
        claims = {
            "iss": ISSUER,
            "aud": AUDIENCE,
            "sub": "user-7",
            "tenant_id": "tenant-3",
            "role": "editor",
            "channel": "cli",
            "iat": now,
            "exp": now + 300,
        }
        claims.update(changed)
        return {k: v for k, v in claims.items() if v is not None}

    def token(self, *, kid: str | None = "", **changed) -> str:
        headers = {"kid": self.kid if kid == "" else kid}
        return jwt.encode(
            self.claims(**changed),
            self.private,
            algorithm=self.algorithm,
            headers={k: v for k, v in headers.items() if v},
        )


def _key_set(*signers: Signer) -> str:
    return json.dumps({"keys": [signer.public_jwk for signer in signers]})


@pytest.fixture(autouse=True)
def settings_of_this_test(monkeypatch):
    """The Brain reads its provider settings once; each test has its own."""

    monkeypatch.setattr(providers, "get_provider_registry", ProviderRegistry)


@pytest.fixture(autouse=True)
def standalone(monkeypatch):
    for name in (
        "EIGENT_RUNTIME",
        LOCAL_CONTROL_CAPABILITY_ENV,
        CLI_BACKGROUND_ENV,
        *SETTINGS,
    ):
        monkeypatch.delenv(name, raising=False)


@pytest.fixture
def signer() -> Signer:
    return Signer()


@pytest.fixture
def keys_file(tmp_path, signer) -> Path:
    path = tmp_path / "keys.json"
    path.write_text(_key_set(signer))
    return path


@pytest.fixture
def configured(monkeypatch, keys_file) -> None:
    monkeypatch.setenv(BRAIN_AUTH_PROVIDER_ENV, "signed_token")
    monkeypatch.setenv(TOKEN_ISSUER_ENV, ISSUER)
    monkeypatch.setenv(TOKEN_AUDIENCE_ENV, AUDIENCE)
    monkeypatch.setenv(TOKEN_KEYS_FILE_ENV, str(keys_file))
    monkeypatch.setenv(BRAIN_ALLOWED_HOSTS_ENV, TEST_HOST)


def _with(token: str) -> dict:
    return {BRAIN_ACCESS_TOKEN_HEADER: token}


async def _identity(provider: IAuthProvider, token: str | None) -> dict:
    return await provider.authenticate(
        {"headers": _with(token) if token is not None else {}}
    )


async def _refusal(provider: IAuthProvider, token: str | None):
    with pytest.raises(AuthRefused) as refused:
        await _identity(provider, token)
    return refused.value.status_code, refused.value.code


# --- What a token must be ---------------------------------------------------


@pytest.mark.asyncio
async def test_a_signed_token_says_who_is_calling(configured, signer):
    provider = create_auth_provider()
    assert isinstance(provider, SignedTokenAuth)
    assert await _identity(provider, signer.token()) == {
        "user_id": "user-7",
        "tenant_id": "tenant-3",
        "role": "editor",
        "channel": "cli",
    }
    # The role and the channel are optional.
    assert await _identity(
        provider, signer.token(role=None, channel=None)
    ) == {"user_id": "user-7", "tenant_id": "tenant-3"}
    # A token may be meant for several runtimes.
    several = signer.token(aud=["brain-0", AUDIENCE])
    assert (await _identity(provider, several))["user_id"] == "user-7"


def _unsigned(signer: Signer, **changed) -> str:
    header = _b64(json.dumps({"alg": "none", "typ": "JWT"}).encode())
    return f"{header}.{_b64(json.dumps(signer.claims(**changed)).encode())}."


def _signed_with_the_public_key_as_a_secret(signer: Signer) -> str:
    header = _b64(
        json.dumps({"alg": "HS256", "typ": "JWT", "kid": signer.kid}).encode()
    )
    body = f"{header}.{_b64(json.dumps(signer.claims()).encode())}"
    for secret in (signer.public_pem(), json.dumps(signer.public_jwk)):
        secret = secret if isinstance(secret, bytes) else secret.encode()
        signature = hmac.new(secret, body.encode(), hashlib.sha256).digest()
        yield f"{body}.{_b64(signature)}"


@pytest.mark.asyncio
async def test_a_token_that_fails_a_check_is_refused(configured, signer):
    provider = create_auth_provider()
    invalid = (401, "brain_access_token_invalid")
    now = int(time.time())
    stranger = Signer()

    assert await _refusal(provider, None) == (
        401,
        "brain_access_token_required",
    )
    assert await _refusal(provider, "") == (401, "brain_access_token_required")
    assert await _refusal(provider, signer.token(exp=now - 120)) == (
        401,
        "brain_access_token_expired",
    )
    body, _, signature = signer.token().rpartition(".")
    other_body = signer.token(sub="user-8").rpartition(".")[0]
    for name, token in {
        "another signer, same key name": stranger.token(),
        "a key that is not known": signer.token(kid="key-9"),
        "another audience": signer.token(aud="brain-2"),
        "no audience": signer.token(aud=None),
        "another issuer": signer.token(iss="https://other.example"),
        "no issuer": signer.token(iss=None),
        "no expiry": signer.token(exp=None),
        "not valid yet": signer.token(nbf=now + 600),
        "no subject": signer.token(sub=None),
        "no tenant": signer.token(tenant_id=None),
        "empty tenant": signer.token(tenant_id=""),
        "tenant is not text": signer.token(tenant_id=3),
        "tenant is a list": signer.token(tenant_id=["tenant-3"]),
        "tenant climbs out of a folder": signer.token(tenant_id="../other"),
        "subject has a path": signer.token(sub="a/b"),
        "subject has a backslash": signer.token(sub="a\\b"),
        "subject is a dot folder": signer.token(sub=".."),
        "subject has a line break": signer.token(sub="a\nb"),
        "subject is too long": signer.token(sub="a" * 256),
        "role is not text": signer.token(role=["editor"]),
        "channel is not text": signer.token(channel=7),
        "no signature": _unsigned(signer),
        "signature cut off": f"{body}.",
        "signature of another token": f"{other_body}.{signature}",
        "changed after signing": f"{body}x.{signature}",
        "not a token": "nope",
        "the shared token": SHARED_TOKEN,
        "two parts": "a.b",
        "not ASCII": "caf\u00e9.caf\u00e9.caf\u00e9",
    }.items():
        assert await _refusal(provider, token) == invalid, name
    for token in _signed_with_the_public_key_as_a_secret(signer):
        assert await _refusal(provider, token) == invalid


@pytest.mark.asyncio
async def test_a_token_names_its_key_when_there_are_several(
    monkeypatch, tmp_path, configured, signer
):
    second = Signer(kid="key-2")
    several = tmp_path / "several.json"
    several.write_text(_key_set(signer, second))
    monkeypatch.setenv(TOKEN_KEYS_FILE_ENV, str(several))
    provider = create_auth_provider()

    for known in (signer, second):
        assert (await _identity(provider, known.token()))["user_id"]
    assert await _refusal(provider, signer.token(kid=None)) == (
        401,
        "brain_access_token_invalid",
    )
    # The name picks the key: the other key's signature does not pass.
    assert await _refusal(provider, second.token(kid="key-1")) == (
        401,
        "brain_access_token_invalid",
    )


@pytest.mark.asyncio
@pytest.mark.parametrize("algorithm", ["ES256", "RS256", "EdDSA"])
@pytest.mark.parametrize("form", ["key set", "one key", "pem"])
async def test_each_kind_of_public_key_file_works(
    monkeypatch, tmp_path, configured, algorithm, form
):
    signer = Signer(algorithm, kid=None if form == "pem" else "key-1")
    path = tmp_path / "public"
    if form == "pem":
        path.write_bytes(signer.public_pem())
    elif form == "one key":
        path.write_text(json.dumps(signer.public_jwk))
    else:
        path.write_text(_key_set(signer))
    monkeypatch.setenv(TOKEN_KEYS_FILE_ENV, str(path))
    provider = create_auth_provider()

    assert (await _identity(provider, signer.token()))["user_id"] == "user-7"
    # A lone key serves a token that does not name one.
    assert (await _identity(provider, signer.token(kid=None)))["user_id"]
    assert await _refusal(provider, Signer(algorithm).token()) == (
        401,
        "brain_access_token_invalid",
    )


@pytest.mark.asyncio
async def test_a_key_is_used_only_for_its_own_algorithm(
    monkeypatch, tmp_path, configured
):
    signer = Signer("RS256")
    signer.public_jwk["alg"] = "RS256"
    path = tmp_path / "rsa.json"
    path.write_text(_key_set(signer))
    monkeypatch.setenv(TOKEN_KEYS_FILE_ENV, str(path))
    provider = create_auth_provider()

    assert (await _identity(provider, signer.token()))["user_id"] == "user-7"
    other = jwt.encode(
        signer.claims(), signer.private, "PS256", headers={"kid": "key-1"}
    )
    assert await _refusal(provider, other) == (
        401,
        "brain_access_token_invalid",
    )

    # A key cannot check a signature of another kind of key.
    elliptic = Signer("ES256")
    forged = jwt.encode(
        signer.claims(), elliptic.private, "ES256", headers={"kid": "key-1"}
    )
    assert await _refusal(provider, forged) == (
        401,
        "brain_access_token_invalid",
    )


@pytest.mark.asyncio
async def test_the_accepted_algorithms_can_be_narrowed(
    monkeypatch, tmp_path, configured
):
    elliptic, other = Signer("ES256"), Signer("RS256", kid="key-2")
    path = tmp_path / "both.json"
    path.write_text(_key_set(elliptic, other))
    monkeypatch.setenv(TOKEN_KEYS_FILE_ENV, str(path))
    monkeypatch.setenv(TOKEN_ALGORITHMS_ENV, " ES256 , EdDSA ")
    provider = create_auth_provider()

    assert (await _identity(provider, elliptic.token()))["user_id"]
    assert await _refusal(provider, other.token()) == (
        401,
        "brain_access_token_invalid",
    )


@pytest.mark.asyncio
async def test_claims_can_have_other_names(monkeypatch, configured, signer):
    monkeypatch.setenv(
        TOKEN_CLAIMS_ENV, "user_id = email, tenant_id=tid ,role=groups,"
    )
    provider = create_auth_provider()
    token = signer.token(
        email="pat@example.com", tid="tenant-9", groups="admin", role=["x"]
    )
    assert await _identity(provider, token) == {
        "user_id": "pat@example.com",
        "tenant_id": "tenant-9",
        "role": "admin",
        "channel": "cli",
    }
    # The renamed claim is the one that is required.
    assert await _refusal(provider, signer.token(email="pat@example.com")) == (
        401,
        "brain_access_token_invalid",
    )


# --- Settings ---------------------------------------------------------------


def _start_error(monkeypatch, **settings) -> str:
    for name, value in settings.items():
        if value is None:
            monkeypatch.delenv(name, raising=False)
        else:
            monkeypatch.setenv(name, value)
    with pytest.raises((ValueError, TypeError)) as error:
        capture_brain_access()
    return str(error.value)


def test_a_provider_that_cannot_be_built_stops_the_start(
    monkeypatch, tmp_path, configured, signer
):
    def error(**settings):
        with monkeypatch.context() as scoped:
            return _start_error(scoped, **settings)

    assert TOKEN_ISSUER_ENV in error(**{TOKEN_ISSUER_ENV: None})
    assert TOKEN_AUDIENCE_ENV in error(**{TOKEN_AUDIENCE_ENV: " "})
    for missing in (
        {TOKEN_KEYS_FILE_ENV: None},
        {TOKEN_KEYS_URL_ENV: "https://signin.example/keys"},
    ):
        message = error(**missing)
        assert TOKEN_KEYS_FILE_ENV in message and TOKEN_KEYS_URL_ENV in message

    files = {
        "missing": None,
        "empty.json": b"",
        "not-keys.json": b'{"keys": "none"}',
        "no-keys.json": b'{"keys": []}',
        "private.json": json.dumps({"keys": [signer.private_jwk]}).encode(),
        "private.pem": signer.private_pem(),
        "shared-secret.json": json.dumps(
            {"keys": [{"kty": "oct", "k": _b64(b"secret"), "kid": "key-1"}]}
        ).encode(),
        "for-encryption.json": json.dumps(
            {"keys": [{**signer.public_jwk, "use": "enc"}]}
        ).encode(),
    }
    for name, content in files.items():
        path = tmp_path / name
        if content is not None:
            path.write_bytes(content)
        message = error(**{TOKEN_KEYS_FILE_ENV: str(path)})
        assert TOKEN_KEYS_FILE_ENV in message, name
        assert "PRIVATE" not in message and '"d"' not in message

    for address in (
        "http://signin.example/keys",
        "ftp://signin.example/keys",
        "signin.example/keys",
        "http://203.0.113.8/keys",
    ):
        message = error(
            **{TOKEN_KEYS_FILE_ENV: None, TOKEN_KEYS_URL_ENV: address}
        )
        assert TOKEN_KEYS_URL_ENV in message, address

    for algorithms in ("HS256", "ES256,HS512", "none", ","):
        assert TOKEN_ALGORITHMS_ENV in error(
            **{TOKEN_ALGORITHMS_ENV: algorithms}
        )
    for claims in ("tenant", "owner=sub", "tenant_id="):
        assert TOKEN_CLAIMS_ENV in error(**{TOKEN_CLAIMS_ENV: claims})
    for name in ("signed", "missing_module:build", "json:nothing"):
        assert BRAIN_AUTH_PROVIDER_ENV in error(
            **{BRAIN_AUTH_PROVIDER_ENV: name}
        )
    # Nothing was left half configured.
    assert capture_brain_access().provider is not None


@pytest.mark.parametrize(
    "address", ["https://signin.example/keys", "http://127.0.0.1:9/keys"]
)
def test_a_keys_address_is_not_read_at_startup(monkeypatch, address):
    monkeypatch.setenv(BRAIN_AUTH_PROVIDER_ENV, "signed_token")
    monkeypatch.setenv(TOKEN_ISSUER_ENV, ISSUER)
    monkeypatch.setenv(TOKEN_AUDIENCE_ENV, AUDIENCE)
    monkeypatch.setenv(TOKEN_KEYS_URL_ENV, address)
    with patch("httpx.get") as get:
        assert capture_brain_access().provider is not None
    get.assert_not_called()


@pytest.mark.parametrize("value", ["", "  ", "none", "None"])
def test_without_the_setting_nothing_changes(monkeypatch, value):
    monkeypatch.setenv(BRAIN_AUTH_PROVIDER_ENV, value)
    # Its other settings do nothing on their own.
    monkeypatch.setenv(TOKEN_ISSUER_ENV, ISSUER)
    install_brain_access(FastAPI())
    assert capture_brain_access() == BrainAccess(standalone=True)
    assert isinstance(get_brain_auth_provider(), NoneAuth)
    assert "0.0.0.0" in listen_host_error("0.0.0.0")
    assert not auth_provider_selected()


def _desktop(monkeypatch):
    monkeypatch.setenv("EIGENT_RUNTIME", "electron")
    monkeypatch.setenv(LOCAL_CONTROL_CAPABILITY_ENV, "renderer")


def _desktop_without_capability(monkeypatch):
    monkeypatch.setenv("EIGENT_RUNTIME", "electron")


def _started_by_cli(monkeypatch):
    monkeypatch.setenv(CLI_BACKGROUND_ENV, "1")


OTHER_BRAINS = [_desktop, _desktop_without_capability, _started_by_cli]


@pytest.mark.parametrize("start", OTHER_BRAINS)
@pytest.mark.parametrize("usable", [True, False])
def test_the_desktop_and_the_cli_ignore_the_setting(
    monkeypatch, configured, signer, start, usable
):
    start(monkeypatch)
    if not usable:
        monkeypatch.delenv(TOKEN_ISSUER_ENV)
    guarded = _app()
    assert capture_brain_access() == BrainAccess(standalone=False)
    assert isinstance(get_brain_auth_provider(), NoneAuth)
    assert not auth_provider_selected()

    plain = FastAPI()
    register_routers(plain)
    for client in (LOCAL, REMOTE):
        for path in ("/skills", "/runs/missing", "/files", "/openapi.json"):
            for headers in (None, _with(signer.token())):
                before, after = (
                    TestClient(app, client=client).get(path, headers=headers)
                    for app in (plain, guarded)
                )
                assert after.status_code == before.status_code, path
                if path != "/openapi.json":
                    assert after.json() == before.json(), path


# --- Every route ------------------------------------------------------------


def _app() -> FastAPI:
    app = FastAPI()

    @app.websocket("/ws")
    async def ws(websocket: WebSocket):
        await websocket.accept()
        await websocket.send_text("hello")
        await websocket.close()

    @app.get("/whoami", dependencies=[Depends(get_brain_auth_context)])
    async def whoami(request: Request):
        return request.state.brain_auth

    register_routers(app)
    install_brain_access(app, CORS)
    return app


def _every_route(app: FastAPI) -> list[tuple[str, str]]:
    routes = []
    for route in app.routes:
        # A new kind of route has to be added here to be covered.
        assert isinstance(route, Route | WebSocketRoute), route
        path = re.sub(r"\{[^}]+\}", "probe", route.path)
        if isinstance(route, WebSocketRoute):
            routes.append(("WEBSOCKET", path))
            continue
        routes.extend((method, path) for method in sorted(route.methods))
    return routes


def _answers(app: FastAPI, client, headers=None) -> dict:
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


def _all_refused(app: FastAPI, code: str) -> dict:
    return {
        (method, path): (
            1008
            if method == "WEBSOCKET"
            else 401
            if method == "HEAD"
            else (401, code)
        )
        for method, path in _every_route(app)
        if path != "/health"
    }


@pytest.mark.parametrize("client", [LOCAL, REMOTE])
def test_every_route_needs_a_signed_token(
    monkeypatch, configured, signer, client
):
    # A shared token that is also set opens nothing.
    monkeypatch.setenv(BRAIN_ACCESS_TOKEN_ENV, SHARED_TOKEN)
    app = _app()
    assert len(_every_route(app)) > 100
    required = _all_refused(app, "brain_access_token_required")
    assert _answers(app, client) == required
    # Nothing else stands in for it, wherever a valid token is put.
    good = signer.token()
    elsewhere = {
        "Authorization": f"Bearer {good}",
        LOCAL_CONTROL_CAPABILITY_HEADER: good,
        "X-Eigent-CLI-Token": good,
        "Cookie": f"token={good}",
        "X-Forwarded-For": "127.0.0.1",
        "X-User-ID": "user-7",
    }
    assert _answers(app, client, elsewhere) == required

    invalid = _all_refused(app, "brain_access_token_invalid")
    for token in (
        SHARED_TOKEN,
        Signer().token(),
        signer.token(aud="brain-2"),
        signer.token(iss="https://other.example"),
    ):
        assert _answers(app, client, _with(token)) == invalid
    expired = signer.token(exp=int(time.time()) - 120)
    assert _answers(app, client, _with(expired)) == _all_refused(
        app, "brain_access_token_expired"
    )
    assert TestClient(app, client=client).get("/health").status_code == 200


@pytest.mark.parametrize("client", [LOCAL, REMOTE])
def test_a_signed_token_opens_ordinary_and_control_routes(
    configured, signer, client
):
    caller = TestClient(_app(), client=client, headers=_with(signer.token()))
    with patch(
        "app.controller.mcp_controller.read_mcp_config",
        return_value={"mcpServers": {}},
    ):
        assert caller.get("/mcp/list").json() == {"mcpServers": {}}
    with caller.websocket_connect("/ws") as websocket:
        assert websocket.receive_text() == "hello"
    with patch(
        "app.controller.run_controller.get_default_run_journal"
    ) as journal:
        journal.return_value.get_run.return_value = None
        assert caller.get("/runs/missing").status_code == 404


def test_routes_see_the_caller_that_the_token_names(configured, signer):
    app = _app()
    for sub, tenant in (("user-7", "tenant-3"), ("user-8", "tenant-4")):
        token = signer.token(sub=sub, tenant_id=tenant, role="viewer")
        seen = TestClient(app, client=REMOTE).get(
            "/whoami",
            # What the request says about itself is not who is calling.
            headers={**_with(token), "X-User-ID": "someone-else"},
        )
        assert seen.status_code == 200
        identity = seen.json()
        assert (identity["user_id"], identity["tenant_id"]) == (sub, tenant)
        assert (identity["role"], identity["channel"]) == ("viewer", "cli")
        assert identity["credential_present"] is True


def test_a_token_is_checked_once_for_each_request(configured, signer):
    app = _app()
    provider = get_brain_auth_provider()
    with patch.object(
        provider, "authenticate", wraps=provider.authenticate
    ) as checked:
        caller = TestClient(app, client=REMOTE, headers=_with(signer.token()))
        assert caller.get("/whoami").status_code == 200
    assert checked.call_count == 1


def test_a_file_link_does_not_stand_in_for_a_signed_token(configured, signer):
    app = _app()
    files = {"email": "user@example.com", "project_id": "project-1"}
    grant = issue_file_access_grant(FileAccessScope.of(**files))[0]
    caller = TestClient(app, client=LOCAL)
    for path, params in (
        ("/files/stream", {**files, "path": "clip.mp4", "access": grant}),
        (f"/files/preview/{grant}/clip.mp4", {}),
    ):
        refused = caller.get(path, params=params)
        assert refused.status_code == 401
        assert refused.json()["detail"]["code"] == (
            "brain_access_token_required"
        )


def test_a_browser_can_read_why_it_was_refused(
    monkeypatch, configured, signer
):
    monkeypatch.setenv(CORS_ORIGINS_ENV, "https://web.example")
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
        },
    )
    assert preflight.status_code == 200
    refused = caller.post("/chat", headers={"Origin": "https://web.example"})
    assert refused.status_code == 401
    assert refused.headers["access-control-allow-origin"] == "*"
    assert reached == []
    # A page that is not listed gets no answer it can read.
    other = caller.options(
        "/chat",
        headers={
            "Origin": "https://other.example",
            "Access-Control-Request-Method": "POST",
        },
    )
    assert other.status_code == 403
    assert reached == []


def test_a_refused_token_is_not_written_to_the_log(configured, signer, caplog):
    app = _app()
    caplog.set_level(logging.DEBUG)
    tokens = [
        Signer().token(),
        signer.token(exp=1),
        signer.token(kid="key-9"),
        signer.token(),
    ]
    for token in tokens:
        TestClient(app, client=REMOTE).get("/skills", headers=_with(token))
    for token in tokens:
        for part in token.split("."):
            assert part not in caplog.text


def test_a_network_address_is_allowed_with_a_provider(configured):
    assert listen_host_error("0.0.0.0") is None
    assert listen_host_error("127.0.0.1") is None
    assert auth_provider_selected()


# --- Host names and web pages -----------------------------------------------


def _code(response) -> tuple[int, str]:
    return response.status_code, response.json()["detail"]["code"]


def _get(app, host: str | None, headers: dict | None = None, path="/whoami"):
    caller = TestClient(app, client=REMOTE)
    request = caller.build_request("GET", path, headers=headers)
    if host is None:
        del request.headers["host"]
    else:
        request.headers["host"] = host
    return caller.send(request)


@pytest.mark.parametrize(
    "listed", [None, "Brain.Example.com, *.internal.example"]
)
def test_the_brain_answers_only_to_its_own_host_names(
    monkeypatch, configured, signer, listed
):
    if listed is None:
        monkeypatch.delenv(BRAIN_ALLOWED_HOSTS_ENV)
    else:
        monkeypatch.setenv(BRAIN_ALLOWED_HOSTS_ENV, listed)
    app = _app()
    token = _with(signer.token())
    accepted = ["localhost", "LOCALHOST:5001", "127.0.0.1:5001", "[::1]:5001"]
    refused = [
        TEST_HOST,
        "brain.example.com.attacker.example",
        "attacker.example",
        "notbrain.example.com",
        "internal.example",
        "203.0.113.8:5001",
        "",
        None,
    ]
    if listed:
        accepted += [
            "brain.example.com",
            "BRAIN.example.com:8443",
            "a.internal.example",
            "a.b.internal.example:443",
        ]
    else:
        refused += ["brain.example.com", "a.internal.example"]
    for host in accepted:
        assert _get(app, host, token).status_code == 200, host
        # The host name alone opens nothing.
        assert _code(_get(app, host)) == (401, "brain_access_token_required")
    for host in refused:
        for headers in (token, None):
            assert _code(_get(app, host, headers)) == (
                400,
                "brain_host_not_allowed",
            ), host
        assert _get(app, host, path="/health").status_code == 200
    with pytest.raises(WebSocketDisconnect) as closed:
        with TestClient(app, client=REMOTE).websocket_connect(
            "/ws", headers={**token, "Host": "attacker.example"}
        ):
            pass
    assert closed.value.code == 1008


def test_any_host_name_can_be_allowed_on_purpose(
    monkeypatch, configured, signer
):
    monkeypatch.setenv(BRAIN_ALLOWED_HOSTS_ENV, "*")
    app = _app()
    token = _with(signer.token())
    assert _get(app, "anything.example", token).status_code == 200
    assert _code(_get(app, "", token)) == (400, "brain_host_not_allowed")


@pytest.mark.parametrize(
    "listed", [None, "https://app.example, http://localhost:5173"]
)
def test_only_listed_web_pages_may_call(
    monkeypatch, configured, signer, listed
):
    if listed:
        monkeypatch.setenv(CORS_ORIGINS_ENV, listed)
    app = _app()
    token = _with(signer.token())

    def call(origin, headers=token):
        with_origin = {
            **(headers or {}),
            **({"Origin": origin} if origin else {}),
        }
        return _get(app, TEST_HOST, with_origin)

    accepted = [
        None,
        # Not a web page: a desktop window or a file. The token decides.
        "null",
        "file://",
        # A page that this Brain served itself.
        f"http://{TEST_HOST}",
        f"https://{TEST_HOST}",
    ]
    refused = [
        "https://other.example",
        "https://app.example.attacker.example",
        "http://app.example",
        "HTTPS://OTHER.EXAMPLE",
        f"http://{TEST_HOST}:9999",
    ]
    if listed:
        accepted += ["https://app.example", "http://localhost:5173"]
    else:
        refused += ["https://app.example", "http://localhost:5173"]
    for origin in accepted:
        assert call(origin).status_code == 200, origin
        assert _code(call(origin, None)) == (
            401,
            "brain_access_token_required",
        ), origin
    for origin in refused:
        for headers in (token, None):
            assert _code(call(origin, headers)) == (
                403,
                "brain_origin_not_allowed",
            ), origin


def test_a_web_page_reads_answers_only_when_it_is_listed(
    monkeypatch, configured, signer
):
    monkeypatch.setenv(CORS_ORIGINS_ENV, "https://app.example")
    app = FastAPI()
    # What the Brain passes when origins are listed: see app/__init__.py.
    install_brain_access(
        app,
        {
            "allow_origins": ["https://app.example"],
            "allow_methods": ["*"],
            "allow_headers": ["*"],
        },
    )
    caller = TestClient(app, client=REMOTE)
    listed = caller.get("/skills", headers={"Origin": "https://app.example"})
    assert _code(listed) == (401, "brain_access_token_required")
    assert (
        listed.headers["access-control-allow-origin"] == "https://app.example"
    )
    other = caller.get("/skills", headers={"Origin": "https://other.example"})
    assert _code(other) == (403, "brain_origin_not_allowed")
    assert "access-control-allow-origin" not in other.headers


@pytest.mark.parametrize("shared_token", [None, SHARED_TOKEN])
def test_without_a_provider_host_names_and_pages_are_not_checked(
    monkeypatch, shared_token
):
    headers = {"Origin": "https://other.example"}
    if shared_token:
        monkeypatch.setenv(BRAIN_ACCESS_TOKEN_ENV, shared_token)
        headers[BRAIN_ACCESS_TOKEN_HEADER] = shared_token
    app = _app()
    assert capture_brain_access().allowed_hosts == ()
    caller = TestClient(app, client=LOCAL)
    request = caller.build_request("GET", "/whoami", headers=headers)
    request.headers["host"] = "anything.example"
    assert caller.send(request).status_code == 200


# --- A provider of your own -------------------------------------------------


class _HeaderNameAuth(IAuthProvider):
    def credential_present(self, headers) -> bool:
        return bool(headers.get("x-badge"))

    async def authenticate(self, scope) -> dict[str, str]:
        badge = scope["headers"].get("x-badge")
        if badge == "revoked":
            raise AuthRefused("badge_revoked", "No longer valid.", 403)
        if badge != "pat":
            return {}
        return {"user_id": "pat", "tenant_id": "home"}


def test_another_provider_is_chosen_by_the_same_setting(monkeypatch):
    module = types.ModuleType("my_brain_auth")

    def register_providers(registry):
        registry.register("auth", "badge", _HeaderNameAuth)
        registry.register("auth", "wrong", dict)

    module.register_providers = register_providers
    monkeypatch.setitem(sys.modules, "my_brain_auth", module)
    monkeypatch.setenv(PROVIDER_MODULES_SETTING, "my_brain_auth")
    monkeypatch.setenv(BRAIN_AUTH_PROVIDER_ENV, "wrong")
    with pytest.raises(ProviderConfigError, match="IAuthProvider"):
        create_auth_provider()

    monkeypatch.setenv(BRAIN_AUTH_PROVIDER_ENV, "badge")
    monkeypatch.setenv(BRAIN_ALLOWED_HOSTS_ENV, TEST_HOST)
    app = _app()
    assert isinstance(get_brain_auth_provider(), _HeaderNameAuth)
    caller = TestClient(app, client=REMOTE)

    seen = caller.get("/whoami", headers={"X-Badge": "pat"}).json()
    assert (seen["user_id"], seen["tenant_id"]) == ("pat", "home")
    assert (seen["role"], seen["channel"]) == (None, None)
    for badge, expected in (
        (None, (401, "brain_access_token_required")),
        ("sam", (401, "brain_access_token_invalid")),
        ("revoked", (403, "badge_revoked")),
    ):
        refused = caller.get(
            "/whoami", headers={"X-Badge": badge} if badge else None
        )
        code = refused.json()["detail"]["code"]
        assert (refused.status_code, code) == expected
    assert caller.get("/health").status_code == 200


def test_routes_refuse_by_themselves_without_the_guard(configured, signer):
    install_brain_access(FastAPI())
    app = FastAPI()

    @app.get("/plain", dependencies=[Depends(get_brain_auth_context)])
    async def plain(request: Request):
        return request.state.brain_auth

    caller = TestClient(app, client=REMOTE)
    assert caller.get("/plain", headers=_with(signer.token())).json()[
        "user_id"
    ] == ("user-7")
    for headers, code in (
        (None, "brain_access_token_required"),
        (_with(Signer().token()), "brain_access_token_invalid"),
        (_with(signer.token(exp=1)), "brain_access_token_expired"),
    ):
        refused = caller.get("/plain", headers=headers)
        assert refused.status_code == 401
        assert refused.json()["detail"]["code"] == code


# --- Keys that change -------------------------------------------------------


class _KeyService:
    """An address that serves the current public keys."""

    def __init__(self, *signers: Signer):
        self.signers = list(signers)
        self.reads = 0
        self.down = False
        self.now = 1000.0

    def load(self):
        self.reads += 1
        if self.down:
            raise OSError("unreachable")
        return signed_token._keys_from_jwks(
            json.loads(_key_set(*self.signers))
        )

    def provider(self) -> SignedTokenAuth:
        return SignedTokenAuth(
            issuer=ISSUER,
            audience=AUDIENCE,
            keys=signed_token._KeySource(self.load, clock=lambda: self.now),
        )


@pytest.mark.asyncio
async def test_new_keys_are_picked_up_and_withdrawn_keys_stop_working():
    old, new = Signer(kid="2026"), Signer(kid="2027")
    service = _KeyService(old)
    provider = service.provider()
    invalid = (401, "brain_access_token_invalid")

    assert (await _identity(provider, old.token()))["user_id"] == "user-7"
    assert (await _identity(provider, old.token()))["user_id"] == "user-7"
    assert service.reads == 1

    # A token signed with a key that is not known yet reads the keys again,
    service.signers.append(new)
    service.now += 60
    assert (await _identity(provider, new.token()))["user_id"] == "user-7"
    assert service.reads == 2
    # but a made-up key name does not make the Brain read them every time.
    for _ in range(20):
        assert await _refusal(provider, old.token(kid="made-up")) == invalid
    assert service.reads == 2
    service.now += 11
    assert await _refusal(provider, old.token(kid="made-up")) == invalid
    assert service.reads == 3

    # A withdrawn key stops working once the keys are read again.
    service.signers.remove(old)
    assert (await _identity(provider, old.token()))["user_id"] == "user-7"
    service.now += 301
    assert await _refusal(provider, old.token()) == invalid
    assert (await _identity(provider, new.token()))["user_id"] == "user-7"


@pytest.mark.asyncio
async def test_keys_that_cannot_be_read_do_not_open_the_brain():
    signer = Signer()
    service = _KeyService(signer)
    service.down = True
    provider = service.provider()
    unavailable = (503, "brain_access_keys_unavailable")

    assert await _refusal(provider, signer.token()) == unavailable
    assert await _refusal(provider, Signer().token()) == unavailable
    assert service.reads == 1
    service.down = False
    service.now += 11
    assert (await _identity(provider, signer.token()))["user_id"] == "user-7"

    # An outage keeps the last keys for a while, then stops accepting them.
    service.down = True
    service.now += 600
    assert (await _identity(provider, signer.token()))["user_id"] == "user-7"
    assert await _refusal(provider, Signer().token()) == (
        401,
        "brain_access_token_invalid",
    )
    service.now += 3600
    assert await _refusal(provider, signer.token()) == unavailable
    service.down = False
    service.now += 11
    assert (await _identity(provider, signer.token()))["user_id"] == "user-7"


@pytest.mark.asyncio
async def test_keys_are_read_from_the_address(monkeypatch, signer):
    monkeypatch.setenv(BRAIN_AUTH_PROVIDER_ENV, "signed_token")
    monkeypatch.setenv(TOKEN_ISSUER_ENV, ISSUER)
    monkeypatch.setenv(TOKEN_AUDIENCE_ENV, AUDIENCE)
    monkeypatch.setenv(TOKEN_KEYS_URL_ENV, "https://signin.example/keys")
    provider = create_auth_provider()

    class Answer:
        def __init__(self, body, status=200):
            self.body, self.status = body, status

        def raise_for_status(self):
            if self.status != 200:
                raise OSError(self.status)

        def json(self):
            return json.loads(self.body)

    with patch("httpx.get", return_value=Answer(_key_set(signer))) as get:
        assert (await _identity(provider, signer.token()))["user_id"]
    (address,), options = get.call_args
    assert address == "https://signin.example/keys"
    assert options["follow_redirects"] is False and options["timeout"] > 0

    for answer in (
        Answer("{}", status=500),
        Answer("not json"),
        Answer(json.dumps({"keys": [signer.private_jwk]})),
    ):
        fresh = create_auth_provider()
        with patch("httpx.get", return_value=answer):
            assert await _refusal(fresh, signer.token()) == (
                503,
                "brain_access_keys_unavailable",
            )


# --- Starting ---------------------------------------------------------------

_IMPORT_MAIN = """
import main
print("STARTED " + main.api.user_middleware[0].cls.__name__)
print("CORS " + str(main.cors_options is not None))
"""


@pytest.mark.parametrize("usable", [True, False])
def test_the_process_starts_only_with_usable_settings(
    tmp_path, keys_file, usable
):
    env = {
        key: value
        for key, value in os.environ.items()
        if key != BRAIN_ACCESS_TOKEN_ENV and not key.startswith("EIGENT_")
    }
    env.update({"HOME": str(tmp_path), "USERPROFILE": str(tmp_path)})
    env.update(
        {
            BRAIN_AUTH_PROVIDER_ENV: "signed_token",
            TOKEN_ISSUER_ENV: ISSUER,
            TOKEN_KEYS_FILE_ENV: str(keys_file),
        }
    )
    if usable:
        env[TOKEN_AUDIENCE_ENV] = AUDIENCE
    result = subprocess.run(
        [sys.executable, "-X", "utf8", "-c", _IMPORT_MAIN],
        cwd=BACKEND_DIR,
        env=env,
        text=True,
        encoding="utf-8",
        capture_output=True,
        timeout=120,
    )
    started = "STARTED BrainAccessGuardMiddleware" in result.stdout
    assert started is usable, result.stdout + result.stderr
    # No web page is listed, so none is told that it may call.
    assert ("CORS False" in result.stdout) is usable
    if not usable:
        assert result.returncode != 0
        assert TOKEN_AUDIENCE_ENV in result.stderr
