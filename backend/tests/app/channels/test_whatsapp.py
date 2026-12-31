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
"""The WhatsApp adapter against a chat relay that runs in this process."""

from __future__ import annotations

import json

import httpx
import pytest

from app.channels import whatsapp
from app.channels.interface import (
    Button,
    ChannelAccess,
    ChannelError,
    ChannelSetupError,
    InboundFile,
    InboundMessage,
    InboundPress,
)
from app.channels.runner import ChannelRunner
from app.channels.whatsapp import WhatsAppAdapter
from app.channels.whatsapp_format import whatsapp_text
from app.run_sync.cloud_sync import CloudSyncConfiguration

BASE = "/api/v1/chat-relay/whatsapp"


class FakeRelay:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str]] = []
        self.requests: list[httpx.Request] = []
        self.updates: list[list[dict]] = []
        self.refuse: httpx.Response | Exception | None = None

    def __call__(self, request: httpx.Request) -> httpx.Response:
        assert request.url.host == "server.test"
        assert request.headers["authorization"] == "Bearer account"
        assert request.headers["x-desktop-instance-id"] == "pc-1"
        path = request.url.path.removeprefix(BASE)
        self.calls.append((request.method, path))
        self.requests.append(request)
        if isinstance(self.refuse, Exception):
            raise self.refuse
        if self.refuse is not None:
            return self.refuse
        if path == "/account":
            return httpx.Response(
                200,
                json={
                    "account_id": "555:1",
                    "name": "+49 30 1234",
                    "link": "https://wa.me/49301234",
                    "pairing_link": "https://wa.me/49301234?text={code}",
                },
            )
        if path == "/updates":
            found = self.updates.pop(0) if self.updates else []
            return httpx.Response(200, json={"updates": found})
        if path == "/messages":
            return httpx.Response(200, json={"message_id": "wamid.1"})
        if path.startswith("/files/"):
            return httpx.Response(200, content=b"bytes")
        return httpx.Response(204)


@pytest.fixture
def relay():
    return FakeRelay()


@pytest.fixture
def adapter(relay, monkeypatch):
    configuration = CloudSyncConfiguration(
        endpoint_url="https://server.test/api/v1/sync/events:ingest",
        authorization="Bearer account",
        desktop_instance_id="pc-1",
    )
    monkeypatch.setattr(
        whatsapp, "current_control_configuration", lambda: configuration
    )
    adapter = WhatsAppAdapter(ChannelAccess())
    adapter._client = httpx.AsyncClient(transport=httpx.MockTransport(relay))
    return adapter


def test_is_offered_only_when_turned_on(monkeypatch):
    monkeypatch.delenv(whatsapp.WHATSAPP_CHANNEL_ENV, raising=False)
    assert not whatsapp.whatsapp_available()
    monkeypatch.setenv(whatsapp.WHATSAPP_CHANNEL_ENV, "1")
    assert whatsapp.whatsapp_available()


@pytest.mark.asyncio
async def test_is_left_out_of_the_list_by_default(monkeypatch, tmp_path):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("USERPROFILE", str(tmp_path))
    monkeypatch.delenv(whatsapp.WHATSAPP_CHANNEL_ENV, raising=False)
    runner = ChannelRunner()
    runner.start()
    assert [item["channel"] for item in runner.list()] == ["telegram"]
    await runner.stop()


@pytest.mark.asyncio
async def test_connects_as_the_number_of_the_server(adapter):
    identity = await adapter.connect()
    assert identity.name == "+49 30 1234"
    assert "{code}" in identity.pairing_link


@pytest.mark.asyncio
async def test_needs_the_sign_in_of_the_app(adapter, relay, monkeypatch):
    monkeypatch.setattr(
        whatsapp, "current_control_configuration", lambda: None
    )
    with pytest.raises(ChannelError) as missing:
        await adapter.connect()
    assert missing.value.code == "sign_in_needed" and missing.value.temporary
    assert relay.calls == []


@pytest.mark.asyncio
async def test_updates_are_confirmed_once_recorded(adapter, relay):
    message = {
        "id": 5,
        "kind": "message",
        "chat_id": "DE.1",
        "message_id": "wamid.a",
        "user_name": "Ana",
        "sent_at": 1700000000.0,
        "text": "start",
        "files": [{"id": "token", "name": "plan.pdf"}],
        "unsupported": None,
    }
    press = {
        "id": 7,
        "kind": "press",
        "chat_id": "DE.1",
        "message_id": "wamid.b",
        "user_name": "Ana",
        "sent_at": 1700000001.0,
        "data": "y:1",
        "pressed_id": "wamid.1",
    }
    relay.updates = [[message, press], []]
    updates = adapter.updates("3,4")

    batch = await anext(updates)
    assert batch.cursor == "5,7"
    assert batch.events == (
        InboundMessage(
            chat_id="DE.1",
            user_id="DE.1",
            user_name="Ana",
            message_id="wamid.a",
            text="start",
            sent_at=1700000000.0,
            files=(InboundFile("token", "plan.pdf"),),
        ),
        InboundPress("DE.1", "DE.1", "wamid.b", "y:1", "wamid.1"),
    )
    assert (await anext(updates)).cursor is None
    asked = [item.url.params.get_list("received") for item in relay.requests]
    assert asked == [["3", "4"], ["5", "7"]]


