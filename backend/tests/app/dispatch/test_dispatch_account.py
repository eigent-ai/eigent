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
"""Tasks the Brain starts on the signed-in Eigent account's models."""

from __future__ import annotations

import asyncio
import functools
import json
import os
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest

from app.dispatch import (
    account as account_module,
    service,
    settings as settings_module,
)
from app.dispatch.account import (
    AccountModelError,
    account_path,
    pick_cloud_model,
    resolve_account_model,
)
from app.dispatch.service import (
    DispatchError,
    FollowUpDispatcher,
    start_task,
)
from app.dispatch.sessions import (
    DispatchSession,
    load_session,
    save_session,
    sessions_dir,
)
from app.dispatch.settings import (
    LOCAL_OWNER_EMAIL,
    MODEL_SOURCE_ACCOUNT,
    MODEL_SOURCE_OWN,
    choose_model_source,
    space_id_for_folder,
)
from app.model.chat import Chat
from app.run_journal.runtime import run_journal_scope
from app.run_journal.store import SQLiteRunJournal

SERVER = "https://eigent.test"
TOKEN = "header.payload.signature"
MODEL_KEY = "sk-litellm-user"
PROXY_URL = "https://proxy.eigent.ai/v1"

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
        {"id": "claude-sonnet-5", "replaced_by_model_id": "claude-sonnet-5.5"}
    ],
    "default_model_id": "gpt-6.2-sol",
    "version": "v1",
}

OWN_MODEL_ENV = {
    "EIGENT_MODEL_PLATFORM": "openai",
    "EIGENT_MODEL_TYPE": "gpt-own",
    "EIGENT_MODEL_API_KEY": "sk-own",
}


