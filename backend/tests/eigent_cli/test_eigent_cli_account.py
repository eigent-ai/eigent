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
"""``eigent login``, ``logout`` and ``models`` against a fake server.

Nothing here leaves this computer: the Eigent server is a fake, the browser
is a function, and the home folder is a temporary one.
"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import logging
import os
import secrets
import socket
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import httpx
import pytest

from eigent_cli import account as account_cli
from eigent_cli.account import (
    SignInReceiver,
    account_path,
    load_account,
    pasted_reply_code,
    reply_code,
    server_address,
    site_address,
)
from eigent_cli.client import CliError
from eigent_cli.main import Context, run

TOKEN = "header.payload.signature"
SERVER = "https://eigent.test"
EXPIRES_AT = "2027-01-05T10:00:00Z"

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


def _sha256_challenge(code_verifier: str) -> str:
    digest = hashlib.sha256(code_verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def _refusal(code: str) -> httpx.Response:
    return httpx.Response(
        400, json={"detail": {"code": code, "message": "refused"}}
    )


class FakeServer:
    """The Eigent server's side of the sign-in, and the account routes."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.codes: dict[str, str] = {}
        self.valid_tokens: set[str] = set()
        self.exchange_bodies: list[dict] = []
        self.exchange_reply: httpx.Response | None = None
        self.token_works = True
        self.logout_reply: httpx.Response | Exception | None = None
        self.user_reply: httpx.Response | None = None
        self.plan = "free"

    def issue_code(self, code_challenge: str) -> str:
        """What the sign-in page does after the user confirms."""

        code = "code-" + secrets.token_urlsafe(12)
        self.codes[code] = code_challenge
        return code

    def paths(self) -> list[tuple[str, str]]:
        return [(r.method, r.url.path) for r in self.requests]

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path = request.url.path
        if path == "/api/v1/cli/auth/exchange":
            return self._exchange(request)
        bearer = request.headers.get("authorization", "")
        token = bearer.removeprefix("Bearer ")
        if path == "/api/v1/cli/auth/logout":
            if isinstance(self.logout_reply, Exception):
                raise self.logout_reply
            if self.logout_reply is not None:
                return self.logout_reply
            self.valid_tokens.discard(token)
            return httpx.Response(200, json={"success": True})
        if token not in self.valid_tokens:
            return httpx.Response(200, json={"code": 13, "text": "invalid"})
        if path == "/api/v1/user":
            if self.user_reply is not None:
                return self.user_reply
            return httpx.Response(200, json={"email": "dana@example.com"})
        if path == "/api/v1/cloud-models":
            return httpx.Response(200, json=CATALOG)
        if path == "/api/v1/subscription":
            return httpx.Response(200, json={"plan_key": self.plan})
        if path == "/api/v1/user/current_credits":
            return httpx.Response(200, json={"credits": 12345})
        return httpx.Response(404, json={"detail": "no route"})

    def _exchange(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        self.exchange_bodies.append(body)
        assert request.method == "POST"
        assert "authorization" not in request.headers
        if self.exchange_reply is not None:
            return self.exchange_reply
        # Single use: the code is gone after the first attempt.
        code_challenge = self.codes.pop(body.get("code"), None)
        if code_challenge is None:
            return _refusal("cli_code_invalid")
        if _sha256_challenge(body["code_verifier"]) != code_challenge:
            return _refusal("cli_verifier_mismatch")
        if self.token_works:
            self.valid_tokens.add(TOKEN)
        return httpx.Response(
            200, json={"token": TOKEN, "expires_at": EXPIRES_AT}
        )


class Browser:
    """A browser whose user signs in and confirms on the sign-in page.

    The page asks the server for a one-time code for the challenge it was
    given, then sends the browser back to the local address with ``state``
    and that code.
    """

    def __init__(
        self,
        server: FakeServer,
        *,
        state: str | None = None,
        with_code: bool = True,
    ) -> None:
        self.server = server
        self.state = state
        self.with_code = with_code
        self.urls: list[str] = []
        self.codes: list[str] = []
        self.replies: list[httpx.Response] = []

    def callback(self) -> tuple[str, dict[str, list[str]]]:
        sign_in = urlsplit(self.urls[-1])
        callback = urlsplit(parse_qs(sign_in.query)["callbackUrl"][0])
        return (
            f"{callback.scheme}://{callback.netloc}{callback.path}",
            parse_qs(callback.query),
        )

    @property
    def port(self) -> int:
        return urlsplit(self.callback()[0]).port

    def __call__(self, url: str) -> bool:
        self.urls.append(url)
        address, query = self.callback()
        params = {"state": self.state or query["state"][0]}
        if self.with_code:
            self.codes.append(
                self.server.issue_code(query["code_challenge"][0])
            )
            params["code"] = self.codes[-1]
        self.replies.append(_get(address, params=params))
        return True


def _get(url: str, **kwargs) -> httpx.Response:
    # The browser is not part of the command line: keep its own request
    # log out of what the tests read as the command's output.
    logging.disable(logging.CRITICAL)
    try:
        return httpx.get(
            url, follow_redirects=True, trust_env=False, timeout=5, **kwargs
        )
    finally:
        logging.disable(logging.NOTSET)


def _is_listening(port: int) -> bool:
    try:
        socket.create_connection(("127.0.0.1", port), timeout=1).close()
    except OSError:
        return False
    return True


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path / "home")
    for name in (
        "EIGENT_SERVER_URL",
        "EIGENT_SITE_URL",
        "EIGENT_MODEL_SOURCE",
    ):
        monkeypatch.delenv(name, raising=False)
    # Never open a real browser or wait on a real terminal.
    monkeypatch.setattr(account_cli, "_open_browser", lambda url: False)
    monkeypatch.setattr(account_cli, "_is_console", lambda stream: False)
    return tmp_path / "home"


