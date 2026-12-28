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

"""No module of the Brain builds a folder from the home folder itself.

Folders come from ``app.file_access.path_resolver``. This test reads every
file under ``backend/app`` and fails when one of them reaches for the home
folder on its own:

* ``Path.home()``
* ``os.path.expanduser("~")``
* a text that starts with ``~/``, such as ``"~/.eigent/workspace"``
* the ``HOME`` or ``USERPROFILE`` environment variable

If this test fails on your change, ask the resolver for the folder, or add a
folder to the resolver. Do not add your file to ``NOT_YET_MOVED``: that list
only names code that was written before the resolver, and it only gets
shorter.
"""

from __future__ import annotations

import ast
import re
from pathlib import Path

APP_ROOT = Path(__file__).resolve().parents[3] / "app"

# The one module that may name the home folder.
RESOLVER = "file_access/path_resolver.py"

# Files written before the resolver, with how many fixed roots each still
# has. Lower a number when you move one; remove the line at zero.
NOT_YET_MOVED: dict[str, int] = {
    "agent/factory/toolkit_assembler.py": 1,
    "agent/toolkit/audio_analysis_toolkit.py": 1,
    "agent/toolkit/excel_toolkit.py": 1,
    "agent/toolkit/file_write_toolkit.py": 1,
    "agent/toolkit/google_calendar_toolkit.py": 3,
    "agent/toolkit/hybrid_browser_python_toolkit.py": 1,
    "agent/toolkit/hybrid_browser_toolkit.py": 1,
    "agent/toolkit/linkedin_toolkit.py": 1,
    "agent/toolkit/notion_mcp_toolkit.py": 1,
    "agent/toolkit/pptx_toolkit.py": 1,
    "agent/toolkit/pyautogui_toolkit.py": 1,
    "agent/toolkit/rag_toolkit.py": 1,
    "agent/toolkit/screenshot_toolkit.py": 1,
    "agent/toolkit/skill_toolkit.py": 5,
    "agent/toolkit/terminal_toolkit.py": 3,
    "agent/toolkit/video_analysis_toolkit.py": 1,
    "agent/toolkit/video_download_toolkit.py": 1,
    "agent/tools.py": 1,
    "auth/cli_access.py": 2,
    "component/command.py": 2,
    "component/environment.py": 1,
    "controller/file_controller.py": 3,
    "controller/tool_controller.py": 9,
    "dispatch/sessions.py": 1,
    "file_access/local_file_access.py": 1,
    "file_access/upload_file_access.py": 1,
    "hands/capabilities.py": 6,
    "hands/environment_hands.py": 2,
    "hands/full_hands.py": 2,
    "hands/remote_hands.py": 1,
    "hands/sandbox_hands.py": 1,
    "lightweight_memory/legacy_importer.py": 1,
    "memory/paths.py": 1,
    "model/chat.py": 2,
    "router_layer/hands_resolver.py": 2,
    "run_journal/paths.py": 1,
    "service/mcp_config.py": 1,
    "service/skill_config_service.py": 1,
    "service/skill_service.py": 1,
    "utils/browser_launcher.py": 1,
    "utils/file_utils.py": 3,
    "utils/runtime_environment_cleanup.py": 3,
    "utils/runtime_storage.py": 1,
    "workspace_config/legacy_migration.py": 1,
}

_HOME_TEXT = re.compile(r"^~[/\\].")
_HOME_VARIABLES = {"HOME", "USERPROFILE"}
_PATH_CLASSES = {"Path", "PosixPath", "WindowsPath"}


def _text(node: ast.AST | None) -> str | None:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    return None


def _name(node: ast.AST) -> str | None:
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        return node.attr
    return None


def fixed_roots(source: str) -> list[tuple[int, str]]:
    """Return ``(line, what)`` for each fixed root in ``source``."""

    found: list[tuple[int, str]] = []
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Call):
            function = node.func
            called = _name(function)
            first = _text(node.args[0]) if node.args else None
            if (
                called == "home"
                and isinstance(function, ast.Attribute)
                and _name(function.value) in _PATH_CLASSES
            ):
                found.append((node.lineno, "Path.home()"))
            elif called == "expanduser" and first == "~":
                found.append((node.lineno, 'expanduser("~")'))
            elif called in {"get", "getenv"} and first in _HOME_VARIABLES:
                found.append((node.lineno, f"environment variable {first}"))
        elif isinstance(node, ast.Subscript):
            key = _text(node.slice)
            if key in _HOME_VARIABLES and _name(node.value) == "environ":
                found.append((node.lineno, f"environment variable {key}"))
        else:
            text = _text(node)
            if text is not None and _HOME_TEXT.match(text):
                found.append((node.lineno, repr(text)))
    return sorted(found)


def _scan() -> dict[str, list[tuple[int, str]]]:
    result: dict[str, list[tuple[int, str]]] = {}
    for path in sorted(APP_ROOT.rglob("*.py")):
        relative = path.relative_to(APP_ROOT).as_posix()
        if relative == RESOLVER:
            continue
        found = fixed_roots(path.read_text(encoding="utf-8"))
        if found:
            result[relative] = found
    return result


def test_no_module_builds_a_folder_from_the_home_folder():
    problems = []
    for relative, found in _scan().items():
        allowed = NOT_YET_MOVED.get(relative, 0)
        if len(found) > allowed:
            listing = ", ".join(f"line {line}: {what}" for line, what in found)
            problems.append(
                f"app/{relative}: {len(found)} fixed roots, "
                f"{allowed} allowed ({listing})"
            )

    assert not problems, (
        "Ask app.file_access.path_resolver for these folders:\n"
        + "\n".join(problems)
    )


def test_the_list_of_old_code_only_names_files_that_still_need_it():
    scanned = _scan()
    stale = sorted(
        relative
        for relative, allowed in NOT_YET_MOVED.items()
        if len(scanned.get(relative, [])) < allowed
    )

    assert not stale, (
        "These files have fewer fixed roots than NOT_YET_MOVED allows. "
        f"Lower their numbers: {stale}"
    )


def test_the_check_sees_each_kind_of_fixed_root():
    source = "\n".join(
        [
            "import os",
            "from pathlib import Path",
            "a = Path.home() / '.eigent'",
            "b = os.path.expanduser('~')",
            "c = os.path.expanduser('~/.eigent/tmp/')",
            "d = Path('~/Downloads').expanduser()",
            "e = os.environ['HOME']",
            "f = os.environ.get('USERPROFILE')",
            "g = os.getenv('HOME')",
            "h = f'~/.eigent/browser_profiles/{port}'",
        ]
    )

    assert [line for line, _ in fixed_roots(source)] == [
        3,
        4,
        5,
        6,
        7,
        8,
        9,
        10,
    ]


def test_the_check_leaves_other_uses_alone():
    source = "\n".join(
        [
            "from pathlib import Path",
            "from app.file_access.path_resolver import get_path_resolver",
            "a = get_path_resolver().home()",
            "b = Path(configured).expanduser()",
            "c = value.startswith(('~/', '/'))",
            "d = value.startswith('~')",
            "e = space_root / '.eigent' / 'skills'",
            "f = {'HOME': root}",
            "g = f'~/{part}/' in command",
            "h = os.environ.get('APPDATA')",
        ]
    )

    assert fixed_roots(source) == []
