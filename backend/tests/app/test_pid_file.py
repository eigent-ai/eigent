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

"""The PID file is for the dev server, and must stay out of a packaged app."""

from __future__ import annotations

from pathlib import Path

import pytest

import main as main_module

pytestmark = pytest.mark.unit


def test_a_source_checkout_uses_the_pid_file():
    project_root = Path(main_module.__file__).parent.parent

    assert main_module.uses_pid_file(project_root)


def test_a_packaged_app_does_not_use_the_pid_file(tmp_path: Path):
    # Contents/Resources of the macOS app, with the backend next to the
    # prebuilt runtime. A file written here breaks the app's signature.
    (tmp_path / "backend").mkdir()
    (tmp_path / "prebuilt").mkdir()

    assert not main_module.uses_pid_file(tmp_path)


@pytest.mark.asyncio
async def test_writing_the_pid_file_creates_its_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    runtime = tmp_path / "runtime"
    monkeypatch.setattr(main_module, "dir", runtime)

    await main_module.write_pid_file()

    assert (runtime / "run.pid").read_text().isdigit()
