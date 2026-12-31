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
"""Find the local Brain and talk to its Run API."""

from __future__ import annotations

import hmac
import ipaddress
import json
import os
import secrets
import sys
from collections.abc import Generator, Iterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx

from eigent_cli.discovery import CHALLENGE_HEADER, PROOF_HEADER, instance_proof

CLI_TOKEN_HEADER = "X-Eigent-CLI-Token"
BRAIN_URL_ENV = "EIGENT_BRAIN_URL"
CLI_TOKEN_ENV = "EIGENT_CLI_TOKEN"
# Carries the Eigent account a Task runs on. Not Authorization: the app signs
# its Eigent in to the server with that one.
ACCOUNT_TOKEN_HEADER = "X-Eigent-Account-Token"
BRAIN_ACCESS_TOKEN_HEADER = "X-Eigent-Brain-Token"
BRAIN_ACCESS_TOKEN_ENV = "EIGENT_BRAIN_ACCESS_TOKEN"

# Versions of docs/channel-protocol.md this command line can work with.
MIN_PROTOCOL_VERSION = 1
MAX_PROTOCOL_VERSION = 1

# Exit codes. Click uses 2 for usage errors.
EXIT_COMPLETED = 0
EXIT_FAILED = 1
EXIT_USAGE = 2
EXIT_WAITING = 3
EXIT_CANCELLED = 4
EXIT_DEADLINE = 5
EXIT_INTERRUPTED = 6
EXIT_UNREACHABLE = 7

TERMINAL_STATUS_EXIT = {
    "completed": EXIT_COMPLETED,
    "failed": EXIT_FAILED,
    "cancelled": EXIT_CANCELLED,
    "timed_out": EXIT_DEADLINE,
}

# Refusals about the Eigent sign-in a Task would run on. They exit like
# other sign-in problems, and "eigent login" is what fixes them.
ACCOUNT_SIGN_IN_CODES = frozenset(
    {
        "account_sign_in_required",
        "account_sign_in_expired",
        "account_server_not_allowed",
        "account_server_unreachable",
    }
)

ENABLE_HINT = (
    "turn on Command line access in the app's Settings > General (or set "
    "EIGENT_CLI_ACCESS=1 in your environment or in ~/.eigent/.env) and "
    "restart Eigent."
)


class CliError(Exception):
    def __init__(
        self,
        message: str,
        exit_code: int = EXIT_FAILED,
        *,
        temporary: bool = False,
        code: str | None = None,
    ):
        super().__init__(message)
        self.message = message
        self.exit_code = exit_code
        # No answer, or Eigent could not answer just now: the same request
        # may work if sent again.
        self.temporary = temporary
        # The stable code of Eigent's refusal, when it gave one.
        self.code = code


class NoRunningEigent(CliError):
    """No published instance and no explicit address or token to honor."""


def cli_dir() -> Path:
    return Path.home() / ".eigent" / "cli"


@dataclass(frozen=True)
class Connection:
    base_url: str
    pid: int
    token: str = field(repr=False)

    def probe(self, timeout: float = 3.0) -> httpx.Request:
        return httpx.Request(
            "GET",
            f"{self.base_url}/health",
            headers={CHALLENGE_HEADER: secrets.token_hex(32)},
            extensions={"timeout": httpx.Timeout(timeout).as_dict()},
        )

    def verify(self, reply: httpx.Response) -> None:
        challenge = reply.request.headers[CHALLENGE_HEADER]
        expected = instance_proof(
            self.token, challenge, self.pid, reply.request.url.port or 80
        )
        proof = reply.headers.get(PROOF_HEADER, "")
        if reply.status_code != 200 or not hmac.compare_digest(
            proof.encode(), expected.encode()
        ):
            raise CliError(
                "Cannot verify the running local Eigent. Restart Eigent and try again.",
                EXIT_UNREACHABLE,
            )


