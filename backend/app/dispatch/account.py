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
"""An Eigent account's cloud models, for Tasks the Brain starts.

The channel that starts a Task is what is signed in, not the Brain. A Task
that runs on an account's models comes with that account's sign-in, in the
``X-Eigent-Account-Token`` header, and the Brain uses it for that Task: it
asks the Eigent server for the model list and for the account's model key,
and tells the server when the Task starts and stops, so the account is
charged for it (see ``app.dispatch.usage``).

- The sign-in stays in memory, for as long as a Task that came with it runs
  or waits in line. It is never written to disk and never part of an answer.
- It is sent to one Eigent server only: the one this Brain is set up with
  (``account_server``). A request cannot name another. Redirects are not
  followed and certificates are always checked.
- It has a header of its own, because ``Authorization`` is how the app signs
  this Brain in for its background work with the server. A Task from the
  command line must never change that.
- The model key stays in memory too. It is used only at the address the
  server returns with it, which must be ``https://`` or on this computer.
"""

from __future__ import annotations

import functools
import hashlib
import json
import logging
import os
import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlsplit

import httpx

logger = logging.getLogger("dispatch.account")

API_PREFIX = "/api/v1"
ACCOUNT_TOKEN_HEADER = "X-Eigent-Account-Token"
SERVER_URL_ENV = "EIGENT_SERVER_URL"
# The desktop app sets this one to the hosted server it was built for.
APP_SERVER_ENV = "EIGENT_RUN_SYNC_SERVER"
DEFAULT_SERVER_URL = "https://dev.eigent.ai"
SIGN_IN_COMMAND = "eigent login"
# Plain http:// is accepted for these hosts only: this computer.
LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})

# The server answers account errors with HTTP 200 and a numeric code:
# no sign-in, expired, not valid, cancelled.
_SIGN_IN_REFUSED_CODES = {11, 12, 13, 14}
_NO_CREDITS_CODES = {20}
_TRIAL_LIMIT_CODES = {22}
_BUDGET_SYNC_CODES = {23}
_TIMEOUT_SECONDS = 20.0
_SERVER_TEXT_LIMIT = 300


class AccountModelError(Exception):
    """Why the account's model cannot be used, with a stable ``code``."""

    def __init__(self, status_code: int, code: str, message: str):
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


# ------------------------------------------------------------ addresses


class AddressRefused(ValueError):
    """An address a sign-in or a model key is never sent to."""


def _checked_address(url: str, what: str) -> str:
    """``url`` without a trailing slash, if it passes the sign-in rule.

    The same rule as ``eigent login``: anything that is not https:// is
    refused unless the host is this computer, so neither the sign-in nor the
    model key crosses a network unencrypted.
    """

    value = url.strip()
    try:
        parts = urlsplit(value)
        host = (parts.hostname or "").lower()
        _port = parts.port
    except ValueError:
        parts, host = None, ""
    if (
        parts is None
        or parts.scheme not in ("http", "https")
        or not host
        or parts.username is not None
        or parts.password is not None
        or parts.query
        or parts.fragment
    ):
        raise AddressRefused(
            f"it is not a {what} address of the form https://host, with no "
            "user name, query or fragment."
        )
    if parts.scheme != "https" and host not in LOCAL_HOSTS:
        raise AddressRefused(
            f"the {what} address {parts.scheme}://{parts.netloc} is not "
            "https://. Plain http:// is accepted only for this computer "
            "(localhost, 127.0.0.1 or [::1])."
        )
    return f"{parts.scheme}://{parts.netloc.lower()}{parts.path.rstrip('/')}"


def server_address(url: str) -> str:
    """The Eigent server's address, given with or without its API path."""

    value = _checked_address(url, "server")
    for suffix in (API_PREFIX, "/api"):
        if value.endswith(suffix):
            return value[: -len(suffix)]
    return value


def model_address(url: str) -> str:
    """Where the account's model key is used: the address the server gave."""

    return _checked_address(url, "model service")


