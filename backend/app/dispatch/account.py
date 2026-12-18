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
"""The Eigent account's cloud models, for Tasks the Brain starts.

``eigent login`` keeps the account's sign-in in ``~/.eigent/cli/account.json``.
A Session that uses the account runs on the same cloud models as the app and
spends the account's credits. Like the app, the Brain asks the Eigent server
for the model list and for the account's model key each time a Task starts.
The key stays in memory: it is never written to disk and never part of a
``/v1/tasks`` request.
"""

from __future__ import annotations

import json
import logging
import os
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx

logger = logging.getLogger("dispatch.account")

API_PREFIX = "/api/v1"
SIGN_IN_COMMAND = "eigent login"

# The server answers account errors with HTTP 200 and a numeric code.
_TOKEN_ERROR_CODES = {11, 12, 13, 14}
_NO_CREDITS_CODES = {20}
_TRIAL_LIMIT_CODES = {22}
_BUDGET_SYNC_CODES = {23}
_TIMEOUT_SECONDS = 20.0


class AccountModelError(Exception):
    """Why the account's model cannot be used, with a stable ``code``."""

    def __init__(self, status_code: int, code: str, message: str):
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


def account_path() -> Path:
    return Path.home() / ".eigent" / "cli" / "account.json"


@dataclass
class SavedAccount:
    server_url: str
    access_token: str
    refresh_token: str = ""
    email: str | None = None