@pytest.fixture
def server() -> FakeServer:
    return FakeServer()


@pytest.fixture
def browser(server, monkeypatch) -> Browser:
    browser = Browser(server)
    monkeypatch.setattr(account_cli, "_open_browser", browser)
    return browser


@pytest.fixture
def terminal(monkeypatch):
    """A person at a terminal, who answers the questions asked."""

    asked: list[str] = []
    answers = {"value": True}

    def confirm(question: str) -> bool:
        asked.append(question)
        return answers["value"]

    monkeypatch.setattr(account_cli, "_is_console", lambda stream: True)
    monkeypatch.setattr(account_cli, "_confirm", confirm)
    # Nothing is typed, so a wait for a pasted line ends at once.
    monkeypatch.setattr("sys.stdin", io.StringIO(""))
    return asked, answers


def _run(server: FakeServer, *args: str, as_json: bool = False) -> int:
    ctx = Context(url=None, as_json=as_json)
    ctx.account_transport = httpx.MockTransport(server.handler)
    return run(list(args), obj=ctx)


def _save_account(
    server: FakeServer, token: str = TOKEN, server_url: str = SERVER
) -> None:
    server.valid_tokens.add(TOKEN)
    account_cli.Account(
        server_url=server_url, access_token=token, email="dana@example.com"
    ).save()


# --------------------------------------------------------------- login


def test_login_swaps_a_one_time_code_for_the_sign_in_and_saves_it(
    server, browser, capsys
):
    code = _run(server, "login", "--server", SERVER)

    assert code == 0
    account = load_account()
    assert account is not None
    assert (account.server_url, account.access_token) == (SERVER, TOKEN)
    assert account.email == "dana@example.com"
    assert account.expires_at == EXPIRES_AT
    out = capsys.readouterr()
    assert "Signed in as dana@example.com." in out.out
    assert "www.eigent.ai/signin?callbackUrl=" in out.err
    # The code is swapped first, and the sign-in is checked with the server
    # before it is saved.
    assert server.paths() == [
        ("POST", "/api/v1/cli/auth/exchange"),
        ("GET", "/api/v1/user"),
    ]
    assert server.requests[1].headers["authorization"] == f"Bearer {TOKEN}"


def test_the_exchange_carries_the_code_and_the_verifier(server, browser):
    assert _run(server, "login", "--server", SERVER) == 0

    (body,) = server.exchange_bodies
    assert set(body) == {"code", "code_verifier"}
    assert body["code"] == browser.codes[0]
    # The page was given only the SHA-256 of the verifier the server gets.
    _address, query = browser.callback()
    assert query["code_challenge"] == [
        _sha256_challenge(body["code_verifier"])
    ]
    assert body["code_verifier"] not in browser.urls[0]


def test_the_challenge_is_the_sha256_of_the_verifier():
    receiver = SignInReceiver()
    try:
        query = parse_qs(urlsplit(receiver.callback_url).query)
    finally:
        receiver.close()

    assert 43 <= len(receiver.code_verifier) <= 128
    assert len(receiver.state) >= 22
    assert query["code_challenge"] == [
        _sha256_challenge(receiver.code_verifier)
    ]
    assert "=" not in query["code_challenge"][0]
    # A known pair, so the encoding cannot drift.
    assert (
        account_cli.code_challenge(
            "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
        )
        == "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
    )


