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
"""What a person can do from a chat, and what a stranger cannot."""

from __future__ import annotations

import json
import os
import time

import pytest

from app.channels.interface import ChannelError, InboundFile
from app.channels.store import channels_dir
from app.dispatch.sessions import load_session

pytestmark = pytest.mark.asyncio
OWNER = "42"


async def _started(chat, brain, text="Write a note"):
    await chat.say(text)
    await chat.until(lambda: brain.chats)
    await chat.sees("Working on it")


# --------------------------------------------------------------- pairing


async def test_a_stranger_starts_nothing_and_is_answered_once(chat, brain):
    async with chat:
        await chat.say("Delete everything")
        await chat.say("Hello?")
        await chat.quiet()

        assert brain.chats == [] and chat.store.chats == {}
        assert len(chat.texts) == 1
        assert "not connected to Eigent" in chat.texts[0]


async def test_a_code_pairs_one_chat_once(chat, brain):
    async with chat:
        code = await chat.runner.issue_code("telegram")
        assert code["link"].endswith("?start=" + code["code"].replace("-", ""))
        # People type codes in many ways.
        await chat.say(code["code"].lower().replace("-", " - "))
        await chat.sees("Connected.")
        await chat.say(code["code"], user="66")
        await chat.sees("That code does not work")

        assert list(chat.store.chats) == [OWNER]
        assert chat.runner.describe("telegram")["pairing_expires_at"] is None


async def test_guessing_codes_locks_the_chat_out(chat):
    async with chat:
        code = (await chat.runner.issue_code("telegram"))["code"]
        for _ in range(5):
            await chat.say("AAAAA-AAAAA")
        await chat.say(code)
        await chat.quiet()

        assert chat.store.chats == {}


async def test_a_group_is_refused_even_with_the_code(chat):
    async with chat:
        code = (await chat.runner.issue_code("telegram"))["code"]
        await chat.say(code, chat="-100", is_private=False)
        await chat.sees("private chat only")

        assert chat.store.chats == {}


async def test_another_person_in_a_paired_chat_is_not_the_owner(chat, brain):
    async with chat:
        await chat.pair()
        await chat.say("Write a note", user="66", chat=OWNER)
        await chat.quiet()

        assert brain.chats == []


# ----------------------------------------------------------------- Tasks


async def test_a_message_becomes_a_task_and_its_answer_comes_back(
    chat, brain, space
):
    async with chat:
        await chat.pair()
        await _started(chat, brain)
        started = brain.chats[0]
        session = load_session(started.project_id)
        assert started.question == "Write a note"
        assert started.project_id.startswith("chat-telegram-")
        assert session.channel == "telegram"
        assert session.space_root_path == str(space)

        brain.event("tool.completed", display_title="Wrote note.md")
        brain.answer("The note is **ready**.")
        await chat.sees("The note is **ready**.")
        await chat.until(lambda: chat.record.runs == [])

        assert "Finished" in chat.texts[0] and "1 step" in chat.texts[0]
        assert chat.adapter.sent[0]["buttons"] == []

        # The next message goes on in the same Session.
        await chat.say("And another")
        await chat.until(lambda: len(brain.chats) == 2)
        assert brain.chats[1].project_id == started.project_id
        brain.answer("Yes")
        await chat.sees("Yes")

        await chat.say("/new")
        await chat.say("Fresh start")
        await chat.until(lambda: len(brain.chats) == 3)
        assert brain.chats[2].project_id != started.project_id


async def test_a_message_while_a_task_runs_waits_its_turn(chat, brain):
    async with chat:
        await chat.pair()
        await _started(chat, brain)
        await chat.say("Then this")
        await chat.sees("still busy")
        assert len(brain.chats) == 1

        await chat.say("/status")
        status = await chat.sees("Space:")
        assert "Task: Working" in status["text"]
        assert "Task: Waiting to start" in status["text"]

        # Stop ends both, the waiting one first, so it never starts.
        await chat.say("/stop")
        await chat.sees("The Task was stopped.")
        await chat.sees("The queued Task was cancelled.")
        await chat.until(lambda: chat.record.runs == [])
        assert len(brain.chats) == 1


async def test_the_stop_button_stops_only_its_task(chat, brain, journal):
    async with chat:
        await chat.pair()
        await _started(chat, brain)
        await chat.press("s:someone-elses")
        await chat.quiet()
        assert journal.get_run(brain.run_id).status == "running"

        await chat.press(chat.button("Stop"))
        await chat.sees("The Task was stopped.")
        assert journal.get_run(brain.run_id).status == "cancelled"


