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

"""A user's token is good only while the account is in use: not blocked and not deleted."""

from datetime import datetime
from unittest.mock import MagicMock

import pytest
from fastapi import Depends, FastAPI, HTTPException
from fastapi.testclient import TestClient
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine

import app.core.database as database
from app.core.database import session as session_dependency
from app.core.local_mode import LOCAL_SINGLE_USER_MODE_ENV
from app.domains.remote_control.api import remote_control_controller as remote
from app.domains.trigger.api import trigger_execution_controller as triggers
from app.domains.user.api.login_controller import router as login_router
from app.model.user.user import Status, User
from app.shared.auth import auth_must, auth_optional, token_blacklist, user_auth
from app.shared.auth.account_state import user_can_authenticate
from app.shared.auth.user_auth import V1UserAuth
from app.shared.exception.handlers import register_exception_handlers

IN_USE, BLOCKED, DELETED, BLOCKED_AND_DELETED = 1, 2, 3, 4
REFUSED = [BLOCKED, DELETED, BLOCKED_AND_DELETED]
UNAVAILABLE = {"code": 13, "text": "Account is unavailable"}


@pytest.fixture
def engine(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    SQLModel.metadata.create_all(engine, tables=[User.__table__])
    with Session(engine) as s:
        s.add(User(id=IN_USE, email="in-use@example.com", updated_at=datetime(2026, 1, 1)))
        s.add(User(id=BLOCKED, email="blocked@example.com", updated_at=datetime(2026, 2, 1), status=Status.Block))
        s.add(User(id=DELETED, email="deleted@example.com", updated_at=datetime(2026, 3, 1), deleted_at=datetime.now()))
        s.add(
            User(
                id=BLOCKED_AND_DELETED,
                email="both@example.com",
                updated_at=datetime(2026, 4, 1),
                status=Status.Block,
                deleted_at=datetime.now(),
            )
        )
        s.commit()

    async def not_revoked(_jti):
        return False

    # No Redis server: no token in these tests has been revoked.
    monkeypatch.setattr(user_auth, "is_blacklisted", not_revoked)
    monkeypatch.setattr(remote, "is_blacklisted", not_revoked)
    monkeypatch.setattr(token_blacklist, "is_blacklisted", not_revoked)
    yield engine
    engine.dispose()


@pytest.fixture
def client(engine):
    """Two routes that stand for everything a user's token opens, and the local sign-in."""
    app = FastAPI()
    register_exception_handlers(app)

    @app.get("/needs-a-user")
    def needs_a_user(auth: V1UserAuth = Depends(auth_must)):
        return {"user_id": auth.user.id}

    @app.get("/user-if-any")
    def user_if_any(auth: V1UserAuth | None = Depends(auth_optional)):
        return {"user_id": auth.user.id if auth else None}

    app.include_router(login_router)

    def override():
        with Session(engine) as s:
            yield s

    app.dependency_overrides[session_dependency] = override
    return TestClient(app)


def _token(user_id: int) -> str:
    return V1UserAuth.create_access_token(user_id)


def _with_token(user_id: int) -> dict:
    return {"Authorization": f"Bearer {_token(user_id)}"}


def _take_out_of_use(engine, change: dict) -> None:
    with Session(engine) as s:
        s.get(User, IN_USE).update_fields(change)
        s.commit()


CHANGES = [{"status": Status.Block}, {"deleted_at": datetime(2026, 12, 1)}]
CHANGE_IDS = ["blocked", "deleted"]


# --- The rule -----------------------------------------------------------------------


def test_which_accounts_may_authenticate(engine):
    with Session(engine) as s:
        allowed = [user_id for user_id in (IN_USE, *REFUSED) if user_can_authenticate(s.get(User, user_id))]

    assert allowed == [IN_USE]
    assert user_can_authenticate(None) is False


# --- A token on an ordinary request -----------------------------------------------------


@pytest.mark.parametrize("user_id", REFUSED)
def test_a_token_of_an_account_out_of_use_is_refused(client, user_id):
    # The code the app treats as "this sign-in has ended", so it signs in again instead of retrying.
    assert client.get("/needs-a-user", headers=_with_token(user_id)).json() == UNAVAILABLE


@pytest.mark.parametrize("user_id", REFUSED)
def test_where_a_token_is_optional_such_a_token_counts_as_none(client, user_id):
    assert client.get("/user-if-any", headers=_with_token(user_id)).json() == {"user_id": None}


def test_a_token_of_an_account_in_use_still_works(client):
    headers = _with_token(IN_USE)

    assert client.get("/needs-a-user", headers=headers).json() == {"user_id": IN_USE}
    assert client.get("/user-if-any", headers=headers).json() == {"user_id": IN_USE}


def test_an_unknown_account_is_still_answered_as_before(client):
    assert client.get("/needs-a-user", headers=_with_token(999)).json() == {"code": 13, "text": "User not found"}


@pytest.mark.parametrize("change", CHANGES, ids=CHANGE_IDS)
def test_a_token_stops_working_as_soon_as_the_account_is_taken_out_of_use(client, engine, change):
    headers = _with_token(IN_USE)
    assert client.get("/needs-a-user", headers=headers).json() == {"user_id": IN_USE}

    _take_out_of_use(engine, change)

    assert client.get("/needs-a-user", headers=headers).json() == UNAVAILABLE


def test_a_token_works_again_once_the_account_is_put_back_in_use(client, engine):
    headers = _with_token(IN_USE)
    _take_out_of_use(engine, {"status": Status.Block})
    assert client.get("/needs-a-user", headers=headers).json() == UNAVAILABLE

    _take_out_of_use(engine, {"status": Status.Normal})

    assert client.get("/needs-a-user", headers=headers).json() == {"user_id": IN_USE}


# --- The other places that accept a user's token ----------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("user_id", REFUSED)
async def test_remote_control_refuses_such_a_token(engine, user_id):
    with Session(engine) as s:
        with pytest.raises(HTTPException) as refused:
            await remote._auth_token_with_jti(_token(user_id), s)

    assert (refused.value.status_code, refused.value.detail) == (401, "Account is unavailable")


@pytest.mark.asyncio
async def test_remote_control_still_accepts_an_account_in_use(engine):
    with Session(engine) as s:
        auth, _jti = await remote._auth_token_with_jti(f"Bearer {_token(IN_USE)}", s)

        assert auth.user.id == IN_USE


@pytest.fixture
def trigger_events(engine, monkeypatch):
    """The trigger events WebSocket, without Redis."""

    async def no_listener():
        return None

    monkeypatch.setattr(triggers, "start_pubsub_listener", no_listener)
    monkeypatch.setattr(triggers, "get_redis_manager", lambda: MagicMock())
    monkeypatch.setattr(database, "session_make", lambda: Session(engine))
    monkeypatch.setattr(triggers, "active_websockets", {})
    app = FastAPI()
    app.include_router(triggers.router)
    path = next(route.path for route in app.routes if route.path.endswith("/subscribe"))

    def subscribe(user_id: int) -> dict:
        with TestClient(app).websocket_connect(path) as websocket:
            websocket.send_json({"type": "subscribe", "session_id": f"s-{user_id}", "auth_token": _token(user_id)})
            return websocket.receive_json()

    return subscribe


@pytest.mark.parametrize("user_id", REFUSED)
def test_the_trigger_events_socket_refuses_such_a_token(trigger_events, user_id):
    assert trigger_events(user_id) == {"type": "error", "message": "Authentication failed"}


def test_the_trigger_events_socket_still_accepts_an_account_in_use(trigger_events):
    assert trigger_events(IN_USE)["type"] == "connected"


# --- Local sign-in ------------------------------------------------------------------------


def test_local_sign_in_does_not_hand_out_a_token_that_would_be_refused(client, monkeypatch):
    monkeypatch.setenv(LOCAL_SINGLE_USER_MODE_ENV, "true")

    signed_in = client.post("/user/auto-login", json={}).json()

    # The deleted and the blocked accounts were active more recently.
    assert signed_in["email"] == "in-use@example.com"
    assert client.get("/needs-a-user", headers={"Authorization": f"Bearer {signed_in['token']}"}).json() == {
        "user_id": IN_USE
    }
