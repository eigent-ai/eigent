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

"""Check secret_key before the start scripts launch the server.

When secret_key is empty and server/.env exists, a random value is written to
that file first. A value that is already set is never changed.
"""

import os
import pathlib
import sys

from dotenv import dotenv_values, set_key

_server_root = pathlib.Path(__file__).resolve().parents[1]
if str(_server_root) not in sys.path:
    sys.path.insert(0, str(_server_root))

from app.core.secret_key import (  # noqa: E402
    SECRET_KEY_ENV,
    SecretKeyError,
    generate_secret_key,
    require_secret_key,
)


def prepare_secret_key(env_file: pathlib.Path) -> None:
    if (
        not os.environ.get(SECRET_KEY_ENV, "").strip()
        and env_file.is_file()
        and not (dotenv_values(env_file).get(SECRET_KEY_ENV) or "").strip()
    ):
        key = generate_secret_key()
        set_key(env_file.resolve(), SECRET_KEY_ENV, key, quote_mode="never")
        os.environ[SECRET_KEY_ENV] = key
        print(f"Generated secret_key in {env_file}")
    require_secret_key()


if __name__ == "__main__":
    try:
        prepare_secret_key(_server_root / ".env")
    except SecretKeyError as exc:
        sys.exit(str(exc))
