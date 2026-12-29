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

"""The sign-in redirect page is the same for every request; its script opens the desktop app."""

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import redirect_controller


@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(redirect_controller.router)
    with TestClient(app) as test_client:
        yield test_client


def test_the_page_opens_the_app_with_the_code_from_its_address(client):
    response = client.get("/redirect/callback", params={"code": "abc-123_XYZ"})

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")
    assert response.headers["cache-control"] == "no-store"
    assert 'new URLSearchParams(window.location.search).get("code")' in response.text
    assert '"eigent://callback?code=" + encodeURIComponent(code);' in response.text
    assert response.text.count("<script") == 1


@pytest.mark.parametrize(
    "code",
    [
        "abc-123_XYZ",
        "</script><script>text</script>",
        "<!--<script>",
        "a&b=c",
        '"; text; //',
        "line one\nline two",
        "a\u2028b\u2029c",
    ],
)
def test_the_page_is_the_same_for_every_code(client, code):
    response = client.get("/redirect/callback", params={"code": code})

    assert response.status_code == 200
    assert response.text == redirect_controller.REDIRECT_PAGE
    assert code not in response.text


def test_the_page_does_not_depend_on_cookies(client):
    client.cookies.set("session_marker", "cookie-value-1234")

    response = client.get("/redirect/callback", params={"code": "abc-123"})

    assert "session_marker=cookie-value-1234" in response.request.headers["cookie"]
    assert response.text == redirect_controller.REDIRECT_PAGE


def test_a_request_without_a_code_is_rejected(client):
    assert client.get("/redirect/callback").status_code == 422
