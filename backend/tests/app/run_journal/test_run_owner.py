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
"""Whose Run a record is, and upgrading a journal that did not say."""

from __future__ import annotations

import asyncio
import inspect
import re
import sqlite3
import sys
import types

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.auth import providers
from app.auth.brain_access import install_brain_access
from app.auth.brain_auth import set_brain_auth_provider
from app.auth.cli_background import CLI_BACKGROUND_ENV
from app.auth.interface import IAuthProvider
from app.auth.local_control import LOCAL_CONTROL_CAPABILITY_ENV
from app.auth.providers import BRAIN_AUTH_PROVIDER_ENV
from app.provider_registry import PROVIDER_MODULES_SETTING, ProviderRegistry
from app.run_journal import RunOwnerRequiredError, store as store_module
from app.run_journal.store import SCHEMA_VERSION, SQLiteRunJournal
from app.utils.record_owner import RecordOwner, record_owner

PAT = RecordOwner(tenant_id="home", user_id="pat")
SAM = RecordOwner(tenant_id="home", user_id="sam")
OWNER_COLUMNS = ("owner_tenant_id", "owner_user_id")


class _KnowsCallers(IAuthProvider):
    """Knows a caller by ``X-Badge: tenant:user``."""

    def credential_present(self, headers) -> bool:
        return bool(headers.get("x-badge"))

    async def authenticate(self, scope) -> dict[str, str]:
        tenant, _, user = (scope["headers"].get("x-badge") or "").partition(
            ":"
        )
        return {"tenant_id": tenant, "user_id": user} if user else {}


def _columns(path) -> set[str]:
    with sqlite3.connect(path) as connection:
        return {
            row[1] for row in connection.execute("PRAGMA table_info(runs)")
        }


def _runs(path) -> list[tuple]:
    with sqlite3.connect(path) as connection:
        return connection.execute(
            "SELECT run_id, project_id, status, created_at FROM runs "
            "ORDER BY run_id"
        ).fetchall()


def _downgrade_to_v43(path, *, keep_columns: bool = False) -> None:
    """Leave the journal as the previous build wrote it."""

    with sqlite3.connect(path) as connection:
        if not keep_columns:
            for column in OWNER_COLUMNS:
                connection.execute(f"ALTER TABLE runs DROP COLUMN {column}")
        connection.execute(
            "DELETE FROM run_journal_migrations WHERE version = 44"
        )
        connection.execute("PRAGMA user_version = 43")


# --- Upgrading --------------------------------------------------------------


def test_an_older_journal_keeps_every_run_and_gains_the_owner_columns(
    tmp_path,
):
    path = tmp_path / "journal.sqlite3"
    with SQLiteRunJournal(path) as journal:
        for index, status in enumerate(("pending", "running", "pending")):
            journal.ensure_run(
                run_id=f"run-{index}",
                project_id=f"project-{index % 2}",
                status=status,
            )
    _downgrade_to_v43(path)
    assert not set(OWNER_COLUMNS) & _columns(path)
    before = _runs(path)
    assert len(before) == 3

    with SQLiteRunJournal(path) as upgraded:
        assert upgraded.schema_version == SCHEMA_VERSION
        assert set(OWNER_COLUMNS) <= _columns(path)
        assert _runs(path) == before
        connection = upgraded._connection
        assert connection.execute("PRAGMA foreign_key_check").fetchall() == []
        assert connection.execute(
            "SELECT 1 FROM run_journal_migrations WHERE version = 44"
        ).fetchone()
        # Runs from before have no owner, and work as they did.
        for run_id, *_ in before:
            assert upgraded.get_run_owner(run_id) is None
            assert upgraded.get_run(run_id).run_id == run_id
        again = upgraded.ensure_run(
            run_id="run-0", project_id="project-0", status="pending"
        )
        assert again.run_id == "run-0"

    with SQLiteRunJournal(path) as reopened:
        assert reopened.schema_version == SCHEMA_VERSION
        assert _runs(path) == before


@pytest.mark.parametrize("present", [OWNER_COLUMNS, OWNER_COLUMNS[:1]])
def test_the_upgrade_can_run_again_after_it_was_cut_short(tmp_path, present):
    path = tmp_path / "journal.sqlite3"
    with SQLiteRunJournal(path) as journal:
        with record_owner(PAT):
            journal.ensure_run(run_id="run-1", project_id="project-1")
    _downgrade_to_v43(path, keep_columns=True)
    with sqlite3.connect(path) as connection:
        for column in set(OWNER_COLUMNS) - set(present):
            connection.execute(f"ALTER TABLE runs DROP COLUMN {column}")

    with SQLiteRunJournal(path) as upgraded:
        assert upgraded.schema_version == SCHEMA_VERSION
        assert set(OWNER_COLUMNS) <= _columns(path)
        assert [row[0] for row in _runs(path)] == ["run-1"]