@pytest.mark.asyncio
async def test_sends_text_buttons_and_files(adapter, relay):
    sent = await adapter.send_text(
        "DE.1", "**Write** a file?", buttons=[Button("Allow once", "y:1")]
    )
    assert sent == "wamid.1"
    assert json.loads(relay.requests[-1].content) == {
        "chat_id": "DE.1",
        "text": "*Write* a file?",
        "buttons": [{"label": "Allow once", "data": "y:1"}],
    }
    await adapter.send_file("DE.1", "a.pdf", b"%PDF")
    assert b'filename="a.pdf"' in relay.requests[-1].content
    assert await adapter.fetch_file(InboundFile("t", "a")) == b"bytes"


@pytest.mark.asyncio
async def test_tells_the_server_about_codes_and_disconnected_chats(
    adapter, relay
):
    await adapter.expect_code("ABCDEFGH23")
    await adapter.expect_code(None)
    await adapter.forget_chat("DE.1")
    assert relay.calls == [
        ("PUT", "/pairing-code"),
        ("DELETE", "/pairing-code"),
        ("DELETE", "/chats/DE.1"),
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "code", "expected", "temporary"),
    [
        (404, "whatsapp_off", "not_offered", False),
        (404, None, "not_offered", False),
        (401, "device_not_registered", "sign_in_needed", True),
        (403, "device_revoked", "sign_in_needed", True),
        (503, "unavailable", "unreachable", True),
        (429, "slow_down", "refused", True),
        (409, "window_closed", "chat_closed", False),
        (404, "file_gone", "refused", False),
        (502, "refused", "refused", False),
    ],
)
async def test_says_what_went_wrong(
    adapter, relay, status, code, expected, temporary
):
    body = {"detail": {"code": code, "message": "Why."}} if code else {}
    relay.refuse = httpx.Response(
        status, json=body, headers={"Retry-After": "7"}
    )
    with pytest.raises(ChannelError) as failed:
        await adapter.send_text("DE.1", "Hi")
    error = failed.value
    assert (error.code, error.temporary) == (expected, temporary)
    assert isinstance(error, ChannelSetupError) == (expected == "not_offered")
    assert error.retry_after == (7.0 if status == 429 else None)


@pytest.mark.asyncio
async def test_an_unreachable_server_is_tried_again(adapter, relay):
    relay.refuse = httpx.ConnectError("no")
    with pytest.raises(ChannelError) as failed:
        await adapter.connect()
    assert failed.value.temporary and failed.value.code == "unreachable"


@pytest.mark.parametrize(
    ("markdown", "text"),
    [
        ("# Hi **you**", "*Hi you*"),
        ("**bold** and *it* and ***both***", "*bold* and _it_ and *_both_*"),
        ("[docs](https://a.b/c_d_e)", "docs (https://a.b/c_d_e)"),
        ("https://a.b/__x__ 2 * 3 * 4", "https://a.b/__x__ 2 * 3 * 4"),
        ("- [x] done\n* open", "☑ done\n• open"),
        ("```py\na **b**\n```", "```\na **b**\n```"),
        ("```\nnot closed", "```\nnot closed\n```"),
        ("~~old~~ `a*b*` snake_case", "~old~ `a*b*` snake_case"),
    ],
)
def test_markdown_becomes_what_whatsapp_shows(markdown, text):
    assert whatsapp_text(markdown) == text


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("answer", "code", "temporary"),
    [
        ({"json": {"code": 12, "text": "Expired"}}, "sign_in_needed", True),
        ({"json": {"code": 13, "text": "Invalid"}}, "sign_in_needed", True),
        ({"json": {"code": 100, "error": []}}, "refused", False),
        ({"text": "<html>Welcome to our Wi-Fi"}, "unreachable", True),
    ],
)
async def test_an_error_answered_with_status_200_is_an_error(
    adapter, relay, answer, code, temporary
):
    relay.refuse = httpx.Response(200, **answer)
    for ask in (
        adapter.connect(),
        anext(adapter.updates(None)),
        adapter.send_text("DE.1", "Hi"),
    ):
        with pytest.raises(ChannelError) as failed:
            await ask
        assert (failed.value.code, failed.value.temporary) == (code, temporary)
