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
"""Markdown, as models write it, in the few HTML tags Telegram shows."""

from __future__ import annotations

import html
import re

_FENCE = re.compile(r"^\s*(`{3,}|~{3,})\s*([\w+#.-]*)\s*$")
_HEADING = re.compile(r"^\s{0,3}#{1,6}\s+(.+?)\s*#*$")
_BULLET = re.compile(r"^(\s*)[-*+]\s+(?:\[([ xX])\]\s+)?")
_RULE = re.compile(r"^\s{0,3}([-*_])(?:\s*\1){2,}\s*$")
_TABLE_ROW = re.compile(r"^\s*\|.*\|\s*$")
_CODE_SPAN = re.compile(r"(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)")
_LINK = re.compile(r"!?\[([^\[\]]+)\]\((https?://[^\s()<>\"]+)\)")
_ESCAPED = re.compile(r"\\([\\`*_{}\[\]()#+\-.!~|>])")
# Marks count only next to a word, so "2 * 3 * 4" and "snake_case" stay.
_STYLES = (
    (re.compile(r"\*\*(?=\S)(.+?)(?<=\S)\*\*"), "b"),
    (re.compile(r"(?<!\w)__(?=\S)(.+?)(?<=\S)__(?!\w)"), "b"),
    (re.compile(r"~~(?=\S)(.+?)(?<=\S)~~"), "s"),
    (re.compile(r"(?<![\w*])\*(?=[^\s*])(.+?)(?<=[^\s*])\*(?![\w*])"), "i"),
    (re.compile(r"(?<!\w)_(?=[^\s_])(.+?)(?<=[^\s_])_(?!\w)"), "i"),
)
# Stands in for finished HTML while the rest of a line is worked on. The
# characters are private to this module: they are removed from the input.
_HELD = "\ue000{}\ue001"
_HELD_MARK = re.compile("\ue000(\\d+)\ue001")
_PRIVATE = re.compile("[\ue000\ue001]")


def _escape(text: str) -> str:
    return html.escape(text, quote=False)


def _inline(text: str) -> str:
    held: list[str] = []

    def hold(value: str) -> str:
        held.append(value)
        return _HELD.format(len(held) - 1)

    def link(match: re.Match[str]) -> str:
        opening = f'<a href="{html.escape(match[2])}">'
        return hold(opening) + match[1] + hold("</a>")

    text = _CODE_SPAN.sub(
        lambda m: hold(f"<code>{_escape(m[2].strip() or m[2])}</code>"), text
    )
    text = _ESCAPED.sub(lambda m: hold(_escape(m[1])), text)
    text = _LINK.sub(link, text)
    text = _escape(text)
    for pattern, tag in _STYLES:
        text = pattern.sub(rf"<{tag}>\1</{tag}>", text)
    return _HELD_MARK.sub(lambda m: held[int(m[1])], text)


def _line(line: str) -> str:
    if _RULE.match(line):
        return "———"
    heading = _HEADING.match(line)
    if heading:
        return f"<b>{_inline(heading[1].replace('**', ''))}</b>"
    bullet = _BULLET.match(line)
    if bullet:
        mark = {None: "•", " ": "☐"}.get(bullet[2], "☑")
        return f"{bullet[1]}{mark} {_inline(line[bullet.end() :])}"
    return _inline(line)


def telegram_html(markdown: str) -> str:
    """Render Markdown for ``parse_mode=HTML``.

    What has no counterpart on Telegram stays readable text: a table becomes
    a fixed-width block and a heading a bold line.
    """

    lines = _PRIVATE.sub("", markdown).split("\n")
    out: list[str] = []
    index = 0
    while index < len(lines):
        line = lines[index]
        fence = _FENCE.match(line)
        if fence:
            body: list[str] = []
            index += 1
            while index < len(lines) and not _closes(lines[index], fence[1]):
                body.append(lines[index])
                index += 1
            index += 1
            code = _escape("\n".join(body))
            language = html.escape(fence[2])
            out.append(
                f'<pre><code class="language-{language}">{code}</code></pre>'
                if language
                else f"<pre>{code}</pre>"
            )
            continue
        if _TABLE_ROW.match(line):
            rows = []
            while index < len(lines) and _TABLE_ROW.match(lines[index]):
                rows.append(lines[index].strip())
                index += 1
            out.append(f"<pre>{_escape(chr(10).join(rows))}</pre>")
            continue
        if line.lstrip().startswith(">"):
            quote = []
            while index < len(lines) and lines[index].lstrip().startswith(">"):
                quote.append(_line(lines[index].lstrip()[1:].lstrip()))
                index += 1
            out.append(f"<blockquote>{chr(10).join(quote)}</blockquote>")
            continue
        out.append(_line(line))
        index += 1
    return "\n".join(out)


def _closes(line: str, fence: str) -> bool:
    stripped = line.strip()
    return len(stripped) >= len(fence) and set(stripped) == {fence[0]}
