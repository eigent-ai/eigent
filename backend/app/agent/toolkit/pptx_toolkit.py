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
import os
import subprocess
from pathlib import Path

from camel.toolkits import PPTXToolkit as BasePPTXToolkit

from app.agent.toolkit.abstract_toolkit import AbstractToolkit
from app.component.environment import env
from app.utils.json_utils import ensure_json_string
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
    relative_to_artifact_root,
    run_context_for_task,
)


@auto_listen_toolkit(BasePPTXToolkit)
class PPTXToolkit(BasePPTXToolkit, AbstractToolkit):
    agent_name: str = Agents.document_agent

    def __init__(
        self,
        api_task_id: str,
        working_directory: str | None = None,
        timeout: float | None = None,
    ) -> None:
        self.api_task_id = api_task_id
        if working_directory is None:
            working_directory = env(
                "file_save_path", os.path.expanduser("~/Downloads")
            )
        super().__init__(working_directory, timeout)

    def _get_project_root(self) -> Path:
        # backend/app/agent/toolkit/pptx_toolkit.py, so the repository root is
        # four levels up. Used only when `project_root` is unset.
        return Path(__file__).resolve().parents[4]

    @listen_toolkit(
        BasePPTXToolkit.create_presentation,
        lambda _, content, filename, template=None: (
            f"create presentation with content: {content}, filename: {filename}, template: {template}"
        ),
    )
    def create_presentation(
        self, content: str, filename: str, template: str | None = None
    ) -> str:
        if not filename.lower().endswith(".pptx"):
            filename += ".pptx"

        file_path = self._resolve_filepath(filename)

        project_root = Path(env("project_root", str(self._get_project_root())))
        script_path = project_root / "scripts" / "generate_pptx.js"

        try:
            try:
                content_str = ensure_json_string(content)
            except json.JSONDecodeError:
                return (
                    "Error: Content must be valid JSON string representing slides."
                )

            result = subprocess.run(
                ["node", str(script_path), str(file_path), content_str],
                capture_output=True,
                text=True,
                check=True,
            )
            res = result.stdout.strip()

            if "PowerPoint presentation successfully created" in res:
                run_context = run_context_for_task(self.api_task_id)
                relative_path = (
                    relative_to_artifact_root(run_context, file_path)
                    if run_context is not None
                    else None
                )
                task_lock = get_task_lock(self.api_task_id)
                # Capture ContextVar value before creating async task
                current_process_task_id = process_task.get("")

                # Use _safe_put_queue to handle both sync and async contexts
                _safe_put_queue(
                    task_lock,
                    ActionWriteFileData(
                        process_task_id=current_process_task_id,
                        data=str(file_path),
                        relative_path=relative_path,
                    ),
                )
            return res
        except subprocess.CalledProcessError as e:
            return f"Error creating presentation: {e.stderr}"
        except Exception as e:
            return f"Error creating presentation: {e}"