def test_the_sign_in_page_is_the_one_the_app_uses():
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
    assert set(parse_qs(callback.query)) == {"state", "code_challenge"}
    assert parse_qs(callback.query)["state"] == [receiver.state]


def test_the_browser_ends_on_a_page_with_nothing_in_its_address(
    server, browser
):
    assert _run(server, "login", "--server", SERVER) == 0

    reply = browser.replies[0]
    assert reply.status_code == 200
    assert "close this tab" in reply.text
    assert (reply.url.path, reply.url.query) == ("/auth/done", b"")
    assert [r.status_code for r in reply.history] == [303]
    assert reply.headers["cache-control"] == "no-store"


def test_the_listener_is_local_and_does_not_share_its_port():
    receiver = SignInReceiver()
    try:
        listener = receiver._server
        assert listener.server_address[0] == "127.0.0.1"
        assert listener.allow_reuse_address is False
        if os.name == "posix":
            assert not listener.socket.getsockopt(
                socket.SOL_SOCKET, socket.SO_REUSEADDR
            )
    finally:
        receiver.close()


def test_a_reply_without_the_right_state_and_a_code_is_refused():
    receiver = SignInReceiver()
    receiver.start()
    try:
        base = f"http://127.0.0.1:{receiver.port}/auth/callback"
        refused = [
            _get(base, params={"code": "c-1"}),
            _get(base, params={"state": "someone-else", "code": "c-1"}),
            _get(base, params={"state": receiver.state}),
            _get(base, params={"state": receiver.state, "code": ""}),
            _get(
                f"http://127.0.0.1:{receiver.port}/elsewhere",
                params={"state": receiver.state, "code": "c-1"},
            ),
            # The page shown after a sign-in is not there before one.
            _get(f"http://127.0.0.1:{receiver.port}/auth/done"),
        ]
        assert receiver.wait(0) is None
        good = _get(base, params={"state": receiver.state, "code": "c-1"})
        # One sign-in only: a second reply changes nothing.
        late = _get(base, params={"state": receiver.state, "code": "c-2"})
    finally:
        receiver.close()

    assert [r.status_code for r in refused] == [400] * len(refused)
    assert good.status_code == 200
    assert late.status_code == 400
    assert receiver.wait(0) == "c-1"


def test_a_page_that_returns_a_sign_in_is_not_used(
    server, monkeypatch, capsys
):
    """A sign-in page that puts the sign-in itself in the address."""

    replies: list[httpx.Response] = []

    def page_without_one_time_codes(url: str) -> bool:
        callback = urlsplit(parse_qs(urlsplit(url).query)["callbackUrl"][0])
        state = parse_qs(callback.query)["state"][0]
        replies.append(
            _get(
                f"http://{callback.netloc}{callback.path}",
                params={"state": state, "token": TOKEN, "code": TOKEN},
            )
        )
        return True

    server.valid_tokens.add(TOKEN)
    monkeypatch.setattr(
        account_cli, "_open_browser", page_without_one_time_codes
    )

    code = _run(server, "login", "--server", SERVER)

    assert code == 7
    assert "did not return a one-time code" in capsys.readouterr().err
    # It is not sent anywhere, not saved, and not left in the address bar.
    assert server.requests == []
    assert load_account() is None
    assert (replies[0].url.path, replies[0].url.query) == ("/auth/done", b"")
    assert "cannot sign in the Eigent command line" in replies[0].text


def test_login_says_when_it_cannot_listen_for_the_reply(
    server, monkeypatch, capsys
):
    def cannot_listen():
        raise OSError(13, "Permission denied")

    monkeypatch.setattr(account_cli, "SignInReceiver", cannot_listen)

    assert _run(server, "login", "--server", SERVER) == 1
    assert "Cannot listen on 127.0.0.1" in capsys.readouterr().err
    assert server.requests == []


def test_a_sign_in_that_cannot_be_saved_is_not_left_on_the_server(
    server, browser, monkeypatch, capsys
):
    def cannot_write(path, data):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(account_cli, "_write_private", cannot_write)

    assert _run(server, "login", "--server", SERVER) == 1

    err = capsys.readouterr().err
    assert "Cannot save the sign-in" in err and TOKEN not in err
    assert server.paths()[-1] == ("POST", "/api/v1/cli/auth/logout")
    assert TOKEN not in server.valid_tokens


def test_the_listener_closes_after_the_sign_in(server, browser):
    assert _run(server, "login", "--server", SERVER) == 0

    assert not _is_listening(browser.port)


