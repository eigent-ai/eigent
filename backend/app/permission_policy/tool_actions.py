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

"""Code-owned mapping from assembled tools to permission operations."""

from __future__ import annotations

import hashlib
import os
import re
import shlex
from pathlib import Path
from typing import Any

from app.permission_policy.models import (
    CONNECTOR_ACTION_TARGET_PREFIX,
    ActionDescriptor,
)
from app.permission_policy.protected import (
    is_distinctive_private_name,
    is_protected_path,
)
from app.permission_policy.windows_commands import (
    CHANGE_DIRECTORY_COMMANDS,
    is_protected_windows_word,
    windows_command_readings,
    windows_operand,
)
from app.run_policy import ToolSafetyClass
from app.workspace_config import canonical_json

# Whether commands run in a Windows shell, which keeps backslashes.
_WINDOWS_SHELL = os.name == "nt"
_PATH_KEYS = (
    "path",
    "paths",
    "filepath",
    "file_path",
    "file_paths",
    "filename",
    "directory",
    "directory_path",
    "folder",
    "folder_path",
    "cwd",
    "working_directory",
    "dest",
    "destination",
    "destination_path",
    "target",
    "target_path",
    "output",
    "output_path",
    "image_path",
    "html_file_path",
)
_URL_KEYS = ("url", "target_url", "endpoint")
_COMMAND_KEYS = ("command", "cmd", "script")
_NON_PATH_VALUE_KEYS = frozenset(
    {
        "argv",
        "body",
        "content",
        "data",
        "description",
        "message",
        "payload",
        "prompt",
        "query",
        "text",
    }
)
# Search expressions, edit text and labels in file tool calls. They are not
# file operands: the file tools check every file a pattern selects and skip
# protected ones, so these values never decide a protected-file refusal.
_PATTERN_AND_TEXT_KEYS = frozenset(
    {
        "file_pattern",
        "file_type",
        "file_types",
        "glob",
        "glob_pattern",
        "new_content",
        "new_source",
        "new_str",
        "new_string",
        "old_content",
        "old_str",
        "old_string",
        "pattern",
        "regex",
        "replacement",
        "title",
    }
)
_CREDENTIAL_PATH_PARTS = frozenset(
    {".aws", ".azure", ".gnupg", ".kube", ".ssh"}
)
_CONTROL_PLANE_FILENAMES = frozenset(
    {
        "desktop-instance-id",
        "policy.sqlite3",
        "policy.sqlite3-journal",
        "policy.sqlite3-shm",
        "policy.sqlite3-wal",
        "run-journal.sqlite3",
        "run-journal.sqlite3-journal",
        "run-journal.sqlite3-shm",
        "run-journal.sqlite3-wal",
    }
)
# The journal an older build keeps beside a newer build's database
# (app.run_journal.paths.older_build_run_journal_path) is control plane too.
_OLDER_BUILD_RUN_JOURNAL_FILENAME = re.compile(
    r"^run-journal\.schema-\d+\.sqlite3(?:-journal|-shm|-wal)?$"
)


def _is_control_plane_filename(name: str) -> bool:
    lowered = name.lower()
    return lowered in _CONTROL_PLANE_FILENAMES or bool(
        _OLDER_BUILD_RUN_JOURNAL_FILENAME.match(lowered)
    )


_GIT_EXECUTION_COMMAND_MARKERS = (
    ".git/config",
    ".git\\config",
    ".git/hooks",
    ".git\\hooks",
    "core.hookspath",
)
_AUTO_EXECUTED_WORKSPACE_FILENAMES = frozenset(
    {
        ".envrc",
        "conftest.py",
        "deno.json",
        "deno.jsonc",
        "gnumakefile",
        "gemfile",
        "justfile",
        "makefile",
        "noxfile.py",
        "package.json",
        "pyproject.toml",
        "pytest.ini",
        "rakefile",
        "vagrantfile",
        "procfile",
        "tasks.py",
        "dodo.py",
        "setup.cfg",
        "setup.py",
        "tox.ini",
        "docker-compose.yml",
        "docker-compose.yaml",
        ".pre-commit-config.yaml",
        ".pre-commit-config.yml",
    }
)
_AUTO_EXECUTED_WORKSPACE_PATHS = (
    ".devcontainer/",
    ".github/workflows/",
    ".vscode/launch.json",
    ".vscode/tasks.json",
    "node_modules/.bin/",
)
_COMMAND_WRAPPERS = frozenset({"command", "env", "nohup", "sudo"})
_SHELL_EXECUTABLES = frozenset({"bash", "dash", "ksh", "sh", "zsh"})
_PRIVILEGE_EXECUTABLES = frozenset({"doas", "pkexec", "sudo"})
_DESTRUCTIVE_EXECUTABLES = frozenset(
    {
        "kill",
        "killall",
        "pkill",
        "reboot",
        "rm",
        "rmdir",
        "shutdown",
        "shred",
        "unlink",
    }
)
_EXTERNAL_ACTION_HINT_KEYS = (
    "action",
    "action_id",
    "action_name",
    "intent",
    "method",
    "operation",
    "operation_name",
)
# Top-level argument a connector tool uses to name the provider action it
# runs, such as Connector Gateway's ``actionId: "gmail.fetch_emails"``.
_CONNECTOR_ACTION_ID_KEYS = frozenset({"action", "action_id", "action_name"})
_CONNECTOR_ACTION_ID = re.compile(
    r"^[A-Za-z][A-Za-z0-9_-]*(?:\.[A-Za-z0-9_-]+)*$"
)
_BROWSER_READ_NAMES = frozenset(
    {
        "browser_console_view",
        "browser_get_page_snapshot",
        "browser_sheet_read",
        "get_website_content",
        "read_page",
        "screenshot",
    }
)


