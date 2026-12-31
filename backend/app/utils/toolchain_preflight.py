"""Bounded metadata probes, with no process execution or workspace mutation.

PATH lookup observes the worker's executable search path. Explicit operands and
numbered-file inspection are confined to the supplied workspace; discovering a
command or configured runtime location never grants access or execution rights.
"""

from __future__ import annotations

import functools
import os
import re
import stat
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from pathlib import Path
from typing import Any

_MAX_COMMANDS = 32
_MAX_SEQUENCE_FILES = 10_000
_SAMPLE_SIZE = 20
_COMMAND_NAME = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.+-]{0,255}\Z")
_NUMBERED_FILENAME = re.compile(r"[^%/\\]*(?:%d|%0[1-9]d)[^%/\\]*\Z")
_HAS_SCOPED_DIRECTORY_FDS = (
    hasattr(os, "O_NOFOLLOW")
    and hasattr(os, "O_DIRECTORY")
    and os.open in os.supports_dir_fd
    and os.stat in os.supports_dir_fd
    and os.stat in os.supports_follow_symlinks
)
# Windows has no dir_fd; it pins the walked directories instead
# (_WindowsDirectoryPins) and finds commands through PATHEXT.
_WINDOWS = os.name == "nt"
_DEFAULT_PATHEXT = (".com", ".exe", ".bat", ".cmd")
_MAX_PATHEXT = 32
_FILE_ATTRIBUTE_DIRECTORY = 0x10
_FILE_ATTRIBUTE_REPARSE_POINT = 0x400
# Symlinks and junctions are name surrogates. Other reparse points, such as
# OneDrive placeholders or deduplicated files, are the file itself.
_REPARSE_TAG_NAME_SURROGATE = 0x20000000
_FILE_READ_ATTRIBUTES = 0x0080
_FILE_TRAVERSE = 0x0020
_FILE_SHARE_READ = 0x0001
_FILE_SHARE_WRITE = 0x0002
_OPEN_EXISTING = 3
_FILE_FLAG_BACKUP_SEMANTICS = 0x02000000
_FILE_FLAG_OPEN_REPARSE_POINT = 0x00200000
_FILE_ATTRIBUTE_TAG_INFO_CLASS = 9
# WindowsApps entries such as the default python.exe are app execution
# aliases. The python one may only open the Microsoft Store.
_REPARSE_TAG_APPEXECLINK = 0x8000001B
_STORAGE_PURPOSES = {
    "EIGENT_RUNTIME_DIR": "toolchains and dependencies",
    "EIGENT_CACHE_DIR": "runtime caches",
    "EIGENT_INTERMEDIATE_DIR": "recoverable intermediate files",
}
_GUIDANCE = (
    "This is a metadata snapshot, not execution or filesystem authorization. "
    "No command, version probe, login shell, download, install, copy, or render "
    "was run. A command missing from the worker PATH may exist in a login "
    "shell; a shell installation does not update an already running worker. "
    "Ask for explicit user confirmation before downloading/installing tools, "
    "copying recovery files, changing PATH, or requesting a new access root. "
    "Use a real directory inside the current workspace, for example "
    "output/resume_frames, for an authorized recovery handoff. Do not link an "
    "external temporary directory into the workspace or broaden an allowlist. "
    "Runtime/cache/intermediate locations are supplied by the runtime owner; "
    "their presence here does not authorize inspection or writes. Keep final "
    "deliverables in the workspace. Before reusing a complete sequence, verify "
    "its provenance, render settings and file contents through authorized "
    "tools; then continue the remaining assembly step without re-rendering "
    "the existing frames. An incomplete sequence needs review, not an "
    "automatic full re-render. Do not rewrite prior failed or unknown outcomes."
)


class _ScopeError(Exception):
    def __init__(self, status: str):
        self.status = status


