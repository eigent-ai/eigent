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

from collections.abc import Generator
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest
from camel.tasks import Task

from app.utils.planner_tasks import (
    decode_planner_text,
    parse_planner_response,
)
from app.utils.workforce import Workforce

SHELL_TASK = 'run `cmd /d /c "echo SHELL_OK &amp; dir /b"` in your terminal'
SHELL_TASK_DECODED = (
    'run `cmd /d /c "echo SHELL_OK & dir /b"` in your terminal'
)
PLAN = (
    "I will split this into two parts.\n<tasks>\n"
    f"<task>{SHELL_TASK}</task>\n"
    "<task>Compare &lt;old&gt; and &lt;new&gt; with &quot;diff&quot;</task>\n"
    "</tasks>"
)


@pytest.mark.unit
@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("echo a &amp; echo b", "echo a & echo b"),
        ("&lt;div class=&quot;x&quot;&gt;", '<div class="x">'),
        ("it&apos;s, it&#39;s, it&#x27;s", "it's, it's, it's"),
        # One pass: an escaped escape keeps one level.
        ("replace &amp;amp; with &amp;", "replace &amp; with &"),
        # Not XML escapes, so left as written.
        ("AT&T and R&D", "AT&T and R&D"),
        (
            "curl 'https://x.test/?a=1&copy=2'",
            "curl 'https://x.test/?a=1&copy=2'",
        ),
        ("&nbsp;&copy;&amp", "&nbsp;&copy;&amp"),
        ("&#0; &#xD800; &#x110000;", "&#0; &#xD800; &#x110000;"),
        ("plain text", "plain text"),
        # Written as plain text (a bare & or <): its escapes are meant as
        # written, so the worker still gets the right instruction.
        (
            "Replace every & in index.html with &amp;",
            "Replace every & in index.html with &amp;",
        ),
        (
            "Escape < as &lt; in the template",
            "Escape < as &lt; in the template",
        ),
        ("R&D &amp; ops", "R&D &amp; ops"),
        ("if a > b &amp;&amp; c", "if a > b && c"),
    ],
)
def test_decode_planner_text(text, expected):
    assert decode_planner_text(text) == expected


@pytest.mark.unit
def test_parse_planner_response_decodes_each_subtask():
    tasks = parse_planner_response(PLAN, "7")

    assert [task.id for task in tasks] == ["7.1", "7.2"]
    assert [task.content for task in tasks] == [
        SHELL_TASK_DECODED,
        'Compare <old> and <new> with "diff"',
    ]


class _PlannerAgent:
    role_name = "planner"

    def __init__(self, reply, streaming):
        self.reply = reply
        self.streaming = streaming

    def reset(self):
        pass

    def step(self, _message):
        if not self.streaming:
            return SimpleNamespace(msg=SimpleNamespace(content=self.reply))

        def chunks():
            for start in range(0, len(self.reply), 7):
                yield SimpleNamespace(
                    msg=SimpleNamespace(content=self.reply[start : start + 7]),
                    info={"stream_accumulate_mode": "delta"},
                )

        return chunks()


def _workforce(streaming):
    # Workforce init builds default agents; keep them off real model keys.
    with patch("camel.models.ModelFactory.create", return_value=MagicMock()):
        workforce = Workforce(api_task_id="plan-text", description="Plan")
    workforce.task_agent = _PlannerAgent(PLAN, streaming)
    return workforce


@pytest.mark.unit
def test_decompose_decodes_subtasks_without_streaming():
    task = Task(content="Release test", id="0")

    subtasks = _workforce(streaming=False)._decompose_task(task)

    assert [t.content for t in subtasks][0] == SHELL_TASK_DECODED
    assert task.subtasks[0].content == SHELL_TASK_DECODED


@pytest.mark.unit
def test_decompose_decodes_streamed_batches_and_final_plan():
    task = Task(content="Release test", id="0")
    streamed = []

    result = _workforce(streaming=True)._decompose_task(task)
    assert isinstance(result, Generator)
    for batch in result:
        streamed.extend(batch)

    # Streamed batches run the workers; task.subtasks feeds the plan card.
    assert [t.content for t in streamed][0] == SHELL_TASK_DECODED
    assert [t.content for t in task.subtasks][0] == SHELL_TASK_DECODED
    assert streamed[1].content == 'Compare <old> and <new> with "diff"'
