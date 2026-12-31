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
import logging
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from camel.toolkits import FileToolkit as BaseFileToolkit

from app.agent.toolkit.abstract_toolkit import AbstractToolkit
from app.component.environment import env
from app.file_access.path_resolver import get_path_resolver
from app.permission_policy.protected import is_protected_path
from app.run_context import RunContext
from app.run_runtime.tool_checkpoint import (
    ToolInvocationNotDispatchedError,
    get_current_tool_checkpoint,
)
from app.service.task import (
    ActionWriteFileData,
    Agents,
    get_task_lock,
    process_task,
)
from app.utils.listen.toolkit_listen import (
    _safe_put_queue,
    auto_listen_toolkit,
    listen_toolkit,
)
from app.utils.space_overlay_client import (
    path_write_lock,
    post_overlay_write,
    relative_to_artifact_root,
    relative_to_workdir,
    run_context_for_task,
    sha256_of_file,
    should_record_overlay,
)
from app.workspace_git import (
    get_default_workspace_mutation_service,
    workspace_block_hint,
)

logger = logging.getLogger("file_write_toolkit")


@dataclass(frozen=True)
class OverlayWriteContext:
    run_context: RunContext
    rel_path: str
    target_path: Path


@dataclass(frozen=True)
class PendingOverlayWrite:
    run_context: RunContext
    rel_path: str
    target_path: Path
    base_hash: str | None
    status: Literal["added", "modified"]
    file_hash: str | None
    size: int
    mode: int


def _describe_file_write(
    *_args,
    filename: str | None = None,
    encoding: str | None = None,
    use_latex: bool = False,
    **_kwargs,
) -> str:
    return (
        f"write content to file: {filename} with encoding: {encoding} "
        f"and use_latex: {use_latex}"
    )


