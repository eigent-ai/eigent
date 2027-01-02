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
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier
from types import SimpleNamespace
from unittest.mock import MagicMock

from app import artifacts
from app.run_journal import SQLiteRunJournal
from app.run_journal.models import RunEventDraft


def test_managed_space_changes_enter_durable_project_output_lane(
    monkeypatch, tmp_path
):
    eigent_root = tmp_path / "eigent"
    working_root = eigent_root / "user_42" / "space_alpha"
    output_root = tmp_path / "run-output"
    terminal_root = working_root / "terminal_logs"
    working_root.mkdir(parents=True)
    output_root.mkdir()
    terminal_root.mkdir()

    old_local_file = working_root / "private-before-run.txt"
    generated_report = working_root / "report.csv"
    internal_todo = working_root / "todo.md"
    internal_terminal_log = terminal_root / "session.log"
    old_local_file.write_text("private", encoding="utf-8")
    generated_report.write_text("a,b\n1,2\n", encoding="utf-8")
    internal_todo.write_text("internal", encoding="utf-8")
    internal_terminal_log.write_text("internal", encoding="utf-8")
    os.utime(old_local_file, (10, 10))
    for path in (generated_report, internal_todo, internal_terminal_log):
        os.utime(path, (30, 30))

    monkeypatch.setattr(Path, "home", lambda: tmp_path)
    snapshot = SimpleNamespace(
        task_id="run-1",
        project_id="project-1",
        space_id="space_alpha",
        user_id="42",
        task_output_root=str(output_root),
        working_directory=str(working_root),
        task_start_time=20,
        artifact_manifest=None,
    )
    policy = artifacts._working_root_upload_policy(  # noqa: SLF001
        snapshot,
        email="owner@example.test",
        user_id="42",
    )

    result = artifacts.discover_task_changed_files(
        snapshot,
        modification_windows=((20, 40),),
        working_root_upload_policy=policy,
    )

    by_path = {item["relativePath"]: item for item in result.artifacts}
    assert "private-before-run.txt" not in by_path
    assert by_path["report.csv"]["uploadPolicy"] == "agent_generated"
    assert by_path["todo.md"]["uploadPolicy"] == "metadata_only"
    assert (
        by_path["terminal_logs/session.log"]["uploadPolicy"] == "metadata_only"
    )

    journal = SQLiteRunJournal(tmp_path / "journal.sqlite3")
    try:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        artifacts.record_artifact_manifest(
            journal,
            run_id="run-1",
            project_id="project-1",
            artifacts=result.artifacts,
        )
        journal.append_event(
            "run-1",
            artifacts.RunEventDraft(
                event_id="run-1-completed",
                event_type="run.completed",
                payload={},
            ),
        )

        uploads = journal.claim_ready_artifact_uploads(now=float("inf"))

        assert [item.filename for item in uploads] == ["report.csv"]
        assert uploads[0].relative_path == "report.csv"
    finally:
        journal.close()


def test_user_bound_folder_changes_remain_metadata_only(tmp_path):
    working_root = tmp_path / "user-selected-folder"
    output_root = tmp_path / "run-output"
    working_root.mkdir()
    output_root.mkdir()
    report = working_root / "report.csv"
    report.write_text("a,b\n1,2\n", encoding="utf-8")

    result = artifacts.discover_task_changed_files(
        SimpleNamespace(
            task_output_root=str(output_root),
            working_directory=str(working_root),
            task_start_time=0,
        )
    )

    assert result.artifacts == [
        {
            "filename": "report.csv",
            "path": str(report.resolve()),
            "relativePath": "report.csv",
            "changeType": "changed",
            "size": report.stat().st_size,
            "modifiedAt": report.stat().st_mtime * 1000,
            "supportsRanges": True,
            "uploadPolicy": "metadata_only",
        }
    ]


