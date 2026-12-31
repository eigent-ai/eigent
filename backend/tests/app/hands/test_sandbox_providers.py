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

"""The two sandbox providers.

The container provider is driven through a fake runner: these tests check
the commands it would give a container runtime, not a real container.
"""

import asyncio
import os
import shlex
import time

import pytest

import app.hands.sandbox as sandbox_module
from app.hands.container_sandbox import (
    COMMAND_TAG_VARIABLE,
    ContainerRunner,
    ContainerRunResult,
    ContainerSandboxProvider,
)
from app.hands.local_sandbox import LocalSandboxProvider
from app.hands.sandbox_interface import (
    NETWORK_NONE,
    SandboxError,
    SandboxMount,
    SandboxPathError,
    SandboxSpec,
)
from app.provider_registry import SANDBOX, ProviderRegistry


class FakeRunner(ContainerRunner):
    """Records each command and answers like a healthy container runtime."""

    binary = "docker"

    def __init__(self) -> None:
        self.calls: list[list[str]] = []
        self.stdin: list[bytes | None] = []
        self.running = True
        self.fail: dict[str, ContainerRunResult | Exception] = {}
        self.output: dict[str, bytes] = {}

    def run(self, argv, *, timeout, stdin=None):
        argv = list(argv)
        self.calls.append(argv)
        self.stdin.append(stdin)
        failure = self.fail.get(argv[0])
        if isinstance(failure, Exception):
            raise failure
        if failure is not None:
            return failure
        if argv[0] == "inspect":
            return ContainerRunResult(
                0, b"true\n" if self.running else b"false\n"
            )
        if argv[0] == "version":
            return ContainerRunResult(0, b"27.0.1\n")
        return ContainerRunResult(0, self.output.get(argv[0], b""))

    def commands(self, name: str) -> list[list[str]]:
        return [call for call in self.calls if call[0] == name]


def _provider(runner: FakeRunner, **options) -> ContainerSandboxProvider:
    values = {
        "image": "example/tools:1",
        "runner": runner,
        "host_os": "posix",
        "folder_exists": lambda _folder: True,
        "brain_user": lambda: None,
    }
    values.update(options)
    return ContainerSandboxProvider(**values)


def _spec(
    *folders: str, session_id: str = "session-1", **options
) -> SandboxSpec:
    return SandboxSpec(
        session_id=session_id,
        mounts=tuple(SandboxMount(source=folder) for folder in folders),
        working_directory=folders[0] if folders else None,
        **options,
    )


def _mounts(argv: list[str]) -> list[str]:
    return [argv[i + 1] for i, part in enumerate(argv) if part == "--mount"]


# -- local ----------------------------------------------------------------


def test_local_runs_commands_as_the_brain_does(tmp_path):
    provider = LocalSandboxProvider()
    sandbox = provider.create(_spec(str(tmp_path)))

    assert provider.in_process and sandbox.in_process
    # The terminal runs exactly the command it was given.
    assert sandbox.shell_command("echo hi", cwd=str(tmp_path)) == "echo hi"
    assert sandbox.to_sandbox_path(str(tmp_path)) == str(tmp_path)
    result = sandbox.run("echo from-local", cwd=str(tmp_path))
    assert result.exit_code == 0
    assert "from-local" in result.output
    sandbox.stop_commands("anything")
    sandbox.close()
    assert provider.status()["sandboxes"] == 1
    provider.destroy("session-1")
    assert provider.status() == {
        "provider": "local",
        "status": "ok",
        "in_process": True,
        "sandboxes": 0,
    }


def test_local_run_does_not_pass_the_brains_environment(tmp_path, monkeypatch):
    monkeypatch.setenv("EIGENT_TEST_ONLY_SECRET", "do-not-leak")
    sandbox = LocalSandboxProvider().create(_spec(str(tmp_path)))
    command = (
        "echo %GIVEN%-%EIGENT_TEST_ONLY_SECRET%"
        if os.name == "nt"
        else 'echo "$GIVEN-$EIGENT_TEST_ONLY_SECRET"'
    )

    result = sandbox.run(command, env={"GIVEN": "yes"})

    assert result.output.startswith("yes-")
    assert "do-not-leak" not in result.output


