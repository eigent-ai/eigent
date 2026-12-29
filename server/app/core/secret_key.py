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

"""Startup check for secret_key, the setting that signs sign-in tokens."""

import logging
import os
import secrets

from app.core.environment import env
from app.core.local_mode import local_single_user_mode_enabled

logger = logging.getLogger("secret_key")

SECRET_KEY_ENV = "secret_key"

# HS256 needs a key of at least 256 bits (RFC 7518, section 3.2).
MIN_SECRET_KEY_LENGTH = 32

# Placeholders, not real keys.
EXAMPLE_SECRET_KEYS = frozenset(
    {
        "postgres",
        "put-your-secret-key-here",
        "change_this_to_a_random_secret_key_use_openssl_rand_hex_32",
    }
)

SECRET_KEY_HELP = (
    "Set secret_key in server/.env to a random value. To generate one, run:\n"
    '  python -c "import secrets; print(secrets.token_hex(32))"\n'
    "or: openssl rand -hex 32\n"
    "Changing secret_key signs everyone out once."
)


class SecretKeyError(RuntimeError):
    """secret_key is missing or cannot be used."""


def generate_secret_key() -> str:
    return secrets.token_hex(32)


def secret_key_problem(value: str | None) -> str | None:
    """Say why a value cannot be used as secret_key, or None when it can."""
    key = (value or "").strip()
    if not key:
        return "secret_key is not set"
    if key.lower() in EXAMPLE_SECRET_KEYS:
        return "secret_key is an example value"
    if len(key) < MIN_SECRET_KEY_LENGTH:
        return f"secret_key is shorter than {MIN_SECRET_KEY_LENGTH} characters"
    return None


def require_secret_key() -> None:
    """Raise SecretKeyError unless secret_key is usable.

    Local single-user mode only logs a warning. When the key is empty there, the
    process gets a random one, so sign-ins last until the server restarts.
    """
    value = env(SECRET_KEY_ENV)
    problem = secret_key_problem(value)
    if problem is None:
        return
    if not local_single_user_mode_enabled():
        raise SecretKeyError(f"{problem}.\n{SECRET_KEY_HELP}")
    if not (value or "").strip():
        os.environ[SECRET_KEY_ENV] = generate_secret_key()
        problem += ", using a random one until the server restarts"
    logger.warning("%s.\n%s", problem, SECRET_KEY_HELP)
