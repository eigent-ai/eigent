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

"""Which folders a Space may use on a Brain that is not a person's computer."""

from pathlib import Path

import pytest

from app.utils.workspace_resolver import WorkspaceResolver

EMAIL = "user@example.com"


def _on_a_person_s_computer(monkeypatch, answer: bool) -> None:
    monkeypatch.setattr(
        "app.utils.workspace_resolver._binding_enabled_for_current_environment",
        lambda: answer,
    )


@pytest.fixture
def server(monkeypatch, tmp_path: Path) -> Path:
    """A Brain whose home and Space root are the same folder, as in the image."""
    data = tmp_path / "data"
    (data / ".eigent").mkdir(parents=True)
    monkeypatch.setenv("HOME", str(data))
    monkeypatch.setenv("USERPROFILE", str(data))
    _on_a_person_s_computer(monkeypatch, False)
    monkeypatch.setenv("EIGENT_SPACE_ROOT", str(data))
    return data


def _bind(folder: Path | str):
    return WorkspaceResolver().ensure_space_binding(
        EMAIL, "space_abc", str(folder), user_id="42"
    )


def test_a_folder_inside_the_space_root_can_be_used(server: Path):
    (server / "project").mkdir()

    binding = _bind(server / "project")

    assert Path(binding.workspace_root) == (server / "project").resolve()


def test_without_the_setting_every_folder_is_refused(
    server: Path, monkeypatch
):
    (server / "project").mkdir()
    monkeypatch.delenv("EIGENT_SPACE_ROOT")

    with pytest.raises(ValueError, match="disabled in this deployment"):
        _bind(server / "project")


@pytest.mark.parametrize(
    "name", [".", "../outside", "project/../../outside", ".eigent/x", "link"]
)
def test_other_folders_are_refused(server: Path, name: str):
    outside = server.parent / "outside"
    outside.mkdir()
    (server / "project").mkdir()
    (server / ".eigent" / "x").mkdir()
    (server / "link").symlink_to(outside, target_is_directory=True)

    with pytest.raises(ValueError, match="disabled in this deployment"):
        _bind(f"{server}/{name}")


def test_a_person_s_own_computer_is_not_limited_by_it(
    server: Path, monkeypatch
):
    _on_a_person_s_computer(monkeypatch, True)
    outside = server.parent / "outside"
    outside.mkdir()

    assert _bind(outside).workspace_root == str(outside.resolve())


def test_it_does_not_apply_where_callers_have_their_own_data(
    server: Path, monkeypatch
):
    (server / "project").mkdir()
    monkeypatch.setenv("EIGENT_BRAIN_AUTH_PROVIDER", "signed_token")

    with pytest.raises(ValueError, match="disabled in this deployment"):
        _bind(server / "project")
