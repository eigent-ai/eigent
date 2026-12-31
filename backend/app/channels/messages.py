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
"""The words Eigent uses in a chat, and how it lays them out.

Texts are Markdown; each adapter turns them into what its service shows.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

from app.channels.store import PairedChat

# An action that cannot be shown whole cannot be allowed from a chat.
_MAX_ACTION_CHARS = 2500
_FILE_PREVIEW_CHARS = 400

HELP = (
    "Send a message and Eigent starts a Task on your computer. A new message "
    "continues the same Session.\n\n"
    "/new - start a new Session\n"
    "/space - show or change the Space\n"
    "/status - what Eigent is doing\n"
    "/stop - stop the Task\n"
    "/unpair - disconnect this chat and delete what is kept about it\n"
    "/privacy - where your messages go"
)
COMMANDS = (
    ("new", "Start a new Session"),
    ("space", "Show or change the Space"),
    ("status", "What Eigent is doing"),
    ("stop", "Stop the Task"),
    ("help", "What you can do here"),
    ("unpair", "Disconnect this chat"),
    ("privacy", "Where your messages go"),
)
NOT_PAIRED = (
    "This chat is not connected to Eigent, so nothing was started. If this "
    "is your Eigent, open Settings > Channels on your computer, get a "
    "pairing code and send it here."
)
WRONG_CODE = (
    "That code does not work. It may have expired. Get a new one in "
    "Settings > Channels on your computer."
)
PRIVATE_ONLY = "Eigent answers in a private chat only, not in a group."
UNPAIRED = (
    "This chat is disconnected. What Eigent kept about it is deleted. "
    "Messages you sent stay in this chat until you delete them."
)
SENT_WHILE_AWAY = (
    "You sent this while Eigent was not running, so nothing was started. "
    "Send it again if you still want it:\n\n> {text}"
)
NO_SPACE = (
    "No Space is set up for chats yet. Add one in Settings > Channels on "
    "your computer, then send your message again."
)
NO_MODEL = (
    "Eigent has no model for chats yet. Choose one in Settings > Channels "
    "on your computer, then send your message again."
)
FAILED_HERE = (
    "Something went wrong on your computer and this message was not "
    "handled. Try sending it again."
)
OTHER_ACCOUNT = (
    "Eigent on your computer is signed in to another account now, so this "
    "starts a new Session."
)
WORKING = "Working on it."
QUEUED = "Eigent is still busy. This starts when the current Task ends."
DONE = "Done."
NOT_ALLOWED_HERE = (
    "This chat may only allow file writes in the Space. To allow this from "
    "here, turn on **Allow every action** for this chat in Settings > "
    "Channels on your computer, then tap the button again."
)
NEEDS_COMPUTER = (
    "The Task needs a review that a chat cannot give. You can stop it with "
    "/stop."
)

_STATUS = {
    "queued": "Waiting to start",
    "pending": "Starting",
    "running": "Working",
    "waiting_for_user": "Waiting for you",
    "interrupted": "Interrupted",
}
_ENDED = {
    "failed": "The Task failed.",
    "cancelled": "The Task was stopped.",
    "timed_out": "The Task reached its time limit.",
}
_OPERATIONS = {
    "filesystem.write": "Write a file",
    "filesystem.delete": "Delete a file",
    "terminal.execute": "Run a command",
    "skill.script.execute": "Run a skill's script",
}


def privacy(service: str, note: str = "") -> str:
    return (
        f"Your messages, and Eigent's answers, pass through {service} and are "
        f"stored there under {service}'s terms.{' ' if note else ''}{note}\n\n"
        "Eigent runs on your computer. It sends your messages to the model "
        "that is set up there, and to the tools a Task uses. On the computer "
        "it keeps the Session, and which chat is connected. Your messages "
        "are not used to train models by Eigent.\n\n"
        "/unpair takes back your permission and deletes what is kept about "
        "this chat. Sessions, and files you sent, stay on your computer."
    )


def welcome(chat: PairedChat, space: str | None, service: str) -> str:
    where = f"It works in the Space **{space}**." if space else NO_SPACE
    return (
        f"Connected. This chat can now start Tasks on your computer. {where}"
        f"\n\nBy sending messages here you agree that they pass through "
        f"{service} and go to the model that is set up on your computer. "
        "/unpair takes that back at any time.\n\n" + HELP
    )


def status_word(status: str) -> str:
    return _STATUS.get(status, status)


def ended(status: str, detail: str | None) -> str:
    text = _ENDED.get(status, DONE)
    if status == "failed" and detail:
        text += f" {detail.strip()[:600]}"
    return text


def duration(seconds: float) -> str:
    whole = max(0, int(seconds))
    if whole < 60:
        return f"{whole}s"
    minutes, rest = divmod(whole, 60)
    if minutes < 60:
        return f"{minutes}m {rest}s"
    hours, minutes = divmod(minutes, 60)
    return f"{hours}h {minutes}m"


def progress(steps: list[str]) -> str:
    if not steps:
        return WORKING
    return WORKING + "\n\n" + "\n".join(f"- {plain(step)}" for step in steps)


def finished(status: str, seconds: float, steps: int) -> str:
    word = {
        "completed": "Finished",
        "failed": "Failed",
        "cancelled": "Stopped",
        "timed_out": "Time limit reached",
    }.get(status, "Ended")
    count = f", {steps} step{'' if steps == 1 else 's'}" if steps else ""
    return f"{word} after {duration(seconds)}{count}."


def plain(text: str) -> str:
    """Text from a Task inside our own message: no layout of its own."""

    text = " ".join(str(text).split())
    for mark in ("\\", "`", "*", "_", "[", "]", "~", "|"):
        text = text.replace(mark, "\\" + mark)
    return text


def code_block(text: str) -> str:
    fence = "```"
    while fence in text:
        fence += "`"
    return f"{fence}\n{text}\n{fence}"


@dataclass(frozen=True)
class ActionText:
    text: str
    # Whether everything the action does is on screen.
    complete: bool


def describe_action(request: dict[str, Any]) -> ActionText:
    """What an approval would allow, in full where that is possible."""

    action = request.get("action")
    action = action if isinstance(action, dict) else {}
    operation = str(action.get("operation") or "")
    tool = str(action.get("tool_name") or "")
    arguments = action.get("normalized_arguments")
    arguments = arguments if isinstance(arguments, dict) else {}
    title = _OPERATIONS.get(operation) or (
        f"Use {tool.replace('_', ' ')}" if tool else "Take an action"
    )
    lines = [f"**{title}**?"]
    if arguments.get("truncated") is True:
        return ActionText("\n\n".join(lines), complete=False)

    if operation == "filesystem.write":
        targets = action.get("target_resources")
        targets = targets if isinstance(targets, list) else []
        lines.append(code_block("\n".join(map(str, targets)) or "?"))
        content = arguments.get("content")
        if isinstance(content, str) and content.strip():
            preview = content[:_FILE_PREVIEW_CHARS]
            if len(content) > len(preview):
                preview += f"\n... ({len(content)} characters in all)"
            lines.append(code_block(preview))
        text = "\n\n".join(lines)
        return ActionText(text, complete=len(text) <= _MAX_ACTION_CHARS)

    command = arguments.get("command") or arguments.get("code")
    others = {
        key: value
        for key, value in arguments.items()
        if value not in (None, "", [], {})
        and not (isinstance(command, str) and value == command)
    }
    if isinstance(command, str):
        lines.append(code_block(command))
    if others:
        lines.append(
            code_block(json.dumps(others, ensure_ascii=False, indent=2))
        )
    if not isinstance(command, str) and not others:
        targets = action.get("target_resources")
        if isinstance(targets, list) and targets:
            lines.append(code_block("\n".join(map(str, targets))))
    text = "\n\n".join(lines)
    return ActionText(text, complete=len(text) <= _MAX_ACTION_CHARS)


def approval(action: ActionText) -> str:
    if action.complete:
        return f"The Task asks to:\n\n{action.text}"
    return (
        f"The Task asks to:\n\n{action.text[:_MAX_ACTION_CHARS]}\n\n"
        "This action is too long to show here in full, so it cannot be "
        "allowed from this chat."
    )


def question(request: dict[str, Any]) -> str:
    text = str(request.get("question") or request.get("title") or "").strip()
    return f"{text or 'The Task has a question.'}\n\nSend your answer here."


def split_text(text: str, limit: int) -> list[str]:
    """Cut Markdown into messages, at a paragraph or line where possible.

    A code block that is cut is closed and opened again, so every message
    reads on its own.
    """

    parts: list[str] = []
    rest = text.strip()
    reopen = ""
    while rest:
        room = limit - len(reopen) - 8
        if len(rest) + len(reopen) <= limit:
            parts.append(reopen + rest)
            break
        cut = -1
        for mark in ("\n\n", "\n", " "):
            cut = rest.rfind(mark, room // 2, room)
            if cut > 0:
                break
        if cut <= 0:
            cut = room
        piece, rest = reopen + rest[:cut].rstrip(), rest[cut:].lstrip("\n")
        fence = _open_fence(piece)
        if fence:
            piece += "\n" + "`" * _ticks(fence)
        reopen = f"{fence}\n" if fence else ""
        parts.append(piece)
    return parts


def _open_fence(text: str) -> str:
    """The line that opened a code block still open at the end of ``text``."""

    fence = ""
    for line in text.splitlines():
        stripped = line.strip()
        if not fence:
            fence = stripped if stripped.startswith("```") else ""
        elif set(stripped) == {"`"} and len(stripped) >= _ticks(fence):
            fence = ""
    return fence


def _ticks(fence: str) -> int:
    return len(fence) - len(fence.lstrip("`"))
