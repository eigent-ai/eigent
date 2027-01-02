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
"""Telegram, through a bot that belongs to the person who runs Eigent.

Talks to Telegram's Bot API and nothing else. Messages are fetched by long
polling, so this computer needs no public address and no Eigent server takes
part. The bot's token is in the address of every request, which is why
nothing here ever shows an address or an error from the HTTP library.
"""

from __future__ import annotations

import asyncio
import logging
import re
from collections.abc import AsyncIterator, Sequence
from typing import Any
from urllib.parse import urlsplit

import httpx

from app.channels.interface import (
    Button,
    ChannelAccess,
    ChannelError,
    ChannelIdentity,
    ChannelSetupError,
    CredentialField,
    IChannelAdapter,
    InboundEvent,
    InboundFile,
    InboundMessage,
    InboundPress,
    UpdateBatch,
)
from app.channels.messages import COMMANDS
from app.channels.registry import ChannelDefinition, register
from app.channels.telegram_format import telegram_html
from app.component.environment import env

logger = logging.getLogger("channels.telegram")

API_URL = "https://api.telegram.org"
API_URL_ENV = "EIGENT_TELEGRAM_API_URL"
_TOKEN = re.compile(r"\d{3,20}:[A-Za-z0-9_-]{20,100}")
# Seconds Telegram may hold a request for updates open.
_POLL_SECONDS = 50
_REQUEST_SECONDS = 30.0
_UPDATE_TYPES = ["message", "callback_query"]
_ALBUM_WAIT_SECONDS = 1.0
_WIDE_LABEL = 18
_MAX_LABEL = 60
_UNSUPPORTED = {
    "voice": "voice messages",
    "video_note": "video messages",
    "sticker": "stickers",
    "location": "locations",
    "venue": "places",
    "contact": "contacts",
    "poll": "polls",
    "dice": "dice",
    "story": "stories",
}


class _HideToken(logging.Filter):
    """httpx logs every address it calls, and the token is part of it."""

    def filter(self, record: logging.LogRecord) -> bool:
        message = record.getMessage()
        if _TOKEN.search(message):
            record.msg, record.args = _TOKEN.sub("[token]", message), ()
        return True


logging.getLogger("httpx").addFilter(_HideToken())


