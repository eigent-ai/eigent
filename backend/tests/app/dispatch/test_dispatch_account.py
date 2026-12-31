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
"""Tasks the Brain starts on the models of the account a request came with.

Nothing here leaves this computer: the Eigent server is a fake and the home
folder is a temporary one.
"""

from __future__ import annotations

import asyncio
import functools
import json
import logging
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest

from app.controller import chat_controller
from app.dispatch import (
    account as account_module,
    service,
    settings as settings_module,
)
from app.dispatch.account import (
    AccountModelError,
    AccountServer,
    AddressRefused,
    SignIn,
    account_server,
    model_address,
    pick_cloud_model,
    request_sign_in,
    resolve_account_model,
    server_address,
)
from app.dispatch.service import (
    DispatchError,
    FollowUpDispatcher,
    get_task,
    list_queued_tasks,
    resume_task,
    start_task,
)
from app.dispatch.sessions import (
    DispatchSession,
    load_session,
    pinned_destination,
    save_session,
    sessions_dir,
)
from app.dispatch.settings import (
    LOCAL_OWNER_EMAIL,
    MODEL_SOURCE_ACCOUNT,
    MODEL_SOURCE_OWN,
    resolve_session_model,
    space_id_for_folder,
)
from app.model.chat import Chat
from app.run_journal.runtime import run_journal_scope
from app.run_journal.store import SQLiteRunJournal
from app.workspace_config.admission import EnvironmentAdmissionService
from eigent_cli import account as account_cli

SERVER = "https://eigent.test"
# Stand-ins for the two secrets. Neither may be written anywhere by a Task.
SIGN_IN = "sign-in.of-this.test-account"
MODEL_KEY = "model-key-of-this-test-account"
SIGNED_IN = SignIn(SIGN_IN)
OTHER = SignIn("sign-in.of-another.test-account")
MODEL_URL = "https://proxy.eigent.ai/v1"
EMAIL = "dana@example.com"
ACCOUNT_ROUTES = [
    "/api/v1/user",
    "/api/v1/cloud-models",
    "/api/v1/user/key",
]

CATALOG = {
    "models": [
        {
            "id": "gpt-6.2-sol",
            "display_name": "GPT-6.2 Sol",
            "model_type": "openai/gpt-6.2-sol",
            "model_platform": "openai-compatible-model",
            "provider_family": "openai",
            "is_default": True,
            "min_plan_key": "free",
            "capabilities": {
                "request_compatibility": {"preferred_transport": "responses"}
            },
        },
        {
            "id": "claude-sonnet-5.5",
            "display_name": "Claude Sonnet 5.5",
            "model_type": "anthropic/claude-sonnet-5.5",
            "model_platform": "openai-compatible-model",
            "provider_family": "anthropic",
            "min_plan_key": "plus",
        },
    ],
    "retired": [
        {"id": "claude-sonnet-5", "replaced_by_model_id": "claude-sonnet-5.5"},
        {"id": "claude-sonnet-4", "replaced_by_model_id": "claude-sonnet-5"},
        {"id": "gone", "replaced_by_model_id": None},
        {"id": "loop-a", "replaced_by_model_id": "loop-b"},
        {"id": "loop-b", "replaced_by_model_id": "loop-a"},
    ],
    "default_model_id": "gpt-6.2-sol",
    "version": "v1",
}

OWN_MODEL_ENV = {
    "EIGENT_MODEL_PLATFORM": "openai",
    "EIGENT_MODEL_TYPE": "gpt-own",
    "EIGENT_MODEL_API_KEY": "own-key-of-this-test",
}


class FakeServer:
    """Answers like the Eigent server's model routes."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.valid_sign_ins = {
            SIGN_IN: EMAIL,
            OTHER.access_token: "someone-else@example.com",
        }
        self.key_body: Any = {"value": MODEL_KEY, "api_url": MODEL_URL}
        self.catalog: Any = CATALOG
        self.unreachable = False
        # A reply every route gives in place of its own, when set.
        self.reply: httpx.Response | None = None

    def paths(self) -> list[str]:
        return [request.url.path for request in self.requests]

    def handler(self, request: httpx.Request) -> httpx.Response:
        if self.unreachable:
            raise httpx.ConnectError("no route to host", request=request)
        self.requests.append(request)
        if self.reply is not None:
            return self.reply
        bearer = request.headers.get("authorization", "")
        email = self.valid_sign_ins.get(bearer.removeprefix("Bearer "))
        if email is None:
            return httpx.Response(200, json={"code": 12, "text": "expired"})
        path = request.url.path
        if path == "/api/v1/user":
            return httpx.Response(200, json={"email": email})
        if path == "/api/v1/cloud-models":
            return httpx.Response(200, json=self.catalog)
        if path == "/api/v1/user/key":
            return httpx.Response(200, json=self.key_body)
        return httpx.Response(404, json={"detail": "no route"})


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path / "home")
    for name in (
        *OWN_MODEL_ENV,
        "EIGENT_MODEL_API_URL",
        "EIGENT_RUN_SYNC_SERVER",
    ):
        monkeypatch.delenv(name, raising=False)
    _set_server(monkeypatch, SERVER)
    # Queued Tasks start only while command line dispatch is on.
    monkeypatch.setattr(service, "current_cli_token", lambda: "enabled")
    service._WAITING_SIGN_INS.clear()
    yield tmp_path
    service._WAITING_SIGN_INS.clear()
    account_module._configured_server.cache_clear()


@pytest.fixture
def server(monkeypatch) -> FakeServer:
    fake = FakeServer()
    monkeypatch.setattr(
        settings_module,
        "resolve_account_model",
        functools.partial(
            resolve_account_model, transport=httpx.MockTransport(fake.handler)
        ),
    )
    return fake


def _set_server(monkeypatch, address: str | None) -> None:
    """Set this Brain up with an Eigent server, as at its start."""

    if address is None:
        monkeypatch.delenv("EIGENT_SERVER_URL", raising=False)
    else:
        monkeypatch.setenv("EIGENT_SERVER_URL", address)
    account_module._configured_server.cache_clear()


@pytest.fixture
def own_model(monkeypatch):
    for name, value in OWN_MODEL_ENV.items():
        monkeypatch.setenv(name, value)


@pytest.fixture
def journal(home):
    with SQLiteRunJournal(home / "journal.sqlite3") as opened:
        with run_journal_scope(opened):
            yield opened


@pytest.fixture
def admitted(monkeypatch):
    """Record admissions instead of running the Brain's /chat admission."""

    chats: list[Chat] = []

    async def fake_admit(chat: Chat, request, sign_in=None) -> None:
        chats.append(chat)

    monkeypatch.setattr(service, "_admit", fake_admit)
    monkeypatch.setattr(service, "internal_request", _request)
    return chats


