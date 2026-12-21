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

"""Connector settings, tool server values and sub-agent providers that the
desktop app keeps on the user's device.

A request carries a marker in place of each saved value. This module reads
the values through the app's private loopback channel and keeps them in
memory only. Nothing here writes a value to disk, to a log or to an error.
"""

from __future__ import annotations

import copy
import logging
import os
import re
import threading
from typing import Any
from urllib.parse import urlsplit

logger = logging.getLogger("device_settings")

SAVED_VALUE_MARKER = "[saved on this device]"
CONNECTOR_VALUES_PATH = "/v1/device-settings/connector-values"
TOOL_SERVERS_PATH = "/v1/device-settings/tool-servers"
SUB_AGENT_PROVIDER_PATH = "/v1/device-settings/sub-agent-provider"
MAX_RESPONSE_BYTES = 4 * 1024 * 1024
MAX_TOOL_SERVER_KEYS = 256

_SCOPE = re.compile(r"[a-f0-9]{64}")
_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_]{0,127}")

# Environment names the process was started with. A saved setting never
# replaces one of these.
_STARTUP_ENVIRONMENT = frozenset(os.environ)

_lock = threading.Lock()
_active_account: str | None = None
_connector_values: dict[str, str] = {}
_runtime_values: dict[str, str] = {}
# What this module put into the process environment, so it can take it back.
_published: dict[str, str] = {}


class DeviceSettingsError(RuntimeError):
    """A saved setting could not be used. Never carries a value."""


def is_account_scope(value: Any) -> bool:
    return isinstance(value, str) and _SCOPE.fullmatch(value) is not None


def active_account() -> str | None:
    """The account whose settings the desktop app last handed over."""

    return _active_account


def _exchange(path: str, payload: dict[str, Any]) -> tuple[int, dict]:
    from app.workspace_bundle.secrets import (
        WorkspaceSecretBroker,
        WorkspaceSecretBrokerError,
    )

    try:
        return WorkspaceSecretBroker.from_environment().exchange(
            path, payload, max_response_bytes=MAX_RESPONSE_BYTES
        )
    except WorkspaceSecretBrokerError:
        raise DeviceSettingsError(
            "Settings saved on this device could not be read."
        ) from None


def refresh_connector_values(account_scope: str | None) -> bool:
    """Read the account's connector settings from the desktop app.

    Values that tools read by name are also published in the process
    environment, where libraries look for them. A value that is no longer
    saved is taken back. Returns whether the settings were read.
    """

    if not is_account_scope(account_scope):
        return False
    if account_scope != _active_account:
        # Another account signed in: forget the earlier one's values first.
        _replace(account_scope, {}, {})
    try:
        status, body = _exchange(
            CONNECTOR_VALUES_PATH, {"account_scope": account_scope}
        )
    except DeviceSettingsError:
        return False
    values = body.get("values") if status == 200 else None
    names = body.get("runtime_names") if status == 200 else None
    if not isinstance(values, dict) or not isinstance(names, list):
        return False
    clean = {
        name: value
        for name, value in values.items()
        if isinstance(name, str)
        and _NAME.fullmatch(name) is not None
        and isinstance(value, str)
    }
    runtime = {
        name: clean[name]
        for name in names
        if isinstance(name, str)
        and name in clean
        and name not in _STARTUP_ENVIRONMENT
    }
    _replace(account_scope, clean, runtime)
    logger.info(
        "Connector settings read from this device: count=%d", len(clean)
    )
    return True


def _replace(
    account_scope: str, values: dict[str, str], runtime: dict[str, str]
) -> None:
    global _active_account, _connector_values, _runtime_values
    with _lock:
        _active_account = account_scope
        _connector_values = values
        _runtime_values = runtime
        for name, value in list(_published.items()):
            if runtime.get(name) != value:
                if os.environ.get(name) == value:
                    os.environ.pop(name, None)
                del _published[name]
        for name, value in runtime.items():
            if value:
                os.environ[name] = value
                _published[name] = value


def use_account(account_scope: str | None) -> None:
    """Read settings for `account_scope` when it is not the active account."""

    if is_account_scope(account_scope) and account_scope != _active_account:
        refresh_connector_values(account_scope)


def connector_value(name: str) -> str | None:
    """A saved connector value that tools read by its name."""

    return _runtime_values.get(name)


