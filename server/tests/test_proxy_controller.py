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
"""The Google search proxy sends the query as one encoded parameter."""

import json
from types import SimpleNamespace
from urllib.parse import parse_qs, urlparse

import pytest
import requests
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.domains.mcp.api import proxy_controller
from app.shared.auth.user_auth import key_must

TEST_KEY = "TEST_KEY"
TEST_CX = "TEST_CX"


@pytest.fixture
def sent_params(monkeypatch):
    """Run a search through the real route and return the parameters sent to Google."""
    monkeypatch.setenv("GOOGLE_API_KEY", TEST_KEY)
    monkeypatch.setenv("SEARCH_ENGINE_ID", TEST_CX)
    sent = []

    def fake_get(url):
        sent.append(url)
        reply = requests.Response()
        reply.status_code = 200
        reply._content = json.dumps({"items": []}).encode()
        return reply

    monkeypatch.setattr(proxy_controller.requests, "get", fake_get)
    app = FastAPI()
    app.include_router(proxy_controller.router)
    app.dependency_overrides[key_must] = lambda: SimpleNamespace(user_id=1)

    with TestClient(app) as client:

        def search(query: str, **params) -> dict:
            response = client.get("/proxy/google", params={"query": query, **params})
            assert response.status_code == 200
            assert len(sent) == 1
            parsed = urlparse(sent.pop())
            assert parsed.fragment == ""
            return parse_qs(parsed.query)

        yield search


@pytest.mark.parametrize(
    "query",
    [
        "python tutorial",
        "key=value&other=test",
        "AT&T earnings",
        "C# programming",
        "C++ templates",
        "eigent AI asistan",
        "100% sure?",
        "café",
    ],
)
def test_the_query_arrives_whole(sent_params, query):
    params = sent_params(query)

    assert params["q"] == [query]
    assert params["key"] == [TEST_KEY]
    assert params["cx"] == [TEST_CX]
    assert params["num"] == ["10"]


def test_a_query_cannot_add_or_replace_parameters(sent_params):
    query = "test&key=STOLEN_KEY&cx=STOLEN_CX&searchType=image"

    params = sent_params(query)

    assert params["key"] == [TEST_KEY]
    assert params["cx"] == [TEST_CX]
    assert params["q"] == [query]
    assert "searchType" not in params


def test_image_search_still_adds_its_parameter(sent_params):
    params = sent_params("cats", search_type="image")

    assert params["q"] == ["cats"]
    assert params["searchType"] == ["image"]
