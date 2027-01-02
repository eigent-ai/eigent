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

"""The path resolver puts every folder where earlier versions put it.

The expected paths below are written out by hand, in their Windows and macOS
forms. They are the folders an existing installation already has on disk, so
a change to any of them would leave that installation without its data.
"""

from __future__ import annotations

from pathlib import Path, PurePosixPath, PureWindowsPath
from types import SimpleNamespace

import pytest

from app.file_access.path_resolver import (
    PathResolver,
    PathScope,
    get_path_resolver,
    owner_key,
    sanitize_email,
    sanitize_identity,
    set_path_resolver,
    settings_root,
    task_dir_name,
    with_path_resolver,
)
from app.utils import workspace_paths

WIN_HOME = PureWindowsPath(r"C:\Users\Ann")
MAC_HOME = PurePosixPath("/Users/ann")

SCOPE = PathScope(
    email="ann.lee@example.com",
    user_id=42,
    space_id="space_abc",
    project_id="p1",
    task_id="t1",
)

# method name -> (arguments, Windows form, macOS form)
EXPECTED: dict[str, tuple[tuple, str, str]] = {
    "home": ((), r"C:\Users\Ann", "/Users/ann"),
    "app_data_root": ((), r"C:\Users\Ann\.eigent", "/Users/ann/.eigent"),
    "new_files_root": ((), r"C:\Users\Ann\eigent", "/Users/ann/eigent"),
    "files_root": ((), r"C:\Users\Ann\eigent", "/Users/ann/eigent"),
    "owner_files_root": (
        (SCOPE,),
        r"C:\Users\Ann\eigent\user_42",
        "/Users/ann/eigent/user_42",
    ),
    "owner_data_root": (
        (SCOPE,),
        r"C:\Users\Ann\.eigent\user_42",
        "/Users/ann/.eigent/user_42",
    ),
    "workspace_state_root": (
        (SCOPE,),
        r"C:\Users\Ann\.eigent\workspaces\user_42",
        "/Users/ann/.eigent/workspaces/user_42",
    ),
    "space_root": (
        (SCOPE,),
        r"C:\Users\Ann\eigent\user_42\space_abc",
        "/Users/ann/eigent/user_42/space_abc",
    ),
    "session_files_root": (
        (SCOPE,),
        r"C:\Users\Ann\eigent\user_42\project_p1",
        "/Users/ann/eigent/user_42/project_p1",
    ),
    "task_files_root": (
        (SCOPE,),
        r"C:\Users\Ann\eigent\user_42\project_p1\task_t1",
        "/Users/ann/eigent/user_42/project_p1/task_t1",
    ),
    "new_task_files_root": (
        (SCOPE,),
        r"C:\Users\Ann\eigent\user_42\project_p1\task_t1",
        "/Users/ann/eigent/user_42/project_p1/task_t1",
    ),
    "legacy_task_files_root": (
        (SCOPE,),
        r"C:\Users\Ann\eigent\user_42\task_t1",
        "/Users/ann/eigent/user_42/task_t1",
    ),
    "task_output_root": (
        (SCOPE,),
        r"C:\Users\Ann\.eigent\user_42\spaces\space_abc\projects\p1\runs\t1",
        "/Users/ann/.eigent/user_42/spaces/space_abc/projects/p1/runs/t1",
    ),
    "session_workdir_root": (
        (SCOPE,),
        r"C:\Users\Ann\.eigent\user_42\spaces\space_abc\projects\p1\workdir",
        "/Users/ann/.eigent/user_42/spaces/space_abc/projects/p1/workdir",
    ),
    "task_log_root": (
        (SCOPE,),
        r"C:\Users\Ann\.eigent\user_42\project_p1\task_t1\camel_logs",
        "/Users/ann/.eigent/user_42/project_p1/task_t1/camel_logs",
    ),
    "legacy_task_log_root": (
        (SCOPE,),
        r"C:\Users\Ann\.eigent\user_42\task_t1\camel_logs",
        "/Users/ann/.eigent/user_42/task_t1/camel_logs",
    ),
    "runtime_root": (
        (SCOPE,),
        r"C:\Users\Ann\.eigent\user_42\runtime",
        "/Users/ann/.eigent/user_42/runtime",
    ),
    "task_runtime_root": (
        (SCOPE,),
        r"C:\Users\Ann\.eigent\user_42\runtime\project_p1\task_t1",
        "/Users/ann/.eigent/user_42/runtime/project_p1/task_t1",
    ),
    "skills_root": (
        (SCOPE,),
        r"C:\Users\Ann\.eigent\skills",
        "/Users/ann/.eigent/skills",
    ),
    "skill_config_root": (
        (SCOPE,),
        r"C:\Users\Ann\.eigent",
        "/Users/ann/.eigent",
    ),
    "mcp_config_path": (
        (SCOPE,),
        r"C:\Users\Ann\.eigent\mcp.json",
        "/Users/ann/.eigent/mcp.json",
    ),
    "mcp_auth_root": (
        (SCOPE,),
        r"C:\Users\Ann\.mcp-auth",
        "/Users/ann/.mcp-auth",
    ),
    "tool_token_root": (
        ("google_calendar", SCOPE),
        r"C:\Users\Ann\.eigent\tokens\google_calendar",
        "/Users/ann/.eigent/tokens/google_calendar",
    ),
    "browser_profiles_root": (
        (SCOPE,),
        r"C:\Users\Ann\.eigent\browser_profiles",
        "/Users/ann/.eigent/browser_profiles",
    ),
    "rag_storage_root": (
        (SCOPE,),
        r"C:\Users\Ann\.eigent\rag_storage",
        "/Users/ann/.eigent/rag_storage",
    ),
    "memory_root": (
        (),
        r"C:\Users\Ann\.eigent\memory",
        "/Users/ann/.eigent/memory",
    ),
    "run_journal_path": (
        (),
        r"C:\Users\Ann\.eigent\run-journal.sqlite3",
        "/Users/ann/.eigent/run-journal.sqlite3",
    ),
    "dispatch_sessions_root": (
        (),
        r"C:\Users\Ann\.eigent\dispatch\sessions",
        "/Users/ann/.eigent/dispatch/sessions",
    ),
    "upload_root": (
        (),
        r"C:\Users\Ann\.eigent\workspace",
        "/Users/ann/.eigent/workspace",
    ),
    "terminal_root": (
        (),
        r"C:\Users\Ann\.eigent\terminal",
        "/Users/ann/.eigent/terminal",
    ),
    "terminal_session_logs_root": (
        (),
        r"C:\Users\Ann\.eigent\terminal\session-logs",
        "/Users/ann/.eigent/terminal/session-logs",
    ),
    "terminal_base_venv_root": (
        ("1.2.3",),
        r"C:\Users\Ann\.eigent\venvs\terminal_base-1.2.3",
        "/Users/ann/.eigent/venvs/terminal_base-1.2.3",
    ),
    "bin_root": ((), r"C:\Users\Ann\.eigent\bin", "/Users/ann/.eigent/bin"),
    "user_bin_root": ((), r"C:\Users\Ann\.local\bin", "/Users/ann/.local/bin"),
    "tmp_root": ((), r"C:\Users\Ann\.eigent\tmp", "/Users/ann/.eigent/tmp"),
    "downloads_root": ((), r"C:\Users\Ann\Downloads", "/Users/ann/Downloads"),
}