class TelegramAdapter(IChannelAdapter):
    def __init__(
        self,
        access: ChannelAccess,
        *,
        api_url: str | None = None,
        poll_seconds: int = _POLL_SECONDS,
    ) -> None:
        self._token = access.credentials.get("token", "")
        # Another address is for a Bot API server a person runs themselves.
        self._api_url = (api_url or env(API_URL_ENV, "") or API_URL).rstrip(
            "/"
        )
        self._poll_seconds = poll_seconds
        self._client = httpx.AsyncClient(timeout=_REQUEST_SECONDS)

    def get_channel_type(self) -> str:
        return "telegram"

    async def close(self) -> None:
        await self._client.aclose()

    # ------------------------------------------------------------- requests

    async def _call(
        self,
        method: str,
        payload: dict[str, Any] | None = None,
        *,
        file: tuple[str, bytes] | None = None,
        wait: float = 0,
    ) -> Any:
        """Call one Bot API method and return its result."""

        url = f"{self._api_url}/bot{self._token}/{method}"
        timeout = httpx.Timeout(_REQUEST_SECONDS, read=_REQUEST_SECONDS + wait)
        try:
            if file is None:
                response = await self._client.post(
                    url, json=payload or {}, timeout=timeout
                )
            else:
                response = await self._client.post(
                    url,
                    data=payload,
                    files={"document": file},
                    timeout=httpx.Timeout(_REQUEST_SECONDS, write=300.0),
                )
            answer = response.json()
        except (httpx.HTTPError, httpx.InvalidURL):
            raise ChannelError(
                "Telegram cannot be reached. Eigent keeps trying.",
                code="unreachable",
                temporary=True,
            ) from None
        except ValueError:
            answer = {}
        if not isinstance(answer, dict):
            answer = {}
        if answer.get("ok") is True:
            return answer.get("result")
        raise self._refusal(response.status_code, answer)

    @staticmethod
    def _refusal(status: int, answer: dict[str, Any]) -> ChannelError:
        code = answer.get("error_code") or status
        reason = str(answer.get("description") or f"Error {status}")
        parameters = answer.get("parameters")
        parameters = parameters if isinstance(parameters, dict) else {}
        if code in {401, 404}:
            return ChannelSetupError(
                "Telegram does not accept this bot token. Copy it again from "
                "@BotFather.",
                code="credential_refused",
            )
        if code == 409:
            # Also what a quick restart looks like, until Telegram notices
            # that the earlier request is gone.
            return ChannelError(
                "Another program is reading this bot's messages. Stop it, or "
                "make a bot that only Eigent uses.",
                code="used_elsewhere",
                temporary=True,
            )
        if code == 429:
            return ChannelError(
                "Telegram asks Eigent to slow down.",
                temporary=True,
                retry_after=float(parameters.get("retry_after") or 5),
            )
        if code >= 500:
            return ChannelError(
                "Telegram has a problem at the moment. Eigent keeps trying.",
                code="unreachable",
                temporary=True,
            )
        return ChannelError(
            f"Telegram refused this: {reason}",
            # The person blocked the bot.
            code="chat_closed" if code == 403 else "refused",
        )

    # ----------------------------------------------------------- connecting

    async def connect(self) -> ChannelIdentity:
        if not _TOKEN.fullmatch(self._token):
            raise ChannelSetupError(
                "This is not a bot token. @BotFather shows it when you make "
                "a bot, and it looks like 123456789:AbC...",
                code="credential_malformed",
            )
        me = await self._call("getMe")
        webhook = await self._call("getWebhookInfo")
        if webhook.get("url"):
            # Taking the bot over would silently break what it does now.
            host = urlsplit(webhook["url"]).hostname or "another service"
            raise ChannelSetupError(
                f"This bot already sends its messages to {host}. Make a new "
                "bot for Eigent.",
                code="used_elsewhere",
            )
        await self._call(
            "setMyCommands",
            {
                "commands": [
                    {"command": name, "description": text}
                    for name, text in COMMANDS
                ],
                "scope": {"type": "all_private_chats"},
            },
        )
        link = f"https://t.me/{me['username']}"
        return ChannelIdentity(
            account_id=str(me["id"]),
            name=f"@{me['username']}",
            link=link,
            pairing_link=link + "?start={code}",
        )

    # ------------------------------------------------------------ receiving

    async def updates(self, cursor: str | None) -> AsyncIterator[UpdateBatch]:
        offset = int(cursor) if cursor else None
        # The first answer comes at once, to know that the connection works.
        wait = 0
        while True:
            # Asking from an offset confirms everything before it.
            found = await self._get_updates(offset, wait)
            if found and _album(found[-1]):
                # The pictures of an album arrive one by one. Ask again
                # without confirming, so that all of them are together.
                await asyncio.sleep(_ALBUM_WAIT_SECONDS)
                found = await self._get_updates(offset, 0)
            if found:
                offset = found[-1]["update_id"] + 1
            yield UpdateBatch(
                tuple(_events(found)),
                str(offset) if offset is not None else None,
            )
            wait = self._poll_seconds

    async def _get_updates(
        self, offset: int | None, wait: int
    ) -> list[dict[str, Any]]:
        payload: dict[str, Any] = {
            "timeout": wait,
            "allowed_updates": _UPDATE_TYPES,
        }
        if offset is not None:
            payload["offset"] = offset
        return await self._call("getUpdates", payload, wait=wait)

    async def acknowledge(self, press: InboundPress) -> None:
        try:
            await self._call(
                "answerCallbackQuery", {"callback_query_id": press.press_id}
            )
        except ChannelError:
            # Only ends the button's waiting animation. Telegram refuses it
            # for a tap that is a few minutes old.
            return

    async def fetch_file(self, file: InboundFile) -> bytes:
        found = await self._call("getFile", {"file_id": file.file_id})
        limit = self.limits.download_bytes
        data = bytearray()
        try:
            async with self._client.stream(
                "GET",
                f"{self._api_url}/file/bot{self._token}/{found['file_path']}",
            ) as response:
                if response.status_code != 200:
                    raise ChannelError(
                        f"Telegram did not hand over {file.name}. Send it "
                        "again.",
                    )
                async for chunk in response.aiter_bytes():
                    data += chunk
                    if len(data) > limit:
                        raise ChannelError(f"{file.name} is too large.")
        except httpx.HTTPError:
            raise ChannelError(
                "Telegram cannot be reached.", temporary=True
            ) from None
        return bytes(data)

    # -------------------------------------------------------------- sending

    async def send_text(
        self,
        chat_id: str,
        text: str,
        *,
        buttons: Sequence[Button] = (),
    ) -> str | None:
        sent = await self._write(
            "sendMessage", {"chat_id": chat_id}, text, buttons
        )
        return str(sent["message_id"])

    async def edit_text(
        self,
        chat_id: str,
        message_id: str,
        text: str,
        *,
        buttons: Sequence[Button] = (),
    ) -> None:
        try:
            await self._write(
                "editMessageText",
                {"chat_id": chat_id, "message_id": int(message_id)},
                text,
                buttons,
            )
        except ChannelError as exc:
            if "message is not modified" not in exc.message:
                raise

    async def _write(
        self,
        method: str,
        target: dict[str, Any],
        text: str,
        buttons: Sequence[Button],
    ) -> Any:
        payload = {
            **target,
            # Previews would make Telegram fetch every address in an answer.
            "link_preview_options": {"is_disabled": True},
            "reply_markup": {"inline_keyboard": _rows(buttons)},
        }
        try:
            return await self._call(
                method,
                {**payload, "text": telegram_html(text), "parse_mode": "HTML"},
            )
        except ChannelError as exc:
            if "can't parse entities" not in exc.message:
                raise
            # Better the raw text than no answer.
            logger.info("Telegram refused a layout; sent as plain text")
            return await self._call(method, {**payload, "text": text})

    async def send_file(self, chat_id: str, name: str, data: bytes) -> None:
        await self._call(
            "sendDocument",
            {
                "chat_id": chat_id,
                "disable_content_type_detection": "true",
            },
            file=(name, data),
        )


