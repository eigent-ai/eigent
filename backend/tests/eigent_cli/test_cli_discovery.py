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
"""CLI discovery and verification before sending protected requests."""

import json
import os
from pathlib import Path

import httpx
import pytest

from eigent_cli import brain
from eigent_cli.client import (
    CLI_TOKEN_HEADER,
    BrainClient,
    CliError,
    Connection,
    resolve_connection,
)
from eigent_cli.discovery import CHALLENGE_HEADER, PROOF_HEADER, instance_proof
from eigent_cli.main import run

TOKEN = "t" * 43
URL = "http://127.0.0.1:5007"


@pytest.fixture
def published(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.delenv("EIGENT_BRAIN_URL", raising=False)
    monkeypatch.delenv("EIGENT_CLI_TOKEN", raising=False)
    monkeypatch.delenv("EIGENT_BRAIN_ACCESS_TOKEN", raising=False)
    folder = tmp_path / ".eigent" / "cli"
    folder.mkdir(parents=True)
    (folder / "token").write_text(TOKEN)
    info = folder / "brain.json"
    info.write_text(
        json.dumps({"host": "127.0.0.1", "port": 5007, "pid": os.getpid()})
    )
    return info


@pytest.mark.parametrize(
    "url",
    [
        "https://example.org",
        "http://127.0.0.1:5008",
        "http://127.0.0.1:5007@example.org",
        URL + "/path",
        URL + "?port=5008",
    ],
)
def test_another_address_never_gets_the_cli_token(published, monkeypatch, url):
    # Any address but the published one is another Eigent. It is opened with
    # its own access token, and the CLI token of this computer is not read.
    monkeypatch.setattr(
        "eigent_cli.client._read_token_file", lambda: pytest.fail("read token")
    )
    with pytest.raises(CliError, match="access token|not a usable address"):
        resolve_connection(url)

    monkeypatch.setenv("EIGENT_BRAIN_URL", url)
    monkeypatch.setattr(
        brain, "start_background", lambda *args: pytest.fail("start")
    )
    # "brain start" only manages the Eigent on this computer.
    assert run(["brain", "start"]) == 2


def test_token_environment_can_only_pin_the_published_credential(
    published, monkeypatch
):
    monkeypatch.setenv("EIGENT_CLI_TOKEN", TOKEN)
    assert resolve_connection().token == TOKEN
    monkeypatch.setenv("EIGENT_CLI_TOKEN", "stale")
    with pytest.raises(CliError, match="does not match"):
        resolve_connection()
    published.with_name("token").unlink()
    with pytest.raises(CliError, match="No CLI token"):
        resolve_connection()


def test_address_cannot_replace_missing_metadata(published, monkeypatch):
    # With nothing published, the address is not the Eigent this computer
    # vouches for, so the CLI token stays unread and an access token is needed.
    published.unlink()
    monkeypatch.setattr(
        "eigent_cli.client._read_token_file", lambda: pytest.fail("read token")
    )
    with pytest.raises(CliError, match="needs its access token"):
        brain.find_running(URL)


@pytest.mark.parametrize("missing", [True, False])
def test_pinned_token_cannot_start_another_instance(
    published, monkeypatch, missing
):
    if missing:
        published.unlink()
    monkeypatch.setenv("EIGENT_CLI_TOKEN", TOKEN)
    monkeypatch.setattr(brain, "is_reachable", lambda *_: False)
    monkeypatch.setattr(
        brain,
        "start_background",
        lambda *args: pytest.fail("unexpected start"),
    )
    assert run(["brain", "start"]) == 7


@pytest.mark.parametrize(
    "override",
    [
        {"pid": None},
        {"pid": True},
        {"pid": 2**64},
        {"port": 65536},
        {"port": False},
        {"host": "example.org"},
        {"host": "127.0.0.1/other"},
    ],
)
def test_reject_invalid_metadata(published, override):
    info = json.loads(published.read_text())
    published.write_text(json.dumps({**info, **override}))
    with pytest.raises(CliError):
        resolve_connection()


@pytest.mark.parametrize(
    "failure",
    ["missing", "other_port", "other_pid", "other_token", "redirect"],
)
def test_only_challenge_sent_to_unverified_listener(published, failure):
    connection = resolve_connection()
    requests = []

    def listener(request):
        requests.append(request)
        nonce = request.headers[CHALLENGE_HEADER]
        proof = instance_proof(
            "other" if failure == "other_token" else TOKEN,
            nonce,
            connection.pid + (failure == "other_pid"),
            5007 + (failure == "other_port"),
        )
        return httpx.Response(
            302 if failure == "redirect" else 200,
            headers={
                PROOF_HEADER: "" if failure == "missing" else proof,
                "Location": "https://example.org/",
            },
        )

    with BrainClient(
        connection, transport=httpx.MockTransport(listener)
    ) as client:
        with pytest.raises(CliError, match="Cannot verify"):
            client.post("/v1/tasks", json={"prompt": "Hello"})
    assert len(requests) == 1
    assert requests[0].method == "GET"
    assert requests[0].url == URL + "/health"
    assert not requests[0].content
    assert TOKEN not in str(requests[0].headers)


def test_proof_is_fresh_for_every_stream_and_request(published):
    connection = resolve_connection()
    proof = None
    sent = []

    def listener(request):
        nonlocal proof
        if CHALLENGE_HEADER in request.headers:
            assert CLI_TOKEN_HEADER not in request.headers
            if proof is None:
                proof = instance_proof(
                    TOKEN,
                    request.headers[CHALLENGE_HEADER],
                    connection.pid,
                    5007,
                )
            return httpx.Response(200, headers={PROOF_HEADER: proof})
        assert request.headers[CLI_TOKEN_HEADER] == TOKEN
        sent.append(request.url.path)
        return httpx.Response(200, json=[])

    with BrainClient(
        connection, transport=httpx.MockTransport(listener)
    ) as client:
        assert client.get("/runs") == []
        with pytest.raises(CliError, match="Cannot verify"):
            list(client.stream_events("run-1", 0))
        with pytest.raises(CliError, match="Unexpected Eigent address"):
            client.get("https://example.org/")
    assert sent == ["/runs"]


def test_health_and_api_requests_ignore_proxy_settings(published, monkeypatch):
    monkeypatch.setenv("HTTP_PROXY", "invalid://proxy")
    monkeypatch.setenv("ALL_PROXY", "invalid://proxy")

    def listener(self, request):
        if CHALLENGE_HEADER in request.headers:
            assert CLI_TOKEN_HEADER not in request.headers
            proof = instance_proof(
                TOKEN, request.headers[CHALLENGE_HEADER], os.getpid(), 5007
            )
            return httpx.Response(200, headers={PROOF_HEADER: proof})
        assert request.headers[CLI_TOKEN_HEADER] == TOKEN
        return httpx.Response(200, json=[])

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", listener)
    connection = brain.find_running()
    assert isinstance(connection, Connection)
    with BrainClient(connection) as client:
        assert client.get("/runs") == []
