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
"""How the files a user attached to a message are shown to the agent.

The user picks, drops or pastes an attachment from anywhere on disk, so it is
often outside the Session's working directory (pasted images live in the OS
temp folder). The agent's instructions keep file work inside the working
directory, and the ``user_attachments`` system notice makes the one exception:
the attached paths may be read in place. This module renders those paths with
the facts the agent needs to act on that exception: where each one is and
whether it can be read at all.

Nothing here widens a tool. Protected files (credentials, keys) stay denied by
the permission policy whatever is attached, and they are marked protected here
so the agent tells the user instead of asking for a copy. File writes stay
inside the working directory.
"""

from __future__ import annotations

import os
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from app.permission_policy.protected import is_protected_path

AttachmentKind = Literal["file", "folder", "missing", "protected"]

ATTACHMENTS_HEADING = (
    "Attached files (the user attached these to this message; you may read "
    "them where they are, even outside the working directory, and must not "
    "change them):"
)


@dataclass(frozen=True)
class AttachmentEntry:
    label: str
    path: str
    kind: AttachmentKind
    inside_workspace: bool


def _numbered_name(name: str, number: int) -> str:
    # Same shape as the composer's labels: "photo (2).png".
    stem, dot, suffix = name.rpartition(".")
    if not dot or not stem:
        return f"{name} ({number})"
    return f"{stem} ({number}).{suffix}"


def attachment_labels(attaches: Iterable[str]) -> dict[str, str]:
    """Map a unique display name to each attached path, in order.

    Two pasted screenshots are both ``pasted-image.png``; keyed by bare name
    the second one would replace the first and the agent would never see it.
    """

    labels: dict[str, str] = {}
    seen_paths: set[str] = set()
    for raw in attaches:
        path = str(raw or "").strip()
        if not path or path in seen_paths:
            continue
        seen_paths.add(path)
        name = Path(path).name or path
        label = name
        number = 2
        while label in labels:
            label = _numbered_name(name, number)
            number += 1
        labels[label] = path
    return labels


def _inside(path: Path, root: Path | None) -> bool:
    if root is None:
        return False
    try:
        return path.is_relative_to(root)
    except (OSError, ValueError):
        return False


def describe_attachments(
    attaches: Iterable[str],
    working_directory: str | Path | None = None,
) -> list[AttachmentEntry]:
    """Classify each attachment for the agent without opening it."""

    root: Path | None = None
    if working_directory:
        try:
            root = Path(working_directory).expanduser().resolve(strict=False)
        except (OSError, RuntimeError, ValueError):
            root = None
    entries: list[AttachmentEntry] = []
    for label, raw in attachment_labels(attaches).items():
        try:
            candidate = Path(os.path.expandvars(raw)).expanduser()
            if not candidate.is_absolute() and root is not None:
                candidate = root / candidate
            resolved = candidate.resolve(strict=False)
        except (OSError, RuntimeError, ValueError):
            entries.append(AttachmentEntry(label, raw, "missing", False))
            continue
        inside = _inside(resolved, root)
        kind: AttachmentKind
        if is_protected_path(raw, root):
            kind = "protected"
        elif resolved.is_dir():
            kind = "folder"
        elif resolved.is_file():
            kind = "file"
        else:
            kind = "missing"
        entries.append(AttachmentEntry(label, str(resolved), kind, inside))
    return entries


def _entry_line(entry: AttachmentEntry) -> str:
    notes: list[str] = []
    if entry.kind == "protected":
        notes.append("protected: it cannot be read, tell the user")
    elif entry.kind == "missing":
        notes.append("missing: no file is at this path now")
    else:
        if entry.kind == "folder":
            notes.append("folder")
        if not entry.inside_workspace:
            notes.append("outside the working directory, read it in place")
    suffix = f" ({'; '.join(notes)})" if notes else ""
    return f"- {entry.path}{suffix}"


def render_attachment_context(
    attaches: Iterable[str],
    working_directory: str | Path | None = None,
) -> str:
    """The attachment section of a user turn, or "" when nothing is attached."""

    entries = describe_attachments(attaches, working_directory)
    if not entries:
        return ""
    lines = [ATTACHMENTS_HEADING, *(_entry_line(entry) for entry in entries)]
    return "\n".join(lines)
