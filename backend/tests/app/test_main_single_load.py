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
import sys
import textwrap
from pathlib import Path

import pytest


@pytest.mark.unit
def test_python_main_py_registers_each_startup_handler_once(tmp_path):
    """uvicorn's import of "main:api" must not run main.py a second time."""

    script = textwrap.dedent(
        """
        import runpy

        import uvicorn

        def serve(self, sockets=None):
            from app import api

            self.config.load()
            names = [
                f"{handler.__module__}.{handler.__name__}"
                for handler in api.router.on_startup + api.router.on_shutdown
            ]
            print("HANDLERS", *names)
            raise SystemExit(0)

        uvicorn.Server.run = serve
        runpy.run_path("main.py", run_name="__main__")
        """
    )
    env = {
        **os.environ,
        "HOME": str(tmp_path),
        "USERPROFILE": str(tmp_path),
    }
    env.pop("EIGENT_DEBUG", None)

    result = subprocess.run(
        [sys.executable, "-c", script],
        cwd=Path(__file__).resolve().parents[2],
        env=env,
        text=True,
        capture_output=True,
        timeout=180,
    )

    assert result.returncode == 0, result.stderr
    handlers = next(
        line.split()[1:]
        for line in result.stdout.splitlines()
        if line.startswith("HANDLERS")
    )
    assert handlers == [
        "__main__.startup_event",
        "__main__.shutdown_event_handler",
    ]
