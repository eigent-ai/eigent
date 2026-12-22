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

"""The example scan scripts report where a key is without printing it."""

import json
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPTS = (
    Path(__file__).parents[3]
    / "resources"
    / "example-skills"
    / "skill-security-auditor"
    / "scripts"
)
# Joined here so that the file holds no complete key.
AWS_KEY = "AKIA" + "Q7RT" * 4
GITHUB_KEY = "ghp_" + "k3Vz" * 10
KEY_BODY = "MIIEvQIBADANBgkqhkiG"
PASSWORD = "maple-Orbit-42"


@pytest.fixture
def project(tmp_path):
    (tmp_path / "settings.py").write_text(
        "\n".join(
            [
                f'FIRST = "{AWS_KEY}"; SECOND = "{GITHUB_KEY}"',
                f'eval("{AWS_KEY}")',
                f"DEBUG = True  # {' ' * 80} {GITHUB_KEY}",
                f'PEM = "-----BEGIN PRIVATE KEY-----{KEY_BODY}"',
                "eval(user_input)",
            ]
        ),
        encoding="utf-8",
    )
    return tmp_path


def scan(project, output_format, script="scan_project.py"):
    result = subprocess.run(
        [
            sys.executable,
            str(SCRIPTS / script),
            str(project),
            "--format",
            output_format,
        ],
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert result.returncode == 1, result.stderr
    return result.stdout


@pytest.mark.parametrize("output_format", ["text", "json"])
def test_output_holds_at_most_four_characters_of_a_key(project, output_format):
    output = scan(project, output_format)

    for value in (AWS_KEY, GITHUB_KEY, KEY_BODY):
        assert value not in output
        assert value[:5] not in output
    assert "AKIA... (20 characters)" in output
    assert "ghp_... (44 characters)" in output


def test_findings_keep_rule_file_and_line(project):
    findings = json.loads(scan(project, "json"))["findings"]
    source = str((project / "settings.py").resolve())

    keys = {
        (f["rule"], f["file"], f["line"])
        for f in findings
        if f["type"] == "secret"
    }
    assert keys == {
        ("AWS Access Key ID", source, 1),
        ("GitHub Token", source, 1),
        ("AWS Access Key ID", source, 2),
        ("GitHub Token", source, 3),
        ("Private Key", source, 4),
    }


def test_other_findings_still_show_the_code(project):
    findings = json.loads(scan(project, "json"))["findings"]

    snippets = {
        f["line"]: f["snippet"]
        for f in findings
        if f["type"] == "vulnerability"
    }
    assert snippets == {
        2: "(line not shown: it contains a credential)",
        5: "eval(user_input)",
    }


@pytest.mark.parametrize("output_format", ["text", "json"])
def test_secrets_script_holds_at_most_four_characters(project, output_format):
    (project / "database.py").write_text(
        f'password = "{PASSWORD}"\nURL = "postgres://app:{PASSWORD}@db/app"\n',
        encoding="utf-8",
    )

    output = scan(project, output_format, "scan_secrets.py")

    for value in (AWS_KEY, GITHUB_KEY, KEY_BODY, PASSWORD):
        assert value not in output
        assert value[:5] not in output
    assert "AKIA... (20 characters)" in output
    assert "ghp_... (44 characters)" in output


def test_secrets_script_keeps_rule_file_and_line(project):
    (project / "database.py").write_text(
        f'password = "{PASSWORD}"\nURL = "postgres://app:{PASSWORD}@db/app"\n',
        encoding="utf-8",
    )
    findings = json.loads(scan(project, "json", "scan_secrets.py"))["findings"]
    settings = str((project / "settings.py").resolve())
    database = str((project / "database.py").resolve())

    assert {(f["type"], f["file"], f["line"]) for f in findings} == {
        ("AWS Access Key ID", settings, 1),
        ("GitHub Token", settings, 1),
        ("AWS Access Key ID", settings, 2),
        ("GitHub Token", settings, 3),
        ("Generic Private Key", settings, 4),
        ("Hardcoded Password", database, 1),
        ("Database URL with Password", database, 2),
    }