def test_finalize_rescans_non_terminal_run_and_reuses_terminal_manifest(
    monkeypatch, tmp_path
):
    output_root = tmp_path / "output"
    workspace_root = tmp_path / "workspace"
    output_root.mkdir()
    workspace_root.mkdir()
    generated = output_root / "report.csv"
    generated.write_text("a,b\n1,2\n", encoding="utf-8")
    changed = workspace_root / "notes.md"
    changed.write_text("updated", encoding="utf-8")

    journal = SQLiteRunJournal(tmp_path / "journal.sqlite3")
    try:
        run = journal.ensure_run(run_id="run-1", project_id="project-1")
        snapshot = SimpleNamespace(
            task_id="run-1",
            project_id="project-1",
            task_output_root=str(output_root),
            working_directory=str(workspace_root),
            task_start_time=0,
            artifact_manifest=None,
            user_id="user-1",
        )
        resolver = MagicMock()
        resolver.store.find_snapshot.return_value = (
            "user_user-1",
            snapshot,
        )
        monkeypatch.setattr(
            artifacts, "get_workspace_resolver", lambda: resolver
        )

        first = artifacts.finalize_run_artifacts(journal, run)
        resumed = output_root / "resumed.txt"
        resumed.write_text(
            "created after the first manifest", encoding="utf-8"
        )
        second = artifacts.finalize_run_artifacts(journal, run)
        journal.append_event(
            "run-1",
            artifacts.RunEventDraft(
                event_id="run-1-completed",
                event_type="run.completed",
                payload={"artifact_manifest_event_id": second.event_id},
            ),
        )
        third = artifacts.finalize_run_artifacts(journal, run)
        events = journal.list_events("run-1")

        assert first.event_id != second.event_id
        assert second.event_id == third.event_id
        assert first.payload["artifact_count"] == 2
        assert second.payload["artifact_count"] == 3
        assert {event.event_type for event in events} >= {
            "artifact.created",
            "artifact.modified",
            "artifact.manifest.finalized",
            "run.completed",
        }
        assert second.payload["scan_status"] == "complete"
        assert {
            artifact["uploadPolicy"]
            for artifact in second.payload["artifacts"]
        } == {"agent_generated", "metadata_only"}
        assert resolver.store.freeze_artifact_manifest.call_count == 2
    finally:
        journal.close()


def test_finalize_records_explicit_unavailable_manifest_without_workspace(
    monkeypatch, tmp_path
):
    journal = SQLiteRunJournal(tmp_path / "journal.sqlite3")
    try:
        run = journal.ensure_run(run_id="run-1", project_id="project-1")
        resolver = MagicMock()
        resolver.store.find_snapshot.return_value = None
        monkeypatch.setattr(
            artifacts, "get_workspace_resolver", lambda: resolver
        )

        manifest = artifacts.finalize_run_artifacts(journal, run)

        assert manifest.event_type == "artifact.manifest.finalized"
        assert manifest.payload == {
            "artifacts": [],
            "artifact_count": 0,
            "scan_status": "workspace_unavailable",
            "truncated": False,
            "manifest_digest": manifest.payload["manifest_digest"],
        }
    finally:
        journal.close()


def test_artifact_manifest_uses_explicit_file_step_correlation(tmp_path):
    journal = SQLiteRunJournal(tmp_path / "journal.sqlite3")
    try:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        journal.append_event(
            "run-1",
            RunEventDraft(
                event_id="file-written-1",
                event_type="file.written",
                payload={
                    "relative_path": "reports/final.md",
                    "step_id": "stp-write-report",
                },
            ),
        )

        manifest = artifacts.record_artifact_manifest(
            journal,
            run_id="run-1",
            project_id="project-1",
            artifacts=[
                {
                    "filename": "final.md",
                    "path": "/workspace/reports/final.md",
                    "relativePath": "reports/final.md",
                    "changeType": "generated",
                }
            ],
        )

        artifact = next(
            event
            for event in journal.list_events("run-1")
            if event.event_type == "artifact.created"
        )
        assert artifact.payload["step_id"] == "stp-write-report"
        assert artifact.payload["semantic"]["correlation"]["step_id"] == (
            "stp-write-report"
        )
        assert manifest.payload["artifacts"][0]["step_id"] == (
            "stp-write-report"
        )
    finally:
        journal.close()