def _relative_operand(root: Path, operand: str) -> Path:
    if not operand or "\x00" in operand or len(operand) > 4096:
        raise _ScopeError("invalid_path")
    path = Path(operand)
    if ".." in path.parts or operand.startswith("~"):
        raise _ScopeError("outside_workspace")
    if path.is_absolute():
        try:
            path = path.relative_to(root)
        except ValueError:
            raise _ScopeError("outside_workspace") from None
    elif path.anchor:
        # Windows "C:frames" or "\frames": another drive's cwd or the drive
        # root, never the worker cwd.
        raise _ScopeError("outside_workspace")
    if len(path.parts) > 64:
        raise _ScopeError("invalid_path")
    if _WINDOWS and any(":" in part for part in path.parts):
        # "name:stream" is an NTFS alternate data stream, not a directory.
        raise _ScopeError("invalid_path")
    return path


def _is_link(info: os.stat_result) -> bool:
    if stat.S_ISLNK(info.st_mode):
        return True
    if not (
        getattr(info, "st_file_attributes", 0) & _FILE_ATTRIBUTE_REPARSE_POINT
    ):
        return False
    # A reparse point of unknown kind fails closed.
    return bool(
        getattr(info, "st_reparse_tag", _REPARSE_TAG_NAME_SURROGATE)
        & _REPARSE_TAG_NAME_SURROGATE
    )


class _PosixScope:
    """A workspace directory held by descriptor; names resolve inside it."""

    def __init__(self, fd: int, path: Path):
        self.path = path
        self._fd = fd

    def stat(self, name: str) -> os.stat_result:
        return os.stat(name, dir_fd=self._fd, follow_symlinks=False)


class _WindowsScope:
    """A pinned workspace directory; see _WindowsDirectoryPins."""

    def __init__(self, path: Path):
        self.path = path

    def stat(self, name: str) -> os.stat_result:
        return os.stat(_extended_path(self.path / name), follow_symlinks=False)


@contextmanager
def _scoped_directory(root: Path, operand: str) -> Iterator[Any]:
    """Walk from a trusted root without following links, holding each step.

    Holding the walked directories also prevents a directory replacement
    during the sequence scan from redirecting later probes outside the
    workspace. Hosts without these primitives fail closed instead of using
    host/path fallbacks.
    """
    relative = _relative_operand(root, operand)
    if _HAS_SCOPED_DIRECTORY_FDS:
        walk = _posix_directory(root, relative)
    elif _WINDOWS:
        walk = _windows_directory(root, relative)
    else:
        raise _ScopeError("unsupported_platform")
    try:
        with walk as scope:
            yield scope
    except FileNotFoundError:
        raise _ScopeError("missing") from None
    except NotADirectoryError:
        raise _ScopeError("not_directory") from None
    except OSError:
        raise _ScopeError("unreadable") from None


@contextmanager
def _posix_directory(root: Path, relative: Path) -> Iterator[_PosixScope]:
    descriptors: list[int] = []
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    try:
        if _is_link(os.lstat(root)):
            raise _ScopeError("symlink_rejected")
        fd = os.open(root, flags)
        descriptors.append(fd)
        for part in relative.parts:
            info = os.stat(part, dir_fd=fd, follow_symlinks=False)
            if _is_link(info):
                raise _ScopeError("symlink_rejected")
            fd = os.open(part, flags, dir_fd=fd)
            descriptors.append(fd)
        yield _PosixScope(fd, root / relative)
    finally:
        for descriptor in reversed(descriptors):
            os.close(descriptor)


@contextmanager
def _windows_directory(root: Path, relative: Path) -> Iterator[_WindowsScope]:
    pins = _WindowsDirectoryPins()
    try:
        current = root
        pins.hold(current)
        for part in relative.parts:
            current = current / part
            pins.hold(current)
        yield _WindowsScope(current)
        pins.recheck()
    finally:
        pins.close()