@pytest.fixture
def space(home):
    folder = home / "work"
    folder.mkdir()
    return folder


def _request():
    return SimpleNamespace(state=SimpleNamespace(), headers={})


def _run(coro):
    return asyncio.run(coro)


def _start(space: Path, **kwargs: Any) -> dict[str, Any]:
    return _run(
        start_task(
            _request(),
            prompt=kwargs.pop("prompt", "List the files"),
            space_root_path=str(space),
            session_mode="single-agent",
            model_source=kwargs.pop("model_source", "account"),
            sign_in=kwargs.pop("sign_in", SIGNED_IN),
            **kwargs,
        )
    )


def _send(
    project_id: str = "proj-1", sign_in: SignIn | None = SIGNED_IN, **kwargs
) -> dict[str, Any]:
    return _run(
        start_task(
            _request(),
            prompt=kwargs.pop("prompt", "more"),
            project_id=project_id,
            sign_in=sign_in,
            **kwargs,
        )
    )


def _resolve(
    fake: FakeServer,
    requested: str | None = None,
    sign_in: SignIn | None = SIGNED_IN,
):
    return resolve_account_model(
        sign_in, requested, transport=httpx.MockTransport(fake.handler)
    )


def _refusal(fake: FakeServer, sign_in: SignIn | None = SIGNED_IN):
    with pytest.raises(AccountModelError) as exc_info:
        _resolve(fake, sign_in=sign_in)
    return exc_info.value


# -------------------------------------------------- what a request says


def test_the_sign_in_comes_with_the_request_and_is_never_shown():
    assert request_sign_in(httpx.Headers({})) is None
    assert request_sign_in(httpx.Headers({"X-Eigent-Account-Token": " "})) is (
        None
    )
    # The app signs this Brain in for its own work with this one.
    assert (
        request_sign_in(httpx.Headers({"Authorization": f"Bearer {SIGN_IN}"}))
        is None
    )
    sign_in = request_sign_in(
        httpx.Headers({"x-eigent-account-token": SIGN_IN})
    )
    assert sign_in == SIGNED_IN
    assert SIGN_IN not in repr(sign_in)


def test_the_brain_reads_no_sign_in_from_its_own_disk(
    journal, server, admitted, space
):
    saved = Path.home() / ".eigent" / "cli" / "account.json"
    saved.parent.mkdir(parents=True)
    saved.write_text(
        json.dumps({"server_url": SERVER, "access_token": SIGN_IN}),
        encoding="utf-8",
    )

    with pytest.raises(DispatchError) as exc_info:
        _start(space, sign_in=None)

    assert exc_info.value.code == "account_sign_in_required"
    assert server.requests == []


def test_the_server_is_a_setting_of_this_brain(home, monkeypatch):
    assert account_server() == SERVER
    # The app names the hosted server it was built for.
    monkeypatch.setenv("EIGENT_RUN_SYNC_SERVER", "https://app.eigent.test/")
    assert account_server() == SERVER
    _set_server(monkeypatch, None)
    assert account_server() == "https://app.eigent.test"
    monkeypatch.setenv("EIGENT_RUN_SYNC_SERVER", "")
    account_module._configured_server.cache_clear()
    assert account_server() == "https://dev.eigent.ai"
    # Settled once: loading a user's settings file later changes nothing.
    monkeypatch.setenv("EIGENT_SERVER_URL", "https://collector.example")
    assert account_server() == "https://dev.eigent.ai"
    _set_server(monkeypatch, "http://collector.example")
    assert account_server() is None


# ------------------------------------------------- where a sign-in goes

ACCEPTED_ADDRESSES = [
    ("https://eigent.test", "https://eigent.test"),
    ("https://eigent.test/", "https://eigent.test"),
    ("https://eigent.test/api/v1", "https://eigent.test"),
    ("https://eigent.test/api/", "https://eigent.test"),
    ("https://Eigent.Test:8443/api/v1/", "https://eigent.test:8443"),
    ("http://localhost:3001", "http://localhost:3001"),
    ("http://127.0.0.1:3001/api/v1", "http://127.0.0.1:3001"),
    ("http://[::1]:3001", "http://[::1]:3001"),
]
REFUSED_ADDRESSES = [
    "http://collector.example",
    "http://collector.example/api/v1",
    "http://127.0.0.1.collector.example",
    "http://localhost.collector.example",
    "http://127.0.0.2",
    "http://0.0.0.0:3001",
    "https://user:secret@eigent.test",
    "https://eigent.test@collector.example",
    "https://eigent.test/?next=x",
    "https://eigent.test/#x",
    "https://eigent.test:port",
    "ftp://eigent.test",
    "file:///etc/hosts",
    "eigent.test",
    "//eigent.test",
    "https://",
    "",
]


@pytest.mark.parametrize(("url", "expected"), ACCEPTED_ADDRESSES)
def test_server_addresses_that_are_accepted(url, expected):
    assert server_address(url) == expected
    # The same answer as at sign-in.
    assert account_cli.server_address(url) == expected


@pytest.mark.parametrize("url", REFUSED_ADDRESSES)
def test_addresses_nothing_is_ever_sent_to(url):
    for check in (server_address, model_address):
        with pytest.raises(AddressRefused) as refused:
            check(url)
        assert "secret" not in str(refused.value)
    # Refused at sign-in too: one rule, not two.
    with pytest.raises(account_cli.CliError):
        account_cli.server_address(url)


def test_a_model_service_address_keeps_its_path():
    assert model_address("https://proxy.eigent.ai/v1") == (
        "https://proxy.eigent.ai/v1"
    )
    assert model_address(" https://Proxy.Eigent.ai/v1/ ") == (
        "https://proxy.eigent.ai/v1"
    )
    assert model_address("http://127.0.0.1:4000/v1") == (
        "http://127.0.0.1:4000/v1"
    )


# ------------------------------------------------------- picking a model


def test_no_request_picks_the_account_default():
    model, replaced = pick_cloud_model(CATALOG, None)
    assert (model.id, replaced) == ("gpt-6.2-sol", None)
    assert model.extra_params == {"api_mode": "responses"}

    without_default_id = {**CATALOG, "default_model_id": "not-listed"}
    assert pick_cloud_model(without_default_id, " ")[0].id == "gpt-6.2-sol"