def test_concurrent_manifest_finalization_commits_one_authoritative_barrier(
    tmp_path,
):
    journal = SQLiteRunJournal(tmp_path / "journal.sqlite3")
    barrier = Barrier(2)
    try:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        journal.append_event(
            "run-1",
            artifacts.RunEventDraft(
                event_id="run-1-completed",
                event_type="run.completed",
                payload={},
            ),
        )

        def finalize(filename: str):
            barrier.wait()
            return artifacts.record_artifact_manifest(
                journal,
                run_id="run-1",
                project_id="project-1",
                artifacts=[
                    {
                        "filename": filename,
                        "path": f"/workspace/{filename}",
                        "relativePath": filename,
                        "changeType": "generated",
                    }
                ],
            )

        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(finalize, ("first.txt", "second.txt")))

        events = journal.list_events("run-1")
        manifests = [
            event
            for event in events
            if event.event_type == "artifact.manifest.finalized"
        ]
        assert len(manifests) == 1
        assert len(events) == 3
        assert {result.event_id for result in results} == {
            manifests[0].event_id
        }
    finally:
        journal.close()


def test_success_terminal_pins_latest_manifest_observed_inside_transaction(
    tmp_path,
):
    journal = SQLiteRunJournal(tmp_path / "journal.sqlite3")
    try:
        journal.ensure_run(run_id="run-1", project_id="project-1")
        stale = artifacts.record_artifact_manifest(
            journal,
            run_id="run-1",
            project_id="project-1",
            artifacts=[
                {
                    "filename": "first.txt",
                    "path": "/workspace/first.txt",
                    "relativePath": "first.txt",
                    "changeType": "generated",
                }
            ],
        )
        latest = artifacts.record_artifact_manifest(
            journal,
            run_id="run-1",
            project_id="project-1",
            artifacts=[
                {
                    "filename": "second.txt",
                    "path": "/workspace/second.txt",
                    "relativePath": "second.txt",
                    "changeType": "generated",
                }
            ],
        )

        _, terminal = journal.complete_successful_run(
            "run-1",
            assistant_final=artifacts.RunEventDraft(
                event_id="assistant-final:run-1",
                event_type="assistant.final",
                payload={"message": "done"},
            ),
            terminal=artifacts.RunEventDraft(
                event_id="run-1-completed",
                event_type="run.completed",
                payload={"reason": "completed"},
            ),
            artifact_manifest=stale,
            expected_project_id="project-1",
        )

        assert stale.event_id != latest.event_id
        assert (
            terminal.payload["artifact_manifest_event_id"] == latest.event_id
        )
        assert terminal.payload["artifact_count"] == 1
    finally:
        journal.close()


def test_discovery_marks_exact_result_cap_as_partial(tmp_path):
    output_root = tmp_path / "output"
    output_root.mkdir()
    for name in ("a.txt", "b.txt"):
        (output_root / name).write_text(name, encoding="utf-8")
    snapshot = SimpleNamespace(
        task_output_root=str(output_root),
        working_directory=str(output_root),
        task_start_time=0,
    )

    result = artifacts.discover_task_changed_files(snapshot, max_entries=1)

    assert len(result.artifacts) == 1
    assert result.scan_status == "partial"
    assert result.truncated is True


def test_render_task_retains_more_than_500_files_through_durable_manifest(
    tmp_path,
):
    output_root = tmp_path / "output"
    output_root.mkdir()
    for index in range(620):
        (output_root / f"frame-{index:04}.txt").write_text(
            "frame", encoding="utf-8"
        )
    snapshot = SimpleNamespace(
        task_output_root=str(output_root),
        working_directory=str(output_root),
        task_start_time=0,
    )
    result = artifacts.discover_task_changed_files(snapshot)
    assert len(result.artifacts) == 620
    assert result.scan_status == "complete"
    assert result.truncated is False
    journal = SQLiteRunJournal(tmp_path / "journal.sqlite3")
    try:
        journal.ensure_run(run_id="render", project_id="project")
        manifest = artifacts.record_artifact_manifest(
            journal,
            run_id="render",
            project_id="project",
            artifacts=result.artifacts,
            scan_status=result.scan_status,
            truncated=result.truncated,
        )
        assert manifest.payload["artifact_count"] == 620
        assert (
            len(
                journal.get_run_artifact_manifest_event("render").payload[
                    "artifacts"
                ]
            )
            == 620
        )
        assert manifest.payload["scan_status"] == "complete"
    finally:
        journal.close()