def operation_for_tool(
    tool_name: str,
    safety_class: ToolSafetyClass,
    *,
    toolkit_name: str | None = None,
) -> str:
    name = tool_name.strip().lower()
    toolkit = (toolkit_name or "").strip().lower()
    if safety_class is ToolSafetyClass.INTERNAL_CONTROL:
        return "agent.control"
    if (
        toolkit in {"terminal toolkit", "terminaltoolkit"}
        and name == "terminal_preflight"
        and safety_class is ToolSafetyClass.SAFE_READ
    ):
        # Only the code-owned metadata probe is a read. A similarly named
        # external tool or any shell execution keeps its existing policy.
        return "filesystem.read"
    if "workspace git" in toolkit or "workspacegit" in toolkit:
        return (
            "git.read"
            if safety_class is ToolSafetyClass.SAFE_READ
            else "git.local_write"
        )
    if name in _BROWSER_READ_NAMES:
        return "browser.read"
    if "browser" in toolkit or name.startswith("browser_"):
        return "browser.interact"
    if name in {"read_file", "read_files", "view_image"}:
        return "filesystem.read"
    if name in {"delete_file", "remove_file", "unlink"}:
        return "filesystem.delete"
    if "file" in toolkit or name in {"write_file", "edit_file"}:
        return (
            "filesystem.read"
            if safety_class is ToolSafetyClass.SAFE_READ
            else "filesystem.write"
        )
    if "terminal" in toolkit or name in {"shell_exec", "execute_command"}:
        return "terminal.execute"
    if "mcp" in toolkit:
        return (
            "mcp.tool.read"
            if safety_class is ToolSafetyClass.SAFE_READ
            else "mcp.tool.write"
        )
    if "connector" in toolkit:
        return (
            "connector.read"
            if safety_class is ToolSafetyClass.SAFE_READ
            else "connector.write"
        )
    return (
        "mcp.tool.read"
        if safety_class is ToolSafetyClass.SAFE_READ
        else "mcp.tool.write"
    )


def build_tool_action_descriptor(
    *,
    action_id: str,
    tool_name: str,
    toolkit_name: str | None,
    safety_class: ToolSafetyClass,
    arguments: dict[str, Any],
    run_id: str,
    attempt_id: str,
    environment_spec_digest: str,
    idempotency_key: str | None,
    workspace_root: str | Path | None = None,
) -> ActionDescriptor:
    operation = operation_for_tool(
        tool_name, safety_class, toolkit_name=toolkit_name
    )
    resources = _target_resources(
        operation=operation,
        arguments=arguments,
    )
    if not resources and operation in {"mcp.tool.write", "connector.write"}:
        # Opaque MCP/connector calls often have no path or URL to bind a
        # durable rule to. Give them a code-owned, exact tool identity target
        # so the user can allow this one registered tool for a Run or Space
        # without granting every mcp.tool.write operation.
        resources = (
            _opaque_tool_identity_resource(
                operation=operation,
                tool_name=tool_name,
                toolkit_name=toolkit_name,
            ),
        )
    risk_tags = _risk_tags(
        tool_name=tool_name,
        operation=operation,
        arguments=arguments,
        workspace_root=workspace_root,
    )
    return ActionDescriptor(
        action_id=action_id,
        tool_name=tool_name,
        operation=operation,
        safety_class=safety_class,
        normalized_arguments=dict(arguments),
        target_resources=resources,
        external_side_effect=safety_class
        not in {ToolSafetyClass.SAFE_READ, ToolSafetyClass.INTERNAL_CONTROL},
        idempotency_key=idempotency_key,
        run_id=run_id,
        attempt_id=attempt_id,
        environment_spec_digest=environment_spec_digest,
        risk_tags=risk_tags,
    )


def _opaque_tool_identity_resource(
    *, operation: str, tool_name: str, toolkit_name: str | None
) -> str:
    identity = canonical_json(
        {
            "operation": operation,
            "tool_name": tool_name.strip(),
            "toolkit_name": (toolkit_name or "").strip(),
        }
    )
    return (
        "tool-identity:sha256:"
        + hashlib.sha256(identity.encode("utf-8")).hexdigest()
    )


