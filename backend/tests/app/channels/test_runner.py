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
"""How channels start, stop, reconnect and are set up."""

from __future__ import annotations

import json
import os
import stat
from dataclasses import replace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.auth.cli_access import CLI_TOKEN_HEADER, initialize_cli_access
from app.auth.local_control import LOCAL_CONTROL_CAPABILITY_HEADER
from app.channels import model as chat_model
from app.channels.access import channel_may_start_tasks
from app.channels.interface import ChannelError, ChannelSetupError
from app.channels.model import resolve_chat_model
from app.channels.runner import ChannelRequestError
from app.channels.store import ChannelStore, channels_dir
from app.controller import channel_controller
from app.dispatch import service as dispatch
from app.dispatch.sessions import load_session
from app.permission_policy.protected import is_protected_path

OWNER = "42"


def _state(chat) -> str:
    return chat.runner.describe("telegram")["state"]


@pytest.mark.asyncio
async def test_a_channel_starts_with_the_brain_and_stops_with_it(chat):
    async with chat:
        assert _state(chat) == "connected"
        assert channel_may_start_tasks("telegram")
        await chat.restart()
        assert len(chat.adapters) == 2
        assert chat.adapter.access.credentials == {"token": "secret-token"}
    assert chat.adapter.closed
    assert not channel_may_start_tasks("telegram")


@pytest.mark.asyncio
async def test_nothing_starts_until_a_person_turns_it_on(chat):
    chat.runner.start()
    try:
        assert chat.adapters == [] and _state(chat) == "off"
        with pytest.raises(ChannelRequestError) as missing:
            await chat.runner.configure("telegram", enabled=True)
        assert missing.value.code == "credential_required"
        with pytest.raises(ChannelRequestError) as not_on:
            await chat.runner.issue_code("telegram")
        assert not_on.value.code == "channel_not_connected"
    finally:
        await chat.runner.stop()


@pytest.mark.asyncio
async def test_a_lost_connection_comes_back_by_itself(chat, brain):
    chat.prepare = lambda adapter: adapter.connect_failures.append(
        ChannelError("No network.", temporary=True)
    )
    async with chat:
        await chat.until(lambda: _state(chat) == "connected")
        await chat.pair()
        await chat.adapter.inbox.put(
            ChannelError("Timed out.", temporary=True)
        )
        await chat.say("Write a note")
        await chat.until(lambda: brain.chats)

        assert len(chat.adapters) == 1
        assert _state(chat) == "connected"


@pytest.mark.asyncio
async def test_a_refused_token_waits_for_a_person(chat):
    chat.prepare = lambda adapter: adapter.connect_failures.append(
        ChannelSetupError(
            "Telegram does not know this token.", code="credential_refused"
        )
    )
    async with chat:
        shown = chat.runner.describe("telegram")
        assert shown["state"] == "needs_attention"
        assert shown["problem"] == "Telegram does not know this token."
        assert shown["problem_code"] == "credential_refused"
        assert not channel_may_start_tasks("telegram")
        await chat.quiet()
        assert len(chat.adapters) == 1

        chat.prepare = lambda adapter: None
        shown = await chat.runner.configure(
            "telegram", credentials={"token": "better"}
        )
        assert shown["state"] == "connected" and shown["problem"] is None


@pytest.mark.asyncio
async def test_only_the_brain_that_runs_tasks_runs_channels(chat, monkeypatch):
    monkeypatch.setattr("app.channels.runner._OWNER_CHECK_SECONDS", 0.01)
    chat.owns_journal = False
    async with chat:
        assert _state(chat) == "standing_by" and chat.adapters == []
        chat.owns_journal = True
        await chat.until(lambda: _state(chat) == "connected")


@pytest.mark.asyncio
async def test_another_account_does_not_inherit_the_pairings(chat):
    async with chat:
        await chat.pair()
        await chat.runner.configure("telegram", credentials={"token": "same"})
        assert OWNER in chat.store.chats

        chat.prepare = lambda adapter: setattr(adapter, "account", "bot-2")
        await chat.runner.configure("telegram", credentials={"token": "other"})
        assert chat.store.chats == {} and chat.store.cursor is None


@pytest.mark.asyncio
async def test_a_channel_that_is_turned_off_keeps_queued_tasks_waiting(
    chat, brain
):
    async with chat:
        await chat.pair()
        await chat.say("First")
        await chat.until(lambda: brain.chats)
        await chat.say("Second")
        await chat.sees("still busy")
        await chat.runner.configure("telegram", enabled=False)
        brain.answer("Done")
        await dispatch.FollowUpDispatcher().run_once()

        waiting = chat.record.runs[1].run_id
        state = await dispatch.get_task(waiting)
        assert state["status"] == "queued" and len(brain.chats) == 1
        assert "Settings > Channels" in state["paused_reason"]


