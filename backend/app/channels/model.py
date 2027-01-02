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
"""The model that Tasks from a chat run on.

A person chooses it in the app. Without a choice the Brain's own settings
apply, the ``EIGENT_MODEL_*`` ones that ``eigent run`` uses.

No key is written down here. A model of the person's own is named by a
reference that the desktop app resolves for each Task, and the key of an
Eigent cloud model is handed over by the app after each start and kept in
memory only.
"""

from __future__ import annotations

import json
import logging
from dataclasses import asdict, dataclass, field, replace
from pathlib import Path
from typing import Any

from app.auth.cli_access import write_private
from app.dispatch.settings import (
    DispatchModel,
    ModelNotConfiguredError,
    resolve_dispatch_model,
)
from app.model.local_model_configuration import ModelCredentialReference

logger = logging.getLogger("channels.model")


@dataclass(frozen=True)
class ChatModel:
    # What the app calls this choice, to show it again later.
    choice: str
    label: str
    platform: str
    model_type: str
    # The signed-in account that made the choice.
    account: str | None = None
    api_url: str | None = None
    extra_params: dict[str, Any] = field(default_factory=dict)
    model_config: dict[str, Any] = field(default_factory=dict)
    credential: dict[str, Any] | None = None
    api_key: str | None = field(default=None, repr=False)

    @property
    def needs_key(self) -> bool:
        """The app has not handed the key over since Eigent started."""

        return self.credential is None and not self.api_key


class ChatModelKeyNeededError(Exception):
    """The app must be open once before chats can use this model."""


_chosen: ChatModel | None = None
_loaded_from: Path | None = None


def _path() -> Path:
    from app.channels.store import channels_dir

    # Not named like a channel's record: "model" is no channel.
    return channels_dir() / "chat-model.json"


def chosen_model() -> ChatModel | None:
    global _chosen, _loaded_from
    path = _path()
    if _loaded_from != path:
        _chosen, _loaded_from = _read(path), path
    return _chosen


def _read(path: Path) -> ChatModel | None:
    try:
        return ChatModel(**json.loads(path.read_text(encoding="utf-8")))
    except FileNotFoundError:
        return None
    except (OSError, ValueError, TypeError):
        logger.warning("The model for chats is unreadable")
        return None


def choose_model(model: ChatModel | None) -> None:
    """Remember the choice, or go back to the Brain's own settings."""

    global _chosen, _loaded_from
    path = _path()
    if model is None:
        path.unlink(missing_ok=True)
    else:
        record = asdict(replace(model, api_key=None))
        write_private(path, json.dumps(record, ensure_ascii=False, indent=2))
    _chosen, _loaded_from = model, path


def resolve_chat_model() -> DispatchModel:
    model = chosen_model()
    if model is None:
        return resolve_dispatch_model()
    if model.needs_key:
        raise ChatModelKeyNeededError
    return DispatchModel(
        model_platform=model.platform,
        model_type=model.model_type,
        api_key=model.api_key or "",
        api_url=model.api_url,
        credential=(
            ModelCredentialReference(**model.credential)
            if model.credential
            else None
        ),
        extra_params=dict(model.extra_params),
        model_config=dict(model.model_config),
    )


def chat_model_account() -> str | None:
    """The Eigent account that pays for Tasks from a chat, if one does."""

    model = chosen_model()
    if model is None or model.credential is not None:
        return None
    return model.account


def describe_model() -> dict[str, Any]:
    """What Settings shows. Never holds a key or an address."""

    model = chosen_model()
    if model is not None:
        return {
            "configured": True,
            "choice": model.choice,
            "account": model.account,
            "label": model.label,
            "needs_key": model.needs_key,
        }
    try:
        own = resolve_dispatch_model()
    except ModelNotConfiguredError:
        return {
            "configured": False,
            "choice": None,
            "account": None,
            "label": None,
            "needs_key": False,
        }
    return {
        "configured": True,
        "choice": None,
        "account": None,
        "label": own.model_type,
        "needs_key": False,
    }
