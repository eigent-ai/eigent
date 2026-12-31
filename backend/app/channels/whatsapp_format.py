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
"""Markdown, as models write it, in the few marks WhatsApp shows."""

from __future__ import annotations

import re

_FENCE = re.compile(r"^\s*(`{3,}|~{3,})")
_HEADING = re.compile(r"^\s{0,3}#{1,6}\s+(.+?)\s*#*$")
_BULLET = re.compile(r"^(\s*)[-*+]\s+(?:\[([ xX])\]\s+)?")
_CODE_SPAN = re.compile(r"(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)")
_ESCAPED = re.compile(r"\\([\\`*_{}\[\]()#+\-.!~|>])")
_LINK = re.compile(r"!?\[([^\[\]]+)\]\((https?://[^\s()<>\"]+)\)")
_ADDRESS = re.compile(r"https?://\S+")
# Marks count only next to a word, so "2 * 3 * 4" and "snake_case" stay.
_ITALIC = re.compile(r"(?<![\w*])\*(?=[^\s*])(.+?)(?<=[^\s*])\*(?![\w*])")
_BOLD = (
    re.compile(r"\*\*(?=\S)(.+?)(?<=\S)\*\*"),
    re.compile(r"(?<!\w)__(?=\S)(.+?)(?<=\S)__(?!\w)"),
)
_BOTH = re.compile(r"\*\*\*(?=\S)(.+?)(?<=\S)\*\*\*")
_STRUCK = re.compile(r"~~(?=\S)(.+?)(?<=\S)~~")
# Stands in for finished text while the rest of a line is worked on. The
# characters are private to this module: they are removed from the input.
_HELD = "\ue000{}\ue001"
_HELD_MARK = re.compile("\ue000(\\d+)\ue001")
_PRIVATE = re.compile("[\ue000\ue001\ue002]")
_STAR = "\ue002"


def _inline(text: str) -> str:
    held: list[str] = []

    def hold(value: str) -> str:
        held.append(value)
        return _HELD.format(len(held) - 1)

    text = _CODE_SPAN.sub(
        lambda m: hold(f"`{(m[2].strip() or m[2]).replace('`', '')}`"), text
    )
    text = _ESCAPED.sub(lambda m: hold(m[1]), text)
    text = _LINK.sub(
        lambda m: m[1] if m[1] == m[2] else f"{m[1]} ({hold(m[2])})", text
    )
    text = _ADDRESS.sub(lambda m: hold(m[0]), text)
    # WhatsApp's bold is one star, which is Markdown's italic.
    text = _BOTH.sub(rf"{_STAR}_\1_{_STAR}", text)
    for pattern in _BOLD:
        text = pattern.sub(rf"{_STAR}\1{_STAR}", text)
    text = _ITALIC.sub(r"_\1_", text)
    text = _STRUCK.sub(r"~\1~", text).replace(_STAR, "*")
    return _HELD_MARK.sub(lambda m: held[int(m[1])], text)


def _line(line: str) -> str:
    heading = _HEADING.match(line)
    if heading:
        return f"*{_inline(heading[1].replace('**', '').replace('*', ''))}*"
    bullet = _BULLET.match(line)
    if bullet:
        mark = {None: "•", " ": "☐"}.get(bullet[2], "☑")
        return f"{bullet[1]}{mark} {_inline(line[bullet.end() :])}"
    return _inline(line)


def whatsapp_text(markdown: str) -> str:
    """Render Markdown for a WhatsApp text message."""

    out: list[str] = []
    fence: str | None = None
    for line in _PRIVATE.sub("", markdown).split("\n"):
        mark = _FENCE.match(line)
        if fence is not None:
            closes = mark and line.strip() == mark[1]
            if closes and mark[1].startswith(fence):
                out.append("```")
                fence = None
            else:
                out.append(line)
        elif mark:
            # The language would show as a first line of code.
            out.append("```")
            fence = mark[1]
        else:
            out.append(_line(line))
    if fence is not None:
        out.append("```")
    return "\n".join(out)
