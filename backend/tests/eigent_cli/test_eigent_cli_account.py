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
"""``eigent login``, ``logout`` and ``models`` against a fake server."""

from __future__ import annotations

import io
import json
import os
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

from eigent_cli import account as account_cli
from eigent_cli.account import (
    SignInReceiver,
    account_path,
    configured_model_source,
    load_account,
    parse_sign_in_reply,
)
from eigent_cli.client import BrainClient, CliError, Connection
from eigent_cli.main import Context, run

TOKEN = "header.payload.signature"
SERVER = "https://eigent.test"

CATALOG = {
    "models": [
        {
            "id": "gpt-6.2-sol",
            "display_name": "GPT-6.2 Sol",
            "model_type": "openai/gpt-6.2-sol",
            "model_platform": "openai-compatible-model",
            "min_plan_key": "free",
        },
        {
            "id": "claude-sonnet-5.5",
            "display_name": "Claude Sonnet 5.5",
            "model_type": "anthropic/claude-sonnet-5.5",
            "model_platform": "openai-compatible-model",
            "min_plan_key": "plus",
        },
    ],
    "retired": [],
    "default_model_id": "gpt-6.2-sol",
    "version": "v1",
}


class FakeServer:
    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.valid_tokens = {TOKEN}
        self.plan = "free"

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        bearer = request.headers.get("authorization", "")
        if bearer.removeprefix("Bearer ") not in self.valid_tokens:
            return httpx.Response(200, json={"code": 13, "text": "invalid"})
        path = request.url.path
        if path == "/api/v1/user":
            return httpx.Response(200, json={"email": "dana@example.com"})
        if path == "/api/v1/cloud-models":
            return httpx.Response(200, json=CATALOG)
        if path == "/api/v1/subscription":
            return httpx.Response(200, json={"plan_key": self.plan})
        if path == "/api/v1/user/current_credits":
            return httpx.Response(200, json={"credits": 12345})
        return httpx.Response(404, json={"detail": "no route"})


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path / "home")
    for name in (
        "EIGENT_MODEL_SOURCE",
        "EIGENT_SERVER_URL",
        "EIGENT_SITE_URL",
    ):
        monkeypatch.delenv(name, raising=False)
    # Never open a real browser or wait on a real terminal.
    monkeypatch.setattr(account_cli, "_open_browser", lambda url: False)
    monkeypatch.setattr(account_cli, "_is_console", lambda stream: False)
    return tmp_path / "home"


@pytest.fixture
def server() -> FakeServer:
    return FakeServer()


def _run(server: FakeServer, *args: str, as_json: bool = False):
    ctx = Context(url=None, as_json=as_json)
    ctx.account_transport = httpx.MockTransport(server.handler)
    return run(list(args), obj=ctx)


def _save_account(token: str = TOKEN) -> None:
    account_cli.Account(
        server_url=SERVER, access_token=token, email="dana@example.com"
    ).save()


def _browser_that_signs_in(token: str = TOKEN, state: str | None = None):
    """A browser that goes to the page and comes back with ``token``."""

    replies: list[httpx.Response] = []

    def open_browser(url: str) -> bool:
        callback = parse_qs(urlsplit(url).query)["callbackUrl"][0]
        parts = urlsplit(callback)
        query = parse_qs(parts.query)
        assert parts.hostname == "127.0.0.1"
        assert parts.path == "/auth/callback"
        params = {
            "state": state or query["state"][0],
            "token": token,
            "code": token,
        }
        replies.append(
            httpx.get(
                f"{parts.scheme}://{parts.netloc}{parts.path}",
                params=params,
                timeout=5,
            )
        )
        return True

    return open_browser, replies


# --------------------------------------------------------------- login


def test_login_signs_in_through_the_browser_and_saves_it(
    server, monkeypatch, capsys
):
    browser, replies = _browser_that_signs_in()
    monkeypatch.setattr(account_cli, "_open_browser", browser)

    code = _run(server, "login", "--server", SERVER)

    assert code == 0
    assert replies[0].status_code == 200
    assert "close this tab" in replies[0].text
    account = load_account()
    assert account is not None
    assert (account.server_url, account.access_token) == (SERVER, TOKEN)
    assert account.email == "dana@example.com"
    if os.name == "posix":
        assert account_path().stat().st_mode & 0o777 == 0o600
    out = capsys.readouterr()
    assert "Signed in as dana@example.com." in out.out
    assert "default: GPT-6.2 Sol" in out.out
    assert "www.eigent.ai/signin?callbackUrl=" in out.err
    # The token is checked with the server before it is saved.
    assert server.requests[0].url.path == "/api/v1/user"