def test_local_refuses_a_network_rule_it_cannot_apply(tmp_path):
    with pytest.raises(SandboxError, match="network rule"):
        LocalSandboxProvider().create(
            _spec(str(tmp_path), network=NETWORK_NONE)
        )


# -- container: create ----------------------------------------------------


def test_container_sees_only_the_folders_it_is_given():
    runner = FakeRunner()
    sandbox = _provider(runner).create(_spec("/srv/space", "/srv/shared"))

    (run,) = runner.commands("run")
    assert _mounts(run) == [
        "type=bind,source=/srv/shared,target=/srv/shared",
        "type=bind,source=/srv/space,target=/srv/space",
    ]
    # No other way for a host folder to appear inside it.
    assert not {"-v", "--volume", "--volumes-from", "--privileged"} & set(run)
    assert run[run.index("--workdir") + 1] == "/srv/space"
    assert run[-4:] == ["example/tools:1", "tail", "-f", "/dev/null"]
    assert "--network" not in run
    assert not sandbox.in_process
    # A container a stopped Brain left under the same name is removed first.
    assert runner.calls[0] == ["rm", "--force", sandbox.container]
    assert run[run.index("--name") + 1] == sandbox.container


def test_container_mount_can_be_read_only_at_another_path():
    runner = FakeRunner()
    sandbox = _provider(runner).create(
        SandboxSpec(
            session_id="s",
            mounts=(
                SandboxMount("/srv/space"),
                SandboxMount("/srv/reference", "/reference", read_only=True),
            ),
            working_directory="/srv/reference/docs",
        )
    )

    (run,) = runner.commands("run")
    assert _mounts(run) == [
        "type=bind,source=/srv/reference,target=/reference,readonly",
        "type=bind,source=/srv/space,target=/srv/space",
    ]
    assert run[run.index("--workdir") + 1] == "/reference/docs"
    assert (
        sandbox.to_sandbox_path("/srv/reference/a/b.txt")
        == "/reference/a/b.txt"
    )


def test_container_network_rule():
    runner = FakeRunner()
    _provider(runner).create(_spec("/srv/space", network=NETWORK_NONE))
    (run,) = runner.commands("run")
    assert run[run.index("--network") + 1] == "none"

    runner = FakeRunner()
    _provider(runner, network=NETWORK_NONE).create(_spec("/srv/space"))
    (run,) = runner.commands("run")
    assert run[run.index("--network") + 1] == "none"


def test_container_is_one_for_a_session_and_reused():
    runner = FakeRunner()
    provider = _provider(runner)

    first = provider.create(_spec("/srv/space", "/srv/shared"))
    again = provider.create(_spec("/srv/space", "/srv/shared"))
    subset = provider.create(_spec("/srv/shared"))
    other_session = provider.create(
        _spec("/srv/space", session_id="session-2")
    )

    assert again is first and subset is first
    assert first.users == 3
    assert other_session is not first
    assert len(runner.commands("run")) == 2
    assert provider.status()["sandboxes"] == 2


def test_container_for_a_folder_the_session_cannot_see_yet_is_a_new_one():
    runner = FakeRunner()
    provider = _provider(runner)

    first = provider.create(_spec("/srv/space"))
    second = provider.create(_spec("/srv/other"))

    # The first one keeps running: commands in it are not interrupted.
    assert second is not first
    assert second.container != first.container
    assert len(runner.commands("run")) == 2
    provider.destroy("session-1")
    removed = {call[2] for call in runner.commands("rm")}
    assert {first.container, second.container} <= removed
    assert provider.status()["sandboxes"] == 0


def test_container_that_stopped_is_started_again():
    runner = FakeRunner()
    provider = _provider(runner)
    first = provider.create(_spec("/srv/space"))

    runner.running = False
    second = provider.create(_spec("/srv/space"))

    assert second is not first
    assert len(runner.commands("run")) == 2


