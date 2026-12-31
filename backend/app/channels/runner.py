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
"""Starts the chat channels that are on, and keeps them running."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import time
from collections.abc import Callable
from typing import Any

import app.channels.telegram  # noqa: F401  registers the channel
import app.channels.whatsapp  # noqa: F401  registers the channel
from app.channels.access import set_channel_on
from app.channels.conversation import ChatService
from app.channels.interface import (
    ChannelAccess,
    ChannelError,
    ChannelIdentity,
    ChannelSetupError,
    IChannelAdapter,
)
from app.channels.pairing import PairingCode, PairingDesk
from app.channels.registry import CHANNEL_DEFINITIONS, ChannelDefinition
from app.channels.store import ChannelStore, PairedChat
from app.dispatch.settings import LOCAL_OWNER_EMAIL, resolve_space_folder
from app.utils.workspace_paths import space_folder_conflict

logger = logging.getLogger("channels.runner")

_MAX_BACKOFF_SECONDS = 60.0
_OWNER_CHECK_SECONDS = 5.0
# How long turning a channel on waits to say whether it worked.
_CONNECT_WAIT_SECONDS = 15.0

# States a person sees in Settings.
OFF = "off"
CONNECTING = "connecting"
CONNECTED = "connected"
RECONNECTING = "reconnecting"
NEEDS_ATTENTION = "needs_attention"
# Another Eigent process runs the Tasks, so it runs the channels too.
STANDING_BY = "standing_by"


class ChannelRequestError(Exception):
    """A settings change that cannot be made."""

    def __init__(self, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


class _Channel:
    """One channel: its record, its connection and what a person is told."""

    def __init__(
        self,
        definition: ChannelDefinition,
        *,
        may_run: Callable[[], bool],
        first_retry_seconds: float,
        poll_seconds: float,
    ) -> None:
        self.definition = definition
        self.store = ChannelStore(definition.channel)
        self.desk = PairingDesk()
        # One change at a time: turning on, off, or changing the settings.
        self.lock = asyncio.Lock()
        self.state = OFF
        self.problem: ChannelError | None = None
        self.identity: ChannelIdentity | None = None
        self.service: ChatService | None = None
        self._may_run = may_run
        self._first_retry = first_retry_seconds
        self._poll = poll_seconds
        self._task: asyncio.Task[None] | None = None
        self._settled = asyncio.Event()

    def turn_on(self) -> None:
        self._settled.clear()
        self._show(CONNECTING)
        self._task = asyncio.create_task(
            self._run(), name=f"channel-{self.definition.channel}"
        )

    async def turn_off(self) -> None:
        task, self._task = self._task, None
        if task is not None:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        self.desk.cancel()
        self.identity = None
        self._show(OFF)

    async def wait_until_settled(self) -> None:
        try:
            await asyncio.wait_for(
                self._settled.wait(), timeout=_CONNECT_WAIT_SECONDS
            )
        except TimeoutError:
            return

    def _show(self, state: str, problem: ChannelError | None = None) -> None:
        self.state, self.problem = state, problem
        if state != CONNECTING:
            self._settled.set()

    async def _run(self) -> None:
        channel = self.definition.channel
        adapter: IChannelAdapter | None = None
        try:
            while not self._may_run():
                self._show(STANDING_BY)
                await asyncio.sleep(_OWNER_CHECK_SECONDS)
            # Queued Tasks from this channel may start from here on.
            set_channel_on(channel, True)
            adapter = self.definition.create(
                ChannelAccess(
                    credentials=dict(self.store.settings.credentials)
                )
            )
            await self._serve(adapter)
        except ChannelError as exc:
            # Only a person can fix this. Trying again would not.
            logger.warning(
                "A chat channel stopped: %s",
                exc.message,
                extra={"channel": channel},
            )
            self._show(NEEDS_ATTENTION, exc)
        except Exception:
            logger.exception(
                "A chat channel stopped", extra={"channel": channel}
            )
            self._show(
                NEEDS_ATTENTION,
                ChannelError(
                    "Something went wrong. Turn the channel off and on again.",
                    code="internal",
                ),
            )
        finally:
            set_channel_on(channel, False)
            service, self.service = self.service, None
            if service is not None:
                await service.stop()
            if adapter is not None:
                await adapter.close()

    async def _serve(self, adapter: IChannelAdapter) -> None:
        """Connect and take in messages, until cancelled or refused."""

        delay = self._first_retry
        while True:
            try:
                if self.identity is None:
                    self._recognise(await adapter.connect())
                if self.service is None:
                    self.service = ChatService(
                        adapter,
                        self.store,
                        self.desk,
                        label=self.definition.label,
                        privacy_note=self.definition.privacy_note,
                        poll_seconds=self._poll,
                    )
                    self.service.start()
                    self._show(CONNECTED)
                async for batch in adapter.updates(self.store.cursor):
                    for event in batch.events:
                        await self.service.receive(event)
                    if batch.events or batch.cursor != self.store.cursor:
                        # Recorded together with the messages, before the
                        # next request tells the service that they arrived.
                        self.store.cursor = batch.cursor
                        self.store.save()
                    delay = self._first_retry
                    self._show(CONNECTED)
                raise ChannelError("The connection ended.", temporary=True)
            except ChannelError as exc:
                if isinstance(exc, ChannelSetupError) or not exc.temporary:
                    raise
                logger.info(
                    "A chat channel lost its connection: %s",
                    exc.message,
                    extra={"channel": self.definition.channel},
                )
                self._show(RECONNECTING, exc)
                await asyncio.sleep(exc.retry_after or delay)
                delay = min(delay * 2, _MAX_BACKOFF_SECONDS)

    def _recognise(self, identity: ChannelIdentity) -> None:
        """Pairings belong to one account on the service, not to the next."""

        if self.store.account != identity.account_id:
            if self.store.account is not None:
                self.store.chats = {}
                self.store.cursor = None
            self.store.account = identity.account_id
            self.store.save()
        self.identity = identity


class ChannelRunner:
    """Every chat channel of this Brain."""

    def __init__(
        self,
        definitions: dict[str, ChannelDefinition] | None = None,
        *,
        may_run: Callable[[], bool] | None = None,
        first_retry_seconds: float = 2.0,
        poll_seconds: float = 1.0,
    ) -> None:
        self._definitions = (
            CHANNEL_DEFINITIONS if definitions is None else definitions
        )
        self._may_run = may_run or _owns_journal
        self._first_retry = first_retry_seconds
        self._poll = poll_seconds
        self._channels: dict[str, _Channel] = {}

    def start(self) -> None:
        for name, definition in self._definitions.items():
            if not definition.available():
                continue
            channel = _Channel(
                definition,
                may_run=self._may_run,
                first_retry_seconds=self._first_retry,
                poll_seconds=self._poll,
            )
            self._channels[name] = channel
            if channel.store.settings.enabled:
                channel.turn_on()

    async def stop(self) -> None:
        channels, self._channels = list(self._channels.values()), {}
        for channel in channels:
            await channel.turn_off()

    def _channel(self, name: str) -> _Channel:
        channel = self._channels.get(name)
        if channel is None:
            raise ChannelRequestError(
                404, "channel_not_found", "Eigent has no such channel here."
            )
        return channel

    def _chat(self, channel: _Channel, chat_id: str) -> PairedChat:
        chat = channel.store.chats.get(chat_id)
        if chat is None:
            raise ChannelRequestError(
                404, "chat_not_found", "This chat is not connected."
            )
        return chat

    # -------------------------------------------------------------- reading

    def list(self) -> list[dict[str, Any]]:
        return [self.describe(name) for name in self._channels]

    def describe(self, name: str) -> dict[str, Any]:
        """What Settings shows. Never holds a credential."""

        channel = self._channel(name)
        settings = channel.store.settings
        code = channel.desk.current
        return {
            "channel": name,
            "label": channel.definition.label,
            "enabled": settings.enabled,
            "state": channel.state,
            "problem": channel.problem.message if channel.problem else None,
            "problem_code": channel.problem.code if channel.problem else None,
            "account": channel.identity.name if channel.identity else None,
            "account_link": channel.identity.link
            if channel.identity
            else None,
            "credentials": [
                {
                    "name": item.name,
                    "label": item.label,
                    "secret": item.secret,
                    "is_set": bool(settings.credentials.get(item.name)),
                }
                for item in channel.definition.credentials
            ],
            "folders": [
                {"path": folder, "problem": _folder_problem(folder)}
                for folder in settings.folders
            ],
            "pairing_expires_at": code.expires_at if code else None,
            "chats": [
                {
                    "chat_id": chat.chat_id,
                    "name": chat.name,
                    "paired_at": chat.paired_at,
                    "folder": chat.folder,
                    "approve_all": chat.approve_all,
                    "is_working": bool(chat.runs),
                }
                for chat in channel.store.chats.values()
            ],
        }

    # ------------------------------------------------------------- changing

    async def configure(
        self,
        name: str,
        *,
        enabled: bool | None = None,
        credentials: dict[str, str] | None = None,
        folders: list[str] | None = None,
    ) -> dict[str, Any]:
        """Change a channel's settings. What is left out stays as it is."""

        channel = self._channel(name)
        async with channel.lock:
            settings = channel.store.settings
            known = {item.name for item in channel.definition.credentials}
            new_credentials = dict(settings.credentials)
            for key, value in (credentials or {}).items():
                if key not in known:
                    raise ChannelRequestError(
                        422, "unknown_credential", f"Unknown setting: {key}"
                    )
                new_credentials[key] = value.strip()
            new_enabled = settings.enabled if enabled is None else enabled
            if new_enabled and not all(map(new_credentials.get, known)):
                raise ChannelRequestError(
                    422,
                    "credential_required",
                    f"Fill in every field to connect {channel.definition.label}.",
                )
            if folders is not None:
                settings.folders = _checked_folders(folders)
            restart = (
                new_enabled != settings.enabled
                or new_credentials != settings.credentials
                or (new_enabled and channel.state == NEEDS_ATTENTION)
            )
            settings.enabled = new_enabled
            settings.credentials = new_credentials
            channel.store.save()
            if restart:
                await channel.turn_off()
                if new_enabled:
                    channel.turn_on()
                    await channel.wait_until_settled()
        return self.describe(name)

    async def remove(self, name: str) -> dict[str, Any]:
        """Disconnect a channel and delete everything kept for it."""

        channel = self._channel(name)
        async with channel.lock:
            for chat_id in list(channel.store.chats):
                await self._unpair(channel, chat_id)
            await channel.turn_off()
            channel.store.forget()
        return self.describe(name)

    async def issue_code(self, name: str) -> dict[str, Any]:
        channel = self._channel(name)
        if channel.service is None or channel.identity is None:
            raise ChannelRequestError(
                409,
                "channel_not_connected",
                "Connect the channel first, then get a pairing code.",
            )
        code: PairingCode = channel.desk.issue()
        try:
            await channel.service.expect_code(code.code)
        except ChannelError as exc:
            channel.desk.cancel()
            raise ChannelRequestError(503, exc.code, exc.message) from exc
        link = channel.identity.pairing_link
        return {
            "code": code.display,
            "link": link.replace("{code}", code.code) if link else None,
            "expires_at": code.expires_at,
            "seconds_left": max(0, round(code.expires_at - time.time())),
        }

    async def cancel_code(self, name: str) -> None:
        channel = self._channel(name)
        channel.desk.cancel()
        if channel.service is not None:
            # Without a code here, one that is still known elsewhere is of
            # no use to anybody.
            with contextlib.suppress(ChannelError):
                await channel.service.expect_code(None)

    def change_chat(
        self,
        name: str,
        chat_id: str,
        *,
        approve_all: bool | None = None,
        folder: str | None = None,
    ) -> dict[str, Any]:
        channel = self._channel(name)
        chat = self._chat(channel, chat_id)
        if folder is not None:
            if folder not in channel.store.settings.folders:
                raise ChannelRequestError(
                    422,
                    "folder_not_allowed",
                    "Add this folder to the channel first.",
                )
            if folder != chat.folder:
                chat.folder, chat.project_id = folder, None
        if approve_all is not None:
            chat.approve_all = approve_all
        channel.store.save()
        return self.describe(name)

    async def unpair(self, name: str, chat_id: str) -> dict[str, Any]:
        channel = self._channel(name)
        self._chat(channel, chat_id)
        await self._unpair(channel, chat_id)
        return self.describe(name)

    async def _unpair(self, channel: _Channel, chat_id: str) -> None:
        # Works while the channel is off too: stopping a Task needs no
        # connection to the service.
        service = channel.service or ChatService(
            channel.definition.create(ChannelAccess()),
            channel.store,
            channel.desk,
            label=channel.definition.label,
            privacy_note=channel.definition.privacy_note,
        )
        await service.unpair(chat_id)


def _owns_journal() -> bool:
    from app.run_journal.instance_lock import holds_journal_instance_lock
    from app.run_journal.runtime import configured_run_journal_path

    return holds_journal_instance_lock(configured_run_journal_path())


def _folder_problem(path: str) -> str | None:
    folder = resolve_space_folder(path)
    if not folder.is_dir():
        return "not_found"
    return space_folder_conflict(folder, LOCAL_OWNER_EMAIL)


def _checked_folders(folders: list[str]) -> list[str]:
    checked: list[str] = []
    for path in folders:
        folder = str(resolve_space_folder(path))
        problem = _folder_problem(folder)
        if problem == "not_found":
            raise ChannelRequestError(
                422,
                "folder_not_found",
                f"This folder does not exist: {folder}",
            )
        if problem is not None:
            raise ChannelRequestError(
                422, problem, f"A chat cannot work in this folder: {folder}"
            )
        if folder not in checked:
            checked.append(folder)
    return checked


CHANNEL_RUNNER = ChannelRunner()