def _argument_values(
    arguments: dict[str, Any], keys: tuple[str, ...]
) -> tuple[str, ...]:
    normalized_keys = {_normalized_argument_key(key) for key in keys}
    values: list[str] = []
    stack: list[dict[str, Any]] = [arguments]
    while stack:
        current = stack.pop()
        for key, value in current.items():
            if isinstance(value, dict):
                stack.append(value)
            elif isinstance(value, (list, tuple)):
                stack.extend(item for item in value if isinstance(item, dict))
            if _normalized_argument_key(key) not in normalized_keys:
                continue
            if isinstance(value, (list, tuple)):
                values.extend(
                    str(item)
                    for item in value
                    if item is not None and not isinstance(item, dict)
                )
            elif value is not None and not isinstance(value, dict):
                values.append(str(value))
    return tuple(dict.fromkeys(item for item in values if item.strip()))


def _argument_string_leaves(
    arguments: dict[str, Any],
) -> tuple[tuple[str, str], ...]:
    """Return nested string leaves with their immediate normalized key.

    Permission targets cannot depend on every toolkit choosing one of a
    finite set of path key spellings. The key is retained only so obvious
    prose/blob fields can be excluded from the structural fallback.
    """

    leaves: list[tuple[str, str]] = []
    stack: list[tuple[str, Any]] = [
        (_normalized_argument_key(key), value)
        for key, value in arguments.items()
    ]
    while stack:
        key, value = stack.pop()
        if isinstance(value, dict):
            stack.extend(
                (_normalized_argument_key(child_key), child_value)
                for child_key, child_value in value.items()
            )
        elif isinstance(value, (list, tuple)):
            stack.extend((key, item) for item in value)
        elif isinstance(value, (str, os.PathLike)):
            text = os.fspath(value).strip()
            if text:
                leaves.append((key, text))
    return tuple(leaves)


def _looks_like_filesystem_path(value: str) -> bool:
    """Conservatively identify a value whose complete value is a path.

    This deliberately does not search prose for path-looking fragments: a
    file body that mentions ``/etc/hosts`` is content, not an action target.
    Unknown argument keys still become targets when their value is an
    absolute/home/relative path, contains a path separator, names a sensitive
    control file, or has a conventional filename suffix.
    """

    text = value.strip().strip("'\"")
    if not text or "\x00" in text or "\n" in text or "\r" in text:
        return False
    if len(text) > 4096 or re.match(r"^[a-z][a-z0-9+.-]*://", text, re.I):
        return False
    normalized = text.replace("\\", "/")
    lowered_name = Path(normalized).name.lower()
    if (
        lowered_name.startswith(".") and not any(c.isspace() for c in text)
    ) or _is_control_plane_filename(lowered_name):
        return True
    if lowered_name in _AUTO_EXECUTED_WORKSPACE_FILENAMES:
        return True
    if any(
        marker in normalized.lower()
        for marker in _AUTO_EXECUTED_WORKSPACE_PATHS
    ):
        return True
    if re.match(
        r"^(?:/|~/|\./|\.\./|\$HOME/|\$\{HOME\}/|[A-Za-z]:/|//)",
        normalized,
    ):
        return True
    has_path_separator = "/" in normalized
    has_whitespace = any(character.isspace() for character in text)
    suffix = Path(lowered_name).suffix
    has_clean_suffix = bool(
        suffix
        and len(suffix) <= 17
        and re.search(r"[a-z]", suffix, re.I)
        and not any(character.isspace() for character in suffix)
    )
    if has_path_separator:
        return not has_whitespace or has_clean_suffix
    return has_clean_suffix and not has_whitespace


def _looks_like_filesystem_key(key: str) -> bool:
    tokens = frozenset(key.split("_"))
    return bool(
        tokens
        & {
            "dir",
            "directory",
            "file",
            "filename",
            "folder",
            "path",
        }
    ) or key in {"cwd", "dest", "destination", "dst", "output", "target"}


def _filesystem_path_values(
    arguments: dict[str, Any],
    *,
    skip_keys: frozenset[str] = frozenset(),
    local_values_only: bool = False,
) -> tuple[str, ...]:
    """Extract explicit and structurally path-like argument values.

    With ``local_values_only``, a value under a key that does not name a
    file counts only when it is written as a local path. A connector's
    input uses such keys for addresses, domains and names on the provider's
    side, which only look like file names.
    """

    values = list(_argument_values(arguments, _PATH_KEYS))
    command_keys = {
        _normalized_argument_key(key) for key in (*_COMMAND_KEYS, *_URL_KEYS)
    }
    for key, value in _argument_string_leaves(arguments):
        if key in skip_keys:
            continue
        if (
            value.lower().startswith("file:")
            and key not in _NON_PATH_VALUE_KEYS
        ):
            values.append(value)
        if key in _NON_PATH_VALUE_KEYS or key in command_keys:
            continue
        if _looks_like_filesystem_key(key) or (
            _looks_like_filesystem_path(value)
            and (not local_values_only or _names_local_file(value))
        ):
            values.append(value)
    return tuple(dict.fromkeys(values))