class _WindowsDirectoryPins:
    """Hold every walked directory open so the scan cannot be redirected.

    Windows has no dir_fd, so the probes inside still resolve by path. Each
    directory on the walk is opened itself (never through a symlink or
    junction) and held without FILE_SHARE_DELETE, the way a process holds its
    current directory: until the scan ends none of them can be renamed,
    removed or swapped for a link. An empty directory can still be turned into
    a junction in place, so every held directory is checked again when the
    scan ends and the answer is discarded if one has become a link.
    """

    def __init__(self) -> None:
        self._handles: list[int] = []

    def hold(self, path: Path) -> None:
        handle = _open_windows_directory(_extended_path(path))
        self._handles.append(handle)
        _check_windows_directory(*_windows_attribute_tag(handle))

    def recheck(self) -> None:
        for handle in self._handles:
            _check_windows_directory(*_windows_attribute_tag(handle))

    def close(self) -> None:
        while self._handles:
            _close_windows_handle(self._handles.pop())


def _check_windows_directory(attributes: int, reparse_tag: int) -> None:
    if (
        attributes & _FILE_ATTRIBUTE_REPARSE_POINT
        and reparse_tag & _REPARSE_TAG_NAME_SURROGATE
    ):
        raise _ScopeError("symlink_rejected")
    if not attributes & _FILE_ATTRIBUTE_DIRECTORY:
        raise _ScopeError("not_directory")


def _extended_path(path: Path) -> str:
    """Spell a Windows path so names are taken literally and length is free.

    The \\\\?\\ form skips Win32 renaming: no device names such as CON, no
    trimmed trailing dots or spaces, and no MAX_PATH limit, which the deep
    Agent worktrees under ~/.eigent can pass.
    """
    text = str(path)
    if text.startswith(("\\\\?\\", "\\\\.\\")):
        return text
    if text.startswith("\\\\"):
        return "\\\\?\\UNC\\" + text[2:]
    return "\\\\?\\" + text


@functools.cache
def _windows_api() -> tuple[Any, Any]:
    import ctypes
    from ctypes import wintypes

    class AttributeTagInfo(ctypes.Structure):
        _fields_ = (
            ("FileAttributes", wintypes.DWORD),
            ("ReparseTag", wintypes.DWORD),
        )

    # A private WinDLL keeps these prototypes off the shared ctypes.windll.
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.CreateFileW.argtypes = (
        wintypes.LPCWSTR,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.LPVOID,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.HANDLE,
    )
    kernel32.CreateFileW.restype = wintypes.HANDLE
    kernel32.GetFileInformationByHandleEx.argtypes = (
        wintypes.HANDLE,
        ctypes.c_int,
        wintypes.LPVOID,
        wintypes.DWORD,
    )
    kernel32.GetFileInformationByHandleEx.restype = wintypes.BOOL
    kernel32.CloseHandle.argtypes = (wintypes.HANDLE,)
    kernel32.CloseHandle.restype = wintypes.BOOL
    return kernel32, AttributeTagInfo


