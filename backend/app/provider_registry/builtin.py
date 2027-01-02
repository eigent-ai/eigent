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

"""The providers that ship with the Brain.

Each factory imports its class when it is first built, so loading the
registry does not import the parts of the Brain it describes.
"""

from typing import Any


def _none_auth(**options: Any) -> Any:
    from app.auth.interface import NoneAuth

    return NoneAuth(**options)


def _access_token_auth(**options: Any) -> Any:
    from app.auth.brain_access import AccessTokenAuth

    return AccessTokenAuth(**options)


def _local_file_access(**options: Any) -> Any:
    from app.file_access.local_file_access import LocalFileAccess

    return LocalFileAccess(**options)


def _upload_file_access(**options: Any) -> Any:
    from app.file_access.upload_file_access import UploadFileAccess

    return UploadFileAccess(**options)


def register_providers(registry) -> None:
    registry.register("auth", "none", _none_auth)
    registry.register("auth", "access_token", _access_token_auth)
    registry.register("storage", "local", _local_file_access)
    registry.register("storage", "upload", _upload_file_access)
