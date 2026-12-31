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
"""The chat services this version of Eigent can connect to."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from app.channels.interface import (
    ChannelAccess,
    CredentialField,
    IChannelAdapter,
)


def _always() -> bool:
    return True


@dataclass(frozen=True)
class ChannelDefinition:
    channel: str
    # The service's own name, which is the same in every language.
    label: str
    create: Callable[[ChannelAccess], IChannelAdapter]
    credentials: tuple[CredentialField, ...] = ()
    # What /privacy adds when messages take a way of their own.
    privacy_note: str = ""
    # Whether this Brain offers the channel at all.
    available: Callable[[], bool] = _always


CHANNEL_DEFINITIONS: dict[str, ChannelDefinition] = {}


def register(definition: ChannelDefinition) -> None:
    CHANNEL_DEFINITIONS[definition.channel] = definition
