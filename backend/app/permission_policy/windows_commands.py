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

"""Read commands and file names the way Windows shells do.

``shlex.split`` follows POSIX rules, where a backslash is an escape. cmd.exe
and PowerShell keep it as the path separator and use other escapes.
"""

from __future__ import annotations

import base64
import os
import re
import shlex
from pathlib import Path
from typing import NamedTuple

from app.permission_policy.protected import (
    is_distinctive_private_name,
    is_protected_location,
    is_protected_path,
)

# One simple command, and the simple commands of one command line in order.
Segment = tuple[str, ...]
Reading = tuple[Segment, ...]


class _Dialect(NamedTuple):
    quotes: str
    escape: str
    # Quotes inside which the escape character still escapes.
    escaping_quotes: str
    operators: str


_CMD = _Dialect('"', "^", "", "&|\n")
_POWERSHELL = _Dialect("\"'", "`", '"', "&|;()\n")
_POSIX = _Dialect("\"'", "\\", '"', "&|;()\n")

_NESTED_DIALECTS = {
    "cmd": _CMD,
    "powershell": _POWERSHELL,
    "pwsh": _POWERSHELL,
    "bash": _POSIX,
    "dash": _POSIX,
    "ksh": _POSIX,
    "sh": _POSIX,
    "wsl": _POSIX,
    "zsh": _POSIX,
}
_MAX_NESTING = 4
_NESTED_COMMAND = re.compile(r"[\s,;&|()]")
_PROGRAM_SUFFIX = re.compile(r"\.(?:bat|cmd|com|exe)$")

CHANGE_DIRECTORY_COMMANDS = frozenset(
    {"cd", "chdir", "pushd", "push-location", "set-location", "sl"}
)

_VARIABLE = re.compile(
    r"\$\{env:(?P<braced>[^}]+)\}|\$env:(?P<powershell>\w+)"
    r"|%(?P<cmd>[^%\s]+)%",
    re.I,
)
_HOME = re.compile(r"^(?:~|\$home|\$\{home\})(?=[\\/]|$)", re.I)
# ``-Path:value`` in PowerShell, ``/c:value`` in findstr and similar tools.
_OPTION_PREFIX = re.compile(r"^[-/][A-Za-z]+:")
_NETWORK_PATH = re.compile(r"^[\\/]{2}[^\\/?.]")
# Written from a drive, a variable, the home folder, the current folder or a
# network share, so the word is a path and nothing else.
_ANCHORED_PATH = re.compile(
    r"^(?:~|\$|%|\.{1,2}\\|\\\\[^\\/?.])"
    r"|(?<![A-Za-z0-9])[A-Za-z]:[\\/]"
    r"|\$\{?env:"
    r"|%[A-Za-z_][^%\s]*%",
    re.I,
)
_REGEX_ESCAPE = re.compile(r"\\(?:[\W\d_]|[bBdDsSwWnrt])")


def _split(command: str, dialect: _Dialect) -> Reading:
    # cmd.exe closes an open quote at the end of the line.
    for text in (command, *(command + quote for quote in dialect.quotes)):
        lexer = shlex.shlex(
            text, posix=True, punctuation_chars=dialect.operators
        )
        lexer.whitespace = " \t\r,"
        lexer.whitespace_split = True
        lexer.commenters = ""
        lexer.quotes = dialect.quotes
        lexer.escape = dialect.escape
        lexer.escapedquotes = dialect.escaping_quotes
        try:
            tokens = list(lexer)
            break
        except ValueError:
            continue
    else:
        tokens = command.split()
    segments: list[Segment] = []
    current: list[str] = []
    for token in tokens:
        if token and not token.strip(dialect.operators):
            if current:
                segments.append(tuple(current))
                current = []
        else:
            current.append(token)
    if current:
        segments.append(tuple(current))
    return tuple(segments)


def _program_name(word: str) -> str:
    name = word.replace("\\", "/").rsplit("/", 1)[-1].lower()
    return _PROGRAM_SUFFIX.sub("", name)


def _decoded_command(option: str, value: str) -> str | None:
    """The text of PowerShell's ``-EncodedCommand``, or any short form."""

    name = option.lower()[1:]
    if option[:1] not in {"-", "/"} or not name:
        return None
    if name != "ec" and not "encodedcommand".startswith(name):
        return None
    try:
        return base64.b64decode(value).decode("utf-16-le")
    except ValueError:
        return None


def _collect(
    reading: Reading, readings: dict[Reading, None], depth: int
) -> None:
    """Keep a reading, and those of the shells it starts."""

    if not reading or reading in readings:
        return
    readings[reading] = None
    if depth >= _MAX_NESTING:
        return
    # A shell starts in the folder the commands before it changed to.
    changes: list[Segment] = []
    for segment in reading:
        if _program_name(segment[0]) in CHANGE_DIRECTORY_COMMANDS:
            changes.append(segment)
        for index, word in enumerate(segment):
            dialect = _NESTED_DIALECTS.get(_program_name(word))
            if dialect is None:
                continue
            rest = segment[index + 1 :]
            nested = [item for item in rest if _NESTED_COMMAND.search(item)]
            if dialect is _POWERSHELL:
                nested.extend(
                    decoded
                    for option, value in zip(rest, rest[1:], strict=False)
                    if (decoded := _decoded_command(option, value))
                )
            for command in nested:
                _collect(
                    (*changes, *_split(command, dialect)), readings, depth + 1
                )
            break


def windows_command_readings(
    commands: tuple[str, ...], argv: tuple[str, ...] = ()
) -> tuple[Reading, ...]:
    """The simple commands a Windows shell may run for these arguments.

    The shell that receives a command is not always known: cmd.exe starts
    it, but a session can be running PowerShell or a POSIX shell. Each one's
    reading is returned, with those of the shells a command starts itself.
    """

    readings: dict[Reading, None] = {}
    for command in commands:
        for dialect in (_CMD, _POWERSHELL, _POSIX):
            _collect(_split(command, dialect), readings, 0)
    if argv:
        _collect((argv,), readings, 0)
    return tuple(readings)


def windows_operand(word: str) -> str:
    """The value of a command word, with the variables a shell expands."""

    def value(match: re.Match[str]) -> str:
        name = match["braced"] or match["powershell"] or match["cmd"]
        return os.environ.get(name, match[0])

    text = _VARIABLE.sub(value, word).strip("\"'(){}<>;@ ")
    text = _OPTION_PREFIX.sub("", text).strip("\"' ")
    return _HOME.sub(lambda _: os.path.expanduser("~"), text)


def is_protected_windows_word(
    word: str, directory: Path | None, *, redirected: bool = False
) -> bool:
    """Whether a word with backslashes names a protected file.

    ``process\\.env`` is a path and also a common search pattern. Where every
    backslash may be a pattern escape, only what is on disk counts.
    """

    path = word.replace("\\", "/")
    if _NETWORK_PATH.match(word):
        # Do not contact a server to classify a command that has not run.
        return is_protected_location(path)
    if (
        redirected
        or "/" in word
        or _ANCHORED_PATH.search(word)
        or "\\" in _REGEX_ESCAPE.sub("", word)
        or is_distinctive_private_name(word)
    ):
        return is_protected_path(path, directory)
    base = directory or Path.cwd()
    parts = path.split("/")
    for end in range(1, len(parts) + 1):
        prefix = "/".join(parts[:end])
        if not prefix:
            continue
        if not os.path.lexists(base / prefix):
            return False
        if is_protected_path(prefix, directory):
            return True
    return False
