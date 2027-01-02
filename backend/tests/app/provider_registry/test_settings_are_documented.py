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

"""The written list of settings, and the Brain's container file."""

from pathlib import Path

from app.file_access.storage import SPACE_FOLDERS_SETTING
from app.hands import container_sandbox
from app.provider_registry import PROVIDER_KINDS, PROVIDER_MODULES_SETTING
from app.utils.workspace_resolver import SPACE_ROOT_SETTING

BACKEND = Path(__file__).resolve().parents[3]


def test_every_provider_setting_is_in_the_written_list():
    readme = (BACKEND / "README.md").read_text(encoding="utf-8")
    settings = [
        PROVIDER_MODULES_SETTING,
        *(kind.setting for kind in PROVIDER_KINDS),
        container_sandbox.IMAGE_SETTING,
        container_sandbox.RUNTIME_SETTING,
        container_sandbox.SHELL_SETTING,
        container_sandbox.NETWORK_SETTING,
        container_sandbox.IDLE_SETTING,
        container_sandbox.USER_SETTING,
        SPACE_ROOT_SETTING,
        SPACE_FOLDERS_SETTING,
    ]

    missing = [name for name in settings if f"`{name}`" not in readme]

    assert missing == []


def test_the_brain_image_keeps_state_in_one_folder_and_no_local_settings():
    dockerfile = (BACKEND / "Dockerfile").read_text(encoding="utf-8")
    ignored = (BACKEND.parent / ".dockerignore").read_text(encoding="utf-8")

    # State lives under the one folder a volume is mounted on.
    assert "HOME=/data" in dockerfile
    assert 'VOLUME ["/data"]' in dockerfile
    # Without a folder for Spaces the image could not run a single Task.
    assert f"{SPACE_ROOT_SETTING}=/data" in dockerfile
    # The image copies backend/, so local env files must stay out of it.
    assert "COPY backend/ /app/backend/" in dockerfile
    lines = ignored.splitlines()
    assert "backend/.env" in lines
    assert "backend/.env.*" in lines
