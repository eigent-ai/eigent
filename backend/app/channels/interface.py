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
"""What a chat channel must provide.

A chat channel lets a person reach this Brain from a chat app. The adapter
knows the chat service and nothing else: it brings messages in, sends
messages out and says who it is. Pairing, Tasks, approvals and what may be
done from a chat live in ``app.channels.conversation`` and are the same for
every service.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import AsyncIterator, Sequence
from dataclasses import dataclass, field


class ChannelError(Exception):
    """The chat service refused or could not be reached.

    ``message`` is written for the person who set the channel up. It never
    holds a credential.
    """

    def __init__(
        self,
        message: str,
        *,
        code: str = "refused",
        temporary: bool = False,
        retry_after: float | None = None,
    ) -> None:
        super().__init__(message)
        self.message = message
        # For the app, which says the common ones in the person's language.
        # ``chat_closed``: nothing reaches this chat until the person writes
        # in it again.
        self.code = code
        self.temporary = temporary
        self.retry_after = retry_after


class ChannelSetupError(ChannelError):
    """The channel cannot work until a person changes its settings."""


@dataclass(frozen=True)
class ChannelIdentity:
    """The account a channel answers as."""

    # Stays the same when the account is renamed. Pairings belong to it.
    account_id: str
    name: str
    # Opens a chat with it. ``{code}`` in ``pairing_link`` is the pairing
    # code, which the service hands back in the first message.
    link: str | None = None
    pairing_link: str | None = None


@dataclass(frozen=True)
class InboundFile:
    file_id: str
    name: str
    size: int | None = None


@dataclass(frozen=True)
class InboundMessage:
    chat_id: str
    user_id: str
    user_name: str
    message_id: str
    text: str
    sent_at: float
    # Only a chat between one person and the bot can be paired.
    is_private: bool = True
    files: tuple[InboundFile, ...] = ()
    # Something the person sent that Eigent cannot use, such as a sticker.
    unsupported: str | None = None


@dataclass(frozen=True)
class InboundPress:
    """A tap on a button under one of the channel's messages."""

    chat_id: str
    user_id: str
    press_id: str
    data: str
    message_id: str | None = None


InboundEvent = InboundMessage | InboundPress


@dataclass(frozen=True)
class UpdateBatch:
    """Events in order, and where to read on once they are recorded.

    May be empty: it then says that the service answers.
    """

    events: tuple[InboundEvent, ...]
    cursor: str | None


@dataclass(frozen=True)
class Button:
    label: str
    # At most 48 ASCII characters: services limit what a button can carry.
    data: str


@dataclass(frozen=True)
class ChannelLimits:
    text_length: int = 4000
    upload_bytes: int = 50 * 1024 * 1024
    download_bytes: int = 20 * 1024 * 1024
    # Whether a sent message can be changed later.
    can_edit: bool = True


@dataclass(frozen=True)
class CredentialField:
    """One value a person enters to set the channel up."""

    name: str
    label: str
    secret: bool = True


@dataclass
class ChannelAccess:
    """What an adapter is created with."""

    credentials: dict[str, str] = field(default_factory=dict)


class IChannelAdapter(ABC):
    """One connection to a chat service, for one account on it."""

    limits = ChannelLimits()

    @abstractmethod
    def get_channel_type(self) -> str:
        """Channel identifier (e.g. 'slack', 'telegram')."""
        ...

    @abstractmethod
    async def connect(self) -> ChannelIdentity:
        """Check the credentials and return who the channel answers as.

        Raises ``ChannelSetupError`` when a person must change something.
        """
        ...

    @abstractmethod
    def updates(self, cursor: str | None) -> AsyncIterator[UpdateBatch]:
        """Yield what people send, from ``cursor`` on, until cancelled.

        The caller records a batch before it asks for the next one, so an
        adapter confirms a batch to the service only when resumed.
        """
        ...

    @abstractmethod
    async def send_text(
        self,
        chat_id: str,
        text: str,
        *,
        buttons: Sequence[Button] = (),
    ) -> str | None:
        """Send Markdown text and return the message's id."""
        ...

    async def edit_text(
        self,
        chat_id: str,
        message_id: str,
        text: str,
        *,
        buttons: Sequence[Button] = (),
    ) -> None:
        """Replace a message this channel sent. See ``limits.can_edit``."""

        raise NotImplementedError

    async def acknowledge(self, press: InboundPress) -> None:
        """Tell the service that a tap arrived."""

        return None

    @abstractmethod
    async def send_file(self, chat_id: str, name: str, data: bytes) -> None:
        """Send one file."""
        ...

    @abstractmethod
    async def fetch_file(self, file: InboundFile) -> bytes:
        """Download a file a person sent."""
        ...

    async def expect_code(self, code: str | None) -> None:
        """A pairing code was made, or with ``None`` taken back.

        For a service that must know which computer a new chat belongs to
        before its first message can arrive.
        """

        return None

    async def forget_chat(self, chat_id: str) -> None:
        """A chat was disconnected. Delete what the service's side keeps."""

        return None

    async def close(self) -> None:
        """Release the connection."""

        return None
