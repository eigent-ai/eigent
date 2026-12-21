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

import asyncio

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.auth import require_local_control_if_configured
from app.component.device_settings import refresh_connector_values

router = APIRouter(dependencies=[Depends(require_local_control_if_configured)])


class RefreshDeviceSettingsRequest(BaseModel):
    device_account: str = Field(pattern=r"^[a-f0-9]{64}$")


@router.post("/device-settings/refresh")
async def refresh_device_settings(
    request: RefreshDeviceSettingsRequest,
) -> dict:
    """Read the account's connector settings from the desktop app again.

    The desktop app calls this after a setting changes, so tools that are set
    up outside a run see the new value. The answer carries no value.
    """

    refreshed = await asyncio.to_thread(
        refresh_connector_values, request.device_account
    )
    return {"refreshed": refreshed}
