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
"""``eigent login``, ``eigent logout`` and ``eigent models``.

``eigent login`` signs this computer in to an Eigent account through
eigent.ai in a browser. The browser comes back to a one-time local address
with a short-lived code, never with the sign-in itself. This command swaps
that code, together with a secret that never left the terminal, for the
sign-in and saves it in ``~/.eigent/cli/account.json``. ``eigent logout``
ends the sign-in on the server and removes the file.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import html
import json
import os
import secrets
import socket
import sys
import tempfile
import threading
import time
import webbrowser
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlencode, urlsplit

import click
import httpx

from eigent_cli.client import (
    ACCOUNT_TOKEN_HEADER,
    EXIT_FAILED,
    EXIT_UNREACHABLE,
    EXIT_USAGE,
    BrainClient,
    CliError,
    cli_dir,
)
from eigent_cli.main import Context, _is_console, cli, pass_context

SERVER_URL_ENV = "EIGENT_SERVER_URL"
SITE_URL_ENV = "EIGENT_SITE_URL"
DEFAULT_SERVER_URL = "https://dev.eigent.ai"
DEFAULT_SITE_URL = "https://www.eigent.ai"
API_PREFIX = "/api/v1"
MODEL_SOURCE_ENV = "EIGENT_MODEL_SOURCE"
CALLBACK_PATH = "/auth/callback"
DONE_PATH = "/auth/done"
SIGN_IN_TIMEOUT_SECONDS = 600.0
SIGN_OUT_TIMEOUT_SECONDS = 10.0
SIGN_IN_HINT = "Sign in with: eigent login"
# Plain http:// is accepted for these hosts only: this computer.
LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})

# The server answers a sign-in it does not accept with HTTP 200 and one of
# these codes: expired, not valid, cancelled.
_SIGN_IN_ENDED_CODES = {12, 13, 14}
_SIGN_IN_MISSING_CODE = 11
_EXCHANGE_FAILURES = {
    "cli_code_invalid": "That sign-in code is not valid any more: it works "
    "once, for a short time. Run eigent login again.",
    "cli_verifier_mismatch": "That sign-in was not started by this "
    "command. Run eigent login again.",
    "account_unavailable": "This Eigent account cannot sign in right now.",
}

_PLAN_RANK = {"free": 0, "plus": 1, "pro": 2, "team": 3, "enterprise": 4}


# ------------------------------------------------------------ addresses


def _checked_address(url: str, what: str) -> str:
    """``url`` without a trailing slash, if a sign-in may be sent to it.

    Anything that is not https:// is refused unless the host is this
    computer, so a sign-in never crosses a network unencrypted.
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
        raise CliError(
            f"Not a {what} address. Use the form https://host, with no "
            "user name, query or fragment.",
            EXIT_USAGE,
        )
    if parts.scheme != "https" and host not in LOCAL_HOSTS:
        raise CliError(
            f"Refusing the {what} address {parts.scheme}://{parts.netloc}: "
            "it is not https://. Plain http:// is accepted only for this "
            "computer (localhost, 127.0.0.1 or [::1]).",
            EXIT_USAGE,
        )
    return f"{parts.scheme}://{parts.netloc.lower()}{parts.path.rstrip('/')}"


def server_address(url: str) -> str:
    """The Eigent server's address, given with or without its API path."""

    value = _checked_address(url, "server")
    for suffix in (API_PREFIX, "/api"):
        if value.endswith(suffix):
            return value[: -len(suffix)]
    return value


def site_address(url: str) -> str:
    return _checked_address(url, "sign-in page")


def _confirm(question: str) -> bool:
    try:
        return click.confirm(question, default=False, err=True)
    except click.Abort:
        return False


