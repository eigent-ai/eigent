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
"""What a chat can do: start Tasks, follow them, answer and stop them.

The same for every chat service. Nothing here executes a Task. A message
becomes a call to ``app.dispatch``, exactly like ``eigent run``, and what the
chat shows is read back from the Run journal, so an answer still arrives when
the Brain was restarted in between.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import logging
import re
import secrets
import time
from collections.abc import Awaitable, Callable, Coroutine
from dataclasses import asdict
from pathlib import Path
from typing import Any, TypeVar

from fastapi import HTTPException

from app.auth.local_control import ChatPrincipal
from app.channels import messages
from app.channels.interface import (
    Button,
    ChannelError,
    IChannelAdapter,
    InboundEvent,
    InboundFile,
    InboundMessage,
    InboundPress,
)
from app.channels.model import chat_model_account, chosen_model
from app.channels.pairing import PairingDesk, looks_like_code
from app.channels.store import (
    ChannelStore,
    FollowedRun,
    OfferedFile,
    PairedChat,
    Prompt,
    Unsent,
)
from app.dispatch import service as dispatch
from app.permission_policy.protected import is_protected_path
from app.run_journal import get_default_run_journal
from app.run_journal.transitions import RUN_TERMINAL_STATES
from app.utils.workspace_paths import get_workspace_root

logger = logging.getLogger("channels.conversation")

# A message older than this arrived while Eigent was off. Starting it now
# could surprise the person, so they are asked to send it again.
_STALE_MESSAGE_SECONDS = 3600.0
_EVENT_PAGE = 500
_PROGRESS_INTERVAL_SECONDS = 3.0
_PROGRESS_STEPS = 3
# An answer longer than this is sent as a file, after its beginning.
_LONG_ANSWER_PARTS = 4
_MAX_OFFERED_FILES = 6
_MAX_KEPT_FILES = 30
_MAX_KEPT_PROMPTS = 50
_MAX_UNSENT = 20
_REFUSAL_INTERVAL_SECONDS = 3600.0
# Polls to wait for the app right after Eigent started.
_KEY_WAIT_TRIES = 45
_RETRY_MAX_DELAY_SECONDS = 60.0
_OPEN_REQUEST_STATES = {"requested", "presented"}
_ANSWERABLE = {"question", "choice"}
_SAFE_NAME = re.compile(r"[^\w.\- ]+")

_T = TypeVar("_T")


def _key() -> str:
    return secrets.token_urlsafe(6)


def _run_key(run_id: str) -> str:
    return hashlib.sha256(run_id.encode()).hexdigest()[:12]


def space_name(folder: str) -> str:
    return Path(folder).name or folder


class ChatService:
    """Serves the paired chats of one channel."""

    def __init__(
        self,
        adapter: IChannelAdapter,
        store: ChannelStore,
        desk: PairingDesk,
        *,
        label: str,
        privacy_note: str = "",
        poll_seconds: float = 1.0,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._adapter = adapter
        self._store = store
        self._desk = desk
        self._label = label
        self._privacy_note = privacy_note
        self._poll = poll_seconds
        self._clock = clock
        self._channel = adapter.get_channel_type()
        # One worker for what a chat sends, one follower for its Tasks.
        self._workers: dict[str, asyncio.Task[None]] = {}
        self._followers: dict[str, asyncio.Task[None]] = {}
        self._background: set[asyncio.Task[None]] = set()
        self._answering: set[str] = set()
        self._refused: dict[str, float] = {}

    # ------------------------------------------------------------ lifecycle

    def start(self) -> None:
        """Take up what was left when the Brain stopped."""

        for chat in self._store.chats.values():
            if chat.inbox:
                self._wake_worker(chat)
            if chat.runs:
                self._wake_follower(chat)

    async def stop(self) -> None:
        tasks = [
            *self._workers.values(),
            *self._followers.values(),
            *self._background,
        ]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        self._workers.clear()
        self._followers.clear()

    async def unpair(self, chat_id: str) -> bool:
        """End a chat's access at once and stop the Tasks it started."""

        chat = self._store.chats.pop(chat_id, None)
        if chat is None:
            return False
        self._store.save()
        current = asyncio.current_task()
        for tasks in (self._workers, self._followers):
            task = tasks.pop(chat_id, None)
            if task is not None and task is not current:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
        for run in list(chat.runs):
            with contextlib.suppress(Exception):
                await self._stop_run(chat, run)
        try:
            await self._adapter.forget_chat(chat_id)
        except ChannelError as exc:
            # The chat has no access here in any case.
            logger.warning(
                "A disconnected chat is still known to the service: %s",
                exc.message,
                extra={"channel": self._channel},
            )
        return True

    async def expect_code(self, code: str | None) -> None:
        await self._adapter.expect_code(code)

    # -------------------------------------------------------------- arrival

    async def receive(self, event: InboundEvent) -> None:
        """Take in one event. Returns once it is recorded, not handled."""

        chat = self._store.chats.get(event.chat_id)
        if isinstance(event, InboundPress):
            self._spawn(self._acknowledge(event))
            if chat is not None and chat.user_id == event.user_id:
                self._spawn(self._press(chat, event))
            return
        if chat is None or chat.user_id != event.user_id:
            self._spawn(self._unknown(event))
            return
        if any(
            item.get("message_id") == event.message_id for item in chat.inbox
        ):
            return
        chat.inbox.append(asdict(event))
        self._wake_worker(chat)

    def _spawn(self, work: Coroutine[Any, Any, None]) -> None:
        async def guarded() -> None:
            try:
                await work
            except asyncio.CancelledError:
                raise
            except ChannelError as exc:
                logger.warning(
                    "A chat message could not be sent: %s",
                    exc.message,
                    extra={"channel": self._channel},
                )
            except Exception:
                logger.exception(
                    "A chat event was not handled",
                    extra={"channel": self._channel},
                )

        task = asyncio.create_task(guarded())
        self._background.add(task)
        task.add_done_callback(self._background.discard)

    async def _acknowledge(self, press: InboundPress) -> None:
        await self._adapter.acknowledge(press)

    async def _unknown(self, message: InboundMessage) -> None:
        """Someone who is not paired. Nothing they send starts anything."""

        if not message.is_private:
            if self._may_refuse(message.chat_id):
                await self._adapter.send_text(
                    message.chat_id, messages.PRIVATE_ONLY
                )
            return
        text = message.text.strip()
        if text.startswith("/start"):
            text = text.removeprefix("/start").strip()
        if (
            text
            and looks_like_code(text)
            and not self._desk.is_locked_out(message.chat_id)
        ):
            if self._desk.redeem(message.chat_id, text):
                await self._pair(message)
                return
            await self._adapter.send_text(message.chat_id, messages.WRONG_CODE)
            return
        if self._may_refuse(message.chat_id):
            await self._adapter.send_text(message.chat_id, messages.NOT_PAIRED)

    def _may_refuse(self, chat_id: str) -> bool:
        """Answer a stranger now and then, not every time they write."""

        now = self._clock()
        if (
            now - self._refused.get(chat_id, -_REFUSAL_INTERVAL_SECONDS)
            < _REFUSAL_INTERVAL_SECONDS
        ):
            return False
        if len(self._refused) >= 1000:
            self._refused.pop(next(iter(self._refused)))
        self._refused[chat_id] = now
        return True

    async def _pair(self, message: InboundMessage) -> None:
        chat = PairedChat(
            chat_id=message.chat_id,
            user_id=message.user_id,
            name=message.user_name,
            paired_at=self._clock(),
        )
        self._store.chats[chat.chat_id] = chat
        self._store.save()
        self._refused.pop(chat.chat_id, None)
        logger.info("A chat was paired", extra={"channel": self._channel})
        folder = self._folder(chat)
        await self._say(
            chat,
            messages.welcome(
                chat,
                messages.plain(space_name(folder)) if folder else None,
                self._label,
            ),
        )

    # ------------------------------------------------------------- messages

    def _wake_worker(self, chat: PairedChat) -> None:
        task = self._workers.get(chat.chat_id)
        if task is None or task.done():
            self._workers[chat.chat_id] = asyncio.create_task(self._work(chat))

    async def _work(self, chat: PairedChat) -> None:
        """Handle what a chat sent, one message after the other."""

        while chat.inbox:
            item = chat.inbox[0]
            files = tuple(
                InboundFile(**file) for file in item.get("files") or ()
            )
            message = InboundMessage(**{**item, "files": files})
            await self._send_unsent(chat)
            try:
                await self._handle(chat, message)
            except asyncio.CancelledError:
                raise
            except dispatch.DispatchError as exc:
                await self._say(chat, self._refusal_text(exc))
            except ChannelError as exc:
                await self._say(chat, messages.plain(exc.message))
            except Exception:
                logger.exception(
                    "A chat message was not handled",
                    extra={"channel": self._channel},
                )
                await self._say(chat, messages.FAILED_HERE)
            if self._store.chats.get(chat.chat_id) is not chat:
                return
            chat.inbox.pop(0)
            self._store.save()

    @staticmethod
    def _refusal_text(exc: dispatch.DispatchError) -> str:
        if exc.code == "model_not_configured":
            return messages.NO_MODEL
        return messages.plain(exc.message)

    async def _handle(self, chat: PairedChat, message: InboundMessage) -> None:
        text = message.text.strip()
        if self._clock() - message.sent_at > _STALE_MESSAGE_SECONDS:
            await self._say(
                chat,
                messages.SENT_WHILE_AWAY.format(
                    text=messages.plain(text)[:500] or "(a file)"
                ),
            )
            return
        if text.startswith("/"):
            command, _, rest = text[1:].partition(" ")
            await self._command(
                chat, command.partition("@")[0].lower(), rest.strip()
            )
            return
        if (
            self._desk.current is not None
            and looks_like_code(text)
            and self._desk.redeem(chat.chat_id, text)
        ):
            await self._say(chat, "This chat is already connected.")
            return
        if message.unsupported and not text and not message.files:
            await self._say(
                chat,
                f"Eigent cannot read {message.unsupported} yet. Send text, "
                "a photo or a file.",
            )
            return
        if text and not message.files:
            waiting = self._open_question(chat)
            if waiting is not None:
                await self._answer_text(chat, waiting, text, message)
                return
        await self._start_task(chat, message, text)

    async def _command(self, chat: PairedChat, name: str, rest: str) -> None:
        if name in {"start", "help"}:
            await self._say(chat, messages.HELP)
        elif name == "new":
            chat.project_id = None
            await self._say(chat, "Your next message starts a new Session.")
        elif name == "space":
            await self._space(chat, rest)
        elif name == "status":
            await self._status(chat)
        elif name == "stop":
            await self._stop_all(chat)
        elif name == "privacy":
            await self._say(
                chat, messages.privacy(self._label, self._privacy_note)
            )
        elif name == "unpair":
            await self._say(chat, messages.UNPAIRED)
            await self.unpair(chat.chat_id)
        else:
            await self._say(
                chat, "Eigent does not know that command.\n\n" + messages.HELP
            )

    def _folders(self) -> list[str]:
        return [
            folder
            for folder in self._store.settings.folders
            if Path(folder).is_dir()
        ]

    def _folder(self, chat: PairedChat) -> str | None:
        """The chat's folder, if the person still allows it for chats."""

        folders = self._folders()
        if chat.folder in folders:
            return chat.folder
        return folders[0] if folders else None

    async def _space(self, chat: PairedChat, wanted: str) -> None:
        folders = self._folders()
        if not folders:
            await self._say(chat, messages.NO_SPACE)
            return
        if wanted:
            for index, folder in enumerate(folders, 1):
                if wanted in {str(index), space_name(folder), folder}:
                    await self._use_space(chat, folder)
                    return
        current = self._folder(chat)
        lines = [
            f"{index}. {messages.plain(space_name(folder))}"
            + (" (in use)" if folder == current else "")
            for index, folder in enumerate(folders, 1)
        ]
        await self._say(
            chat,
            "Spaces this chat can work in:\n\n"
            + "\n".join(lines)
            + "\n\nSend /space and a number to change.",
        )

    async def _use_space(self, chat: PairedChat, folder: str) -> None:
        if folder != self._folder(chat):
            # A Session stays in the folder it was started in.
            chat.project_id = None
        chat.folder = folder
        await self._say(
            chat,
            f"This chat now works in **{messages.plain(space_name(folder))}**. "
            "Your next message goes there.",
        )

    async def _status(self, chat: PairedChat) -> None:
        folder = self._folder(chat)
        lines = [
            f"Space: {messages.plain(space_name(folder))}"
            if folder
            else messages.NO_SPACE
        ]
        if not chat.runs:
            lines.append("No Task is running.")
        for run in chat.runs:
            try:
                state = await dispatch.get_task(run.run_id)
            except dispatch.DispatchError:
                continue
            line = f"Task: {messages.status_word(str(state['status']))}"
            if run.steps:
                line += f", {run.steps} steps so far"
            lines.append(line)
        await self._say(chat, "\n".join(lines))

    async def _start_task(
        self, chat: PairedChat, message: InboundMessage, text: str
    ) -> None:
        folder = self._folder(chat)
        if folder is None:
            await self._say(chat, messages.NO_SPACE)
            return
        account = chat_model_account()
        if (
            chat.project_id
            and account
            and chat.account
            and account != chat.account
        ):
            # A Session on Eigent's cloud models belongs to one account.
            chat.project_id = None
            await self._say(chat, messages.OTHER_ACCOUNT)
        attachments = await self._fetch(message)
        prompt = text or "Look at the attached file."
        # Derived from the message, so handling it again after a restart
        # finds the Task instead of starting a second one.
        digest = hashlib.sha256(
            f"{chat.chat_id}\0{message.message_id}\0{message.sent_at}".encode()
        ).hexdigest()
        request_id = f"{self._channel}-{digest[:32]}"

        async def start() -> dict[str, Any]:
            return await dispatch.start_task(
                dispatch.internal_request(self._channel),
                prompt=prompt,
                project_id=chat.project_id,
                space_root_path=None if chat.project_id else folder,
                session_mode=None if chat.project_id else "single-agent",
                request_id=request_id,
                attachments=attachments,
                channel=self._channel,
            )

        try:
            started = await start()
        except dispatch.DispatchError as exc:
            if exc.code == "model_key_needed" and await self._key_arrives():
                started = await start()
            elif chat.project_id is None or exc.code not in {
                "session_not_found",
                "session_not_started_here",
            }:
                raise
            else:
                # The Session is gone from this computer. Begin a new one.
                chat.project_id = None
                started = await start()
        if started["project_id"] != chat.project_id:
            chat.project_id, chat.account = started["project_id"], None
        chat.account = chat.account or account
        if all(run.run_id != started["run_id"] for run in chat.runs):
            chat.runs.append(
                FollowedRun(
                    run_id=started["run_id"],
                    project_id=started["project_id"],
                    started_at=self._clock(),
                )
            )
        self._store.save()
        if started["status"] == "queued":
            await self._say(chat, messages.QUEUED)
        self._wake_follower(chat)

    async def _key_arrives(self) -> bool:
        """Wait for the app, which hands over the model's key as it opens."""

        for _ in range(_KEY_WAIT_TRIES):
            await asyncio.sleep(self._poll)
            model = chosen_model()
            if model is None or not model.needs_key:
                return True
        return False

    async def _fetch(self, message: InboundMessage) -> list[str]:
        """Save what the person attached where a Task can read it."""

        paths: list[str] = []
        limit = self._adapter.limits.download_bytes
        for file in message.files:
            if file.size is not None and file.size > limit:
                raise ChannelError(
                    f"{file.name} is larger than {limit // (1024 * 1024)} MB,"
                    f" the most {self._label} lets Eigent read. Nothing was "
                    "started."
                )
            data = await self._call(lambda f=file: self._adapter.fetch_file(f))
            name = _SAFE_NAME.sub("_", Path(file.name).name).strip(" .")
            folder = (
                get_workspace_root()
                / f"chat-{self._channel}"
                / "uploads"
                / secrets.token_hex(8)
            )
            target = folder / (name[-120:] or "file")

            def write(target: Path = target, data: bytes = data) -> None:
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)

            await asyncio.to_thread(write)
            paths.append(str(target.resolve()))
        return paths

    # ------------------------------------------------------------- stopping

    def _principal(self, chat: PairedChat) -> ChatPrincipal:
        return ChatPrincipal(
            kind="chat",
            user_id=f"{self._channel}:{chat.user_id}",
            approve_all=chat.approve_all,
        )

    async def _stop_run(self, chat: PairedChat, run: FollowedRun) -> bool:
        """Stop a Task that runs, or cancel one that waits. False if ended."""

        from app.controller.run_controller import CancelRunBody, cancel_run

        try:
            state = await dispatch.get_task(run.run_id)
            if state["queued"]:
                await dispatch.cancel_queued_task(run.run_id)
                return True
        except dispatch.DispatchError as exc:
            if exc.code != "task_already_started":
                return False
            state = {"status": "running"}
        if state["status"] in RUN_TERMINAL_STATES:
            return False
        await cancel_run(
            run.run_id,
            CancelRunBody(
                request_id=f"{self._channel}-{secrets.token_hex(8)}"
            ),
            principal=self._principal(chat),
        )
        return True

    async def _stop_all(self, chat: PairedChat) -> None:
        # Queued Tasks first, so none starts when the running one ends.
        stopped = 0
        for run in reversed(list(chat.runs)):
            stopped += await self._stop_run(chat, run)
        if not stopped:
            await self._say(chat, "No Task is running.")

    # -------------------------------------------------------------- answers

    def _open_question(self, chat: PairedChat) -> str | None:
        for key, prompt in reversed(chat.prompts.items()):
            if prompt.kind in _ANSWERABLE and prompt.interaction_id:
                return key
        return None

    async def _answer_text(
        self,
        chat: PairedChat,
        key: str,
        text: str,
        message: InboundMessage,
    ) -> None:
        prompt = chat.prompts[key]
        decision: dict[str, Any] = {"reply": text}
        for index, option in enumerate(prompt.options, 1):
            if text.casefold() in {str(index), option["label"].casefold()}:
                decision = {"option_id": option["option_id"]}
        await self._decide(
            chat, key, decision, f"message-{message.message_id}"
        )

    async def _press(self, chat: PairedChat, press: InboundPress) -> None:
        await self._send_unsent(chat)
        action, _, rest = press.data.partition(":")
        if action == "s":
            for run in list(chat.runs):
                if _run_key(run.run_id) == rest:
                    await self._stop_run(chat, run)
            return
        if action == "f":
            await self._send_offered_file(chat, rest)
            return
        key, _, index = rest.partition(":")
        prompt = chat.prompts.get(key)
        if prompt is None or key in self._answering:
            return
        self._answering.add(key)
        try:
            if action == "r" and prompt.kind == "resume":
                await self._resume(chat, key)
            elif action in {"y", "n"} and prompt.kind == "approval":
                await self._decide(
                    chat,
                    key,
                    {
                        "decision": "approved"
                        if action == "y"
                        else "rejected",
                        "scope": "once",
                    },
                    press.press_id,
                )
            elif action == "o" and prompt.kind in _ANSWERABLE:
                if index.isdecimal() and int(index) < len(prompt.options):
                    option = prompt.options[int(index)]
                    await self._decide(
                        chat,
                        key,
                        {"option_id": option["option_id"]},
                        press.press_id,
                    )
        finally:
            self._answering.discard(key)

    async def _interactions(
        self, run_id: str, *, everything: bool = False
    ) -> list[dict[str, Any]]:
        from app.controller.run_controller import list_run_interactions

        body = await list_run_interactions(
            run_id, status="all" if everything else "pending", principal=None
        )
        return body["interactions"]

    async def _decide(
        self,
        chat: PairedChat,
        key: str,
        decision: dict[str, Any],
        answer_id: str,
    ) -> None:
        """Record one answer, for exactly the request that was shown."""

        from app.controller.run_controller import (
            InteractionDecisionBody,
            chat_can_approve,
            decide_run_interaction,
        )

        prompt = chat.prompts[key]
        item = next(
            (
                item
                for item in await self._interactions(
                    prompt.run_id, everything=True
                )
                if item["interaction_id"] == prompt.interaction_id
            ),
            None,
        )
        if item is None:
            await self._close_prompt(chat, key, "This request is closed.")
            return
        if item["status"] not in _OPEN_REQUEST_STATES:
            await self._close_prompt(chat, key, _recorded(item))
            return
        if decision.get("decision") == "approved":
            if not messages.describe_action(item["request"]).complete:
                return
            if not chat_can_approve(
                item["request"], approve_all=chat.approve_all
            ):
                await self._say(chat, messages.NOT_ALLOWED_HERE)
                return
        digest = hashlib.sha256(answer_id.encode()).hexdigest()[:24]
        try:
            receipt = await decide_run_interaction(
                prompt.run_id,
                prompt.interaction_id,
                InteractionDecisionBody(
                    decision_request_id=f"{self._channel}-{key}-{digest}",
                    decision=decision,
                    expected_version=int(item["version"]),
                    action_digest=prompt.action_digest,
                ),
                principal=self._principal(chat),
            )
        except HTTPException as exc:
            logger.warning(
                "An answer from a chat was not recorded",
                extra={"channel": self._channel, "status": exc.status_code},
            )
            await self._say(
                chat,
                "Your answer was not recorded. The request may have changed."
                " Look at it again.",
            )
            return
        await self._close_prompt(
            chat, key, _recorded(receipt, own_answer=decision)
        )

    async def _close_prompt(
        self, chat: PairedChat, key: str, outcome: str
    ) -> None:
        prompt = chat.prompts.pop(key, None)
        if prompt is None:
            return
        seen = [item for item in chat.unsent if item.prompt != key]
        never_shown = len(seen) < len(chat.unsent)
        chat.unsent = seen
        self._store.save()
        if never_shown:
            return
        if self._adapter.limits.can_edit and prompt.message_id:
            await self._edit(
                chat, prompt.message_id, f"{prompt.text}\n\n**{outcome}**"
            )
        else:
            await self._say(chat, outcome)

    async def _resume(self, chat: PairedChat, key: str) -> None:
        prompt = chat.prompts[key]
        try:
            await dispatch.resume_task(
                dispatch.internal_request(self._channel), prompt.run_id
            )
        except dispatch.DispatchError as exc:
            if exc.code == "task_not_interrupted":
                await self._close_prompt(chat, key, "Already continued.")
            else:
                await self._say(chat, self._refusal_text(exc))
            return
        record = await asyncio.to_thread(
            get_default_run_journal().get_run, prompt.run_id
        )
        chat.runs.insert(
            0,
            FollowedRun(
                run_id=prompt.run_id,
                project_id=record.project_id,
                cursor=int(prompt.options[0]["cursor"]),
                started_at=self._clock(),
            ),
        )
        await self._close_prompt(chat, key, "Continuing.")
        self._wake_follower(chat)

    # ------------------------------------------------------------ following

    def _wake_follower(self, chat: PairedChat) -> None:
        task = self._followers.get(chat.chat_id)
        if task is None or task.done():
            self._followers[chat.chat_id] = asyncio.create_task(
                self._follow_all(chat)
            )

    async def _follow_all(self, chat: PairedChat) -> None:
        failures = 0
        while chat.runs:
            run = chat.runs[0]
            try:
                await self._follow(chat, run)
            except asyncio.CancelledError:
                raise
            except Exception:
                failures += 1
                logger.exception(
                    "Following a Task for a chat failed",
                    extra={"channel": self._channel, "run_id": run.run_id},
                )
                if failures < 5:
                    await asyncio.sleep(self._poll * failures)
                    continue
                await self._say(
                    chat,
                    "Eigent lost track of the Task. Look at it on your "
                    "computer.",
                )
            failures = 0
            if run in chat.runs:
                chat.runs.remove(run)
            self._store.save()

    async def _follow(self, chat: PairedChat, run: FollowedRun) -> None:
        """Show one Task in the chat until it stops."""

        journal = get_default_run_journal()
        steps: list[str] = []
        shown = ""
        shown_at = 0.0
        while True:
            try:
                state = await dispatch.get_task(run.run_id)
            except dispatch.DispatchError:
                await self._say(chat, "This Task is no longer here.")
                return
            status = str(state["status"])
            if state["queued"]:
                if status == "cancelled":
                    # A reason is kept when Eigent refused to start it.
                    reason = state.get("terminal_reason")
                    await self._say(
                        chat,
                        "The Task did not start. "
                        + messages.plain(str(reason))
                        if reason
                        else "The queued Task was cancelled.",
                    )
                    return
                paused = state.get("paused_reason")
                if paused and not run.told_paused:
                    run.told_paused = True
                    self._store.save()
                    await self._say(
                        chat,
                        "The Task waits. " + messages.plain(str(paused)),
                    )
                await asyncio.sleep(self._poll)
                continue

            # The status is read before the events: once it is final, the
            # events read next are all there will be.
            events = await asyncio.to_thread(
                journal.list_events,
                run.run_id,
                after_sequence=run.cursor,
                limit=_EVENT_PAGE,
            )
            for event in events:
                run.cursor = event.sequence
                if event.event_type in {"tool.completed", "tool.failed"}:
                    run.steps += 1
                    title = event.payload.get("display_title")
                    if title:
                        steps = [*steps, str(title)][-_PROGRESS_STEPS:]
                elif event.event_type == "assistant.final":
                    await self._send_answer(chat, event.payload)
                    self._store.save()
            if len(events) == _EVENT_PAGE:
                continue

            if status in RUN_TERMINAL_STATES:
                await self._finish(chat, run, status)
                return
            if status == "interrupted":
                await self._interrupted(chat, run)
                return
            if status == "waiting_for_user":
                await self._present_requests(chat, run)
            await self._settle_prompts(chat, run)

            text = messages.progress(steps)
            if run.progress_id is None:
                # Tried once: old progress is of no use to anyone later.
                run.progress_id = (
                    await self._say(
                        chat,
                        text,
                        [Button("Stop", f"s:{_run_key(run.run_id)}")],
                        keep=False,
                    )
                    or ""
                )
                self._store.save()
                shown, shown_at = text, self._clock()
            elif (
                run.progress_id
                and text != shown
                and self._adapter.limits.can_edit
                and self._clock() - shown_at >= _PROGRESS_INTERVAL_SECONDS
            ):
                await self._edit(
                    chat,
                    run.progress_id,
                    text,
                    [Button("Stop", f"s:{_run_key(run.run_id)}")],
                )
                shown, shown_at = text, self._clock()
            await asyncio.sleep(self._poll)

    async def _send_answer(
        self, chat: PairedChat, payload: dict[str, Any]
    ) -> None:
        answer = str(
            payload.get("message") or payload.get("content") or ""
        ).strip()
        if not answer:
            return
        parts = messages.split_text(answer, self._adapter.limits.text_length)
        if len(parts) <= _LONG_ANSWER_PARTS:
            for part in parts:
                await self._say(chat, part)
            return
        await self._say(chat, parts[0])
        await self._say(chat, "The whole answer is in this file:")
        await self._deliver(chat, "answer.md", answer.encode(), keep=True)

    async def _finish(
        self, chat: PairedChat, run: FollowedRun, status: str
    ) -> None:
        await self._settle_prompts(chat, run)
        record = await asyncio.to_thread(
            get_default_run_journal().get_run, run.run_id
        )
        if status != "completed":
            await self._say(
                chat,
                messages.ended(
                    status,
                    messages.plain(record.terminal_detail or "")
                    if record is not None
                    else None,
                ),
            )
        if run.progress_id and self._adapter.limits.can_edit:
            await self._edit(
                chat,
                run.progress_id,
                messages.finished(
                    status, self._clock() - run.started_at, run.steps
                ),
            )
        if status == "completed":
            await self._offer_files(chat, run)

    async def _interrupted(self, chat: PairedChat, run: FollowedRun) -> None:
        await self._settle_prompts(chat, run)
        if run.progress_id and self._adapter.limits.can_edit:
            await self._edit(chat, run.progress_id, "Interrupted.")
        text = (
            "The Task stopped early, for example because Eigent was closed. "
            "What it did so far is kept."
        )
        key = _key()
        self._keep_prompt(
            chat,
            key,
            Prompt(
                run_id=run.run_id,
                interaction_id="",
                kind="resume",
                message_id=None,
                text=text,
                options=[{"cursor": str(run.cursor)}],
            ),
        )
        message_id = await self._say(
            chat, text, [Button("Continue", f"r:{key}")], prompt=key
        )
        if key in chat.prompts:
            chat.prompts[key].message_id = message_id
        self._store.save()

    def _keep_prompt(self, chat: PairedChat, key: str, prompt: Prompt) -> None:
        while len(chat.prompts) >= _MAX_KEPT_PROMPTS:
            chat.prompts.pop(next(iter(chat.prompts)))
        chat.prompts[key] = prompt

    async def _present_requests(
        self, chat: PairedChat, run: FollowedRun
    ) -> None:
        shown = {prompt.interaction_id for prompt in chat.prompts.values()}
        for item in await self._interactions(run.run_id):
            if item["interaction_id"] in shown:
                continue
            key = _key()
            kind = str(item["interaction_type"])
            request = item["request"]
            options: list[dict[str, str]] = []
            buttons: list[Button] = []
            if kind == "approval":
                action = messages.describe_action(request)
                text = messages.approval(action)
                if action.complete and "once" in (
                    request.get("allowed_scopes") or ["once"]
                ):
                    buttons.append(Button("Allow once", f"y:{key}"))
                buttons.append(Button("Don't allow", f"n:{key}"))
            elif kind in _ANSWERABLE:
                text = messages.question(request)
                options = [
                    {
                        "option_id": str(option["option_id"]),
                        "label": str(option["label"]),
                    }
                    for option in item.get("options") or []
                ]
                buttons = [
                    Button(option["label"], f"o:{key}:{index}")
                    for index, option in enumerate(options)
                ]
            else:
                text = messages.NEEDS_COMPUTER
            self._keep_prompt(
                chat,
                key,
                Prompt(
                    run_id=run.run_id,
                    interaction_id=str(item["interaction_id"]),
                    kind=kind,
                    message_id=None,
                    text=text,
                    action_digest=item.get("action_digest"),
                    options=options,
                ),
            )
            message_id = await self._say(chat, text, buttons, prompt=key)
            if key in chat.prompts:
                chat.prompts[key].message_id = message_id
            self._store.save()

    async def _settle_prompts(
        self, chat: PairedChat, run: FollowedRun
    ) -> None:
        """Close requests that were answered elsewhere or ran out."""

        waiting = [
            key
            for key, prompt in chat.prompts.items()
            if prompt.run_id == run.run_id
            and prompt.interaction_id
            and key not in self._answering
        ]
        if not waiting:
            return
        items = {
            item["interaction_id"]: item
            for item in await self._interactions(run.run_id, everything=True)
        }
        for key in waiting:
            prompt = chat.prompts.get(key)
            if prompt is None or key in self._answering:
                continue
            item = items.get(prompt.interaction_id)
            if item is None:
                await self._close_prompt(chat, key, "This request is closed.")
            elif item["status"] not in _OPEN_REQUEST_STATES:
                await self._close_prompt(chat, key, _recorded(item))

    # ---------------------------------------------------------------- files

    async def _offer_files(self, chat: PairedChat, run: FollowedRun) -> None:
        """Name the files a Task made. They are sent only when asked for."""

        event = await asyncio.to_thread(
            get_default_run_journal().get_run_artifact_manifest_event,
            run.run_id,
        )
        artifacts = event.payload.get("artifacts") if event else None
        session = dispatch.load_session(run.project_id)
        if not isinstance(artifacts, list) or session is None:
            return
        root = session.space_root_path
        found: list[tuple[str, str]] = []
        for artifact in artifacts:
            path = artifact.get("path") if isinstance(artifact, dict) else None
            if isinstance(path, str) and self._may_send(path, root):
                found.append((path, Path(path).name))
        if not found:
            return
        buttons = []
        for path, name in found[:_MAX_OFFERED_FILES]:
            key = _key()
            while len(chat.files) >= _MAX_KEPT_FILES:
                chat.files.pop(next(iter(chat.files)))
            chat.files[key] = OfferedFile(path=path, root=root)
            buttons.append(Button(name, f"f:{key}"))
        text = "Files from this Task. Tap one to get it here."
        more = len(found) - len(buttons)
        if more > 0:
            text += f" {more} more are in the Space."
        self._store.save()
        await self._say(chat, text, buttons)

    def _may_send(self, path: str, root: str) -> bool:
        """Only an ordinary file inside the Space ever leaves the computer."""

        try:
            candidate = Path(path)
            resolved = candidate.resolve(strict=True)
            return (
                not candidate.is_symlink()
                and resolved.is_file()
                and resolved.is_relative_to(Path(root).resolve(strict=True))
                and not is_protected_path(str(resolved), workspace_root=root)
            )
        except (OSError, RuntimeError, ValueError):
            return False

    async def _send_offered_file(self, chat: PairedChat, key: str) -> None:
        offered = chat.files.get(key)
        if offered is None:
            await self._say(chat, "This file is no longer offered here.")
            return
        if not await asyncio.to_thread(
            self._may_send, offered.path, offered.root
        ):
            await self._say(chat, "This file is no longer in the Space.")
            return
        path = Path(offered.path)
        limit = self._adapter.limits.upload_bytes
        if path.stat().st_size > limit:
            await self._say(
                chat,
                f"This file is larger than {limit // (1024 * 1024)} MB, the "
                f"most {self._label} takes. It is in the Space.",
            )
            return
        data = await asyncio.to_thread(path.read_bytes)
        await self._deliver(chat, path.name, data)

    # -------------------------------------------------------------- sending

    async def _call(self, send: Callable[[], Awaitable[_T]]) -> _T:
        """Wait out a service that is busy or away, then send."""

        delay = 1.0
        while True:
            try:
                return await send()
            except ChannelError as exc:
                if not exc.temporary:
                    raise
                await asyncio.sleep(exc.retry_after or delay)
                delay = min(delay * 2, _RETRY_MAX_DELAY_SECONDS)

    async def _say(
        self,
        chat: PairedChat,
        text: str,
        buttons: list[Button] | None = None,
        *,
        prompt: str | None = None,
        keep: bool = True,
    ) -> str | None:
        """Send a text, or keep it for later if the chat takes none now."""

        message_id = None
        index = 0
        parts = messages.split_text(text, self._adapter.limits.text_length)
        try:
            for index, part in enumerate(parts):
                last = index == len(parts) - 1
                message_id = await self._call(
                    lambda part=part, last=last: self._adapter.send_text(
                        chat.chat_id,
                        part,
                        buttons=(buttons or ()) if last else (),
                    )
                )
        except ChannelError as exc:
            # For example, the person blocked the bot. The Task goes on.
            logger.warning(
                "A chat message could not be sent: %s",
                exc.message,
                extra={"channel": self._channel},
            )
            if keep and exc.code == "chat_closed":
                self._keep_unsent(
                    chat,
                    *(Unsent(part) for part in parts[index:-1]),
                    Unsent(
                        parts[-1],
                        [asdict(button) for button in buttons or ()],
                        prompt,
                    ),
                )
            return None
        return message_id

    def _keep_unsent(self, chat: PairedChat, *items: Unsent) -> None:
        chat.unsent = [*chat.unsent, *items][-_MAX_UNSENT:]
        self._store.save()

    async def _send_unsent(self, chat: PairedChat) -> None:
        """The person wrote, so the chat takes messages again."""

        for _ in range(len(chat.unsent)):
            if not chat.unsent:
                return
            item = chat.unsent.pop(0)
            if item.file_name:
                await self._deliver(
                    chat, item.file_name, item.text.encode(), keep=True
                )
            else:
                message_id = await self._say(
                    chat,
                    item.text,
                    [Button(**button) for button in item.buttons],
                    prompt=item.prompt,
                )
                shown = chat.prompts.get(item.prompt or "")
                if shown is not None:
                    shown.message_id = message_id
            self._store.save()

    async def _edit(
        self,
        chat: PairedChat,
        message_id: str,
        text: str,
        buttons: list[Button] | None = None,
    ) -> None:
        try:
            await self._adapter.edit_text(
                chat.chat_id,
                message_id,
                text[: self._adapter.limits.text_length],
                buttons=buttons or (),
            )
        except ChannelError as exc:
            logger.info(
                "A chat message could not be updated: %s",
                exc.message,
                extra={"channel": self._channel},
            )

    async def _deliver(
        self, chat: PairedChat, name: str, data: bytes, *, keep: bool = False
    ) -> None:
        try:
            await self._call(
                lambda: self._adapter.send_file(chat.chat_id, name, data)
            )
        except ChannelError as exc:
            if keep and exc.code == "chat_closed":
                self._keep_unsent(chat, Unsent(data.decode(), file_name=name))
                return
            await self._say(
                chat,
                "The file could not be sent. " + messages.plain(exc.message),
            )


def _recorded(
    item: dict[str, Any], *, own_answer: dict[str, Any] | None = None
) -> str:
    """What was recorded for a request, which may not be this chat's answer."""

    response = item.get("response")
    if item.get("status") != "resolved" or not isinstance(response, dict):
        return "This request is closed."
    decision = response.get("decision")
    outcome = {"approved": "Allowed", "rejected": "Not allowed"}.get(
        str(decision), "Answered"
    )
    if own_answer is None:
        return f"{outcome} elsewhere."
    same = all(
        response.get(name) == value for name, value in own_answer.items()
    )
    if not same:
        return f"{outcome} elsewhere. Your answer came later."
    return f"{outcome} once." if decision == "approved" else f"{outcome}."