def test_container_that_cannot_start_raises_and_leaves_nothing():
    runner = FakeRunner()
    runner.fail["run"] = ContainerRunResult(125, b"", b"pull access denied")
    provider = _provider(runner)

    with pytest.raises(SandboxError, match="pull access denied"):
        provider.create(_spec("/srv/space"))

    assert provider.status()["sandboxes"] == 0
    assert runner.calls[-2][:2] == ["rm", "--force"]


def test_container_runtime_that_is_missing_raises():
    runner = FakeRunner()
    runner.fail["run"] = SandboxError(
        "The container command 'docker' was not found"
    )

    with pytest.raises(SandboxError, match="not found"):
        _provider(runner).create(_spec("/srv/space"))


@pytest.mark.parametrize(
    ("mount", "message"),
    [
        (SandboxMount("relative/folder"), "not an absolute path"),
        (SandboxMount("/srv/a,b"), "mount syntax"),
        (SandboxMount("/srv/space", "inside"), "not an absolute path"),
    ],
)
def test_container_refuses_folders_it_cannot_mount(mount, message):
    with pytest.raises(SandboxPathError, match=message):
        _provider(FakeRunner()).create(
            SandboxSpec(session_id="s", mounts=(mount,))
        )


def test_container_refuses_a_folder_that_does_not_exist():
    provider = _provider(FakeRunner(), folder_exists=lambda _folder: False)

    with pytest.raises(SandboxPathError, match="not an existing folder"):
        provider.create(_spec("/srv/missing"))


def test_container_refuses_two_folders_at_one_path():
    with pytest.raises(SandboxPathError, match="Two different folders"):
        _provider(FakeRunner()).create(
            SandboxSpec(
                session_id="s",
                mounts=(
                    SandboxMount("/srv/a", "/work"),
                    SandboxMount("/srv/b", "/work"),
                ),
            )
        )


def test_container_settings_are_checked_when_the_provider_is_built():
    with pytest.raises(SandboxError, match="EIGENT_SANDBOX_CONTAINER_IMAGE"):
        _provider(FakeRunner(), image=" ")
    with pytest.raises(SandboxError, match="Linux or macOS"):
        _provider(FakeRunner(), host_os="nt")
    with pytest.raises(SandboxError, match="EIGENT_SANDBOX_CONTAINER_NETWORK"):
        _provider(FakeRunner(), network="firewalled")
    with pytest.raises(SandboxError, match="IDLE_SECONDS"):
        ContainerSandboxProvider.from_settings(
            {
                "EIGENT_SANDBOX_CONTAINER_IMAGE": "example/tools:1",
                "EIGENT_SANDBOX_CONTAINER_IDLE_SECONDS": "soon",
            },
            host_os="posix",
        )


def test_container_settings_come_from_the_environment_names():
    provider = ContainerSandboxProvider.from_settings(
        {
            "EIGENT_SANDBOX_CONTAINER_IMAGE": "example/tools:2",
            "EIGENT_SANDBOX_CONTAINER_RUNTIME": "podman",
            "EIGENT_SANDBOX_CONTAINER_SHELL": "bash",
            "EIGENT_SANDBOX_CONTAINER_NETWORK": "None",
            "EIGENT_SANDBOX_CONTAINER_IDLE_SECONDS": "0",
        },
        host_os="posix",
    )

    assert provider.image == "example/tools:2"
    assert provider.runner.binary == "podman"
    assert provider.shell == "bash"
    assert provider.network == NETWORK_NONE