def test_the_sign_in_page_is_the_one_the_app_uses(monkeypatch):
    receiver = SignInReceiver()
    try:
        url = receiver.sign_in_url("https://www.eigent.ai")
    finally:
        receiver.close()

    parts = urlsplit(url)
    assert (parts.netloc, parts.path) == ("www.eigent.ai", "/signin")
    callback = urlsplit(parse_qs(parts.query)["callbackUrl"][0])
    # The website accepts http://127.0.0.1:<port>/auth/callback only.
    assert callback.scheme == "http"
    assert callback.hostname == "127.0.0.1"
    assert callback.path == "/auth/callback"
    assert parse_qs(callback.query)["state"] == [receiver.state]


def test_a_reply_for_another_sign_in_is_refused(monkeypatch, server):
    receiver = SignInReceiver()
    receiver.start()
    try:
        base = f"http://127.0.0.1:{receiver.port}/auth/callback"
        wrong = httpx.get(
            base, params={"state": "someone-else", "token": "x.y.z"}
        )
        no_token = httpx.get(base, params={"state": receiver.state})
        other_path = httpx.get(
            f"http://127.0.0.1:{receiver.port}/elsewhere",
            params={"state": receiver.state, "token": "x.y.z"},
        )
        assert receiver.wait(0) is None
        good = httpx.get(
            base, params={"state": receiver.state, "token": TOKEN}
        )
    finally:
        receiver.close()

    assert [
        wrong.status_code,
        no_token.status_code,
        other_path.status_code,
    ] == [
        400,
        400,
        400,
    ]
    assert good.status_code == 200
    assert receiver.wait(0) == TOKEN


def test_login_refuses_a_token_the_server_does_not_accept(
    server, monkeypatch, capsys
):
    browser, _replies = _browser_that_signs_in(token="forged.token.value")
    monkeypatch.setattr(account_cli, "_open_browser", browser)

    code = _run(server, "login", "--server", SERVER)

    assert code == 7
    assert load_account() is None
    assert "did not accept this sign-in" in capsys.readouterr().err


def test_login_with_token_reads_standard_input(server, monkeypatch, capsys):
    monkeypatch.setattr(
        "sys.stdin",
        io.StringIO(f"http://127.0.0.1:1234/auth/callback?token={TOKEN}\n"),
    )

    code = _run(server, "login", "--with-token", "--server", SERVER)

    assert code == 0
    assert load_account().access_token == TOKEN


def test_login_json_reports_the_address_and_the_result(
    server, monkeypatch, capsys
):
    browser, _replies = _browser_that_signs_in()
    monkeypatch.setattr(account_cli, "_open_browser", browser)

    code = _run(server, "login", "--server", SERVER, as_json=True)

    assert code == 0
    lines = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert lines[0]["control"] == "sign_in_started"
    assert lines[0]["sign_in_url"].startswith("https://www.eigent.ai/signin?")
    assert lines[1] == {
        "control": "signed_in",
        "email": "dana@example.com",
        "server_url": SERVER,
        "default_model_id": "gpt-6.2-sol",
        "model_source": "auto",
    }


def test_login_says_when_the_own_key_stays_in_use(server, monkeypatch, capsys):
    env = Path.home() / ".eigent" / ".env"
    env.parent.mkdir(parents=True)
    env.write_text("EIGENT_MODEL_SOURCE=own\n", encoding="utf-8")
    browser, _replies = _browser_that_signs_in()
    monkeypatch.setattr(account_cli, "_open_browser", browser)

    assert _run(server, "login", "--server", SERVER) == 0
    assert "keep using your own model key" in capsys.readouterr().out