class FakeServer:
    """Answers like the Eigent server's model routes."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.valid_tokens = {TOKEN}
        self.key_body: dict[str, Any] = {
            "value": MODEL_KEY,
            "api_url": PROXY_URL,
        }
        self.refresh_body: dict[str, Any] | None = None
        self.unreachable = False

    def handler(self, request: httpx.Request) -> httpx.Response:
        if self.unreachable:
            raise httpx.ConnectError("no route", request=request)
        self.requests.append(request)
        path = request.url.path
        if path == "/api/v1/user/refresh":
            if self.refresh_body is None:
                return httpx.Response(200, json={"code": 12, "text": "no"})
            self.valid_tokens.add(self.refresh_body["access_token"])
            return httpx.Response(200, json=self.refresh_body)
        bearer = request.headers.get("authorization", "")
        if bearer.removeprefix("Bearer ") not in self.valid_tokens:
            return httpx.Response(200, json={"code": 12, "text": "expired"})
        if path == "/api/v1/cloud-models":
            return httpx.Response(200, json=CATALOG)
        if path == "/api/v1/user/key":
            return httpx.Response(200, json=self.key_body)
        return httpx.Response(404, json={"detail": "no route"})


@pytest.fixture
def home(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path / "home")
    for name in (
        *OWN_MODEL_ENV,
        "EIGENT_MODEL_API_URL",
        "EIGENT_MODEL_SOURCE",
    ):
        monkeypatch.delenv(name, raising=False)
    return tmp_path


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


def _sign_in(token: str = TOKEN, refresh_token: str = "") -> None:
    path = account_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(
            {
                "server_url": SERVER,
                "access_token": token,
                "refresh_token": refresh_token,
                "email": "dana@example.com",
            }
        ),
        encoding="utf-8",
    )


@pytest.fixture
def signed_in(home):
    _sign_in()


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
    chats: list[Chat] = []

    async def fake_admit(chat: Chat, request) -> None:
        chats.append(chat)

    monkeypatch.setattr(service, "_admit", fake_admit)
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
            **kwargs,
        )
    )


# ---------------------------------------------------------- the choice


def test_a_signed_in_machine_uses_the_account(home):
    assert choose_model_source() == MODEL_SOURCE_OWN
    _sign_in()
    assert choose_model_source() == MODEL_SOURCE_ACCOUNT


def test_the_setting_overrides_the_choice(home, monkeypatch):
    _sign_in()
    monkeypatch.setenv("EIGENT_MODEL_SOURCE", "own")
    assert choose_model_source() == MODEL_SOURCE_OWN
    monkeypatch.setenv("EIGENT_MODEL_SOURCE", "account")
    account_path().unlink()
    assert choose_model_source() == MODEL_SOURCE_ACCOUNT
    monkeypatch.setenv("EIGENT_MODEL_SOURCE", "nonsense")
    assert choose_model_source() == MODEL_SOURCE_OWN


def test_an_unreadable_sign_in_counts_as_signed_out(home):
    path = account_path()
    path.parent.mkdir(parents=True)
    path.write_text("{not json", encoding="utf-8")
    assert choose_model_source() == MODEL_SOURCE_OWN
    path.write_text(json.dumps({"server_url": SERVER}), encoding="utf-8")
    assert choose_model_source() == MODEL_SOURCE_OWN


# ------------------------------------------------------- picking a model


def test_no_request_picks_the_account_default():
    model, replaced = pick_cloud_model(CATALOG, None)
    assert (model.id, replaced) == ("gpt-6.2-sol", None)
    assert model.extra_params == {"api_mode": "responses"}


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


def test_an_unknown_model_says_where_to_look():
    with pytest.raises(AccountModelError) as exc_info:
        pick_cloud_model(CATALOG, "gpt-9")
    assert exc_info.value.code == "cloud_model_not_found"
    assert "eigent models" in exc_info.value.message


# ------------------------------------------------------ talking to server


def _resolve(fake: FakeServer, requested: str | None = None):
    return resolve_account_model(
        requested, transport=httpx.MockTransport(fake.handler)
    )


def test_the_key_comes_from_the_server_with_the_saved_sign_in(signed_in):
    fake = FakeServer()

    chosen = _resolve(fake)

    assert chosen.model.id == "gpt-6.2-sol"
    assert (chosen.api_key, chosen.api_url) == (MODEL_KEY, PROXY_URL)
    assert [request.url.path for request in fake.requests] == [
        "/api/v1/cloud-models",
        "/api/v1/user/key",
    ]
    assert all(
        request.headers["authorization"] == f"Bearer {TOKEN}"
        and request.url.host == "eigent.test"
        for request in fake.requests
    )
    # The key is never saved.
    assert MODEL_KEY not in account_path().read_text(encoding="utf-8")


def test_signed_out_is_a_refusal_that_says_how_to_sign_in(home):
    with pytest.raises(AccountModelError) as exc_info:
        _resolve(FakeServer())
    assert exc_info.value.code == "account_sign_in_required"
    assert "eigent login" in exc_info.value.message


def test_an_expired_sign_in_asks_to_sign_in_again(home):
    _sign_in(token="old.token.value")
    with pytest.raises(AccountModelError) as exc_info:
        _resolve(FakeServer())
    assert exc_info.value.code == "account_sign_in_expired"
    assert exc_info.value.status_code == 409


def test_a_refresh_token_renews_the_sign_in_and_saves_it(home):
    _sign_in(token="old.token.value", refresh_token="refresh-1")
    fake = FakeServer()
    fake.refresh_body = {
        "access_token": "new.token.value",
        "refresh_token": "refresh-2",
    }

    chosen = _resolve(fake)

    assert chosen.api_key == MODEL_KEY
    saved = json.loads(account_path().read_text(encoding="utf-8"))
    assert saved["access_token"] == "new.token.value"
    assert saved["refresh_token"] == "refresh-2"
    assert saved["email"] == "dana@example.com"
    if os.name == "posix":
        assert account_path().stat().st_mode & 0o777 == 0o600


@pytest.mark.parametrize(
    ("body", "code", "status"),
    [
        (
            {"code": 20, "text": "Insufficient credits"},
            "account_no_credits",
            402,
        ),
        ({"code": 22, "text": "Trial used"}, "account_trial_limit", 402),
        ({"code": 23, "text": "Retry soon"}, "account_budget_sync", 503),
        (
            {"code": 1, "text": "Failed to get key."},
            "account_key_unavailable",
            502,
        ),
    ],
)
def test_key_refusals_have_their_own_codes(signed_in, body, code, status):
    fake = FakeServer()
    fake.key_body = body
    with pytest.raises(AccountModelError) as exc_info:
        _resolve(fake)
    assert (exc_info.value.code, exc_info.value.status_code) == (code, status)


def test_an_unreachable_server_is_a_temporary_refusal(signed_in):
    fake = FakeServer()
    fake.unreachable = True
    with pytest.raises(AccountModelError) as exc_info:
        _resolve(fake)
    assert exc_info.value.code == "account_server_unreachable"
    assert exc_info.value.status_code == 503


# ------------------------------------------------------------ Sessions


def test_a_new_session_runs_on_the_account_and_keeps_its_model(
    journal, signed_in, server, admitted, space, own_model
):
    # Signed in wins over the Brain's own settings.
    result = _start(space)

    (chat,) = admitted
    assert chat.api_key == MODEL_KEY and chat.api_url == PROXY_URL
    assert chat.model_platform == "openai-compatible-model"
    assert chat.model_type == "openai/gpt-6.2-sol"
    assert chat.extra_params == {"api_mode": "responses"}
    assert chat.is_cloud()
    assert chat.email == LOCAL_OWNER_EMAIL
    session = load_session(result["project_id"])
    assert session.model_source == MODEL_SOURCE_ACCOUNT
    # The default is pinned, so a later default change does not move it.
    assert session.model_type == "gpt-6.2-sol"
    record = (sessions_dir() / f"{session.project_id}.json").read_text(
        encoding="utf-8"
    )
    assert MODEL_KEY not in record and TOKEN not in record


def test_model_picks_an_account_model_for_the_session(
    journal, signed_in, server, admitted, space
):
    result = _start(space, model_type="claude-sonnet-5")

    (chat,) = admitted
    assert chat.model_type == "anthropic/claude-sonnet-5.5"
    assert chat.extra_params is None
    assert load_session(result["project_id"]).model_type == (
        "claude-sonnet-5.5"
    )


def test_an_unknown_model_starts_nothing(
    journal, signed_in, server, admitted, space
):
    with pytest.raises(DispatchError) as exc_info:
        _start(space, model_type="gpt-9")

    assert exc_info.value.code == "cloud_model_not_found"
    assert exc_info.value.status_code == 422
    assert admitted == []
    assert not sessions_dir().exists() or not list(sessions_dir().iterdir())


def test_no_credits_starts_nothing(
    journal, signed_in, server, admitted, space
):
    server.key_body = {"code": 20, "text": "Insufficient credits"}

    with pytest.raises(DispatchError) as exc_info:
        _start(space)

    assert exc_info.value.code == "account_no_credits"
    assert "credits" in exc_info.value.message
    assert admitted == []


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
        _run(start_task(_request(), prompt="more", project_id="proj-1"))

    # Signed out: the Session does not quietly move to the own key.
    assert exc_info.value.code == "account_sign_in_required"
    assert admitted == []


def test_an_own_key_session_stays_on_it_after_signing_in(
    journal, signed_in, server, admitted, space, own_model
):
    # Records from before accounts have no source: they used the own key.
    _session(space)

    _run(start_task(_request(), prompt="more", project_id="proj-1"))

    (chat,) = admitted
    assert (chat.model_type, chat.api_key) == ("gpt-own", "sk-own")
    assert server.requests == []


def test_an_own_key_session_without_settings_does_not_suggest_signing_in(
    journal, admitted, space
):
    _session(space, model_source="own")

    with pytest.raises(DispatchError) as exc_info:
        _run(start_task(_request(), prompt="more", project_id="proj-1"))

    assert exc_info.value.code == "model_not_configured"
    assert "eigent login" not in exc_info.value.message


def test_signed_out_with_no_model_explains_both_ways(journal, admitted, space):
    with pytest.raises(DispatchError) as exc_info:
        _start(space)

    assert exc_info.value.code == "model_not_configured"
    assert "eigent login" in exc_info.value.message
    assert "EIGENT_MODEL_API_KEY" in exc_info.value.message


def test_a_queued_task_fetches_a_fresh_key(
    journal, signed_in, server, admitted, monkeypatch, space
):
    _session(space, model_source="account", model_type="claude-sonnet-5.5")
    journal.put_follow_up_request(
        request_id="task-2",
        project_id="proj-1",
        content="second",
        source="local",
    )
    monkeypatch.setattr(service, "internal_request", _request)

    _run(FollowUpDispatcher().run_once())

    (chat,) = admitted
    assert chat.run_id == "task-2"
    assert chat.model_type == "anthropic/claude-sonnet-5.5"
    assert chat.api_key == MODEL_KEY


def test_a_queued_task_whose_sign_in_expired_is_closed_with_the_reason(
    journal, server, admitted, monkeypatch, space
):
    _sign_in(token="old.token.value")
    _session(space, model_source="account", model_type="gpt-6.2-sol")
    journal.put_follow_up_request(
        request_id="task-2",
        project_id="proj-1",
        content="second",
        source="local",
    )
    monkeypatch.setattr(service, "internal_request", _request)

    _run(FollowUpDispatcher().run_once())

    row = journal.get_follow_up_request("task-2")
    assert row.status == "cancelled"
    assert "eigent login" in row.last_error
    assert admitted == []


def test_the_account_module_reads_only_the_cli_folder(home):
    assert account_module.account_path() == (
        Path.home() / ".eigent" / "cli" / "account.json"
    )