@functools.cache
def _configured_server() -> str:
    """The Eigent server this Brain is set up with, settled once.

    Read from the process environment only. ``env()`` also answers with
    values a single request supplies, and a request must not be able to name
    the server a sign-in goes to.
    """

    for name in (SERVER_URL_ENV, APP_SERVER_ENV):
        value = os.environ.get(name, "").strip()
        if value:
            return value
    return DEFAULT_SERVER_URL


def account_server() -> str | None:
    """Where this Brain takes an account's sign-in, or None if nowhere.

    ``GET /health`` states it, so a channel can tell before it sends a
    sign-in whether it is one for this server.
    """

    try:
        return server_address(_configured_server())
    except AddressRefused:
        return None


# ------------------------------------------------------------- sign-in


@dataclass(frozen=True)
class SignIn:
    """The account sign-in one request carried."""

    # Never in a log line or a traceback.
    access_token: str = field(repr=False)


def request_sign_in(headers: Mapping[str, str]) -> SignIn | None:
    value = (headers.get(ACCOUNT_TOKEN_HEADER) or "").strip()
    return SignIn(value) if value else None


def sign_in_required() -> AccountModelError:
    return AccountModelError(
        409,
        "account_sign_in_required",
        "This Session uses an Eigent account's models, and the request came "
        "without a sign-in. Sign in with: " + SIGN_IN_COMMAND,
    )


def _server_for(sign_in: SignIn | None) -> str:
    """The server the sign-in may be sent to. Raises before anything is."""

    if sign_in is None:
        raise sign_in_required()
    try:
        return server_address(_configured_server())
    except AddressRefused as exc:
        raise AccountModelError(
            409,
            "account_server_not_allowed",
            f"This Eigent cannot use an Eigent account: {exc} Nothing was "
            f"sent. Correct {SERVER_URL_ENV} where this Eigent runs, then "
            "restart it.",
        ) from exc


def _digest(*parts: str) -> str:
    return hashlib.sha256(json.dumps(parts).encode()).hexdigest()


# --------------------------------------------------------------- models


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
    # Never in a log line or a traceback.
    api_key: str = field(repr=False)
    api_url: str
    # The account and its server, as a digest: a Session stays on one.
    account_id: str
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


def _replacement(
    catalog: dict[str, Any], by_id: dict[str, CloudModel], wanted: str
) -> CloudModel | None:
    """The model that replaced a retired id, following renames in turn."""

    replaced_by = {
        str(retired.get("id")): str(retired.get("replaced_by_model_id") or "")
        for retired in catalog.get("retired") or []
        if isinstance(retired, dict) and retired.get("id")
    }
    seen = {wanted}
    current = replaced_by.get(wanted)
    while current and current not in seen:
        if current in by_id:
            return by_id[current]
        seen.add(current)
        current = replaced_by.get(current)
    return None


