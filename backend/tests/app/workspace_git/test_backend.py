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

import os
import subprocess
from pathlib import Path

import pytest

from app.workspace_git import GitBackend, GitCommandError


@pytest.mark.parametrize(
    "filename",
    [
        "report.md",
        "my report.md",
        "报告.md",
        pytest.param(
            "tab\tname.md",
            marks=pytest.mark.skipif(
                os.name == "nt", reason="Windows forbids tabs in filenames"
            ),
        ),
        pytest.param(
            "line\nname.md",
            marks=pytest.mark.skipif(
                os.name == "nt", reason="Windows forbids newlines in filenames"
            ),
        ),
        pytest.param(
            "carriage\rname.md",
            marks=pytest.mark.skipif(
                os.name == "nt", reason="Windows forbids newlines in filenames"
            ),
        ),
        pytest.param(
            "crlf\r\nname.md",
            marks=pytest.mark.skipif(
                os.name == "nt", reason="Windows forbids newlines in filenames"
            ),
        ),
    ],
)
def test_path_status_preserves_filenames(tmp_path: Path, filename: str):
    backend = GitBackend()
    backend.init_repository(tmp_path)
    target = tmp_path / filename
    target.write_text("baseline\n", encoding="utf-8")

    assert backend.path_status(tmp_path, (target,)) == {filename: "??"}
    backend.commit_paths(tmp_path, (target,), message="baseline")
    assert backend.path_status(tmp_path, (target,)) == {}

    target.write_text("changed\n", encoding="utf-8")
    assert backend.path_status(tmp_path, (target,)) == {filename: " M"}
    assert backend.changed_paths(tmp_path, (target,)) == (filename,)


def test_path_status_consumes_rename_source_before_next_record(tmp_path: Path):
    backend = GitBackend()
    backend.init_repository(tmp_path)
    source = tmp_path / "old report.md"
    target = tmp_path / "new report.md"
    other = tmp_path / "z-other.md"
    source.write_text("renamed content\n", encoding="utf-8")
    other.write_text("baseline\n", encoding="utf-8")
    backend.commit_paths(tmp_path, (source, other), message="baseline")
    backend.run_advanced_argv(tmp_path, ("mv", "--", source.name, target.name))
    other.write_text("changed\n", encoding="utf-8")

    assert backend.path_status(tmp_path, (source, target, other)) == {
        "new report.md": "R ",
        "z-other.md": " M",
    }


def test_path_status_decodes_utf8_independently_of_locale(
    tmp_path: Path, monkeypatch
):
    backend = GitBackend()
    backend.init_repository(tmp_path)
    target = tmp_path / "报告.md"
    target.write_text("content\n", encoding="utf-8")
    # Model Python 3.11's default subprocess decoding on Windows, while
    # keeping the real Git command and its raw UTF-8 filename output.
    monkeypatch.setattr(subprocess, "_text_encoding", lambda: "cp1252")

    assert backend.path_status(tmp_path, (target,)) == {"报告.md": "??"}


def _committed_repository(backend: GitBackend, root: Path) -> str:
    backend.init_repository(root)
    target = root / "a.txt"
    target.write_text("a\n", encoding="utf-8")
    return backend.commit_paths(root, (target,), message="a")


def test_repository_gone_only_when_the_folder_lost_its_own_git(
    tmp_path: Path,
):
    backend = GitBackend()
    main = tmp_path / "main"
    _committed_repository(backend, main)
    worktree = tmp_path / "worktree"
    subprocess.run(
        (
            "git",
            "-C",
            str(main),
            "worktree",
            "add",
            "-q",
            "--detach",
            str(worktree),
        ),
        check=True,
        capture_output=True,
    )
    empty = tmp_path / "empty"
    empty.mkdir()

    assert not backend.repository_gone(main)
    assert not backend.repository_gone(worktree)
    assert backend.repository_gone(tmp_path / "missing")
    assert backend.repository_gone(empty)

    # A worktree's .git file names a directory inside the main repository,
    # which is gone once the main repository moves.
    main.rename(tmp_path / "main-moved")
    assert backend.repository_gone(worktree)


