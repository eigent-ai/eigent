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

import logging
import os
import secrets
from datetime import UTC, datetime

from fastapi import HTTPException
from itsdangerous import URLSafeTimedSerializer
from pydantic import BaseModel

logger = logging.getLogger(__name__)


def _get_secret_key() -> str:
    """Return the share-token signing key.

    Falls back to a random ephemeral key when the environment variable
    is not set.  A hardcoded default must never be used because the
    source code is public and anyone could forge valid share tokens.
    """
    key = os.getenv("CHAT_SHARE_SECRET_KEY")
    if key:
        return key
    logger.warning(
        "CHAT_SHARE_SECRET_KEY not set — using a random ephemeral key. "
        "Share links will not survive server restarts. "
        "Set the CHAT_SHARE_SECRET_KEY environment variable for persistence."
    )
    return secrets.token_urlsafe(32)


def _get_salt() -> str:
    salt = os.getenv("CHAT_SHARE_SALT")
    if salt:
        return salt
    return secrets.token_urlsafe(8)


MAX_AGE_ENV = "CHAT_SHARE_MAX_AGE_SECONDS"
MAX_AGE_EXEMPT_BEFORE_ENV = "CHAT_SHARE_MAX_AGE_EXEMPT_BEFORE"
# Read by earlier versions, which never applied it to a link.
UNUSED_EXPIRATION_ENV = "CHAT_SHARE_EXPIRATION_SECONDS"
# Share links have never expired on a self-hosted server, so no limit is the default.
NO_MAX_AGE = 0


class ShareLinkConfigError(ValueError):
    """A share link setting that cannot be read."""


class ShareLinkInvalid(Exception):
    """The token is not a share link this server issued."""


class ShareLinkExpired(ShareLinkInvalid):
    """The token is genuine, but the link is older than share links may be."""


def share_link_max_age_seconds() -> int:
    """How old a share link may be, in seconds. 0, or unset: links never expire."""
    raw = (os.getenv(MAX_AGE_ENV) or "").strip()
    if not raw:
        return NO_MAX_AGE
    try:
        value = int(raw)
    except ValueError:
        value = -1
    if value < 0:
        raise ShareLinkConfigError(f"{MAX_AGE_ENV} must be a whole number of seconds, or 0 for no limit.")
    return value


def share_links_exempt_before() -> datetime | None:
    """Links created before this moment keep working whatever their age. None: no link is exempt."""
    raw = (os.getenv(MAX_AGE_EXEMPT_BEFORE_ENV) or "").strip()
    if not raw:
        return None
    try:
        parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        raise ShareLinkConfigError(
            f"{MAX_AGE_EXEMPT_BEFORE_ENV} must be a date and time such as 2027-01-31T00:00:00Z."
        ) from None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=UTC)


def check_share_link_settings() -> None:
    """Called when the server starts: a setting that cannot be read must stop the start, not be ignored."""
    share_link_max_age_seconds()
    share_links_exempt_before()
    if (os.getenv(UNUSED_EXPIRATION_ENV) or "").strip():
        logger.warning(
            "%s is set but is not used. Share links do not expire unless %s is set.",
            UNUSED_EXPIRATION_ENV,
            MAX_AGE_ENV,
        )


def _link_has_expired(created_at: datetime, now: datetime) -> bool:
    try:
        max_age = share_link_max_age_seconds()
        exempt_before = share_links_exempt_before()
    except ShareLinkConfigError as error:
        # The start-up check stops a server with such a setting. If one is met here all
        # the same, the limit that was asked for cannot be applied, so no link is opened.
        logger.error("Share link refused: %s", error)
        return True
    if max_age == NO_MAX_AGE:
        return False
    if exempt_before is not None and created_at < exempt_before:
        return False
    return (now - created_at).total_seconds() > max_age


class ChatShare:
    SECRET_KEY = _get_secret_key()
    SALT = _get_salt()

    @classmethod
    def generate_token(cls, task_id: str) -> str:
        serializer = URLSafeTimedSerializer(cls.SECRET_KEY)
        return serializer.dumps(task_id, salt=cls.SALT)

    @classmethod
    def verify_token(cls, token: str, now: datetime | None = None) -> str:
        """Return the task a share link points at.

        Raises ShareLinkInvalid for anything that is not a token this server
        signed, and ShareLinkExpired for a genuine link that is too old.
        """
        serializer = URLSafeTimedSerializer(cls.SECRET_KEY)
        try:
            task_id, created_at = serializer.loads(token, salt=cls.SALT, return_timestamp=True)
        except Exception:
            # Whatever text arrives in the address, it is a bad link and never a server error.
            raise ShareLinkInvalid() from None
        if not isinstance(task_id, str) or not task_id:
            raise ShareLinkInvalid()
        if _link_has_expired(created_at, now or datetime.now(UTC)):
            raise ShareLinkExpired()
        return task_id


def shared_task_id(token: str) -> str:
    """The task behind a share link, for a route: answers 400 for a link that is bad or too old."""
    try:
        return ChatShare.verify_token(token)
    except ShareLinkExpired:
        raise HTTPException(status_code=400, detail="Share link has expired.") from None
    except ShareLinkInvalid:
        raise HTTPException(status_code=400, detail="Share link is invalid.") from None


class ChatShareIn(BaseModel):
    task_id: str


class ChatHistoryShareOut(BaseModel):
    question: str
    language: str
    model_platform: str
    model_type: str
    max_retries: int
    project_name: str | None = None
    summary: str | None = None

    class Config:
        from_attributes = True