def test_files_made_in_the_container_belong_to_the_brains_user():
    def user_options(runner, **options):
        _provider(runner, **options).create(_spec("/srv/space"))
        (run,) = runner.commands("run")
        return run[run.index("--user") : -6] if "--user" in run else []

    mapped = {"brain_user": lambda: "1000:1000"}
    options = user_options(FakeRunner(), **mapped)
    assert options[:4] == ["--user", "1000:1000", "--env", "HOME=/tmp"]

    # A rootless runtime maps the container's root to the Brain's user.
    rootless = FakeRunner()
    rootless.output["info"] = b"[name=seccomp,profile=builtin name=rootless]"
    assert user_options(rootless, **mapped) == []
    podman = FakeRunner()
    podman.binary = "/usr/bin/podman"
    assert user_options(podman, **mapped) == []
    assert podman.commands("info") == []

    # A Brain that runs as root, or on macOS, needs no user.
    assert user_options(FakeRunner()) == []

    chosen = user_options(FakeRunner(), user="root", **mapped)
    assert chosen[:2] == ["--user", "root"]
    with pytest.raises(SandboxError, match="EIGENT_SANDBOX_CONTAINER_USER"):
        _provider(FakeRunner(), user="root --privileged")


# -- container: use -------------------------------------------------------


def test_container_command_line_runs_the_command_inside():
    runner = FakeRunner()
    sandbox = _provider(runner, shell="bash").create(_spec("/srv/space"))

    line = sandbox.shell_command(
        'echo "it\'s $HOME" && ls',
        cwd="/srv/space/src",
        env={"CAMEL_WORKDIR": "/srv/space/src"},
        tag="abc123",
    )

    assert shlex.split(line) == [
        "docker",
        "exec",
        "-i",
        "-w",
        "/srv/space/src",
        "-e",
        "CAMEL_WORKDIR=/srv/space/src",
        "-e",
        f"{COMMAND_TAG_VARIABLE}=abc123",
        sandbox.container,
        "bash",
        "-c",
        'echo "it\'s $HOME" && ls',
    ]


def test_container_command_outside_its_folders_is_refused():
    sandbox = _provider(FakeRunner()).create(_spec("/srv/space"))

    with pytest.raises(SandboxPathError, match="not in a folder"):
        sandbox.shell_command("ls", cwd="/srv/spacious")
    with pytest.raises(SandboxPathError):
        sandbox.shell_command("ls", cwd="/etc")
    with pytest.raises(SandboxError, match="environment name"):
        sandbox.shell_command("ls", cwd="/srv/space", env={"A B": "1"})


def test_container_stops_what_a_tagged_command_started():
    runner = FakeRunner()
    sandbox = _provider(runner).create(_spec("/srv/space"))

    sandbox.stop_commands("abc123")

    stop = runner.calls[-1]
    assert stop[:4] == ["exec", sandbox.container, "sh", "-c"]
    assert "kill -KILL" in stop[4]
    assert stop[-1] == f"{COMMAND_TAG_VARIABLE}=abc123"
    with pytest.raises(SandboxError, match="Invalid command tag"):
        sandbox.stop_commands("abc; rm -rf /")


def test_container_run_returns_output_and_exit_code():
    runner = FakeRunner()
    runner.fail["exec"] = ContainerRunResult(3, b"partial\n", b"failed\n")
    sandbox = _provider(runner).create(_spec("/srv/space"))

    result = sandbox.run("make", env={"MODE": "ci"})

    assert (result.exit_code, result.output) == (3, "partial\nfailed\n")
    call = runner.calls[-1]
    assert call[:3] == ["exec", "-w", "/srv/space"]
    assert "MODE=ci" in call
    assert call[-4:] == [sandbox.container, "sh", "-c", "make"]


def test_container_run_that_times_out_stops_the_command():
    runner = FakeRunner()
    sandbox = _provider(runner).create(_spec("/srv/space"))

    original = runner.run
    seen: list[list[str]] = []

    def run(argv, *, timeout, stdin=None):
        seen.append(list(argv))
        if len(seen) == 1:
            raise SandboxError("docker exec did not finish within 1 seconds")
        return original(argv, timeout=timeout, stdin=stdin)

    runner.run = run

    with pytest.raises(SandboxError, match="did not finish"):
        sandbox.run("sleep 600", timeout=1)

    tag = next(
        part for part in seen[0] if part.startswith(COMMAND_TAG_VARIABLE)
    )
    assert seen[1][-1] == tag
    assert "kill -KILL" in seen[1][4]