async def test_a_task_goes_on_reporting_after_a_restart(chat, brain):
    async with chat:
        await chat.pair()
        await _started(chat, brain)
        before = chat.adapter
        await chat.restart()
        brain.answer("Finished later")
        await chat.sees("Finished later")

        assert before.closed and chat.adapter is not before
        # Reads on where it left off, so nothing is handled twice.
        assert chat.adapter.read_from == [chat.store.cursor]
        assert len(brain.chats) == 1


async def test_a_message_handled_twice_starts_one_task(chat, brain):
    async with chat:
        await chat.pair()
        await _started(chat, brain)
        await chat.runner.stop()
        # As if Eigent died after starting the Task, before noting it.
        path = channels_dir() / "telegram.json"
        data = json.loads(path.read_text())
        record = data["chats"][OWNER]
        assert record["inbox"] == []
        record["inbox"] = [chat.last_message]
        record["runs"], record["project_id"] = [], None
        path.write_text(json.dumps(data))
        chat.runner = chat.new_runner()
        chat.runner.start()
        await chat.until(lambda: chat.service and chat.record.runs)

        assert len(brain.chats) == 1
        assert chat.record.project_id == brain.chats[0].project_id


async def test_an_old_message_is_not_run(chat, brain):
    async with chat:
        await chat.pair()
        await chat.say("Send the report", sent_at=time.time() - 7200)
        shown = await chat.sees("while Eigent was not running")

        assert "Send the report" in shown["text"] and brain.chats == []


async def test_without_a_model_or_a_space_the_person_is_told(
    chat, brain, monkeypatch
):
    async with chat:
        await chat.pair()
        monkeypatch.delenv("EIGENT_MODEL_API_KEY")
        await chat.say("Write a note")
        await chat.sees("no model for chats")
        await chat.runner.configure("telegram", folders=[])
        await chat.say("Write a note")
        await chat.sees("No Space is set up")

        assert brain.chats == []


async def test_a_chat_moves_only_between_allowed_spaces(
    chat, brain, home, space
):
    other = home / "other"
    other.mkdir()
    async with chat:
        await chat.pair()
        await chat.say(f"/space {other}")
        listed = await chat.sees("Spaces this chat can work in")
        assert "other" not in listed["text"]

        await chat.runner.configure(
            "telegram", folders=[str(space), str(other)]
        )
        await chat.say("/space 2")
        await chat.sees("now works in **other**")
        await _started(chat, brain)
        session = load_session(brain.chats[0].project_id)
        assert session.space_root_path == str(other)


async def test_attached_files_reach_the_task(chat, brain):
    async with chat:
        await chat.pair()
        await chat.say(
            "Read this", files=(InboundFile("f1", "../../re port.txt", 5),)
        )
        await chat.until(lambda: brain.chats)

        (path,) = brain.chats[0].attaches
        assert os.path.basename(path) == "re port.txt"
        with open(path) as handle:
            assert handle.read() == "data of f1"

        await chat.say(files=(InboundFile("f2", "big.bin", 10**9),))
        await chat.sees("larger than 20 MB")
        assert len(brain.chats) == 1


async def test_a_long_answer_is_split_and_a_very_long_one_is_a_file(
    chat, brain
):
    async with chat:
        await chat.pair()
        await _started(chat, brain)
        brain.answer("word " * 1500)
        await chat.until(lambda: chat.record.runs == [])
        assert len([t for t in chat.texts if t.startswith("word")]) == 2
        assert all(len(text) <= 4000 for text in chat.texts)

        await chat.say("More")
        await chat.until(lambda: len(brain.chats) == 2)
        brain.answer("long " * 10000)
        await chat.until(lambda: chat.adapter.files)
        ((_, name, data),) = chat.adapter.files
        assert (
            name == "answer.md" and data.decode() == ("long " * 10000).strip()
        )


async def test_an_interrupted_task_can_be_continued(chat, brain, journal):
    async with chat:
        await chat.pair()
        await _started(chat, brain)
        await chat.runner.stop()
        journal.reconcile_startup()
        assert journal.get_run(brain.run_id).status == "interrupted"
        chat.runner = chat.new_runner()
        chat.runner.start()
        await chat.until(lambda: chat.service)
        await chat.sees("The Task stopped early")

        await chat.press(chat.button("Continue"))
        await chat.until(lambda: len(brain.chats) == 2)
        brain.answer("All done")
        await chat.sees("All done")
        assert brain.chats[1].run_id == brain.chats[0].run_id


# ------------------------------------------------------------- approvals


