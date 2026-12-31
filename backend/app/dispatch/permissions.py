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

"""Pin the Desktop folder's approval mode without importing account data."""

from pathlib import Path

from app.dispatch.sessions import load_session
from app.dispatch.settings import LOCAL_OWNER_EMAIL, space_id_for_folder
from app.permission_policy import PermissionProfileName
from app.run_journal import SQLiteRunJournal
from app.utils.workspace_resolver import WorkspaceStore


def dispatch_profile(
    journal: SQLiteRunJournal, run_id: str, space_id: str, space_root: Path
) -> PermissionProfileName | None:
    """Only a persisted local Session may inherit a Desktop preset."""
    run = journal.get_run(run_id)
    session = load_session(run.project_id) if run else None
    if not session or session.email != LOCAL_OWNER_EMAIL:
        return None
    folder = space_root.expanduser().resolve(strict=True)
    if (
        session.space_id != space_id
        or space_id != space_id_for_folder(folder)
        or session.space_root_path != str(folder)
    ):
        return PermissionProfileName.READ_ONLY

    # A Task from a chat always asks before it acts, whatever mode the person
    # chose for this folder in the app: a message that reaches the chat must
    # not be enough to run something here. Read only still applies.
    may_inherit = session.channel == "cli"
    # A folder may be attached to multiple accounts or Spaces. Do not
    # transfer a grant across ambiguous bindings or a replaced directory.
    matches = WorkspaceStore().desktop_bindings_for_folder(folder)
    selected = PermissionProfileName.REQUEST_APPROVAL
    for owner, binding, verified in matches:
        record = journal.get_space_permission_profile(binding.space_id)
        if record is None:
            continue
        mode = PermissionProfileName(record.profile_name)
        if mode is PermissionProfileName.READ_ONLY:
            return mode
        if (
            may_inherit
            and verified
            and record.updated_by == owner
            and len(matches) == 1
        ):
            selected = mode
    return selected