def _normalized_argument_key(value: object) -> str:
    text = str(value).strip()
    text = re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "_", text)
    return re.sub(r"[^a-z0-9]+", "_", text.lower()).strip("_")


def _connector_action_id(arguments: dict[str, Any]) -> str | None:
    """The provider action a connector tool call names, if exactly one.

    Only the tool's own top-level arguments count: the provider input nested
    under them is data for that action, not a second action.
    """

    values = {
        value.strip()
        for key, value in arguments.items()
        if _normalized_argument_key(key) in _CONNECTOR_ACTION_ID_KEYS
        and isinstance(value, str)
    }
    if len(values) != 1:
        return None
    (value,) = values
    if len(value) > 200 or not _CONNECTOR_ACTION_ID.fullmatch(value):
        return None
    return value


def _top_level_scalar_arguments(arguments: dict[str, Any]) -> dict[str, Any]:
    """The tool's own arguments, without the provider input nested in them."""

    return {
        key: value
        for key, value in arguments.items()
        if not isinstance(value, dict)
        and not (
            isinstance(value, (list, tuple))
            and any(isinstance(item, (dict, list, tuple)) for item in value)
        )
    }


def _names_local_file(value: str) -> bool:
    """Whether a value is written as a path on this computer.

    That is an absolute, home or dot-relative path, a drive, a file: URI or
    a sensitive local file name. Addresses, domains, repository names and
    action ids are not.
    """

    text = value.strip().strip("'\"")
    normalized = text.replace("\\", "/")
    name = Path(normalized).name.lower()
    return bool(
        re.match(
            r"^(?:/|~|\./|\.\./|\$HOME\b|\$\{HOME\}|[A-Za-z]:/|file:)",
            normalized,
            re.I,
        )
        or (name.startswith(".") and name not in {".", ".."})
        or _is_control_plane_filename(name)
        or name in _AUTO_EXECUTED_WORKSPACE_FILENAMES
    )


def _target_resources(
    *, operation: str, arguments: dict[str, Any]
) -> tuple[str, ...]:
    if operation in {"mcp.tool.write", "connector.write"}:
        action_id = _connector_action_id(arguments)
        if action_id is not None:
            # A connector call is bound to the provider action it names, so
            # "Always allow" covers that action whatever its provider input.
            # A file named in that input (by a file key, or written as a
            # local path) stays a target of its own, and every input still
            # feeds the risk tags (outside the workspace, credentials,
            # protected files) that keep a rule from matching.
            #
            # The tool's own top-level arguments keep the usual reading: a
            # generic MCP tool called as {action: "navigate", url: ...} is
            # still bound to that URL and to any path it names, so a rule
            # for one URL never covers another.
            top_level = _top_level_scalar_arguments(arguments)
            return tuple(
                dict.fromkeys(
                    (
                        CONNECTOR_ACTION_TARGET_PREFIX + action_id,
                        *_filesystem_path_values(
                            top_level, skip_keys=_CONNECTOR_ACTION_ID_KEYS
                        ),
                        *_argument_values(top_level, _URL_KEYS),
                        *_filesystem_path_values(
                            arguments, local_values_only=True
                        ),
                    )
                )
            )
    resources = list(_filesystem_path_values(arguments))
    resources.extend(_argument_values(arguments, _URL_KEYS))
    if operation == "terminal.execute":
        commands = _canonical_command_resource_texts(arguments)
        resources.extend(
            "terminal-command:sha256:"
            + hashlib.sha256(command.encode("utf-8")).hexdigest()
            for command in commands
        )
    return tuple(dict.fromkeys(resources))


def _canonical_command_resource_texts(
    arguments: dict[str, Any],
) -> tuple[str, ...]:
    """Normalize equivalent string/argv shapes for policy matching only."""

    normalized: list[str] = []
    for command in _argument_values(arguments, _COMMAND_KEYS):
        try:
            normalized.append(shlex.join(shlex.split(command)))
        except ValueError:
            normalized.append(command)
    argv = arguments.get("argv")
    if isinstance(argv, (list, tuple)) and argv:
        normalized.append(shlex.join(str(item) for item in argv))
    return tuple(dict.fromkeys(normalized))


def _command_texts(arguments: dict[str, Any]) -> tuple[str, ...]:
    commands = list(_argument_values(arguments, _COMMAND_KEYS))
    argv = arguments.get("argv")
    if isinstance(argv, (list, tuple)) and argv:
        commands.append(shlex.join(str(item) for item in argv))
    return tuple(dict.fromkeys(commands))


def _command_word_sequences(
    arguments: dict[str, Any],
) -> tuple[tuple[str, ...], ...]:
    sequences: list[tuple[str, ...]] = []
    for command in _argument_values(arguments, _COMMAND_KEYS):
        try:
            words = tuple(shlex.split(command))
        except ValueError:
            words = tuple(command.split())
        if words:
            sequences.extend(_nested_command_sequences(words))
    argv = arguments.get("argv")
    if isinstance(argv, (list, tuple)) and argv:
        sequences.extend(
            _nested_command_sequences(tuple(str(item) for item in argv))
        )
    return tuple(sequences)