def test_manifest_byte_budget_retains_deliverables_before_frames(tmp_path):
    output_root = tmp_path / "output"
    frames = output_root / "a-frames"
    finals = output_root / "z-final"
    frames.mkdir(parents=True)
    finals.mkdir()
    for index in range(1000):
        (frames / f"frame-{index:04}.txt").write_text("frame")
    for name in ("movie.mp4", "scene.blend"):
        (finals / name).write_bytes(b"synthetic deliverable")

    result = artifacts.discover_task_changed_files(
        SimpleNamespace(
            task_output_root=str(output_root),
            working_directory=str(output_root),
            task_start_time=0,
        )
    )
    assert len(result.artifacts) == 1002
    assert result.scan_status == "complete"

    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        journal.ensure_run(run_id="render", project_id="project")
        manifest = artifacts.record_artifact_manifest(
            journal,
            run_id="render",
            project_id="project",
            artifacts=result.artifacts,
            scan_status=result.scan_status,
            truncated=result.truncated,
        )
        paths = [
            item["relativePath"] for item in manifest.payload["artifacts"]
        ]
        deliverables = {"z-final/movie.mp4", "z-final/scene.blend"}
        assert deliverables <= set(paths)
        assert paths == sorted(paths)
        assert 2 < manifest.payload["artifact_count"] < 1002
        assert manifest.payload["scan_status"] == "partial"
        assert manifest.payload["truncated"] is True
        assert (
            artifacts._canonical_size(manifest.payload)
            <= artifacts.MAX_ARTIFACT_MANIFEST_BYTES
        )
        assert deliverables == {
            event.payload["relativePath"]
            for event in journal.list_events("render")
            if event.event_type in {"artifact.created", "artifact.modified"}
            and event.payload.get("artifactRole") == "deliverable"
        }
        assert journal.get_run_artifact_manifest_event("render").payload == (
            manifest.payload
        )


def test_artifact_manifest_is_bounded_below_frontend_event_limit(tmp_path):
    journal = SQLiteRunJournal(tmp_path / "journal.sqlite3")
    try:
        journal.ensure_run(run_id="large-render", project_id="project")
        values = [
            {
                "filename": f"frame-{index:04}.txt",
                "relativePath": (
                    f"frames/{index:04}-" + ("long-name-" * 20) + ".txt"
                ),
                "path": str(tmp_path / f"frame-{index:04}.txt"),
                "changeType": "generated",
                "size": 5,
                "modifiedAt": 1_000,
                "uploadPolicy": "agent_generated",
            }
            for index in range(2_000)
        ]
        manifest = artifacts.record_artifact_manifest(
            journal,
            run_id="large-render",
            project_id="project",
            artifacts=values,
        )

        assert manifest.payload["artifact_count"] < len(values)
        assert manifest.payload["scan_status"] == "partial"
        assert manifest.payload["truncated"] is True
        assert artifacts._canonical_size(manifest.payload) < 245 * 1024
    finally:
        journal.close()


def test_finalize_shares_one_deadline_across_direct_and_git_scans(
    monkeypatch, tmp_path
):
    run = SimpleNamespace(
        run_id="run-1", project_id="project-1", status="running"
    )
    snapshot = SimpleNamespace(
        task_id="run-1",
        project_id="project-1",
        task_output_root=str(tmp_path),
        working_directory=str(tmp_path),
        task_start_time=0,
        artifact_manifest=None,
        user_id="user-1",
    )
    journal = MagicMock()
    journal._connection.execute.return_value.fetchone.return_value = None
    journal.get_run_artifact_manifest_event.return_value = None
    journal.get_run.return_value = run
    resolver = MagicMock()
    resolver.store.find_snapshot.return_value = ("user_user-1", snapshot)
    monkeypatch.setattr(artifacts, "get_workspace_resolver", lambda: resolver)
    monkeypatch.setattr(
        artifacts,
        "task_modification_windows",
        lambda *args: (((0.0, None),), False),
    )
    deadlines = []

    def discover(*args, deadline=None, **kwargs):
        deadlines.append(deadline)
        return artifacts.ArtifactScanResult([], "complete", False)

    def git_scan(*args, deadline=None, **kwargs):
        deadlines.append(deadline)
        return None

    monkeypatch.setattr(artifacts, "discover_task_changed_files", discover)
    monkeypatch.setattr(artifacts, "_git_run_changed_artifacts", git_scan)
    manifest = SimpleNamespace(event_id="manifest")
    monkeypatch.setattr(
        artifacts, "record_artifact_manifest", lambda *args, **kwargs: manifest
    )

    assert artifacts.finalize_run_artifacts(journal, run) is manifest
    assert len(deadlines) == 2
    assert deadlines[0] is not None
    assert deadlines[0] == deadlines[1]