def _open_windows_directory(path: str) -> int:
    import ctypes

    kernel32, _ = _windows_api()
    handle = kernel32.CreateFileW(
        path,
        # Traverse is a data access, so the share mode below is enforced.
        _FILE_READ_ATTRIBUTES | _FILE_TRAVERSE,
        # No FILE_SHARE_DELETE: nobody can rename or remove it while held.
        _FILE_SHARE_READ | _FILE_SHARE_WRITE,
        None,
        _OPEN_EXISTING,
        # Directories need backup semantics; never follow a link.
        _FILE_FLAG_BACKUP_SEMANTICS | _FILE_FLAG_OPEN_REPARSE_POINT,
        None,
    )
    if handle is None or handle == ctypes.c_void_p(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    return handle


def _windows_attribute_tag(handle: int) -> tuple[int, int]:
    import ctypes

    kernel32, attribute_tag_info = _windows_api()
    info = attribute_tag_info()
    if not kernel32.GetFileInformationByHandleEx(
        handle,
        _FILE_ATTRIBUTE_TAG_INFO_CLASS,
        ctypes.byref(info),
        ctypes.sizeof(info),
    ):
        raise ctypes.WinError(ctypes.get_last_error())
    return info.FileAttributes, info.ReparseTag


def _close_windows_handle(handle: int) -> None:
    kernel32, _ = _windows_api()
    kernel32.CloseHandle(handle)


def _pathext(environment: Mapping[str, str] | None) -> tuple[str, ...]:
    """Executable extensions in the worker's PATHEXT order, lower case."""
    raw = (environment or {}).get("PATHEXT") or ""
    if "\x00" in raw or len(raw) > 4096:
        raw = ""
    extensions = tuple(
        dict.fromkeys(
            item.strip().lower()
            for item in raw.split(";")
            if item.strip().startswith(".") and len(item.strip()) > 1
        )
    )[:_MAX_PATHEXT]
    return extensions or _DEFAULT_PATHEXT


def _executable_names(name: str, pathext: tuple[str, ...]) -> list[str]:
    """Names a shell would run for ``name``, in its order.

    On Windows a name that already ends in a PATHEXT extension is used as is;
    otherwise each extension is appended in turn, the same rule cmd.exe and
    shutil.which follow.
    """
    if not _WINDOWS or name.lower().endswith(pathext):
        return [name]
    return [name + extension for extension in pathext]


def _is_executable(
    name: str, info: os.stat_result, pathext: tuple[str, ...]
) -> bool:
    if not stat.S_ISREG(info.st_mode):
        return False
    if _WINDOWS:
        # Windows has no execute bit; the extension decides.
        return name.lower().endswith(pathext)
    return bool(info.st_mode & 0o111)


def _command_probe(
    root: Path, environment: Mapping[str, str] | None, command: str
) -> dict[str, Any]:
    result: dict[str, Any] = {"command": command, "version_checked": False}
    if len(command) > 4096 or "\x00" in command:
        return {**result, "status": "invalid_command"}
    pathext = _pathext(environment)
    if "/" in command or "\\" in command:
        try:
            relative = _relative_operand(root, command)
            with _scoped_directory(root, str(relative.parent)) as scope:
                return {
                    **result,
                    **_scoped_command_probe(scope, relative.name, pathext),
                }
        except _ScopeError as error:
            return {**result, "status": error.status}
    if not _COMMAND_NAME.fullmatch(command):
        return {**result, "status": "invalid_command"}
    if environment is None or "PATH" not in environment:
        return {**result, "status": "path_unavailable"}
    search_path = environment["PATH"]
    if "\x00" in search_path:
        return {**result, "status": "invalid_worker_path"}
    if len(search_path) > 32_768 or len(search_path.split(os.pathsep)) > 256:
        return {**result, "status": "path_too_large"}
    # Never use shutil.which's implicit process PATH or launch a login shell.
    # Resolve relative PATH entries against the worker cwd, not this process cwd.
    names = _executable_names(command, pathext)
    for entry in search_path.split(os.pathsep):
        if _WINDOWS:
            entry = entry.strip().strip('"')
            if not entry:
                continue
        directory = Path(entry)
        if not directory.is_absolute():
            directory = root / directory
        for name in names:
            candidate = directory / name
            try:
                if _WINDOWS:
                    found = _is_executable(name, candidate.stat(), pathext)
                else:
                    found = candidate.is_file() and os.access(
                        candidate, os.X_OK
                    )
            except OSError:
                continue
            if found:
                result = {
                    **result,
                    "status": "found_on_worker_path",
                    "path": str(candidate),
                    "probe_scope": "worker_path_metadata_only",
                }
                if _WINDOWS and _is_app_execution_alias(candidate):
                    result["note"] = (
                        "Windows app execution alias. It can be a Microsoft "
                        "Store placeholder that only says the program is "
                        "not installed; the first real run shows which."
                    )
                return result
    return {**result, "status": "not_found"}


def _is_app_execution_alias(path: Path) -> bool:
    try:
        info = os.lstat(path)
    except OSError:
        return False
    return getattr(info, "st_reparse_tag", 0) == _REPARSE_TAG_APPEXECLINK


def _scoped_command_probe(
    scope: Any, name: str, pathext: tuple[str, ...]
) -> dict[str, Any]:
    names = _executable_names(name, pathext)
    if names != [name]:
        # Nothing runnable; a plain file of that name is still worth naming.
        names.append(name)
    # The first name that exists decides, as it would for the shell.
    for candidate in names:
        try:
            info = scope.stat(candidate)
        except FileNotFoundError:
            continue
        if _is_link(info):
            return {"status": "symlink_rejected"}
        if not _is_executable(candidate, info, pathext):
            return {"status": "not_executable"}
        return {
            "status": "found_in_workspace",
            "path": str(scope.path / candidate),
        }
    raise FileNotFoundError(name)


def _sequence_probe(
    scope: Any, pattern: str, start: int, end: int | None
) -> dict[str, Any]:
    if (
        not _NUMBERED_FILENAME.fullmatch(pattern)
        or "\x00" in pattern
        or (_WINDOWS and ":" in pattern)
        or len(pattern) > 255
        or not isinstance(start, int)
        or isinstance(start, bool)
        or not isinstance(end, int)
        or isinstance(end, bool)
        or not 0 <= start <= end <= 1_000_000_000
        or end - start + 1 > _MAX_SEQUENCE_FILES
    ):
        return {
            "status": "invalid_request",
            "guidance": (
                "Supply a single filename with one %d or %0Nd placeholder "
                "(N=1..9) and an inclusive range of at most 10000 files."
            ),
        }
    missing: list[int] = []
    invalid: list[int] = []
    present = missing_count = invalid_count = 0
    for number in range(start, end + 1):
        try:
            info = scope.stat(pattern % number)
            if (
                _is_link(info)
                or not stat.S_ISREG(info.st_mode)
                or info.st_size == 0
            ):
                invalid_count += 1
                if len(invalid) < _SAMPLE_SIZE:
                    invalid.append(number)
            else:
                present += 1
        except FileNotFoundError:
            missing_count += 1
            if len(missing) < _SAMPLE_SIZE:
                missing.append(number)
        except OSError:
            invalid_count += 1
            if len(invalid) < _SAMPLE_SIZE:
                invalid.append(number)
    complete = missing_count == invalid_count == 0
    return {
        "status": "complete" if complete else "incomplete",
        "validation": "regular_nonempty_files_only",
        "filename_pattern": pattern,
        "start_number": start,
        "end_number": end,
        "expected_count": end - start + 1,
        "present_count": present,
        "missing_count": missing_count,
        "invalid_count": invalid_count,
        "missing_sample": missing,
        "invalid_sample": invalid,
        "next_action": (
            "reuse_existing_sequence"
            if complete
            else "review_missing_or_invalid_files"
        ),
    }


def inspect_toolchain(
    *,
    working_directory: Path,
    worker_environment: Mapping[str, str] | None,
    commands: list[str],
    directory: str | None = None,
    filename_pattern: str | None = None,
    start_number: int = 1,
    end_number: int | None = None,
) -> dict[str, Any]:
    """Inspect requested metadata without running or authorizing work."""
    root = Path(os.path.abspath(working_directory))
    report: dict[str, Any] = {
        "execution_authorized": False,
        "working_directory": str(root),
        "environment_source": "worker_environment",
        "login_shell_checked": False,
        "guidance": _GUIDANCE,
        "storage": {
            key: {
                "purpose": purpose,
                "status": "configured_uninspected"
                if worker_environment and worker_environment.get(key)
                else "not_supplied",
                "path": (
                    worker_environment.get(key) if worker_environment else None
                ),
            }
            for key, purpose in _STORAGE_PURPOSES.items()
        },
    }
    if len(commands) > _MAX_COMMANDS:
        report["commands"] = []
        report["command_error"] = (
            "Request at most 32 executable names or paths."
        )
    else:
        report["commands"] = [
            _command_probe(root, worker_environment, command)
            for command in commands
        ]
    try:
        with _scoped_directory(
            root, directory if directory is not None else "."
        ) as scope:
            report["directory"] = {
                "status": "ready",
                "path": str(scope.path),
                "write_test_performed": False,
            }
            if filename_pattern is not None:
                report["sequence"] = _sequence_probe(
                    scope, filename_pattern, start_number, end_number
                )
    except _ScopeError as error:
        report["directory"] = {"status": error.status}
        if filename_pattern is not None:
            report["sequence"] = {"status": "not_inspected"}
    return report