def _nested_command_sequences(
    words: tuple[str, ...],
) -> tuple[tuple[str, ...], ...]:
    sequences = [words]
    index = 0
    while index < len(words):
        executable = (
            words[index].replace(chr(92), "/").rsplit("/", 1)[-1].lower()
        )
        if executable not in _COMMAND_WRAPPERS:
            break
        index += 1
        if executable == "env":
            while index < len(words):
                token = words[index]
                if "=" in token and not token.startswith("-"):
                    index += 1
                    continue
                if not token.startswith("-"):
                    break
                option = token.split("=", 1)[0]
                index += 1
                if (
                    option in {"-u", "--unset", "-C", "--chdir"}
                    and "=" not in token
                ):
                    index += 1
        elif executable == "sudo":
            while index < len(words) and words[index].startswith("-"):
                token = words[index]
                option = token.split("=", 1)[0]
                index += 1
                if (
                    option in {"-u", "--user", "-g", "--group", "-h", "--host"}
                    and "=" not in token
                ):
                    index += 1
        else:
            while index < len(words) and words[index].startswith("-"):
                index += 1
    if index >= len(words):
        return tuple(sequences)
    executable = words[index].replace(chr(92), "/").rsplit("/", 1)[-1].lower()
    if executable in _SHELL_EXECUTABLES:
        for option_index in range(index + 1, len(words) - 1):
            option = words[option_index]
            if option.startswith("-") and "c" in option[1:]:
                try:
                    nested = tuple(shlex.split(words[option_index + 1]))
                except ValueError:
                    nested = tuple(words[option_index + 1].split())
                if nested:
                    sequences.extend(_nested_command_sequences(nested))
                break
    return tuple(sequences)


_SHELL_OPERATOR_TOKEN = re.compile(r"(&&|[|][|]|[;|&])")


def _shell_segments(words: tuple[str, ...]) -> tuple[tuple[str, ...], ...]:
    segments: list[tuple[str, ...]] = []
    current: list[str] = []
    for word in words:
        pieces = _SHELL_OPERATOR_TOKEN.split(word)
        for piece in pieces:
            if not piece:
                continue
            if _SHELL_OPERATOR_TOKEN.fullmatch(piece):
                if current:
                    segments.append(tuple(current))
                    current = []
                continue
            current.append(piece)
    if current:
        segments.append(tuple(current))
    return tuple(segments)


def _expanded_shell_words(
    words: tuple[str, ...],
) -> tuple[tuple[str, ...], ...]:
    assignments: dict[str, str] = {}
    expanded_segments: list[tuple[str, ...]] = []
    for segment in _shell_segments(words):
        expanded: list[str] = []
        for word in segment:
            name, separator, value = word.partition("=")
            if separator and re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", name):
                assignments[name] = value
            resolved = word
            for variable, replacement in assignments.items():
                resolved = resolved.replace(f"${{{variable}}}", replacement)
                resolved = resolved.replace(f"${variable}", replacement)
            expanded.append(resolved)
        expanded_segments.append(tuple(expanded))
    return tuple(expanded_segments)


def _is_control_plane_sequence(words: tuple[str, ...]) -> bool:
    expanded_segments = _expanded_shell_words(words)
    in_eigent_directory = False
    for segment in expanded_segments:
        segment_mentions_eigent = any(
            ".eigent" in word.lower().replace(chr(92), "/") for word in segment
        )
        executable = (
            segment[0].lstrip("(").replace(chr(92), "/").rsplit("/", 1)[-1]
            if segment
            else ""
        )
        if executable.lower() in {"cd", "pushd"} and segment_mentions_eigent:
            in_eigent_directory = True
        for word in segment:
            raw = word.lower().replace(chr(92), "/")
            compact = re.sub(r"[^a-z0-9_]+", "", raw)
            if "eigentlocalcontrolcapability" in compact:
                return True
            if ".eigent" not in raw and not in_eigent_directory:
                continue
            if re.search(r"run.*journal.*sqlite", compact) or re.search(
                r"policy.*sqlite", compact
            ):
                return True
    return False


def _auto_executed_path(value: str) -> bool:
    normalized = value.strip('"\x27').replace(chr(92), "/").lower()
    if normalized.rsplit("/", 1)[-1] in _AUTO_EXECUTED_WORKSPACE_FILENAMES:
        return True
    return any(
        marker in normalized for marker in _AUTO_EXECUTED_WORKSPACE_PATHS
    )


def _terminal_executes_untrusted_workspace_code(
    words: tuple[str, ...],
) -> bool:
    for segment in _shell_segments(words):
        if not segment:
            continue
        executable = (
            segment[0].replace(chr(92), "/").rsplit("/", 1)[-1].lower()
        )
        if executable in {"make", "gmake", "pytest", "tox", "nox"}:
            return True
        if executable in {"python", "python3"} and len(segment) >= 3:
            if segment[1:3] == ("-m", "pytest"):
                return True
        for index, token in enumerate(segment):
            if token in {">", ">>", "1>", "1>>"} and index + 1 < len(segment):
                if _auto_executed_path(segment[index + 1]):
                    return True
            if token.startswith(">") and _auto_executed_path(
                token.lstrip(">")
            ):
                return True
    return False