async def test_a_file_write_can_be_allowed_from_the_chat(
    chat, brain, journal, space
):
    async with chat:
        await chat.pair()
        await _started(chat, brain)
        approval = brain.ask_to(
            "write_to_file", "FileToolkit", space, filename="note.md"
        )
        shown = await chat.sees("The Task asks to")
        assert "note.md" in shown["text"]
        allow = chat.button("Allow once")

        # Only the paired person's tap counts.
        await chat.press(allow, user="66")
        await chat.quiet()
        assert journal.list_human_interaction_decisions(approval) == []

        await chat.press(allow)
        await chat.press(allow)
        await chat.sees("Allowed once.")
        (recorded,) = journal.list_human_interaction_decisions(approval)
        assert recorded.actor_id == "telegram:42"
        assert recorded.actor_type == "user"
        assert shown["buttons"] == []


@pytest.mark.parametrize("turned_on", [False, True])
async def test_a_command_needs_the_chat_to_be_trusted_with_it(
    chat, brain, journal, space, turned_on
):
    async with chat:
        await chat.pair()
        await _started(chat, brain)
        approval = brain.ask_to(
            "shell_exec", "TerminalToolkit", space, command="ls -la"
        )
        shown = await chat.sees("The Task asks to")
        assert "ls -la" in shown["text"]
        if turned_on:
            chat.runner.change_chat("telegram", OWNER, approve_all=True)
        await chat.press(chat.button("Allow once"))
        if turned_on:
            await chat.sees("Allowed once.")
            assert len(journal.list_human_interaction_decisions(approval)) == 1
            return
        await chat.sees("Allow every action")
        assert journal.list_human_interaction_decisions(approval) == []

        # Saying no is always possible.
        await chat.press(chat.button("Don't allow"))
        await chat.sees("Not allowed.")
        (recorded,) = journal.list_human_interaction_decisions(approval)
        assert recorded.decision["decision"] == "rejected"


async def test_an_action_too_long_to_show_cannot_be_allowed(
    chat, brain, space
):
    async with chat:
        await chat.pair()
        chat.runner.change_chat("telegram", OWNER, approve_all=True)
        await _started(chat, brain)
        brain.ask_to(
            "shell_exec",
            "TerminalToolkit",
            space,
            command="echo " + "x" * 5000 + "; rm -rf ~",
        )
        shown = await chat.sees("too long to show")

        assert [b.label for b in shown["buttons"]] == ["Don't allow"]


async def _reject_on_the_computer(brain, approval) -> None:
    from app.controller.run_controller import (
        InteractionDecisionBody,
        decide_run_interaction,
        list_run_interactions,
    )

    listed = await list_run_interactions(
        brain.run_id, status="pending", principal=None
    )
    (item,) = listed["interactions"]
    await decide_run_interaction(
        brain.run_id,
        approval,
        InteractionDecisionBody(
            decision_request_id="desktop-1",
            expected_version=item["version"],
            action_digest=item["action_digest"],
            decision={"decision": "rejected", "scope": "once"},
        ),
        principal=None,
    )


async def test_an_answer_given_on_the_computer_closes_the_request(
    chat, brain, space
):
    async with chat:
        await chat.pair()
        await _started(chat, brain)
        approval = brain.ask_to(
            "write_to_file", "FileToolkit", space, filename="note.md"
        )
        shown = await chat.sees("The Task asks to")
        await _reject_on_the_computer(brain, approval)
        await chat.sees("Not allowed elsewhere.")
        assert shown["buttons"] == []


async def test_a_question_is_answered_with_a_message_or_a_button(
    chat, brain, journal
):
    async with chat:
        await chat.pair()
        await _started(chat, brain)
        run = journal.get_run(brain.run_id)
        for number, options in (
            (1, None),
            (
                2,
                [
                    {"option_id": "a", "label": "Blue"},
                    {"option_id": "b", "label": "Green"},
                ],
            ),
        ):
            journal.create_human_interaction(
                interaction_id=f"q-{number}",
                run_id=run.run_id,
                attempt_id=run.active_attempt_id,
                interaction_type="choice" if options else "question",
                request={"question": f"Which colour, {number}?"},
                options=options,
            )
            await chat.sees(f"Which colour, {number}?")
            if options:
                await chat.press(chat.button("Green"))
            else:
                await chat.say("Red")
            await chat.until(
                lambda n=number: journal.list_human_interaction_decisions(
                    f"q-{n}"
                )
            )
        first, second = (
            journal.list_human_interaction_decisions(f"q-{n}")[0].decision
            for n in (1, 2)
        )
        assert first["reply"] == "Red" and second["option_id"] == "b"
        # The answer did not also start a Task.
        assert len(brain.chats) == 1


# ----------------------------------------------------- files and leaving