def test_container_file_actions_run_inside():
    runner = FakeRunner()
    runner.output["exec"] = b"notes.md\nsrc\n"
    sandbox = _provider(runner).create(_spec("/srv/space"))
    files = sandbox.file_access()

    files.write_file("/srv/space/notes.md", "hello")
    assert runner.calls[-1][:3] == ["exec", "-i", sandbox.container]
    assert runner.calls[-1][-1] == "/srv/space/notes.md"
    assert runner.stdin[-1] == b"hello"
    assert files.list_dir("/srv/space") == ["notes.md", "src"]
    assert files.exists("/srv/space/notes.md")
    assert runner.calls[-1][-3:] == ["test", "-e", "/srv/space/notes.md"]
    assert files.get_working_directory("session-1") == "/srv/space"
    assert (
        files.resolve_path("upload://../../a.txt", "session-1")
        == "/srv/space/uploads/a.txt"
    )
    runner.fail["exec"] = ContainerRunResult(1, b"", b"No such file")
    assert not files.exists("/srv/space/missing")
    with pytest.raises(FileNotFoundError):
        files.read_file("/srv/space/missing")


# -- container: destroy ---------------------------------------------------


def test_container_is_removed_once_its_last_user_is_done():
    runner = FakeRunner()
    provider = _provider(runner, idle_seconds=0)
    sandbox = provider.create(_spec("/srv/space"))
    provider.create(_spec("/srv/space"))
    runner.calls.clear()

    sandbox.close()
    assert runner.commands("rm") == []

    sandbox.close()
    assert runner.commands("rm") == [["rm", "--force", sandbox.container]]
    assert provider.status()["sandboxes"] == 0


def test_container_is_kept_for_the_sessions_next_task_until_idle():
    runner = FakeRunner()
    now = [1000.0]
    provider = _provider(runner, idle_seconds=900, clock=lambda: now[0])
    sandbox = provider.create(_spec("/srv/space"))
    sandbox.close()

    now[0] += 60
    assert provider.create(_spec("/srv/space")) is sandbox
    sandbox.close()

    now[0] += 901
    other = provider.create(_spec("/srv/space", session_id="session-2"))

    assert ["rm", "--force", sandbox.container] in runner.calls
    assert provider.status()["sandboxes"] == 1
    other.close()


def test_an_idle_container_is_removed_when_no_other_task_runs():
    runner = FakeRunner()
    provider = _provider(runner, idle_seconds=0.05)
    provider.create(_spec("/srv/space")).close()
    assert provider.status()["sandboxes"] == 1

    give_up_at = time.monotonic() + 5
    while provider.status()["sandboxes"] and time.monotonic() < give_up_at:
        time.sleep(0.02)

    assert provider.status()["sandboxes"] == 0


def test_containers_this_brain_left_behind_are_removed_at_first_use():
    runner = FakeRunner()
    runner.output["ps"] = b"left-1\nleft-2\n"
    provider = _provider(runner, owner="brain-a")

    provider.create(_spec("/srv/space"))
    provider.create(_spec("/srv/space", session_id="session-2"))

    # Only containers with this Brain's label are looked for, and only once.
    (listed,) = runner.commands("ps")
    assert listed[-1] == "label=eigent.sandbox.brain=brain-a"
    removed = [call[2] for call in runner.commands("rm")]
    assert removed[:2] == ["left-1", "left-2"]
    for run in runner.commands("run"):
        assert "eigent.sandbox.brain=brain-a" in run


def test_every_container_is_removed_when_the_brain_stops():
    runner = FakeRunner()
    provider = _provider(runner)
    first = provider.create(_spec("/srv/space"))
    second = provider.create(_spec("/srv/space", session_id="session-2"))
    runner.calls.clear()

    provider.destroy_all()

    assert {call[2] for call in runner.commands("rm")} == {
        first.container,
        second.container,
    }