# --- Recording --------------------------------------------------------------


def test_every_statement_that_records_a_run_names_its_owner():
    """A new way to create a Run has to say whose it is."""

    statements = re.findall(
        r"INSERT (?:OR IGNORE )?INTO runs\((.*?)\)\s*VALUES",
        inspect.getsource(store_module),
        flags=re.S,
    )
    assert len(statements) >= 4
    for columns in statements:
        assert set(OWNER_COLUMNS) <= set(re.findall(r"\w+", columns))


def test_a_brain_for_one_person_records_no_owner(tmp_path):
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        journal.ensure_run(run_id="run-2", project_id="project-1")
        assert journal.get_run_owner("run-1") is None
        assert journal.get_run_owner("run-2") is None
        assert journal.get_run_owner("missing") is None


def test_a_run_is_recorded_for_the_caller_that_starts_it(tmp_path):
    set_brain_auth_provider(_KnowsCallers())
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        with record_owner(PAT):
            journal.ensure_run(run_id="run-1", project_id="project-1")
        with record_owner(SAM):
            journal.ensure_run(run_id="run-2", project_id="project-2")
            # Touching a Run again does not hand it over.
            journal.ensure_run(run_id="run-1", project_id="project-1")
        assert journal.get_run_owner("run-1") == PAT
        assert journal.get_run_owner("run-2") == SAM

        # A Run that the Brain starts later in a Session, with no request
        # behind it, belongs to whoever started the Session.
        journal.ensure_run(run_id="run-3", project_id="project-1")
        assert journal.get_run_owner("run-3") == PAT
        # A Run that already exists can be touched without a caller.
        journal.ensure_run(run_id="run-2", project_id="project-2")
        assert journal.get_run_owner("run-2") == SAM

        # Nothing is recorded for nobody.
        with pytest.raises(RunOwnerRequiredError):
            journal.ensure_run(run_id="run-4", project_id="project-3")
        assert journal.get_run("run-4") is None


def test_a_copy_of_a_run_keeps_its_owner(tmp_path):
    set_brain_auth_provider(_KnowsCallers())
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        with record_owner(PAT):
            journal.ensure_run(
                run_id="run-1", project_id="project-1", status="pending"
            )
        with record_owner(SAM):
            journal.fork_run(
                "run-1", new_run_id="run-1-copy", request_id="copy-1"
            )
        assert journal.get_run_owner("run-1-copy") == PAT


@pytest.fixture
def standalone(monkeypatch):
    for name in (
        "EIGENT_RUNTIME",
        LOCAL_CONTROL_CAPABILITY_ENV,
        CLI_BACKGROUND_ENV,
    ):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(providers, "get_provider_registry", ProviderRegistry)
    module = types.ModuleType("knows_callers")
    module.register_providers = lambda registry: registry.register(
        "auth", "badge", _KnowsCallers
    )
    monkeypatch.setitem(sys.modules, "knows_callers", module)


@pytest.mark.parametrize("in_a_thread", [False, True])
def test_a_request_records_its_runs_for_its_caller(
    monkeypatch, tmp_path, standalone, in_a_thread
):
    monkeypatch.setenv(PROVIDER_MODULES_SETTING, "knows_callers")
    monkeypatch.setenv(BRAIN_AUTH_PROVIDER_ENV, "badge")
    monkeypatch.setenv("EIGENT_BRAIN_ALLOWED_HOSTS", "testserver")
    app = FastAPI()
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:

        @app.post("/start/{run_id}")
        async def start(run_id: str):
            def record():
                journal.ensure_run(run_id=run_id, project_id=f"p-{run_id}")

            if in_a_thread:
                await asyncio.to_thread(record)
            else:
                record()
            return {}

        install_brain_access(app)
        caller = TestClient(app, client=("203.0.113.8", 50000))
        for run_id, badge in (("run-1", "home:pat"), ("run-2", "home:sam")):
            started = caller.post(
                f"/start/{run_id}", headers={"X-Badge": badge}
            )
            assert started.status_code == 200
        assert journal.get_run_owner("run-1") == PAT
        assert journal.get_run_owner("run-2") == SAM
        # The owner does not outlive the request that named it.
        with pytest.raises(RunOwnerRequiredError):
            journal.ensure_run(run_id="run-3", project_id="p-run-3")


def test_a_request_to_a_brain_for_one_person_records_no_owner(
    tmp_path, standalone
):
    app = FastAPI()
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:

        @app.post("/start")
        async def start():
            journal.ensure_run(run_id="run-1", project_id="project-1")
            return {}

        install_brain_access(app)
        caller = TestClient(app, client=("127.0.0.1", 50000))
        assert (
            caller.post("/start", headers={"X-User-ID": "7"}).status_code
            == 200
        )
        assert journal.get_run_owner("run-1") is None
