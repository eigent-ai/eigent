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
"""What a chat channel keeps on this computer.

One private file per channel, ``~/.eigent/channels/<channel>.json``: its
settings, the chats that are paired with it, and what each of them is waiting
for. The file holds the channel's credentials, so agents may not read it; see
``app.permission_policy.protected``.
"""

from __future__ import annotations

import json
import logging
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from app.auth.cli_access import write_private

logger = logging.getLogger("channels.store")

RECORD_VERSION = 1


@dataclass
class ChannelSettings:
    enabled: bool = False
    credentials: dict[str, str] = field(default_factory=dict)
    # Folders a chat may work in. The first is where a new chat starts.
    folders: list[str] = field(default_factory=list)


@dataclass
class FollowedRun:
    """A Task whose progress goes to the chat."""

    run_id: str
    project_id: str
    # The last event the chat has seen.
    cursor: int = 0
    # The message that shows progress, edited as the Task moves on.
    progress_id: str | None = None
    started_at: float = 0.0
    steps: int = 0
    # The person was told that this queued Task cannot start yet.
    told_paused: bool = False


@dataclass
class Prompt:
    """A request shown in the chat, under the short key its buttons carry."""

    run_id: str
    interaction_id: str
    kind: str
    message_id: str | None
    text: str
    # The exact action that was shown. An answer counts for this one only.
    action_digest: str | None = None
    options: list[dict[str, str]] = field(default_factory=list)


@dataclass
class OfferedFile:
    path: str
    root: str


@dataclass
class Unsent:
    """A message for a chat that took none at the time."""

    text: str
    buttons: list[dict[str, str]] = field(default_factory=list)
    # The request it shows, by its key in ``PairedChat.prompts``.
    prompt: str | None = None
    # Set for text that goes out as a file.
    file_name: str | None = None


@dataclass
class PairedChat:
    chat_id: str
    user_id: str
    name: str
    paired_at: float = field(default_factory=time.time)
    folder: str | None = None
    project_id: str | None = None
    # The Eigent account whose cloud models that Session uses, if any.
    account: str | None = None
    # Off: this chat may allow a routine file write in its Space and nothing
    # else. On: it may allow every action a Task asks about, once each.
    approve_all: bool = False
    # Messages that arrived and are not handled yet, oldest first.
    inbox: list[dict[str, Any]] = field(default_factory=list)
    runs: list[FollowedRun] = field(default_factory=list)
    prompts: dict[str, Prompt] = field(default_factory=dict)
    files: dict[str, OfferedFile] = field(default_factory=dict)
    # What the chat did not take, oldest first. Sent when the person writes.
    unsent: list[Unsent] = field(default_factory=list)


def channels_dir() -> Path:
    return Path.home() / ".eigent" / "channels"


def _known(cls: type, data: Any) -> dict[str, Any]:
    fields = cls.__dataclass_fields__  # type: ignore[attr-defined]
    return {key: value for key, value in data.items() if key in fields}


def _chat(data: dict[str, Any]) -> PairedChat:
    chat = PairedChat(**_known(PairedChat, data))
    chat.runs = [
        FollowedRun(**_known(FollowedRun, item)) for item in chat.runs
    ]
    chat.prompts = {
        key: Prompt(**_known(Prompt, item))
        for key, item in chat.prompts.items()
    }
    chat.files = {
        key: OfferedFile(**_known(OfferedFile, item))
        for key, item in chat.files.items()
    }
    chat.unsent = [Unsent(**_known(Unsent, item)) for item in chat.unsent]
    return chat


class ChannelStore:
    """The record of one channel, held in memory and written on change."""

    def __init__(self, channel: str) -> None:
        self.channel = channel
        self.settings = ChannelSettings()
        self.chats: dict[str, PairedChat] = {}
        # The account the pairings belong to, as the service names it.
        self.account: str | None = None
        # Where to read on in the service's list of updates.
        self.cursor: str | None = None
        self._load()

    @property
    def path(self) -> Path:
        return channels_dir() / f"{self.channel}.json"

    def _load(self) -> None:
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
            settings = ChannelSettings(
                **_known(ChannelSettings, data.get("settings") or {})
            )
            chats = {
                key: _chat(item)
                for key, item in (data.get("chats") or {}).items()
            }
            cursor = data.get("cursor")
            account = data.get("account")
        except FileNotFoundError:
            return
        except (OSError, ValueError, TypeError, AttributeError):
            # Fail closed: a channel whose record is unreadable stays off and
            # answers nobody until it is set up again.
            logger.warning(
                "The settings of a chat channel are unreadable",
                extra={"channel": self.channel},
            )
            return
        self.settings, self.chats = settings, chats
        self.account, self.cursor = account, cursor

    def save(self) -> None:
        write_private(
            self.path,
            json.dumps(
                {
                    "version": RECORD_VERSION,
                    "settings": asdict(self.settings),
                    "account": self.account,
                    "cursor": self.cursor,
                    "chats": {
                        key: asdict(chat) for key, chat in self.chats.items()
                    },
                },
                ensure_ascii=False,
                indent=2,
            ),
        )

    def forget(self) -> None:
        """Remove everything kept for this channel."""

        self.settings = ChannelSettings()
        self.chats = {}
        self.account = None
        self.cursor = None
        self.path.unlink(missing_ok=True)