def test_container_status_reports_a_missing_runtime():
    runner = FakeRunner()
    assert _provider(runner).status()["status"] == "ok"

    runner.fail["version"] = SandboxError(
        "The container command was not found"
    )
    report = _provider(runner).status()

    assert report["status"] == "unavailable"
    assert "not found" in report["error"]


# -- as a Hands cluster, and from settings --------------------------------


def test_a_sandbox_provider_is_a_hands_cluster():
    runner = FakeRunner()
    provider = _provider(runner)

    async def use() -> dict:
        described = await provider.acquire(
            "sandbox",
            "session-1",
            mounts=["/srv/space", {"source": "/srv/ref", "read_only": True}],
            working_directory="/srv/space",
            network=NETWORK_NONE,
        )
        health = await provider.health()
        await provider.release("session-1")
        with pytest.raises(ValueError, match="browser"):
            await provider.acquire("browser", "session-1")
        return {"described": described, "health": health}

    result = asyncio.run(use())

    assert result["described"]["endpoint"].startswith(
        "container://eigent-sandbox-"
    )
    assert result["described"]["network"] == NETWORK_NONE
    assert result["described"]["mounts"] == [
        {"source": "/srv/ref", "target": "/srv/ref", "read_only": True},
        {"source": "/srv/space", "target": "/srv/space", "read_only": False},
    ]
    assert result["health"]["status"] == "ok"
    assert provider.status()["sandboxes"] == 0


def test_local_is_the_default_and_the_setting_selects_container():
    default = ProviderRegistry(environment=lambda: {})
    assert default.selected(SANDBOX) == ("local",)
    assert isinstance(default.get(SANDBOX), LocalSandboxProvider)

    registry = ProviderRegistry(
        environment=lambda: {
            "EIGENT_SANDBOX_PROVIDER": "container",
            "EIGENT_SANDBOX_CONTAINER_IMAGE": "example/tools:3",
        }
    )
    assert registry.selected(SANDBOX) == ("container",)
    provider = registry.create(
        SANDBOX, "container", host_os="posix", runner=FakeRunner()
    )
    assert isinstance(provider, ContainerSandboxProvider)
    assert provider.image == "example/tools:3"


def test_container_without_an_image_is_refused_when_selected():
    registry = ProviderRegistry(
        environment=lambda: {"EIGENT_SANDBOX_PROVIDER": "container"}
    )

    with pytest.raises(SandboxError):
        registry.get(SANDBOX)


def test_a_session_gets_no_sandbox_when_tools_run_in_the_brain(
    tmp_path, monkeypatch
):
    monkeypatch.setattr(
        sandbox_module, "get_sandbox_provider", LocalSandboxProvider
    )
    folder = tmp_path / "not-created"

    assert (
        sandbox_module.acquire_session_sandbox("s", folders=[str(folder)])
        is None
    )
    assert not folder.exists()


def test_a_session_sandbox_sees_the_folders_it_is_given(monkeypatch):
    runner = FakeRunner()
    provider = _provider(runner)
    monkeypatch.setattr(
        sandbox_module, "get_sandbox_provider", lambda: provider
    )
    created: list[str] = []
    monkeypatch.setattr(
        sandbox_module.os,
        "makedirs",
        lambda path, exist_ok: created.append(path),
    )

    sandbox = sandbox_module.acquire_session_sandbox(
        "session-9", folders=["/srv/space", "", "/srv/shared"]
    )

    assert created == ["/srv/space", "/srv/shared"]
    assert sandbox.spec.session_id == "session-9"
    assert sandbox.working_directory == "/srv/space"
    assert [mount.source for mount in sandbox.mounts] == [
        "/srv/shared",
        "/srv/space",
    ]


def test_shutdown_removes_the_sandboxes(monkeypatch):
    runner = FakeRunner()
    provider = _provider(runner)
    sandbox = provider.create(_spec("/srv/space"))
    monkeypatch.setattr(
        sandbox_module, "get_sandbox_provider", lambda: provider
    )

    sandbox_module.shutdown_sandboxes()

    assert ["rm", "--force", sandbox.container] in runner.calls
