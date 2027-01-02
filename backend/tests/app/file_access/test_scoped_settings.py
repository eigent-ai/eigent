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

"""Skills and tool server settings are found for the person and the Space.

The Skills folder, the Skills settings and the tool server settings are asked
from the path resolver each time, for whoever the running code works for.
One person on one computer gets the folders that were always used. A resolver
that keeps each person's folders apart gives each person their own, while
the Skills of a Space stay shared.
"""

from __future__ import annotations

from pathlib import Path, PurePosixPath, PureWindowsPath

import pytest

from app.agent.toolkit import skill_toolkit
from app.file_access.path_resolver import (
    PathResolver,
    PathScope,
    current_path_scope,
    path_scope,
    with_path_resolver,
)
from app.run_context import RunContext, run_context_scope
from app.service import mcp_config, skill_config_service, skill_service

WIN_HOME = PureWindowsPath(r"C:\Users\Ann")
MAC_HOME = PurePosixPath("/Users/ann")

ANN = PathScope(email="ann@example.com", user_id=1, principal_id="ann")
BEN = PathScope(email="ben@example.com", user_id=2, principal_id="ben")


class PerPersonResolver(PathResolver):
    """Keeps each person's Skills and settings in a folder of their own."""

    def _person(self, scope: PathScope | None) -> Path:
        person = (scope or PathScope()).principal_id
        return self.app_data_root() / "people" / person

    def skills_root(self, scope: PathScope | None = None) -> Path:
        return self._person(scope) / "skills"

    def skill_config_root(self, scope: PathScope | None = None) -> Path:
        return self._person(scope)

    def mcp_config_path(self, scope: PathScope | None = None) -> Path:
        return self._person(scope) / "mcp.json"

    def mcp_auth_root(self, scope: PathScope | None = None) -> Path:
        return self._person(scope) / "mcp-auth"

    def personal_skill_roots(
        self, scope: PathScope | None = None
    ) -> list[Path]:
        return [self.skills_root(scope)]


def _resolver(home) -> PathResolver:
    return PathResolver(home=home, exists=lambda _path: False)


@pytest.mark.parametrize(
    ("home", "space", "settings", "skills", "config"),
    [
        (
            WIN_HOME,
            PureWindowsPath(r"D:\work\site"),
            r"D:\work\site\.eigent",
            [
                r"D:\work\site\skills",
                r"D:\work\site\.eigent\skills",
                r"D:\work\site\.camel\skills",
                r"D:\work\site\.agents\skills",
            ],
            r"D:\work\site\.eigent\skills-config.json",
        ),
        (
            MAC_HOME,
            PurePosixPath("/work/site"),
            "/work/site/.eigent",
            [
                "/work/site/skills",
                "/work/site/.eigent/skills",
                "/work/site/.camel/skills",
                "/work/site/.agents/skills",
            ],
            "/work/site/.eigent/skills-config.json",
        ),
    ],
)
def test_a_spaces_skills_and_settings_live_in_its_folder(
    home, space, settings, skills, config
):
    resolver = _resolver(home)

    assert str(resolver.space_settings_root(space)) == settings
    assert [str(path) for path in resolver.space_skill_roots(space)] == skills
    assert str(resolver.space_skill_config_path(space)) == config


@pytest.mark.parametrize(
    ("home", "expected"),
    [
        (
            WIN_HOME,
            [
                r"C:\Users\Ann\.eigent\skills",
                r"C:\Users\Ann\.camel\skills",
                r"C:\Users\Ann\.config\camel\skills",
            ],
        ),
        (
            MAC_HOME,
            [
                "/Users/ann/.eigent/skills",
                "/Users/ann/.camel/skills",
                "/Users/ann/.config/camel/skills",
            ],
        ),
    ],
)
def test_a_persons_own_skill_folders(home, expected):
    resolver = _resolver(home)

    assert [str(p) for p in resolver.personal_skill_roots(ANN)] == expected
    assert resolver.system_skill_roots() == [Path("/etc/camel/skills")]


def test_nobody_in_particular_when_no_scope_and_no_run():
    assert current_path_scope() == PathScope()