@pytest.mark.asyncio
async def test_disconnecting_the_channel_deletes_what_was_kept(
    chat, brain, journal
):
    async with chat:
        await chat.pair()
        await chat.say("First")
        await chat.sees("Working on it")
        shown = await chat.runner.remove("telegram")

        assert shown["state"] == "off" and shown["chats"] == []
        assert not shown["credentials"][0]["is_set"]
        assert not (channels_dir() / "telegram.json").exists()
        assert journal.get_run(brain.run_id).status == "cancelled"


@pytest.mark.asyncio
async def test_the_record_is_private_and_agents_may_not_read_it(chat):
    async with chat:
        path = channels_dir() / "telegram.json"
        if os.name != "nt":
            assert stat.S_IMODE(path.stat().st_mode) == 0o600
        assert is_protected_path(str(path), workspace_root=str(chat.space))
        assert "secret-token" not in json.dumps(chat.runner.list())


def test_an_unreadable_record_leaves_the_channel_off(home):
    channels_dir().mkdir(parents=True)
    (channels_dir() / "telegram.json").write_text('{"settings": {"enab')

    store = ChannelStore("telegram")

    assert not store.settings.enabled and store.chats == {}


@pytest.mark.asyncio
async def test_folders_that_tasks_cannot_use_are_refused(chat, home):
    async with chat:
        for folder, code in (
            (home / "missing", "folder_not_found"),
            (home / "home", "space_folder_is_home"),
        ):
            with pytest.raises(ChannelRequestError) as refused:
                await chat.runner.configure("telegram", folders=[str(folder)])
            assert refused.value.code == code
        assert chat.store.settings.folders == [str(chat.space)]


# ----------------------------------------------------------------- routes


@pytest.fixture
def client(chat, monkeypatch):
    monkeypatch.setattr(channel_controller, "CHANNEL_RUNNER", chat.runner)
    monkeypatch.setenv("EIGENT_CLI_ACCESS", "1")
    app = FastAPI()
    app.include_router(channel_controller.router)
    app.router.on_startup.append(chat.runner.start)
    app.router.on_shutdown.append(chat.runner.stop)
    with TestClient(app, client=("127.0.0.1", 50000)) as opened:
        yield opened


def _cli(monkeypatch) -> dict[str, str]:
    from app.auth.cli_access import current_cli_token

    assert initialize_cli_access(["main.py", "--port", "5001"])
    return {CLI_TOKEN_HEADER: current_cli_token()}


