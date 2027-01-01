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

"""Rate limits count per client address, read past this deployment's own reverse proxies only."""

import asyncio

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from fastapi_limiter import FastAPILimiter
from starlette.requests import Request

import app as application
from app.domains.remote_control.api import remote_control_controller as remote
from app.shared.middleware import client_address as addresses
from app.shared.middleware.client_address import (
    TRUSTED_PROXY_COUNT_ENV,
    TRUSTED_PROXY_HOSTS_ENV,
    client_address,
    rate_limit_identifier,
    trusted_proxy_count,
)
from app.shared.middleware.rate_limit import login_rate_limiter

CLIENT = "203.0.113.9"
LOAD_BALANCER = "10.0.3.7"
REVERSE_PROXY = "172.18.0.4"
SIGN_IN = "/api/v1/user/login"


def _configure(monkeypatch, count: str | None, hosts: str | None = None) -> None:
    for name, value in ((TRUSTED_PROXY_COUNT_ENV, count), (TRUSTED_PROXY_HOSTS_ENV, hosts)):
        if value is None:
            monkeypatch.delenv(name, raising=False)
        else:
            monkeypatch.setenv(name, value)
    addresses.trusted_proxy_entries.cache_clear()


@pytest.fixture(autouse=True)
def default_configuration(monkeypatch):
    """A server that sets neither variable, whatever the environment of the test run holds."""
    _configure(monkeypatch, None)
    monkeypatch.setattr(addresses, "_ignored_header_reported", False)
    yield
    addresses.trusted_proxy_entries.cache_clear()


@pytest.fixture
def warnings():
    """What the address helper logged at warning level."""
    messages: list[str] = []
    handler = addresses.logger.add(lambda message: messages.append(str(message)), level="WARNING")
    yield messages
    addresses.logger.remove(handler)


def _request(peer: str | None, *forwarded_for: str, path: str = SIGN_IN) -> Request:
    """A request as this server receives it: who connected, and each X-Forwarded-For header line."""
    return Request(
        {
            "type": "http",
            "method": "POST",
            "path": path,
            "headers": [(b"x-forwarded-for", value.encode()) for value in forwarded_for],
            "client": (peer, 40000) if peer else None,
        }
    )


# --- No setting: a plain install, the header is ignored -------------------------------


@pytest.mark.parametrize("forwarded", [(), ("1.2.3.4",), ("1.2.3.4, 5.6.7.8",), ("1.2.3.4", "5.6.7.8")])
def test_without_a_setting_the_connecting_address_is_used(forwarded):
    assert client_address(_request(CLIENT, *forwarded)) == CLIENT


@pytest.mark.parametrize("value", ["", "0", "-3", "two", "2.5"])
def test_a_count_that_is_missing_or_unreadable_trusts_no_proxy(monkeypatch, value):
    _configure(monkeypatch, value)

    assert trusted_proxy_count() == 0
    assert client_address(_request(CLIENT, "1.2.3.4")) == CLIENT


def test_an_unreadable_count_is_reported_once_and_not_on_every_request(monkeypatch, warnings):
    _configure(monkeypatch, "a few")
    addresses._parse_proxy_count.cache_clear()

    for _ in range(3):
        client_address(_request(CLIENT))

    assert (
        len([message for message in warnings if TRUSTED_PROXY_COUNT_ENV in message and "whole number" in message]) == 1
    )


def test_an_ignored_header_is_reported_once_with_the_settings_to_use(warnings):
    for _ in range(3):
        client_address(_request(REVERSE_PROXY, CLIENT))

    assert len(warnings) == 1
    assert TRUSTED_PROXY_COUNT_ENV in warnings[0] and TRUSTED_PROXY_HOSTS_ENV in warnings[0]


@pytest.mark.parametrize(
    ("peer", "forwarded"),
    [
        (CLIENT, ()),
        # The web server already replaced the connecting address with the forwarded one.
        (CLIENT, (f"1.2.3.4, {CLIENT}",)),
        ("127.0.0.1", (CLIENT,)),
    ],
    ids=["no header", "address already taken from the header", "through a proxy on this machine"],
)
def test_nothing_is_reported_when_no_header_was_ignored(warnings, peer, forwarded):
    client_address(_request(peer, *forwarded))

    assert warnings == []


