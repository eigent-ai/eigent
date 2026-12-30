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
import shlex
import shutil
import subprocess
import sys
import threading
import time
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


# Where the release build made terminal_base. The folder does not exist on a
# user's machine, but the shipped activation scripts still name it.
_BUILD_VENV = "/home/runner/work/eigent/resources/prebuilt/terminal_venv"
_WINDOWS_BUILD_VENV = r"D:\a\eigent\resources\prebuilt\terminal_venv"

# The lines of uv's activation scripts that name the venv or use that name.
_UV_ACTIVATE = f"""\
deactivate () {{
    unset VIRTUAL_ENV
}}
VIRTUAL_ENV='{_BUILD_VENV}'
if [ "$OSTYPE" = "msys" ] ; then
    VIRTUAL_ENV=$(cygpath -u "$VIRTUAL_ENV")
fi
export VIRTUAL_ENV
PATH="$VIRTUAL_ENV/bin:$PATH"
export PATH
"""
_UV_ACTIVATE_CSH = f"""\
setenv VIRTUAL_ENV '{_BUILD_VENV}'
setenv PATH "$VIRTUAL_ENV:q/bin:$PATH:q"
"""
_UV_ACTIVATE_FISH = f"""\
set -gx VIRTUAL_ENV '{_BUILD_VENV}'
set -gx PATH "$VIRTUAL_ENV"'/bin' $PATH
"""
_UV_ACTIVATE_BAT = f"""\
@for %%i in ("{_WINDOWS_BUILD_VENV}") do @set "VIRTUAL_ENV=%%~fi"
@set "VIRTUAL_ENV_PROMPT="
@set "PATH=%VIRTUAL_ENV%\\Scripts;%PATH%"
"""