def _terminal_obvious_risk_tags(
    arguments: dict[str, Any],
) -> frozenset[str]:
    """Classify explicit high-risk shell intent without prompting on prose.

    Auto reviewer permits ordinary terminal work, so commands whose argv
    directly expresses deletion, privilege escalation, remote publication or
    downloaded-code execution must remain user-reviewed.
    """

    tags: set[str] = set()
    for words in _command_word_sequences(arguments):
        for segment in _shell_segments(words):
            if not segment:
                continue
            executable = (
                segment[0]
                .lstrip("(")
                .replace(chr(92), "/")
                .rsplit("/", 1)[-1]
                .lower()
            )
            lowered = tuple(word.lower() for word in segment[1:])
            if executable in _PRIVILEGE_EXECUTABLES:
                tags.add("privilege_escalation")
            if executable in _DESTRUCTIVE_EXECUTABLES:
                tags.add("permanent_delete")
            if executable == "git" and lowered:
                subcommand = next(
                    (word for word in lowered if not word.startswith("-")),
                    "",
                )
                if subcommand == "push":
                    tags.add("external_publish")
                if (
                    subcommand == "clean"
                    or (subcommand == "reset" and "--hard" in lowered)
                    or (
                        subcommand == "branch"
                        and any(word in {"-d", "-D"} for word in segment[1:])
                    )
                ):
                    tags.add("permanent_delete")
            if (
                (executable == "npm" and "publish" in lowered)
                or (executable == "cargo" and "publish" in lowered)
                or (executable == "docker" and "push" in lowered)
                or (executable == "twine" and "upload" in lowered)
            ):
                tags.add("external_publish")
            if executable in {"curl", "http", "httpie"} and any(
                word
                in {
                    "-d",
                    "--data",
                    "--data-ascii",
                    "--data-binary",
                    "--data-raw",
                    "-f",
                    "--form",
                    "-t",
                    "--upload-file",
                }
                or word.upper() in {"POST", "PUT", "PATCH", "DELETE"}
                for word in lowered
            ):
                tags.add("external_send")
    command_text = "\n".join(_command_texts(arguments))
    if re.search(r"[|]\s*(?:ba|da|k|z)?sh(?:\s|$)", command_text, re.I):
        tags.add("untrusted_script")
    return frozenset(tags)


def _external_tool_obvious_risk_tags(
    *, tool_name: str, arguments: dict[str, Any]
) -> frozenset[str]:
    """Recognize explicit side-effect verbs in MCP/connector action IDs."""

    hints = [tool_name]
    hints.extend(_argument_values(arguments, _EXTERNAL_ACTION_HINT_KEYS))
    tokens = {
        token
        for hint in hints
        for token in re.split(
            r"[^a-z0-9]+",
            re.sub(r"(?<=[a-z0-9])(?=[A-Z])", "_", hint).lower(),
        )
        if token
    }
    tags: set[str] = set()
    if tokens & {
        "delete",
        "destroy",
        "purge",
        "remove",
        "revoke",
        "terminate",
    }:
        tags.add("permanent_delete")
    if tokens & {"invite", "notify", "post", "send"}:
        tags.add("external_send")
    if tokens & {"deploy", "publish", "release"}:
        tags.add("external_publish")
    if tokens & {"charge", "finance", "pay", "payment", "purchase", "refund"}:
        tags.add("finance")
    return frozenset(tags)


_TEXT_COMMANDS = frozenset({"echo", "printf"})
_REDIRECTION = re.compile(r"\d*&?[<>]+&?")
# A file: address names a local file, so it is checked like a path. The AWS
# CLI reads file:// and fileb:// followed by a path, relative or with "~".
_URL_WORD = re.compile(r"^(?!fileb?:)[a-z][a-z0-9+.-]*://", re.I)
_FILE_ADDRESS = re.compile(r"^fileb?:(?://)?", re.I)
_DRIVE_PREFIX = re.compile(r"^[A-Za-z]:")
# curl expands {a,b} sets and [a-z] or [1-9] ranges in an address. More
# names than this are not listed one by one, and the command is refused.
_URL_GLOB_LIMIT = 256
_URL_GLOB_RANGE = re.compile(
    r"^(?:(?P<first>[A-Za-z])-(?P<last>[A-Za-z])"
    r"|(?P<low>\d+)-(?P<high>\d+))(?::(?P<step>\d+))?$"
)


def _segment_operands(
    segment: tuple[str, ...],
) -> tuple[tuple[str, bool], ...]:
    """Words of one command with whether each is a redirection target."""

    operands: list[tuple[str, bool]] = []
    redirect_next = False
    for word in segment:
        pieces = _REDIRECTION.split(word)
        if len(pieces) == 1:
            operands.append((word, redirect_next))
            redirect_next = False
            continue
        if pieces[0]:
            operands.append((pieces[0], redirect_next))
        operands.extend((piece, True) for piece in pieces[1:] if piece)
        redirect_next = not pieces[-1]
    return tuple(operands)


