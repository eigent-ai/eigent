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
"""``eigent channels``: what it sends to the Brain and what it prints."""

from __future__ import annotations

import json
import os

import httpx
import pytest

from eigent_cli.client import BrainClient, Connection
from eigent_cli.discovery import CHALLENGE_HEADER, PROOF_HEADER, instance_proof
from eigent_cli.main import Context, run

TOKEN = "t" * 43


class FakeBrain:
    def __init__(self) -> None:
        self.sent: list[tuple[str, str, dict | None]] = []
        self.item = {
            "channel": "telegram",
            "label": "Telegram",
            "enabled": False,
            "state": "off",
            "problem": None,
            "account": None,
            "credentials": [
                {
                    "name": "token",
                    "label": "Bot token",
                    "secret": True,
                    "is_set": False,
                }
            ],
            "folders": [],
            "chats": [],
        }
        self.after_connect = {"state": "connected", "account": "@my_bot"}
        self.has_model = True

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if CHALLENGE_HEADER in request.headers:
            proof = instance_proof(
                TOKEN,
                request.headers[CHALLENGE_HEADER],
                os.getpid(),
                request.url.port,
            )
            return httpx.Response(200, headers={PROOF_HEADER: proof})
        body = json.loads(request.content) if request.content else None
        path = request.url.path
        if request.method != "GET":
            self.sent.append((request.method, path, body))
        if path == "/channels":
            return httpx.Response(
                200,
                json={
                    "channels": [self.item],
                    "model": {"configured": self.has_model},
                },
            )
        if path.endswith("/pairing-code"):
            return httpx.Response(
                200,
                json={
                    "code": "ABCDE-FGHJK",
                    "link": "https://t.me/my_bot?start=ABCDEFGHJK",
                    "expires_at": 1.0,
                    "seconds_left": 600,
                },
            )
        if request.method == "PUT":
            self.item.update(self.after_connect)
        return httpx.Response(200, json=self.item)


@pytest.fixture
def brain():
    return FakeBrain()


def _run(brain, *args, as_json=False) -> int:
    ctx = Context(url=None, as_json=as_json)
    ctx.client_factory = lambda: BrainClient(
        Connection(
            base_url="http://127.0.0.1:5001", token=TOKEN, pid=os.getpid()
        ),
        transport=httpx.MockTransport(brain),
    )
    return run(["channels", *args], obj=ctx)


def test_connect_sends_the_token_from_a_file_and_prints_a_code(
    brain, tmp_path, capsys
):
    secret = tmp_path / "token"
    secret.write_text("123:abc\n")
    space = tmp_path / "work"
    space.mkdir()

    code = _run(
        brain,
        "connect",
        "telegram",
        "--space",
        str(space),
        "--token-file",
        str(secret),
    )

    assert code == 0
    assert brain.sent[0] == (
        "PUT",
        "/channels/telegram",
        {
            "enabled": True,
            "credentials": {"token": "123:abc"},
            "folders": [str(space.resolve())],
        },
    )
    out = capsys.readouterr().out
    assert "connected as @my_bot" in out and "ABCDE-FGHJK" in out
    assert "10 minutes" in out and "123:abc" not in out


def test_connect_needs_a_folder_and_says_why_it_failed(
    brain, tmp_path, capsys
):
    secret = tmp_path / "token"
    secret.write_text("123:abc")
    connect = ("connect", "telegram", "--token-file", str(secret))

    assert _run(brain, *connect) == 1
    assert "--space" in capsys.readouterr().err and brain.sent == []

    brain.after_connect = {
        "state": "needs_attention",
        "problem": "Telegram does not accept this bot token.",
    }
    assert _run(brain, *connect, "--space", str(tmp_path)) == 1
    shown = capsys.readouterr()
    assert "does not accept this bot token" in shown.out
    assert "not connected" in shown.err
    assert [method for method, _, _ in brain.sent] == ["PUT"]


def test_an_unknown_channel_is_named(brain, tmp_path, capsys):
    assert _run(brain, "connect", "fax", "--space", str(tmp_path)) == 1
    assert "Available: telegram" in capsys.readouterr().err


def test_the_overview_shows_chats_and_a_missing_model(brain, capsys):
    brain.has_model = False
    brain.item["chats"] = [
        {"chat_id": "42", "name": "Sam", "approve_all": False}
    ]
    brain.item["folders"] = [{"path": "/work", "problem": "not_found"}]

    assert _run(brain) == 0
    out = capsys.readouterr().out
    assert "42  Sam  (may allow file writes)" in out
    assert "/work  (cannot be used)" in out and "No model" in out

    assert _run(brain, as_json=True) == 0
    assert json.loads(capsys.readouterr().out)["channels"] == [brain.item]


def test_changes_to_a_chat(brain, tmp_path):
    assert _run(brain, "allow", "telegram", "42", "--every-action") == 0
    assert _run(brain, "allow", "telegram", "42", "--file-writes") == 0
    # A permission is never changed by leaving the choice out.
    assert _run(brain, "allow", "telegram", "42") == 2
    assert _run(brain, "unpair", "telegram", "42") == 0
    assert _run(brain, "spaces", "telegram", "--space", str(tmp_path)) == 0
    assert _run(brain, "disconnect", "telegram") == 0

    chat = "/channels/telegram/chats/42"
    assert brain.sent == [
        ("PATCH", chat, {"approve_all": True}),
        ("PATCH", chat, {"approve_all": False}),
        ("DELETE", chat, None),
        (
            "PUT",
            "/channels/telegram",
            {"folders": [str(tmp_path.resolve())]},
        ),
        ("DELETE", "/channels/telegram", None),
    ]
