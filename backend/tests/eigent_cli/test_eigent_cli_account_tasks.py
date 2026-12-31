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
"""When the command line sends the Eigent sign-in with a Task, and where to.

Nothing here leaves this computer: Eigent is a fake and the home folder is a
temporary one.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

import httpx
import pytest

from app.dispatch import account as brain_account
from eigent_cli import account as account_cli, brain as background, main
from eigent_cli.client import (
    ACCOUNT_TOKEN_HEADER,
    BrainClient,
    CliError,
    Connection,
)
from eigent_cli.discovery import CHALLENGE_HEADER, PROOF_HEADER, instance_proof
from eigent_cli.main import Context, run

SERVER = "https://eigent.test"
SIGN_IN = "sign-in.of-this.test-account"
CLI_TOKEN = "t" * 43
ACCESS_TOKEN = "access-token-of-the-other-eigent"
URL = "https://eigent.example"


class FakeEigent:
    """An Eigent, on this computer or at an address."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []
        self.account_server: str | None = SERVER
        # Sessions that run on an account need the sign-in.
        self.needs_sign_in = False
        self.refusal: tuple[int, str, str] | None = None

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        path = request.url.path
        if path == "/health":
            assert ACCOUNT_TOKEN_HEADER not in request.headers
            headers = {}
            if CHALLENGE_HEADER in request.headers:
                headers[PROOF_HEADER] = instance_proof(
                    CLI_TOKEN,
                    request.headers[CHALLENGE_HEADER],
                    os.getpid(),
                    request.url.port,
                )
            body: dict[str, Any] = {
                "status": "ok",
                "service": "eigent",
                "version": "1.2.3",
                "protocol_version": 1,
            }
            if self.account_server:
                body["account_server"] = self.account_server
            return httpx.Response(200, headers=headers, json=body)
        if request.method == "POST" and path.startswith("/v1/tasks"):
            if self.refusal is not None:
                status, code, message = self.refusal
                return self._refuse(status, code, message)
            if self.needs_sign_in and ACCOUNT_TOKEN_HEADER not in (
                request.headers
            ):
                return self._refuse(
                    409,
                    "account_sign_in_required",
                    "This Session uses an Eigent account's models. Sign in "
                    "with: eigent login",
                )
            return httpx.Response(
                202,
                json={
                    "task_id": "run-1",
                    "project_id": "cli-1",
                    "status": "started",
                },
            )
        if path == "/runs/run-1":
            return httpx.Response(200, json={"attempts": [{}]})
        if path == "/runs/run-1/events":
            return httpx.Response(200, json={"next_sequence": 3})
        return httpx.Response(404, json={"detail": f"no route {path}"})

    @staticmethod
    def _refuse(status: int, code: str, message: str) -> httpx.Response:
        return httpx.Response(
            status, json={"detail": {"code": code, "message": message}}
        )

    @property
    def starts(self) -> list[httpx.Request]:
        return [r for r in self.requests if r.method == "POST"]

    def sign_ins(self) -> list[str | None]:
        """What each request that starts a Task carried."""

        return [r.headers.get(ACCOUNT_TOKEN_HEADER) for r in self.starts]

    def bodies(self) -> list[dict[str, Any]]:
        return [json.loads(r.content) for r in self.starts]


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path / "home")
    for name in (
        "EIGENT_MODEL_SOURCE",
        "EIGENT_BRAIN_URL",
        "EIGENT_CLI_TOKEN",
        "EIGENT_AGENT_PROCESS",
    ):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("EIGENT_BRAIN_ACCESS_TOKEN", ACCESS_TOKEN)
    monkeypatch.setattr(main.time, "sleep", lambda _seconds: None)
    monkeypatch.setattr(main, "_warned_unencrypted", False)
    return tmp_path / "home"


@pytest.fixture
def eigent(monkeypatch) -> FakeEigent:
    fake = FakeEigent()
    monkeypatch.setattr(
        httpx.HTTPTransport,
        "handle_request",
        lambda _transport, request: fake.handler(request),
    )
    return fake


@pytest.fixture
def signed_in(home) -> None:
    account_cli.Account(
        server_url=SERVER, access_token=SIGN_IN, email="dana@example.com"
    ).save()