def _rows(buttons: Sequence[Button]) -> list[list[dict[str, str]]]:
    """Two short buttons next to each other, long ones on their own."""

    rows: list[list[dict[str, str]]] = []
    beside = False
    for button in buttons:
        label = button.label.strip() or "-"
        if len(label) > _MAX_LABEL:
            label = label[: _MAX_LABEL - 1] + "…"
        key = {"text": label, "callback_data": button.data}
        short = len(label) <= _WIDE_LABEL
        if beside and short:
            rows[-1].append(key)
            beside = False
        else:
            rows.append([key])
            beside = short
    return rows


def _album(update: dict[str, Any]) -> str | None:
    return (update.get("message") or {}).get("media_group_id")


def _events(updates: list[dict[str, Any]]) -> list[InboundEvent]:
    events: list[InboundEvent] = []
    last_album: str | None = None
    for update in updates:
        event = _message(update) or _press(update)
        if event is None:
            continue
        album = _album(update)
        previous = events[-1] if events else None
        if (
            album
            and album == last_album
            and isinstance(event, InboundMessage)
            and isinstance(previous, InboundMessage)
        ):
            events[-1] = InboundMessage(
                **{
                    **vars(previous),
                    "text": previous.text or event.text,
                    "files": previous.files + event.files,
                }
            )
            continue
        events.append(event)
        last_album = album
    return events


def _message(update: dict[str, Any]) -> InboundMessage | None:
    message = update.get("message")
    if not isinstance(message, dict):
        return None
    sender, chat = message.get("from"), message.get("chat") or {}
    # Channel posts and other bots have nobody behind them to answer.
    if not isinstance(sender, dict) or sender.get("is_bot"):
        return None
    files = _files(message)
    text = str(message.get("text") or message.get("caption") or "")
    unsupported = next(
        (word for key, word in _UNSUPPORTED.items() if key in message), None
    )
    if not (text or files or unsupported):
        # For example, a note that someone joined a group.
        return None
    names = (sender.get("first_name"), sender.get("last_name"))
    return InboundMessage(
        chat_id=str(chat.get("id")),
        user_id=str(sender["id"]),
        user_name=" ".join(filter(None, names))
        or str(sender.get("username") or sender["id"]),
        message_id=str(message["message_id"]),
        text=text,
        sent_at=float(message.get("date") or 0),
        is_private=chat.get("type") == "private",
        files=files,
        unsupported=unsupported,
    )


def _files(message: dict[str, Any]) -> tuple[InboundFile, ...]:
    number = message.get("message_id")
    photo = message.get("photo")
    if photo:
        # The same picture in several sizes, the largest last.
        best = photo[-1]
        return (
            InboundFile(
                best["file_id"], f"photo-{number}.jpg", best.get("file_size")
            ),
        )
    for key, ending in (
        ("document", ""),
        ("animation", ".mp4"),
        ("video", ".mp4"),
        ("audio", ".mp3"),
    ):
        item = message.get(key)
        if item:
            name = item.get("file_name") or f"{key}-{number}{ending}"
            return (InboundFile(item["file_id"], name, item.get("file_size")),)
    return ()


def _press(update: dict[str, Any]) -> InboundPress | None:
    query = update.get("callback_query")
    if not isinstance(query, dict) or not query.get("data"):
        return None
    message = query.get("message") or {}
    return InboundPress(
        chat_id=str((message.get("chat") or {}).get("id")),
        user_id=str(query["from"]["id"]),
        press_id=str(query["id"]),
        data=str(query["data"]),
        message_id=str(message.get("message_id")),
    )


register(
    ChannelDefinition(
        channel="telegram",
        label="Telegram",
        create=TelegramAdapter,
        credentials=(CredentialField("token", "Bot token"),),
    )
)