def _resolver(home, existing: tuple[str, ...] = ()) -> PathResolver:
    return PathResolver(home=home, exists=lambda path: str(path) in existing)


@pytest.mark.parametrize("name", sorted(EXPECTED))
def test_folder_in_windows_form(name: str):
    arguments, windows, _ = EXPECTED[name]
    resolver = _resolver(WIN_HOME)

    assert str(getattr(resolver, name)(*arguments)) == windows


@pytest.mark.parametrize("name", sorted(EXPECTED))
def test_folder_in_macos_form(name: str):
    arguments, _, macos = EXPECTED[name]
    resolver = _resolver(MAC_HOME)

    assert str(getattr(resolver, name)(*arguments)) == macos


def test_every_folder_of_the_resolver_has_an_expected_path():
    """A new folder must be added to the table above, in both forms."""

    public = {
        name
        for name, value in vars(PathResolver).items()
        if callable(value) and not name.startswith("_")
    }
    # These take other arguments and have their own tests below.
    public -= {
        "owner_key",
        "made_space_roots",
        "skill_search_roots",
        "skill_config_path",
        "personal_skill_roots",
        "system_skill_roots",
        "space_settings_root",
        "space_skill_roots",
        "space_skill_config_path",
    }

    assert public == set(EXPECTED)