# --- A count of proxies: a load balancer in front of a reverse proxy -------------------


@pytest.mark.parametrize(
    "written_before_the_proxies",
    ["", "1.2.3.4, ", "1.2.3.4, 5.6.7.8, ", "127.0.0.1, ", f"{REVERSE_PROXY}, {LOAD_BALANCER}, ", "not an address, "],
)
def test_behind_two_proxies_only_their_entries_are_read(monkeypatch, written_before_the_proxies):
    _configure(monkeypatch, "2")
    # The load balancer adds the address it saw, then the reverse proxy adds the load balancer's.
    header = f"{written_before_the_proxies}{CLIENT}, {LOAD_BALANCER}"

    assert client_address(_request(REVERSE_PROXY, header)) == CLIENT


def test_a_header_sent_twice_is_read_as_one_list(monkeypatch):
    _configure(monkeypatch, "2")

    assert client_address(_request(REVERSE_PROXY, "1.2.3.4", f"5.6.7.8, {CLIENT}", LOAD_BALANCER)) == CLIENT


def test_behind_one_proxy_the_last_entry_is_the_caller(monkeypatch):
    _configure(monkeypatch, "1")

    assert client_address(_request(REVERSE_PROXY, f"1.2.3.4, {CLIENT}")) == CLIENT


@pytest.mark.parametrize(
    ("forwarded", "expected"),
    [((), REVERSE_PROXY), ((CLIENT,), CLIENT)],
    ids=["no header: a call from inside", "one entry: it skipped a proxy"],
)
def test_a_request_that_made_fewer_hops_than_expected_still_gets_an_address(monkeypatch, forwarded, expected):
    _configure(monkeypatch, "2")

    assert client_address(_request(REVERSE_PROXY, *forwarded)) == expected


def test_a_count_set_too_high_reads_an_entry_no_proxy_wrote(monkeypatch):
    """Why the setting must match the deployment: it is counted from the connection, one hop each."""
    _configure(monkeypatch, "3")

    assert client_address(_request(REVERSE_PROXY, f"1.2.3.4, {CLIENT}, {LOAD_BALANCER}")) == "1.2.3.4"


# --- A list of proxy addresses: the setting remote control already has -----------------


def test_a_proxy_on_this_machine_is_looked_through_by_default():
    assert client_address(_request("127.0.0.1", f"1.2.3.4, {CLIENT}")) == CLIENT


def test_listed_proxies_are_passed_over_and_the_first_other_address_from_the_right_wins(monkeypatch):
    _configure(monkeypatch, None, "172.16.0.0/12, 10.0.0.0/8")

    assert client_address(_request(REVERSE_PROXY, f"1.2.3.4, {CLIENT}, {LOAD_BALANCER}")) == CLIENT


def test_an_unlisted_proxy_stops_the_search(monkeypatch):
    # Only the reverse proxy is listed: the load balancer's own address is the furthest one known.
    _configure(monkeypatch, None, "172.16.0.0/12")

    assert client_address(_request(REVERSE_PROXY, f"1.2.3.4, {CLIENT}, {LOAD_BALANCER}")) == LOAD_BALANCER


def test_a_call_made_entirely_inside_the_deployment_gets_its_furthest_hop(monkeypatch):
    _configure(monkeypatch, None, "172.16.0.0/12")

    assert client_address(_request(REVERSE_PROXY, "172.18.0.9")) == "172.18.0.9"


def test_remote_control_reads_the_same_list(monkeypatch):
    _configure(monkeypatch, None, "172.16.0.0/12")

    assert remote._is_trusted_proxy_host(REVERSE_PROXY) is True
    assert remote._is_trusted_proxy_host(CLIENT) is False
    assert remote._trusted_proxy_hosts() == ["172.16.0.0/12"]


