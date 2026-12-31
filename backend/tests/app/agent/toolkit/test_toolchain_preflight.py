"""Read-only preflight regressions; only stdlib and synthetic files are used."""

import importlib.util
import json
import os
import runpy
import shutil
import stat
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


def load_preflight_module():
    # Load the dependency-free probe without bootstrapping the app, dotenv,
    # a model client, or the default journal in a developer's home directory.
    source = (
        Path(__file__).resolve().parents[4]
        / "app/utils/toolchain_preflight.py"
    )
    spec = importlib.util.spec_from_file_location(
        "preflight_under_test", source
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@unittest.skipUnless(
    os.name == "posix", "requires scoped directory descriptors"
)
class ToolchainPreflightTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="eigent-preflight-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve() / "Space with spaces"
        self.root.mkdir()
        self.worker_bin = self.root / "worker bin"
        self.worker_bin.mkdir()
        self.environment = {"PATH": str(self.worker_bin)}
        self.module = load_preflight_module()

    def inspect(self, **kwargs):
        # None of the code under test may spawn even a version/login-shell probe.
        with (
            patch("subprocess.Popen", side_effect=AssertionError("spawn")),
            patch("os.system", side_effect=AssertionError("shell")),
        ):
            return self.module.inspect_toolchain(
                working_directory=self.root,
                worker_environment=kwargs.pop(
                    "worker_environment", self.environment
                ),
                commands=kwargs.pop("commands", []),
                **kwargs,
            )

    def executable(self, path):
        path.write_text("synthetic executable; must never be run")
        path.chmod(0o755)
        return path

    def frames(self, count=720):
        directory = self.root / "output" / "resume frames"
        directory.mkdir(parents=True)
        for number in range(1, count + 1):
            (directory / f"frame_{number:04d}.png").write_bytes(b"fixture")
        return directory

    def sequence(self, directory, **kwargs):
        return self.inspect(
            directory=str(directory),
            filename_pattern="frame_%04d.png",
            start_number=1,
            end_number=720,
            **kwargs,
        )["sequence"]

    def test_missing_command_is_actionable_without_installation(self):
        result = self.inspect(commands=["blender", "ffmpeg"])
        self.assertEqual(
            [item["status"] for item in result["commands"]],
            ["not_found", "not_found"],
        )
        self.assertIn("explicit user confirmation", json.dumps(result))
        self.assertFalse(result["execution_authorized"])
        self.assertEqual(list(self.worker_bin.iterdir()), [])

    def test_login_path_does_not_prove_worker_availability(self):
        login_bin = self.root / "login bin"
        login_bin.mkdir()
        binary = self.executable(login_bin / "blender")
        with patch.dict(os.environ, {"PATH": str(login_bin)}):
            self.assertEqual(
                self.inspect(commands=["blender"])["commands"][0]["status"],
                "not_found",
            )
        self.environment["PATH"] = str(login_bin)
        command = self.inspect(commands=["blender"])["commands"][0]
        self.assertEqual(command["path"], str(binary))
        self.assertEqual(command["status"], "found_on_worker_path")
        self.assertFalse(command["version_checked"])

    def test_missing_path_never_falls_back_to_process_path(self):
        self.executable(self.worker_bin / "blender")
        self.environment = {}
        with patch.dict(os.environ, {"PATH": str(self.worker_bin)}):
            result = self.inspect(commands=["blender"])
        self.assertEqual(result["commands"][0]["status"], "path_unavailable")

    def test_malformed_worker_path_returns_a_diagnostic(self):
        self.environment["PATH"] = "invalid\x00path"
        self.assertEqual(
            self.inspect(commands=["blender"])["commands"][0]["status"],
            "invalid_worker_path",
        )

    def test_relative_path_entries_use_worker_cwd(self):
        binary = self.executable(self.worker_bin / "blender")
        self.environment["PATH"] = "worker bin"
        self.assertEqual(
            self.inspect(commands=["blender"])["commands"][0]["path"],
            str(binary),
        )

    def test_explicit_in_scope_binary_with_spaces_is_one_path(self):
        binary = self.executable(self.worker_bin / "a tool")
        command = self.inspect(commands=[str(binary)])["commands"][0]
        self.assertEqual(command["status"], "found_in_workspace")
        self.assertEqual(command["path"], str(binary))

    def test_external_operand_is_not_statted_or_listed(self):
        outside = self.root.parent / "outside"
        outside.mkdir()
        original_stat = os.stat
        original_lstat = os.lstat

        def guard(function):
            def checked(path, *args, **kwargs):
                if not isinstance(path, int):
                    self.assertFalse(Path(path).is_relative_to(outside))
                return function(path, *args, **kwargs)

            return checked

        with (
            patch("os.stat", side_effect=guard(original_stat)),
            patch("os.lstat", side_effect=guard(original_lstat)),
            patch("os.scandir", side_effect=AssertionError("enumeration")),
        ):
            result = self.inspect(
                commands=[str(outside / "blender")],
                directory=str(outside),
                filename_pattern="%04d.png",
                end_number=720,
            )
        self.assertEqual(result["directory"]["status"], "outside_workspace")
        self.assertEqual(result["commands"][0]["status"], "outside_workspace")
        self.assertEqual(result["sequence"]["status"], "not_inspected")
        self.assertNotIn("present_count", result["sequence"])

    def test_symlink_directory_does_not_follow_external_target(self):
        target = self.root.parent / "outside frames"
        target.mkdir()
        link = self.root / "resume"
        link.symlink_to(target, target_is_directory=True)
        with patch("os.readlink", side_effect=AssertionError("follow link")):
            result = self.inspect(directory=str(link))
        self.assertEqual(result["directory"]["status"], "symlink_rejected")

    def test_missing_directory_is_guidance_only(self):
        path = self.root / "output" / "resume_frames"
        result = self.inspect(directory=str(path))
        self.assertEqual(result["directory"]["status"], "missing")
        self.assertFalse(path.exists())
        self.assertIn("output/resume_frames", json.dumps(result))

    def test_directory_replacement_does_not_redirect_sequence_scan(self):
        directory = self.frames()
        outside = self.root.parent / "unapproved"
        outside.mkdir()
        original_stat = os.stat
        switched = False

        def replace_directory(path, *args, **kwargs):
            nonlocal switched
            if path == "frame_0001.png" and kwargs.get("dir_fd") is not None:
                directory.rename(self.root / "original frames")
                directory.symlink_to(outside, target_is_directory=True)
                switched = True
            return original_stat(path, *args, **kwargs)

        with patch("os.stat", side_effect=replace_directory):
            result = self.sequence(directory)
        self.assertTrue(switched)
        self.assertEqual(result["present_count"], 720)
        self.assertEqual(result["status"], "complete")
        self.assertEqual(list(outside.iterdir()), [])

    def test_worker_path_discovery_does_not_grant_external_access(self):
        external_bin = self.root.parent / "system bin"
        external_bin.mkdir()
        binary = self.executable(external_bin / "blender")
        (self.worker_bin / "blender").symlink_to(binary)
        result = self.inspect(commands=["blender"])
        self.assertEqual(
            result["commands"][0]["status"], "found_on_worker_path"
        )
        self.assertEqual(
            result["commands"][0]["probe_scope"], "worker_path_metadata_only"
        )
        self.assertFalse(result["execution_authorized"])
        self.assertEqual(
            self.inspect(directory=str(external_bin))["directory"]["status"],
            "outside_workspace",
        )

    def test_unsupported_host_and_protected_path_fail_closed(self):
        with patch.object(self.module, "_HAS_SCOPED_DIRECTORY_FDS", False):
            self.assertEqual(
                self.inspect(directory=str(self.root))["directory"]["status"],
                "unsupported_platform",
            )
        self.assertEqual(
            self.inspect(commands=["blender"], worker_environment=None)[
                "commands"
            ][0]["status"],
            "path_unavailable",
        )

    def test_shell_syntax_is_not_executable_input(self):
        result = self.inspect(
            commands=[
                "blender --version",
                "$(curl example.com)",
                "pip;install",
            ]
        )
        self.assertEqual(
            [item["status"] for item in result["commands"]],
            ["invalid_command"] * 3,
        )

    def test_720_contiguous_nonempty_frames_are_reused(self):
        directory = self.frames()
        before = {p.name: p.stat().st_mtime_ns for p in directory.iterdir()}
        result = self.sequence(directory)
        self.assertEqual(result["status"], "complete")
        self.assertEqual(result["present_count"], 720)
        self.assertEqual(result["next_action"], "reuse_existing_sequence")
        self.assertEqual(result["validation"], "regular_nonempty_files_only")
        self.assertEqual(
            before, {p.name: p.stat().st_mtime_ns for p in directory.iterdir()}
        )

    def test_gap_empty_frame_and_symlink_prevent_complete(self):
        directory = self.frames()
        (directory / "frame_0360.png").unlink()
        (directory / "frame_0361.png").write_bytes(b"")
        (directory / "frame_0362.png").unlink()
        (directory / "frame_0362.png").symlink_to(
            self.root.parent / "never inspect this target"
        )
        result = self.sequence(directory)
        self.assertEqual(result["status"], "incomplete")
        self.assertEqual(result["missing_count"], 1)
        self.assertEqual(result["invalid_count"], 2)
        self.assertEqual(result["present_count"], 717)
        self.assertEqual(
            result["next_action"], "review_missing_or_invalid_files"
        )

    def test_unreadable_frame_metadata_never_counts_as_complete(self):
        directory = self.frames()
        original_stat = os.stat

        def deny_frame(path, *args, **kwargs):
            if path == "frame_0002.png":
                raise PermissionError("fixture")
            return original_stat(path, *args, **kwargs)

        with patch("os.stat", side_effect=deny_frame):
            result = self.sequence(directory)
        self.assertEqual(result["status"], "incomplete")
        self.assertEqual(result["invalid_count"], 1)
        self.assertEqual(result["invalid_sample"], [2])

    def test_numbered_sequence_is_generic_and_respects_inclusive_start(self):
        for number in range(3):
            (self.root / f"chunk_{number}.dat").write_bytes(b"fixture")
        result = self.inspect(
            filename_pattern="chunk_%d.dat", start_number=0, end_number=2
        )
        self.assertEqual(result["sequence"]["status"], "complete")
        self.assertEqual(result["sequence"]["present_count"], 3)
        self.assertFalse(result["directory"]["write_test_performed"])

    def test_traversal_and_pattern_injection_are_not_scanned(self):
        for operand in ("../outside", "output/../../outside"):
            with self.subTest(operand=operand):
                result = self.inspect(directory=operand)
                self.assertEqual(
                    result["directory"]["status"], "outside_workspace"
                )
        for pattern in (
            "../%04d.png",
            "%s.png",
            "%04d/%04d.png",
            "%d\x00.png",
        ):
            with self.subTest(pattern=pattern):
                result = self.inspect(
                    directory=str(self.root),
                    filename_pattern=pattern,
                    end_number=720,
                )
                self.assertEqual(
                    result["sequence"]["status"], "invalid_request"
                )

    def test_sequence_bounds_and_diagnostic_output_are_bounded(self):
        result = self.sequence(self.root)
        self.assertEqual(result["missing_count"], 720)
        self.assertLessEqual(len(result["missing_sample"]), 20)
        self.assertEqual(
            self.inspect(
                directory=str(self.root),
                filename_pattern="%04d.png",
                end_number=100000000,
            )["sequence"]["status"],
            "invalid_request",
        )

    def test_storage_contract_is_reported_without_creating_or_granting_roots(
        self,
    ):
        self.environment.update(
            {
                "EIGENT_RUNTIME_DIR": str(self.root.parent / "toolchains"),
                "EIGENT_CACHE_DIR": str(self.root.parent / "cache"),
                "EIGENT_INTERMEDIATE_DIR": str(
                    self.root.parent / "intermediates"
                ),
                "PRIVATE_SECRET": "do not expose",
            }
        )
        result = self.inspect()
        for key in (
            "EIGENT_RUNTIME_DIR",
            "EIGENT_CACHE_DIR",
            "EIGENT_INTERMEDIATE_DIR",
        ):
            self.assertEqual(
                result["storage"][key]["status"], "configured_uninspected"
            )
            self.assertFalse(Path(self.environment[key]).exists())
        self.assertNotIn("PRIVATE_SECRET", json.dumps(result))
        self.assertNotIn("do not expose", json.dumps(result))


class FakeWindowsDirectories:
    """Stands in for CreateFileW and GetFileInformationByHandleEx.

    Opening a path behaves like FILE_FLAG_OPEN_REPARSE_POINT: a symlink is
    opened itself and reported with the symlink reparse tag.
    """

    SYMLINK_TAG = 0xA000000C
    CLOUD_TAG = 0x9000601A

    def __init__(self):
        self.handles = {}
        self.opened = []
        self.cloud = set()
        self.became_links = set()
        self._next = 100

    def open_directory(self, path):
        os.lstat(path)
        self._next += 1
        self.handles[self._next] = Path(path)
        self.opened.append(Path(path))
        return self._next

    def attribute_tag(self, handle):
        path = self.handles[handle]
        info = os.lstat(path)
        attributes = 0x10 if stat.S_ISDIR(info.st_mode) else 0x80
        tag = 0
        if stat.S_ISLNK(info.st_mode) or path in self.became_links:
            attributes, tag = attributes | 0x400, self.SYMLINK_TAG
        elif path in self.cloud:
            attributes, tag = attributes | 0x400, self.CLOUD_TAG
        return attributes, tag

    def close(self, handle):
        del self.handles[handle]


@unittest.skipUnless(os.name == "posix", "uses POSIX symlinks as fixtures")
class WindowsPreflightTests(unittest.TestCase):
    """The Windows walk and PATHEXT rules, with the Win32 calls faked."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="eigent-preflight-")
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name).resolve() / "Space with spaces"
        self.root.mkdir()
        self.worker_bin = self.root / "worker bin"
        self.worker_bin.mkdir()
        self.module = load_preflight_module()
        self.kernel = FakeWindowsDirectories()
        for name, value in (
            ("_WINDOWS", True),
            ("_HAS_SCOPED_DIRECTORY_FDS", False),
            ("_extended_path", str),
            ("_open_windows_directory", self.kernel.open_directory),
            ("_windows_attribute_tag", self.kernel.attribute_tag),
            ("_close_windows_handle", self.kernel.close),
        ):
            patcher = patch.object(self.module, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def inspect(self, **kwargs):
        with patch("subprocess.Popen", side_effect=AssertionError("spawn")):
            return self.module.inspect_toolchain(
                working_directory=self.root,
                worker_environment=kwargs.pop(
                    "worker_environment", {"PATH": str(self.worker_bin)}
                ),
                commands=kwargs.pop("commands", []),
                **kwargs,
            )

    def frames(self, count=5):
        directory = self.root / "output" / "resume frames"
        directory.mkdir(parents=True)
        for number in range(1, count + 1):
            (directory / f"frame_{number:04d}.png").write_bytes(b"fixture")
        return directory

    def test_workspace_is_ready_instead_of_unsupported(self):
        # HQ-272: every Windows probe used to answer unsupported_platform,
        # which a Workforce Agent read as an unusable Space folder.
        result = self.inspect()
        self.assertEqual(
            result["directory"],
            {
                "status": "ready",
                "path": str(self.root),
                "write_test_performed": False,
            },
        )
        self.assertEqual(self.kernel.handles, {})

    def test_sequence_scan_holds_every_directory_on_the_walk(self):
        directory = self.frames()
        held = []
        original_stat = os.stat

        def record(path, *args, **kwargs):
            held.append(sorted(self.kernel.handles.values()))
            return original_stat(path, *args, **kwargs)

        with patch("os.stat", side_effect=record):
            result = self.inspect(
                directory=str(directory),
                filename_pattern="frame_%04d.png",
                end_number=5,
            )
        self.assertEqual(result["sequence"]["status"], "complete")
        self.assertEqual(result["sequence"]["present_count"], 5)
        self.assertEqual(
            self.kernel.opened,
            [self.root, self.root / "output", directory],
        )
        self.assertEqual(
            held, [sorted([self.root, self.root / "output", directory])] * 5
        )
        self.assertEqual(self.kernel.handles, {})

    def test_link_on_the_walk_is_rejected_and_not_followed(self):
        outside = self.root.parent / "outside frames"
        outside.mkdir()
        (outside / "frame_0001.png").write_bytes(b"secret")
        (self.root / "resume").symlink_to(outside, target_is_directory=True)
        result = self.inspect(
            directory="resume/inner",
            filename_pattern="frame_%04d.png",
            end_number=1,
        )
        self.assertEqual(result["directory"]["status"], "symlink_rejected")
        self.assertEqual(result["sequence"], {"status": "not_inspected"})
        self.assertNotIn(outside / "inner", self.kernel.opened)
        self.assertEqual(self.kernel.handles, {})

    def test_directory_turned_into_a_link_during_the_scan_is_discarded(self):
        directory = self.frames()
        original_stat = os.stat

        def convert(path, *args, **kwargs):
            if str(path).endswith("frame_0001.png"):
                self.kernel.became_links.add(directory)
            return original_stat(path, *args, **kwargs)

        with patch("os.stat", side_effect=convert):
            result = self.inspect(
                directory=str(directory),
                filename_pattern="frame_%04d.png",
                end_number=5,
            )
        self.assertEqual(result["directory"]["status"], "symlink_rejected")
        self.assertEqual(result["sequence"], {"status": "not_inspected"})
        self.assertEqual(self.kernel.handles, {})

    def test_cloud_placeholder_directory_is_not_a_link(self):
        directory = self.frames()
        self.kernel.cloud.update({self.root, directory})
        result = self.inspect(
            directory=str(directory),
            filename_pattern="frame_%04d.png",
            end_number=5,
        )
        self.assertEqual(result["directory"]["status"], "ready")
        self.assertEqual(result["sequence"]["status"], "complete")

    def test_missing_directory_and_file_on_the_walk(self):
        (self.root / "notes.txt").write_text("fixture")
        self.assertEqual(
            self.inspect(directory="output/resume_frames")["directory"],
            {"status": "missing"},
        )
        self.assertEqual(
            self.inspect(directory="notes.txt")["directory"],
            {"status": "not_directory"},
        )
        self.assertEqual(self.kernel.handles, {})

    def test_stream_names_are_not_paths(self):
        self.assertEqual(
            self.inspect(directory="output:hidden")["directory"]["status"],
            "invalid_path",
        )
        self.assertEqual(
            self.inspect(filename_pattern="frame:%04d.png", end_number=5)[
                "sequence"
            ]["status"],
            "invalid_request",
        )
        self.assertEqual(self.kernel.opened, [self.root])

    def test_path_lookup_follows_pathext_order(self):
        (self.worker_bin / "python.exe").write_text("never run")
        (self.worker_bin / "python.cmd").write_text("never run")
        (self.worker_bin / "ffmpeg").write_text("no extension: not run")
        (self.worker_bin / "ffmpeg").chmod(0o755)
        later_bin = self.root / "later bin"
        later_bin.mkdir()
        (later_bin / "uv.exe").write_text("never run")
        environment = {
            "PATH": f'"{self.worker_bin}"' + os.pathsep + str(later_bin),
            "PATHEXT": ".COM;.EXE;.BAT;.CMD",
        }
        result = self.inspect(
            commands=["python", "python.cmd", "ffmpeg", "uv"],
            worker_environment=environment,
        )
        self.assertEqual(
            [
                (item["status"], item.get("path"))
                for item in result["commands"]
            ],
            [
                ("found_on_worker_path", str(self.worker_bin / "python.exe")),
                ("found_on_worker_path", str(self.worker_bin / "python.cmd")),
                ("not_found", None),
                ("found_on_worker_path", str(later_bin / "uv.exe")),
            ],
        )

    def test_store_alias_is_found_with_a_note(self):
        alias = self.worker_bin / "python.exe"
        alias.write_text("never run")
        original_lstat = os.lstat

        def tagged(path, *args, **kwargs):
            info = original_lstat(path, *args, **kwargs)
            if Path(path) == alias:
                return SimpleNamespace(
                    st_mode=info.st_mode,
                    st_file_attributes=0x400,
                    st_reparse_tag=0x8000001B,
                )
            return info

        with patch("os.lstat", side_effect=tagged):
            command = self.inspect(commands=["python"])["commands"][0]
        self.assertEqual(command["status"], "found_on_worker_path")
        self.assertEqual(command["path"], str(alias))
        self.assertIn("Microsoft Store placeholder", command["note"])
        self.assertNotIn(
            "note", self.inspect(commands=["python"])["commands"][0]
        )

    def test_pathext_comes_from_the_worker_with_a_safe_default(self):
        (self.worker_bin / "tool.py").write_text("never run")
        (self.worker_bin / "tool.exe").write_text("never run")
        found = self.inspect(
            commands=["tool"],
            worker_environment={
                "PATH": str(self.worker_bin),
                "PATHEXT": ".PY;.EXE",
            },
        )["commands"][0]
        self.assertEqual(found["path"], str(self.worker_bin / "tool.py"))
        default = self.inspect(
            commands=["tool"],
            worker_environment={
                "PATH": str(self.worker_bin),
                "PATHEXT": "junk\x00",
            },
        )["commands"][0]
        self.assertEqual(default["path"], str(self.worker_bin / "tool.exe"))

    def test_explicit_workspace_command_uses_pathext(self):
        (self.worker_bin / "a tool.cmd").write_text("never run")
        (self.worker_bin / "readme").write_text("not a program")
        result = self.inspect(
            commands=["worker bin/a tool", "worker bin/readme"],
        )
        self.assertEqual(
            [
                (item["status"], item.get("path"))
                for item in result["commands"]
            ],
            [
                ("found_in_workspace", str(self.worker_bin / "a tool.cmd")),
                ("not_executable", None),
            ],
        )
        self.assertEqual(self.kernel.handles, {})


class ReparsePointTests(unittest.TestCase):
    def test_only_name_surrogates_count_as_links(self):
        module = load_preflight_module()
        regular = stat.S_IFREG | 0o644
        cases = {
            "plain file": (regular, 0, 0, False),
            "symlink mode": (stat.S_IFLNK | 0o777, 0, 0, True),
            "junction": (stat.S_IFDIR, 0x400, 0xA0000003, True),
            "symlink tag": (regular, 0x400, 0xA000000C, True),
            "OneDrive placeholder": (regular, 0x400, 0x9000601A, False),
            "deduplicated file": (regular, 0x400, 0x80000013, False),
        }
        for name, (mode, attributes, tag, expected) in cases.items():
            with self.subTest(name=name):
                info = SimpleNamespace(
                    st_mode=mode,
                    st_file_attributes=attributes,
                    st_reparse_tag=tag,
                )
                self.assertIs(module._is_link(info), expected)
        unknown = SimpleNamespace(st_mode=regular, st_file_attributes=0x400)
        self.assertTrue(module._is_link(unknown))


@unittest.skipUnless(os.name == "nt", "real Windows directories")
class RealWindowsPreflightTests(unittest.TestCase):
    """Run on Windows; the Linux CI covers the same rules with fakes."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="eigent-preflight-")
        self.addCleanup(self.temp.cleanup)
        self.module = load_preflight_module()
        # Cleanups run last-in first-out: remove the deep fixture through the
        # \\?\ form first, since MAX_PATH usually still applies on Windows.
        self.addCleanup(
            shutil.rmtree,
            self.module._extended_path(Path(self.temp.name)),
            ignore_errors=True,
        )
        self.root = Path(self.temp.name).resolve() / "Space with spaces"
        self.root.mkdir()

    def inspect(self, **kwargs):
        return self.module.inspect_toolchain(
            working_directory=self.root,
            worker_environment=kwargs.pop("worker_environment", {}),
            commands=kwargs.pop("commands", []),
            **kwargs,
        )

    def deep_frames(self):
        directory = self.root
        while len(str(directory)) < 300:
            directory = directory / ("nested folder " + "x" * 30)
        directory = directory / "frames"
        os.makedirs(self.module._extended_path(directory))
        for number in range(1, 4):
            with open(
                self.module._extended_path(
                    directory / f"frame_{number:04d}.png"
                ),
                "wb",
            ) as handle:
                handle.write(b"fixture")
        return directory

    def test_workspace_and_deep_sequence_are_inspected(self):
        self.assertEqual(self.inspect()["directory"]["status"], "ready")
        directory = self.deep_frames()
        result = self.inspect(
            directory=str(directory),
            filename_pattern="frame_%04d.png",
            end_number=3,
        )
        self.assertEqual(result["directory"]["status"], "ready")
        self.assertEqual(result["sequence"]["status"], "complete")
        self.assertEqual(result["sequence"]["present_count"], 3)

    def test_junction_is_rejected(self):
        import _winapi

        outside = self.root.parent / "outside frames"
        outside.mkdir()
        (outside / "frame_0001.png").write_bytes(b"secret")
        _winapi.CreateJunction(str(outside), str(self.root / "resume"))
        result = self.inspect(
            directory="resume", filename_pattern="frame_%04d.png", end_number=1
        )
        self.assertEqual(result["directory"]["status"], "symlink_rejected")
        self.assertEqual(result["sequence"], {"status": "not_inspected"})

    def test_held_directory_cannot_be_renamed_during_the_scan(self):
        directory = self.root / "frames"
        directory.mkdir()
        for number in range(1, 4):
            (directory / f"frame_{number:04d}.png").write_bytes(b"fixture")
        refused = []
        original_stat = os.stat

        def try_rename(path, *args, **kwargs):
            if str(path).endswith("frame_0001.png"):
                try:
                    os.rename(directory, self.root / "moved")
                except PermissionError as error:
                    refused.append(error)
            return original_stat(path, *args, **kwargs)

        with patch("os.stat", side_effect=try_rename):
            result = self.inspect(
                directory="frames",
                filename_pattern="frame_%04d.png",
                end_number=3,
            )
        self.assertEqual(len(refused), 1)
        self.assertEqual(result["sequence"]["status"], "complete")
        os.rename(directory, self.root / "moved")

    def test_windows_names_and_anchors(self):
        drive = self.root.drive
        for operand, status in (
            (drive + "frames", "outside_workspace"),
            ("\\frames", "outside_workspace"),
            ("frames:stream", "invalid_path"),
            ("CON", "missing"),
        ):
            with self.subTest(operand=operand):
                self.assertEqual(
                    self.inspect(directory=operand)["directory"]["status"],
                    status,
                )

    def test_commands_are_found_through_pathext(self):
        worker_bin = self.root / "worker bin"
        worker_bin.mkdir()
        (worker_bin / "tool.exe").write_bytes(b"never run")
        environment = {"PATH": str(worker_bin), "PATHEXT": ".COM;.EXE"}
        result = self.inspect(
            commands=["tool", "worker bin\\tool", "missing"],
            worker_environment=environment,
        )
        self.assertEqual(
            [
                (item["status"], item.get("path"))
                for item in result["commands"]
            ],
            [
                ("found_on_worker_path", str(worker_bin / "tool.exe")),
                ("found_in_workspace", str(worker_bin / "tool.exe")),
                ("not_found", None),
            ],
        )


class PreflightPromptTests(unittest.TestCase):
    def test_terminal_agents_are_guided_to_preflight_and_confirm_changes(self):
        prompts = runpy.run_path(
            str(Path(__file__).resolve().parents[4] / "app/agent/prompt.py")
        )
        for name in (
            "SINGLE_AGENT_SYS_PROMPT",
            "DEVELOPER_SYS_PROMPT",
            "MULTI_MODAL_SYS_PROMPT",
            "DOCUMENT_SYS_PROMPT",
            "SOCIAL_MEDIA_SYS_PROMPT",
        ):
            with self.subTest(name=name):
                prompt = " ".join(prompts[name].split())
                self.assertIn("terminal_preflight", prompt)
                self.assertIn("explicit user confirmation", prompt)
                self.assertIn("EIGENT_INTERMEDIATE_DIR", prompt)
                self.assertIn("output/resume_frames", prompt)
                self.assertNotIn("access files from any place", prompt)
                prompts[name].format(
                    working_directory="/isolated/Space with spaces",
                    platform_system="Darwin",
                    platform_machine="arm64",
                    now_str="2026-09-12",
                )

    def test_developer_does_not_claim_root_or_mandate_installs(self):
        prompts = runpy.run_path(
            str(Path(__file__).resolve().parents[4] / "app/agent/prompt.py")
        )
        prompt = prompts["DEVELOPER_SYS_PROMPT"]
        for unsafe in (
            "root-level access",
            "MUST install",
            "If a tool is missing, install it",
            "Automate Confirmation",
            "access files from any place",
        ):
            self.assertNotIn(unsafe, prompt)


if __name__ == "__main__":
    unittest.main()