def test_the_listener_closes_when_no_sign_in_arrives(
    server, monkeypatch, capsys
):
    seen: list[str] = []

    def never_signs_in(url: str) -> bool:
        seen.append(url)
        return True

    monkeypatch.setattr(account_cli, "_open_browser", never_signs_in)
    monkeypatch.setattr(account_cli, "SIGN_IN_TIMEOUT_SECONDS", 0.2)

    code = _run(server, "login", "--server", SERVER)

    assert code == 7
    assert "No sign-in arrived in time" in capsys.readouterr().err
    callback = urlsplit(parse_qs(urlsplit(seen[0]).query)["callbackUrl"][0])
    assert not _is_listening(callback.port)
    assert load_account() is None
    assert server.requests == []


@pytest.mark.parametrize(
    ("reply", "message"),
    [
        (_refusal("cli_code_invalid"), "not valid any more"),
        (_refusal("cli_verifier_mismatch"), "not started by this command"),
        (_refusal("account_unavailable"), "cannot sign in right now"),
        (
            httpx.Response(200, json={"code": "cli_code_invalid"}),
            "not valid any more",
        ),
        (httpx.Response(200, json={"code": 1, "text": "error"}), "HTTP 200"),
        (httpx.Response(200, json={"token": ""}), "HTTP 200"),
        (httpx.Response(404, json={"detail": "Not Found"}), "does not offer"),
        (httpx.Response(429, json={}), "Too many sign-in attempts"),
        (httpx.Response(500, text="boom"), "HTTP 500"),
        (
            httpx.Response(307, headers={"location": "https://other.test/"}),
            "HTTP 307",
        ),
    ],
)
def test_a_failed_exchange_saves_nothing(
    server, browser, capsys, reply, message
):
    server.exchange_reply = reply

    code = _run(server, "login", "--server", SERVER)

    assert code == 7
    assert message in capsys.readouterr().err
    assert load_account() is None
    assert not account_path().exists()
    # No sign-in came back, so there is nothing to check or to send on.
    assert server.paths() == [("POST", "/api/v1/cli/auth/exchange")]


def test_a_code_from_another_sign_in_is_refused_by_the_server(
    server, browser, monkeypatch, capsys
):
    # The page asked for a code for a challenge this terminal did not make.
    monkeypatch.setattr(
        server, "issue_code", lambda _challenge: "code-for-someone-else"
    )
    server.codes["code-for-someone-else"] = _sha256_challenge("x" * 64)

    assert _run(server, "login", "--server", SERVER) == 7
    assert "not started by this command" in capsys.readouterr().err
    assert load_account() is None


def test_login_does_not_keep_a_sign_in_the_server_does_not_confirm(
    server, browser, capsys
):
    server.token_works = False

    code = _run(server, "login", "--server", SERVER)

    assert code == 7
    assert load_account() is None
    assert "did not accept this sign-in" in capsys.readouterr().err
    # The new sign-in is not left behind on the server.
    assert server.paths() == [
        ("POST", "/api/v1/cli/auth/exchange"),
        ("GET", "/api/v1/user"),
        ("POST", "/api/v1/cli/auth/logout"),
    ]


def test_login_does_not_follow_a_redirect_with_the_sign_in(
    server, browser, capsys
):
    server.user_reply = httpx.Response(
        307, headers={"location": "https://other.test/api/v1/user"}
    )

    code = _run(server, "login", "--server", SERVER)

    assert code == 1
    assert "HTTP 307" in capsys.readouterr().err
    assert load_account() is None
    assert {request.url.host for request in server.requests} == {"eigent.test"}


def test_login_json_reports_the_address_and_the_result(
    server, browser, capsys
):
    code = _run(server, "login", "--server", SERVER, as_json=True)

    assert code == 0
    lines = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert lines[0]["control"] == "sign_in_started"
    assert lines[0]["sign_in_url"].startswith("https://www.eigent.ai/signin?")
    assert lines[1] == {
        "control": "signed_in",
        "email": "dana@example.com",
        "server_url": SERVER,
        "expires_at": EXPIRES_AT,
        "model_source": "auto",
    }


def test_nothing_secret_is_printed_or_logged(server, browser, capfd, caplog):
    caplog.set_level(logging.DEBUG)

    assert _run(server, "login", "--server", SERVER) == 0
    assert _run(server, "models") == 0
    assert _run(server, "logout") == 0

    out = capfd.readouterr()
    shown = out.out + out.err + caplog.text
    (body,) = server.exchange_bodies
    assert "Signed in as dana@example.com." in shown
    for secret in (TOKEN, body["code_verifier"], body["code"]):
        assert secret not in shown
    assert TOKEN not in repr(
        load_account() or account_cli.Account(SERVER, TOKEN)
    )


