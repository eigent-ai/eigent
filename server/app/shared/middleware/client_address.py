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

"""The caller's address, looking through this deployment's own reverse proxies.

Each proxy adds the address it received the request from to the right end of
``X-Forwarded-For``. Only the entries this deployment's own proxies added are
used; entries further left were not written by them. So the address is read
from the right, passing over the deployment's own proxies, and never from the
left.

Two settings say which hops are the deployment's own:

- ``TRUSTED_PROXY_COUNT``: how many reverse proxies stand between the internet
  and this server. That many hops, counted from the connection itself, are
  passed over.
- ``REMOTE_CONTROL_TRUSTED_PROXY_HOSTS``: addresses and networks of proxies.
  A hop with such an address is passed over as well.

With neither set, only a proxy on this machine is passed over; for every other
caller the header is ignored and the connecting address is used.
"""

from __future__ import annotations

import ipaddress
import os
from collections.abc import Iterable
from functools import lru_cache
from typing import Any

from loguru import logger
from starlette.requests import HTTPConnection

from app.shared.middleware.origins import csv_values

TRUSTED_PROXY_COUNT_ENV = "TRUSTED_PROXY_COUNT"
TRUSTED_PROXY_HOSTS_ENV = "REMOTE_CONTROL_TRUSTED_PROXY_HOSTS"
DEFAULT_TRUSTED_PROXY_HOSTS = ("127.0.0.1", "::1", "localhost")
# Longer than any address. A header can hold any text, and it must not become a huge key.
MAX_ADDRESS_LENGTH = 64

_ignored_header_reported = False


@lru_cache(maxsize=8)
def _parse_proxy_count(raw: str) -> int:
    if not raw:
        return 0
    try:
        return max(0, int(raw))
    except ValueError:
        # Cached per value, so this is logged once and not on every request.
        logger.warning(f"{TRUSTED_PROXY_COUNT_ENV} is not a whole number; no proxy is counted as trusted")
        return 0


def trusted_proxy_count() -> int:
    """How many proxies of this deployment a request passes through. 0 when unset or unreadable."""
    return _parse_proxy_count((os.getenv(TRUSTED_PROXY_COUNT_ENV) or "").strip())


@lru_cache(maxsize=1)
def trusted_proxy_entries() -> tuple[Any, ...]:
    explicit = csv_values(os.getenv(TRUSTED_PROXY_HOSTS_ENV))
    values = explicit or list(DEFAULT_TRUSTED_PROXY_HOSTS)
    entries: list[Any] = []
    for value in values:
        try:
            entries.append(ipaddress.ip_network(value, strict=False))
        except ValueError:
            entries.append(value)
    return tuple(entries)


def matches_trusted_proxy(host: str | None, trusted: Any) -> bool:
    if not host:
        return False
    if isinstance(trusted, str):
        return host == trusted
    try:
        return ipaddress.ip_address(host) in trusted
    except ValueError:
        return False


def is_trusted_proxy_host(host: str | None) -> bool:
    return any(matches_trusted_proxy(host, trusted) for trusted in trusted_proxy_entries())


def _report_ignored_header() -> None:
    """Say once why a deployment behind a proxy may see every caller under one address."""
    global _ignored_header_reported
    if _ignored_header_reported:
        return
    _ignored_header_reported = True
    logger.warning(
        "A request carried X-Forwarded-For, but it did not come through a trusted proxy, so the header "
        "was ignored and the connecting address was used. If this server runs behind your own reverse "
        f"proxy, set {TRUSTED_PROXY_COUNT_ENV} or {TRUSTED_PROXY_HOSTS_ENV}. This is logged once."
    )


def address_behind_proxies(forwarded_for: Iterable[str], peer: str | None) -> str:
    """The caller's address, given each ``X-Forwarded-For`` header line and who connected."""
    forwarded = [
        part.strip()
        # A header sent twice counts as one list, in the order received.
        for value in forwarded_for
        for part in (value or "").split(",")
        if part.strip()
    ]
    # Every hop the request is known to have made, the nearest one last.
    hops = [*forwarded, peer] if peer else forwarded
    if not hops:
        return "unknown"

    own_proxies = trusted_proxy_count()
    for position, address in enumerate(reversed(hops)):
        if position < own_proxies or is_trusted_proxy_host(address):
            continue
        # The connecting address is used although a header came with it. When the web
        # server has already put a forwarded address in its place, nothing was ignored.
        if position == 0 and forwarded and address not in forwarded:
            _report_ignored_header()
        return address[:MAX_ADDRESS_LENGTH]
    # Every hop was one of ours (a call from inside the deployment): the furthest one made it.
    return hops[0][:MAX_ADDRESS_LENGTH]


def client_address(connection: HTTPConnection) -> str:
    """The address a limit or a log should attribute this request to."""
    peer = connection.client.host if connection.client else None
    return address_behind_proxies(connection.headers.getlist("x-forwarded-for"), peer)


async def rate_limit_identifier(connection: HTTPConnection) -> str:
    """What the rate limiter counts against, unless a route names its own: one client address on one path."""
    return f"{client_address(connection)}:{connection.scope['path']}"