def _names_file(operand: str, directory: Path | None) -> bool:
    """Whether a shell word names a file rather than being plain text.

    Shell words are also package names, branch names, search patterns and
    messages. A bare word counts only when that file exists or when it is a
    credential file name that is rarely anything else.
    """

    if "/" in operand:
        return True
    if operand.startswith(("~", "$", "%")) or _DRIVE_PREFIX.match(operand):
        return True
    if is_distinctive_private_name(operand):
        return True
    try:
        return os.path.lexists((directory or Path.cwd()) / operand)
    except (OSError, ValueError):
        return True


def _is_url_word(word: str) -> bool:
    # ``C://folder`` is a path on Windows.
    if _WINDOWS_SHELL and _DRIVE_PREFIX.match(word):
        return False
    return bool(_URL_WORD.match(word))


def _url_glob_range(body: str) -> list[str] | None:
    """The names one curl ``[a-z]`` or ``[001-100:2]`` range makes.

    An empty list when there are too many, None when curl would refuse it.
    """

    match = _URL_GLOB_RANGE.match(body)
    if match is None:
        return None
    step = int(match["step"] or 1)
    if step < 1:
        return None
    if match["first"]:
        start, end = ord(match["first"]), ord(match["last"])
        if end < start or (end - start) // step >= _URL_GLOB_LIMIT:
            return [] if end >= start else None
        return [chr(code) for code in range(start, end + 1, step)]
    start, end = int(match["low"]), int(match["high"])
    if end < start or (end - start) // step >= _URL_GLOB_LIMIT:
        return [] if end >= start else None
    width = len(match["low"]) if match["low"].startswith("0") else 0
    return [str(number).zfill(width) for number in range(start, end + 1, step)]


def _url_glob_names(address: str) -> list[str] | None:
    """Each name curl's URL globbing makes of an address.

    None when there are more than ``_URL_GLOB_LIMIT``. An address curl
    would refuse to expand is returned as written.
    """

    names = [""]
    index = 0
    while index < len(address):
        character = address[index]
        end = -1
        if character in "{[":
            end = address.find("}" if character == "{" else "]", index + 1)
        if end < 0:
            choices = [character]
            index += 1
        else:
            body = address[index + 1 : end]
            choices = (
                body.split(",") if character == "{" else _url_glob_range(body)
            )
            if choices is None:
                return [address]
            if not choices:
                return None
            index = end + 1
        if len(names) * len(choices) > _URL_GLOB_LIMIT:
            return None
        names = [name + choice for name in names for choice in choices]
    return names


def _operand_targets(operand: str) -> tuple[str, ...] | None:
    """The files one terminal word may name, or None if too many to check.

    Besides the word itself: what follows each ``@``, as in curl's
    ``@name``, ``-d@name`` and ``field@name``; and for a ``file:`` address,
    the path after it and each name curl's globbing makes of it.
    """

    targets = [] if operand.startswith("-") else [operand]
    targets.extend(
        operand[index + 1 :]
        for index, character in enumerate(operand)
        if character == "@"
    )
    for target in tuple(targets):
        prefix = _FILE_ADDRESS.match(target)
        if prefix is None:
            continue
        spellings = (target, target[prefix.end() :])
        targets.append(spellings[1])
        if "{" in target or "[" in target:
            for spelling in spellings:
                names = _url_glob_names(spelling)
                if names is None:
                    return None
                targets.extend(names)
    return tuple(target for target in dict.fromkeys(targets) if target)


def _is_protected_operand(
    operand: str, directory: Path | None, *, redirected: bool
) -> bool:
    if _WINDOWS_SHELL and "\\" in operand:
        return is_protected_windows_word(
            operand, directory, redirected=redirected
        )
    return (redirected or _names_file(operand, directory)) and (
        is_protected_path(operand, directory)
    )


def _changed_directory(
    segment: tuple[str, ...], directory: Path | None
) -> Path | None:
    if len(segment) < 2:
        return directory
    base = directory or Path.cwd()
    if _WINDOWS_SHELL:
        if segment[0].lower() not in CHANGE_DIRECTORY_COMMANDS:
            return directory
        return base / windows_operand(segment[-1]).replace("\\", "/")
    if segment[0] not in {"cd", "pushd"}:
        return directory
    return base / Path(os.path.expandvars(segment[-1])).expanduser()


def _command_readings(
    arguments: dict[str, Any], sequences: tuple[tuple[str, ...], ...]
) -> tuple[tuple[tuple[str, ...], ...], ...]:
    """Each way the shell may split a command into simple commands."""

    readings = tuple(_expanded_shell_words(words) for words in sequences)
    if not _WINDOWS_SHELL:
        return readings
    argv = arguments.get("argv")
    return readings + windows_command_readings(
        _argument_values(arguments, _COMMAND_KEYS),
        tuple(str(item) for item in argv)
        if isinstance(argv, (list, tuple))
        else (),
    )


