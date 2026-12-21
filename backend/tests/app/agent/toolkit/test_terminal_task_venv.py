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

"""Task venvs layer on terminal_base instead of copying it per Agent."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import threading
import venv
from pathlib import Path

import pytest

from app.agent.toolkit import terminal_toolkit
from app.agent.toolkit.terminal_toolkit import (
    _BASE_PACKAGES_PTH,
    TerminalToolkit,
)

pytestmark = pytest.mark.unit

# The deepest file in numpy 2.x; copying it under a Task's runtime folder
# passed MAX_PATH on Windows.
_DEEP_PACKAGE_FILE = (
    "numpy/f2py/tests/src/modules/gh26920/two_mods_with_one_public_routine.f90"
)


def _fake_base(root: Path, *, windows: bool, home: Path | None = None) -> Path:
    """A terminal_base layout with a deep package tree and a python home."""
    home = home or root / "python-home"
    home.mkdir(parents=True, exist_ok=True)
    (home / "python3").write_text("fixture interpreter")
    if windows:
        site_packages = root / "Lib" / "site-packages"
        scripts = root / "Scripts"
        scripts.mkdir(parents=True)
        (scripts / "python.exe").write_text("fixture launcher")
        (scripts / "activate.bat").write_text(f'set "VIRTUAL_ENV={root}"\n')
    else:
        site_packages = root / "lib" / "python3.10" / "site-packages"
        (root / "bin").mkdir(parents=True)
        (root / "bin" / "python").write_text("fixture interpreter")
        (root / "bin" / "activate").write_text(f"VIRTUAL_ENV='{root}'\n")
    deep = site_packages / _DEEP_PACKAGE_FILE
    deep.parent.mkdir(parents=True)
    deep.write_text("subroutine shared\n")
    for index in range(50):
        (site_packages / f"module_{index}.py").write_text("installed")
    (root / "pyvenv.cfg").write_text(
        f"home = {home}\ninclude-system-site-packages = false\n"
        "version_info = 3.10\n"
    )
    return site_packages


def _files(root: Path) -> set[str]:
    return {
        path.relative_to(root).as_posix()
        for path in root.rglob("*")
        if path.is_file() or path.is_symlink()
    }


@pytest.mark.parametrize(
    "system,site_packages",
    [
        ("Darwin", "lib/python3.10/site-packages"),
        ("Windows", "Lib/site-packages"),
    ],
)
def test_task_venv_reads_shared_packages_without_copying_them(
    tmp_path, monkeypatch, system, site_packages
):
    base = tmp_path / "terminal_base"
    target = tmp_path / "task" / ".venv"
    target.mkdir(parents=True)
    base_site_packages = _fake_base(base, windows=system == "Windows")
    monkeypatch.setattr(terminal_toolkit.platform, "system", lambda: system)

    toolkit = TerminalToolkit.__new__(TerminalToolkit)
    toolkit._create_layered_venv(str(base), str(target))

    task_site_packages = target / site_packages
    # A real, writable directory of its own, never a link into the base.
    assert task_site_packages.is_dir()
    assert not task_site_packages.is_symlink()
    files = _files(target)
    assert not any(_DEEP_PACKAGE_FILE in name for name in files)
    assert not any("module_" in name for name in files)
    assert len(files) <= 6
    link = (task_site_packages / _BASE_PACKAGES_PTH).read_text()
    assert link.isascii()
    assert f"site.addsitedir({str(base_site_packages)!r})" in link

    # Task installs land in the Task venv and leave the shared base alone.
    (task_site_packages / "module_0.py").write_text("task-installed")
    assert (base_site_packages / "module_0.py").read_text() == "installed"


def _real_base_venv(base: Path) -> None:
    """Create a real venv whose home interpreter is the one Tasks will run.

    A Task venv runs ``python3`` from the base's ``home``; on some hosts that
    is a different Python than the one running the tests.
    """
    venv.EnvBuilder(symlinks=True, with_pip=False).create(base)
    config = (base / "pyvenv.cfg").read_text()
    home = next(
        line.split("=", 1)[1].strip()
        for line in config.splitlines()
        if line.startswith("home = ")
    )
    interpreter = Path(home) / "python3"
    if not interpreter.exists():
        pytest.skip("base Python home has no python3")
    shutil.rmtree(base)
    subprocess.run(
        [str(interpreter), "-m", "venv", "--without-pip", str(base)],
        check=True,
        timeout=120,
    )


@pytest.mark.skipif(
    os.name == "nt", reason="creates a POSIX venv with interpreter symlinks"
)
def test_task_venv_imports_shared_packages_and_prefers_its_own(tmp_path):
    # A non-ASCII folder, as in a Windows user folder named in Chinese.
    base = tmp_path / "用户 home" / "terminal_base"
    _real_base_venv(base)
    (base_site_packages,) = base.glob("lib/python*/site-packages")
    probe = base_site_packages / "eigent_probe"
    probe.mkdir()
    (probe / "__init__.py").write_text('WHERE = "base"\n')
    target = tmp_path / "task" / ".venv"
    target.mkdir(parents=True)

    toolkit = TerminalToolkit.__new__(TerminalToolkit)
    toolkit._create_layered_venv(str(base), str(target))

    def run_probe() -> list[str]:
        clean_env = {
            key: value
            for key, value in os.environ.items()
            if key not in {"PYTHONPATH", "PYTHONHOME", "VIRTUAL_ENV"}
        }
        completed = subprocess.run(
            [
                str(target / "bin" / "python"),
                "-c",
                "import json, sys, eigent_probe; "
                "print(json.dumps([eigent_probe.WHERE, sys.prefix]))",
            ],
            capture_output=True,
            text=True,
            env=clean_env,
            check=True,
            timeout=60,
        )
        return json.loads(completed.stdout)

    assert run_probe() == ["base", str(target)]

    # A package the Task installs shadows the shared copy.
    (task_site_packages,) = target.glob("lib/python*/site-packages")
    (task_site_packages / "eigent_probe").mkdir()
    (task_site_packages / "eigent_probe" / "__init__.py").write_text(
        'WHERE = "task"\n'
    )
    assert run_probe() == ["task", str(target)]
    assert (probe / "__init__.py").read_text() == 'WHERE = "base"\n'


def _toolkit_for(agent_dir: Path) -> TerminalToolkit:
    toolkit = TerminalToolkit.__new__(TerminalToolkit)
    toolkit.api_task_id = "task-venv-test"
    toolkit._agent_venv_dir = str(agent_dir)
    return toolkit


@pytest.mark.skipif(os.name == "nt", reason="POSIX venv layout")
def test_retained_task_venv_is_relinked_to_the_current_base(
    tmp_path, monkeypatch
):
    old_base = tmp_path / "terminal_base-1.0.11"
    new_base = tmp_path / "terminal_base-1.0.12"
    # Both releases use the same prebuilt Python.
    home = tmp_path / "python-home"
    _fake_base(old_base, windows=False, home=home)
    new_site_packages = _fake_base(new_base, windows=False, home=home)
    agent_dir = tmp_path / "agent"
    toolkit = _toolkit_for(agent_dir)
    monkeypatch.setattr(
        terminal_toolkit, "get_terminal_base_venv_path", lambda: str(old_base)
    )
    TerminalToolkit._setup_cloned_environment(toolkit)
    assert toolkit._cloned_env_ready

    # An app update replaces terminal_base-{version}; a Resume reuses the venv.
    monkeypatch.setattr(
        terminal_toolkit, "get_terminal_base_venv_path", lambda: str(new_base)
    )
    TerminalToolkit._setup_cloned_environment(toolkit)

    link = (
        agent_dir
        / ".venv"
        / "lib"
        / "python3.10"
        / "site-packages"
        / _BASE_PACKAGES_PTH
    )
    assert f"site.addsitedir({str(new_site_packages)!r})" in link.read_text()
    assert toolkit._cloned_env_ready


@pytest.mark.skipif(os.name == "nt", reason="POSIX venv layout")
@pytest.mark.parametrize("old_python_removed", [False, True])
def test_retained_task_venv_is_rebuilt_when_the_base_python_changes(
    tmp_path, monkeypatch, old_python_removed
):
    old_base = tmp_path / "terminal_base-1.0.11"
    new_base = tmp_path / "terminal_base-1.0.12"
    _fake_base(old_base, windows=False, home=tmp_path / "cpython-3.10.18")
    _fake_base(new_base, windows=False, home=tmp_path / "cpython-3.10.19")
    agent_dir = tmp_path / "agent"
    toolkit = _toolkit_for(agent_dir)
    monkeypatch.setattr(
        terminal_toolkit, "get_terminal_base_venv_path", lambda: str(old_base)
    )
    TerminalToolkit._setup_cloned_environment(toolkit)
    task_site_packages = agent_dir / ".venv" / "lib" / "python3.10"
    (task_site_packages / "site-packages" / "built_for_old.py").write_text(
        "task-installed"
    )

    # An update ships a new Python. The kept venv still named the old one,
    # so its interpreter failed or ran against packages built for another.
    if old_python_removed:
        # The update also removed the old Python: the link now dangles.
        shutil.rmtree(tmp_path / "cpython-3.10.18")
    monkeypatch.setattr(
        terminal_toolkit, "get_terminal_base_venv_path", lambda: str(new_base)
    )
    TerminalToolkit._setup_cloned_environment(toolkit)

    venv_dir = agent_dir / ".venv"
    assert toolkit._cloned_env_ready
    assert (venv_dir / "pyvenv.cfg").read_text() == (
        new_base / "pyvenv.cfg"
    ).read_text()
    assert os.readlink(venv_dir / "bin" / "python") == str(
        tmp_path / "cpython-3.10.19" / "python3"
    )
    assert not (
        task_site_packages / "site-packages" / "built_for_old.py"
    ).exists()


@pytest.mark.skipif(os.name == "nt", reason="POSIX venv layout")
def test_two_threads_setting_up_one_venv_keep_it(tmp_path, monkeypatch):
    # Toolkits are built in worker threads. Two Sessions without a Run share
    # ~/.eigent/terminal/<agent>, and the slower setup used to delete the
    # venv the faster one had just made.
    base = tmp_path / "terminal_base"
    _fake_base(base, windows=False)
    agent_dir = tmp_path / "agent"
    monkeypatch.setattr(
        terminal_toolkit, "get_terminal_base_venv_path", lambda: str(base)
    )
    create = TerminalToolkit._create_layered_venv
    entered = threading.Barrier(2, timeout=0.5)

    def slow_create(self, source, target):
        try:
            entered.wait()
        except threading.BrokenBarrierError:
            pass
        create(self, source, target)

    monkeypatch.setattr(TerminalToolkit, "_create_layered_venv", slow_create)
    toolkits = [_toolkit_for(agent_dir), _toolkit_for(agent_dir)]
    threads = [
        threading.Thread(
            target=TerminalToolkit._setup_cloned_environment, args=(item,)
        )
        for item in toolkits
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=10)

    assert all(item._cloned_env_ready for item in toolkits)
    assert (agent_dir / ".venv" / "bin" / "python").exists()
    assert (agent_dir / ".venv" / "pyvenv.cfg").exists()


@pytest.mark.skipif(os.name == "nt", reason="POSIX venv layout")
def test_full_copy_from_an_older_version_is_left_alone(tmp_path, monkeypatch):
    base = tmp_path / "terminal_base"
    _fake_base(base, windows=False)
    agent_dir = tmp_path / "agent"
    old_copy = agent_dir / ".venv"
    (old_copy / "bin").mkdir(parents=True)
    (old_copy / "bin" / "python").write_text("fixture interpreter")
    old_site_packages = old_copy / "lib" / "python3.10" / "site-packages"
    old_site_packages.mkdir(parents=True)
    (old_site_packages / "module_0.py").write_text("copied")
    monkeypatch.setattr(
        terminal_toolkit, "get_terminal_base_venv_path", lambda: str(base)
    )
    toolkit = _toolkit_for(agent_dir)

    TerminalToolkit._setup_cloned_environment(toolkit)

    assert toolkit._cloned_env_ready
    assert sorted(p.name for p in old_site_packages.iterdir()) == [
        "module_0.py"
    ]


@pytest.mark.skipif(os.name == "nt", reason="POSIX venv layout")
def test_base_without_site_packages_falls_back_without_a_partial_venv(
    tmp_path, monkeypatch
):
    base = tmp_path / "terminal_base"
    (base / "bin").mkdir(parents=True)
    (base / "bin" / "python").write_text("fixture interpreter")
    (base / "pyvenv.cfg").write_text(f"home = {tmp_path}\n")
    agent_dir = tmp_path / "agent"
    monkeypatch.setattr(
        terminal_toolkit, "get_terminal_base_venv_path", lambda: str(base)
    )
    toolkit = _toolkit_for(agent_dir)

    TerminalToolkit._setup_cloned_environment(toolkit)

    assert not toolkit._cloned_env_ready
    assert toolkit._preflight_venv_selection is None
    assert not (agent_dir / ".venv").exists()
