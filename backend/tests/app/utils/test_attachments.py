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
"""Chat attachments outside the Space are named as readable in place."""

import runpy
from pathlib import Path

import pytest

from app.utils.attachments import (
    ATTACHMENTS_HEADING,
    attachment_labels,
    describe_attachments,
    render_attachment_context,
)

PROMPT_FILE = Path(__file__).resolve().parents[3] / "app/agent/prompt.py"


@pytest.fixture
def layout(tmp_path):
    space = tmp_path / "Eigent Project" / "env-test"
    space.mkdir(parents=True)
    desktop = tmp_path / "Desktop"
    desktop.mkdir()
    screenshot = desktop / "Screenshot 2026-12-23 at 18.00.14.png"
    screenshot.write_bytes(b"\x89PNG\r\n\x1a\n")
    notes = space / "notes.md"
    notes.write_text("# notes\n")
    return space, desktop, screenshot, notes


def test_outside_attachment_is_listed_as_readable_in_place(layout):
    space, _desktop, screenshot, _notes = layout

    context = render_attachment_context([str(screenshot)], space)

    assert context.startswith(ATTACHMENTS_HEADING)
    assert (
        f"- {screenshot.resolve()} (outside the working directory, "
        "read it in place)"
    ) in context
    assert "copy" not in context.lower()


def test_space_files_folders_and_missing_paths_are_told_apart(layout):
    space, desktop, _screenshot, notes = layout
    gone = desktop / "deleted.png"

    entries = describe_attachments(
        [str(notes), str(desktop), str(gone)], space
    )

    assert [(entry.kind, entry.inside_workspace) for entry in entries] == [
        ("file", True),
        ("folder", False),
        ("missing", False),
    ]
    lines = render_attachment_context(
        [str(notes), str(desktop), str(gone)], space
    ).splitlines()[1:]
    assert lines == [
        f"- {notes.resolve()}",
        f"- {desktop.resolve()} (folder; outside the working directory, "
        "read it in place)",
        f"- {gone.resolve()} (missing: no file is at this path now)",
    ]


def test_protected_attachment_is_marked_not_granted(tmp_path, layout):
    space, *_ = layout
    key = tmp_path / ".ssh" / "id_ed25519"
    key.parent.mkdir()
    key.write_text("secret")
    env_file = space / ".env"
    env_file.write_text("API_KEY=secret")

    entries = describe_attachments([str(key), str(env_file)], space)

    assert [entry.kind for entry in entries] == ["protected", "protected"]
    context = render_attachment_context([str(key)], space)
    assert "protected: it cannot be read, tell the user" in context
    assert "read it in place" not in context


def test_attachment_through_a_symlink_is_judged_by_its_target(
    tmp_path, layout
):
    space, *_ = layout
    secrets = tmp_path / ".aws"
    secrets.mkdir()
    (secrets / "credentials").write_text("[default]")
    link = tmp_path / "Desktop" / "harmless.txt"
    link.symlink_to(secrets / "credentials")

    (entry,) = describe_attachments([str(link)], space)

    assert entry.kind == "protected"


def test_same_named_attachments_keep_one_label_each():
    labels = attachment_labels(
        [
            "/tmp/eigent-pasted/a/pasted-image.png",
            "/tmp/eigent-pasted/b/pasted-image.png",
            "/Users/me/README",
            "/Users/me/other/README",
            "/Users/me/other/README",
            "",
        ]
    )

    assert labels == {
        "pasted-image.png": "/tmp/eigent-pasted/a/pasted-image.png",
        "pasted-image (2).png": "/tmp/eigent-pasted/b/pasted-image.png",
        "README": "/Users/me/README",
        "README (2)": "/Users/me/other/README",
    }


def test_no_attachments_render_nothing(tmp_path):
    assert render_attachment_context([], tmp_path) == ""
    assert render_attachment_context(["", "  "], tmp_path) == ""


def test_unknown_working_directory_treats_attachments_as_outside(layout):
    _space, _desktop, screenshot, _notes = layout

    (entry,) = describe_attachments([str(screenshot)], None)

    assert entry.kind == "file"
    assert entry.inside_workspace is False


AGENT_PROMPTS = (
    "SINGLE_AGENT_SYS_PROMPT",
    "DEVELOPER_SYS_PROMPT",
    "MULTI_MODAL_SYS_PROMPT",
    "DOCUMENT_SYS_PROMPT",
    "SOCIAL_MEDIA_SYS_PROMPT",
    "BROWSER_SYS_PROMPT",
)


@pytest.mark.parametrize("name", AGENT_PROMPTS)
def test_every_file_agent_may_read_attachments_where_they_are(name):
    prompts = runpy.run_path(str(PROMPT_FILE))
    prompt = " ".join(prompts[name].split())

    assert "<user_attachments>" in prompt
    assert "read those exact files and folders where they are" in prompt
    assert "Do not ask the user to copy or move an attachment" in prompt
    assert "only reading" in prompt
    # The notice is appended before .format(); it must not add fields.
    prompts[name].format(
        working_directory="/isolated/Space with spaces",
        platform_system="Darwin",
        platform_machine="arm64",
        now_str="2026-12-24",
        external_browser_notice="",
    )


@pytest.mark.parametrize("name", AGENT_PROMPTS[:-1])
def test_workspace_rules_name_attachments_as_their_only_exception(name):
    prompts = runpy.run_path(str(PROMPT_FILE))
    prompt = " ".join(prompts[name].split())

    # The old wording sent the agent to ask for a "user-managed copy" of any
    # outside source, attachments included.
    assert (
        "If the source is outside the workspace and is not a file the user "
        "attached" in prompt
    )
    assert "see user_attachments" in prompt