def _protected_command_target(
    segments: tuple[tuple[str, ...], ...], root: Path | None
) -> bool:
    directory = root
    for segment in segments:
        executable = (
            segment[0].replace(chr(92), "/").rsplit("/", 1)[-1].lower()
            if segment
            else ""
        )
        # echo and printf print their arguments. Only a redirection or a
        # command substitution in them can touch a file.
        text_only = executable in _TEXT_COMMANDS and not any(
            "$(" in word or "`" in word or "<(" in word for word in segment
        )
        for word, redirected in _segment_operands(segment):
            if text_only and not redirected:
                continue
            if _is_url_word(word):
                continue
            operand = word.split("=", 1)[-1].strip("()<>;'\" ")
            if _WINDOWS_SHELL:
                operand = windows_operand(operand)
            if not operand or _is_url_word(operand):
                continue
            if redirected:
                if _is_protected_operand(operand, directory, redirected=True):
                    return True
                continue
            targets = _operand_targets(operand)
            if targets is None:
                return True
            if any(
                _is_protected_operand(target, directory, redirected=False)
                for target in targets
            ):
                return True
        directory = _changed_directory(segment, directory)
    return False


def _risk_tags(
    *,
    tool_name: str,
    operation: str,
    arguments: dict[str, Any],
    workspace_root: str | Path | None,
) -> tuple[str, ...]:
    paths = _filesystem_path_values(arguments)
    tags: set[str] = set()
    if any(
        is_protected_path(path, workspace_root)
        for path in _filesystem_path_values(
            arguments, skip_keys=_PATTERN_AND_TEXT_KEYS
        )
    ):
        tags.add("protected_resource")
    if operation not in {
        "filesystem.write",
        "filesystem.delete",
        "terminal.execute",
        "mcp.tool.write",
        "connector.write",
        "skill.script.execute",
    }:
        return tuple(tags)
    root = (
        Path(workspace_root).expanduser().resolve(strict=False)
        if workspace_root is not None
        else None
    )
    for raw_path in paths:
        try:
            expanded = Path(os.path.expandvars(raw_path)).expanduser()
            candidate = (
                expanded.resolve(strict=False)
                if expanded.is_absolute() or root is None
                else (root / expanded).resolve(strict=False)
            )
        except (OSError, RuntimeError, ValueError):
            tags.add("protected_resource")
            continue
        parts = {part.lower() for part in candidate.parts}
        if root is None or not candidate.is_relative_to(root):
            tags.add("new_filesystem_root")
        if parts & _CREDENTIAL_PATH_PARTS:
            tags.add("credential_export")
        if ".git" in parts and ({"hooks", "config"} & parts):
            tags.add("untrusted_hook")
        if candidate.name.lower() in _AUTO_EXECUTED_WORKSPACE_FILENAMES:
            tags.add("untrusted_script")
        normalized_path = candidate.as_posix().lower()
        if any(
            marker in normalized_path
            for marker in _AUTO_EXECUTED_WORKSPACE_PATHS
        ):
            tags.add("untrusted_script")
        lowered_parts = tuple(part.lower() for part in candidate.parts)
        if ".eigent" in lowered_parts:
            eigent_index = lowered_parts.index(".eigent")
            if (
                len(lowered_parts) > eigent_index + 1
                and lowered_parts[eigent_index + 1] == "skills"
            ):
                tags.add("untrusted_script")
        if ".eigent" in parts and _is_control_plane_filename(candidate.name):
            tags.add("policy_control_plane")
    command_text = (
        "\n".join(_command_texts(arguments)).lower()
        if operation in {"terminal.execute", "skill.script.execute"}
        else ""
    )
    command_sequences = (
        _command_word_sequences(arguments) if command_text else ()
    )
    if command_text:
        if any(
            _protected_command_target(segments, root)
            for segments in _command_readings(arguments, command_sequences)
        ):
            tags.add("protected_resource")
        if any(
            _is_control_plane_sequence(words) for words in command_sequences
        ):
            tags.add("policy_control_plane")
        if any(
            re.sub(r"[^a-z0-9]+", "", marker)
            in re.sub(r"[^a-z0-9]+", "", word.lower())
            for marker in _GIT_EXECUTION_COMMAND_MARKERS
            for words in command_sequences
            for word in words
        ):
            tags.add("untrusted_hook")
        if any(
            _terminal_executes_untrusted_workspace_code(words)
            for words in command_sequences
        ):
            tags.add("untrusted_script")
        if any(
            f"/{part}/" in command_text or f"~/{part}/" in command_text
            for part in _CREDENTIAL_PATH_PARTS
        ):
            tags.add("credential_export")
        tags.update(_terminal_obvious_risk_tags(arguments))
    if operation in {"mcp.tool.write", "connector.write"}:
        tags.update(
            _external_tool_obvious_risk_tags(
                tool_name=tool_name,
                arguments=arguments,
            )
        )
    return tuple(sorted(tags))