@dataclass(frozen=True)
class AddressConnection:
    """An Eigent reached by its address, on this machine or another one.

    It is opened with the access token of that Eigent
    (``EIGENT_BRAIN_ACCESS_TOKEN`` there). The CLI token and the files under
    ``~/.eigent/cli`` belong to the Eigent on this computer and are never
    used for it.
    """

    base_url: str
    access_token: str = field(repr=False)

    @property
    def sends_token_unencrypted(self) -> bool:
        url = httpx.URL(self.base_url)
        return url.scheme == "http" and not _is_loopback_host(url.host)

    def probe(self, timeout: float = 3.0) -> httpx.Request:
        return httpx.Request(
            "GET",
            f"{self.base_url}/health",
            extensions={"timeout": httpx.Timeout(timeout).as_dict()},
        )

    def verify(self, reply: httpx.Response) -> None:
        """Make sure an Eigent answers before the token is sent to it."""

        body = _health_body(reply)
        if (
            reply.status_code != 200
            or not isinstance(body, dict)
            or body.get("service") != "eigent"
        ):
            raise CliError(
                f"{self.base_url} did not answer like an Eigent. Check the "
                "address.",
                EXIT_UNREACHABLE,
            )


def _is_loopback_host(host: str) -> bool:
    if host.lower() == "localhost":
        return True
    try:
        return ipaddress.ip_address(host.strip("[]")).is_loopback
    except ValueError:
        return False


def process_is_alive(pid: int) -> bool:
    """Whether a process with this id exists. Never signals the process."""

    if pid <= 0:
        return False
    if sys.platform == "win32":
        # os.kill(pid, 0) would terminate the process on Windows.
        import ctypes
        from ctypes import wintypes

        process_query_limited_information = 0x1000
        error_access_denied = 5
        still_active = 259
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.OpenProcess.restype = wintypes.HANDLE
        handle = kernel32.OpenProcess(
            process_query_limited_information, False, pid
        )
        if not handle:
            return ctypes.get_last_error() == error_access_denied
        try:
            exit_code = wintypes.DWORD()
            if not kernel32.GetExitCodeProcess(
                handle, ctypes.byref(exit_code)
            ):
                return True
            return exit_code.value == still_active
        finally:
            kernel32.CloseHandle(handle)
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except OSError:
        # EPERM: it exists but belongs to another user.
        return True
    return True


def _read_brain_info() -> dict[str, Any] | None:
    """The address the running Eigent published, if that Eigent still runs.

    A process that was killed (the app's backend on Windows, a crash) cannot
    remove its file, so a file whose process is gone counts as absent.
    """

    try:
        info = json.loads(
            (cli_dir() / "brain.json").read_text(encoding="utf-8")
        )
    except (OSError, ValueError):
        return None
    if not isinstance(info, dict):
        return None
    pid = info.get("pid")
    if (
        type(pid) is not int
        or not 0 < pid <= 0x7FFFFFFF
        or not process_is_alive(pid)
    ):
        return None
    return info


def _read_token_file() -> str | None:
    try:
        token = (cli_dir() / "token").read_text(encoding="utf-8").strip()
    except (OSError, UnicodeError):
        return None
    return token or None


def _published_base_url(info: dict[str, Any]) -> str:
    """The address of the Eigent on this computer, from what it published."""

    host = info.get("host")
    port = info.get("port")
    # Connect to a numeric loopback address even on a wildcard listener.
    if host in ("127.0.0.1", "localhost", "0.0.0.0"):  # nosec B104
        host = "127.0.0.1"
    elif host in ("::1", "::"):
        host = "[::1]"
    else:
        raise CliError("Eigent must be running locally.", EXIT_UNREACHABLE)
    if type(port) is not int or not 1 <= port <= 65535:
        raise CliError("Invalid local Eigent port.", EXIT_UNREACHABLE)
    return f"http://{host}:{port}"


def _names_published_eigent(requested: str, info: dict[str, Any]) -> bool:
    try:
        base_url = _published_base_url(info)
    except CliError:
        return False
    return requested in (base_url, base_url + "/")


def targets_address(url: str | None = None) -> bool:
    """Whether the address is one to open with an access token.

    True for any address but the one the Eigent on this computer published.
    Reads no token and sends nothing.
    """

    requested = url or os.environ.get(BRAIN_URL_ENV)
    if not requested:
        return False
    info = _read_brain_info()
    return info is None or not _names_published_eigent(requested, info)


