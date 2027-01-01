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

"""A share link answers 400 for any bad token, and can be given a maximum age.

Everything in ``chat_share`` is read through the module at the time of use:
another test reloads that module, which replaces its classes.
"""

import inspect
import logging
from datetime import UTC, datetime, timedelta

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from itsdangerous import TimestampSigner, URLSafeTimedSerializer
from sqlalchemy.pool import StaticPool
from sqlmodel import Session, SQLModel, create_engine

import app as application
from app.core.database import session as session_dependency
from app.domains.chat.api import share_controller
from app.model.chat import chat_share
from app.model.chat.chat_history import ChatHistory
from app.model.chat.chat_step import ChatStep

TASK = "task-shared"
DAY = timedelta(days=1)
NOW = datetime.now(UTC).replace(microsecond=0)
INVALID = {"detail": "Share link is invalid."}
EXPIRED = {"detail": "Share link has expired."}
MAX_AGE = "CHAT_SHARE_MAX_AGE_SECONDS"
EXEMPT_BEFORE = "CHAT_SHARE_MAX_AGE_EXEMPT_BEFORE"
UNUSED = "CHAT_SHARE_EXPIRATION_SECONDS"
THIRTY_DAYS = str(30 * 24 * 60 * 60)


def _configure(monkeypatch, max_age: str | None = None, exempt_before: str | None = None) -> None:
    for name, value in ((MAX_AGE, max_age), (EXEMPT_BEFORE, exempt_before), (UNUSED, None)):
        if value is None:
            monkeypatch.delenv(name, raising=False)
        else:
            monkeypatch.setenv(name, value)


@pytest.fixture(autouse=True)
def default_configuration(monkeypatch):
    """A server that sets none of the variables, whatever the environment of the test run holds."""
    _configure(monkeypatch)


def _good(task_id: str = TASK) -> str:
    return chat_share.ChatShare.generate_token(task_id)


def _link(created: datetime, task_id=TASK, key: str | None = None) -> str:
    """A share link exactly as the server makes one, but created at the given moment."""

    class SignedThen(TimestampSigner):
        def get_timestamp(self) -> int:
            return int(created.timestamp())

    share = chat_share.ChatShare
    return URLSafeTimedSerializer(key or share.SECRET_KEY, signer=SignedThen).dumps(task_id, salt=share.SALT)


def _aged(age: timedelta) -> str:
    return _link(NOW - age)


@pytest.fixture
def client():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    SQLModel.metadata.create_all(engine, tables=[ChatHistory.__table__, ChatStep.__table__])
    with Session(engine) as s:
        s.add(
            ChatHistory(
                user_id=1,
                task_id=TASK,
                question="q",
                language="en",
                model_platform="p",
                model_type="m",
                api_key="",
                api_url="",
            )
        )
        s.add(ChatStep(task_id=TASK, step="s", data="{}"))
        s.commit()

    def override():
        with Session(engine) as s:
            yield s

    app = FastAPI()
    app.include_router(share_controller.router, prefix="/api/v1")
    app.dependency_overrides[session_dependency] = override
    # A handler that crashes answers 500 here, as it would on a server, instead of failing the test run.
    yield TestClient(app, raise_server_exceptions=False)
    engine.dispose()


def _open(client: TestClient, token: str) -> list:
    """Both public routes for one link."""
    return [
        client.get(f"/api/v1/chat/share/info/{token}"),
        client.get(f"/api/v1/chat/share/playback/{token}"),
    ]


def _statuses(client: TestClient, token: str) -> list[int]:
    return [response.status_code for response in _open(client, token)]


# --- A token the server cannot read ---------------------------------------------------

BAD_TOKENS = {
    "one word": lambda: "abc",
    "three parts of nothing": lambda: "a.b.c",
    "dots only": lambda: "....",
    "last character cut": lambda: _good()[:-1],
    "one character added": lambda: _good() + "x",
    "signature of another link": lambda: _good().rsplit(".", 1)[0] + "." + _good("other").rsplit(".", 1)[1],
    "payload swapped": lambda: _good("other").split(".", 1)[0] + "." + _good().split(".", 1)[1],
    "with the task id the app appends": lambda: f"{_good()}__{TASK}",
    "not ascii": lambda: "é.ü.ñ",
    "percent escapes": lambda: "%00%ff.%00.%00",
    "very long": lambda: "a" * 5000,
    "a sign-in token": lambda: "eyJhbGciOiJIUzI1NiJ9.eyJpZCI6MX0.c2lnbmF0dXJl",
}


@pytest.mark.parametrize("token", BAD_TOKENS.values(), ids=BAD_TOKENS.keys())
def test_a_token_that_cannot_be_read_answers_400(client, token):
    for response in _open(client, token()):
        assert response.status_code == 400
        assert response.json() == INVALID


def test_a_link_signed_with_another_key_answers_400(client):
    for response in _open(client, _link(NOW, key="some-other-key")):
        assert (response.status_code, response.json()) == (400, INVALID)


def test_a_genuine_token_that_does_not_carry_a_task_id_answers_400(client):
    for response in _open(client, _link(NOW, task_id={"task_id": TASK})):
        assert (response.status_code, response.json()) == (400, INVALID)


def test_a_fresh_link_works(client):
    info, playback = _open(client, _good())

    assert (info.status_code, info.json()["question"]) == (200, "q")
    assert playback.status_code == 200
    assert '"task_id": "task-shared"' in playback.text


def test_a_genuine_link_to_a_task_that_is_gone_answers_404(client):
    assert client.get(f"/api/v1/chat/share/info/{_good('no-such-task')}").status_code == 404


