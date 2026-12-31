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
"""Which chat channels are on, for parts of the Brain that start Tasks.

Kept apart from the runner so that Task admission does not import it.
"""

from __future__ import annotations

_channels_on: set[str] = set()


def set_channel_on(channel: str, on: bool) -> None:
    if on:
        _channels_on.add(channel)
    else:
        _channels_on.discard(channel)


def channel_may_start_tasks(channel: str) -> bool:
    return channel in _channels_on