def pick_cloud_model(
    catalog: dict[str, Any], requested: str | None, *, pinned: bool = False
) -> tuple[CloudModel, str | None]:
    """The model to use, and the retired id it replaces, if any.

    ``requested`` is a model id from ``eigent models``; its model name works
    too. With none, the account's default model is used. ``pinned`` says the
    id is the one an existing Session started on, which the caller cannot
    change.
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
    replacement = _replacement(catalog, by_id, wanted)
    if replacement is not None:
        return replacement, wanted
    lowered = wanted.lower()
    for model in models:
        if lowered in {model.model_type.lower(), model.display_name.lower()}:
            return model, None
    if pinned:
        raise AccountModelError(
            422,
            "cloud_model_not_found",
            f"This Session started on the model {wanted!r}, which your "
            "Eigent account no longer has. Start a new Session to use "
            "another model. See the models you can use with: eigent models",
        )
    raise AccountModelError(
        422,
        "cloud_model_not_found",
        f"Your Eigent account has no model {wanted!r}. See the models you "
        "can use with: eigent models",
    )


# --------------------------------------------------------------- server


def _body(response: httpx.Response) -> Any:
    try:
        return response.json()
    except ValueError:
        return None


def _code(body: Any) -> int | None:
    code = body.get("code") if isinstance(body, dict) else None
    if type(code) is int:
        return code
    if isinstance(code, str) and code.strip().isdigit():
        return int(code)
    return None


class AccountServer:
    """Calls the Eigent server with an account's sign-in.

    ``server_url`` has passed ``server_address``. The sign-in goes to that
    address and nowhere else: a redirect is an error, not a new destination.
    """

    def __init__(
        self,
        server_url: str,
        access_token: str,
        *,
        transport: httpx.BaseTransport | None = None,
        timeout: float = _TIMEOUT_SECONDS,
    ):
        self.server_url = server_url
        self._access_token = access_token
        self._http = httpx.Client(
            base_url=server_url + API_PREFIX,
            headers={"X-Channel": "cli"},
            timeout=timeout,
            transport=transport,
            follow_redirects=False,
            verify=True,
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
                headers={"Authorization": f"Bearer {self._access_token}"},
                **kwargs,
            )
        except (httpx.HTTPError, httpx.InvalidURL) as exc:
            raise AccountModelError(
                503,
                "account_server_unreachable",
                f"Cannot reach the Eigent server at {self.server_url} "
                f"({str(exc) or type(exc).__name__}).",
            ) from exc

    @staticmethod
    def _sign_in_refused(response: httpx.Response) -> bool:
        return response.status_code == 401 or (
            response.status_code == 200
            and _code(_body(response)) in _SIGN_IN_REFUSED_CODES
        )

    def _text(self, body: Any) -> str:
        """The server's own words for a refusal, when they are safe to show."""

        text = body.get("text") if isinstance(body, dict) else None
        if not isinstance(text, str) or self._access_token in text:
            return ""
        return text.strip()[:_SERVER_TEXT_LIMIT]

    def get(self, path: str, **kwargs: Any) -> Any:
        return self._checked(self._send("GET", path, **kwargs))

    def put(self, path: str, **kwargs: Any) -> Any:
        return self._checked(self._send("PUT", path, **kwargs))

    def _checked(self, response: httpx.Response) -> Any:
        if self._sign_in_refused(response):
            raise AccountModelError(
                409,
                "account_sign_in_expired",
                "Your Eigent sign-in has expired or was signed out. Sign in "
                "again with: " + SIGN_IN_COMMAND,
            )
        status = response.status_code
        if 300 <= status < 400:
            raise AccountModelError(
                502,
                "account_server_error",
                f"The Eigent server at {self.server_url} answered with a "
                "redirect, which is not followed with your sign-in.",
            )
        if status >= 500:
            raise AccountModelError(
                503,
                "account_server_error",
                f"The Eigent server could not answer (HTTP {status}). Try "
                "again in a moment.",
            )
        if status >= 400:
            raise AccountModelError(
                502,
                "account_server_error",
                f"The Eigent server refused the request (HTTP {status}).",
            )
        return _body(response)

    def account_id(self) -> str:
        """Whose sign-in this is, by the server's word, as a digest."""

        body = self.get("/user")
        email = body.get("email") if isinstance(body, dict) else None
        if not isinstance(email, str) or not email.strip():
            raise AccountModelError(
                502,
                "account_server_error",
                "The Eigent server did not say whose sign-in this is.",
            )
        return _digest("account", self.server_url, email.strip().lower())

    def catalog(self) -> dict[str, Any]:
        body = self.get("/cloud-models", params={"kind": "chat"})
        if not isinstance(body, dict) or "models" not in body:
            raise AccountModelError(
                502,
                "account_server_error",
                "The Eigent server did not return the model list.",
            )
        return body

    def model_key(self) -> tuple[str, str]:
        """The account's model key and the address it is used at."""

        body = self.get("/user/key")
        code = _code(body)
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
                self._text(body)
                or "Your account's billing is still updating. Try again in "
                "a moment.",
            )
        value = body.get("value") if isinstance(body, dict) else None
        if not isinstance(value, str) or not value.strip():
            raise AccountModelError(
                502,
                "account_key_unavailable",
                self._text(body)
                or "The Eigent server did not return a model key.",
            )
        api_url = body.get("api_url") if isinstance(body, dict) else None
        # The key is only good at the address the server names. With none,
        # or with one that fails the rule, it is used nowhere.
        try:
            if not isinstance(api_url, str) or not api_url.strip():
                raise AddressRefused("it did not come with one.")
            return value.strip(), model_address(api_url)
        except AddressRefused as exc:
            raise AccountModelError(
                502,
                "account_model_address_not_allowed",
                f"The Eigent server at {self.server_url} returned a model "
                f"service address that cannot be used: {exc} Nothing was "
                "sent to it.",
            ) from exc