def test_the_scope_is_the_run_that_is_running(tmp_path):
    context = RunContext(
        space_id="space-1",
        project_id="project-1",
        run_id="run-1",
        task_id="run-1",
        email="ann@example.com",
        user_id="1",
        working_directory=tmp_path,
        task_output_root=tmp_path,
        camel_log_dir=tmp_path,
        binding_source="default",
        workdir_mode=None,
        browser_port=9222,
    )

    with run_context_scope(context):
        scope = current_path_scope()

    assert scope == PathScope(
        email="ann@example.com",
        user_id="1",
        space_id="space-1",
        project_id="project-1",
        task_id="run-1",
    )
    assert current_path_scope() == PathScope()


def test_a_scope_set_by_hand_wins_and_ends_with_its_block():
    with path_scope(ANN):
        assert current_path_scope() is ANN
        with path_scope(BEN):
            assert current_path_scope() is BEN
        assert current_path_scope() is ANN
    assert current_path_scope() == PathScope()


def test_one_person_on_one_computer_keeps_the_same_folders(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    data = tmp_path / ".eigent"

    for scope in (None, ANN, BEN):
        assert skill_service.skills_root(scope) == data / "skills"
        assert skill_config_service.skill_config_root(scope) == data
        assert mcp_config.get_mcp_config_path(scope) == data / "mcp.json"
    with path_scope(ANN):
        assert skill_service.skills_root() == data / "skills"
        assert skill_toolkit._get_user_config_path("1") == (
            data / "user_1" / "skills-config.json"
        )
        assert skill_toolkit._get_user_config_path(None) == (
            data / "skills-config.json"
        )


def test_each_person_gets_their_own_skills_and_settings(tmp_path):
    resolver = PerPersonResolver(home=tmp_path)
    people = tmp_path / ".eigent" / "people"

    with with_path_resolver(resolver):
        with path_scope(ANN):
            ann = (
                skill_service.skills_root(),
                skill_config_service.skill_config_root(),
                mcp_config.get_mcp_config_path(),
            )
        with path_scope(BEN):
            ben = (
                skill_service.skills_root(),
                skill_config_service.skill_config_root(),
                mcp_config.get_mcp_config_path(),
            )

    assert ann == (
        people / "ann" / "skills",
        people / "ann",
        people / "ann" / "mcp.json",
    )
    assert ben == (
        people / "ben" / "skills",
        people / "ben",
        people / "ben" / "mcp.json",
    )


def test_a_skill_one_person_installs_is_not_listed_for_another(tmp_path):
    resolver = PerPersonResolver(home=tmp_path)

    with with_path_resolver(resolver):
        with path_scope(ANN):
            skill = skill_service.skills_root() / "weekly-report"
            skill.mkdir(parents=True)
            (skill / "SKILL.md").write_text(
                "---\nname: weekly-report\ndescription: Writes the report\n"
                "---\nSteps.\n",
                encoding="utf-8",
            )
            ann = [item["name"] for item in skill_service.skills_scan()]
        with path_scope(BEN):
            ben = [item["name"] for item in skill_service.skills_scan()]

    # Both people get the example Skills that ship with the app.
    assert "weekly-report" in ann
    assert "weekly-report" not in ben
    assert set(ben) == set(ann) - {"weekly-report"}


def test_tool_servers_one_person_adds_are_not_read_by_another(tmp_path):
    resolver = PerPersonResolver(home=tmp_path)

    with with_path_resolver(resolver):
        with path_scope(ANN):
            mcp_config.add_mcp("notes", {"command": "npx", "args": ["notes"]})
            ann = mcp_config.read_mcp_config()["mcpServers"]
        with path_scope(BEN):
            ben = mcp_config.read_mcp_config()["mcpServers"]

    assert list(ann) == ["notes"]
    assert ben == {}


def test_the_skills_of_a_space_are_the_same_for_everyone_in_it(tmp_path):
    resolver = PerPersonResolver(home=tmp_path)
    space = tmp_path / "space"

    for_ann = resolver.skill_search_roots(space, ANN)
    for_ben = resolver.skill_search_roots(space, BEN)

    shared = [path for kind, path in for_ann if kind == "repo"]
    assert shared == [path for kind, path in for_ben if kind == "repo"]
    assert shared == resolver.space_skill_roots(space)
    own_ann = [path for kind, path in for_ann if kind == "user"]
    own_ben = [path for kind, path in for_ben if kind == "user"]
    assert own_ann == [tmp_path / ".eigent" / "people" / "ann" / "skills"]
    assert own_ben == [tmp_path / ".eigent" / "people" / "ben" / "skills"]
    assert not set(own_ann) & set(own_ben)