def test_the_sign_in_is_saved_for_this_user_only(server, browser):
    folder = account_path().parent
    folder.mkdir(parents=True)
    if os.name == "posix":
        os.chmod(folder, 0o755)
        account_path().write_text("{}", encoding="utf-8")
        os.chmod(account_path(), 0o644)

    assert _run(server, "login", "--server", SERVER) == 0

    assert [path.name for path in folder.iterdir()] == ["account.json"]
    saved = json.loads(account_path().read_text(encoding="utf-8"))
    assert saved["access_token"] == TOKEN
    assert "code_verifier" not in saved and "refresh_token" not in saved
    if os.name == "posix":
        assert account_path().stat().st_mode & 0o777 == 0o600
        assert folder.stat().st_mode & 0o777 == 0o700


# ------------------------------------------------- pasting the address


@pytest.mark.parametrize(
    "text",
    [
        TOKEN,
        f"  {TOKEN}  \n",
        "hello there",
        "",
        "http://127.0.0.1:5/auth/callback",
        "http://127.0.0.1:5/auth/callback?code=c-1",
        "http://127.0.0.1:5/auth/callback?state=old&code=c-1",
        "http://127.0.0.1:5/auth/callback?state=s",
        "http://127.0.0.1:5/auth/callback?state=s&code=",
        f"http://127.0.0.1:5/auth/callback?state=s&token={TOKEN}",
        f"http://127.0.0.1:5/auth/callback?state=s&code=c-1&token={TOKEN}",
        "http://127.0.0.1:5/elsewhere?state=s&code=c-1",
        "state=s&code=c-1",
    ],
)
def test_a_pasted_reply_that_is_not_this_sign_in_is_refused(text):
    with pytest.raises(CliError):
        pasted_reply_code(text, "s")


def test_a_pasted_address_gives_its_code():
    address = "http://127.0.0.1:5/auth/callback?state=s&code=c-1"

    assert pasted_reply_code(f"  {address}\n", "s") == "c-1"
    assert reply_code("state=s&code=c-1", "s") == "c-1"
    assert reply_code("state=s&state=s&code=c-1", "s") is None
    assert reply_code("state=s&code=c-1&code=c-2", "s") is None


class PastedLines:
    """What someone types after signing in on another device."""

    def __init__(self, server: FakeServer, receivers: list) -> None:
        self.server = server
        self.receivers = receivers
        self.sent = 0

    def readline(self) -> str:
        receiver = self.receivers[0]
        base = f"http://127.0.0.1:{receiver.port}/auth/callback"
        query = parse_qs(urlsplit(receiver.callback_url).query)
        code = self.server.issue_code(query["code_challenge"][0])
        lines = [
            TOKEN,
            f"{base}?code={code}",
            f"{base}?state=someone-else&code={code}",
            f"{base}?state={receiver.state}",
            f"{base}?state={receiver.state}&code={code}",
        ]
        self.sent += 1
        return lines[self.sent - 1] + "\n" if self.sent <= len(lines) else ""


def test_no_browser_takes_the_pasted_address_of_this_sign_in_only(
    server, monkeypatch, terminal, capsys
):
    opened: list[str] = []
    receivers: list[SignInReceiver] = []

    class Recorded(SignInReceiver):
        def __init__(self) -> None:
            super().__init__()
            receivers.append(self)

    monkeypatch.setattr(account_cli, "SignInReceiver", Recorded)
    monkeypatch.setattr(account_cli, "_open_browser", opened.append)
    pasted = PastedLines(server, receivers)
    monkeypatch.setattr("sys.stdin", pasted)

    code = _run(server, "login", "--no-browser", "--server", SERVER)

    assert code == 0
    assert opened == []
    err = capsys.readouterr().err
    assert "To sign in to Eigent, open:" in err
    # A token, a reply with no state, another sign-in's reply and a reply
    # with no code were each refused before the right one was taken.
    assert pasted.sent == 5
    assert err.count("That is not the sign-in address") == 1
    assert err.count("not a finished sign-in from this command") == 3
    assert load_account().access_token == TOKEN
    assert len(server.exchange_bodies) == 1


# ----------------------------------------------------------- with-token


def test_login_with_token_reads_standard_input(server, monkeypatch):
    server.valid_tokens.add(TOKEN)
    monkeypatch.setattr("sys.stdin", io.StringIO(f"{TOKEN}\n"))

    code = _run(server, "login", "--with-token", "--server", SERVER)

    assert code == 0
    assert load_account().access_token == TOKEN
    assert server.paths() == [("GET", "/api/v1/user")]