def _local(eigent: FakeEigent, *args: str) -> int:
    """Run a command against the Eigent on this computer."""

    ctx = Context(url=None, as_json=False)
    ctx.client_factory = lambda: BrainClient(
        Connection(
            base_url="http://127.0.0.1:5001", token=CLI_TOKEN, pid=os.getpid()
        ),
        transport=httpx.MockTransport(eigent.handler),
    )
    return run(list(args), obj=ctx)


def _new(folder: Path, *options: str) -> list[str]:
    return ["run", "hello", "--space", str(folder), "--detach", *options]


# ------------------------------------------------------- this computer


def test_a_new_session_goes_with_the_sign_in(eigent, signed_in, tmp_path):
    assert _local(eigent, *_new(tmp_path)) == 0

    assert eigent.sign_ins() == [SIGN_IN]
    assert eigent.bodies()[0]["model_source"] == "account"
    # Only the request that starts the Task carries it, in its own header.
    for request in eigent.requests:
        assert "authorization" not in request.headers
        assert SIGN_IN not in request.content.decode()
        if request.method != "POST":
            assert ACCOUNT_TOKEN_HEADER not in request.headers


def test_signed_out_a_new_session_is_on_the_own_model(eigent, tmp_path):
    assert _local(eigent, *_new(tmp_path)) == 0

    assert eigent.sign_ins() == [None]
    assert eigent.bodies()[0]["model_source"] == "own"


@pytest.mark.parametrize("how", ["option", "setting"])
def test_the_own_model_is_used_when_asked_for(
    eigent, signed_in, tmp_path, monkeypatch, how
):
    options = []
    if how == "option":
        options = ["--model-source", "own"]
    else:
        monkeypatch.setenv("EIGENT_MODEL_SOURCE", "own")

    assert _local(eigent, *_new(tmp_path, *options)) == 0

    assert eigent.sign_ins() == [None]
    assert eigent.bodies()[0]["model_source"] == "own"


def test_the_option_wins_over_the_setting(
    eigent, signed_in, tmp_path, monkeypatch
):
    monkeypatch.setenv("EIGENT_MODEL_SOURCE", "own")

    assert _local(eigent, *_new(tmp_path, "--model-source", "account")) == 0
    assert eigent.sign_ins() == [SIGN_IN]


def test_the_account_without_a_sign_in_starts_nothing(
    eigent, tmp_path, capsys
):
    assert _local(eigent, *_new(tmp_path, "--model-source", "account")) == 7

    assert "eigent login" in capsys.readouterr().err
    assert eigent.requests == []


def test_an_unusable_setting_is_named(
    eigent, signed_in, tmp_path, monkeypatch, capsys
):
    monkeypatch.setenv("EIGENT_MODEL_SOURCE", "acount")

    assert _local(eigent, *_new(tmp_path)) == 2
    assert "EIGENT_MODEL_SOURCE" in capsys.readouterr().err
    assert eigent.requests == []


@pytest.mark.parametrize(
    ("offered", "words"),
    [
        (None, "cannot run Tasks on your Eigent account"),
        ("https://other.test", "eigent brain stop"),
    ],
    ids=["an older Eigent", "another server"],
)
def test_the_sign_in_stays_here_when_that_eigent_cannot_use_it(
    eigent, signed_in, tmp_path, capsys, offered, words
):
    eigent.account_server = offered

    assert _local(eigent, *_new(tmp_path)) == 7

    err = capsys.readouterr().err
    assert words in err and SIGN_IN not in err
    # Nor does the Session quietly start on another model.
    assert eigent.starts == []


@pytest.mark.parametrize(
    "command",
    [["send", "cli-1", "more"], ["resume", "run-1", "--detach"]],
    ids=["send", "resume"],
)
def test_an_existing_session_gets_the_sign_in_only_when_it_needs_it(
    eigent, signed_in, command
):
    assert _local(eigent, *command) == 0
    assert eigent.sign_ins() == [None]

    eigent.requests.clear()
    eigent.needs_sign_in = True
    assert _local(eigent, *command) == 0

    assert eigent.sign_ins() == [None, SIGN_IN]
    first, second = eigent.bodies()
    # The same request again, so one Task at most.
    assert first == second and first["request_id"]
    assert "model_source" not in first


