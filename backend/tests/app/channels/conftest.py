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
"""A chat service that lives in memory, and a Brain that runs no model."""

from __future__ import annotations

import asyncio
import json
import time
from collections.abc import Callable
from dataclasses import asdict
from pathlib import Path

import pytest

from app.channels.interface import (
    ChannelIdentity,
    IChannelAdapter,
    InboundMessage,
    InboundPress,
    UpdateBatch,
)
from app.channels.registry import ChannelDefinition, CredentialField
from app.channels.runner import ChannelRunner
from app.channels.store import PairedChat
from app.dispatch import service as dispatch
from app.permission_policy import (
    PermissionPolicyService,
    build_tool_action_descriptor,
)
from app.run_journal.models import RunEventDraft
from app.run_journal.runtime import run_journal_scope
from app.run_journal.store import SQLiteRunJournal
from app.run_policy import ToolSafetyClass

OWNER = "42"


class FakeAdapter(IChannelAdapter):
    """Records what is sent, and hands in what a test types."""

    def __init__(self, access) -> None:
        self.access = access
        self.inbox: asyncio.Queue = asyncio.Queue()
        self.sent: list[dict] = []
        self.files: list[tuple[str, str, bytes]] = []
        self.failures: list[Exception] = []
        self.connect_failures: list[Exception] = []
        self.read_from: list[str | None] = []
        self.closed = False
        self.codes: list[str | None] = []
        self.forgotten: list[str] = []
        self.account = "bot-1"

    def get_channel_type(self) -> str:
        return "telegram"

    async def connect(self) -> ChannelIdentity:
        if self.connect_failures:
            raise self.connect_failures.pop(0)
        return ChannelIdentity(
            account_id=self.account,
            name="@my_bot",
            link="https://chat.test/my_bot",
            pairing_link="https://chat.test/my_bot?start={code}",
        )

    async def updates(self, cursor):
        self.read_from.append(cursor)
        while True:
            item = await self.inbox.get()
            if isinstance(item, Exception):
                raise item
            yield item

    async def send_text(self, chat_id, text, *, buttons=()):
        if self.failures:
            raise self.failures.pop(0)
        self.sent.append(
            {
                "chat": chat_id,
                "text": text,
                "buttons": list(buttons),
                "id": str(len(self.sent) + 1),
            }
        )
        return self.sent[-1]["id"]

    async def edit_text(self, chat_id, message_id, text, *, buttons=()):
        item = self.sent[int(message_id) - 1]
        item["text"], item["buttons"] = text, list(buttons)

    async def send_file(self, chat_id, name, data):
        self.files.append((chat_id, name, data))

    async def fetch_file(self, file):
        return f"data of {file.file_id}".encode()

    async def expect_code(self, code):
        if self.failures:
            raise self.failures.pop(0)
        self.codes.append(code)

    async def forget_chat(self, chat_id):
        if self.failures:
            raise self.failures.pop(0)
        self.forgotten.append(chat_id)

    async def close(self):
        self.closed = True


class FakeBrain:
    """Admits Tasks into a real journal and lets a test move them on."""

    def __init__(self, journal: SQLiteRunJournal) -> None:
        self.journal = journal
        self.chats = []

    async def admit(self, chat, request) -> None:
        self.chats.append(chat)
        run_id = chat.run_id
        if self.journal.get_run(run_id) is None:
            self.journal.ensure_run(
                run_id=run_id, project_id=chat.project_id, status="pending"
            )
        self.journal.create_run_attempt(
            run_id,
            request_id=f"attempt-{len(self.chats)}",
            reason="initial_execution",
            activate=True,
        )

    @property
    def run_id(self) -> str:
        return self.chats[-1].run_id

    def event(self, event_type: str, **payload) -> None:
        self.journal.append_event(
            self.run_id, RunEventDraft(event_type=event_type, payload=payload)
        )

    def answer(self, text: str, *files: Path) -> None:
        """End the Task the way the Brain does, files first."""

        project_id = self.chats[-1].project_id
        manifest = self.journal.append_artifact_manifest_events(
            self.run_id, self.manifest(*files), expected_project_id=project_id
        )
        self.journal.complete_successful_run(
            self.run_id,
            assistant_final=RunEventDraft(
                event_type="assistant.final", payload={"content": text}
            ),
            terminal=RunEventDraft(event_type="run.completed", payload={}),
            artifact_manifest=manifest,
            expected_project_id=project_id,
        )

    def manifest(self, *paths: Path) -> list[RunEventDraft]:
        return [
            RunEventDraft(
                event_type="artifact.manifest.finalized",
                payload={
                    "artifacts": [
                        {"artifact_id": path.name, "path": str(path)}
                        for path in paths
                    ],
                    "artifact_count": len(paths),
                    "manifest_digest": "d" * 64,
                },
            )
        ]

    def ask_to(self, tool: str, toolkit: str, root: Path, **arguments) -> str:
        """Ask for approval the way the permission service does."""

        approval_id = f"ap-{tool}"
        run = self.journal.get_run(self.run_id)
        descriptor = build_tool_action_descriptor(
            action_id=f"action-{tool}",
            tool_name=tool,
            toolkit_name=toolkit,
            safety_class=ToolSafetyClass.UNSAFE_WRITE,
            arguments=arguments,
            run_id=run.run_id,
            attempt_id=run.active_attempt_id,
            environment_spec_digest="e" * 64,
            idempotency_key=None,
            workspace_root=root,
        )
        PermissionPolicyService(self.journal).evaluate_and_request_approval(
            descriptor,
            space_id="test-space",
            prompt={"title": "Review action"},
            approval_id=approval_id,
        )
        return approval_id


