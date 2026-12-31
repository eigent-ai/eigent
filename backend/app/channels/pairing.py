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
"""One-time codes that connect a chat to this computer.

A paired chat can start Tasks here, so a chat is served only after the person
at the computer made a code and sent it from that chat. A code works once, for
a few minutes, and lives in memory only.
"""

from __future__ import annotations

import hmac
import secrets
import time
from collections.abc import Callable
from dataclasses import dataclass, field

CODE_LIFETIME_SECONDS = 600.0
# No letters or digits that look alike.
_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
_CODE_LENGTH = 10
# Wrong codes one chat may send before it is ignored for a while, and wrong
# codes from all chats together that end the current code.
_TRIES_PER_CHAT = 5
_TRIES_PER_CODE = 20
_LOCKOUT_SECONDS = 900.0
_MAX_TRACKED_CHATS = 1000


@dataclass(frozen=True)
class PairingCode:
    code: str
    expires_at: float

    @property
    def display(self) -> str:
        half = _CODE_LENGTH // 2
        return f"{self.code[:half]}-{self.code[half:]}"


@dataclass
class _Tries:
    since: float
    count: int = 0


def looks_like_code(text: str) -> bool:
    code = normalize_code(text)
    return len(code) == _CODE_LENGTH and all(c in _ALPHABET for c in code)


def normalize_code(text: str) -> str:
    return "".join(text.split()).replace("-", "").upper()


@dataclass
class PairingDesk:
    clock: Callable[[], float] = time.time
    _code: PairingCode | None = None
    _wrong: int = 0
    _tries: dict[str, _Tries] = field(default_factory=dict)

    @property
    def current(self) -> PairingCode | None:
        if self._code is not None and self.clock() >= self._code.expires_at:
            self._code = None
        return self._code

    def issue(self) -> PairingCode:
        """Make a new code. An earlier one stops working."""

        self._code = PairingCode(
            code="".join(
                secrets.choice(_ALPHABET) for _ in range(_CODE_LENGTH)
            ),
            expires_at=self.clock() + CODE_LIFETIME_SECONDS,
        )
        self._wrong = 0
        return self._code

    def cancel(self) -> None:
        self._code = None

    def is_locked_out(self, chat_id: str) -> bool:
        tries = self._tries.get(chat_id)
        if tries is None:
            return False
        if self.clock() - tries.since >= _LOCKOUT_SECONDS:
            del self._tries[chat_id]
            return False
        return tries.count >= _TRIES_PER_CHAT

    def redeem(self, chat_id: str, text: str) -> bool:
        """Use up the code if ``text`` is it."""

        if self.is_locked_out(chat_id):
            return False
        current = self.current
        if current is not None and hmac.compare_digest(
            normalize_code(text).encode(), current.code.encode()
        ):
            self._code = None
            self._tries.pop(chat_id, None)
            return True
        if len(self._tries) >= _MAX_TRACKED_CHATS:
            self._tries.pop(next(iter(self._tries)))
        self._tries.setdefault(chat_id, _Tries(self.clock())).count += 1
        self._wrong += 1
        if self._wrong >= _TRIES_PER_CODE:
            self._code = None
        return False
