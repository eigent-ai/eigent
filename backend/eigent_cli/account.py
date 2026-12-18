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

Signing in lets Tasks started from the command line run on the Eigent
account's cloud models and credits, like Tasks in the app. The sign-in goes
through eigent.ai in a browser, the same page the app uses, and comes back
to this machine on a one-time local address. It is saved in
``~/.eigent/cli/account.json``, readable only by this user. The Eigent that
runs the Task reads it there and asks the server for the account's model key
when a Task starts; the key itself is never saved.
"""

from __future__ import annotations

import html
import json
import os
import secrets
import sys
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
    EXIT_FAILED,
    EXIT_UNREACHABLE,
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
SIGN_IN_TIMEOUT_SECONDS = 600.0
SIGN_IN_HINT = "Sign in with: eigent login"

# The server answers account errors with HTTP 200 and a numeric code.
_TOKEN_ERROR_CODES = {11, 12, 13, 14}

_PLAN_RANK = {"free": 0, "plus": 1, "pro": 2, "team": 3, "enterprise": 4}


# ------------------------------------------------------------- storage


def account_path() -> Path:
    return cli_dir() / "account.json"


def _write_private(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(path.parent, 0o700)
    except OSError:
        pass
    tmp = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        json.dump(data, handle, indent=2)
    os.replace(tmp, path)


def normalize_server_url(url: str) -> str:
    value = url.strip().rstrip("/")
    if not value.startswith(("http://", "https://")):
        raise CliError(f"Not a server address: {url!r}")
    # Accept the address with or without the API path.
    for suffix in (API_PREFIX, "/api"):
        if value.endswith(suffix):
            value = value[: -len(suffix)]
    return value


def default_server_url(explicit: str | None = None) -> str:
    return normalize_server_url(
        explicit or os.environ.get(SERVER_URL_ENV) or DEFAULT_SERVER_URL
    )


def site_url() -> str:
    return (os.environ.get(SITE_URL_ENV) or DEFAULT_SITE_URL).rstrip("/")


@dataclass
class Account:
    server_url: str
    access_token: str
    refresh_token: str = ""
    email: str | None = None

    def save(self) -> None:
        _write_private(
            account_path(),
            {
                "server_url": self.server_url,
                "access_token": self.access_token,
                "refresh_token": self.refresh_token,
                "email": self.email,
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
        refresh_token=str(data.get("refresh_token") or ""),
        email=data.get("email") or None,
    )


def forget_account() -> bool:
    try:
        account_path().unlink()
    except OSError:
        return False
    return True


def configured_model_source() -> str:
    """``EIGENT_MODEL_SOURCE`` as Eigent reads it: environment, then .env."""

    value = os.environ.get(MODEL_SOURCE_ENV)
    if value is None:
        try:
            lines = (
                (Path.home() / ".eigent" / ".env")
                .read_text(encoding="utf-8")
                .splitlines()
            )
        except OSError:
            lines = []
        for raw in lines:
            line = raw.strip()
            if line.startswith("export "):
                line = line[len("export ") :].strip()
            key, sep, rest = line.partition("=")
            if sep and key.strip() == MODEL_SOURCE_ENV:
                value = rest.split("#", 1)[0].strip().strip("'\"")
    return (value or "").strip().lower()


# --------------------------------------------------------------- server


class SignInRejected(CliError):
    """The server did not accept the saved or offered sign-in."""

    def __init__(self) -> None:
        super().__init__(
            "Your Eigent sign-in is not valid any more. " + SIGN_IN_HINT,
            EXIT_UNREACHABLE,
        )


class AccountClient:
    """Calls the Eigent server as the signed-in account."""

    def __init__(
        self,
        server_url: str,
        access_token: str,
        *,
        refresh_token: str = "",
        transport: httpx.BaseTransport | None = None,
        timeout: float = 30.0,
    ):
        self.server_url = normalize_server_url(server_url)
        self.access_token = access_token
        self.refresh_token = refresh_token
        self.refreshed = False
        self._http = httpx.Client(
            base_url=self.server_url + API_PREFIX,
            headers={"X-Channel": "cli"},
            timeout=timeout,
            transport=transport,
        )

    def close(self) -> None:
        self._http.close()

    def __enter__(self) -> AccountClient:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def _send(self, path: str, **kwargs: Any) -> httpx.Response:
        try:
            return self._http.get(
                path,
                headers={"Authorization": f"Bearer {self.access_token}"},
                **kwargs,
            )
        except httpx.TransportError as exc:
            raise CliError(
                f"Cannot reach the Eigent server at {self.server_url} "
                f"({exc}).",
                EXIT_UNREACHABLE,
            ) from exc

    @staticmethod
    def _rejected(response: httpx.Response) -> bool:
        if response.status_code == 401:
            return True
        if response.status_code != 200:
            return False
        try:
            body = response.json()
        except ValueError:
            return False
        code = body.get("code") if isinstance(body, dict) else None
        return isinstance(code, int) and code in _TOKEN_ERROR_CODES

    def _refresh(self) -> bool:
        if not self.refresh_token:
            return False
        try:
            response = self._http.post(
                "/user/refresh", json={"refresh_token": self.refresh_token}
            )
            body = response.json()
        except (httpx.TransportError, ValueError):
            return False
        if response.status_code != 200 or not isinstance(body, dict):
            return False
        if not body.get("access_token"):
            return False
        self.access_token = str(body["access_token"])
        self.refresh_token = str(body.get("refresh_token") or "")
        self.refreshed = True
        return True

    def get(self, path: str, **kwargs: Any) -> Any:
        response = self._send(path, **kwargs)
        if self._rejected(response) and self._refresh():
            response = self._send(path, **kwargs)
        if self._rejected(response):
            raise SignInRejected()
        if response.status_code >= 400:
            raise CliError(
                f"The Eigent server answered HTTP {response.status_code} "
                f"for {path}.",
                EXIT_FAILED,
            )
        try:
            return response.json()
        except ValueError:
            return None


def _client(ctx: Context, account: Account) -> AccountClient:
    return AccountClient(
        account.server_url,
        account.access_token,
        refresh_token=account.refresh_token,
        transport=getattr(ctx, "account_transport", None),
    )


def _signed_in_client(ctx: Context) -> tuple[Account, AccountClient]:
    account = load_account()
    if account is None:
        raise CliError(
            "You are not signed in. " + SIGN_IN_HINT, EXIT_UNREACHABLE
        )
    return account, _client(ctx, account)


def _keep_refreshed(account: Account, client: AccountClient) -> None:
    if client.refreshed:
        account.access_token = client.access_token
        account.refresh_token = client.refresh_token
        account.save()


# -------------------------------------------------------------- sign-in


def parse_sign_in_reply(text: str, state: str | None = None) -> str | None:
    """The token in a pasted reply: the address the browser ended on, or
    the token itself. None if there is none."""

    value = text.strip()
    if not value:
        return None
    if "token=" in value or "://" in value:
        query = parse_qs(urlsplit(value).query)
        if state is not None and query.get("state", [state])[0] != state:
            raise CliError(
                "That address is from another sign-in. Use the address "
                "from the sign-in this command started."
            )
        tokens = query.get("token") or query.get("code") or []
        return tokens[0].strip() if tokens and tokens[0].strip() else None
    # A token is a JWT: three dot-separated parts, no spaces.
    if value.count(".") == 2 and " " not in value:
        return value
    return None


_DONE_PAGE = """<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Eigent CLI</title>
<style>body{{font-family:system-ui,sans-serif;display:flex;
justify-content:center;align-items:center;min-height:100vh;margin:0}}
main{{max-width:28rem;padding:2rem;text-align:center}}</style></head>
<body><main><h1>{title}</h1><p>{text}</p></main></body></html>
"""


class SignInReceiver:
    """A one-time local address the sign-in page returns the token to.

    It listens on 127.0.0.1 only and accepts only a reply that carries the
    random ``state`` it put in its own address, so another page cannot sign
    this terminal in to a different account.
    """

    def __init__(self) -> None:
        self.state = secrets.token_urlsafe(24)
        self.token: str | None = None
        self._done = threading.Event()
        receiver = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:  # noqa: N802 - http.server API
                parts = urlsplit(self.path)
                query = parse_qs(parts.query)
                token = (query.get("token") or query.get("code") or [""])[0]
                if (
                    parts.path != CALLBACK_PATH
                    or query.get("state", [""])[0] != receiver.state
                    or not token
                ):
                    self._page(
                        400,
                        "Sign-in not accepted",
                        "This address does not belong to the sign-in your "
                        "terminal is waiting for.",
                    )
                    return
                self._page(
                    200,
                    "Signed in",
                    "The Eigent CLI is signed in. You can close this tab "
                    "and go back to your terminal.",
                )
                receiver.accept(token)

            def _page(self, status: int, title: str, text: str) -> None:
                body = _DONE_PAGE.format(
                    title=html.escape(title), text=html.escape(text)
                ).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_args: Any) -> None:
                # The address carries the token: never print it.
                return

        self._server = HTTPServer(("127.0.0.1", 0), Handler)
        self.port = int(self._server.server_address[1])
        self._thread = threading.Thread(
            target=self._server.serve_forever,
            name="eigent-sign-in",
            daemon=True,
        )

    @property
    def callback_url(self) -> str:
        return f"http://127.0.0.1:{self.port}{CALLBACK_PATH}?" + urlencode(
            {"state": self.state}
        )

    def sign_in_url(self, site: str) -> str:
        return f"{site}/signin?" + urlencode(
            {"callbackUrl": self.callback_url}
        )

    def start(self) -> None:
        self._thread.start()

    def accept(self, token: str) -> None:
        if not self._done.is_set():
            self.token = token
            self._done.set()

    def wait(self, timeout: float) -> str | None:
        # Short waits, so Ctrl+C works on Windows too.
        deadline = time.monotonic() + timeout
        while not self._done.is_set():
            left = deadline - time.monotonic()
            if left <= 0:
                break
            self._done.wait(min(left, 0.5))
        return self.token

    def close(self) -> None:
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
        try:
            token = parse_sign_in_reply(line, receiver.state)
        except CliError as exc:
            click.echo(exc.message, err=True)
            continue
        if token:
            receiver.accept(token)
            return
        click.echo(
            "That is not the sign-in address. Paste the whole address "
            "your browser ended on.",
            err=True,
        )


def _browser_sign_in(ctx: Context, *, no_browser: bool) -> str:
    receiver = SignInReceiver()
    receiver.start()
    try:
        address = receiver.sign_in_url(site_url())
        if ctx.as_json:
            ctx.emit({"control": "sign_in_started", "sign_in_url": address})
        opened = False
        if not no_browser:
            opened = _open_browser(address)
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
        if _is_console(sys.stdin):
            click.echo(
                "Signing in on another device? When its browser shows a page "
                "that cannot load, paste that page's address here.",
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
        token = receiver.wait(SIGN_IN_TIMEOUT_SECONDS)
    finally:
        receiver.close()
    if not token:
        raise CliError(
            "No sign-in arrived in time. Run eigent login again.",
            EXIT_UNREACHABLE,
        )
    return token


def _default_model_line(catalog: Any) -> str | None:
    if not isinstance(catalog, dict):
        return None
    default_id = catalog.get("default_model_id")
    for item in catalog.get("models") or []:
        if isinstance(item, dict) and item.get("id") == default_id:
            return str(item.get("display_name") or default_id)
    return None


@cli.command()
@click.option(
    "--server",
    envvar=SERVER_URL_ENV,
    help="Eigent server address. Default: the Eigent service the app uses.",
)
@click.option(
    "--no-browser",
    is_flag=True,
    help="Only print the sign-in address; do not open a browser.",
)
@click.option(
    "--with-token",
    is_flag=True,
    help="Read the sign-in from standard input instead: a token, or the "
    "address a browser sign-in ended on.",
)
@pass_context
def login(
    ctx: Context, server: str | None, no_browser: bool, with_token: bool
) -> None:
    """Sign in to your Eigent account, to run Tasks on its models.

    Opens eigent.ai in your browser. Once you sign in there, new Sessions
    you start with "eigent run" use your account's cloud models and
    credits, like the app. A sign-in lasts a week.
    """

    server_url = default_server_url(server)
    if with_token:
        token = parse_sign_in_reply(sys.stdin.read())
        if not token:
            raise CliError("No sign-in token was given on standard input.")
    else:
        token = _browser_sign_in(ctx, no_browser=no_browser)

    with AccountClient(
        server_url,
        token,
        transport=getattr(ctx, "account_transport", None),
    ) as client:
        try:
            user = client.get("/user")
        except SignInRejected as exc:
            raise CliError(
                f"The Eigent server at {server_url} did not accept this "
                "sign-in. If you use another Eigent server, pass its "
                "address with --server.",
                EXIT_UNREACHABLE,
            ) from exc
        try:
            catalog = client.get("/cloud-models", params={"kind": "chat"})
        except CliError:
            catalog = None
    email = user.get("email") if isinstance(user, dict) else None
    account = Account(
        server_url=server_url, access_token=token, email=email or None
    )
    account.save()

    source = configured_model_source()
    default_model = _default_model_line(catalog)
    if ctx.as_json:
        ctx.emit(
            {
                "control": "signed_in",
                "email": account.email,
                "server_url": server_url,
                "default_model_id": (catalog or {}).get("default_model_id")
                if isinstance(catalog, dict)
                else None,
                "model_source": source or "auto",
            }
        )
        return
    click.echo(f"Signed in as {account.email or 'your Eigent account'}.")
    if source == "own":
        click.echo(
            f"{MODEL_SOURCE_ENV}=own is set, so Tasks keep using your own "
            "model key. Remove it to use your account's models."
        )
        return
    click.echo(
        "New Sessions you start from the command line now run on your "
        "account's models and use its credits"
        + (f" (default: {default_model})." if default_model else ".")
    )
    click.echo('See them with "eigent models"; pick one with --model ID.')


@cli.command()
@pass_context
def logout(ctx: Context) -> None:
    """Forget this machine's Eigent sign-in.

    New Sessions then use your own model key from ~/.eigent/.env, if you
    set one. Other devices and the app stay signed in.
    """

    removed = forget_account()
    if ctx.as_json:
        ctx.emit({"signed_out": removed})
    else:
        click.echo("Signed out." if removed else "You were not signed in.")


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
    """List the models your Eigent account can run Tasks on.

    Pass an ID to "eigent run --model" to start a Session on that model.
    """

    account, client = _signed_in_client(ctx)
    with client:
        catalog = client.get("/cloud-models", params={"kind": "chat"}) or {}
        plan = None
        credits = None
        try:
            subscription = client.get("/subscription")
            if isinstance(subscription, dict):
                plan = subscription.get("plan_key")
        except CliError:
            pass
        try:
            balance = client.get("/user/current_credits")
            if isinstance(balance, dict):
                credits = balance.get("credits")
        except CliError:
            pass
        _keep_refreshed(account, client)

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
    source = configured_model_source()
    if ctx.as_json:
        ctx.emit(
            {
                "email": account.email,
                "plan": plan,
                "credits": credits,
                "default_model_id": default_id,
                "model_source": source or "auto",
                "models": rows,
            }
        )
        return

    details = [
        part
        for part in (
            f"{str(plan).capitalize()} plan" if plan else None,
            f"{credits:,} credits" if isinstance(credits, int) else None,
        )
        if part
    ]
    click.echo(
        f"Signed in as {account.email or 'your Eigent account'}"
        + (f" ({', '.join(details)})" if details else "")
        + "."
    )
    if source == "own":
        click.echo(
            f"{MODEL_SOURCE_ENV}=own is set: new Sessions use your own "
            "model key, not these."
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
    click.echo(
        '\nStart a Session on one: eigent run "..." --space DIR --model ID'
    )


__all__ = [
    "Account",
    "AccountClient",
    "SignInRejected",
    "SignInReceiver",
    "account_path",
    "configured_model_source",
    "default_server_url",
    "forget_account",
    "load_account",
    "parse_sign_in_reply",
]