@pytest.fixture
def home(tmp_path, monkeypatch):
    monkeypatch.setattr(Path, "home", lambda: tmp_path / "home")
    monkeypatch.setenv("EIGENT_MODEL_PLATFORM", "openai")
    monkeypatch.setenv("EIGENT_MODEL_TYPE", "gpt-test")
    monkeypatch.setenv("EIGENT_MODEL_API_KEY", "sk-test")
    monkeypatch.delenv("EIGENT_MODEL_API_URL", raising=False)
    return tmp_path


@pytest.fixture
def space(home):
    folder = home / "work"
    folder.mkdir()
    return folder


@pytest.fixture
def journal(home):
    with SQLiteRunJournal(home / "journal.sqlite3") as opened:
        with run_journal_scope(opened):
            yield opened


@pytest.fixture
def brain(journal, monkeypatch):
    fake = FakeBrain(journal)
    monkeypatch.setattr(dispatch, "_admit", fake.admit)
    return fake


class Chat:
    """One channel with one paired chat, driven like a person would."""

    def __init__(self, space: Path) -> None:
        self.space = space
        self.adapters: list[FakeAdapter] = []
        self.owns_journal = True
        self.prepare: Callable[[FakeAdapter], None] = lambda adapter: None
        self._count = 0

        def create(access):
            adapter = FakeAdapter(access)
            if self.adapters:
                # The service keeps the messages when Eigent restarts.
                adapter.sent = self.adapters[-1].sent
            self.prepare(adapter)
            self.adapters.append(adapter)
            return adapter

        self.definitions = {
            "telegram": ChannelDefinition(
                channel="telegram",
                label="Telegram",
                create=create,
                credentials=(CredentialField("token", "Bot token"),),
            )
        }
        self.runner = self.new_runner()

    def new_runner(self) -> ChannelRunner:
        return ChannelRunner(
            self.definitions,
            may_run=lambda: self.owns_journal,
            first_retry_seconds=0.01,
            poll_seconds=0.01,
        )

    @property
    def adapter(self) -> FakeAdapter:
        return self.adapters[-1]

    @property
    def store(self):
        return self.runner._channels["telegram"].store

    @property
    def record(self) -> PairedChat:
        return self.store.chats[OWNER]

    async def __aenter__(self):
        self.runner.start()
        await self.runner.configure(
            "telegram",
            enabled=True,
            credentials={"token": "secret-token"},
            folders=[str(self.space)],
        )
        return self

    async def __aexit__(self, *_):
        await self.runner.stop()

    async def restart(self) -> None:
        await self.runner.stop()
        self.runner = self.new_runner()
        self.runner.start()
        await self.until(lambda: self.adapters and self.service)

    @property
    def service(self):
        return self.runner._channels["telegram"].service

    async def pair(self) -> None:
        code = (await self.runner.issue_code("telegram"))["code"]
        await self.say("/start " + code.replace("-", ""))
        await self.until(lambda: OWNER in self.store.chats)
        await self.until(lambda: self.adapter.sent)
        self.adapter.sent.clear()

    async def say(self, text="", *, user=OWNER, chat=None, **fields) -> None:
        self._count += 1
        message = InboundMessage(
            **{
                "chat_id": chat or user,
                "user_id": user,
                "user_name": "Sam",
                "message_id": str(self._count),
                "text": text,
                "sent_at": time.time(),
                **fields,
            }
        )
        self.last_message = json.loads(json.dumps(asdict(message)))
        await self.adapter.inbox.put(UpdateBatch((message,), str(self._count)))

    async def press(self, data: str, *, user=OWNER, chat=None) -> None:
        self._count += 1
        press = InboundPress(
            chat_id=chat or OWNER,
            user_id=user,
            press_id=f"press-{self._count}",
            data=data,
        )
        await self.adapter.inbox.put(UpdateBatch((press,), str(self._count)))

    async def until(self, true: Callable[[], object], seconds=5.0) -> None:
        deadline = time.monotonic() + seconds
        while not true():
            assert time.monotonic() < deadline, self.texts
            await asyncio.sleep(0.01)

    async def quiet(self) -> None:
        """Long enough for anything wrong to have happened."""

        await asyncio.sleep(0.15)

    @property
    def texts(self) -> list[str]:
        if not self.adapters:
            return []
        return [item["text"] for item in self.adapter.sent]

    async def sees(self, part: str) -> dict:
        await self.until(lambda: any(part in text for text in self.texts))
        return next(item for item in self.adapter.sent if part in item["text"])

    def button(self, label: str) -> str:
        for item in reversed(self.adapter.sent):
            for button in item["buttons"]:
                if button.label == label:
                    return button.data
        raise AssertionError(f"No button {label!r}: {self.adapter.sent}")


@pytest.fixture
def chat(space, brain):
    return Chat(space)
