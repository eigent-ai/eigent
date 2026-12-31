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
"""WhatsApp, through Meta's official Cloud API and an Eigent server.

Meta delivers messages only to a public server, and only the owner of the
WhatsApp number may send from it. So Eigent's server holds the number and
passes messages on, and this adapter asks it for them with the sign-in the
desktop app already gave this Brain. The server hands a chat to one computer
only, the one whose pairing code the chat sent.

Off unless ``EIGENT_WHATSAPP_CHANNEL`` is set: Meta allows AI assistants only
in the countries it lists.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Sequence
from typing import Any
from urllib.parse import quote

import httpx

from app.channels.interface import (
    Button,
    ChannelAccess,
    ChannelError,
    ChannelIdentity,
    ChannelLimits,
    ChannelSetupError,
    IChannelAdapter,
    InboundEvent,
    InboundFile,
    InboundMessage,
    InboundPress,
    UpdateBatch,
)
from app.channels.registry import ChannelDefinition, register
from app.channels.whatsapp_format import whatsapp_text
from app.component.environment import env
from app.run_sync.cloud_sync import CloudSyncConfiguration
from app.run_sync.runtime import current_control_configuration

WHATSAPP_CHANNEL_ENV = "EIGENT_WHATSAPP_CHANNEL"
# The answer codes for a missing, expired, invalid or blocked sign-in.
_SIGN_IN_CODES = {11, 12, 13, 14}
_ROUTES = "/chat-relay/whatsapp"
_SYNC_ROUTE = "/sync/events:ingest"
# Seconds the server may hold a request for updates open.
_POLL_SECONDS = 25
_REQUEST_SECONDS = 30.0
_UPLOAD_SECONDS = 180.0


def whatsapp_available() -> bool:
    value = str(env(WHATSAPP_CHANNEL_ENV, "") or "").strip().lower()
    return value in {"1", "true", "yes", "on"}


class WhatsAppAdapter(IChannelAdapter):
    limits = ChannelLimits(
        # Formatting can make a text a little longer than it was.
        text_length=3500,
        upload_bytes=20 * 1024 * 1024,
        download_bytes=20 * 1024 * 1024,
        can_edit=False,
    )

    def __init__(
        self,
        _access: ChannelAccess,
        *,
        poll_seconds: int = _POLL_SECONDS,
    ) -> None:
        self._poll_seconds = poll_seconds
        self._client = httpx.AsyncClient(timeout=_REQUEST_SECONDS)

    def get_channel_type(self) -> str:
        return "whatsapp"

    async def close(self) -> None:
        await self._client.aclose()

    # ------------------------------------------------------------- requests

    async def _call(
        self,
        method: str,
        route: str,
        *,
        timeout: float = _REQUEST_SECONDS,
        **request: Any,
    ) -> httpx.Response:
        """Ask the Eigent server the app is signed in to."""

        account = _account()
        base = account.endpoint_url.removesuffix(_SYNC_ROUTE)
        try:
            response = await self._client.request(
                method,
                f"{base}{_ROUTES}{route}",
                headers={
                    "Authorization": account.authorization,
                    "X-Desktop-Instance-ID": account.desktop_instance_id,
                },
                timeout=timeout,
                **request,
            )
        except httpx.HTTPError:
            raise ChannelError(
                "Eigent's server cannot be reached. Eigent keeps trying.",
                code="unreachable",
                temporary=True,
            ) from None
        if not response.is_success:
            raise _refusal(response)
        # The server also answers a refused sign-in with status 200.
        code = _json(response).get("code")
        if code in _SIGN_IN_CODES:
            raise _sign_in_again()
        if code:
            raise ChannelError("Eigent's server refused this.")
        return response

    async def _ask(
        self, method: str, route: str, *names: str, **request: Any
    ) -> dict[str, Any]:
        """Call for an answer that has these names in it."""

        found = _json(await self._call(method, route, **request))
        if any(name not in found for name in names):
            # For example, the sign-in page of a hotel's network.
            raise ChannelError(
                "Eigent's server cannot be reached. Eigent keeps trying.",
                code="unreachable",
                temporary=True,
            )
        return found

    # ----------------------------------------------------------- connecting

    async def connect(self) -> ChannelIdentity:
        found = await self._ask(
            "GET", "/account", "account_id", "name", "link", "pairing_link"
        )
        return ChannelIdentity(
            account_id=found["account_id"],
            name=found["name"],
            link=found["link"],
            pairing_link=found["pairing_link"],
        )

    async def expect_code(self, code: str | None) -> None:
        if code is None:
            await self._call("DELETE", "/pairing-code")
        else:
            await self._call("PUT", "/pairing-code", json={"code": code})

    async def forget_chat(self, chat_id: str) -> None:
        await self._call("DELETE", f"/chats/{quote(chat_id, safe='')}")

    # ------------------------------------------------------------ receiving

    async def updates(self, cursor: str | None) -> AsyncIterator[UpdateBatch]:
        # The cursor names what this Brain recorded and the server may delete.
        # The first answer comes at once, to know that the connection works.
        wait = 0
        while True:
            answer = await self._ask(
                "GET",
                "/updates",
                "updates",
                params={
                    "wait": wait,
                    "received": cursor.split(",") if cursor else [],
                },
                timeout=_REQUEST_SECONDS + wait,
            )
            found = answer["updates"]
            cursor = ",".join(str(item["id"]) for item in found) or None
            yield UpdateBatch(tuple(map(_event, found)), cursor)
            wait = self._poll_seconds

    async def fetch_file(self, file: InboundFile) -> bytes:
        answer = await self._call(
            "GET",
            f"/files/{quote(file.file_id, safe='')}",
            timeout=_UPLOAD_SECONDS,
        )
        return answer.content

    # -------------------------------------------------------------- sending

    async def send_text(
        self,
        chat_id: str,
        text: str,
        *,
        buttons: Sequence[Button] = (),
    ) -> str | None:
        answer = await self._ask(
            "POST",
            "/messages",
            "message_id",
            json={
                "chat_id": chat_id,
                "text": whatsapp_text(text)[:4096] or "-",
                "buttons": [
                    {"label": button.label[:200] or "-", "data": button.data}
                    for button in buttons
                ],
            },
        )
        return answer["message_id"] or None

    async def send_file(self, chat_id: str, name: str, data: bytes) -> None:
        await self._call(
            "POST",
            "/files",
            data={"chat_id": chat_id},
            files={"file": (name, data)},
            timeout=_UPLOAD_SECONDS,
        )


def _account() -> CloudSyncConfiguration:
    account = current_control_configuration()
    if account is None:
        raise ChannelError(
            "Open the Eigent app and sign in. WhatsApp works through your "
            "Eigent account.",
            code="sign_in_needed",
            temporary=True,
        )
    return account


def _json(response: httpx.Response) -> dict[str, Any]:
    kind = response.headers.get("content-type", "")
    if not kind.startswith("application/json"):
        return {}
    try:
        found = response.json()
    except ValueError:
        return {}
    return found if isinstance(found, dict) else {}


def _sign_in_again() -> ChannelError:
    return ChannelError(
        "Open the Eigent app and sign in again.",
        code="sign_in_needed",
        temporary=True,
    )


def _refusal(response: httpx.Response) -> ChannelError:
    detail = _json(response).get("detail")
    detail = detail if isinstance(detail, dict) else {}
    code = str(detail.get("code") or "")
    if response.status_code == 404 and code in {"", "whatsapp_off"}:
        # A server from before this feature knows no such address.
        return ChannelSetupError(
            "WhatsApp is not available on this Eigent server yet.",
            code="not_offered",
        )
    if response.status_code == 401 or code.startswith("device_"):
        return _sign_in_again()
    if response.status_code == 429:
        return ChannelError(
            "WhatsApp asks Eigent to slow down.",
            temporary=True,
            retry_after=_seconds(response.headers.get("retry-after")),
        )
    if response.status_code >= 500 and code != "refused":
        return ChannelError(
            "WhatsApp cannot be reached at the moment.",
            code="unreachable",
            temporary=True,
        )
    return ChannelError(
        str(detail.get("message") or "WhatsApp refused this message."),
        # Meta takes messages only within 24 hours of the person's last one.
        code="chat_closed" if code == "window_closed" else "refused",
    )


def _seconds(value: str | None) -> float:
    try:
        return max(1.0, float(value or 5))
    except ValueError:
        return 5.0


def _event(item: dict[str, Any]) -> InboundEvent:
    chat_id = str(item["chat_id"])
    if item["kind"] == "press":
        return InboundPress(
            chat_id=chat_id,
            user_id=chat_id,
            press_id=str(item["message_id"]),
            data=str(item["data"]),
            message_id=item.get("pressed_id"),
        )
    return InboundMessage(
        chat_id=chat_id,
        # A WhatsApp chat is one person, who has the same id.
        user_id=chat_id,
        user_name=str(item["user_name"]),
        message_id=str(item["message_id"]),
        text=str(item["text"]),
        sent_at=float(item["sent_at"]),
        files=tuple(
            InboundFile(str(file["id"]), str(file["name"]))
            for file in item.get("files") or ()
        ),
        unsupported=item.get("unsupported"),
    )


register(
    ChannelDefinition(
        channel="whatsapp",
        label="WhatsApp",
        create=WhatsAppAdapter,
        privacy_note=(
            "On the way to your computer they also pass through Eigent's "
            "server. It keeps them encrypted until your computer has them, "
            "for a day at most."
        ),
        available=whatsapp_available,
    )
)