@pytest.mark.parametrize(
    ("home", "expected"),
    [
        (
            WIN_HOME,
            [
                ("repo", r"D:\work\site\skills"),
                ("repo", r"D:\work\site\.eigent\skills"),
                ("repo", r"D:\work\site\.camel\skills"),
                ("repo", r"D:\work\site\.agents\skills"),
                ("user", r"C:\Users\Ann\.eigent\skills"),
                ("user", r"C:\Users\Ann\.camel\skills"),
                ("user", r"C:\Users\Ann\.config\camel\skills"),
            ],
        ),
        (
            MAC_HOME,
            [
                ("repo", "/work/site/skills"),
                ("repo", "/work/site/.eigent/skills"),
                ("repo", "/work/site/.camel/skills"),
                ("repo", "/work/site/.agents/skills"),
                ("user", "/Users/ann/.eigent/skills"),
                ("user", "/Users/ann/.camel/skills"),
                ("user", "/Users/ann/.config/camel/skills"),
            ],
        ),
    ],
)
def test_skill_search_order(home, expected):
    working_directory = (
        PureWindowsPath(r"D:\work\site")
        if home is WIN_HOME
        else PurePosixPath("/work/site")
    )

    roots = _resolver(home).skill_search_roots(working_directory, SCOPE)

    assert [(kind, str(path)) for kind, path in roots[:-1]] == expected
    assert roots[-1] == ("system", Path("/etc/camel/skills"))


def test_skill_settings_file_for_an_account_and_for_the_computer():
    resolver = _resolver(MAC_HOME)

    assert str(resolver.skill_config_path("user_42")) == (
        "/Users/ann/.eigent/user_42/skills-config.json"
    )
    assert str(resolver.skill_config_path(None)) == (
        "/Users/ann/.eigent/skills-config.json"
    )


def test_files_are_found_in_the_app_data_folder_when_only_that_exists():
    only_app_data = _resolver(MAC_HOME, existing=("/Users/ann/.eigent",))
    both = _resolver(
        MAC_HOME, existing=("/Users/ann/.eigent", "/Users/ann/eigent")
    )

    assert str(only_app_data.files_root()) == "/Users/ann/.eigent"
    assert str(only_app_data.task_files_root(SCOPE)) == (
        "/Users/ann/.eigent/user_42/project_p1/task_t1"
    )
    # A new Task still starts in the visible folder.
    assert str(only_app_data.new_task_files_root(SCOPE)) == (
        "/Users/ann/eigent/user_42/project_p1/task_t1"
    )
    assert str(both.files_root()) == "/Users/ann/eigent"


@pytest.mark.parametrize(
    ("email", "user_id", "expected"),
    [
        ("ann.lee@example.com", 42, "user_42"),
        ("ann.lee@example.com", "42", "user_42"),
        ("ann.lee@example.com", None, "ann.lee"),
        ("ann.lee@example.com", "", "ann.lee"),
        ("ann.lee@example.com", "   ", "ann.lee"),
        ("ann.lee@example.com", "..", "ann.lee"),
        ("ann lee@example.com", None, "ann_lee"),
        ('a/b\\c:d*e?f"g<h>i|j@example.com', None, "a_b_c_d_e_f_g_h_i_j"),
        (".hidden.@example.com", None, "hidden"),
        ("ann@example.com", "a/b", "user_a_b"),
        ("", None, ""),
    ],
)
def test_owner_folder_name(email, user_id, expected):
    assert owner_key(email, user_id) == expected
    assert workspace_paths.runtime_owner_key(email, user_id) == expected


def test_names_are_safe_on_both_platforms():
    assert sanitize_identity(None) == ""
    assert sanitize_identity(7) == "7"
    assert sanitize_identity("..\\..\\x") == "_.._x"
    assert sanitize_email("first.last+tag@example.com") == "first.last+tag"
    assert task_dir_name("abc") == "task_abc"
    assert task_dir_name("task_abc") == "task_abc"


def test_places_where_a_space_folder_can_have_been_made(tmp_path):
    (tmp_path / ".eigent").mkdir()
    resolver = PathResolver(home=tmp_path)
    scope = PathScope(email="ann@example.com", user_id=42, space_id="space_a")
    before = resolver.space_root(scope)
    (tmp_path / "eigent").mkdir()

    assert resolver.space_root(scope) != before
    assert set(resolver.made_space_roots(scope)) == {
        before,
        resolver.space_root(scope),
    }


def test_blank_space_folder_name():
    resolver = _resolver(MAC_HOME)
    scope = PathScope(email="ann@example.com", user_id=42)

    assert resolver.space_root(scope).name == "space_scratch"
    assert (
        resolver.space_root(
            PathScope(email="ann@example.com", space_id="abc")
        ).name
        == "space_abc"
    )