def _read_access_token(token_file: str | None) -> str:
    """The access token, from a file the user named or from the environment.

    It is never taken from a command-line value: that would leave it in the
    shell history and in the process list.
    """

    if token_file:
        try:
            token = Path(token_file).read_text(encoding="utf-8").strip()
        except (OSError, UnicodeError) as exc:
            raise CliError(
                f"Cannot read the access token file {token_file}: "
                f"{exc.__class__.__name__}.",
                EXIT_UNREACHABLE,
            ) from None
        if not token:
            raise CliError(
                f"The access token file {token_file} is empty.",
                EXIT_UNREACHABLE,
            )
        return token
    return os.environ.get(BRAIN_ACCESS_TOKEN_ENV, "").strip()


def _address_connection(
    requested: str, token_file: str | None
) -> AddressConnection:
    try:
        url = httpx.URL(requested.strip())
        host, usable = url.host, True
    except (httpx.InvalidURL, ValueError):
        host, usable = "", False
    if (
        not usable
        or url.scheme not in {"http", "https"}
        or not host
        or url.userinfo
        or url.query
        or url.fragment
    ):
        raise CliError(
            "That is not a usable address. Give the address of an Eigent "
            "like https://eigent.example or http://192.168.1.20:5001.",
            EXIT_UNREACHABLE,
        )
    base_url = str(url).rstrip("/")
    token = _read_access_token(token_file)
    if not token:
        raise CliError(
            f"The Eigent at {base_url} needs its access token. Set "
            f"{BRAIN_ACCESS_TOKEN_ENV}, or pass --token-file with a file "
            "that holds it. To use the Eigent on this computer instead, "
            f"remove --url and {BRAIN_URL_ENV}.",
            EXIT_UNREACHABLE,
        )
    return AddressConnection(base_url=base_url, access_token=token)


def resolve_connection(
    url: str | None = None, *, token_file: str | None = None
) -> Connection | AddressConnection:
    """The Eigent a command talks to.

    Without an address: the Eigent on this computer, found through what it
    published under ``~/.eigent/cli`` and opened with its CLI token. That
    token is used for the published address only.

    Any other address is opened with that Eigent's access token alone.
    """

    requested = url or os.environ.get(BRAIN_URL_ENV)
    expected = os.environ.get(CLI_TOKEN_ENV)
    info = _read_brain_info()
    if requested and (
        info is None or not _names_published_eigent(requested, info)
    ):
        return _address_connection(requested, token_file)
    if info is None:
        if expected:
            raise CliError(
                "No local Eigent with CLI access was found. Remove "
                "EIGENT_CLI_TOKEN before starting one.",
                EXIT_UNREACHABLE,
            )
        raise NoRunningEigent(
            "No running Eigent with CLI access was found. Start one "
            "with: eigent brain start. To use the app instead: " + ENABLE_HINT,
            EXIT_UNREACHABLE,
        )
    base_url = _published_base_url(info)
    token = _read_token_file()
    if not token:
        raise CliError(
            "No CLI token was found. To get one, " + ENABLE_HINT,
            EXIT_UNREACHABLE,
        )
    if expected and not hmac.compare_digest(expected.encode(), token.encode()):
        raise CliError(
            "EIGENT_CLI_TOKEN does not match the running local Eigent. "
            "Unset it to use the current CLI token.",
            EXIT_UNREACHABLE,
        )
    return Connection(base_url=base_url, pid=info["pid"], token=token)


def check_protocol(health: Any, base_url: str) -> None:
    """Refuse an Eigent this command line is too old or too new for."""

    health = health if isinstance(health, dict) else {}
    protocol = health.get("protocol_version")
    if type(protocol) is not int:
        # An Eigent from before the health check stated it speaks version 1.
        protocol = 1
    if MIN_PROTOCOL_VERSION <= protocol <= MAX_PROTOCOL_VERSION:
        return
    version = health.get("version")
    named = (
        f"Eigent {version} at {base_url}"
        if isinstance(version, str) and version and version != "unknown"
        else f"The Eigent at {base_url}"
    )
    if protocol > MAX_PROTOCOL_VERSION:
        raise CliError(
            f"{named} is newer than this command line, and they cannot "
            "work together. Update Eigent on this computer, then try again.",
            EXIT_UNREACHABLE,
        )
    raise CliError(
        f"{named} is older than this command line, and they cannot work "
        "together. Update that Eigent. If it runs on this computer in the "
        "background, restart it: eigent brain stop, then eigent brain start.",
        EXIT_UNREACHABLE,
    )


