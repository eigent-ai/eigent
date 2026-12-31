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

"""A client on another computer can leave the model to this Brain."""

import pytest
from fastapi import HTTPException

from app.controller.chat_controller import _use_brain_model
from app.model.chat import Chat

pytestmark = pytest.mark.unit

_SETTINGS = {
    "EIGENT_MODEL_PLATFORM": "openai",
    "EIGENT_MODEL_TYPE": "gpt-5.2",
    "EIGENT_MODEL_API_KEY": "brain-side",
    "EIGENT_MODEL_API_URL": "https://models.example/v1",
}


def _request() -> Chat:
    return Chat(
        task_id="run-1",
        project_id="project-1",
        question="hello",
        email="user@example.com",
        model_platform="",
        model_type="",
        api_key="",
        use_brain_model=True,
    )


def test_the_task_runs_on_the_model_of_this_brain(monkeypatch):
    for name, value in _SETTINGS.items():
        monkeypatch.setenv(name, value)
    chat = _request()

    _use_brain_model(chat)

    assert chat.model_platform == "openai"
    assert chat.model_type == "gpt-5.2"
    assert chat.api_key == "brain-side"
    assert chat.api_url == "https://models.example/v1"


def test_a_brain_without_a_model_says_what_to_set(monkeypatch):
    for name in _SETTINGS:
        monkeypatch.setenv(name, "")

    with pytest.raises(HTTPException) as refused:
        _use_brain_model(_request())

    assert refused.value.status_code == 409
    assert refused.value.detail["code"] == "model_not_configured"
    assert "EIGENT_MODEL_PLATFORM" in refused.value.detail["message"]