# --- Age: no limit unless the server sets one -------------------------------------------


def test_links_do_not_expire_unless_a_limit_is_set():
    assert chat_share.share_link_max_age_seconds() == 0
    assert chat_share.share_links_exempt_before() is None


@pytest.mark.parametrize("age", [timedelta(0), DAY, 31 * DAY, 3650 * DAY])
def test_without_a_limit_a_link_of_any_age_works(client, age):
    assert _statuses(client, _aged(age)) == [200, 200]


def test_zero_means_links_never_expire(client, monkeypatch):
    _configure(monkeypatch, max_age="0")

    assert _statuses(client, _aged(3650 * DAY)) == [200, 200]


@pytest.mark.parametrize("age", [timedelta(0), DAY, 29 * DAY])
def test_a_link_younger_than_the_limit_works(client, monkeypatch, age):
    _configure(monkeypatch, max_age=THIRTY_DAYS)

    assert _statuses(client, _aged(age)) == [200, 200]


@pytest.mark.parametrize("age", [31 * DAY, 365 * DAY])
def test_a_link_older_than_the_limit_answers_400(client, monkeypatch, age):
    _configure(monkeypatch, max_age=THIRTY_DAYS)

    for response in _open(client, _aged(age)):
        assert (response.status_code, response.json()) == (400, EXPIRED)


def test_the_setting_earlier_versions_read_does_not_shorten_a_link(client, monkeypatch):
    # It was read but never applied to a link: a server that still carries it must not get a limit from it.
    monkeypatch.setenv(UNUSED, "86400")

    assert _statuses(client, _aged(2 * DAY)) == [200, 200]


@pytest.mark.parametrize("value", ["86400", "a day"])
def test_the_setting_earlier_versions_read_is_reported_and_never_stops_the_start(monkeypatch, caplog, value):
    monkeypatch.setenv(UNUSED, value)

    with caplog.at_level(logging.WARNING, logger=chat_share.logger.name):
        chat_share.check_share_link_settings()

    assert [record.getMessage() for record in caplog.records] == [
        f"{UNUSED} is set but is not used. Share links do not expire unless {MAX_AGE} is set."
    ]


# --- Links that were sent before the limit was set ----------------------------------------


def test_links_created_before_the_exemption_date_keep_working(client, monkeypatch):
    switch_on = NOW - 40 * DAY
    _configure(monkeypatch, max_age=THIRTY_DAYS, exempt_before=switch_on.isoformat())

    sent_long_ago = _link(switch_on - 400 * DAY)
    sent_just_before = _link(switch_on - timedelta(seconds=1))
    sent_just_after = _link(switch_on + timedelta(seconds=1))

    assert _statuses(client, sent_long_ago) == [200, 200]
    assert _statuses(client, sent_just_before) == [200, 200]
    # 40 days old and created under the limit: expired like any other.
    assert [response.json() for response in _open(client, sent_just_after)] == [EXPIRED, EXPIRED]


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("2027-01-31T00:00:00Z", datetime(2027, 1, 31, tzinfo=UTC)),
        ("2027-01-31", datetime(2027, 1, 31, tzinfo=UTC)),
        ("2027-01-31T08:00:00+08:00", datetime(2027, 1, 31, tzinfo=UTC)),
    ],
)
def test_the_exemption_date_is_read_as_utc_unless_it_says_otherwise(monkeypatch, value, expected):
    _configure(monkeypatch, exempt_before=value)

    assert chat_share.share_links_exempt_before() == expected


# --- Settings that cannot be read ---------------------------------------------------------


@pytest.mark.parametrize(
    ("max_age", "exempt_before"),
    [("a month", None), ("-1", None), ("30.5", None), (None, "next week"), (None, "31/01/2027")],
)
def test_a_setting_that_cannot_be_read_stops_the_start(monkeypatch, max_age, exempt_before):
    _configure(monkeypatch, max_age, exempt_before)

    with pytest.raises(chat_share.ShareLinkConfigError):
        chat_share.check_share_link_settings()


def test_the_server_checks_these_settings_before_it_opens_any_connection(monkeypatch):
    _configure(monkeypatch, max_age="a month")
    opened = []
    monkeypatch.setattr(application.aioredis, "from_url", lambda *args, **kwargs: opened.append(args))

    with pytest.raises(ValueError, match=MAX_AGE):
        with TestClient(FastAPI(lifespan=application.lifespan)):
            pass

    assert opened == []
    assert "check_share_link_settings()" in inspect.getsource(application.lifespan)


def test_a_setting_that_cannot_be_read_never_keeps_old_links_alive(client, monkeypatch):
    """Only reachable when the start-up check was skipped: the limit that was asked for cannot be applied."""
    _configure(monkeypatch, max_age="a month")

    for response in _open(client, _aged(DAY)):
        assert (response.status_code, response.json()) == (400, EXPIRED)


# --- The check itself -----------------------------------------------------------------------


def test_verify_token_tells_a_bad_link_from_an_old_one(monkeypatch):
    share = chat_share.ChatShare

    assert share.verify_token(_good()) == TASK
    with pytest.raises(chat_share.ShareLinkInvalid) as bad:
        share.verify_token("abc")
    assert not isinstance(bad.value, chat_share.ShareLinkExpired)
    assert issubclass(chat_share.ShareLinkExpired, chat_share.ShareLinkInvalid)

    _configure(monkeypatch, max_age=THIRTY_DAYS)
    assert share.verify_token(_good(), now=NOW + 29 * DAY) == TASK
    with pytest.raises(chat_share.ShareLinkExpired):
        share.verify_token(_good(), now=NOW + 31 * DAY)