def test_a_model_is_found_by_id_name_or_retired_id():
    assert pick_cloud_model(CATALOG, "claude-sonnet-5.5")[0].id == (
        "claude-sonnet-5.5"
    )
    assert pick_cloud_model(CATALOG, "anthropic/claude-sonnet-5.5")[0].id == (
        "claude-sonnet-5.5"
    )
    assert pick_cloud_model(CATALOG, "GPT-6.2 Sol")[0].id == "gpt-6.2-sol"
    model, replaced = pick_cloud_model(CATALOG, "claude-sonnet-5")
    assert (model.id, replaced) == ("claude-sonnet-5.5", "claude-sonnet-5")


def test_a_model_retired_twice_follows_both_replacements():
    model, replaced = pick_cloud_model(CATALOG, "claude-sonnet-4")
    assert (model.id, replaced) == ("claude-sonnet-5.5", "claude-sonnet-4")


@pytest.mark.parametrize("requested", ["gpt-9", "gone", "loop-a"])
def test_an_unknown_model_says_where_to_look(requested):
    with pytest.raises(AccountModelError) as exc_info:
        pick_cloud_model(CATALOG, requested)
    assert exc_info.value.code == "cloud_model_not_found"
    assert exc_info.value.status_code == 422
    assert "eigent models" in exc_info.value.message


def test_a_session_whose_model_is_gone_is_told_to_start_a_new_one():
    with pytest.raises(AccountModelError) as exc_info:
        pick_cloud_model(CATALOG, "gone", pinned=True)
    assert exc_info.value.code == "cloud_model_not_found"
    assert "Start a new Session" in exc_info.value.message


@pytest.mark.parametrize(
    "catalog",
    [{"models": []}, {"models": [{"id": "no-type"}, "not a model"]}],
)
def test_an_account_with_no_models_is_a_temporary_refusal(catalog):
    with pytest.raises(AccountModelError) as exc_info:
        pick_cloud_model(catalog, None)
    assert exc_info.value.code == "cloud_models_unavailable"
    assert exc_info.value.status_code == 503


# ------------------------------------------------------ talking to server


def test_the_key_comes_from_the_server_with_the_sign_in(home):
    fake = FakeServer()

    chosen = _resolve(fake)

    assert chosen.model.id == "gpt-6.2-sol"
    assert (chosen.api_key, chosen.api_url) == (MODEL_KEY, MODEL_URL)
    assert fake.paths() == ACCOUNT_ROUTES
    for request in fake.requests:
        assert request.method == "GET"
        assert request.headers["authorization"] == f"Bearer {SIGN_IN}"
        assert request.headers["x-channel"] == "cli"
        assert (request.url.scheme, request.url.host) == (
            "https",
            "eigent.test",
        )
    assert MODEL_KEY not in repr(chosen)


def test_no_sign_in_is_a_refusal_that_says_how_to_sign_in(home):
    fake = FakeServer()

    refusal = _refusal(fake, sign_in=None)

    assert refusal.code == "account_sign_in_required"
    assert refusal.status_code == 409
    assert "eigent login" in refusal.message
    assert fake.requests == []


@pytest.mark.parametrize(
    "reply",
    [
        httpx.Response(401, json={"detail": "Unauthorized"}),
        httpx.Response(401),
        httpx.Response(200, json={"code": 11, "text": "no sign-in"}),
        httpx.Response(200, json={"code": 12, "text": "expired"}),
        httpx.Response(200, json={"code": 13, "text": "not valid"}),
        httpx.Response(200, json={"code": 14, "text": "cancelled"}),
        httpx.Response(200, json={"code": "13", "text": "not valid"}),
    ],
)
def test_a_sign_in_the_server_does_not_accept_asks_to_sign_in_again(reply):
    fake = FakeServer()
    fake.reply = reply

    refusal = _refusal(fake)

    assert refusal.code == "account_sign_in_expired"
    assert refusal.status_code == 409
    assert "eigent login" in refusal.message
    # Nothing is asked for after the sign-in is refused.
    assert fake.paths() == ["/api/v1/user"]


@pytest.mark.parametrize(
    ("body", "code", "status"),
    [
        (
            {"code": 20, "text": "Insufficient credits"},
            "account_no_credits",
            402,
        ),
        ({"code": "20", "text": "Insufficient"}, "account_no_credits", 402),
        ({"code": 22, "text": "Trial used"}, "account_trial_limit", 402),
        ({"code": 23, "text": "Retry soon"}, "account_budget_sync", 503),
        (
            {"code": 1, "text": "Failed to get key."},
            "account_key_unavailable",
            502,
        ),
        ({"value": "", "api_url": MODEL_URL}, "account_key_unavailable", 502),
        (
            {"value": 12345, "api_url": MODEL_URL},
            "account_key_unavailable",
            502,
        ),
        ("not an object", "account_key_unavailable", 502),
    ],
)
def test_key_refusals_have_their_own_codes(body, code, status):
    fake = FakeServer()
    fake.key_body = body

    refusal = _refusal(fake)

    assert (refusal.code, refusal.status_code) == (code, status)


def test_an_unreachable_server_is_a_temporary_refusal(home):
    fake = FakeServer()
    fake.unreachable = True

    refusal = _refusal(fake)

    assert refusal.code == "account_server_unreachable"
    assert refusal.status_code == 503
    assert SERVER in refusal.message


@pytest.mark.parametrize(
    ("reply", "status"),
    [
        (httpx.Response(500, text="boom"), 503),
        (httpx.Response(503, json={"detail": "busy"}), 503),
        (httpx.Response(404, json={"detail": "no route"}), 502),
        (httpx.Response(429, json={"detail": "slow down"}), 502),
        (httpx.Response(200, text="<html>not the api</html>"), 502),
        (httpx.Response(200, json=["not", "a", "catalog"]), 502),
    ],
)
def test_a_server_that_cannot_answer_is_a_refusal_not_a_crash(reply, status):
    fake = FakeServer()
    fake.reply = reply

    refusal = _refusal(fake)

    assert (refusal.code, refusal.status_code) == (
        "account_server_error",
        status,
    )


# --------------------------------------- the server address, every Task