def test_a_folder_that_needs_a_session_refuses_a_scope_without_one():
    resolver = _resolver(MAC_HOME)

    with pytest.raises(ValueError, match="project_id"):
        resolver.session_files_root(PathScope(email="ann@example.com"))
    with pytest.raises(ValueError, match="task_id"):
        resolver.task_files_root(
            PathScope(email="ann@example.com", project_id="p1")
        )


def test_identity_comes_from_the_auth_context_and_moves_nothing():
    auth = SimpleNamespace(user_id="caller-7", tenant_id="tenant-3")

    scope = SCOPE.for_identity(auth)

    assert (scope.principal_id, scope.tenant_id) == ("caller-7", "tenant-3")
    assert PathScope().principal_id == "local"
    assert PathScope().tenant_id == "default"
    resolver = _resolver(MAC_HOME)
    for name, (arguments, _, macos) in EXPECTED.items():
        swapped = tuple(scope if item is SCOPE else item for item in arguments)
        assert str(getattr(resolver, name)(*swapped)) == macos


def test_default_resolver_follows_the_home_folder(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)

    assert get_path_resolver().app_data_root() == tmp_path / ".eigent"
    assert get_path_resolver().files_root() == tmp_path / "eigent"

    (tmp_path / ".eigent").mkdir()
    assert get_path_resolver().files_root() == tmp_path / ".eigent"

    (tmp_path / "eigent").mkdir()
    assert get_path_resolver().files_root() == tmp_path / "eigent"


def test_settings_folder_does_not_follow_another_resolver(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(Path, "home", lambda: tmp_path)

    with with_path_resolver(_resolver(MAC_HOME)):
        assert settings_root() == tmp_path / ".eigent"


def test_another_resolver_is_used_only_while_it_is_set():
    default = get_path_resolver()
    other = _resolver(MAC_HOME)

    with with_path_resolver(other):
        assert get_path_resolver() is other
        assert str(workspace_paths.get_eigent_root()) == "/Users/ann/eigent"
    assert get_path_resolver() is default

    set_path_resolver(other)
    try:
        assert get_path_resolver() is other
    finally:
        set_path_resolver(None)
    assert isinstance(get_path_resolver(), PathResolver)
    assert get_path_resolver() is not other


def test_account_folders_of_an_existing_installation(tmp_path, monkeypatch):
    """The helpers the rest of the Brain calls give the folders on disk."""

    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    monkeypatch.delenv("EIGENT_WORKSPACE", raising=False)
    (tmp_path / "eigent").mkdir()
    email, user_id = "ann.lee@example.com", 42
    data = tmp_path / ".eigent"
    files = tmp_path / "eigent"
    paths = workspace_paths

    assert paths.get_eigent_root() == files
    assert paths.get_workspace_root() == data / "workspace"
    assert paths.project_root(email, "p1", user_id) == (
        files / "user_42" / "project_p1"
    )
    assert paths.project_root(email, "p1") == files / "ann.lee" / "project_p1"
    assert paths.project_task_root(email, "p1", "t1", user_id) == (
        files / "user_42" / "project_p1" / "task_t1"
    )
    assert paths.legacy_task_root(email, "t1") == files / "ann.lee" / "task_t1"
    assert paths.scratch_space_root(email, "space_abc", user_id) == (
        files / "user_42" / "space_abc"
    )
    assert paths.camel_log_root(email, "p1", "t1", user_id) == (
        data / "user_42" / "project_p1" / "task_t1" / "camel_logs"
    )
    assert paths.legacy_camel_log_root(email, "t1", user_id) == (
        data / "user_42" / "task_t1" / "camel_logs"
    )
    assert paths.runtime_owner_root(email, user_id) == (
        data / "user_42" / "runtime"
    )
    assert paths.runtime_task_root(email, "p1", "t1", user_id) == (
        data / "user_42" / "runtime" / "project_p1" / "task_t1"
    )
    assert paths.run_output_root(email, "s1", "p1", "r1", user_id) == (
        data / "user_42" / "spaces" / "s1" / "projects" / "p1" / "runs" / "r1"
    )
    assert paths.project_workdir_root(email, "s1", "p1", user_id) == (
        data / "user_42" / "spaces" / "s1" / "projects" / "p1" / "workdir"
    )
    assert paths.workspace_state_root(email, user_id) == (
        data / "workspaces" / "user_42"
    )
    # The folder that lists every account's records has no owner part.
    assert paths.workspace_state_root("") == data / "workspaces"