def fill_search_settings(config: dict[str, str] | None) -> dict[str, str]:
    """Replace each marker in the search settings of a run.

    A marker whose value is not saved on this device is left out.
    """

    filled: dict[str, str] = {}
    for name, value in (config or {}).items():
        if value != SAVED_VALUE_MARKER:
            filled[name] = value
            continue
        saved = _connector_values.get(name)
        if saved:
            filled[name] = saved
    return filled


def _has_marker(server: Any) -> bool:
    env = server.get("env") if isinstance(server, dict) else None
    return isinstance(env, dict) and SAVED_VALUE_MARKER in env.values()


def fill_tool_server_values(servers: dict[str, Any]) -> dict[str, Any]:
    """Give each tool server the start-up values saved for it.

    `servers` maps a server name to its configuration. Markers among the
    environment values are replaced, and an address saved with a sign-in part
    or a query is restored when the visible address is unchanged. The input
    is not modified. A marker with nothing saved behind it is left out, so a
    marker is never handed to a tool server as a value.
    """

    if not isinstance(servers, dict) or not servers:
        return servers
    account = _active_account
    names = [
        name
        for name, server in servers.items()
        if isinstance(name, str)
        and isinstance(server, dict)
        and (_has_marker(server) or isinstance(server.get("url"), str))
    ][:MAX_TOOL_SERVER_KEYS]
    saved: dict[str, Any] = {}
    if names and account is not None:
        try:
            status, body = _exchange(
                TOOL_SERVERS_PATH, {"account_scope": account, "keys": names}
            )
            found = body.get("servers") if status == 200 else None
            if isinstance(found, dict):
                saved = found
        except DeviceSettingsError:
            saved = {}
    if not names:
        return servers
    filled = dict(servers)
    for name in names:
        server = copy.deepcopy(servers[name])
        record = saved.get(name)
        record = record if isinstance(record, dict) else {}
        saved_env = record.get("env")
        saved_env = saved_env if isinstance(saved_env, dict) else {}
        env = server.get("env")
        if isinstance(env, dict):
            server["env"] = {
                key: (saved_env[key] if value == SAVED_VALUE_MARKER else value)
                for key, value in env.items()
                if value != SAVED_VALUE_MARKER
                or isinstance(saved_env.get(key), str)
            }
        url = record.get("url")
        if (
            isinstance(url, str)
            and url
            and isinstance(server.get("url"), str)
            and server["url"].strip() == str(record.get("server_url", ""))
        ):
            server["url"] = url
        filled[name] = server
    return filled


def _same_host(left: str, right: str) -> bool:
    try:
        first, second = urlsplit(left.strip()), urlsplit(right.strip())
        return (
            bool(first.hostname)
            and first.scheme == second.scheme
            and first.hostname == second.hostname
            and first.port == second.port
        )
    except ValueError:
        return False


def fill_sub_agent_key(provider_name: str, config: Any) -> Any:
    """Give a sub-agent provider the key saved for it on this device.

    Only a configuration that carries the marker in place of its key is
    changed. A saved key is used only with the host it was saved for.
    """

    if isinstance(config, dict):
        values = dict(config)
    elif hasattr(config, "model_dump"):
        values = config.model_dump()
    else:
        return config
    if values.get("api_key") != SAVED_VALUE_MARKER:
        return config
    account = _active_account
    if account is None:
        raise DeviceSettingsError(
            "The key for this sub-agent is not saved on this device. "
            "Enter it again in Settings."
        )
    status, body = _exchange(
        SUB_AGENT_PROVIDER_PATH,
        {"account_scope": account, "provider_name": provider_name},
    )
    provider = body.get("provider") if status == 200 else None
    key = provider.get("api_key") if isinstance(provider, dict) else None
    if not isinstance(key, str) or not key:
        raise DeviceSettingsError(
            "The key for this sub-agent is not saved on this device. "
            "Enter it again in Settings."
        )
    saved_address = str(provider.get("endpoint_url") or "")
    address = str(values.get("base_url") or "") or saved_address
    if not _same_host(address, saved_address):
        raise DeviceSettingsError(
            "Enter the key again to use it with a different address."
        )
    values["api_key"] = key
    values["base_url"] = address
    return values


def reset_for_tests() -> None:
    """Test seam: forget what this process holds."""

    global _active_account, _connector_values, _runtime_values
    with _lock:
        for name, value in list(_published.items()):
            if os.environ.get(name) == value:
                os.environ.pop(name, None)
        _published.clear()
        _active_account = None
        _connector_values = {}
        _runtime_values = {}
