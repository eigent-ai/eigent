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

"""Process-owned CloudSyncWorker lifecycle and credential handoff."""

from __future__ import annotations

import asyncio
import functools
import logging
import os
from urllib.parse import urlparse

from app.component.environment import env
from app.run_sync.cloud_sync import (
    CloudSyncConfiguration,
    CloudSyncWorker,
    HttpRunEventSyncTransport,
)
from app.run_sync.command_sync import (
    CommandControlWorker,
    HttpCommandSyncTransport,
)

logger = logging.getLogger("run_sync.runtime")

_default_worker: CloudSyncWorker | None = None
_default_command_worker: CommandControlWorker | None = None
_worker_loop: asyncio.AbstractEventLoop | None = None


def _sync_endpoint(server_url: str | None) -> str:
    value = str(server_url or env("SERVER_URL", "")).strip().rstrip("/")
    if not value:
        return ""
    parsed = urlparse(value)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        logger.warning("Ignoring invalid SERVER_URL: %s", value)
        return ""
    if value.endswith("/api/v1"):
        base = value
    elif value.endswith("/api"):
        base = f"{value}/v1"
    else:
        base = f"{value}/api/v1"
    return f"{base}/sync/events:ingest"


RUN_SYNC_SERVER_ENV = "EIGENT_RUN_SYNC_SERVER"
_DEFAULT_PORTS = {"http": 80, "https": 443}


def _server_origin(value: object) -> tuple[str, str, int] | None:
    """Scheme, host and port of a server address, or None if it has none."""

    try:
        parsed = urlparse(str(value or "").strip())
        port = parsed.port
    except ValueError:
        return None
    scheme = parsed.scheme.lower()
    hostname = (parsed.hostname or "").lower()
    if scheme not in _DEFAULT_PORTS or not hostname:
        return None
    return scheme, hostname, port or _DEFAULT_PORTS[scheme]


@functools.cache
def _run_sync_server() -> tuple[str, str, int] | None:
    """The one server that may receive Task records, settled once.

    Read from the process environment only. ``env()`` also answers with
    values a single request supplies, and a request must not be able to name
    the server its own records go to.
    """

    return _server_origin(os.environ.get(RUN_SYNC_SERVER_ENV))


def run_records_may_sync_to(server_url: str | None) -> bool:
    """Whether Task records may be sent to this server.

    They leave this computer for one server only: the one that
    ``EIGENT_RUN_SYNC_SERVER`` names. The desktop app sets it to the server
    it was built for. With the setting empty, or naming another server than
    ``SERVER_URL``, nothing is sent, so pointing ``SERVER_URL`` somewhere else
    never starts sending records there.
    """

    allowed = _run_sync_server()
    target = _server_origin(server_url or env("SERVER_URL", ""))
    return allowed is not None and allowed == target


# The name app/utils/server/sync_step.py imports.
_uses_eigent_hosted_control_plane = run_records_may_sync_to


def configure_default_cloud_sync_worker(
    *,
    server_url: str | None,
    authorization: str | None,
    desktop_instance_id: str | None,
) -> bool:
    global _default_command_worker, _default_worker, _worker_loop
    endpoint = _sync_endpoint(server_url)
    auth = str(authorization or "").strip()
    instance_id = str(
        desktop_instance_id or env("EIGENT_DESKTOP_INSTANCE_ID", "")
    ).strip()
    if not endpoint or not auth or not instance_id:
        return False
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        logger.warning(
            "Background service configuration requires a running event loop"
        )
        return False
    sync_run_records = run_records_may_sync_to(server_url)
    if (
        _default_worker is not None or _default_command_worker is not None
    ) and _worker_loop is not loop:
        logger.error("Refusing to move background workers across event loops")
        return False
    if _default_command_worker is None:
        from app.run_journal.runtime import get_default_run_journal

        journal = get_default_run_journal()
        _worker_loop = loop
        _default_command_worker = CommandControlWorker(
            journal,
            HttpCommandSyncTransport(),
        )
        _default_command_worker.start()
    if sync_run_records and _default_worker is None:
        from app.run_journal.runtime import get_default_run_journal

        _default_worker = CloudSyncWorker(
            get_default_run_journal(),
            HttpRunEventSyncTransport(),
        )
        _worker_loop = loop
        _default_worker.start()
    configuration = CloudSyncConfiguration(
        endpoint_url=endpoint,
        authorization=auth,
        desktop_instance_id=instance_id,
    )
    if sync_run_records and _default_worker is not None:
        _default_worker.configure(configuration)
    if _default_command_worker is not None:
        _default_command_worker.configure(configuration)
    return True


def notify_default_cloud_sync_worker() -> None:
    worker = _default_worker
    loop = _worker_loop
    if loop is None or loop.is_closed():
        return
    if worker is not None:
        loop.call_soon_threadsafe(worker.notify)
    if _default_command_worker is not None:
        loop.call_soon_threadsafe(_default_command_worker.notify)


def is_default_cloud_history_bootstrap_pending(
    project_id: str | None = None,
) -> bool:
    """Report whether Cloud history is still restoring in the background.

    With a project, report only whether that project's history may still be
    on its way, so a new Session need not wait for the whole account.
    """

    worker = _default_worker
    if worker is None:
        return False
    if project_id is None:
        return worker.bootstrap_pending
    return worker.bootstrap_pending_for(project_id)


async def bootstrap_default_cloud_history() -> None:
    """Wait for the configured one-shot PG -> SQLite history repair."""

    worker = _default_worker
    if worker is None:
        return
    await worker.bootstrap_once()


async def current_authenticated_account_owner_id() -> str:
    """Resolve the currently authenticated Cloud owner for local private UI."""

    worker = _default_worker
    if worker is None:
        raise RuntimeError("Cloud sync worker is not configured")
    return await worker.authenticated_account_owner_id()


def current_control_configuration() -> CloudSyncConfiguration | None:
    """Borrow the existing credential channel without opening DBs or workers.

    This is NOT authenticated identity. Consumers must authenticate it with
    the configured server and reject stale/account/device mismatches.
    """
    worker = _default_command_worker
    return None if worker is None else worker.current_configuration


async def persist_and_confirm_remote_command(
    command: dict,
) -> tuple[object, bool]:
    worker = _default_command_worker
    if worker is None:
        raise RuntimeError("Command control worker is not configured")
    record = await worker.persist_command(command)
    return await worker.confirm_receipt(record.command_id)


async def close_default_cloud_sync_worker() -> None:
    global _default_command_worker, _default_worker, _worker_loop
    worker = _default_worker
    command_worker = _default_command_worker
    _default_worker = None
    _default_command_worker = None
    _worker_loop = None
    if worker is not None:
        await worker.close()
    if command_worker is not None:
        await command_worker.close()
