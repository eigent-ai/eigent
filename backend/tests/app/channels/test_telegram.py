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
"""The Telegram adapter against a Bot API that runs in this process."""

from __future__ import annotations

import asyncio
import json
import logging
import re
from contextlib import asynccontextmanager

import httpx
import pytest

from app.channels import telegram
from app.channels.interface import (
    Button,
    ChannelAccess,
    ChannelError,
    ChannelSetupError,
    InboundFile,
    InboundMessage,
    InboundPress,
)
from app.channels.messages import split_text
from app.channels.telegram import TelegramAdapter
from app.channels.telegram_format import telegram_html

pytestmark = pytest.mark.asyncio
TOKEN = "123456789:AAExampleExampleExampleExample_12345"


class FakeBotApi:
    """Answers like Telegram documents it. Records every call."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict]] = []
        self.updates: list[dict] = []
        self.answers: dict[str, list] = {}
        self.webhook = ""
        self.uploads: list[bytes] = []
        self.asked = asyncio.Event()

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.startswith("/file/"):
            return httpx.Response(200, content=b"x" * 10)
        method = path.rsplit("/", 1)[-1]
        if f"/bot{TOKEN}/" not in path:
            return self._error(401, "Unauthorized")
        body = request.content
        if request.headers["content-type"].startswith("multipart/"):
            self.uploads.append(body)
            self.calls.append((method, {}))
        else:
            self.calls.append((method, json.loads(body)))
        if self.answers.get(method):
            answer = self.answers[method].pop(0)
            if isinstance(answer, Exception):
                raise answer
            return answer
        return httpx.Response(
            200, json={"ok": True, "result": self._result(method)}
        )

    @staticmethod
    def _error(code: int, text: str, **parameters) -> httpx.Response:
        return httpx.Response(
            code,
            json={
                "ok": False,
                "error_code": code,
                "description": text,
                "parameters": parameters,
            },
        )

    def _result(self, method: str):
        if method == "getMe":
            return {"id": 123456789, "is_bot": True, "username": "my_bot"}
        if method == "getWebhookInfo":
            return {"url": self.webhook}
        if method == "getUpdates":
            offset = self.calls[-1][1].get("offset", 0)
            self.updates = [
                item for item in self.updates if item["update_id"] >= offset
            ]
            return self.updates
        if method == "getFile":
            return {"file_path": "documents/a.txt"}
        if method == "sendMessage":
            return {"message_id": 7}
        return True

    def last(self, method: str) -> dict:
        return [body for name, body in self.calls if name == method][-1]


@asynccontextmanager
async def _adapter(api: FakeBotApi, token: str = TOKEN):
    adapter = TelegramAdapter(ChannelAccess({"token": token}))
    await adapter._client.aclose()
    adapter._client = httpx.AsyncClient(transport=httpx.MockTransport(api))
    try:
        yield adapter
    finally:
        await adapter.close()


def _update(number: int, **message) -> dict:
    return {
        "update_id": number,
        "message": {
            "message_id": number * 10,
            "from": {"id": 42, "is_bot": False, "first_name": "Sam"},
            "chat": {"id": 42, "type": "private"},
            "date": 1_800_000_000,
            **message,
        },
    }


async def _read(adapter, cursor=None, batches=1) -> list:
    found = []
    updates = adapter.updates(cursor)
    async for batch in updates:
        found.append(batch)
        if len(found) == batches:
            await updates.aclose()
            break
    return found


async def test_connecting_says_who_the_bot_is_and_names_its_commands():
    api = FakeBotApi()
    async with _adapter(api) as adapter:
        identity = await adapter.connect()

    assert identity.account_id == "123456789"
    assert (
        identity.name == "@my_bot" and identity.link == "https://t.me/my_bot"
    )
    assert identity.pairing_link == "https://t.me/my_bot?start={code}"
    names = [item["command"] for item in api.last("setMyCommands")["commands"]]
    # What Telegram accepts as a command.
    assert all(re.fullmatch(r"[a-z0-9_]{1,32}", name) for name in names)


@pytest.mark.parametrize("token", ["", "hello", "1:../../x", TOKEN + "x"])
async def test_a_wrong_token_is_something_to_fix(token):
    async with _adapter(FakeBotApi(), token) as adapter:
        with pytest.raises(ChannelSetupError) as refused:
            await adapter.connect()
    assert "token" in refused.value.message


async def test_a_bot_that_serves_something_else_is_left_alone():
    api = FakeBotApi()
    api.webhook = "https://shop.example/hook?secret=1"
    async with _adapter(api) as adapter:
        with pytest.raises(ChannelSetupError) as refused:
            await adapter.connect()

    assert "shop.example" in refused.value.message
    assert "secret" not in refused.value.message
    assert not [name for name, _ in api.calls if name == "deleteWebhook"]


async def test_messages_are_confirmed_only_when_the_next_are_asked_for():
    api = FakeBotApi()
    api.updates = [_update(5, text="Hello"), _update(6, text="/new")]
    async with _adapter(api) as adapter:
        first, second = await _read(adapter, batches=2)

    assert [event.text for event in first.events] == ["Hello", "/new"]
    assert first.cursor == "7" and second.events == ()
    asked = [body for name, body in api.calls if name == "getUpdates"]
    assert "offset" not in asked[0] and asked[1]["offset"] == 7
    assert asked[0]["timeout"] == 0 and asked[1]["timeout"] == 50
    assert asked[0]["allowed_updates"] == ["message", "callback_query"]


async def test_what_people_send_is_understood(monkeypatch):
    monkeypatch.setattr(telegram, "_ALBUM_WAIT_SECONDS", 0)
    api = FakeBotApi()
    photo = [
        {"file_id": "small", "file_size": 1},
        {"file_id": "large", "file_size": 9},
    ]
    api.updates = [
        _update(
            1,
            document={"file_id": "d", "file_name": "a.pdf", "file_size": 3},
            caption="Read this",
        ),
        _update(2, sticker={"file_id": "s"}),
        _update(3, text="In a group", chat={"id": -5, "type": "group"}),
        _update(4, new_chat_title="Party"),
        _update(5, text="I am a bot", **{"from": {"id": 9, "is_bot": True}}),
        {
            "update_id": 6,
            "callback_query": {
                "id": "press-1",
                "from": {"id": 42},
                "data": "y:abc",
                "message": {
                    "message_id": 7,
                    "chat": {"id": 42, "type": "private"},
                },
            },
        },
        _update(7, photo=photo, media_group_id="g", caption="Compare"),
        _update(8, photo=photo, media_group_id="g"),
    ]
    async with _adapter(api) as adapter:
        (batch,) = await _read(adapter)

    document, sticker, group, press, album = batch.events
    assert document.text == "Read this"
    assert document.files == (InboundFile("d", "a.pdf", 3),)
    assert document.user_name == "Sam" and document.is_private
    assert sticker.unsupported == "stickers"
    assert not group.is_private and group.chat_id == "-5"
    assert press == InboundPress("42", "42", "press-1", "y:abc", "7")
    # An album is one message with several files.
    assert isinstance(album, InboundMessage) and album.text == "Compare"
    assert [file.file_id for file in album.files] == ["large", "large"]
    assert batch.cursor == "9"


async def test_an_answer_keeps_its_layout_and_buttons():
    api = FakeBotApi()
    async with _adapter(api) as adapter:
        sent = await adapter.send_text(
            "42",
            "**Done** <now>",
            buttons=[
                Button("Allow once", "y:1"),
                Button("Don't allow", "n:1"),
                Button("L" * 80, "o:1:2"),
            ],
        )

    body = api.last("sendMessage")
    assert sent == "7" and body["parse_mode"] == "HTML"
    assert body["text"] == "<b>Done</b> &lt;now&gt;"
    rows = body["reply_markup"]["inline_keyboard"]
    assert [len(row) for row in rows] == [2, 1]
    assert len(rows[1][0]["text"]) == 60
    assert body["link_preview_options"] == {"is_disabled": True}


async def test_a_refused_layout_is_sent_as_plain_text():
    api = FakeBotApi()
    api.answers["sendMessage"] = [
        api._error(400, "Bad Request: can't parse entities: unexpected end")
    ]
    async with _adapter(api) as adapter:
        await adapter.send_text("42", "**odd")

    assert api.last("sendMessage")["text"] == "**odd"
    assert "parse_mode" not in api.last("sendMessage")


async def test_editing_to_the_same_text_is_fine():
    api = FakeBotApi()
    api.answers["editMessageText"] = [
        api._error(400, "Bad Request: message is not modified: same content"),
        api._error(400, "Bad Request: message to edit not found"),
    ]
    async with _adapter(api) as adapter:
        await adapter.edit_text("42", "7", "Same")
        with pytest.raises(ChannelError):
            await adapter.edit_text("42", "7", "Gone")


async def test_files_go_both_ways():
    api = FakeBotApi()
    async with _adapter(api) as adapter:
        await adapter.send_file("42", "note.md", b"hello")
        data = await adapter.fetch_file(InboundFile("d", "a.txt"))
        adapter.limits = type(adapter.limits)(download_bytes=5)
        with pytest.raises(ChannelError, match="too large"):
            await adapter.fetch_file(InboundFile("d", "a.txt"))

    assert (
        b'filename="note.md"' in api.uploads[0] and b"hello" in api.uploads[0]
    )
    assert data == b"x" * 10


@pytest.mark.parametrize(
    "answer,temporary,retry_after,says",
    [
        (lambda e: e(429, "Too Many", retry_after=17), True, 17, "slow down"),
        (lambda e: e(409, "Conflict: other"), True, None, "Another program"),
        (lambda e: e(502, "Bad Gateway"), True, None, "keeps trying"),
        (lambda e: httpx.Response(504, text="<html>"), True, None, "problem"),
        (lambda e: httpx.ConnectError("no"), True, None, "cannot be reached"),
        (lambda e: httpx.ReadTimeout("no"), True, None, "cannot be reached"),
        (lambda e: e(403, "Forbidden: bot was blocked"), False, None, "block"),
        (lambda e: e(401, "Unauthorized"), False, None, "BotFather"),
    ],
)
async def test_refusals_say_what_to_do_and_whether_to_wait(
    answer, temporary, retry_after, says
):
    api = FakeBotApi()
    api.answers["sendMessage"] = [answer(api._error)]
    async with _adapter(api) as adapter:
        with pytest.raises(ChannelError) as refused:
            await adapter.send_text("42", "Hello")

    assert refused.value.temporary is temporary
    assert refused.value.retry_after == retry_after
    assert says in refused.value.message


async def test_the_token_is_in_no_log_and_no_error(caplog, monkeypatch):
    api = FakeBotApi()
    api.answers["getUpdates"] = [httpx.ConnectError(f"at /bot{TOKEN}/x")]
    # Other parts of the app may have made this logger quiet.
    monkeypatch.setattr(logging.getLogger("httpx"), "disabled", False)
    with (
        caplog.at_level(logging.DEBUG),
        caplog.at_level(logging.DEBUG, logger="httpx"),
    ):
        async with _adapter(api) as adapter:
            await adapter.connect()
            with pytest.raises(ChannelError) as lost:
                await _read(adapter)

    assert "HTTP Request" in caplog.text
    assert TOKEN not in caplog.text and TOKEN not in repr(lost.value)
    assert lost.value.__suppress_context__


@pytest.mark.parametrize(
    "markdown,shown",
    [
        ("# Title\ntext", "<b>Title</b>\ntext"),
        ("a **b** *c* _d_ ~~e~~", "a <b>b</b> <i>c</i> <i>d</i> <s>e</s>"),
        ("snake_case_name and 2 * 3 * 4", "snake_case_name and 2 * 3 * 4"),
        ("- one\n- [x] two", "• one\n☑ two"),
        ("`a < b` & c", "<code>a &lt; b</code> &amp; c"),
        ("`**not bold**`", "<code>**not bold**</code>"),
        (r"\*\*plain\*\* \_x\_", "**plain** _x_"),
        (
            "```python\nif a < b:\n    **x**\n```\nafter",
            '<pre><code class="language-python">if a &lt; b:\n'
            "    **x**</code></pre>\nafter",
        ),
        ("````\n```\ninner\n```\n````", "<pre>```\ninner\n```</pre>"),
        ("```\nnever closed", "<pre>never closed</pre>"),
        (
            "[site](https://a.test/x_y_z?a=1&b=2)",
            '<a href="https://a.test/x_y_z?a=1&amp;b=2">site</a>',
        ),
        ("[bad](javascript:alert(1))", "[bad](javascript:alert(1))"),
        ("> said\n> twice", "<blockquote>said\ntwice</blockquote>"),
        ("| a | b |\n|---|---|", "<pre>| a | b |\n|---|---|</pre>"),
        ("<b>raw</b>", "&lt;b&gt;raw&lt;/b&gt;"),
        ("x \ue0000\ue001 y", "x 0 y"),
    ],
)
async def test_markdown_becomes_what_telegram_shows(markdown, shown):
    assert telegram_html(markdown) == shown


async def test_a_long_text_is_cut_without_breaking_its_code_blocks():
    text = "Intro\n\n````python\n" + "line = 1\n" * 200 + "````\n\nEnd"
    parts = split_text(text, 500)

    assert all(len(part) <= 500 for part in parts) and len(parts) > 3
    for part in parts[1:-1]:
        assert part.startswith("````python\n") and part.endswith("\n````")
    assert "".join(parts).count("line = 1") == 200


async def test_a_blocked_bot_is_told_apart_from_a_refused_message():
    api = FakeBotApi()
    api.answers["sendMessage"] = [
        api._error(403, "Forbidden: bot was blocked by the user"),
        api._error(400, "Bad Request: chat not found"),
    ]
    async with _adapter(api) as adapter:
        for code in ("chat_closed", "refused"):
            with pytest.raises(ChannelError) as refused:
                await adapter.send_text("42", "Hello")
            assert refused.value.code == code