def test_has_commit_tells_a_missing_commit_from_an_unreadable_repository(
    tmp_path: Path,
):
    backend = GitBackend()
    repository = tmp_path / "repository"
    head = _committed_repository(backend, repository)
    missing = "1234567890abcdef1234567890abcdef12345678"

    assert backend.has_commit(repository, head)
    assert not backend.has_commit(repository, missing)
    # Git does not look above the folder it is given.
    inner = repository / "inner"
    inner.mkdir()
    with pytest.raises(GitCommandError):
        backend.has_commit(inner, head)

    with (repository / ".git" / "config").open("a", encoding="utf-8") as fh:
        fh.write("[bad config\n")
    with pytest.raises(GitCommandError):
        backend.has_commit(repository, missing)


def test_own_repository_ref_write_never_reaches_a_parent(tmp_path: Path):
    backend = GitBackend()
    outer = tmp_path / "outer"
    head = _committed_repository(backend, outer)
    inner = outer / "inner"
    inner.mkdir()
    ref = "refs/eigent/tasks/" + "a" * 32 + "/completed"

    with pytest.raises(GitCommandError):
        backend.update_eigent_ref(inner, ref, head, own_repository_only=True)
    assert backend.ref_oid(outer, ref) is None


class _WindowsTerminatePopen(subprocess.Popen):
    """Popen whose terminate() ends Git the way Windows does: exit code 1."""

    terminated = 0

    def terminate(self) -> None:
        type(self).terminated += 1
        if self.poll() is not None:
            return
        self.kill()
        self.wait()
        self.returncode = 1


def _committed_blob(
    backend: GitBackend, root: Path, name: str, content: bytes
) -> str:
    backend.init_repository(root)
    target = root / name
    target.write_bytes(content)
    commit = backend.commit_paths(root, (target,), message=name)
    oid = backend.blob_oid_at_path(root, commit, name)
    assert oid is not None
    return oid


def test_read_blob_range_reads_a_whole_blob_without_stopping_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    # HQ-271: Task review read whole files and stopped Git while it was
    # exiting; on Windows that stop gave exit code 1 and the read failed.
    backend = GitBackend()
    content = b"approval test ok\r\n"
    oid = _committed_blob(backend, tmp_path, "notes.txt", content)
    monkeypatch.setattr(_WindowsTerminatePopen, "terminated", 0)
    monkeypatch.setattr(subprocess, "Popen", _WindowsTerminatePopen)

    for _ in range(20):
        assert (
            backend.read_blob_range(
                tmp_path, oid, start_offset=0, max_bytes=len(content)
            )
            == content
        )
    assert _WindowsTerminatePopen.terminated == 0


def test_read_blob_range_stops_git_after_a_partial_range(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    backend = GitBackend()
    content = bytes(range(256)) * 16_384  # 4 MiB, more than a pipe holds
    oid = _committed_blob(backend, tmp_path, "data.bin", content)
    monkeypatch.setattr(_WindowsTerminatePopen, "terminated", 0)
    monkeypatch.setattr(subprocess, "Popen", _WindowsTerminatePopen)

    assert (
        backend.read_blob_range(
            tmp_path, oid, start_offset=1_000, max_bytes=300
        )
        == content[1_000:1_300]
    )
    assert _WindowsTerminatePopen.terminated == 1


def test_read_blob_range_bounds(tmp_path: Path):
    backend = GitBackend()
    content = b"0123456789"
    oid = _committed_blob(backend, tmp_path, "digits.txt", content)

    def read(start: int, size: int) -> bytes:
        return backend.read_blob_range(
            tmp_path, oid, start_offset=start, max_bytes=size
        )

    assert read(0, 100) == content
    assert read(3, 4) == b"3456"
    assert read(7, 100) == b"789"
    assert read(10, 5) == b""
    assert read(50, 5) == b""


@pytest.mark.parametrize("start_offset", [0, 5])
def test_read_blob_range_reports_a_missing_object(
    tmp_path: Path, start_offset: int
):
    backend = GitBackend()
    _committed_repository(backend, tmp_path)
    missing = "1234567890abcdef1234567890abcdef12345678"

    with pytest.raises(GitCommandError) as caught:
        backend.read_blob_range(
            tmp_path, missing, start_offset=start_offset, max_bytes=10
        )
    assert caught.value.returncode not in {0, 1}