def _health_body(reply: httpx.Response) -> Any:
    try:
        reply.read()
        return reply.json()
    except (httpx.HTTPError, ValueError):
        return None


class _InstanceAuth(httpx.Auth):
    """Verify the process before each request, including reconnects."""

    def __init__(self, connection: Connection):
        self.connection = connection
        self.check_protocol = True

    def auth_flow(
        self, request: httpx.Request
    ) -> Generator[httpx.Request, httpx.Response, None]:
        target = httpx.URL(self.connection.base_url)
        if request.url.copy_with(
            path="/", query=None, fragment=None
        ) != target.copy_with(path="/"):
            raise CliError("Unexpected Eigent address.", EXIT_UNREACHABLE)
        reply = yield self.connection.probe()
        self.connection.verify(reply)
        if self.check_protocol:
            check_protocol(_health_body(reply), self.connection.base_url)
        request.headers[CLI_TOKEN_HEADER] = self.connection.token
        # Only a standalone Eigent reads this one.
        access_token = os.environ.get(BRAIN_ACCESS_TOKEN_ENV, "").strip()
        if access_token:
            request.headers[BRAIN_ACCESS_TOKEN_HEADER] = access_token
        yield request


class _AddressAuth(httpx.Auth):
    """Send the access token to the chosen address, and nowhere else."""

    def __init__(self, connection: AddressConnection):
        self.connection = connection
        self.check_protocol = True
        self._verified = False

    def auth_flow(
        self, request: httpx.Request
    ) -> Generator[httpx.Request, httpx.Response, None]:
        target = httpx.URL(self.connection.base_url)
        if request.url.copy_with(
            path="/", query=None, fragment=None
        ) != target.copy_with(path="/"):
            raise CliError("Unexpected Eigent address.", EXIT_UNREACHABLE)
        if not self._verified:
            # Once per command: the token goes only to an address where an
            # Eigent of a version this command line knows answers.
            reply = yield self.connection.probe()
            self.connection.verify(reply)
            if self.check_protocol:
                check_protocol(_health_body(reply), self.connection.base_url)
            self._verified = True
        request.headers[BRAIN_ACCESS_TOKEN_HEADER] = (
            self.connection.access_token
        )
        yield request


def _detail_message(response: httpx.Response) -> tuple[str | None, str]:
    try:
        body = response.json()
    except ValueError:
        return None, response.text.strip() or response.reason_phrase
    detail = body.get("detail", body) if isinstance(body, dict) else body
    if isinstance(detail, dict):
        code = detail.get("code")
        message = detail.get("message") or code or json.dumps(detail)
        return (str(code) if code else None), str(message)
    return None, str(detail)


