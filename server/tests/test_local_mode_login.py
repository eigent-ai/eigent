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

"""LOCAL_SINGLE_USER_MODE and the two sign-in routes that depend on it."""

from datetime import datetime

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine, select

from app.core.database import session as session_dependency
from app.core.local_mode import LOCAL_SINGLE_USER_MODE_ENV, local_single_user_mode_enabled
from app.domains.user.api.login_controller import router
from app.model.user.user import Status, User
from app.shared.auth.user_auth import V1UserAuth

AUTO_LOGIN = "/user/auto-login"
DEV_LOGIN = "/user/dev_login"

OFF = [None, "", "0", "false", "off", "no", "local"]
ON = ["1", "true", " TRUE ", "yes", "on"]


def _configure(monkeypatch, flag: str | None, debug: str | None) -> None:
    for name, value in ((LOCAL_SINGLE_USER_MODE_ENV, flag), ("debug", debug)):
        if value is None:
            monkeypatch.delenv(name, raising=False)
        else:
            monkeypatch.setenv(name, value)


def _emails(engine) -> list[str]:
    with Session(engine) as s:
        return sorted(s.exec(select(User.email)).all())


@pytest.fixture
def engine():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    SQLModel.metadata.create_all(engine, tables=[User.__table__])
    with Session(engine) as s:
        s.add(User(id=1, email="older@example.com", updated_at=datetime(2026, 1, 1)))
        s.add(User(id=2, email="recent@example.com", updated_at=datetime(2026, 6, 1)))
        s.add(User(id=3, email="blocked@example.com", updated_at=datetime(2026, 9, 1), status=Status.Block))
        s.commit()
    yield engine
    engine.dispose()


@pytest.fixture
def opened() -> list[bool]:
    """One entry for each database session a request opened."""
    return []


@pytest.fixture
def client(engine, opened):
    def override():
        opened.append(True)
        with Session(engine) as s:
            yield s

    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[session_dependency] = override
    return TestClient(app)


@pytest.mark.parametrize(("value", "enabled"), [*((value, False) for value in OFF), *((value, True) for value in ON)])
def test_local_mode_is_on_only_for_a_true_value(monkeypatch, value, enabled):
    _configure(monkeypatch, value, None)

    assert local_single_user_mode_enabled() is enabled


@pytest.mark.parametrize("path", [AUTO_LOGIN, DEV_LOGIN])
@pytest.mark.parametrize("debug", [None, "on"])
@pytest.mark.parametrize("flag", OFF)
def test_routes_answer_404_when_local_mode_is_off(client, engine, opened, monkeypatch, flag, debug, path):
    _configure(monkeypatch, flag, debug)
    before = _emails(engine)

    for body in ({}, {"json": {}}, {"data": {"username": "admin", "password": ""}}):
        response = client.post(path, **body)

        assert response.status_code == 404
        assert response.json() == {"detail": "Not Found"}
    assert opened == []
    assert _emails(engine) == before


@pytest.mark.parametrize("flag", ON)
def test_auto_login_returns_the_most_recently_active_user(client, monkeypatch, flag):
    _configure(monkeypatch, flag, None)

    response = client.post(AUTO_LOGIN, json={})

    assert response.status_code == 200
    assert response.json()["email"] == "recent@example.com"
    assert V1UserAuth.decode_token(response.json()["token"]).id == 2


def test_auto_login_creates_the_default_user_on_a_fresh_install(client, engine, monkeypatch):
    _configure(monkeypatch, "true", None)
    with Session(engine) as s:
        for user in s.exec(select(User)).all():
            s.delete(user)
        s.commit()

    response = client.post(AUTO_LOGIN, json={})

    assert response.status_code == 200
    assert response.json()["email"] == "admin@local.eigent.ai"
    assert _emails(engine) == ["admin@local.eigent.ai"]


@pytest.mark.parametrize(
    ("flag", "debug", "works"),
    [
        (None, None, False),
        (None, "on", False),
        ("false", "on", False),
        ("true", None, False),
        ("true", "true", False),
        ("true", "on", True),
    ],
)
def test_dev_login_needs_local_mode_and_debug(client, monkeypatch, flag, debug, works):
    _configure(monkeypatch, flag, debug)

    response = client.post(DEV_LOGIN, data={"username": "user", "password": ""})

    if works:
        assert V1UserAuth.decode_token(response.json()["access_token"]).id == 1
    else:
        assert response.status_code == 404
