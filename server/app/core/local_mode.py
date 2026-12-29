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

"""Local single-user mode, for a server that runs on one person's own machine."""

from fastapi import HTTPException

from app.core.environment import env

LOCAL_SINGLE_USER_MODE_ENV = "LOCAL_SINGLE_USER_MODE"


def local_single_user_mode_enabled() -> bool:
    """Whether LOCAL_SINGLE_USER_MODE is set to a true value. Off by default.

    Read from the environment only, not from the client address or the Host
    header: behind Docker or a reverse proxy those describe the proxy.
    """
    return str(env(LOCAL_SINGLE_USER_MODE_ENV, "") or "").strip().lower() in {"1", "true", "yes", "on"}


def require_local_single_user_mode() -> None:
    """Route dependency: answer 404 unless local single-user mode is on."""
    if not local_single_user_mode_enabled():
        raise HTTPException(status_code=404)