def _confirm_destination(
    server_url: str, site_url: str | None, *, server_from_flag: bool
) -> None:
    """Never send a sign-in to a service the user did not choose.

    The default service needs no question. Any other server or sign-in page
    is named on screen and confirmed. With no terminal to ask in, the server
    must have been passed with ``--server``: an environment variable alone
    is not a choice the user made for this sign-in.
    """

    other_server = server_url != DEFAULT_SERVER_URL
    other_site = site_url is not None and site_url != DEFAULT_SITE_URL
    if not other_server and not other_site:
        return
    if _is_console(sys.stdin) and _is_console(sys.stderr):
        click.echo("This is not the default Eigent service:", err=True)
        if other_server:
            click.echo(f"  Server:        {server_url}", err=True)
        if other_site:
            click.echo(f"  Sign-in page:  {site_url}", err=True)
        click.echo("Your sign-in will be sent there.", err=True)
        if not _confirm("Continue?"):
            raise CliError("Sign-in cancelled.", EXIT_FAILED)
        return
    if other_site:
        raise CliError(
            f"{SITE_URL_ENV} points the sign-in page at {site_url}, which "
            "is not the default. Run eigent login in a terminal to confirm "
            f"it, or unset {SITE_URL_ENV}.",
            EXIT_USAGE,
        )
    if not server_from_flag:
        raise CliError(
            f"{SERVER_URL_ENV} points sign-in at {server_url}, which is not "
            "the default Eigent server. With no terminal to confirm it in, "
            f"pass it explicitly: eigent login --server {server_url}",
            EXIT_USAGE,
        )
    click.echo(f"Signing in to the Eigent server at {server_url}.", err=True)


# ------------------------------------------------------------- storage


def account_path() -> Path:
    return cli_dir() / "account.json"


def _write_private(path: Path, data: dict[str, Any]) -> None:
    """Write ``data`` so that it is never readable by others, even briefly."""

    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if os.name != "nt":
        os.chmod(path.parent, 0o700)
    # mkstemp creates the file for this user only (0600).
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(data, handle, indent=2)
        os.replace(tmp, path)
    finally:
        Path(tmp).unlink(missing_ok=True)


@dataclass
class Account:
    server_url: str
    access_token: str
    email: str | None = None
    expires_at: str | None = None

    def __repr__(self) -> str:
        # Never the sign-in itself, in a log line or a traceback.
        return f"Account(server_url={self.server_url!r}, email={self.email!r})"

    def save(self) -> None:
        _write_private(
            account_path(),
            {
                "server_url": self.server_url,
                "access_token": self.access_token,
                "email": self.email,
                "expires_at": self.expires_at,
                "saved_at": time.time(),
            },
        )