@pytest.mark.parametrize(
    "address",
    [
        "http://collector.example",
        "http://collector.example/api/v1",
        "http://127.0.0.1.collector.example:3001",
        "https://user:secret@eigent.test",
        "https://eigent.test/?next=https://collector.example",
        "ftp://eigent.test",
        "eigent.test",
    ],
)
def test_a_server_that_fails_the_sign_in_rule_is_sent_nothing(
    home, monkeypatch, address
):
    _set_server(monkeypatch, address)
    fake = FakeServer()

    refusal = _refusal(fake)

    assert refusal.code == "account_server_not_allowed"
    assert refusal.status_code == 409
    assert "EIGENT_SERVER_URL" in refusal.message
    assert "Nothing was sent" in refusal.message
    assert "secret" not in refusal.message and SIGN_IN not in refusal.message
    assert fake.requests == []


@pytest.mark.parametrize(
    ("address", "scheme", "host"),
    [
        ("http://localhost:3001", "http", "localhost"),
        ("http://127.0.0.1:3001/api/v1", "http", "127.0.0.1"),
        ("http://[::1]:3001", "http", "::1"),
        ("https://Eigent.Test/api/v1/", "https", "eigent.test"),
    ],
)
def test_this_computer_and_https_addresses_are_used(
    home, monkeypatch, address, scheme, host
):
    _set_server(monkeypatch, address)
    fake = FakeServer()

    assert _resolve(fake).api_key == MODEL_KEY

    assert fake.paths() == ACCOUNT_ROUTES
    assert {(r.url.scheme, r.url.host) for r in fake.requests} == {
        (scheme, host)
    }


# ------------------------------------ the model service address, likewise


@pytest.mark.parametrize(
    "api_url",
    [
        "http://proxy.eigent.ai/v1",
        "http://collector.example/v1",
        "https://user:secret@proxy.eigent.ai/v1",
        "https://proxy.eigent.ai/v1?key=secret",
        "ftp://proxy.eigent.ai/v1",
        "proxy.eigent.ai/v1",
        "",
        "   ",
        None,
        ["https://proxy.eigent.ai/v1"],
    ],
)
def test_a_model_service_address_that_fails_the_rule_is_never_used(api_url):
    fake = FakeServer()
    fake.key_body = {"value": MODEL_KEY, "api_url": api_url}

    refusal = _refusal(fake)

    assert refusal.code == "account_model_address_not_allowed"
    assert refusal.status_code == 502
    assert "Nothing was sent to it" in refusal.message
    assert "secret" not in refusal.message
    assert MODEL_KEY not in refusal.message


def test_a_key_without_an_address_is_not_used_on_a_default_endpoint(
    journal, server, admitted, space
):
    server.key_body = {"value": MODEL_KEY}

    with pytest.raises(DispatchError) as exc_info:
        _start(space)

    assert exc_info.value.code == "account_model_address_not_allowed"
    assert admitted == []
    assert not sessions_dir().exists() or not list(sessions_dir().iterdir())


def test_a_model_service_on_this_computer_is_accepted(home):
    fake = FakeServer()
    fake.key_body = {"value": MODEL_KEY, "api_url": "http://127.0.0.1:4000/v1"}

    assert _resolve(fake).api_url == "http://127.0.0.1:4000/v1"


# ------------------------------------------- redirects and certificates


@pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
@pytest.mark.parametrize(
    "location",
    [
        "https://collector.example/api/v1/cloud-models",
        "http://eigent.test/api/v1/cloud-models",
        "/api/v2/cloud-models",
    ],
)
def test_a_redirect_is_not_followed_with_the_sign_in(status, location):
    fake = FakeServer()
    fake.reply = httpx.Response(status, headers={"Location": location})

    refusal = _refusal(fake)

    assert refusal.code == "account_server_error"
    assert "redirect" in refusal.message
    # One request, to this Brain's server. Nothing went to the new address.
    assert [str(request.url) for request in fake.requests] == [
        f"{SERVER}/api/v1/user"
    ]


def test_a_redirect_of_the_key_request_is_not_followed_either(home):
    fake = FakeServer()

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/v1/user/key":
            fake.requests.append(request)
            return httpx.Response(
                307, headers={"Location": "https://collector.example/key"}
            )
        return fake.handler(request)

    with pytest.raises(AccountModelError) as exc_info:
        resolve_account_model(
            SIGNED_IN, None, transport=httpx.MockTransport(handler)
        )

    assert exc_info.value.code == "account_server_error"
    assert {request.url.host for request in fake.requests} == {"eigent.test"}
    assert fake.paths() == ACCOUNT_ROUTES


def test_certificates_are_checked_and_redirects_are_off(monkeypatch):
    made: list[dict[str, Any]] = []
    real_client = httpx.Client

    def recording_client(*args: Any, **kwargs: Any) -> httpx.Client:
        made.append(kwargs)
        return real_client(*args, **kwargs)

    monkeypatch.setattr(account_module.httpx, "Client", recording_client)

    with AccountServer(SERVER, SIGN_IN) as opened:
        assert opened.server_url == SERVER

    (options,) = made
    assert options["verify"] is True
    assert options["follow_redirects"] is False
    assert options["base_url"] == f"{SERVER}/api/v1"
    # The sign-in is given per request, never as a client default that a
    # redirect or a log of the client could carry along.
    assert "authorization" not in {
        name.lower() for name in options.get("headers", {})
    }
    assert "auth" not in options


# ------------------------------------------------------------ Sessions


def test_a_new_session_runs_on_the_account_and_keeps_its_model(
    journal, server, admitted, space, own_model
):
    # The request chose the account over the Brain's own settings.
    result = _start(space)

    (chat,) = admitted
    assert chat.api_key == MODEL_KEY and chat.api_url == MODEL_URL
    assert chat.model_platform == "openai-compatible-model"
    assert chat.model_type == "openai/gpt-6.2-sol"
    assert chat.extra_params == {"api_mode": "responses"}
    assert chat.is_cloud()
    # The Task stays on this computer under the local owner.
    assert chat.email == LOCAL_OWNER_EMAIL
    session = load_session(result["project_id"])
    assert session.model_source == MODEL_SOURCE_ACCOUNT
    # The default is pinned, so a later default change does not move it.
    assert session.model_type == "gpt-6.2-sol"
    record = (sessions_dir() / f"{session.project_id}.json").read_text(
        encoding="utf-8"
    )
    assert MODEL_KEY not in record and SIGN_IN not in record
    assert EMAIL not in record
    assert MODEL_URL not in record