def test_login_uses_the_server_and_site_from_the_environment(
    server, monkeypatch, capsys
):
    monkeypatch.setenv("EIGENT_SERVER_URL", "https://eigent.test/api/v1")
    monkeypatch.setenv("EIGENT_SITE_URL", "https://test.eigent.ai/")
    seen: list[str] = []
    browser, _replies = _browser_that_signs_in()

    def remember(url: str) -> bool:
        seen.append(url)
        return browser(url)

    monkeypatch.setattr(account_cli, "_open_browser", remember)

    assert _run(server, "login") == 0
    assert seen[0].startswith("https://test.eigent.ai/signin?")
    assert load_account().server_url == SERVER


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        (f"http://127.0.0.1:5/auth/callback?state=s&token={TOKEN}", TOKEN),
        (f"http://127.0.0.1:5/auth/callback?state=s&code={TOKEN}", TOKEN),
        (f"  {TOKEN}  \n", TOKEN),
        ("http://127.0.0.1:5/auth/callback?state=s", None),
        ("hello there", None),
        ("", None),
    ],
)
def test_pasted_replies(text, expected):
    assert parse_sign_in_reply(text, "s") == expected


def test_a_pasted_reply_from_another_sign_in_is_refused():
    with pytest.raises(CliError):
        parse_sign_in_reply(
            f"http://127.0.0.1:5/auth/callback?state=old&token={TOKEN}", "new"
        )


# -------------------------------------------------------------- logout


def test_logout_forgets_the_sign_in(server, capsys):
    _save_account()

    assert _run(server, "logout") == 0
    assert load_account() is None
    assert "Signed out." in capsys.readouterr().out
    assert _run(server, "logout") == 0
    assert "You were not signed in." in capsys.readouterr().out
    # Signing out here never signs out the app or other devices.
    assert server.requests == []


# -------------------------------------------------------------- models


def test_models_lists_the_account_models(server, capsys):
    _save_account()

    assert _run(server, "models") == 0

    out = capsys.readouterr().out
    assert "Signed in as dana@example.com (Free plan, 12,345 credits)." in out
    assert "* gpt-6.2-sol" in out and "(default)" in out
    assert "claude-sonnet-5.5  Claude Sonnet 5.5  (needs Plus)" in out
    assert "--model ID" in out


def test_models_json(server, capsys):
    _save_account()
    server.plan = "plus"

    assert _run(server, "models", as_json=True) == 0

    body = json.loads(capsys.readouterr().out)
    assert body["email"] == "dana@example.com"
    assert body["plan"] == "plus" and body["credits"] == 12345
    assert body["default_model_id"] == "gpt-6.2-sol"
    assert [(m["id"], m["available"]) for m in body["models"]] == [
        ("gpt-6.2-sol", True),
        ("claude-sonnet-5.5", True),
    ]


def test_models_needs_a_sign_in(server, capsys):
    assert _run(server, "models") == 7
    assert "eigent login" in capsys.readouterr().err


def test_models_with_an_expired_sign_in_exits_7(server, capsys):
    _save_account(token="expired.token.value")

    assert _run(server, "models") == 7
    assert "eigent login" in capsys.readouterr().err


def test_the_model_source_is_read_like_eigent_reads_it(monkeypatch):
    assert configured_model_source() == ""
    env = Path.home() / ".eigent" / ".env"
    env.parent.mkdir(parents=True)
    env.write_text(
        "# comment\nexport EIGENT_MODEL_SOURCE='Account'  # why\n",
        encoding="utf-8",
    )
    assert configured_model_source() == "account"
    monkeypatch.setenv("EIGENT_MODEL_SOURCE", "own")
    assert configured_model_source() == "own"


# ---------------------------------------------- what Eigent refuses with


@pytest.mark.parametrize(
    ("status", "code", "exit_code"),
    [
        (409, "account_sign_in_required", 7),
        (409, "account_sign_in_expired", 7),
        (503, "account_server_unreachable", 7),
        (402, "account_no_credits", 1),
    ],
)
def test_account_refusals_from_eigent(status, code, exit_code, capsys):
    message = f"Refused: {code}. Sign in with: eigent login"

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            status, json={"detail": {"code": code, "message": message}}
        )

    ctx = Context(url=None, as_json=False)
    ctx.client_factory = lambda: BrainClient(
        Connection(base_url="http://127.0.0.1:5001", token="t" * 43),
        transport=httpx.MockTransport(handler),
    )

    result = run(["run", "hi", "--session", "proj-1", "--detach"], obj=ctx)

    assert result == exit_code
    assert message in capsys.readouterr().err