@auto_listen_toolkit(BaseFileToolkit)
class FileToolkit(BaseFileToolkit, AbstractToolkit):
    agent_name: str = Agents.document_agent

    def __init__(
        self,
        api_task_id: str,
        working_directory: str | None = None,
        timeout: float | None = None,
        default_encoding: str = "utf-8",
        backup_enabled: bool = True,
    ) -> None:
        if working_directory is None:
            working_directory = env(
                "file_save_path", str(get_path_resolver().downloads_root())
            )
        super().__init__(
            working_directory, timeout, default_encoding, backup_enabled
        )
        self.api_task_id = api_task_id

    def _check_path(self, path: str | Path) -> None:
        if is_protected_path(path, self.working_directory):
            raise ToolInvocationNotDispatchedError(
                "Access to protected files is denied."
            )

    def _resolve_existing_filepath(self, file_path: str) -> Path:
        # CAMEL uses this for single and batch reads, edits and notebooks.
        self._check_path(file_path)
        resolved = super()._resolve_existing_filepath(file_path)
        self._check_path(resolved)
        return resolved

    def _resolve_filepath(self, file_path: str) -> Path:
        self._check_path(file_path)
        resolved = super()._resolve_filepath(file_path)
        # CAMEL sanitizes the name and adds .md to extensionless targets.
        self._check_path(resolved)
        if not resolved.suffix:
            self._check_path(resolved.with_suffix(".md"))
        return resolved

    def _resolve_search_path(self, path: str | None = None) -> Path:
        self._check_path(path or self.working_directory)
        root = super()._resolve_search_path(path)
        self._check_path(root)
        return root

    def _iter_grep_candidate_files(
        self, root: Path, glob_pattern: str, file_type: str | None
    ) -> list[Path]:
        suffix = f".{file_type.lstrip('.')}".lower() if file_type else None
        return sorted(
            item
            for item in root.rglob(glob_pattern)
            if (not suffix or item.suffix.lower() == suffix)
            and not is_protected_path(item, self.working_directory)
            and item.is_file()
        )

    def glob_files(
        self, pattern: str, path: str | None = None
    ) -> list[str] | str:
        try:
            root = self._resolve_search_path(path)
            if not root.exists():
                return self._tool_error(f"Search path does not exist: {root}")
            matches = [
                item
                for item in root.glob(pattern)
                if not is_protected_path(item, self.working_directory)
                and item.is_file()
            ]
            matches.sort(
                key=lambda item: (item.stat().st_mtime, str(item)),
                reverse=True,
            )
            return [str(item.resolve()) for item in matches]
        except (OSError, ValueError, RuntimeError) as exc:
            return self._tool_error(f"Glob search failed: {exc}")

    def search_files(
        self,
        pattern: str,
        file_types: list[str] | None = None,
        file_pattern: str | None = None,
        path: str | None = None,
    ) -> str:
        # CAMEL's substring search reads every rglob result directly. Keep
        # its JSON shape but exclude protected candidates before opening.
        try:
            root = self._resolve_search_path(path)
            if not root.is_dir():
                return json.dumps({"error": f"Invalid search path: {root}"})
            if file_pattern:
                patterns = [file_pattern]
            else:
                extensions = ["md"] if file_types is None else file_types
                types = sorted(
                    {kind.lstrip(".") for kind in extensions} - {""}
                )
                patterns = [f"*.{kind}" for kind in types]
            matches = []
            searched = 0
            needle = pattern.lower()
            for glob in patterns:
                for item in self._iter_grep_candidate_files(root, glob, None):
                    searched += 1
                    try:
                        lines = item.read_text(
                            encoding=self.default_encoding
                        ).splitlines()
                    except (OSError, UnicodeError):
                        continue
                    for number, line in enumerate(lines, start=1):
                        if needle in line.lower():
                            matches.append(
                                {
                                    "file": str(item.relative_to(root)),
                                    "line": number,
                                    "content": line.strip(),
                                }
                            )
            result = {
                "pattern": pattern,
                "searched_path": str(root),
                "matches": matches,
                "total_matches": len(matches),
                "files_searched": searched,
            }
            if file_pattern:
                result["file_pattern"] = file_pattern
            else:
                result["file_types"] = types or ["md"]
            return json.dumps(result, indent=2)
        except (OSError, ValueError, RuntimeError) as exc:
            return json.dumps({"error": f"Error during file search: {exc}"})

    def _prepare_file_write(
        self,
        mutation_service,
        *,
        run_context: RunContext,
        filename: str,
        operation_request_id: str,
        actor_id: str,
        trigger: str,
    ):
        """Prepare Git state before the file operation can touch its target."""

        try:
            return mutation_service.prepare_file_write(
                context=run_context,
                filename=filename,
                operation_request_id=operation_request_id,
                actor_id=actor_id,
                trigger=trigger,
            )
        except Exception as error:
            # Workspace snapshot/admission happens before CAMEL invokes the
            # underlying file operation. Preserve that boundary so an overlay
            # conflict is a known, model-visible failure rather than an
            # ambiguous external side effect that poisons the whole Run.
            error_code = getattr(error, "code", None)
            detail = f"{error_code}: {error}" if error_code else str(error)
            raise ToolInvocationNotDispatchedError(
                "File mutation was not started because its Workspace could "
                f"not be prepared: {detail}.{workspace_block_hint(error)}"
            ) from error

    def _settle_prepared_write(
        self,
        mutation_service,
        prepared_write,
        *,
        operation_request_id: str,
        trigger: str,
    ) -> None:
        """Give every prepared write exactly one completion.

        Completion records a no-op when the file still matches its preimage
        (for example an edit whose ``old_content`` was not found) and
        checkpoints whatever the tool did write. A prepared operation left
        behind would fence every later writer on the checkout, so a failed
        completion is quarantined for the user to review instead.
        """
        try:
            mutation_service.complete_file_write(
                prepared_write,
                operation_request_id=operation_request_id,
                actor_id=self.agent_name,
                trigger=trigger,
            )
        except Exception:
            try:
                mutation_service.mark_file_write_needs_attention(
                    prepared_write
                )
            except Exception:
                logger.exception(
                    "Failed to quarantine an unsettled workspace write",
                    extra={"operation_request_id": operation_request_id},
                )
            raise

    def _overlay_write_context(
        self, filename: str
    ) -> OverlayWriteContext | None:
        context = run_context_for_task(self.api_task_id)
        if context is None:
            return None
        resolved = relative_to_workdir(context, filename)
        if resolved is None:
            return None
        rel_path, target_path = resolved
        self._check_path(target_path)
        if not should_record_overlay(context, target_path):
            return None
        return OverlayWriteContext(context, rel_path, target_path)

    @listen_toolkit(inputs=_describe_file_write)
    def write_to_file(
        self,
        title: str | None = None,
        *,
        content: str | list[list[str]],
        filename: str,
        encoding: str | None = None,
        use_latex: bool = False,
    ) -> str:
        r"""Write the given content to a file.

        If the file exists, it will be overwritten. Supports multiple formats:
        Markdown (.md, .markdown, default), Plaintext (.txt), CSV (.csv),
        DOC/DOCX (.doc, .docx), PDF (.pdf), JSON (.json), YAML (.yml, .yaml),
        and HTML (.html, .htm).

        Args:
            title (Optional[str]): The title of the document. When omitted,
                the file name without its extension is used.
                (default: :obj:`None`)
            content (Union[str, List[List[str]]]): The content to write to the
                file. Content format varies by file type:
                - Text formats (txt, md, html, yaml): string
                - CSV: string or list of lists
                - JSON: string or serializable object
            filename (str): The name or path of the file. If a relative path is
                supplied, it is resolved to self.working_directory.
            encoding (Optional[str]): The character encoding to use. (default:
                :obj: `None`)
            use_latex (bool): Whether to use LaTeX for math rendering.
                (default: :obj:`False`)

        Returns:
            str: A message indicating success or error details.
        """
        self._check_path(filename)
        if title is None:
            # Models often fill only the status-message title; the document
            # title is cosmetic, so its absence must not fail the write.
            title = Path(filename).stem or filename
        run_context = run_context_for_task(self.api_task_id)
        prepared_write = None
        relative_path = None
        operation_request_id = None
        mutation_service = None
        if run_context is not None:
            checkpoint = get_current_tool_checkpoint()
            operation_request_id = (
                checkpoint.tool_call_id
                if checkpoint is not None
                else f"local-file-write:{uuid.uuid4().hex}"
            )
            mutation_service = get_default_workspace_mutation_service()
            prepared_write = self._prepare_file_write(
                mutation_service,
                run_context=run_context,
                filename=filename,
                operation_request_id=operation_request_id,
                actor_id=self.agent_name,
                trigger="filesystem.write",
            )
        if prepared_write is not None:
            assert operation_request_id is not None
            assert mutation_service is not None
            try:
                res = super().write_to_file(
                    title,
                    content,
                    str(prepared_write.target_path),
                    encoding,
                    use_latex,
                )
            finally:
                self._settle_prepared_write(
                    mutation_service,
                    prepared_write,
                    operation_request_id=operation_request_id,
                    trigger="filesystem.write",
                )
            if "Content successfully written to file: " in res:
                res = (
                    "Content successfully written to file: "
                    f"{prepared_write.relative_path}"
                )
                relative_path = prepared_write.relative_path
        else:
            res = self._write_legacy_or_cloud_overlay(
                title=title,
                content=content,
                filename=filename,
                encoding=encoding,
                use_latex=use_latex,
            )
        if "Content successfully written to file: " in res:
            written_path = res.replace(
                "Content successfully written to file: ", ""
            )
            if relative_path is None and run_context is not None:
                relative_path = relative_to_artifact_root(
                    run_context, written_path
                )
            task_lock = get_task_lock(self.api_task_id)
            # Capture ContextVar value before creating async task
            current_process_task_id = process_task.get("")

            # Use _safe_put_queue to handle both sync and async contexts
            _safe_put_queue(
                task_lock,
                ActionWriteFileData(
                    process_task_id=current_process_task_id,
                    data=written_path,
                    relative_path=relative_path,
                ),
            )
        return res

    def edit_file(
        self,
        file_path: str,
        old_content: str,
        new_content: str,
    ) -> str:
        """Edit one file inside the Run-owned Agent worktree.

        CAMEL's base implementation resolves relative paths against the
        toolkit working directory.  That directory is the visible Space for
        compatibility sessions, so calling it directly would let follow-up
        edits bypass the Run commit. Route the edit through the same durable
        exact-path mutation used by ``write_to_file`` instead.
        """

        self._check_path(file_path)
        run_context = run_context_for_task(self.api_task_id)
        prepared_write = None
        relative_path = None
        operation_request_id = None
        mutation_service = None
        if run_context is not None:
            checkpoint = get_current_tool_checkpoint()
            operation_request_id = (
                checkpoint.tool_call_id
                if checkpoint is not None
                else f"local-file-edit:{uuid.uuid4().hex}"
            )
            mutation_service = get_default_workspace_mutation_service()
            prepared_write = self._prepare_file_write(
                mutation_service,
                run_context=run_context,
                filename=file_path,
                operation_request_id=operation_request_id,
                actor_id=self.agent_name,
                trigger="filesystem.edit",
            )
        if prepared_write is not None:
            assert operation_request_id is not None
            assert mutation_service is not None
            try:
                res = super().edit_file(
                    str(prepared_write.target_path),
                    old_content,
                    new_content,
                )
            finally:
                self._settle_prepared_write(
                    mutation_service,
                    prepared_write,
                    operation_request_id=operation_request_id,
                    trigger="filesystem.edit",
                )
            if res.startswith("Successfully edited "):
                relative_path = prepared_write.relative_path
                res = f"Successfully edited {relative_path}"
        else:
            res = super().edit_file(file_path, old_content, new_content)

        if res.startswith("Successfully edited "):
            edited_path = res.removeprefix("Successfully edited ")
            if relative_path is None and run_context is not None:
                relative_path = relative_to_artifact_root(
                    run_context, edited_path
                )
            task_lock = get_task_lock(self.api_task_id)
            current_process_task_id = process_task.get("")
            _safe_put_queue(
                task_lock,
                ActionWriteFileData(
                    process_task_id=current_process_task_id,
                    data=edited_path,
                    relative_path=relative_path,
                ),
            )
        return res

    def _write_legacy_or_cloud_overlay(
        self,
        *,
        title: str,
        content: str | list[list[str]],
        filename: str,
        encoding: str | None,
        use_latex: bool,
    ) -> str:
        overlay_context = self._overlay_write_context(filename)
        if overlay_context is None:
            res = super().write_to_file(
                title, content, filename, encoding, use_latex
            )
        else:
            pending_overlay_write: PendingOverlayWrite | None = None
            with path_write_lock(
                overlay_context.run_context.space_id,
                overlay_context.run_context.project_id,
                overlay_context.run_context.run_id,
                overlay_context.rel_path,
            ):
                existed = overlay_context.target_path.exists()
                base_hash = sha256_of_file(overlay_context.target_path)
                res = super().write_to_file(
                    title, content, filename, encoding, use_latex
                )
                if "Content successfully written to file: " in res:
                    written_path = Path(
                        res.replace(
                            "Content successfully written to file: ", ""
                        )
                    )
                    if not written_path.is_absolute():
                        written_path = (
                            Path(self.working_directory) / written_path
                        )
                    written_hash = sha256_of_file(written_path)
                    written_stat = written_path.stat()
                    pending_overlay_write = PendingOverlayWrite(
                        run_context=overlay_context.run_context,
                        rel_path=overlay_context.rel_path,
                        target_path=written_path,
                        base_hash=base_hash,
                        status="modified" if existed else "added",
                        file_hash=written_hash,
                        size=written_stat.st_size,
                        mode=written_stat.st_mode,
                    )
            if pending_overlay_write is not None:
                post_overlay_write(
                    pending_overlay_write.run_context,
                    pending_overlay_write.rel_path,
                    pending_overlay_write.target_path,
                    base_hash=pending_overlay_write.base_hash,
                    status=pending_overlay_write.status,
                    file_hash=pending_overlay_write.file_hash,
                    size=pending_overlay_write.size,
                    mode=pending_overlay_write.mode,
                )
        return res