class BrainClient:
    def __init__(
        self,
        connection: Connection | AddressConnection,
        *,
        transport: httpx.BaseTransport | None = None,
        timeout: float = 30.0,
    ):
        self.base_url = connection.base_url
        # Whether this Eigent was chosen by address, not found on this
        # computer: folders and files then belong to its machine.
        self.by_address = isinstance(connection, AddressConnection)
        self._auth: _InstanceAuth | _AddressAuth = (
            _AddressAuth(connection)
            if isinstance(connection, AddressConnection)
            else _InstanceAuth(connection)
        )
        self._http = httpx.Client(
            base_url=connection.base_url,
            headers={"X-Channel": "cli"},
            auth=self._auth,
            trust_env=False,
            timeout=timeout,
            transport=transport,
        )

    @property
    def is_encrypted(self) -> bool:
        """Whether nobody on a network can read what is sent there."""

        connection = self._auth.connection
        return not (
            isinstance(connection, AddressConnection)
            and connection.sends_token_unencrypted
        )

    def account_server(self) -> str | None:
        """The Eigent server whose sign-in this Eigent can use, if any.

        Asked with no credential, and only the Eigent this client is for
        can answer.
        """

        connection = self._auth.connection
        try:
            reply = self._http.send(connection.probe(), auth=None)
        except httpx.TransportError as exc:
            raise self._unreachable(exc) from exc
        connection.verify(reply)
        body = _health_body(reply)
        server = body.get("account_server") if isinstance(body, dict) else None
        return server if isinstance(server, str) and server else None

    def skip_protocol_check(self) -> None:
        """For the commands that stop work: they must reach any Eigent."""

        self._auth.check_protocol = False

    def close(self) -> None:
        self._http.close()

    def __enter__(self) -> BrainClient:
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def _unreachable(self, exc: Exception) -> CliError:
        hint = (
            "Check the address and that Eigent is running there."
            if self.by_address
            else "Is it running? Start it with: eigent brain start"
        )
        return CliError(
            f"Cannot reach Eigent at {self.base_url} ({exc}). {hint}",
            EXIT_UNREACHABLE,
            temporary=True,
        )

    def _raise_for_status(self, response: httpx.Response) -> None:
        if response.status_code < 400:
            return
        code, message = _detail_message(response)
        if code in ACCOUNT_SIGN_IN_CODES:
            raise CliError(message, EXIT_UNREACHABLE, code=code)
        if code == "cli_access_disabled":
            raise CliError(
                "CLI access is turned off in this Eigent. To use it, "
                + ENABLE_HINT,
                EXIT_UNREACHABLE,
            )
        if response.status_code in {401, 403} or code in {
            "local_control_auth_unconfigured",
            "local_control_capability_unconfigured",
        }:
            raise CliError(
                f"Eigent refused the request: {message.rstrip('.')}.",
                EXIT_UNREACHABLE,
            )
        raise CliError(
            f"{message} (HTTP {response.status_code})",
            temporary=response.status_code in {502, 503, 504},
            code=code,
        )

    def request(self, method: str, path: str, **kwargs: Any) -> Any:
        try:
            response = self._http.request(method, path, **kwargs)
        except httpx.TransportError as exc:
            raise self._unreachable(exc) from exc
        self._raise_for_status(response)
        if not response.content:
            return None
        try:
            return response.json()
        except ValueError:
            return response.text

    def get(self, path: str, **kwargs: Any) -> Any:
        return self.request("GET", path, **kwargs)

    def post(self, path: str, **kwargs: Any) -> Any:
        return self.request("POST", path, **kwargs)

    def stream_events(
        self, run_id: str, after_sequence: int
    ) -> Iterator[tuple[str, dict[str, Any]]]:
        """Yield (event name, data) from the durable Run stream.

        The Brain replays from SQLite after ``after_sequence``, so a
        reconnect with the last seen sequence loses nothing. Transport errors
        propagate as httpx errors so the caller can reconnect.
        """

        headers = {"Accept": "text/event-stream"}
        if after_sequence > 0:
            headers["Last-Event-ID"] = str(after_sequence)
        with self._http.stream(
            "GET",
            f"/runs/{run_id}/stream",
            params={"after_sequence": after_sequence},
            headers=headers,
            # The Brain sends a heartbeat every 15 seconds.
            timeout=httpx.Timeout(30.0, read=60.0),
        ) as response:
            if response.status_code >= 400:
                response.read()
                self._raise_for_status(response)
            yield from parse_sse(response.iter_lines())


def parse_sse(lines: Iterator[str]) -> Iterator[tuple[str, dict[str, Any]]]:
    event = "message"
    data: list[str] = []
    for raw in lines:
        line = raw.rstrip("\r")
        if not line:
            if data:
                try:
                    payload = json.loads("\n".join(data))
                except ValueError:
                    payload = {"raw": "\n".join(data)}
                yield (
                    event,
                    payload
                    if isinstance(payload, dict)
                    else {"value": payload},
                )
            event, data = "message", []
            continue
        if line.startswith(":"):
            continue
        field, _, value = line.partition(":")
        value = value[1:] if value.startswith(" ") else value
        if field == "event":
            event = value
        elif field == "data":
            data.append(value)
    if data:
        try:
            payload = json.loads("\n".join(data))
        except ValueError:
            payload = {"raw": "\n".join(data)}
        if isinstance(payload, dict):
            yield event, payload