def test_git_artifacts_keep_every_change_and_classify_in_batches(
    monkeypatch, tmp_path
):
    changes = []
    for index in range(620):
        name = f"frame-{index:04}.txt"
        (tmp_path / name).write_text("frame", encoding="utf-8")
        changes.append(SimpleNamespace(relative_path=name, status="A"))
    journal = MagicMock()
    journal._connection.execute.return_value.fetchone.return_value = None
    journal.get_run_git_materialization.return_value = SimpleNamespace(
        workspace_base_commit="base",
        promoted_commit="target",
        materialization_state="promoted",
        repository_id="repo",
    )
    journal.get_git_repository.return_value = SimpleNamespace(
        root_path=str(tmp_path)
    )
    journal.get_project_git_state.return_value = SimpleNamespace(
        pending_apply=False
    )
    monkeypatch.setattr(
        artifacts.GitBackend,
        "changed_paths_between",
        lambda *args, **kwargs: changes,
    )
    batches = []

    def classify(paths):
        batches.append(len(paths))
        assert len(paths) <= artifacts.WORKSPACE_PATH_LIMIT
        return set(paths)

    monkeypatch.setattr(
        artifacts, "_artifact_path_filter", lambda root, **kwargs: classify
    )
    result = artifacts._git_run_changed_artifacts(
        journal, SimpleNamespace(run_id="render", project_id="project")
    )
    assert result is not None
    assert len(result.artifacts) == 620
    assert batches == [500, 120]
    assert result.scan_status == "complete"
    assert result.truncated is False


def test_cancel_after_recovery_preserves_outputs_after_last_heartbeat(
    monkeypatch, tmp_path
):
    output = tmp_path / "output"
    workspace = tmp_path / "workspace"
    output.mkdir()
    workspace.mkdir()
    note = workspace / "note.md"
    note.write_text("saved output")
    os.utime(note, (30, 30))
    snapshot = SimpleNamespace(
        task_id="run-1",
        project_id="project-1",
        task_output_root=str(output),
        working_directory=str(workspace),
        task_start_time=10,
        artifact_manifest=None,
        user_id="user-1",
    )
    resolver = MagicMock()
    resolver.store.find_snapshot.return_value = ("user_user-1", snapshot)
    monkeypatch.setattr(artifacts, "get_workspace_resolver", lambda: resolver)
    with SQLiteRunJournal(tmp_path / "journal.sqlite3") as journal:
        run = journal.ensure_run(run_id="run-1", project_id="project-1")
        attempt = journal.create_run_attempt(
            run.run_id,
            request_id="initial",
            reason="initial_execution",
            activate=True,
            now=10,
        )
        journal.heartbeat_attempt(attempt.attempt_id, now=12)
        recovery_manifest = artifacts.finalize_run_artifacts(journal, run)
        assert recovery_manifest.payload["artifact_count"] == 1
        journal.reconcile_startup(now=40)
        assert journal.get_run_attempt(attempt.attempt_id).ended_at == 12
        journal.request_cancel(
            run.run_id, request_id="cancel", reason="explicit_cancel", now=50
        )
        cancelled_manifest = artifacts.finalize_run_artifacts(journal, run)
        journal.complete_cancel(run.run_id, request_id="cancel", now=51)
        assert cancelled_manifest.event_id == recovery_manifest.event_id
        assert (
            journal.get_run_artifact_manifest_event(run.run_id).payload[
                "artifact_count"
            ]
            == 1
        )