def test_the_command_line_sets_up_a_brain_without_the_app(
    client, chat, monkeypatch
):
    monkeypatch.delenv("EIGENT_RUNTIME", raising=False)
    assert client.get("/channels").status_code in {401, 403, 503}
    client.headers.update(_cli(monkeypatch))

    listed = client.get("/channels").json()
    assert listed["model"]["configured"]
    assert listed["model"]["label"] == "gpt-test"
    assert [item["channel"] for item in listed["channels"]] == ["telegram"]

    changed = client.put(
        "/channels/telegram",
        json={
            "enabled": True,
            "credentials": {"token": "secret-token"},
            "folders": [str(chat.space)],
        },
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["state"] == "connected"
    assert "secret-token" not in changed.text
    code = client.post("/channels/telegram/pairing-code").json()
    assert len(code["code"]) == 11 and 0 < code["seconds_left"] <= 600
    assert client.delete("/channels/telegram/pairing-code").status_code == 204
    assert client.put("/channels/fax", json={}).status_code == 404
    unknown = client.patch(
        "/channels/telegram/chats/1", json={"approve_all": True}
    )
    assert unknown.json()["detail"]["code"] == "chat_not_found"
    assert client.delete("/channels/telegram").json()["state"] == "off"


def test_with_the_app_only_the_app_changes_channels(client, monkeypatch):
    monkeypatch.setenv("EIGENT_LOCAL_CONTROL_CAPABILITY", "secret-1")
    cli = _cli(monkeypatch)
    app = {LOCAL_CONTROL_CAPABILITY_HEADER: "secret-1"}

    assert client.get("/channels", headers=cli).status_code == 200
    for method, path, body in (
        ("PUT", "/channels/telegram", {"enabled": True}),
        ("DELETE", "/channels/telegram", None),
        ("POST", "/channels/telegram/pairing-code", None),
        ("DELETE", "/channels/telegram/pairing-code", None),
        ("PATCH", "/channels/telegram/chats/1", {"approve_all": True}),
        ("DELETE", "/channels/telegram/chats/1", None),
    ):
        refused = client.request(method, path, json=body, headers=cli)
        assert refused.status_code == 403, path
        assert refused.json()["detail"]["code"] == "change_in_app"
        allowed = client.request(method, path, json=body, headers=app)
        assert allowed.status_code != 403, path


# ------------------------------------------------------------------ model


CLOUD = {
    "choice": "cloud:gpt-5.5",
    "label": "GPT-5.5",
    "account": "7",
    "model_platform": "openai",
    "model_type": "gpt-5.5",
    "api_url": "https://proxy.test/v1",
    "extra_params": {"api_mode": "responses"},
    "api_key": "sk-cloud",
}


def _app(monkeypatch) -> dict[str, str]:
    monkeypatch.setenv("EIGENT_LOCAL_CONTROL_CAPABILITY", "secret-1")
    return {LOCAL_CONTROL_CAPABILITY_HEADER: "secret-1"}


def test_only_the_app_chooses_the_model_and_no_key_is_kept(
    client, monkeypatch
):
    app, cli = _app(monkeypatch), _cli(monkeypatch)
    assert client.put(
        "/channels/model", json=CLOUD, headers=cli
    ).status_code in {401, 403}

    shown = client.put("/channels/model", json=CLOUD, headers=app)
    assert shown.json() == {
        "configured": True,
        "choice": "cloud:gpt-5.5",
        "account": "7",
        "label": "GPT-5.5",
        "needs_key": False,
    }
    assert resolve_chat_model().api_key == "sk-cloud"
    path = channels_dir() / "chat-model.json"
    assert "sk-cloud" not in path.read_text()

    # After a restart the app hands the key over again.
    monkeypatch.setattr(chat_model, "_loaded_from", None)
    listed = client.get("/channels", headers=app).json()
    assert listed["model"]["needs_key"] is True

    back = client.delete("/channels/model", headers=app).json()
    assert back["choice"] is None and back["label"] == "gpt-test"
    assert not path.exists()


@pytest.mark.asyncio
async def test_a_task_waits_for_the_key_and_runs_on_the_chosen_model(
    chat, brain
):
    waiting = chat_model.ChatModel(
        choice="cloud:x",
        label="X",
        platform="openai",
        model_type="gpt-x",
        api_url="https://proxy.test/v1",
        extra_params={"api_mode": "responses"},
    )
    async with chat:
        await chat.pair()
        chat_model.choose_model(waiting)
        await chat.say("Write a note")
        await chat.sees("Open the Eigent app")
        assert brain.chats == []

        await chat.say("Write a note")
        await chat.until(lambda: chat.record.inbox)
        chat_model.choose_model(replace(waiting, api_key="sk-cloud"))
        await chat.until(lambda: brain.chats)
        (started,) = brain.chats
        assert started.model_type == "gpt-x" and started.api_key == "sk-cloud"
        assert started.extra_params == {"api_mode": "responses"}
        # The Session itself names no model, so a new choice applies to it.
        assert load_session(started.project_id).model_type is None


@pytest.mark.asyncio
async def test_a_model_saved_on_the_device_is_named_not_copied(chat, brain):
    reference = {"account_scope": "a" * 64, "credential_id": 12}
    async with chat:
        await chat.pair()
        chat_model.choose_model(
            chat_model.ChatModel(
                choice="provider:12",
                label="Mine",
                platform="anthropic",
                model_type="claude-test",
                credential=reference,
            )
        )
        await chat.say("Write a note")
        await chat.until(lambda: brain.chats)
        (started,) = brain.chats
        assert started.api_key == ""
        assert started.model_credential.model_dump() == reference


@pytest.mark.asyncio
async def test_a_new_account_starts_a_new_session(chat, brain):
    mine = chat_model.ChatModel(
        choice="cloud:x",
        label="X",
        platform="openai",
        model_type="gpt-x",
        account="7",
        api_key="sk-7",
    )
    async with chat:
        await chat.pair()
        for model, texts in (
            (mine, []),
            (mine, []),
            (replace(mine, account="8", api_key="sk-8"), ["another account"]),
        ):
            chat_model.choose_model(model)
            before = len(brain.chats)
            await chat.say("Write a note")
            await chat.until(lambda before=before: len(brain.chats) > before)
            brain.answer("Done")
            await chat.until(lambda: not chat.record.runs)
            for text in texts:
                await chat.sees(text)

        first, second, third = (item.project_id for item in brain.chats)
        assert first == second != third


@pytest.mark.asyncio
async def test_the_service_learns_of_codes_and_of_chats_that_leave(chat):
    async with chat:
        code = await chat.runner.issue_code("telegram")
        await chat.runner.cancel_code("telegram")
        assert chat.adapter.codes == [code["code"].replace("-", ""), None]

        chat.adapter.failures.append(ChannelError("Down.", temporary=True))
        with pytest.raises(ChannelRequestError) as failed:
            await chat.runner.issue_code("telegram")
        assert failed.value.status_code == 503
        assert chat.runner.describe("telegram")["pairing_expires_at"] is None

        await chat.pair()
        await chat.runner.unpair("telegram", OWNER)
        assert chat.adapter.forgotten == [OWNER]

        # A chat loses its access here also when the service is away.
        await chat.pair()
        chat.adapter.failures.append(ChannelError("Down.", temporary=True))
        await chat.runner.unpair("telegram", OWNER)
        assert chat.store.chats == {}


@pytest.mark.asyncio
async def test_a_paired_chat_that_sends_a_new_code_starts_no_task(chat, brain):
    async with chat:
        await chat.pair()
        code = (await chat.runner.issue_code("telegram"))["code"]
        await chat.say(code)
        await chat.sees("already connected")
        assert brain.chats == []
