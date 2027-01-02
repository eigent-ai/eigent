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
"""Subtask text from the Workforce planner.

The planner writes its subtasks as XML (``<tasks><task>…</task></tasks>``),
so models escape ``&`` as ``&amp;`` there. CAMEL takes the text between the
tags with a regex and keeps the escapes, so the plan card, the workers and the
failure report showed ``&amp;``. The text is decoded once, where each subtask
is created.

Not every model escapes. A subtask that also holds a bare ``&`` or ``<`` was
written as plain text, so its ``&amp;`` is meant as written ("replace & with
&amp;") and the subtask is left alone.
"""

from __future__ import annotations

import re
from collections.abc import Iterable

from camel.tasks.task import Task, parse_response

# Only XML's own escapes: an HTML decoder would also turn shell text such as
# ``?a=1&copy=2`` into ``?a=1©=2``. One pass, so ``&amp;lt;`` stays ``&lt;``.
_XML_ENTITY = re.compile(
    r"&(?:(amp|lt|gt|quot|apos)|#(\d+)|#[xX]([0-9a-fA-F]+));"
)
_NAMED = {"amp": "&", "lt": "<", "gt": ">", "quot": '"', "apos": "'"}
# Escaped XML text has no "<", and every "&" starts an escape.
_BARE = re.compile(r"<|&(?!(?:amp|lt|gt|quot|apos|#\d+|#[xX][0-9a-fA-F]+);)")


def _decode_entity(match: re.Match[str]) -> str:
    name, decimal, hexadecimal = match.groups()
    if name:
        return _NAMED[name]
    codepoint = int(decimal) if decimal else int(hexadecimal, 16)
    # Leave anything that is not a real character as written.
    if codepoint == 0 or 0xD800 <= codepoint <= 0xDFFF or codepoint > 0x10FFFF:
        return match.group(0)
    return chr(codepoint)


def decode_planner_text(text: str) -> str:
    """Decode the XML escapes the planner wrote in one subtask."""
    if "&" not in text or _BARE.search(text):
        return text
    return _XML_ENTITY.sub(_decode_entity, text)


def decode_planner_tasks(tasks: Iterable[Task]) -> None:
    """Decode subtasks just parsed from planner output, in place."""
    for task in tasks:
        if isinstance(task.content, str):
            task.content = decode_planner_text(task.content)


def parse_planner_response(
    response: str, task_id: str | None = None
) -> list[Task]:
    """CAMEL's ``parse_response`` with the subtask text decoded."""
    tasks = parse_response(response, task_id)
    decode_planner_tasks(tasks)
    return tasks
