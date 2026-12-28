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
"""Who a new run record belongs to.

A Brain that knows its callers names the caller here for the length of a
request, and the run journal writes it on the Tasks that the request starts.
A Brain for one person names nobody, and its records have no owner.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass


@dataclass(frozen=True)
class RecordOwner:
    tenant_id: str
    user_id: str


_current: ContextVar[RecordOwner | None] = ContextVar(
    "record_owner", default=None
)


def current_record_owner() -> RecordOwner | None:
    return _current.get()


@contextmanager
def record_owner(owner: RecordOwner | None) -> Iterator[None]:
    """Name the owner of the records created inside the block."""

    token = _current.set(owner)
    try:
        yield
    finally:
        _current.reset(token)


def record_owners_required() -> bool:
    """Whether this Brain may write a record that has no owner."""

    # Imported here: the journal must stay importable without the auth layer.
    from app.auth.brain_auth import get_brain_auth_provider

    return get_brain_auth_provider().identifies_callers