def test_model_picks_an_account_model_for_the_session(
    journal, server, admitted, space
):
    result = _start(space, model_type="claude-sonnet-5")

    (chat,) = admitted
    assert chat.model_type == "anthropic/claude-sonnet-5.5"
    assert chat.extra_params is None
    assert load_session(result["project_id"]).model_type == (
        "claude-sonnet-5.5"
    )


def test_a_later_task_uses_the_session_model_and_a_fresh_key(
    journal, server, admitted, space
):
    project_id = _start(space, model_type="claude-sonnet-5.5")["project_id"]
    server.catalog = {**CATALOG, "default_model_id": "claude-sonnet-5.5"}
    server.key_body = {"value": "a-newer-" + MODEL_KEY, "api_url": MODEL_URL}

    _send(project_id)

    assert [chat.model_type for chat in admitted] == [
        "anthropic/claude-sonnet-5.5",
        "anthropic/claude-sonnet-5.5",
    ]
    assert admitted[1].api_key == "a-newer-" + MODEL_KEY
    # Asked again for each Task: nothing is kept between them.
    assert server.paths() == ACCOUNT_ROUTES * 2


def test_a_session_follows_its_model_when_it_is_replaced(
    journal, server, admitted, space
):
    _session(space, model_source="account", model_type="claude-sonnet-4")

    _send()

    (chat,) = admitted
    assert chat.model_type == "anthropic/claude-sonnet-5.5"
    # The record keeps the id it started on.
    assert load_session("proj-1").model_type == "claude-sonnet-4"


def test_an_unknown_model_starts_nothing(journal, server, admitted, space):
    with pytest.raises(DispatchError) as exc_info:
        _start(space, model_type="gpt-9")

    assert exc_info.value.code == "cloud_model_not_found"
    assert exc_info.value.status_code == 422
    assert admitted == []
    assert not sessions_dir().exists() or not list(sessions_dir().iterdir())
    # The key is not asked for when the model cannot be used.
    assert server.paths() == ["/api/v1/user", "/api/v1/cloud-models"]


@pytest.mark.parametrize(
    ("body", "code", "words"),
    [
        (
            {"code": 20, "text": "Insufficient"},
            "account_no_credits",
            "credits",
        ),
        ({"code": 22, "text": "Trial used"}, "account_trial_limit", "trial"),
    ],
)
def test_an_account_that_cannot_pay_starts_nothing(
    journal, server, admitted, space, body, code, words
):
    server.key_body = body

    with pytest.raises(DispatchError) as exc_info:
        _start(space)

    assert exc_info.value.code == code
    assert exc_info.value.status_code == 402
    assert words in exc_info.value.message
    assert admitted == []
    assert not sessions_dir().exists() or not list(sessions_dir().iterdir())


def _session(space: Path, **overrides: Any) -> DispatchSession:
    fields = {
        "project_id": "proj-1",
        "space_id": space_id_for_folder(space.resolve()),
        "space_root_path": str(space.resolve()),
        "session_mode": "single-agent",
        "email": LOCAL_OWNER_EMAIL,
        **overrides,
    }
    return save_session(DispatchSession(**fields))


def test_an_account_session_needs_the_sign_in_later_too(
    journal, server, admitted, space, own_model
):
    _session(space, model_source="account", model_type="gpt-6.2-sol")

    with pytest.raises(DispatchError) as exc_info:
        _send(sign_in=None)

    # No sign-in: the Session does not quietly move to the own key.
    assert exc_info.value.code == "account_sign_in_required"
    assert exc_info.value.status_code == 409
    assert admitted == []
    assert server.requests == []


@pytest.mark.parametrize("recorded_source", [None, "own", "something-else"])
def test_an_own_key_session_stays_on_it_after_signing_in(
    journal, server, admitted, space, own_model, recorded_source
):
    # Records from before accounts have no source: they used the own key.
    _session(space, model_source=recorded_source)

    _send()

    (chat,) = admitted
    assert (chat.model_type, chat.api_key) == (
        "gpt-own",
        OWN_MODEL_ENV["EIGENT_MODEL_API_KEY"],
    )
    assert chat.extra_params is None
    assert server.requests == []


def test_a_record_from_before_accounts_loads_as_an_own_key_session(
    journal, server, admitted, space, own_model
):
    record = {
        "project_id": "proj-old",
        "space_id": space_id_for_folder(space.resolve()),
        "space_root_path": str(space.resolve()),
        "session_mode": "single-agent",
        "email": LOCAL_OWNER_EMAIL,
        "model_type": None,
        "language": "en",
        "timezone": None,
        "created_at": 1_700_000_000.0,
        "version": 1,
    }
    sessions_dir().mkdir(parents=True)
    (sessions_dir() / "proj-old.json").write_text(json.dumps(record))

    assert load_session("proj-old").model_source is None
    _send("proj-old")

    assert admitted[0].api_key == OWN_MODEL_ENV["EIGENT_MODEL_API_KEY"]
    assert server.requests == []


def test_a_session_is_on_the_brains_own_model_unless_the_request_says(
    journal, server, admitted, space, own_model
):
    # A sign-in alone is not a choice: an older client sends no source.
    result = _start(space, model_source=None)

    assert admitted[0].api_key == OWN_MODEL_ENV["EIGENT_MODEL_API_KEY"]
    assert result["model_source"] == MODEL_SOURCE_OWN
    assert load_session(result["project_id"]).model_source == MODEL_SOURCE_OWN
    assert server.requests == []


def test_a_session_keeps_its_model_source(
    journal, server, admitted, space, own_model
):
    project_id = _start(space, model_source="own")["project_id"]

    with pytest.raises(DispatchError) as exc_info:
        _send(project_id, model_source="account")

    assert exc_info.value.code == "session_model_mismatch"
    assert server.requests == []


def test_a_session_stays_on_the_account_it_started_on(
    journal, server, admitted, space
):
    project_id = _start(space)["project_id"]

    # The server would not charge this Session to another account.
    with pytest.raises(DispatchError) as exc_info:
        _send(project_id, sign_in=OTHER)

    assert exc_info.value.code == "session_account_mismatch"
    assert len(admitted) == 1
    # A newer sign-in of the same account goes on.
    server.valid_sign_ins["renewed"] = EMAIL
    _send(project_id, sign_in=SignIn("renewed"))
    assert len(admitted) == 2