def _fake_base(
    root: Path,
    *,
    windows: bool,
    home: Path | None = None,
    version: str = "3.10",
    extra_cfg: str = "",
) -> Path:
    """A terminal_base layout with a deep package tree and a python home."""
    home = home or root / "python-home"
    home.mkdir(parents=True, exist_ok=True)
    (home / "python3").write_text("fixture interpreter")
    if windows:
        site_packages = root / "Lib" / "site-packages"
        scripts = root / "Scripts"
        scripts.mkdir(parents=True)
        (scripts / "python.exe").write_text(f"fixture launcher for {home}")
        (scripts / "activate.bat").write_text(_UV_ACTIVATE_BAT)
    else:
        site_packages = root / "lib" / f"python{version}" / "site-packages"
        (root / "bin").mkdir(parents=True)
        (root / "bin" / "python").write_text("fixture interpreter")
        (root / "bin" / "activate").write_text(_UV_ACTIVATE)
        (root / "bin" / "activate.csh").write_text(_UV_ACTIVATE_CSH)
        (root / "bin" / "activate.fish").write_text(_UV_ACTIVATE_FISH)
    deep = site_packages / _DEEP_PACKAGE_FILE
    deep.parent.mkdir(parents=True)
    deep.write_text("subroutine shared\n")
    for index in range(50):
        (site_packages / f"module_{index}.py").write_text("installed")
    (root / "pyvenv.cfg").write_text(
        f"home = {home}\nimplementation = CPython\n{extra_cfg}"
        f"version_info = {version}\ninclude-system-site-packages = false\n"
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
    assert len(files) <= 10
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


def _run_python(venv_dir: Path, code: str) -> str:
    completed = subprocess.run(
        [str(venv_dir / "bin" / "python"), "-c", code],
        capture_output=True,
        text=True,
        env={
            key: value
            for key, value in os.environ.items()
            if key not in {"PYTHONPATH", "PYTHONHOME", "VIRTUAL_ENV"}
        },
        check=True,
        timeout=60,
    )
    return completed.stdout


def _run_shell(venv_dir: Path, command: str) -> str:
    """Run a command the way the terminal does: activate, then the command."""
    activate = shlex.quote(str(venv_dir / "bin" / "activate"))
    completed = subprocess.run(
        ["sh", "-c", f". {activate} && {command}"],
        capture_output=True,
        text=True,
        env={
            key: value
            for key, value in os.environ.items()
            if key not in {"PYTHONPATH", "PYTHONHOME", "VIRTUAL_ENV"}
        },
        check=True,
        timeout=60,
    )
    return completed.stdout


def _toolkit_for(agent_dir: Path) -> TerminalToolkit:
    toolkit = TerminalToolkit.__new__(TerminalToolkit)
    toolkit.api_task_id = "task-venv-test"
    toolkit._agent_venv_dir = str(agent_dir)
    return toolkit


@pytest.mark.skipif(os.name == "nt", reason="needs a POSIX shell")
@pytest.mark.skipif(shutil.which("uv") is None, reason="needs uv")
def test_terminal_runs_the_task_python_of_a_base_made_elsewhere(tmp_path):
    # A release makes terminal_base with uv on a build machine, and the app
    # copies it to the user's home. A real uv venv also shows when uv changes
    # its activation scripts.
    build = tmp_path / "build" / "terminal_venv"
    subprocess.run(
        ["uv", "venv", "--offline", "--python", sys.executable, str(build)],
        check=True,
        capture_output=True,
        timeout=60,
    )
    (site_packages,) = build.glob("lib/python*/site-packages")
    (site_packages / "eigent_probe.py").write_text("")
    (site_packages / "pip").mkdir()
    (site_packages / "pip" / "__main__.py").write_text(
        "import json, sys; print(json.dumps([sys.prefix, *sys.argv[1:]]))"
    )
    home = tmp_path / "it's a home"
    base = home / "terminal_base"
    home.mkdir()
    shutil.move(build, base)
    target = home / "task" / ".venv"
    target.mkdir(parents=True)

    toolkit = TerminalToolkit.__new__(TerminalToolkit)
    toolkit._create_layered_venv(str(base), str(target))

    for python in ("python", "python3"):
        code = "import eigent_probe, sys; print(sys.prefix)"
        output = _run_shell(target, f"{python} -c {shlex.quote(code)}")
        assert output.strip() == str(target)
    assert _run_shell(target, 'echo "$VIRTUAL_ENV"').strip() == str(target)
    # pip installs where that python looks, not into the computer's Python.
    for pip in ("pip", "pip3", "python -m pip"):
        output = _run_shell(target, f"{pip} install 'a b'")
        assert json.loads(output) == [str(target), "install", "a b"]


@pytest.mark.parametrize(
    "system,script,line",
    [
        ("Linux", "bin/activate", "VIRTUAL_ENV='{venv}'"),
        ("Linux", "bin/activate.csh", "setenv VIRTUAL_ENV '{venv}'"),
        ("Linux", "bin/activate.fish", "set -gx VIRTUAL_ENV '{venv}'"),
        (
            "Windows",
            "Scripts/activate.bat",
            '@for %%i in ("%~dp0..") do @set "VIRTUAL_ENV=%%~fi"',
        ),
    ],
)
@pytest.mark.parametrize("kept", [False, True])
def test_activation_scripts_name_the_task_venv(
    tmp_path, monkeypatch, system, script, line, kept
):
    windows = system == "Windows"
    base = tmp_path / "terminal_base"
    _fake_base(base, windows=windows)
    agent_dir = tmp_path / "agent"
    venv_dir = agent_dir / ".venv"
    monkeypatch.setattr(terminal_toolkit.platform, "system", lambda: system)
    monkeypatch.setattr(
        terminal_toolkit, "get_terminal_base_venv_path", lambda: str(base)
    )
    toolkit = _toolkit_for(agent_dir)
    TerminalToolkit._setup_cloned_environment(toolkit)
    pip = venv_dir / ("Scripts/pip.bat" if windows else "bin/pip")
    if kept:
        # As 1.0.14 left it: the scripts name the build machine's folder and
        # there is no pip. A Resume must repair the venv.
        shutil.copy2(base / script, venv_dir / script)
        pip.unlink()
        TerminalToolkit._setup_cloned_environment(toolkit)

    assert toolkit._cloned_env_ready
    content = (venv_dir / script).read_text()
    assert line.format(venv=venv_dir) in content.splitlines()
    assert _BUILD_VENV not in content
    assert _WINDOWS_BUILD_VENV not in content
    # Only that line differs from uv's script.
    original = (base / script).read_text().splitlines()
    changed = [
        new
        for old, new in zip(original, content.splitlines(), strict=True)
        if old != new
    ]
    assert changed == [line.format(venv=venv_dir)]
    assert pip.is_file()


@pytest.mark.skipif(os.name == "nt", reason="POSIX venv layout")
def test_refresh_keeps_a_pip_that_the_task_installed(tmp_path, monkeypatch):
    base = tmp_path / "terminal_base"
    _fake_base(base, windows=False)
    agent_dir = tmp_path / "agent"
    monkeypatch.setattr(
        terminal_toolkit, "get_terminal_base_venv_path", lambda: str(base)
    )
    toolkit = _toolkit_for(agent_dir)
    TerminalToolkit._setup_cloned_environment(toolkit)
    pip = agent_dir / ".venv" / "bin" / "pip"
    pip.write_text("the Task's own pip")

    TerminalToolkit._setup_cloned_environment(toolkit)

    assert pip.read_text() == "the Task's own pip"


@pytest.mark.skipif(os.name == "nt", reason="POSIX venv layout")
@pytest.mark.parametrize("kept", [False, True])
def test_unknown_activation_script_is_never_used_as_it_is(
    tmp_path, monkeypatch, kept
):
    base = tmp_path / "terminal_base"
    _fake_base(base, windows=False)
    agent_dir = tmp_path / "agent"
    monkeypatch.setattr(
        terminal_toolkit, "get_terminal_base_venv_path", lambda: str(base)
    )
    toolkit = _toolkit_for(agent_dir)
    if kept:
        TerminalToolkit._setup_cloned_environment(toolkit)
    (base / "bin" / "activate").write_text(f"use_venv {_BUILD_VENV}\n")

    TerminalToolkit._setup_cloned_environment(toolkit)

    # A new venv is given up with an error in the log; a kept one stays.
    activate = agent_dir / ".venv" / "bin" / "activate"
    assert toolkit._cloned_env_ready is kept
    assert activate.exists() is kept
    if kept:
        assert _BUILD_VENV not in activate.read_text()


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
def test_kept_task_venv_is_relinked_to_a_new_home_of_the_same_python(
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
    task_install = task_site_packages / "site-packages" / "task_only.py"
    task_install.write_text("task-installed")

    # An update ships a new patch release of the same Python. The kept venv
    # still names the old interpreter, which may be gone (a dangling link).
    if old_python_removed:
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
    # Packages built for 3.10 still load on 3.10: Resume keeps them.
    assert task_install.read_text() == "task-installed"


def test_kept_windows_task_venv_is_relinked_and_keeps_its_installs(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(terminal_toolkit.platform, "system", lambda: "Windows")
    old_base = tmp_path / "terminal_base-1.0.11"
    new_base = tmp_path / "terminal_base-1.0.12"
    _fake_base(old_base, windows=True, home=tmp_path / "cpython-3.10.18")
    _fake_base(new_base, windows=True, home=tmp_path / "cpython-3.10.19")
    agent_dir = tmp_path / "agent"
    toolkit = _toolkit_for(agent_dir)
    monkeypatch.setattr(
        terminal_toolkit, "get_terminal_base_venv_path", lambda: str(old_base)
    )
    TerminalToolkit._setup_cloned_environment(toolkit)
    task_install = agent_dir / ".venv" / "Lib" / "site-packages" / "t.py"
    task_install.write_text("task-installed")

    monkeypatch.setattr(
        terminal_toolkit, "get_terminal_base_venv_path", lambda: str(new_base)
    )
    TerminalToolkit._setup_cloned_environment(toolkit)

    venv_dir = agent_dir / ".venv"
    assert toolkit._cloned_env_ready
    # The launcher reads home from the Task venv's own pyvenv.cfg.
    assert "cpython-3.10.19" in (venv_dir / "pyvenv.cfg").read_text()
    assert (venv_dir / "Scripts" / "python.exe").read_text() == (
        new_base / "Scripts" / "python.exe"
    ).read_text()
    assert task_install.read_text() == "task-installed"


@pytest.mark.skipif(os.name == "nt", reason="POSIX venv layout")
def test_kept_task_venv_is_rebuilt_for_another_python_release_line(
    tmp_path, monkeypatch
):
    old_base = tmp_path / "terminal_base-1.0.11"
    new_base = tmp_path / "terminal_base-1.0.12"
    _fake_base(old_base, windows=False, home=tmp_path / "cpython-3.10")
    new_site_packages = _fake_base(
        new_base, windows=False, home=tmp_path / "cpython-3.11", version="3.11"
    )
    agent_dir = tmp_path / "agent"
    toolkit = _toolkit_for(agent_dir)
    monkeypatch.setattr(
        terminal_toolkit, "get_terminal_base_venv_path", lambda: str(old_base)
    )
    TerminalToolkit._setup_cloned_environment(toolkit)
    old_install = (
        agent_dir / ".venv" / "lib" / "python3.10" / "site-packages" / "x.py"
    )
    old_install.write_text("built for 3.10")

    monkeypatch.setattr(
        terminal_toolkit, "get_terminal_base_venv_path", lambda: str(new_base)
    )
    TerminalToolkit._setup_cloned_environment(toolkit)

    venv_dir = agent_dir / ".venv"
    assert toolkit._cloned_env_ready
    assert not (venv_dir / "lib" / "python3.10").exists()
    link = (
        venv_dir / "lib" / "python3.11" / "site-packages" / _BASE_PACKAGES_PTH
    )
    assert str(new_site_packages) in link.read_text()
    assert os.readlink(venv_dir / "bin" / "python") == str(
        tmp_path / "cpython-3.11" / "python3"
    )


@pytest.mark.skipif(
    os.name == "nt", reason="creates a POSIX venv with interpreter symlinks"
)
def test_kept_task_venv_survives_a_build_metadata_change(
    tmp_path, monkeypatch
):
    # Each app build may create terminal_base with a newer uv, which writes
    # its own version into pyvenv.cfg. The Python is the same, so a Resume
    # must still find the packages the Task installed.
    old_base = tmp_path / "terminal_base-1.0.11"
    _real_base_venv(old_base)
    (old_site_packages,) = old_base.glob("lib/python*/site-packages")
    (old_site_packages / "eigent_probe.py").write_text('WHERE = "base"\n')
    config = (old_base / "pyvenv.cfg").read_text()
    (old_base / "pyvenv.cfg").write_text(config + "uv = 0.6.10\n")
    new_base = tmp_path / "terminal_base-1.0.12"
    shutil.copytree(old_base, new_base, symlinks=True)
    (new_base / "pyvenv.cfg").write_text(config + "uv = 0.6.11\n")

    agent_dir = tmp_path / "agent"
    toolkit = _toolkit_for(agent_dir)
    monkeypatch.setattr(
        terminal_toolkit, "get_terminal_base_venv_path", lambda: str(old_base)
    )
    TerminalToolkit._setup_cloned_environment(toolkit)
    venv_dir = agent_dir / ".venv"
    (task_site_packages,) = venv_dir.glob("lib/python*/site-packages")
    (task_site_packages / "taskonly.py").write_text("VALUE = 1\n")
    probe = "import taskonly, eigent_probe; print(eigent_probe.__file__)"
    assert str(old_base) in _run_python(venv_dir, probe)

    shutil.rmtree(old_base)
    monkeypatch.setattr(
        terminal_toolkit, "get_terminal_base_venv_path", lambda: str(new_base)
    )
    TerminalToolkit._setup_cloned_environment(toolkit)

    assert toolkit._cloned_env_ready
    assert str(new_base) in _run_python(venv_dir, probe)


@pytest.mark.skipif(os.name == "nt", reason="POSIX venv layout")
@pytest.mark.parametrize("interpreter_present", [True, False])
def test_unreadable_config_never_deletes_the_task_venv(
    tmp_path, monkeypatch, interpreter_present
):
    base = tmp_path / "terminal_base"
    _fake_base(base, windows=False)
    agent_dir = tmp_path / "agent"
    toolkit = _toolkit_for(agent_dir)
    monkeypatch.setattr(
        terminal_toolkit, "get_terminal_base_venv_path", lambda: str(base)
    )
    TerminalToolkit._setup_cloned_environment(toolkit)
    venv_dir = agent_dir / ".venv"
    task_install = venv_dir / "lib" / "python3.10" / "site-packages" / "t.py"
    task_install.write_text("task-installed")
    if not interpreter_present:
        shutil.rmtree(tmp_path / "terminal_base" / "python-home")
    before = _files(venv_dir)

    def transient_failure(venv):
        raise OSError("sharing violation")

    monkeypatch.setattr(
        terminal_toolkit, "_read_pyvenv_cfg", transient_failure
    )
    TerminalToolkit._setup_cloned_environment(toolkit)

    assert _files(venv_dir) == before
    assert task_install.read_text() == "task-installed"
    # A working interpreter is still used; a missing one is not selected.
    assert toolkit._cloned_env_ready is interpreter_present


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


def test_setup_locks_serialize_one_path_and_are_reclaimed():
    locks = terminal_toolkit._PathLocks()
    order: list[str] = []
    first_inside = threading.Event()
    release_first = threading.Event()

    def first():
        with locks.hold("/runs/run-1/agents/a/.venv"):
            first_inside.set()
            assert release_first.wait(10)
            order.append("first")

    def second():
        assert first_inside.wait(10)
        with locks.hold("/runs/run-1/agents/a/.venv"):
            order.append("second")

    threads = [threading.Thread(target=first), threading.Thread(target=second)]
    for thread in threads:
        thread.start()
    assert first_inside.wait(10)
    time.sleep(0.2)  # let the second thread reach the held lock
    assert order == []
    assert len(locks) == 1
    release_first.set()
    for thread in threads:
        thread.join(timeout=10)
    assert order == ["first", "second"]
    assert len(locks) == 0

    # Every Run and Agent has its own path; none stay behind.
    for index in range(500):
        with locks.hold(f"/runs/run-{index}/agents/a/.venv"):
            pass
    assert len(locks) == 0


@pytest.mark.skipif(os.name == "nt", reason="POSIX venv layout")
def test_venv_setup_leaves_no_lock_behind(tmp_path, monkeypatch):
    base = tmp_path / "terminal_base"
    _fake_base(base, windows=False)
    monkeypatch.setattr(
        terminal_toolkit, "get_terminal_base_venv_path", lambda: str(base)
    )
    before = len(terminal_toolkit._VENV_SETUP_LOCKS)
    for index in range(20):
        TerminalToolkit._setup_cloned_environment(
            _toolkit_for(tmp_path / f"agent-{index}")
        )
    assert len(terminal_toolkit._VENV_SETUP_LOCKS) == before
