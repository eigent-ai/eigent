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

"""The sign-in redirect page passes the code on to the desktop app unchanged."""

import json
import re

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


def code_literal(body: str) -> str:
    """The JavaScript string literal the page assigns to `code`."""
    return re.search(r"^\s*const code = (.*);$", body, re.MULTILINE).group(1)


def test_a_normal_code_is_sent_to_the_app(client):
    response = client.get("/redirect/callback", params={"code": "abc-123_XYZ"})

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/html")
    assert response.headers["cache-control"] == "no-store"
    assert code_literal(response.text) == '"abc-123_XYZ"'
    assert '"eigent://callback?code=" + encodeURIComponent(code);' in response.text
    assert "window.location.href = finalUrl;" in response.text


def test_markup_in_the_code_is_passed_on_as_text(client):
    code = "</script><script>text</script>"

    body = client.get("/redirect/callback", params={"code": code}).text

    assert code not in body
    assert "<script>text" not in body
    assert body.lower().count("<script") == 1
    assert body.lower().count("</script") == 1
    assert json.loads(code_literal(body)) == code


@pytest.mark.parametrize(
    "code",
    [
        "<!--<script>",
        "-->",
        "a&b=c",
        '"; text; //',
        "\\",
        "line one\nline two",
        "a\u2028b\u2029c",
    ],
)
def test_special_characters_are_escaped_and_the_value_is_unchanged(client, code):
    literal = code_literal(client.get("/redirect/callback", params={"code": code}).text)

    assert not set("<>&\u2028\u2029") & set(literal)
    assert json.loads(literal) == code


def test_the_page_depends_only_on_the_code(client):
    client.cookies.set("session_marker", "cookie-value-1234")

    response = client.get("/redirect/callback", params={"code": "abc"})

    assert "session_marker=cookie-value-1234" in response.request.headers["cookie"]
    assert "session_marker" not in response.text
    assert "cookie-value-1234" not in response.text