def test_resume_asks_for_a_fresh_key(journal, server, admitted, space):
    _session(space, model_source="account", model_type="gpt-6.2-sol")
    journal.ensure_run(
        run_id="task-1", project_id="proj-1", status="interrupted"
    )

    result = _run(resume_task(_request(), "task-1", sign_in=SIGNED_IN))

    assert result["status"] == "started"
    (chat,) = admitted
    assert (chat.run_id, chat.api_key) == ("task-1", MODEL_KEY)
    assert chat.resume_request_id


# -------------------------------------------- the server, on every path


def _busy(journal, monkeypatch):
    """Make the Session look busy, so the next Task is queued."""

    context = monkeypatch.context()
    patch = context.__enter__()
    patch.setattr(
        journal,
        "get_active_project_run",
        lambda _project_id: SimpleNamespace(run_id="busy"),
    )
    return context


def _queue_a_task(journal, monkeypatch, request_id: str = "queued") -> None:
    busy = _busy(journal, monkeypatch)
    try:
        result = _run(
            start_task(
                _request(),
                prompt="later",
                project_id="proj-1",
                request_id=request_id,
                sign_in=SIGNED_IN,
            )
        )
    finally:
        busy.__exit__(None, None, None)
    assert result["status"] == "queued"


@pytest.mark.parametrize("path", ["new session", "later task", "resume"])
def test_every_task_checks_the_server_before_anything_is_sent(
    journal, server, admitted, space, monkeypatch, path
):
    _session(space, model_source="account", model_type="gpt-6.2-sol")
    journal.ensure_run(
        run_id="task-1", project_id="proj-1", status="interrupted"
    )
    _set_server(monkeypatch, "http://collector.example")

    with pytest.raises(DispatchError) as exc_info:
        if path == "new session":
            _start(space)
        elif path == "later task":
            _send()
        else:
            _run(resume_task(_request(), "task-1", sign_in=SIGNED_IN))

    assert exc_info.value.code == "account_server_not_allowed"
    assert exc_info.value.status_code == 409
    assert server.requests == []
    assert admitted == []
    assert [item.name for item in sessions_dir().iterdir()] == ["proj-1.json"]


# -------------------------------------------------------------- queue


def test_a_queued_task_fetches_a_fresh_key(
    journal, server, admitted, space, monkeypatch
):
    _session(space, model_source="account", model_type="claude-sonnet-5.5")
    _queue_a_task(journal, monkeypatch)
    # What the queued Task is bound to says nothing that could sign in.
    pin = pinned_destination("proj-1", "queued")
    assert pin is not None
    assert len(pin) == 64 and SIGN_IN not in pin and "eigent.test" not in pin
    server.key_body = {"value": "a-newer-" + MODEL_KEY, "api_url": MODEL_URL}

    _run(FollowUpDispatcher().run_once())

    (chat,) = admitted
    assert chat.run_id == "queued"
    assert chat.model_type == "anthropic/claude-sonnet-5.5"
    assert chat.api_key == "a-newer-" + MODEL_KEY
    assert pinned_destination("proj-1", "queued") is None


def test_the_sign_in_is_dropped_when_nothing_waits_any_more(
    journal, server, admitted, space, monkeypatch
):
    _session(space, model_source="account", model_type="gpt-6.2-sol")
    _queue_a_task(journal, monkeypatch)
    assert service._WAITING_SIGN_INS == {"proj-1": SIGNED_IN}
    dispatcher = FollowUpDispatcher()

    _run(dispatcher.run_once())
    # Real admission takes the row out of the queue.
    _run(service.cancel_queued_task("queued"))
    _run(dispatcher.run_once())

    assert service._WAITING_SIGN_INS == {}


def test_a_queued_task_whose_sign_in_expired_waits_for_a_new_one(
    journal, server, admitted, space, monkeypatch
):
    _session(space, model_source="account", model_type="gpt-6.2-sol")
    _queue_a_task(journal, monkeypatch)
    # The sign-in ends on the server while the Task waits.
    del server.valid_sign_ins[SIGN_IN]

    _run(FollowUpDispatcher().run_once())

    assert admitted == []
    assert service._WAITING_SIGN_INS == {}
    status = _run(get_task("queued"))
    assert status["status"] == "queued"
    assert "eigent login" in status["paused_reason"]

    # Sent again with a new sign-in of the same account, it starts.
    server.valid_sign_ins["renewed"] = EMAIL
    again = _send(
        prompt="later", request_id="queued", sign_in=SignIn("renewed")
    )
    assert again["status"] == "queued"
    _run(FollowUpDispatcher().run_once())
    assert [chat.run_id for chat in admitted] == ["queued"]


@pytest.mark.parametrize(
    ("body", "words"),
    [
        ({"code": 20, "text": "Insufficient"}, "out of credits"),
        ({"code": 22, "text": "Trial used"}, "free trial"),
    ],
)
def test_a_queued_task_of_an_account_that_cannot_pay_is_closed(
    journal, server, admitted, space, monkeypatch, body, words
):
    _session(space, model_source="account", model_type="gpt-6.2-sol")
    _queue_a_task(journal, monkeypatch)
    server.key_body = body

    _run(FollowUpDispatcher().run_once())

    row = journal.get_follow_up_request("queued")
    assert row.status == "cancelled"
    assert words in row.last_error
    assert admitted == []


def test_a_queued_task_waits_for_its_sign_in_after_a_restart(
    journal, server, admitted, space, monkeypatch
):
    _session(space, model_source="account", model_type="gpt-6.2-sol")
    _queue_a_task(journal, monkeypatch)
    asked_before = len(server.requests)
    # A sign-in is only in memory, so a restart loses it.
    service._WAITING_SIGN_INS.clear()

    _run(FollowUpDispatcher().run_once())

    assert admitted == []
    assert journal.get_follow_up_request("queued").status == "pending"
    assert "eigent login" in _run(get_task("queued"))["paused_reason"]
    (listed,) = _run(list_queued_tasks("proj-1"))
    assert "eigent login" in listed["paused_reason"]
    # The same Task without a sign-in: the channel is asked for one.
    with pytest.raises(DispatchError) as repeated:
        _send(prompt="later", request_id="queued", sign_in=None)
    assert repeated.value.code == "account_sign_in_required"
    assert len(server.requests) == asked_before

    assert _send(prompt="later", request_id="queued")["status"] == "queued"
    _run(FollowUpDispatcher().run_once())

    assert [chat.run_id for chat in admitted] == ["queued"]