def test_an_existing_account_session_says_when_nobody_is_signed_in(
    eigent, capsys
):
    eigent.needs_sign_in = True

    assert _local(eigent, "send", "cli-1", "more") == 7

    assert "eigent login" in capsys.readouterr().err
    assert eigent.sign_ins() == [None]


def test_a_session_keeps_its_model_source(eigent, signed_in, capsys):
    code = _local(
        eigent, "run", "more", "--session", "cli-1", "--model-source", "own"
    )

    assert code == 2
    assert "only applies to a new Session" in capsys.readouterr().err
    assert eigent.requests == []


# ----------------------------------------------------- another computer


def test_an_eigent_by_address_gets_no_sign_in_unless_asked(
    eigent, signed_in, capsys
):
    assert run(["--url", URL, *_new(Path("/srv/work"))]) == 0

    assert eigent.sign_ins() == [None]
    assert eigent.bodies()[0]["model_source"] == "own"


def test_an_eigent_by_address_gets_the_sign_in_when_asked(eigent, signed_in):
    options = _new(Path("/srv/work"), "--model-source", "account")

    assert run(["--url", URL, *options]) == 0

    assert eigent.sign_ins() == [SIGN_IN]
    assert all(r.url.host == "eigent.example" for r in eigent.requests)


@pytest.mark.parametrize("existing", [False, True])
def test_the_sign_in_never_crosses_a_network_unencrypted(
    eigent, signed_in, capsys, existing
):
    eigent.needs_sign_in = True
    command = (
        ["send", "cli-1", "more"]
        if existing
        else _new(Path("/srv/work"), "--model-source", "account")
    )

    assert run(["--url", "http://192.168.1.20:5001", *command]) == 7

    assert "Your Eigent sign-in was not sent" in capsys.readouterr().err
    assert SIGN_IN not in eigent.sign_ins()


def test_a_tunnel_on_this_computer_is_fine(eigent, signed_in):
    options = _new(Path("/srv/work"), "--model-source", "account")

    assert run(["--url", "http://127.0.0.1:9000", *options]) == 0
    assert eigent.sign_ins() == [SIGN_IN]


def test_another_server_by_address_says_where_to_sign_in(
    eigent, signed_in, capsys
):
    eigent.account_server = "https://other.test"
    options = _new(Path("/srv/work"), "--model-source", "account")

    assert run(["--url", URL, *options]) == 7

    err = capsys.readouterr().err
    assert "eigent login --server https://other.test" in err
    assert eigent.starts == []


# ------------------------------------------------- with no model set up


@pytest.mark.parametrize(
    ("save", "url", "options", "words"),
    [
        (False, None, [], "eigent login"),
        (False, URL, [], "--model-source account"),
        (True, URL, [], "Your sign-in is then sent to that Eigent"),
        (True, None, ["--model-source", "own"], None),
    ],
)
def test_no_model_says_what_else_can_be_used(
    eigent, home, tmp_path, capsys, save, url, options, words
):
    if save:
        account_cli.Account(server_url=SERVER, access_token=SIGN_IN).save()
    eigent.refusal = (409, "model_not_configured", "No model is configured.")
    command = _new(tmp_path, *options)

    code = run(["--url", url, *command]) if url else _local(eigent, *command)

    assert code == 1
    err = capsys.readouterr().err
    assert "No model is configured." in err
    if words:
        assert words in err
    else:
        assert "account" not in err


# ------------------------------------------------- starting one here


def test_a_background_eigent_takes_the_sign_in_of_this_computer(
    signed_in, monkeypatch, tmp_path
):
    started: list[dict[str, Any]] = []
    monkeypatch.setenv("EIGENT_SERVER_URL", "https://stale.test")
    monkeypatch.setattr(background, "find_running", lambda *_a, **_k: None)
    monkeypatch.setattr(background, "pick_port", lambda port=None: 5151)

    def popen(_argv, **options):
        started.append(options["env"])
        raise CliError("enough")

    monkeypatch.setattr(background.subprocess, "Popen", popen)

    assert run(_new(tmp_path)) == 1

    assert started[0]["EIGENT_SERVER_URL"] == SERVER
    assert SIGN_IN not in json.dumps(started[0])


def test_the_two_sides_agree():
    assert brain_account.ACCOUNT_TOKEN_HEADER == ACCOUNT_TOKEN_HEADER
    assert brain_account.DEFAULT_SERVER_URL == account_cli.DEFAULT_SERVER_URL
