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

"""Account state checks shared by every place that accepts a user's token."""

from app.model.user.user import Status, User

ACCOUNT_UNAVAILABLE = "Account is unavailable"


def user_can_authenticate(user: User | None) -> bool:
    """A token is good only while its account is in use: not blocked and not deleted.

    A token outlives the sign-in that issued it, so the account is checked
    again on every request.
    """
    return user is not None and user.status == Status.Normal and user.deleted_at is None