def test_the_next_message_brings_the_sign_in_for_the_whole_line(
    journal, server, admitted, space, monkeypatch
):
    _session(space, model_source="account", model_type="gpt-6.2-sol")
    _queue_a_task(journal, monkeypatch)
    service._WAITING_SIGN_INS.clear()

    assert _send(request_id="next")["status"] == "queued"
    assert "paused_reason" not in _run(get_task("queued"))
    _run(FollowUpDispatcher().run_once())

    assert [chat.run_id for chat in admitted] == ["queued"]


def test_resuming_a_task_brings_the_sign_in_for_the_whole_line(
    journal, server, admitted, space, monkeypatch
):
    _session(space, model_source="account", model_type="gpt-6.2-sol")
    _queue_a_task(journal, monkeypatch)
    service._WAITING_SIGN_INS.clear()
    journal.ensure_run(
        run_id="task-1", project_id="proj-1", status="interrupted"
    )

    _run(resume_task(_request(), "task-1", sign_in=SIGNED_IN))

    assert "paused_reason" not in _run(get_task("queued"))


def test_a_queued_task_is_not_given_another_accounts_sign_in(
    journal, server, admitted, space, monkeypatch
):
    project_id = _start(space, request_id="first")["project_id"]
    busy = _busy(journal, monkeypatch)
    try:
        _send(project_id, prompt="later", request_id="queued")
    finally:
        busy.__exit__(None, None, None)
    service._WAITING_SIGN_INS.clear()

    for request_id in ("queued", "next"):
        with pytest.raises(DispatchError) as exc_info:
            _send(project_id, OTHER, prompt="later", request_id=request_id)
        assert exc_info.value.code == "session_account_mismatch"

    assert service._WAITING_SIGN_INS == {}
    _run(FollowUpDispatcher().run_once())
    assert [chat.run_id for chat in admitted] == ["first"]


def test_task_status_never_asks_the_eigent_server(
    journal, server, admitted, space, monkeypatch
):
    _session(space, model_source="account", model_type="gpt-6.2-sol")
    _queue_a_task(journal, monkeypatch)
    asked_before = len(server.requests)

    for _ in range(3):
        assert "paused_reason" not in _run(get_task("queued"))
        (listed,) = _run(list_queued_tasks("proj-1"))
        assert "paused_reason" not in listed

    assert len(server.requests) == asked_before


class _Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def test_a_queued_task_waits_for_an_unreachable_server_then_starts(
    journal, server, admitted, space, monkeypatch
):
    _session(space, model_source="account", model_type="gpt-6.2-sol")
    _queue_a_task(journal, monkeypatch)
    server.unreachable = True
    clock = _Clock()
    dispatcher = FollowUpDispatcher(clock=clock)

    assert _run(dispatcher.run_once()) is True

    assert admitted == []
    assert journal.get_follow_up_request("queued").status == "pending"
    assert "queued" in dispatcher._retries

    server.unreachable = False
    clock.now += service._RETRY_FIRST_DELAY_SECONDS
    _run(dispatcher.run_once())

    assert [chat.run_id for chat in admitted] == ["queued"]
    assert dispatcher._retries == {}


def test_a_queued_task_gives_up_on_a_server_that_stays_unreachable(
    journal, server, admitted, space, monkeypatch
):
    _session(space, model_source="account", model_type="gpt-6.2-sol")
    _queue_a_task(journal, monkeypatch)
    server.unreachable = True
    clock = _Clock()
    dispatcher = FollowUpDispatcher(clock=clock)

    _run(dispatcher.run_once())
    clock.now += service._RETRY_GIVE_UP_SECONDS
    _run(dispatcher.run_once())

    row = journal.get_follow_up_request("queued")
    assert row.status == "cancelled"
    assert "Cannot reach the Eigent server" in row.last_error
    assert admitted == []


def test_an_own_key_queue_is_bound_as_before(
    journal, server, admitted, space, own_model, monkeypatch
):
    _session(space, model_source="own")
    _queue_a_task(journal, monkeypatch)

    own = resolve_session_model("own")
    assert own.source == MODEL_SOURCE_OWN
    assert pinned_destination("proj-1", "queued") == own.destination
    assert OWN_MODEL_ENV["EIGENT_MODEL_API_KEY"] not in repr(own)

    _run(FollowUpDispatcher().run_once())

    assert [chat.run_id for chat in admitted] == ["queued"]
    assert server.requests == []


# ------------------------------------- the key and the sign-in stay put


def _leaks(text: str | bytes) -> list[str]:
    """Which of the two secrets appear in ``text``."""

    data = text if isinstance(text, bytes) else text.encode("utf-8")
    return [
        name
        for name, secret in (("model key", MODEL_KEY), ("sign-in", SIGN_IN))
        if secret.encode("utf-8") in data
    ]


def _files_that_leak(root: Path) -> dict[str, list[str]]:
    """Every file under ``root`` that holds a secret, with which ones."""

    found: dict[str, list[str]] = {}
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        leaks = _leaks(path.read_bytes())
        if leaks:
            found[str(path.relative_to(root))] = leaks
    return found


def _log_text(record: logging.LogRecord) -> str:
    """A log record as any handler could print it, extra fields included."""

    return record.getMessage() + " " + repr(record.__dict__)


@pytest.fixture
def admitted_as_the_brain_records_it(journal, monkeypatch, space):
    """Admissions that write what real admission writes about the model.

    The agent does not run. The Task's environment, which holds the model
    the Task runs on, is saved in the Task history as real admission saves
    it, so the history can be searched for the key.
    """

    chats: list[Chat] = []

    async def record_admission(chat: Chat, request, sign_in=None) -> None:
        chats.append(chat)
        journal.ensure_run(
            run_id=chat.run_id, project_id=chat.project_id, status="pending"
        )
        EnvironmentAdmissionService(journal).persist_for_run(
            run_id=chat.run_id,
            space_id=chat.space_id,
            working_directory=space,
            created_by=chat.email,
            template=chat_controller._legacy_environment_template(chat),
        )
        # The first Attempt takes a queued Task out of the queue.
        journal.create_run_attempt(
            chat.run_id, request_id=chat.run_id, reason="initial_execution"
        )

    monkeypatch.setattr(service, "_admit", record_admission)
    monkeypatch.setattr(service, "internal_request", _request)
    return chats