def test_remote_control_reads_a_request_the_same_way(monkeypatch):
    _configure(monkeypatch, "2")
    request = _request(REVERSE_PROXY, "1.2.3.4", f"{CLIENT}, {LOAD_BALANCER}")

    assert remote._request_client_host(request) == client_address(request) == CLIENT


# --- Edges ---------------------------------------------------------------------------


def test_no_connection_and_no_header_is_unknown():
    assert client_address(_request(None)) == "unknown"


def test_a_very_long_entry_cannot_become_a_very_long_key(monkeypatch):
    _configure(monkeypatch, "1")

    assert len(client_address(_request(REVERSE_PROXY, "x" * 5000))) == addresses.MAX_ADDRESS_LENGTH


def test_the_limit_is_kept_per_address_and_per_path(monkeypatch):
    _configure(monkeypatch, "2")
    header = f"1.2.3.4, {CLIENT}, {LOAD_BALANCER}"

    login = asyncio.run(rate_limit_identifier(_request(REVERSE_PROXY, header, path=SIGN_IN)))
    refresh = asyncio.run(rate_limit_identifier(_request(REVERSE_PROXY, header, path="/api/v1/user/refresh")))

    assert (login, refresh) == (f"{CLIENT}:{SIGN_IN}", f"{CLIENT}:/api/v1/user/refresh")


# --- The limiter itself, as the server starts it --------------------------------------


class FakeRedis:
    """Counts requests per key the way the limiter's script does, without a Redis server."""

    def __init__(self):
        self.counts: dict[str, int] = {}

    async def script_load(self, _script):
        return "sha"

    async def evalsha(self, _sha, _keys, key, limit, _window):
        self.counts[key] = self.counts.get(key, 0) + 1
        return 0 if self.counts[key] <= int(limit) else 60000

    async def close(self):
        pass


@pytest.fixture
def limited(monkeypatch):
    """A sign-in route behind the real limiter, started by the server's own startup code."""
    redis = FakeRedis()
    monkeypatch.setattr(application.aioredis, "from_url", lambda *args, **kwargs: redis)
    for name in ("redis", "prefix", "lua_sha", "identifier", "http_callback", "ws_callback"):
        monkeypatch.setattr(FastAPILimiter, name, getattr(FastAPILimiter, name))

    app = FastAPI(lifespan=application.lifespan)

    @app.post(SIGN_IN, dependencies=[login_rate_limiter])
    def sign_in():
        return {"reached": True}

    with TestClient(app) as client:
        yield client, redis


def test_the_server_starts_the_limiter_with_this_identifier(limited):
    assert FastAPILimiter.identifier is rate_limit_identifier


def test_changing_the_first_forwarded_address_does_not_start_a_new_count(limited, monkeypatch):
    _configure(monkeypatch, "2")
    client, redis = limited

    answers = [
        client.post(
            SIGN_IN,
            headers={"X-Forwarded-For": f"198.51.100.{attempt}, {CLIENT}, {LOAD_BALANCER}"},
        ).status_code
        for attempt in range(8)
    ]

    # Five attempts a minute for one client, whatever stands in front of its own address.
    assert answers == [200] * 5 + [429] * 3
    assert len(redis.counts) == 1


def test_on_a_plain_install_the_header_does_not_start_a_new_count(limited):
    client, redis = limited

    answers = [
        client.post(SIGN_IN, headers={"X-Forwarded-For": f"198.51.100.{attempt}"}).status_code for attempt in range(8)
    ]

    assert answers == [200] * 5 + [429] * 3
    assert len(redis.counts) == 1


def test_two_clients_do_not_share_a_limit(limited, monkeypatch):
    _configure(monkeypatch, "2")
    client, redis = limited

    for address in (CLIENT, "203.0.113.10"):
        for _ in range(5):
            response = client.post(SIGN_IN, headers={"X-Forwarded-For": f"{address}, {LOAD_BALANCER}"})
            assert response.status_code == 200

    assert len(redis.counts) == 2
