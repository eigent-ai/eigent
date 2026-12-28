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

"""secret_key: the startup check, and the value the start scripts generate."""

import logging
import os
import pathlib
import re
import subprocess
import sys

import pytest
from dotenv import dotenv_values

from app.core.local_mode import LOCAL_SINGLE_USER_MODE_ENV
from app.core.secret_key import (
    EXAMPLE_SECRET_KEYS,
    MIN_SECRET_KEY_LENGTH,
    SECRET_KEY_ENV,
    SecretKeyError,
    require_secret_key,
    secret_key_problem,
)
from scripts.prepare_secret_key import prepare_secret_key

SERVER_ROOT = pathlib.Path(__file__).resolve().parents[1]
PLACEHOLDER = "CHANGE_THIS_TO_A_RANDOM_SECRET_KEY_USE_OPENSSL_RAND_HEX_32"
SHORT = "k7" * (MIN_SECRET_KEY_LENGTH // 2 - 1)
STRONG = "0123456789abcdef" * 4

UNUSABLE = [
    (None, "is not set"),
    ("", "is not set"),
    ("   ", "is not set"),
    ("postgres", "is an example value"),
    (" Postgres ", "is an example value"),
    ("put-your-secret-key-here", "is an example value"),
    (PLACEHOLDER, "is an example value"),
    (SHORT, "is shorter than"),
]


def _set(monkeypatch, name: str, value: str | None) -> None:
    # setenv first, so that the original value comes back after the test.
    monkeypatch.setenv(name, value or "")
    if value is None:
        monkeypatch.delenv(name)


@pytest.mark.parametrize(("value", "problem"), UNUSABLE)
@pytest.mark.parametrize("flag", [None, "", "false"])
def test_an_unusable_key_is_refused(monkeypatch, flag, value, problem):
    _set(monkeypatch, LOCAL_SINGLE_USER_MODE_ENV, flag)
    _set(monkeypatch, SECRET_KEY_ENV, value)

    with pytest.raises(SecretKeyError) as error:
        require_secret_key()

    message = str(error.value)
    assert problem in message
    assert "secret_key in server/.env" in message
    assert "secrets.token_hex(32)" in message
    if value and value.strip():
        assert value.strip() not in message


@pytest.mark.parametrize("flag", [None, "true"])
@pytest.mark.parametrize("value", [STRONG, "x" * MIN_SECRET_KEY_LENGTH])
def test_a_usable_key_is_accepted_without_a_warning(monkeypatch, caplog, flag, value):
    _set(monkeypatch, LOCAL_SINGLE_USER_MODE_ENV, flag)
    _set(monkeypatch, SECRET_KEY_ENV, value)

    with caplog.at_level(logging.WARNING):
        require_secret_key()

    assert caplog.records == []
    assert os.environ[SECRET_KEY_ENV] == value


@pytest.mark.parametrize("value", ["postgres", PLACEHOLDER, SHORT])
def test_local_mode_keeps_the_key_and_warns_once(monkeypatch, caplog, value):
    _set(monkeypatch, LOCAL_SINGLE_USER_MODE_ENV, "true")
    _set(monkeypatch, SECRET_KEY_ENV, value)

    with caplog.at_level(logging.WARNING):
        require_secret_key()

    assert len(caplog.records) == 1
    assert os.environ[SECRET_KEY_ENV] == value


@pytest.mark.parametrize("value", [None, "", "   "])
def test_local_mode_uses_a_random_key_when_it_is_empty(monkeypatch, caplog, value):
    _set(monkeypatch, LOCAL_SINGLE_USER_MODE_ENV, "true")
    keys = set()

    for _ in range(2):
        _set(monkeypatch, SECRET_KEY_ENV, value)
        with caplog.at_level(logging.WARNING):
            require_secret_key()
        keys.add(os.environ[SECRET_KEY_ENV])

    assert len(keys) == 2
    assert all(secret_key_problem(key) is None for key in keys)
    assert len(caplog.records) == 2
    assert not any(key in caplog.text for key in keys)


def test_env_example_and_compose_files_have_no_usable_key():
    assert dotenv_values(SERVER_ROOT / ".env.example")[SECRET_KEY_ENV] == ""
    for name in ("docker-compose.yml", "docker-compose.dev.yml"):
        text = (SERVER_ROOT / name).read_text(encoding="utf-8")
        assert not re.search(r"(?<![A-Za-z_])secret_key\b", text)
    assert all(key == key.lower() for key in EXAMPLE_SECRET_KEYS)


def test_the_docker_image_does_not_copy_server_env():
    # The Dockerfile builds from the repo root and copies server/ whole, and a
    # .dockerignore pattern without a folder matches the root only.
    dockerfile = (SERVER_ROOT / "Dockerfile").read_text(encoding="utf-8")
    assert re.search(r"^COPY server/ ", dockerfile, re.MULTILINE)
    ignored = (SERVER_ROOT.parent / ".dockerignore").read_text(encoding="utf-8").splitlines()
    assert "server/.env" in {line.strip() for line in ignored}


def _import_main(tmp_path, key: str, flag: str) -> subprocess.CompletedProcess:
    """Import main:api in a fresh process, as uvicorn does. Nothing is served."""
    environment = {
        **os.environ,
        "PYTHONPATH": str(SERVER_ROOT),
        "PUBLIC_DIR": str(tmp_path),
        "database_url": "postgresql://user:password@localhost:5432/unused",
        "redis_url": "redis://localhost:6379/0",
        SECRET_KEY_ENV: key,
        LOCAL_SINGLE_USER_MODE_ENV: flag,
    }
    return subprocess.run(
        [sys.executable, "-c", "from main import api; print('api ready')"],
        cwd=tmp_path,
        env=environment,
        capture_output=True,
        text=True,
        timeout=120,
    )


@pytest.mark.parametrize("key", ["postgres", "", SHORT])
def test_the_server_does_not_start_with_an_unusable_key(tmp_path, key):
    result = _import_main(tmp_path, key, "false")

    assert result.returncode == 1
    assert "api ready" not in result.stdout
    assert "Set secret_key in server/.env" in result.stderr
    assert "Traceback" not in result.stderr


@pytest.mark.parametrize(("key", "flag", "warnings"), [(STRONG, "false", 0), ("postgres", "true", 1), ("", "true", 1)])
def test_the_server_starts(tmp_path, key, flag, warnings):
    result = _import_main(tmp_path, key, flag)

    assert result.returncode == 0, result.stderr
    assert "api ready" in result.stdout
    assert result.stderr.count("Set secret_key in server/.env") == warnings


ENV_FILE = "# comment\ndebug=false\nsecret_key={key}\n# açaí 本地\nurl_prefix=/api\n"


@pytest.fixture
def env_file(tmp_path, monkeypatch) -> pathlib.Path:
    monkeypatch.setenv(LOCAL_SINGLE_USER_MODE_ENV, "false")
    return tmp_path / ".env"


def test_start_scripts_fill_in_an_empty_key(env_file, monkeypatch, capsys):
    env_file.write_text(ENV_FILE.format(key=""), encoding="utf-8")
    monkeypatch.setenv(SECRET_KEY_ENV, "")

    prepare_secret_key(env_file)

    key = dotenv_values(env_file)[SECRET_KEY_ENV]
    assert secret_key_problem(key) is None
    assert env_file.read_text(encoding="utf-8") == ENV_FILE.format(key=key)
    assert key not in capsys.readouterr().out


def test_start_scripts_add_a_missing_key(env_file, monkeypatch):
    env_file.write_text("debug=false", encoding="utf-8")
    _set(monkeypatch, SECRET_KEY_ENV, None)

    prepare_secret_key(env_file)

    values = dotenv_values(env_file)
    assert values["debug"] == "false"
    assert secret_key_problem(values[SECRET_KEY_ENV]) is None


@pytest.mark.parametrize(
    ("in_file", "in_environment", "accepted"),
    [
        (STRONG, STRONG, True),
        ("", STRONG, True),
        ("postgres", "postgres", False),
        (STRONG, "", False),
    ],
)
def test_start_scripts_never_change_a_key_that_is_set(env_file, monkeypatch, in_file, in_environment, accepted):
    before = ENV_FILE.format(key=in_file)
    env_file.write_text(before, encoding="utf-8")
    monkeypatch.setenv(SECRET_KEY_ENV, in_environment)

    if accepted:
        prepare_secret_key(env_file)
    else:
        with pytest.raises(SecretKeyError):
            prepare_secret_key(env_file)

    assert env_file.read_text(encoding="utf-8") == before


def test_start_scripts_do_not_create_the_env_file(env_file, monkeypatch):
    monkeypatch.setenv(SECRET_KEY_ENV, "")

    with pytest.raises(SecretKeyError):
        prepare_secret_key(env_file)

    assert not env_file.exists()