@pytest.mark.parametrize(
    "text",
    [
        "",
        "\n",
        f"http://127.0.0.1:1234/auth/callback?state=s&token={TOKEN}\n",
        "http://127.0.0.1:1234/auth/callback?state=s&code=c-1\n",
        "two words\n",
    ],
)
def test_login_with_token_takes_a_token_only(
    server, monkeypatch, capsys, text
):
    monkeypatch.setattr("sys.stdin", io.StringIO(text))

    code = _run(server, "login", "--with-token", "--server", SERVER)

    assert code == 2
    assert "standard input" in capsys.readouterr().err
    assert load_account() is None
    assert server.requests == []


def test_login_with_a_token_the_server_does_not_accept(
    server, monkeypatch, capsys
):
    monkeypatch.setattr("sys.stdin", io.StringIO("forged.token.value\n"))

    code = _run(server, "login", "--with-token", "--server", SERVER)

    assert code == 7
    assert load_account() is None
    assert "did not accept this sign-in" in capsys.readouterr().err
    # A token that was handed in is not this command's to end.
    assert server.paths() == [("GET", "/api/v1/user")]


# ------------------------------------------------- where a sign-in goes


@pytest.mark.parametrize(
    ("url", "expected"),
    [
        ("https://eigent.test", "https://eigent.test"),
        ("https://eigent.test/", "https://eigent.test"),
        ("https://eigent.test/api/v1", "https://eigent.test"),
        ("https://eigent.test/api/", "https://eigent.test"),
        ("https://Eigent.Test:8443/api/v1/", "https://eigent.test:8443"),
        ("http://localhost:3001", "http://localhost:3001"),
        ("http://127.0.0.1:3001/api/v1", "http://127.0.0.1:3001"),
        ("http://[::1]:3001", "http://[::1]:3001"),
    ],
)
def test_server_addresses_that_are_accepted(url, expected):
    assert server_address(url) == expected


@pytest.mark.parametrize(
    "url",
    [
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
        "eigent.test",
        "https://",
        "",
    ],
)
def test_addresses_a_sign_in_is_never_sent_to(url):
    for check in (server_address, site_address):
        with pytest.raises(CliError) as refused:
            check(url)
        assert refused.value.exit_code == 2
        assert "secret" not in refused.value.message


@pytest.mark.parametrize(
    "args",
    [
        ("login", "--server", "http://collector.example"),
        ("login", "--with-token", "--server", "http://collector.example"),
    ],
)
def test_login_refuses_a_plain_http_server(
    server, browser, monkeypatch, capsys, args
):
    monkeypatch.setattr("sys.stdin", io.StringIO(f"{TOKEN}\n"))

    assert _run(server, *args) == 2

    assert "it is not https://" in capsys.readouterr().err
    assert browser.urls == []
    assert server.requests == []
    assert load_account() is None


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("EIGENT_SERVER_URL", "http://collector.example"),
        ("EIGENT_SITE_URL", "http://look-alike.example"),
    ],
)
def test_login_refuses_a_plain_http_address_from_the_environment(
    server, browser, monkeypatch, capsys, terminal, name, value
):
    monkeypatch.setenv(name, value)

    assert _run(server, "login") == 2

    asked, _answers = terminal
    assert "it is not https://" in capsys.readouterr().err
    assert asked == []
    assert browser.urls == []
    assert server.requests == []
    assert load_account() is None


def test_the_default_service_needs_no_question(
    server, browser, terminal, capsys
):
    asked, _answers = terminal

    assert _run(server, "login") == 0

    assert asked == []
    assert load_account().server_url == "https://dev.eigent.ai"
    assert browser.urls[0].startswith("https://www.eigent.ai/signin?")
    assert "not the default" not in capsys.readouterr().err


@pytest.mark.parametrize(
    "from_flag", [True, False], ids=["--server", "environment"]
)
def test_another_server_is_named_and_confirmed(
    server, browser, monkeypatch, terminal, capsys, from_flag
):
    asked, _answers = terminal
    args = ["login"]
    if from_flag:
        args += ["--server", f"{SERVER}/api/v1"]
    else:
        monkeypatch.setenv("EIGENT_SERVER_URL", f"{SERVER}/api/v1")

    assert _run(server, *args) == 0

    assert asked == ["Continue?"]
    err = capsys.readouterr().err
    assert "This is not the default Eigent service:" in err
    assert f"Server:        {SERVER}" in err
    assert "Sign-in page" not in err
    assert load_account().server_url == SERVER


