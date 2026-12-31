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
"""Set up the chat channels of this Brain: ``/channels``.

Settings only. Messages never come in here; see ``app.channels``.
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.auth import allow_cli_token, require_local_control_principal
from app.auth.local_control import LocalControlPrincipal, desktop_brain
from app.channels.runner import CHANNEL_RUNNER, ChannelRequestError
from app.dispatch.settings import (
    ModelNotConfiguredError,
    resolve_dispatch_model,
)

router = APIRouter(
    prefix="/channels",
    dependencies=[Depends(require_local_control_principal)],
)


class ChannelSettingsChange(BaseModel):
    enabled: bool | None = None
    credentials: dict[str, str] | None = Field(default=None, max_length=8)
    folders: list[str] | None = Field(default=None, max_length=32)


class ChatChange(BaseModel):
    approve_all: bool | None = None
    folder: str | None = Field(default=None, min_length=1, max_length=4096)


def may_change_channels(
    principal: Annotated[
        LocalControlPrincipal, Depends(require_local_control_principal)
    ],
) -> None:
    """Who may open this Brain to a chat.

    With the desktop app, only the person in the app: a program that holds
    the command line token must not be able to add a chat of its own. A Brain
    without the app has no other place to set a channel up.
    """

    if principal.kind == "cli" and desktop_brain():
        raise HTTPException(
            status_code=403,
            detail={
                "code": "change_in_app",
                "message": "Change this in the Eigent app: Settings > "
                "Channels.",
            },
        )


def _http_error(exc: ChannelRequestError) -> HTTPException:
    return HTTPException(
        status_code=exc.status_code,
        detail={"code": exc.code, "message": exc.message},
    )


def _model() -> dict[str, Any]:
    try:
        model = resolve_dispatch_model()
    except ModelNotConfiguredError:
        return {"configured": False, "platform": None, "type": None}
    return {
        "configured": True,
        "platform": model.model_platform,
        "type": model.model_type,
    }


@router.get("", name="list channels")
@allow_cli_token("read")
async def list_channels() -> dict[str, Any]:
    return {"channels": CHANNEL_RUNNER.list(), "model": _model()}


@router.put(
    "/{channel}",
    name="change channel",
    dependencies=[Depends(may_change_channels)],
)
@allow_cli_token("channels")
async def change_channel(
    channel: str, data: ChannelSettingsChange
) -> dict[str, Any]:
    try:
        return await CHANNEL_RUNNER.configure(
            channel,
            enabled=data.enabled,
            credentials=data.credentials,
            folders=data.folders,
        )
    except ChannelRequestError as exc:
        raise _http_error(exc) from exc


@router.delete(
    "/{channel}",
    name="disconnect channel",
    dependencies=[Depends(may_change_channels)],
)
@allow_cli_token("channels")
async def remove_channel(channel: str) -> dict[str, Any]:
    try:
        return await CHANNEL_RUNNER.remove(channel)
    except ChannelRequestError as exc:
        raise _http_error(exc) from exc


@router.post(
    "/{channel}/pairing-code",
    name="get pairing code",
    dependencies=[Depends(may_change_channels)],
)
@allow_cli_token("channels")
async def create_pairing_code(channel: str) -> dict[str, Any]:
    try:
        return CHANNEL_RUNNER.issue_code(channel)
    except ChannelRequestError as exc:
        raise _http_error(exc) from exc


@router.delete(
    "/{channel}/pairing-code",
    status_code=204,
    name="cancel pairing code",
    dependencies=[Depends(may_change_channels)],
)
@allow_cli_token("channels")
async def cancel_pairing_code(channel: str) -> None:
    try:
        CHANNEL_RUNNER.cancel_code(channel)
    except ChannelRequestError as exc:
        raise _http_error(exc) from exc


@router.patch(
    "/{channel}/chats/{chat_id}",
    name="change chat",
    dependencies=[Depends(may_change_channels)],
)
@allow_cli_token("channels")
async def change_chat(
    channel: str, chat_id: str, data: ChatChange
) -> dict[str, Any]:
    try:
        return CHANNEL_RUNNER.change_chat(
            channel, chat_id, approve_all=data.approve_all, folder=data.folder
        )
    except ChannelRequestError as exc:
        raise _http_error(exc) from exc


@router.delete(
    "/{channel}/chats/{chat_id}",
    name="disconnect chat",
    dependencies=[Depends(may_change_channels)],
)
@allow_cli_token("channels")
async def remove_chat(channel: str, chat_id: str) -> dict[str, Any]:
    try:
        return await CHANNEL_RUNNER.unpair(channel, chat_id)
    except ChannelRequestError as exc:
        raise _http_error(exc) from exc