def load_saved_account() -> SavedAccount | None:
    try:
        data = json.loads(account_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    server_url = str(data.get("server_url") or "").strip().rstrip("/")
    access_token = str(data.get("access_token") or "").strip()
    if not server_url or not access_token:
        return None
    return SavedAccount(
        server_url=server_url,
        access_token=access_token,
        refresh_token=str(data.get("refresh_token") or ""),
        email=data.get("email") or None,
    )


def is_signed_in() -> bool:
    return load_saved_account() is not None


def _save_tokens(account: SavedAccount) -> None:
    """Write refreshed tokens back, keeping what else the file holds."""

    path = account_path()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    data.update(
        {
            "server_url": account.server_url,
            "access_token": account.access_token,
            "refresh_token": account.refresh_token,
            "email": account.email,
            "saved_at": time.time(),
        }
    )
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        json.dump(data, handle, indent=2)
    os.replace(tmp, path)


@dataclass(frozen=True)
class CloudModel:
    id: str
    display_name: str
    model_type: str
    model_platform: str
    min_plan_key: str = "free"
    is_default: bool = False
    extra_params: dict[str, Any] | None = None


@dataclass(frozen=True)
class AccountModel:
    """What a Task needs to run on one of the account's cloud models."""

    model: CloudModel
    api_key: str
    api_url: str | None
    # The id the caller asked for when it was retired and replaced.
    replaced_model_id: str | None = None


def _request_extra_params(capabilities: Any) -> dict[str, Any] | None:
    """The transport a model needs, as the app sends it (``api_mode``)."""

    if not isinstance(capabilities, dict):
        return None
    compatibility = capabilities.get("request_compatibility")
    if not isinstance(compatibility, dict):
        return None
    transport = compatibility.get("preferred_transport")
    if transport in {"chat_completions", "responses"}:
        return {"api_mode": transport}
    return None


def _cloud_model(item: dict[str, Any]) -> CloudModel | None:
    model_id = str(item.get("id") or "").strip()
    model_type = str(item.get("model_type") or "").strip()
    platform = str(item.get("model_platform") or "").strip()
    if not model_id or not model_type or not platform:
        return None
    return CloudModel(
        id=model_id,
        display_name=str(item.get("display_name") or model_id),
        model_type=model_type,
        model_platform=platform,
        min_plan_key=str(item.get("min_plan_key") or "free").lower(),
        is_default=bool(item.get("is_default")),
        extra_params=_request_extra_params(item.get("capabilities")),
    )


def pick_cloud_model(
    catalog: dict[str, Any], requested: str | None
) -> tuple[CloudModel, str | None]:
    """The model to use, and the retired id it replaces, if any.

    ``requested`` is a model id from ``eigent models``; its model name works
    too. With none, the account's default model is used.
    """

    models = [
        model
        for model in (
            _cloud_model(item)
            for item in catalog.get("models") or []
            if isinstance(item, dict)
        )
        if model is not None
    ]
    if not models:
        raise AccountModelError(
            503,
            "cloud_models_unavailable",
            "Your Eigent account lists no cloud models right now. Try again "
            "in a moment.",
        )
    by_id = {model.id: model for model in models}
    wanted = (requested or "").strip()
    if not wanted:
        default_id = str(catalog.get("default_model_id") or "")
        default = by_id.get(default_id) or next(
            (model for model in models if model.is_default), models[0]
        )
        return default, None
    if wanted in by_id:
        return by_id[wanted], None
    for retired in catalog.get("retired") or []:
        if not isinstance(retired, dict) or retired.get("id") != wanted:
            continue
        replacement = by_id.get(str(retired.get("replaced_by_model_id") or ""))
        if replacement is not None:
            return replacement, wanted
    lowered = wanted.lower()
    for model in models:
        if lowered in {model.model_type.lower(), model.display_name.lower()}:
            return model, None
    raise AccountModelError(
        422,
        "cloud_model_not_found",
        f"Your Eigent account has no model {wanted!r}. See the models you "
        "can use with: eigent models",
    )


class AccountServer:
    """Calls the Eigent server with the saved sign-in."""

    def __init__(
        self,
        account: SavedAccount,
        *,
        transport: httpx.BaseTransport | None = None,
        timeout: float = _TIMEOUT_SECONDS,
    ):
        self.account = account
        self._http = httpx.Client(
            base_url=account.server_url + API_PREFIX,
            headers={"X-Channel": "cli"},
            timeout=timeout,
            transport=transport,
        )

    def close(self) -> None:
        self._http.close()

    def __enter__(self) -> AccountServer:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def _send(self, method: str, path: str, **kwargs: Any) -> httpx.Response:
        try:
            return self._http.request(
                method,
                path,
                headers={
                    "Authorization": f"Bearer {self.account.access_token}"
                },
                **kwargs,
            )
        except httpx.TransportError as exc:
            raise AccountModelError(
                503,
                "account_server_unreachable",
                f"Cannot reach the Eigent server at "
                f"{self.account.server_url} ({exc}).",
            ) from exc

    @staticmethod
    def _body(response: httpx.Response) -> Any:
        try:
            return response.json()
        except ValueError:
            return None

    @classmethod
    def _code(cls, response: httpx.Response) -> int | None:
        body = cls._body(response)
        code = body.get("code") if isinstance(body, dict) else None
        if isinstance(code, int) and not isinstance(code, bool):
            return code
        return None

    def _token_rejected(self, response: httpx.Response) -> bool:
        return response.status_code == 401 or (
            response.status_code == 200
            and self._code(response) in _TOKEN_ERROR_CODES
        )

    def _refresh(self) -> bool:
        """Trade the refresh token for new tokens. False when there is none.

        A browser sign-in has no refresh token; it lasts a week.
        """

        account = self.account
        if not account.refresh_token:
            return False
        try:
            response = self._http.post(
                "/user/refresh", json={"refresh_token": account.refresh_token}
            )
        except httpx.TransportError:
            return False
        body = self._body(response)
        if (
            response.status_code != 200
            or not isinstance(body, dict)
            or not body.get("access_token")
        ):
            return False
        account.access_token = str(body["access_token"])
        account.refresh_token = str(
            body.get("refresh_token") or account.refresh_token
        )
        account.email = body.get("email") or account.email
        try:
            _save_tokens(account)
        except OSError:
            logger.warning("Could not save the refreshed Eigent sign-in")
        return True

    def get(self, path: str, **kwargs: Any) -> Any:
        response = self._send("GET", path, **kwargs)
        if self._token_rejected(response) and self._refresh():
            response = self._send("GET", path, **kwargs)
        if self._token_rejected(response):
            raise AccountModelError(
                409,
                "account_sign_in_expired",
                "Your Eigent sign-in has expired. Sign in again with: "
                + SIGN_IN_COMMAND,
            )
        if response.status_code >= 500:
            raise AccountModelError(
                503,
                "account_server_error",
                f"The Eigent server could not answer (HTTP "
                f"{response.status_code}). Try again in a moment.",
            )
        if response.status_code >= 400:
            raise AccountModelError(
                502,
                "account_server_error",
                f"The Eigent server refused the request (HTTP "
                f"{response.status_code}).",
            )
        return self._body(response)

    def catalog(self) -> dict[str, Any]:
        body = self.get("/cloud-models", params={"kind": "chat"})
        if not isinstance(body, dict) or "models" not in body:
            raise AccountModelError(
                502,
                "account_server_error",
                "The Eigent server did not return the model list.",
            )
        return body

    def model_key(self) -> tuple[str, str | None]:
        body = self.get("/user/key")
        code = body.get("code") if isinstance(body, dict) else None
        text = str(body.get("text") or "") if isinstance(body, dict) else ""
        if code in _NO_CREDITS_CODES:
            raise AccountModelError(
                402,
                "account_no_credits",
                "Your Eigent account is out of credits. Add credits or "
                "upgrade at https://www.eigent.ai/pricing",
            )
        if code in _TRIAL_LIMIT_CODES:
            raise AccountModelError(
                402,
                "account_trial_limit",
                "Your free trial usage is used up. Upgrade at "
                "https://www.eigent.ai/pricing",
            )
        if code in _BUDGET_SYNC_CODES:
            raise AccountModelError(
                503,
                "account_budget_sync",
                text
                or "Your account's billing is still updating. Try "
                "again in a moment.",
            )
        value = body.get("value") if isinstance(body, dict) else None
        if not value:
            raise AccountModelError(
                502,
                "account_key_unavailable",
                text or "The Eigent server did not return a model key.",
            )
        api_url = body.get("api_url") or None
        return str(value), (str(api_url) if api_url else None)


def resolve_account_model(
    requested: str | None,
    *,
    transport: httpx.BaseTransport | None = None,
) -> AccountModel:
    """The account's model and a fresh key for it. Blocks on the network."""

    account = load_saved_account()
    if account is None:
        raise AccountModelError(
            409,
            "account_sign_in_required",
            "This Session uses your Eigent account's models, and this "
            "machine is not signed in. Sign in with: " + SIGN_IN_COMMAND,
        )
    with AccountServer(account, transport=transport) as server:
        model, replaced = pick_cloud_model(server.catalog(), requested)
        api_key, api_url = server.model_key()
    return AccountModel(
        model=model,
        api_key=api_key,
        api_url=api_url,
        replaced_model_id=replaced,
    )


__all__ = [
    "AccountModel",
    "AccountModelError",
    "AccountServer",
    "CloudModel",
    "SavedAccount",
    "account_path",
    "is_signed_in",
    "load_saved_account",
    "pick_cloud_model",
    "resolve_account_model",
]