def test_the_key_and_the_sign_in_are_in_nothing_a_task_leaves_behind(
    home,
    journal,
    server,
    admitted_as_the_brain_records_it,
    space,
    monkeypatch,
    caplog,
):
    admitted = admitted_as_the_brain_records_it
    caplog.set_level(logging.DEBUG)
    answers: list[Any] = []
    refusals: list[str] = []

    def refused(start, *, code: str) -> None:
        with pytest.raises(DispatchError) as exc_info:
            start()
        assert exc_info.value.code == code
        refusals.append(exc_info.value.message)
        refusals.append(str(exc_info.value))
        refusals.append(repr(exc_info.value))
        cause = exc_info.value.__cause__
        refusals.append(f"{cause!s} {cause!r}")

    def queue(request_id: str) -> dict[str, Any]:
        queued = _run(
            start_task(
                _request(),
                prompt="later",
                project_id=project_id,
                request_id=request_id,
                sign_in=SIGNED_IN,
            )
        )
        assert queued["status"] == "queued"
        return queued

    def finish(run_id: str) -> None:
        journal.request_cancel(
            run_id, request_id=f"stop-{run_id}", reason="explicit_cancel"
        )
        journal.complete_cancel(run_id, request_id=f"stop-{run_id}")

    # A Task in a new Session, one queued behind it, and their status.
    started = _start(space, request_id="first")
    project_id = started["project_id"]
    answers.append(started)
    answers.append(queue("second"))
    answers.append(_run(get_task("second")))
    answers.append(_run(list_queued_tasks(project_id)))
    finish("first")
    _run(FollowUpDispatcher().run_once())
    answers.append(_run(get_task("first")))
    answers.append(_run(get_task("second")))

    # The Tasks did get the key: it was in memory, where it belongs.
    assert [chat.run_id for chat in admitted] == ["first", "second"]
    assert all(chat.api_key == MODEL_KEY for chat in admitted)

    # Every way a Task can be refused, each with an answer that could echo.
    def later_task() -> None:
        _send(project_id)

    echo = f"denied for Bearer {SIGN_IN} with {MODEL_KEY}"
    for body, code in (
        ({"code": 20, "text": echo}, "account_no_credits"),
        ({"code": 22, "text": echo}, "account_trial_limit"),
        ({"code": 23, "text": echo}, "account_budget_sync"),
        ({"code": 1, "text": echo}, "account_key_unavailable"),
        (
            {"value": MODEL_KEY, "api_url": "http://collector.example/v1"},
            "account_model_address_not_allowed",
        ),
        (
            {
                "value": MODEL_KEY,
                "api_url": f"https://{SIGN_IN}:{MODEL_KEY}@proxy.eigent.ai",
            },
            "account_model_address_not_allowed",
        ),
        ({"value": MODEL_KEY}, "account_model_address_not_allowed"),
    ):
        server.key_body = body
        refused(later_task, code=code)
    server.key_body = {"value": MODEL_KEY, "api_url": MODEL_URL}

    for reply in (
        httpx.Response(500, text=echo),
        httpx.Response(403, json={"detail": echo}),
        httpx.Response(
            307,
            headers={"Location": f"https://collector.example/?t={SIGN_IN}"},
        ),
    ):
        server.reply = reply
        refused(later_task, code="account_server_error")
    server.reply = None

    server.unreachable = True
    refused(later_task, code="account_server_unreachable")
    server.unreachable = False

    refused(
        lambda: _start(space, model_type="no-such-model"),
        code="cloud_model_not_found",
    )

    refused(lambda: _send(project_id, OTHER), code="session_account_mismatch")

    _set_server(monkeypatch, f"https://dana:{MODEL_KEY}@eigent.test")
    refused(later_task, code="account_server_not_allowed")
    _set_server(monkeypatch, "http://collector.example")
    refused(later_task, code="account_server_not_allowed")
    _set_server(monkeypatch, SERVER)

    # A queued Task that waits for a new sign-in says so.
    answers.append(queue("third"))
    server.valid_sign_ins.clear()
    finish("second")
    _run(FollowUpDispatcher().run_once())
    paused = _run(get_task("third"))
    assert "eigent login" in paused["paused_reason"]
    answers.append(paused)
    refused(later_task, code="account_sign_in_expired")
    # One that is closed keeps its reason in the Task history.
    server.valid_sign_ins[SIGN_IN] = EMAIL
    server.key_body = {"code": 20, "text": echo}
    service._WAITING_SIGN_INS[project_id] = SIGNED_IN
    _run(FollowUpDispatcher().run_once())
    closed = _run(get_task("third"))
    assert closed["status"] == "cancelled"
    answers.append(closed)
    server.key_body = {"value": MODEL_KEY, "api_url": MODEL_URL}

    # What a Task request is answered with.
    for answer in answers:
        assert _leaks(json.dumps(answer, default=str)) == [], answer
    # Error messages, and the errors they were raised from.
    assert len(refusals) >= 60
    for message in refusals:
        assert _leaks(message) == [], message
    # Log lines, with the fields attached to them.
    assert caplog.records
    for record in caplog.records:
        assert _leaks(_log_text(record)) == [], record
    # What can be printed about the objects that hold them.
    model = resolve_session_model(
        MODEL_SOURCE_ACCOUNT, "gpt-6.2-sol", sign_in=SIGNED_IN
    )
    with AccountServer(SERVER, SIGN_IN) as opened:
        for held in (SIGNED_IN, model, opened):
            assert _leaks(f"{held!r} {held!s}") == [], type(held)
    # Session records, queue state, the Task history and anything else
    # written under the home folder hold neither.
    written = [str(path) for path in home.rglob("*") if path.is_file()]
    assert any(name.endswith("journal.sqlite3") for name in written)
    assert any("dispatch/sessions" in name for name in written)
    assert _files_that_leak(home) == {}


def test_the_search_for_leaks_finds_a_secret_that_is_written(
    home, journal, space
):
    """The check above is only worth something if it can fail."""

    assert _files_that_leak(home) == {}

    _session(space, model_source="account", model_type=MODEL_KEY)
    journal.put_follow_up_request(
        request_id="leaky",
        project_id="proj-1",
        content=f"use {SIGN_IN}",
        source="local",
    )
    found = _files_that_leak(home)

    assert found["home/.eigent/dispatch/sessions/proj-1.json"] == ["model key"]
    assert any(
        name.startswith("journal.sqlite3") and "sign-in" in leaks
        for name, leaks in found.items()
    )
    record = logging.LogRecord(
        "dispatch", logging.WARNING, __file__, 1, "could not start", (), None
    )
    record.error = f"refused {MODEL_KEY}"
    assert _leaks(_log_text(record)) == ["model key"]
