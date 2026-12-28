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

"""Filesystem locations owned by the Desktop RunJournal."""

from pathlib import Path

from app.file_access.path_resolver import get_path_resolver


def default_run_journal_path() -> Path:
    """Return the default database path without touching the filesystem."""

    return get_path_resolver().run_journal_path()


def older_build_run_journal_path(path: Path, schema_version: int) -> Path:
    """Return the sibling database a build uses when ``path`` is too new.

    A newer Eigent may have migrated ``path`` past ``schema_version``. That
    database is left untouched so the newer build finds it intact again, and
    this build keeps its own Runs in a file named for the schema it supports.
    """

    return path.with_name(f"{path.stem}.schema-{schema_version}{path.suffix}")