# ---------------------------------------------------------------- usage

# The id the Brain gives a command line Session: "cli-" and a UUID.
_SESSION_ID = re.compile(
    r"cli-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
)


@dataclass(frozen=True)
class AccountUsage:
    """Reports the Tasks of a Session to the account they run on.

    The account is charged from these reports (see ``app.dispatch.usage``).
    A report holds the Session's id, whether a Task is running or has
    stopped, and the model: no prompt, answer or file.
    """

    server_url: str
    # Never in a log line or a traceback.
    access_token: str = field(repr=False)
    transport: httpx.BaseTransport | None = field(
        default=None, repr=False, compare=False
    )

    def report(
        self,
        session_id: str,
        status: str,
        *,
        model_platform: str,
        model_type: str,
    ) -> int:
        """Send one report. Returns the credits it charged. Blocks."""

        if not _SESSION_ID.fullmatch(session_id):
            raise ValueError("Only a command line Session is reported.")
        if status not in {"ongoing", "done"}:
            raise ValueError("A report is ongoing or done.")
        with AccountServer(
            self.server_url, self.access_token, transport=self.transport
        ) as server:
            body = server.put(
                f"/cli/usage/{session_id}",
                json={
                    "status": status,
                    "model_platform": model_platform,
                    "model_type": model_type,
                },
            )
        charged = body.get("credits_charged") if isinstance(body, dict) else 0
        return charged if type(charged) is int else 0


def account_usage(
    sign_in: SignIn | None, *, transport: httpx.BaseTransport | None = None
) -> AccountUsage:
    """Where to report a Task that came with this sign-in."""

    server_url = _server_for(sign_in)
    assert sign_in is not None
    return AccountUsage(server_url, sign_in.access_token, transport)


def resolve_account_model(
    sign_in: SignIn | None,
    requested: str | None,
    *,
    pinned: bool = False,
    transport: httpx.BaseTransport | None = None,
) -> AccountModel:
    """The account's model and a fresh key for it. Blocks on the network."""

    server_url = _server_for(sign_in)
    assert sign_in is not None
    with AccountServer(
        server_url, sign_in.access_token, transport=transport
    ) as server:
        account_id = server.account_id()
        model, replaced = pick_cloud_model(
            server.catalog(), requested, pinned=pinned
        )
        api_key, api_url = server.model_key()
    if replaced:
        logger.info(
            "The model %s was replaced by %s on this account",
            replaced,
            model.id,
        )
    return AccountModel(
        model=model,
        api_key=api_key,
        api_url=api_url,
        account_id=account_id,
        replaced_model_id=replaced,
    )


__all__ = [
    "ACCOUNT_TOKEN_HEADER",
    "AccountModel",
    "AccountModelError",
    "AccountServer",
    "AccountUsage",
    "AddressRefused",
    "CloudModel",
    "SignIn",
    "account_server",
    "account_usage",
    "model_address",
    "pick_cloud_model",
    "request_sign_in",
    "resolve_account_model",
    "server_address",
    "sign_in_required",
]