def load_account() -> Account | None:
    try:
        data = json.loads(account_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    if not data.get("access_token") or not data.get("server_url"):
        return None
    return Account(
        server_url=str(data["server_url"]),
        access_token=str(data["access_token"]),
        email=data.get("email") or None,
        expires_at=data.get("expires_at") or None,
    )


def forget_account() -> bool:
    try:
        account_path().unlink()
    except OSError:
        return False
    return True


# ------------------------------------------- which model Tasks run on


def configured_model_source() -> str:
    """``EIGENT_MODEL_SOURCE``, from the environment or ~/.eigent/.env."""

    value = os.environ.get(MODEL_SOURCE_ENV)
    if value is None:
        try:
            lines = (
                (Path.home() / ".eigent" / ".env")
                .read_text(encoding="utf-8")
                .splitlines()
            )
        except (OSError, UnicodeError):
            lines = []
        for raw in lines:
            line = raw.strip()
            if line.startswith("export "):
                line = line[len("export ") :].strip()
            key, sep, rest = line.partition("=")
            if sep and key.strip() == MODEL_SOURCE_ENV:
                value = rest.split("#", 1)[0].strip().strip("'\"")
    return (value or "").strip().lower()


def model_source_for(ctx: Context, chosen: str | None) -> str:
    """Where a new Session's model comes from: ``account`` or ``own``.

    What the user asked for, with ``--model-source`` or the setting.
    Otherwise the account when this computer is signed in. An Eigent on
    another machine gets the sign-in only when the user asked for it.
    """

    source = chosen or configured_model_source()
    if source not in ("", "auto", "account", "own"):
        raise CliError(
            f"{MODEL_SOURCE_ENV} is not usable. Set it to account, own or "
            "auto.",
            EXIT_USAGE,
        )
    if source == "own":
        return source
    signed_in = load_account() is not None
    if source == "account":
        if not signed_in:
            raise CliError(
                "You are not signed in. " + SIGN_IN_HINT, EXIT_UNREACHABLE
            )
        return source
    return "account" if signed_in and not ctx.by_address() else "own"


def no_model_hint(ctx: Context, chosen: str | None) -> str:
    """What else can run a new Session on an Eigent with no model."""

    if (chosen or configured_model_source()) == "own":
        return ""
    if load_account() is None:
        return " Or use your Eigent account's models: eigent login." + (
            " Then add --model-source account." if ctx.by_address() else ""
        )
    return (
        " Or add --model-source account to use your Eigent account's "
        "models. Your sign-in is then sent to that Eigent."
    )


def background_account_server() -> str | None:
    """The server a background Eigent started here takes sign-ins for."""

    account = load_account()
    if account is None:
        return None
    try:
        return server_address(account.server_url)
    except CliError:
        return None


def sign_in_headers(client: BrainClient) -> dict[str, str] | None:
    """This computer's sign-in, for one request that starts a Task.

    None when this computer is not signed in. The sign-in goes to the Eigent
    ``client`` is for only when nobody on the network can read it, and when
    that Eigent uses it with the server it came from and no other.
    """

    account = load_account()
    if account is None:
        return None
    try:
        signed_in_at = server_address(account.server_url)
    except CliError as exc:
        raise CliError(
            "The saved sign-in names a server address that cannot be "
            "used. " + SIGN_IN_HINT,
            EXIT_UNREACHABLE,
        ) from exc
    if not client.is_encrypted:
        raise CliError(
            f"Your Eigent sign-in was not sent: {client.base_url} is not "
            "encrypted. Use an https address or an SSH tunnel, or start a "
            "Session on that Eigent's own model with --model-source own.",
            EXIT_UNREACHABLE,
        )
    used_with = client.account_server()
    if used_with is None:
        raise CliError(
            f"The Eigent at {client.base_url} cannot run Tasks on your "
            "Eigent account. Update that Eigent, or start a Session on its "
            "own model with --model-source own.",
            EXIT_UNREACHABLE,
        )
    if used_with != signed_in_at:
        raise CliError(
            f"The Eigent at {client.base_url} uses accounts of {used_with}, "
            f"and you are signed in at {signed_in_at}. "
            + (
                f"Sign in there: eigent login --server {used_with}"
                if client.by_address
                else "If it runs in the background, restart it: eigent "
                "brain stop, then try again."
            ),
            EXIT_UNREACHABLE,
        )
    return {ACCOUNT_TOKEN_HEADER: account.access_token}


def _model_source_note() -> str:
    """What Tasks run on now that this computer is signed in."""

    if configured_model_source() == "own":
        return (
            f"{MODEL_SOURCE_ENV}=own is set, so new Sessions keep using "
            "your own model key. Remove it to use your account's models."
        )
    return (
        "New Sessions you start from the command line now run on your "
        "account's models and use its credits."
    )


# --------------------------------------------------------------- server


class SignInRejected(CliError):
    """The server did not accept the saved or offered sign-in."""

    def __init__(self) -> None:
        super().__init__(
            "Your Eigent sign-in is not valid any more. " + SIGN_IN_HINT,
            EXIT_UNREACHABLE,
        )


def _body(response: httpx.Response) -> Any:
    try:
        return response.json()
    except ValueError:
        return None


def _status_code(body: Any) -> int | None:
    code = body.get("code") if isinstance(body, dict) else None
    return code if type(code) is int else None


def _exchange_failure(body: Any) -> str | None:
    """The server's reason for refusing a sign-in code, if it named one."""

    if not isinstance(body, dict):
        return None
    detail = body.get("detail")
    candidates = [body.get("code"), body.get("error"), body.get("text")]
    if isinstance(detail, dict):
        candidates.append(detail.get("code"))
    else:
        candidates.append(detail)
    for candidate in candidates:
        if isinstance(candidate, str) and candidate in _EXCHANGE_FAILURES:
            return _EXCHANGE_FAILURES[candidate]
    return None


class AccountClient:
    """Calls the Eigent server, as the signed-in account when it has one.

    The sign-in is sent only to the address this client was made for:
    redirects are not followed, and certificates are always checked.
    """

    def __init__(
        self,
        server_url: str,
        access_token: str | None = None,
        *,
        transport: httpx.BaseTransport | None = None,
        timeout: float = 30.0,
    ):
        # Checked again here: a saved address goes through the same rule.
        self.server_url = server_address(server_url)
        self.access_token = access_token
        self._http = httpx.Client(
            base_url=self.server_url + API_PREFIX,
            headers={"X-Channel": "cli"},
            timeout=timeout,
            transport=transport,
            follow_redirects=False,
            verify=True,
        )

    def close(self) -> None:
        self._http.close()

    def __enter__(self) -> AccountClient:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def _send(
        self, method: str, path: str, *, signed: bool = True, **kwargs: Any
    ) -> httpx.Response:
        headers = {}
        if signed:
            if not self.access_token:
                raise CliError(
                    "You are not signed in. " + SIGN_IN_HINT, EXIT_UNREACHABLE
                )
            headers["Authorization"] = f"Bearer {self.access_token}"
        try:
            return self._http.request(method, path, headers=headers, **kwargs)
        except httpx.TransportError as exc:
            raise CliError(
                f"Cannot reach the Eigent server at {self.server_url} "
                f"({exc or type(exc).__name__}).",
                EXIT_UNREACHABLE,
                temporary=True,
            ) from exc

    @staticmethod
    def _rejected(response: httpx.Response) -> bool:
        if response.status_code == 401:
            return True
        if response.status_code != 200:
            return False
        code = _status_code(_body(response))
        return code in _SIGN_IN_ENDED_CODES or code == _SIGN_IN_MISSING_CODE

    def get(self, path: str, **kwargs: Any) -> Any:
        response = self._send("GET", path, **kwargs)
        if self._rejected(response):
            raise SignInRejected()
        if not 200 <= response.status_code < 300:
            raise CliError(
                f"The Eigent server answered HTTP {response.status_code} "
                f"for {path}.",
                EXIT_FAILED,
                temporary=response.status_code in {502, 503, 504},
            )
        return _body(response)

    def exchange(self, code: str, code_verifier: str) -> str | None:
        """Swap a one-time code for the sign-in. Returns when it expires."""

        response = self._send(
            "POST",
            "/cli/auth/exchange",
            signed=False,
            json={"code": code, "code_verifier": code_verifier},
        )
        body = _body(response)
        token = body.get("token") if isinstance(body, dict) else None
        if (
            response.status_code != 200
            or not isinstance(token, str)
            or not token.strip()
        ):
            raise CliError(
                self._exchange_error(response, body), EXIT_UNREACHABLE
            )
        self.access_token = token.strip()
        expires_at = body.get("expires_at")
        return str(expires_at) if expires_at else None

    def _exchange_error(self, response: httpx.Response, body: Any) -> str:
        reason = _exchange_failure(body)
        if reason:
            return reason
        if response.status_code == 404:
            return (
                f"The Eigent server at {self.server_url} does not offer "
                "command-line sign-in."
            )
        if response.status_code == 429:
            return (
                "Too many sign-in attempts. Wait a minute, then run "
                "eigent login again."
            )
        return (
            f"The Eigent server at {self.server_url} could not complete the "
            f"sign-in (HTTP {response.status_code}). Run eigent login again."
        )

    def sign_out(self) -> bool:
        """End this sign-in on the server. False if that is not confirmed."""

        try:
            response = self._send("POST", "/cli/auth/logout")
        except CliError:
            return False
        if response.status_code == 401:
            return True
        if response.status_code != 200:
            return False
        code = _status_code(_body(response))
        # Nothing is left to end when the sign-in is already not valid.
        return code in (None, 0) or code in _SIGN_IN_ENDED_CODES


def _signed_in_client(ctx: Context) -> tuple[Account, AccountClient]:
    account = load_account()
    if account is None:
        raise CliError(
            "You are not signed in. " + SIGN_IN_HINT, EXIT_UNREACHABLE
        )
    try:
        client = AccountClient(
            account.server_url,
            account.access_token,
            transport=ctx.account_transport,
        )
    except CliError as exc:
        raise CliError(
            "The saved sign-in names a server address that cannot be "
            "used. " + SIGN_IN_HINT,
            EXIT_UNREACHABLE,
        ) from exc
    return account, client


# -------------------------------------------------------------- sign-in


def code_challenge(code_verifier: str) -> str:
    """What the sign-in page is given in place of the secret itself."""

    digest = hashlib.sha256(code_verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def reply_code(query: str, state: str) -> str | None:
    """The one-time code in a sign-in reply, if the reply carries ``state``.

    A reply with no ``state``, with another sign-in's ``state`` or with no
    ``code`` belongs to something else and gives nothing. Neither does one
    that carries a sign-in itself: that is never taken from an address.
    """

    values = parse_qs(query)
    codes = values.get("code") or []
    if not _has_state(values, state) or "token" in values:
        return None
    if len(codes) != 1 or not codes[0].strip():
        return None
    return codes[0].strip()


def _has_state(values: dict[str, list[str]], state: str) -> bool:
    states = values.get("state") or []
    return len(states) == 1 and hmac.compare_digest(
        states[0].encode(), state.encode()
    )


def pasted_reply_code(text: str, state: str) -> str:
    """The one-time code in the address a browser ended on, pasted here.

    Only that address is accepted. A sign-in token is never taken from a
    pasted line: ``eigent login --with-token`` is the one way to give one.
    """

    value = text.strip()
    try:
        parts = urlsplit(value)
    except ValueError:
        parts = None
    if (
        parts is None
        or parts.scheme not in ("http", "https")
        or not parts.netloc
        or parts.path != CALLBACK_PATH
    ):
        raise CliError(
            "That is not the sign-in address. Paste the whole address "
            "your browser ended on."
        )
    code = reply_code(parts.query, state)
    if code is None:
        raise CliError(
            "That address is not a finished sign-in from this command. "
            "Open the address above, sign in, and paste the address the "
            "browser ends on."
        )
    return code


_PAGE = """<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Eigent CLI</title>
<style>body{{font-family:system-ui,sans-serif;display:flex;
justify-content:center;align-items:center;min-height:100vh;margin:0}}
main{{max-width:28rem;padding:2rem;text-align:center}}</style></head>
<body><main><h1>{title}</h1><p>{text}</p></main></body></html>
"""


class _LocalServer(HTTPServer):
    # Never share the port with another program on this computer.
    allow_reuse_address = False
    allow_reuse_port = False

    def server_bind(self) -> None:
        exclusive = getattr(socket, "SO_EXCLUSIVEADDRUSE", None)
        if exclusive is not None:
            try:
                self.socket.setsockopt(socket.SOL_SOCKET, exclusive, 1)
            except OSError:
                pass
        super().server_bind()


class SignInReceiver:
    """A one-time local address the sign-in page returns a code to.

    It listens on 127.0.0.1 only and takes one reply: the one that carries
    the random ``state`` it put in its own address, and a code. The code is
    worth nothing without ``code_verifier``, which stays in this process;
    the page is given only its hash.
    """

    def __init__(self) -> None:
        self.state = secrets.token_urlsafe(24)
        self.code_verifier = secrets.token_urlsafe(48)
        self.code: str | None = None
        self.error: str | None = None
        self._done = threading.Event()
        self._outcome: tuple[str, str] | None = None
        self._page_shown = threading.Event()
        self._lock = threading.Lock()
        receiver = self

        class Handler(BaseHTTPRequestHandler):
            # A connection that sends nothing cannot hold the listener.
            timeout = 5.0

            def do_GET(self) -> None:  # noqa: N802 - http.server API
                parts = urlsplit(self.path)
                if parts.path == DONE_PATH and receiver._outcome:
                    self._page(200, *receiver._outcome)
                    receiver._page_shown.set()
                    return
                if parts.path != CALLBACK_PATH or not receiver.reply(
                    parts.query
                ):
                    self._page(
                        400,
                        "Sign-in not accepted",
                        "This address does not belong to the sign-in your "
                        "terminal is waiting for.",
                    )
                    return
                # Leave the browser on an address with nothing in it.
                self.send_response(303)
                self.send_header("Location", DONE_PATH)
                self._common_headers(0)
                self.end_headers()

            def _page(self, status: int, title: str, text: str) -> None:
                body = _PAGE.format(
                    title=html.escape(title), text=html.escape(text)
                ).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self._common_headers(len(body))
                self.end_headers()
                self.wfile.write(body)

            def _common_headers(self, length: int) -> None:
                self.send_header("Content-Length", str(length))
                self.send_header("Cache-Control", "no-store")
                self.send_header("Referrer-Policy", "no-referrer")

            def log_message(self, *_args: Any) -> None:
                # The address carries the state and the code: never print it.
                return

        self._server = _LocalServer(("127.0.0.1", 0), Handler)
        self.port = int(self._server.server_address[1])
        self._thread = threading.Thread(
            target=self._server.serve_forever,
            kwargs={"poll_interval": 0.1},
            name="eigent-sign-in",
            daemon=True,
        )

    @property
    def callback_url(self) -> str:
        return f"http://127.0.0.1:{self.port}{CALLBACK_PATH}?" + urlencode(
            {
                "state": self.state,
                "code_challenge": code_challenge(self.code_verifier),
            }
        )

    def sign_in_url(self, site: str) -> str:
        return f"{site}/signin?" + urlencode(
            {"callbackUrl": self.callback_url}
        )

    def start(self) -> None:
        self._thread.start()

    def accept(self, code: str) -> bool:
        """Take the first code. A later one is refused."""

        with self._lock:
            if self._done.is_set():
                return False
            self.code = code
            self._done.set()
            return True

    def reply(self, query: str) -> bool:
        """Take the browser's reply. False if it is not this sign-in's."""

        code = reply_code(query, self.state)
        values = parse_qs(query)
        # A sign-in page that sends the sign-in itself, not a one-time
        # code: it is not used, not sent on, and not left in the address.
        sent_sign_in = (
            code is None
            and "token" in values
            and _has_state(values, self.state)
        )
        if code is None and not sent_sign_in:
            return False
        with self._lock:
            if self._done.is_set():
                return False
            if code is not None:
                self.code = code
                self._outcome = (
                    "Sign-in received",
                    "Go back to your terminal to finish signing in. You "
                    "can close this tab.",
                )
            else:
                self.error = (
                    "The sign-in page did not return a one-time code, so "
                    "it cannot sign in the command line. Nothing was saved."
                )
                self._outcome = (
                    "Sign-in not completed",
                    "This sign-in page cannot sign in the Eigent command "
                    "line. Go back to your terminal. You can close this "
                    "tab.",
                )
            self._done.set()
        return True

    def wait(self, timeout: float) -> str | None:
        # Short waits, so Ctrl+C works on Windows too.
        deadline = time.monotonic() + timeout
        while not self._done.is_set():
            left = deadline - time.monotonic()
            if left <= 0:
                break
            self._done.wait(min(left, 0.5))
        return self.code

    def close(self) -> None:
        # Give the browser a moment to load the page it was sent on to.
        if self._outcome is not None:
            self._page_shown.wait(2.0)
        # shutdown() waits for serve_forever(), so only after start().
        if self._thread.is_alive():
            self._server.shutdown()
        self._server.server_close()


def _open_browser(url: str) -> bool:
    try:
        return bool(webbrowser.open(url))
    except Exception:  # noqa: BLE001 - the address is printed anyway
        return False


def _read_pasted_reply(receiver: SignInReceiver) -> None:
    """Take the address from another device's browser, pasted here."""

    while True:
        try:
            line = sys.stdin.readline()
        except (OSError, ValueError):
            return
        if not line:
            return
        if not line.strip():
            continue
        try:
            code = pasted_reply_code(line, receiver.state)
        except CliError as exc:
            click.echo(exc.message, err=True)
            continue
        receiver.accept(code)
        return


def _browser_sign_in(
    ctx: Context, site: str, *, no_browser: bool
) -> tuple[str, str]:
    """Wait for the browser sign-in. Returns the code and its verifier."""

    try:
        receiver = SignInReceiver()
    except OSError as exc:
        raise CliError(
            "Cannot listen on 127.0.0.1 for the sign-in reply "
            f"({exc.strerror or exc}).",
            EXIT_FAILED,
        ) from exc
    receiver.start()
    try:
        address = receiver.sign_in_url(site)
        if ctx.as_json:
            ctx.emit({"control": "sign_in_started", "sign_in_url": address})
        opened = not no_browser and _open_browser(address)
        if not ctx.as_json:
            if opened:
                click.echo(
                    "Opened your browser to sign in to Eigent.", err=True
                )
                click.echo(
                    f"If it did not open, go to:\n  {address}", err=True
                )
            else:
                click.echo(
                    f"To sign in to Eigent, open:\n  {address}", err=True
                )
        if not opened and _is_console(sys.stdin):
            click.echo(
                "Signing in on another device? When its browser ends on a "
                "page that cannot load, paste that page's address here.",
                err=True,
            )
            threading.Thread(
                target=_read_pasted_reply,
                args=(receiver,),
                name="eigent-sign-in-paste",
                daemon=True,
            ).start()
        if not ctx.as_json:
            click.echo("Waiting for you to sign in...", err=True)
        code = receiver.wait(SIGN_IN_TIMEOUT_SECONDS)
    finally:
        receiver.close()
    if receiver.error:
        raise CliError(receiver.error, EXIT_UNREACHABLE)
    if not code:
        raise CliError(
            "No sign-in arrived in time. Run eigent login again.",
            EXIT_UNREACHABLE,
        )
    return code, receiver.code_verifier


def _token_from_stdin() -> str:
    value = sys.stdin.read().strip()
    if not value:
        raise CliError(
            "No sign-in token was given on standard input.", EXIT_USAGE
        )
    if "://" in value or any(ch.isspace() for ch in value):
        raise CliError(
            "--with-token takes a sign-in token on standard input, not an "
            "address.",
            EXIT_USAGE,
        )
    return value


@cli.command()
@click.option(
    "--server",
    help="Eigent server address, if not the Eigent service the app uses. "
    f"{SERVER_URL_ENV} sets it too, and is then confirmed on screen.",
)
@click.option(
    "--no-browser",
    is_flag=True,
    help="Only print the sign-in address; do not open a browser.",
)
@click.option(
    "--with-token",
    is_flag=True,
    help="Read a sign-in token from standard input instead of using a "
    "browser.",
)
@pass_context
def login(
    ctx: Context, server: str | None, no_browser: bool, with_token: bool
) -> None:
    """Sign in to your Eigent account.

    Opens eigent.ai in your browser. After you sign in and confirm there,
    this computer stays signed in for a week, or until "eigent logout".
    """

    if with_token and no_browser:
        raise click.UsageError(
            "--with-token and --no-browser cannot be used together."
        )
    server_url = server_address(
        server or os.environ.get(SERVER_URL_ENV) or DEFAULT_SERVER_URL
    )
    site = (
        None
        if with_token
        else site_address(os.environ.get(SITE_URL_ENV) or DEFAULT_SITE_URL)
    )
    _confirm_destination(server_url, site, server_from_flag=bool(server))

    with AccountClient(server_url, transport=ctx.account_transport) as client:
        expires_at = None
        if with_token:
            client.access_token = _token_from_stdin()
        else:
            code, code_verifier = _browser_sign_in(
                ctx, site or DEFAULT_SITE_URL, no_browser=no_browser
            )
            expires_at = client.exchange(code, code_verifier)
        try:
            user = client.get("/user")
            if not isinstance(user, dict) or not (
                user.get("email") or user.get("id") is not None
            ):
                raise SignInRejected()
            account = Account(
                server_url=server_url,
                access_token=client.access_token or "",
                email=str(user["email"]) if user.get("email") else None,
                expires_at=expires_at,
            )
            account.save()
        except (CliError, OSError) as exc:
            if not with_token:
                # Nothing is saved, so do not leave the new sign-in behind.
                client.sign_out()
            if isinstance(exc, SignInRejected):
                raise CliError(
                    f"The Eigent server at {server_url} did not accept "
                    "this sign-in. If you use another Eigent server, pass "
                    "its address with --server.",
                    EXIT_UNREACHABLE,
                ) from exc
            if isinstance(exc, OSError):
                raise CliError(
                    f"Cannot save the sign-in in {account_path()} "
                    f"({exc.strerror or exc}).",
                    EXIT_FAILED,
                ) from exc
            raise

    if ctx.as_json:
        ctx.emit(
            {
                "control": "signed_in",
                "email": account.email,
                "server_url": server_url,
                "expires_at": expires_at,
                "model_source": configured_model_source() or "auto",
            }
        )
        return
    click.echo(f"Signed in as {account.email or 'your Eigent account'}.")
    click.echo(_model_source_note())
    click.echo(
        'See your plan, credits and models with "eigent models"; pick one '
        'for a new Session with --model ID. Sign out with "eigent logout".'
    )


@cli.command()
@pass_context
def logout(ctx: Context) -> None:
    """Sign this computer out of your Eigent account.

    Ends this computer's sign-in on the Eigent server, then removes it from
    this computer. The app and your other devices stay signed in.
    """

    account = load_account()
    if account is None:
        # Clear a file that is there but cannot be used.
        forget_account()
        if ctx.as_json:
            ctx.emit({"signed_out": False, "server_signed_out": False})
        else:
            click.echo("You were not signed in.")
        return

    ended = False
    try:
        client = AccountClient(
            account.server_url,
            account.access_token,
            transport=ctx.account_transport,
            timeout=SIGN_OUT_TIMEOUT_SECONDS,
        )
    except CliError:
        # The saved address is not one a sign-in may be sent to.
        pass
    else:
        with client:
            ended = client.sign_out()
    if not forget_account() and account_path().exists():
        raise CliError(
            f"Cannot remove the saved sign-in at {account_path()}. "
            + (
                "It is ended on the Eigent server."
                if ended
                else "It may still be active on the Eigent server."
            ),
            EXIT_FAILED,
        )

    if ctx.as_json:
        ctx.emit({"signed_out": True, "server_signed_out": ended})
        return
    if ended:
        click.echo("Signed out.")
        return
    click.echo("Signed out on this computer.")
    click.echo(
        "The Eigent server could not be reached to end the sign-in, so it "
        "may still be active there until it expires.",
        err=True,
    )


def _plan_allows(required: str | None, plan: str | None) -> bool | None:
    needed = (required or "free").strip().lower()
    if needed == "free":
        return True
    current = (plan or "").strip().lower()
    if not current:
        return None
    if current == needed:
        return True
    if needed not in _PLAN_RANK or current not in _PLAN_RANK:
        return None
    return _PLAN_RANK[current] >= _PLAN_RANK[needed]


@cli.command()
@pass_context
def models(ctx: Context) -> None:
    """List your Eigent account's models, plan and credits.

    Pass an ID to "eigent run --model" to start a Session on that model.
    """

    account, client = _signed_in_client(ctx)
    with client:
        catalog = client.get("/cloud-models", params={"kind": "chat"})
        if not isinstance(catalog, dict):
            catalog = {}
        plan = None
        credits = None
        try:
            subscription = client.get("/subscription")
            if isinstance(subscription, dict):
                plan = subscription.get("plan_key")
        except SignInRejected:
            raise
        except CliError:
            pass
        try:
            balance = client.get("/user/current_credits")
            if isinstance(balance, dict):
                credits = balance.get("credits")
        except SignInRejected:
            raise
        except CliError:
            pass

    default_id = catalog.get("default_model_id")
    rows = []
    for item in catalog.get("models") or []:
        if not isinstance(item, dict) or not item.get("id"):
            continue
        rows.append(
            {
                "id": str(item["id"]),
                "display_name": str(item.get("display_name") or item["id"]),
                "min_plan_key": item.get("min_plan_key") or "free",
                "is_default": item.get("id") == default_id,
                "available": _plan_allows(item.get("min_plan_key"), plan),
            }
        )
    if ctx.as_json:
        ctx.emit(
            {
                "email": account.email,
                "plan": plan,
                "credits": credits,
                "default_model_id": default_id,
                "model_source": configured_model_source() or "auto",
                "models": rows,
            }
        )
        return

    details = [
        part
        for part in (
            f"{str(plan).capitalize()} plan" if plan else None,
            f"{credits:,} credits" if type(credits) is int else None,
        )
        if part
    ]
    click.echo(
        f"Signed in as {account.email or 'your Eigent account'}"
        + (f" ({', '.join(details)})" if details else "")
        + "."
    )
    if not rows:
        click.echo("Your account lists no models right now.")
        return
    width = max(len(row["id"]) for row in rows)
    for row in rows:
        notes = []
        if row["is_default"]:
            notes.append("default")
        if row["available"] is False:
            notes.append(f"needs {str(row['min_plan_key']).capitalize()}")
        marker = "*" if row["is_default"] else " "
        line = f"{marker} {row['id']:<{width}}  {row['display_name']}"
        click.echo(line + (f"  ({', '.join(notes)})" if notes else ""))
    if configured_model_source() == "own":
        click.echo(
            f"{MODEL_SOURCE_ENV}=own is set: new Sessions use your own "
            "model key, not these models."
        )
    else:
        click.echo("Start a Session on one with: eigent run --model ID")


__all__ = [
    "Account",
    "AccountClient",
    "SignInReceiver",
    "SignInRejected",
    "account_path",
    "code_challenge",
    "background_account_server",
    "configured_model_source",
    "forget_account",
    "load_account",
    "model_source_for",
    "no_model_hint",
    "pasted_reply_code",
    "reply_code",
    "server_address",
    "sign_in_headers",
    "site_address",
]
