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

"""Who this Brain is, for clients on other machines.

A client that keeps an address needs to tell whether the Brain there is still
the one it knew: a Space that runs on this Brain must not be sent to another
one that took over the address. The id is random, says nothing about the
machine, and is kept in ``~/.eigent/brain-id``. Only a Brain that serves other
machines, one with an access token, has it.
"""

import functools
import logging
import os
import re
import uuid
from pathlib import Path

from app.auth.brain_access import capture_brain_access

logger = logging.getLogger("brain_identity")

BRAIN_ID_ENV = "EIGENT_BRAIN_ID"
_BRAIN_ID = re.compile(r"brain_[A-Za-z0-9-]{8,64}")


def _usable(value: str) -> str | None:
    value = value.strip()
    return value if _BRAIN_ID.fullmatch(value) else None


def _stored_brain_id(path: Path) -> str:
    """Read the id, or make one the first time. Two starts agree on one."""

    new_id = f"brain_{uuid.uuid4().hex}"
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    # A complete file is linked into place, so nobody reads half an id.
    temporary = path.with_name(f".{path.name}.{uuid.uuid4().hex}")
    temporary.write_text(new_id, encoding="utf-8")
    try:
        os.link(temporary, path)
        return new_id
    except FileExistsError:
        stored = _usable(path.read_text(encoding="utf-8"))
        if stored:
            return stored
        os.replace(temporary, path)
        return new_id
    finally:
        temporary.unlink(missing_ok=True)


@functools.cache
def brain_id() -> str | None:
    """The id of this Brain, or None when only this computer can reach it."""

    if not capture_brain_access().token:
        return None
    configured = os.environ.get(BRAIN_ID_ENV, "").strip()
    if configured:
        usable = _usable(configured)
        if usable is None:
            logger.warning(
                "%s is ignored: use brain_ and 8 to 64 letters or digits",
                BRAIN_ID_ENV,
            )
        else:
            return usable
    try:
        return _stored_brain_id(Path.home() / ".eigent" / "brain-id")
    except OSError:
        # Without a lasting id no Space can be tied to this Brain.
        logger.warning("Could not keep an id for this Brain", exc_info=True)
        return None