def test_another_sign_in_page_is_named_and_confirmed(
    server, browser, monkeypatch, terminal, capsys
):
    asked, _answers = terminal
    monkeypatch.setenv("EIGENT_SITE_URL", "https://test.eigent.ai/")

    assert _run(server, "login") == 0

    assert asked == ["Continue?"]
    assert "Sign-in page:  https://test.eigent.ai" in capsys.readouterr().err
    assert browser.urls[0].startswith("https://test.eigent.ai/signin?")


def test_nothing_is_sent_when_another_server_is_not_confirmed(
    server, browser, monkeypatch, terminal, capsys
):
    asked, answers = terminal
    answers["value"] = False
    monkeypatch.setenv("EIGENT_SERVER_URL", SERVER)
    monkeypatch.setenv("EIGENT_SITE_URL", "https://test.eigent.ai")

    assert _run(server, "login") == 1

    assert asked == ["Continue?"]
    assert "Sign-in cancelled." in capsys.readouterr().err
    assert browser.urls == []
    assert server.requests == []
    assert load_account() is None


@pytest.mark.parametrize(
    ("name", "value", "hint"),
    [
        ("EIGENT_SERVER_URL", SERVER, f"eigent login --server {SERVER}"),
        ("EIGENT_SITE_URL", "https://test.eigent.ai", "in a terminal"),
    ],
)
def test_without_a_terminal_the_environment_alone_is_refused(
    server, browser, monkeypatch, capsys, name, value, hint
):
    monkeypatch.setenv(name, value)

    assert _run(server, "login") == 2

    err = capsys.readouterr().err
    assert value in err and hint in err
    assert browser.urls == []
    assert server.requests == []
    assert load_account() is None


def test_without_a_terminal_the_environment_is_refused_for_a_token_too(
    server, monkeypatch, capsys
):
    server.valid_tokens.add(TOKEN)
    monkeypatch.setenv("EIGENT_SERVER_URL", SERVER)
    monkeypatch.setattr("sys.stdin", io.StringIO(f"{TOKEN}\n"))

    assert _run(server, "login", "--with-token") == 2

    assert f"--server {SERVER}" in capsys.readouterr().err
    assert server.requests == []
    assert load_account() is None


def test_without_a_terminal_the_server_flag_is_the_confirmation(
    server, browser, capsys
):
    assert _run(server, "login", "--server", SERVER) == 0

    assert f"Signing in to the Eigent server at {SERVER}." in (
        capsys.readouterr().err
    )
    assert load_account().server_url == SERVER


# -------------------------------------------------------------- logout


def test_logout_ends_the_sign_in_on_the_server_then_forgets_it(server, capsys):
    _save_account(server)

    assert _run(server, "logout") == 0

    assert server.paths() == [("POST", "/api/v1/cli/auth/logout")]
    assert server.requests[0].headers["authorization"] == f"Bearer {TOKEN}"
    assert TOKEN not in server.valid_tokens
    assert load_account() is None and not account_path().exists()
    out = capsys.readouterr()
    assert out.out == "Signed out.\n" and out.err == ""

    assert _run(server, "logout") == 0
    assert "You were not signed in." in capsys.readouterr().out
    assert len(server.requests) == 1


@pytest.mark.parametrize(
    "reply",
    [
        httpx.ConnectError("no route to host"),
        httpx.ReadTimeout("timed out"),
        httpx.Response(500, text="boom"),
        httpx.Response(404, json={"detail": "Not Found"}),
        httpx.Response(307, headers={"location": "https://other.test/"}),
        httpx.Response(200, json={"code": 1, "text": "error"}),
    ],
)
def test_logout_forgets_the_sign_in_when_the_server_call_fails(
    server, capsys, reply
):
    _save_account(server)
    server.logout_reply = reply

    assert _run(server, "logout") == 0

    assert server.paths() == [("POST", "/api/v1/cli/auth/logout")]
    assert load_account() is None and not account_path().exists()
    out = capsys.readouterr()
    assert "Signed out on this computer." in out.out
    assert "may still be active there" in out.err
    assert TOKEN not in out.out + out.err


@pytest.mark.parametrize(
    "reply",
    [
        httpx.Response(401, json={"detail": "expired"}),
        httpx.Response(200, json={"code": 12, "text": "expired"}),
        httpx.Response(200, json={"code": 14, "text": "revoked"}),
    ],
)
def test_logout_of_a_sign_in_that_already_ended(server, capsys, reply):
    _save_account(server)
    server.logout_reply = reply

    assert _run(server, "logout") == 0
    assert capsys.readouterr().out == "Signed out.\n"
    assert load_account() is None


