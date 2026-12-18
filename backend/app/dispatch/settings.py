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
"""What the Brain resolves itself for a Task it starts.

The model comes from one of two places:

- the Eigent account this machine signed in to with ``eigent login``: the
  account's cloud models, paid with its credits (see ``app.dispatch.account``);
- the Brain's own model settings, in the process environment or
  ``~/.eigent/.env`` (``EIGENT_MODEL_*``).

A new Session uses the account when this machine is signed in, unless
``EIGENT_MODEL_SOURCE`` says otherwise, and keeps that choice for its later
Tasks. The key is never part of a ``/v1/tasks`` request.
"""

from __future__ import annotations

import hashlib
import logging
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from app.component.environment import env
from app.dispatch.account import is_signed_in, resolve_account_model

logger = logging.getLogger("dispatch.settings")

MODEL_PLATFORM_ENV = "EIGENT_MODEL_PLATFORM"
MODEL_TYPE_ENV = "EIGENT_MODEL_TYPE"
MODEL_API_KEY_ENV = "EIGENT_MODEL_API_KEY"
MODEL_API_URL_ENV = "EIGENT_MODEL_API_URL"
MODEL_SOURCE_ENV = "EIGENT_MODEL_SOURCE"

# Where a Session's model comes from.
MODEL_SOURCE_ACCOUNT = "account"
MODEL_SOURCE_OWN = "own"

# Tasks started by the Brain have no signed-in account. Their files and
# Space bindings live under this local owner.
LOCAL_OWNER_EMAIL = "local-user@localhost"

# Local endpoints take any key, but the model client refuses an empty one.
_KEYLESS_PLACEHOLDER = "not-needed"


class ModelNotConfiguredError(Exception):
    def __init__(self, missing: list[str], *, suggest_sign_in: bool = True):
        self.missing = missing
        own_settings = (
            "set "
            + ", ".join(missing)
            + " in the environment or in ~/.eigent/.env, then restart Eigent."
        )
        if suggest_sign_in:
            message = (
                "No model is set up for Tasks started without the app. To "
                "use your Eigent account's models, sign in with: eigent "
                "login. To use your own model key, " + own_settings
            )
        else:
            message = (
                "This Session uses your own model key, and it is not set "
                "up. To fix it, " + own_settings
            )
        super().__init__(message)


@dataclass(frozen=True)
class DispatchModel:
    model_platform: str
    model_type: str
    api_key: str
    api_url: str | None
    source: str = MODEL_SOURCE_OWN
    # The account's model id, for a Session that uses the account.
    model_id: str | None = None
    extra_params: dict[str, Any] | None = None


def _setting(name: str) -> str:
    return str(env(name, "") or "").strip()


def choose_model_source() -> str:
    """Where a new Session's model comes from.

    ``EIGENT_MODEL_SOURCE`` picks one (``account`` or ``own``). Otherwise the
    account is used when this machine is signed in, and the Brain's own
    model settings when it is not.
    """

    configured = _setting(MODEL_SOURCE_ENV).lower()
    if configured in {MODEL_SOURCE_ACCOUNT, MODEL_SOURCE_OWN}:
        return configured
    if configured and configured != "auto":
        logger.warning(
            "Ignoring %s=%s: use account, own or auto",
            MODEL_SOURCE_ENV,
            configured,
        )
    return MODEL_SOURCE_ACCOUNT if is_signed_in() else MODEL_SOURCE_OWN


def resolve_session_model(
    source: str | None,
    model_type: str | None = None,
    *,
    new_session: bool = False,
) -> DispatchModel:
    """The model a Task of a Session with this source runs on.

    For the account, ``model_type`` is the account's model id (see
    ``eigent models``); with none, the account's default model. This asks
    the Eigent server, so it blocks: call it off the event loop.
    """

    if source != MODEL_SOURCE_ACCOUNT:
        return resolve_dispatch_model(model_type, suggest_sign_in=new_session)
    chosen = resolve_account_model(model_type)
    return DispatchModel(
        model_platform=chosen.model.model_platform,
        model_type=chosen.model.model_type,
        api_key=chosen.api_key,
        api_url=chosen.api_url,
        source=MODEL_SOURCE_ACCOUNT,
        model_id=chosen.model.id,
        extra_params=chosen.model.extra_params,
    )


def resolve_dispatch_model(
    model_type: str | None = None, *, suggest_sign_in: bool = True
) -> DispatchModel:
    """The model a Brain-owned Task runs on with the Brain's own settings.

    ``model_type`` overrides only the model name; platform, key and endpoint
    always come from Brain settings.
    """

    platform = _setting(MODEL_PLATFORM_ENV)
    configured_type = _setting(MODEL_TYPE_ENV)
    api_key = _setting(MODEL_API_KEY_ENV)
    api_url = _setting(MODEL_API_URL_ENV) or None
    missing = []
    if not platform:
        missing.append(MODEL_PLATFORM_ENV)
    if not (model_type or configured_type):
        missing.append(MODEL_TYPE_ENV)
    if not api_key and not api_url:
        missing.append(MODEL_API_KEY_ENV)
    if missing:
        raise ModelNotConfiguredError(missing, suggest_sign_in=suggest_sign_in)
    return DispatchModel(
        model_platform=platform,
        model_type=(model_type or configured_type).strip(),
        api_key=api_key or _KEYLESS_PLACEHOLDER,
        api_url=api_url,
    )


def resolve_space_folder(space_root_path: str) -> Path:
    return Path(space_root_path).expanduser().resolve()


def space_id_for_folder(folder: Path) -> str:
    """A stable Space ID for a folder.

    The same folder is always the same Space, so its permission profile and
    approval rules carry over from one Task to the next.
    """

    digest = hashlib.sha256(
        os.path.normcase(str(folder)).encode("utf-8")
    ).hexdigest()
    return f"local-{digest[:20]}"