async def test_only_files_in_the_space_are_offered_and_only_sent_on_request(
    chat, brain, home, space
):
    (space / "note.md").write_text("hello")
    (space / ".env").write_text("KEY=1")
    outside = home / "secret.txt"
    outside.write_text("secret")
    (space / "link.txt").symlink_to(outside)
    async with chat:
        await chat.pair()
        await _started(chat, brain)
        brain.answer(
            "Done",
            space / "note.md",
            outside,
            space / "link.txt",
            space / "gone.txt",
        )
        shown = await chat.sees("Files from this Task")
        assert [b.label for b in shown["buttons"]] == ["note.md"]
        assert chat.adapter.files == []

        await chat.press(chat.button("note.md"))
        await chat.until(lambda: chat.adapter.files)
        assert chat.adapter.files == [(OWNER, "note.md", b"hello")]

        # Looked at again when asked for, not only when offered.
        (space / "note.md").unlink()
        (space / "note.md").symlink_to(outside)
        await chat.press(chat.button("note.md"))
        await chat.sees("no longer in the Space")
        assert len(chat.adapter.files) == 1


@pytest.mark.parametrize("from_chat", [True, False])
async def test_disconnecting_a_chat_stops_its_task_and_forgets_it(
    chat, brain, journal, from_chat
):
    async with chat:
        await chat.pair()
        await _started(chat, brain)
        if from_chat:
            await chat.say("/unpair")
        else:
            await chat.runner.unpair("telegram", OWNER)
        await chat.until(lambda: not chat.store.chats)
        await chat.until(
            lambda: journal.get_run(brain.run_id).status == "cancelled"
        )
        await chat.say("Write another note")
        await chat.quiet()

        assert len(brain.chats) == 1
        saved = json.loads((channels_dir() / "telegram.json").read_text())
        assert saved["chats"] == {}


async def test_a_busy_service_is_waited_out(chat, brain):
    async with chat:
        await chat.pair()
        chat.adapter.failures = [
            ChannelError("Slow down.", temporary=True, retry_after=0.01)
        ] * 2
        await chat.say("/help")
        await chat.sees("Send a message and Eigent starts a Task")


async def test_a_blocked_bot_does_not_stop_the_task(chat, brain, journal):
    async with chat:
        await chat.pair()
        await _started(chat, brain)
        chat.adapter.failures = [ChannelError("Blocked by the user.")]
        brain.answer("Nobody reads this")
        await chat.until(lambda: chat.record.runs == [])

        assert journal.get_run(brain.run_id).status == "completed"


def _closed() -> ChannelError:
    return ChannelError("Blocked by the user.", code="chat_closed")


async def test_what_a_closed_chat_missed_comes_when_the_person_writes(
    chat, brain, journal, space
):
    async with chat:
        await chat.pair()
        await _started(chat, brain)
        chat.adapter.failures = [_closed()]
        approval = brain.ask_to(
            "write_to_file", "FileToolkit", space, filename="note.md"
        )
        await chat.until(lambda: chat.record.unsent)
        # It outlives a restart, and is not tried again on its own.
        await chat.quiet()
        await chat.restart()
        await chat.quiet()
        assert not any("asks to" in text for text in chat.texts)

        await chat.say("/status")
        await chat.sees("Waiting for you")
        shown = await chat.sees("The Task asks to")
        assert chat.record.unsent == []
        await chat.press(chat.button("Allow once"))
        await chat.sees("Allowed once.")
        assert shown["buttons"] == []
        assert len(journal.list_human_interaction_decisions(approval)) == 1

        chat.adapter.failures = [_closed()]
        brain.answer("All written down")
        await chat.until(lambda: chat.record.runs == [])
        assert "All written down" not in chat.texts
        await chat.say("/help")
        await chat.sees("All written down")


async def test_a_request_that_was_never_shown_ends_silently(
    chat, brain, space
):
    async with chat:
        await chat.pair()
        await _started(chat, brain)
        chat.adapter.failures = [_closed()]
        approval = brain.ask_to(
            "write_to_file", "FileToolkit", space, filename="note.md"
        )
        await chat.until(lambda: chat.record.unsent)

        await _reject_on_the_computer(brain, approval)
        await chat.until(lambda: not chat.record.unsent)
        await chat.say("/status")
        await chat.sees("Space:")
        assert not any("asks to" in text for text in chat.texts)
        assert "Not allowed elsewhere." not in chat.texts


async def test_progress_is_not_tried_again_and_again(chat, brain):
    async with chat:
        await chat.pair()
        chat.adapter.failures = [_closed()] * 5
        await chat.say("Tidy up")
        await chat.until(lambda: brain.chats)
        await chat.until(lambda: len(chat.adapter.failures) < 5)
        await chat.quiet()
        assert len(chat.adapter.failures) == 4
        assert chat.record.unsent == []