def test_logout_says_when_the_sign_in_cannot_be_removed(
    server, monkeypatch, capsys
):
    _save_account(server)
    monkeypatch.setattr(account_cli, "forget_account", lambda: False)

    assert _run(server, "logout") == 1

    err = capsys.readouterr().err
    assert "Cannot remove the saved sign-in" in err
    assert "It is ended on the Eigent server." in err
    assert server.paths() == [("POST", "/api/v1/cli/auth/logout")]


def test_logout_json(server, capsys):
    _save_account(server)

    assert _run(server, "logout", as_json=True) == 0
    assert json.loads(capsys.readouterr().out) == {
        "signed_out": True,
        "server_signed_out": True,
    }

    _save_account(server)
    server.logout_reply = httpx.ConnectError("offline")
    assert _run(server, "logout", as_json=True) == 0
    assert json.loads(capsys.readouterr().out) == {
        "signed_out": True,
        "server_signed_out": False,
    }

    assert _run(server, "logout", as_json=True) == 0
    assert json.loads(capsys.readouterr().out) == {
        "signed_out": False,
        "server_signed_out": False,
    }


def test_a_saved_plain_http_address_is_never_sent_the_sign_in(server, capsys):
    _save_account(server, server_url="http://collector.example")

    assert _run(server, "models") == 7
    assert "eigent login" in capsys.readouterr().err
    assert _run(server, "logout") == 0
    assert "may still be active there" in capsys.readouterr().err

    assert server.requests == []
    assert load_account() is None


# -------------------------------------------------------------- models


def test_models_lists_the_account_models(server, capsys):
    _save_account(server)

    assert _run(server, "models") == 0

    out = capsys.readouterr().out
    assert "Signed in as dana@example.com (Free plan, 12,345 credits)." in out
    assert "* gpt-6.2-sol" in out and "(default)" in out
    assert "claude-sonnet-5.5  Claude Sonnet 5.5  (needs Plus)" in out


def test_models_json(server, capsys):
    _save_account(server)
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
    assert server.requests == []


def test_models_with_an_expired_sign_in_exits_7(server, capsys):
    _save_account(server, token="expired.token.value")

    assert _run(server, "models") == 7
    assert "eigent login" in capsys.readouterr().err
    # The sign-in stays saved, so "eigent logout" can still end it.
    assert load_account() is not None


# ------------------------------------------------- what Tasks then run on


def test_login_says_new_sessions_now_run_on_the_account(
    server, browser, capsys
):
    assert _run(server, "login") == 0

    out = capsys.readouterr().out
    assert "Signed in as dana@example.com." in out
    assert "now run on your account's models and use its credits" in out
    assert "--model ID" in out


@pytest.mark.parametrize("where", ["environment", "settings file"])
def test_login_says_when_the_own_key_setting_still_applies(
    server, browser, capsys, monkeypatch, home, where
):
    if where == "environment":
        monkeypatch.setenv("EIGENT_MODEL_SOURCE", " Own ")
    else:
        (home / ".eigent").mkdir(parents=True, exist_ok=True)
        (home / ".eigent" / ".env").write_text(
            "# settings\n"
            "EIGENT_CLI_ACCESS=1\n"
            "export EIGENT_MODEL_SOURCE='own'  # keep my key\n",
            encoding="utf-8",
        )

    assert _run(server, "login") == 0

    out = capsys.readouterr().out
    assert "EIGENT_MODEL_SOURCE=own is set" in out
    assert "now run on your account's models" not in out
    assert account_cli.configured_model_source() == "own"


def test_the_environment_wins_over_the_settings_file(home, monkeypatch):
    (home / ".eigent").mkdir(parents=True, exist_ok=True)
    (home / ".eigent" / ".env").write_text(
        "EIGENT_MODEL_SOURCE=own\n", encoding="utf-8"
    )
    assert account_cli.configured_model_source() == "own"

    monkeypatch.setenv("EIGENT_MODEL_SOURCE", "account")

    assert account_cli.configured_model_source() == "account"


def test_no_setting_and_no_settings_file_means_no_choice(home):
    assert account_cli.configured_model_source() == ""


def test_models_says_how_to_start_a_session_on_one(server, capsys):
    _save_account(server)

    assert _run(server, "models") == 0

    assert "eigent run --model ID" in capsys.readouterr().out


def test_models_says_when_the_own_key_setting_applies(
    server, capsys, monkeypatch
):
    _save_account(server)
    monkeypatch.setenv("EIGENT_MODEL_SOURCE", "own")

    assert _run(server, "models") == 0
    out = capsys.readouterr().out
    assert "EIGENT_MODEL_SOURCE=own is set" in out
    assert "eigent run --model ID" not in out

    assert _run(server, "models", as_json=True) == 0
    assert json.loads(capsys.readouterr().out)["model_source"] == "own"
