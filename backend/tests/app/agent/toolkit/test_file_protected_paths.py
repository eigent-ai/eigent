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

import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from camel.toolkits import FileToolkit as BaseFileToolkit

from app.agent.toolkit import file_write_toolkit
from app.agent.toolkit.file_write_toolkit import FileToolkit
from app.run_runtime.tool_checkpoint import ToolInvocationNotDispatchedError
from app.utils.listen import toolkit_listen
from app.workspace_runtime.agent_adapter import ManagedAgentExecution


@pytest.fixture
def toolkit(tmp_path, monkeypatch):
    for module in (toolkit_listen, file_write_toolkit):
        monkeypatch.setattr(module, "get_task_lock", lambda _task_id: object())
        monkeypatch.setattr(module, "_safe_put_queue", lambda *_args: None)
    monkeypatch.setattr(
        file_write_toolkit, "run_context_for_task", lambda _task_id: None
    )
    (tmp_path / "notes.md").write_text("public match")
    (tmp_path / ".env").write_text("private match")
    (tmp_path / ".ssh").mkdir()
    (tmp_path / ".ssh" / "notes.md").write_text("private match")
    (tmp_path / "alias.md").symlink_to(tmp_path / ".env")
    return FileToolkit("test", working_directory=str(tmp_path))


def test_protected_reads_stop_before_file_conversion(toolkit, monkeypatch):
    from camel.loaders.markitdown import MarkItDownLoader

    def unexpected_read(*args, **kwargs):
        pytest.fail("conversion should not start")

    monkeypatch.setattr(MarkItDownLoader, "convert_files", unexpected_read)
    for paths in (".env", "alias.md", ["notes.md", ".ssh/notes.md"]):
        assert "protected" in toolkit.read_file(paths)


def test_directory_search_never_opens_protected_candidates(
    toolkit, tmp_path, monkeypatch
):
    opened = []
    read_text = Path.read_text

    def record_read(path, *args, **kwargs):
        opened.append(path)
        return read_text(path, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", record_read)

    result = json.loads(toolkit.search_files("MATCH", file_pattern="*"))
    assert result["files_searched"] == 1
    assert result["matches"] == [
        {"file": "notes.md", "line": 1, "content": "public match"}
    ]
    assert json.loads(toolkit.search_files("match"))["total_matches"] == 1
    assert toolkit.grep_files("match", ".", output_mode="count") == {
        "files_with_matches": 1,
        "matches": 1,
    }
    visible = tmp_path / "notes.md"
    assert toolkit.glob_files("**/*") == [str(visible)]
    assert "protected" in toolkit.glob_files("*", path=".ssh")
    assert "protected" in toolkit.grep_files("match", ".ssh")
    assert (
        "protected"
        in json.loads(toolkit.search_files("match", path=".ssh"))["error"]
    )
    assert opened == [visible] * 3


def test_search_skips_links_whose_names_look_like_variables(
    toolkit, tmp_path, monkeypatch
):
    home = tmp_path / "home"
    (home / ".ssh").mkdir(parents=True)
    (home / ".ssh/id_rsa").write_text("-----BEGIN OPENSSH PRIVATE KEY-----")
    monkeypatch.setenv("HOME", str(home))
    (tmp_path / "docs").mkdir()
    (tmp_path / "docs/notes$HOME.md").symlink_to(home / ".ssh/id_rsa")

    result = json.loads(toolkit.search_files("PRIVATE", file_pattern="*.md"))
    assert result["matches"] == []
    assert toolkit.grep_files("PRIVATE", ".", output_mode="count") == {
        "files_with_matches": 0,
        "matches": 0,
    }
    assert str(home / ".ssh/id_rsa") not in toolkit.glob_files("**/*.md")
    assert "protected" in toolkit.read_file("docs/notes$HOME.md")


def test_search_signatures_and_descriptions_match_camel(toolkit, tmp_path):
    def schemas(instance):
        return {
            tool.get_function_name(): tool.get_openai_tool_schema()
            for tool in instance.get_tools()
            if tool.get_function_name()
            in {"glob_files", "search_files", "grep_files"}
        }

    actual = schemas(toolkit)
    assert len(actual) == 3
    assert actual == schemas(BaseFileToolkit(working_directory=str(tmp_path)))


def test_protected_files_are_unchanged_by_mutations(toolkit, tmp_path):
    for name in (".env", "alias.md", ".ssh/notes.md"):
        with pytest.raises(
            ToolInvocationNotDispatchedError, match="protected"
        ):
            toolkit.write_to_file(filename=name, content="replacement")
        with pytest.raises(
            ToolInvocationNotDispatchedError, match="protected"
        ):
            toolkit.edit_file(name, "private", "replacement")
        with pytest.raises(
            ToolInvocationNotDispatchedError, match="protected"
        ):
            toolkit.notebook_edit_cell(name, "replacement")
    # CAMEL appends .md to a name without a suffix.
    with pytest.raises(ToolInvocationNotDispatchedError, match="protected"):
        toolkit.write_to_file(filename="alias", content="replacement")
    assert (tmp_path / ".env").read_text() == "private match"
    assert (tmp_path / ".ssh" / "notes.md").read_text() == "private match"
    assert not list(tmp_path.rglob("*.bak"))


@pytest.mark.asyncio
async def test_managed_files_check_the_private_workspace_before_dispatch(
    tmp_path, monkeypatch
):
    binding = SimpleNamespace(
        workspace=SimpleNamespace(local_root=tmp_path),
        run_id="run",
        attempt_id="attempt",
    )
    runtime = SimpleNamespace(
        binding=binding, read_file=AsyncMock(return_value=b"ok")
    )
    resources = SimpleNamespace(authorize_action=AsyncMock())
    execution = ManagedAgentExecution(runtime, resources, "project")
    assert await execution.read_file("notes.md") == "ok"
    runtime.read_file.reset_mock()
    for name in (".env", str(tmp_path / ".ssh" / "notes.md")):
        with pytest.raises(ValueError, match="protected"):
            await execution.read_file(name)
    runtime.read_file.assert_not_called()
    monkeypatch.setattr(
        "app.run_runtime.tool_checkpoint.get_current_tool_checkpoint",
        lambda: binding,
    )
    from app.tool_validation import ToolPreWriteValidationError

    with pytest.raises(ToolPreWriteValidationError):
        await execution.write_to_file(".env", "replacement")
