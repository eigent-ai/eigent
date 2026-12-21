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

"""Which methods the listen decorators wrap and what their events show."""

import ast
import importlib
import json
from inspect import signature
from pathlib import Path
from types import SimpleNamespace

import pytest

import app
from app.agent.toolkit.abstract_toolkit import AbstractToolkit
from app.agent.toolkit.openai_image_toolkit import OpenAIImageToolkit
from app.utils.listen import toolkit_listen
from app.utils.listen.toolkit_listen import (
    EXCLUDED_METHOD_NAME_PARTS,
    MASK,
    MAX_LENGTH,
    _event_text,
    _format_args,
    _is_masked_argument_name,
    auto_listen_toolkit,
    event_text_for_arguments,
    event_text_for_result,
    listen_toolkit,
)

FIXTURE_URL = "https://fixture.example.test/v1"

# Made-up values, assembled from parts.
_DASHES = "-" * 5
_PEM_LABEL = " ".join(["RSA", "PRIVATE", "KEY"])
_PEM_BODY = "TUlJ" * 16
_UUID = "-".join(["0a1b2c3d", "4e5f", "6a7b", "8c9d", "0e1f2a3b4c5d"])
UUID_VALUE = "sk" + "-" + _UUID
LONG_VALUE = "sk" + "-" + "proj" + "-" + "Ab1" * 10
CLOUD_ID_VALUE = "AK" + "IA" + "ABCDEFGH" + "12345678"
MAPS_VALUE = "AI" + "za" + "Sy" + "aB3_-" * 6 + "xyz"
PEM_VALUE = (
    f"{_DASHES}BEGIN {_PEM_LABEL}{_DASHES}\n"
    f"{_PEM_BODY}\n"
    f"{_DASHES}END {_PEM_LABEL}{_DASHES}"
)
# Each case is (value, part of the value that must not be shown).
KEY_SHAPED_VALUES = [
    pytest.param(UUID_VALUE, UUID_VALUE[3:], id="sk-uuid"),
    pytest.param(f"{UUID_VALUE}_12", "_12", id="sk-uuid-n"),
    pytest.param(LONG_VALUE, LONG_VALUE[3:], id="sk-long"),
    pytest.param(CLOUD_ID_VALUE, CLOUD_ID_VALUE[4:], id="akia"),
    pytest.param(MAPS_VALUE, MAPS_VALUE[4:], id="aiza"),
    pytest.param(PEM_VALUE, _PEM_BODY, id="pem"),
]


class _Toolkit(AbstractToolkit):
    agent_name = "test_agent"

    def __init__(self):
        self.api_task_id = "task-1"


@pytest.fixture
def events(monkeypatch):
    """Collect the toolkit events that the decorators send."""
    collected = []

    async def put_queue(event):
        collected.append(event)

    lock = SimpleNamespace(put_queue=put_queue)
    monkeypatch.setattr(toolkit_listen, "get_task_lock", lambda _id: lock)
    monkeypatch.setattr(
        toolkit_listen,
        "_safe_put_queue",
        lambda _lock, event: collected.append(event),
    )
    return collected


def _messages(events):
    return [event.data["message"] for event in events]


def _auto_listen_bases():
    """Yield (class name, base class) for every auto_listen_toolkit user."""
    package_dir = Path(app.__file__).parent
    for path in sorted(package_dir.rglob("*.py")):
        source = path.read_text(encoding="utf-8")
        if "@auto_listen_toolkit(" not in source:
            continue
        relative = path.relative_to(package_dir).with_suffix("")
        module = importlib.import_module(".".join(("app", *relative.parts)))
        for node in ast.walk(ast.parse(source)):
            if not isinstance(node, ast.ClassDef):
                continue
            for decorator in node.decorator_list:
                if (
                    isinstance(decorator, ast.Call)
                    and isinstance(decorator.func, ast.Name)
                    and decorator.func.id == "auto_listen_toolkit"
                ):
                    yield node.name, getattr(module, decorator.args[0].id)


# =============================================================================
# auto_listen_toolkit: helper methods are not tool actions
# =============================================================================


@pytest.mark.unit
def test_auto_listen_leaves_setup_helpers_unwrapped(events):
    class BaseKit:
        def get_service_credentials(self, url, api_key):
            return api_key, url

        def refresh_access_token(self):
            return "refreshed"

        def read_client_secret(self):
            return "read"

        def load_api_key(self):
            return "loaded"

        def run(self, text):
            return text.upper()

    @auto_listen_toolkit(BaseKit)
    class Kit(BaseKit, _Toolkit):
        pass

    for helper in (
        "get_service_credentials",
        "refresh_access_token",
        "read_client_secret",
        "load_api_key",
    ):
        assert helper not in Kit.__dict__
    assert Kit.run.__listen_toolkit__ is True

    kit = Kit()
    assert kit.get_service_credentials(FIXTURE_URL, UUID_VALUE) == (
        UUID_VALUE,
        FIXTURE_URL,
    )
    assert kit.refresh_access_token() == "refreshed"
    assert events == []

    assert kit.run("hello") == "HELLO"
    assert [event.action.value for event in events] == [
        "activate_toolkit",
        "deactivate_toolkit",
    ]


@pytest.mark.unit
def test_image_toolkit_setup_sends_no_event(events):
    toolkit = OpenAIImageToolkit(
        "task-1", model="dall-e-3", api_key=UUID_VALUE, url=FIXTURE_URL
    )
    assert toolkit.get_openai_credentials(FIXTURE_URL, UUID_VALUE) == (
        UUID_VALUE,
        FIXTURE_URL,
    )
    assert toolkit.get_grok_credentials(FIXTURE_URL, UUID_VALUE) == (
        UUID_VALUE,
        FIXTURE_URL,
    )

    assert events == []
    for helper in ("get_openai_credentials", "get_grok_credentials"):
        assert helper not in OpenAIImageToolkit.__dict__
    assert OpenAIImageToolkit.generate_image.__listen_toolkit__ is True


@pytest.mark.unit
def test_name_rule_skips_only_setup_helpers():
    seen = set()
    skipped = {}
    for class_name, base in _auto_listen_bases():
        seen.add(class_name)
        names = {
            name
            for name in dir(base)
            if not name.startswith("_")
            and callable(getattr(base, name))
            and any(
                part in name.lower() for part in EXCLUDED_METHOD_NAME_PARTS
            )
        }
        if names:
            skipped[class_name] = names

    assert {"OpenAIImageToolkit", "TerminalToolkit", "SearchToolkit"} <= seen
    assert skipped == {
        "GithubToolkit": {"get_github_access_token"},
        "OpenAIImageToolkit": {
            "get_grok_credentials",
            "get_openai_credentials",
        },
    }


# =============================================================================
# listen_toolkit: event text
# =============================================================================


@pytest.mark.unit
@pytest.mark.parametrize(
    "name",
    [
        "api_key",
        "API_KEY",
        "apiKey",
        "apikey",
        "openai_api_key",
        "x-api-key",
        "file_key",
        "fileKey",
        "PRIVATE_KEY",
        "token",
        "access_token",
        "secret",
        "client_secret",
        "password",
        "db_password",
        "authorization",
        "Authorization",
        "credential",
        "credentials",
    ],
)
def test_argument_names_that_are_masked(name):
    assert _is_masked_argument_name(name)


@pytest.mark.unit
@pytest.mark.parametrize(
    "name",
    [
        "key",
        "Key",
        "KEY",
        "keys",
        "key1",
        "keyword",
        "hotkey",
        "max_tokens",
        "token_verifier",
        "path",
        "prompt",
        None,
    ],
)
def test_argument_names_that_are_shown(name):
    assert not _is_masked_argument_name(name)


@pytest.mark.unit
def test_argument_named_key_is_shown_unless_its_value_has_a_shape(events):
    @listen_toolkit()
    def press(self, key, count=1):
        return f"pressed {key}"

    assert press(_Toolkit(), "Enter") == "pressed Enter"
    assert press(_Toolkit(), key="Tab", count=2) == "pressed Tab"
    assert press(_Toolkit(), key=UUID_VALUE) == f"pressed {UUID_VALUE}"

    assert _messages(events) == [
        "'Enter'",
        "pressed Enter",
        "key='Tab', count=2",
        "pressed Tab",
        f"key='{MASK}'",
        f"pressed {MASK}",
    ]
    assert json.loads(event_text_for_arguments({"key": "Enter"})) == {
        "key": "Enter"
    }
    assert json.loads(event_text_for_arguments({"key": UUID_VALUE})) == {
        "key": MASK
    }


@pytest.mark.unit
def test_named_argument_is_masked_in_event_only(events):
    received = {}

    @listen_toolkit()
    def connect(self, url, api_key, retries=1, *, session_token=None):
        received.update(url=url, api_key=api_key, session_token=session_token)
        return "connected"

    result = connect(
        _Toolkit(), FIXTURE_URL, "plain-value-1", session_token="plain-value-2"
    )

    assert result == "connected"
    assert received == {
        "url": FIXTURE_URL,
        "api_key": "plain-value-1",
        "session_token": "plain-value-2",
    }
    assert _messages(events) == [
        f"{FIXTURE_URL!r}, {MASK}, session_token={MASK}",
        "connected",
    ]


@pytest.mark.unit
def test_named_keyword_argument_is_masked_and_none_is_shown(events):
    @listen_toolkit()
    def connect(self, url=None, openai_api_key=None, password=None):
        return openai_api_key

    result = connect(
        _Toolkit(), url=FIXTURE_URL, openai_api_key="plain-value-1"
    )

    assert result == "plain-value-1"
    assert (
        _messages(events)[0] == f"url={FIXTURE_URL!r}, openai_api_key={MASK}"
    )
    assert _format_args(("self",), {"password": None}, None) == "password=None"


@pytest.mark.unit
def test_positional_names_follow_the_call_signature():
    def bound_style(url, api_key):
        return None

    def variadic(self, first, *credentials):
        return None

    assert (
        _format_args(("self", "u", "v"), {}, None, signature(bound_style))
        == f"'u', {MASK}"
    )
    assert (
        _format_args(("self", "a", "b", "c"), {}, None, signature(variadic))
        == f"'a', {MASK}, {MASK}"
    )
    assert _format_args(("self", "a", "b"), {}, None) == "'a', 'b'"


@pytest.mark.unit
@pytest.mark.parametrize(("value", "hidden"), KEY_SHAPED_VALUES)
def test_key_shaped_text_is_masked_in_events_only(events, value, hidden):
    received = []
    text = f"before {value} after"

    @listen_toolkit()
    def echo(self, text, note=None):
        received.append((text, note))
        return {"output": f"read {text}"}

    result = echo(_Toolkit(), text, note=value)

    assert result == {"output": f"read {text}"}
    assert received == [(text, value)]
    activate, deactivate = _messages(events)
    for message in (activate, deactivate):
        assert hidden not in message
        assert MASK in message
        assert "before" in message
        assert "after" in message


@pytest.mark.unit
@pytest.mark.asyncio
async def test_async_tool_events_are_masked_and_values_are_kept(events):
    received = []

    @listen_toolkit()
    async def echo(self, text, token=None):
        received.append(token)
        return text

    result = await echo(_Toolkit(), UUID_VALUE, token="plain-value-1")

    assert result == UUID_VALUE
    assert received == ["plain-value-1"]
    assert _messages(events) == [f"'{MASK}', token={MASK}", MASK]


@pytest.mark.unit
def test_error_text_is_masked_in_event_only(events):
    @listen_toolkit()
    def fail(self):
        raise RuntimeError(f"rejected {LONG_VALUE}")

    with pytest.raises(RuntimeError, match=LONG_VALUE):
        fail(_Toolkit())

    assert _messages(events) == ["", f"rejected {MASK}"]


@pytest.mark.unit
def test_formatter_output_is_masked(events):
    @listen_toolkit(
        inputs=lambda self, text: f"text={text}",
        return_msg=lambda res: f"got {res}",
    )
    def echo(self, text):
        return text

    assert echo(_Toolkit(), CLOUD_ID_VALUE) == CLOUD_ID_VALUE
    assert _messages(events) == [f"text={MASK}", f"got {MASK}"]


@pytest.mark.unit
@pytest.mark.parametrize(
    "text",
    [
        "task-1234567890abcdef12345",
        "desk-0a1b2c3d4e5f6a7b8c9d0e1f",
        "sk-short",
        "ask-me-anything-about-this-document",
        "see https://example.test/risk-report-2026-11-29-final-v2",
        "AKIA is a prefix",
        "id 0a1b2c3d-4e5f-6a7b-8c9d-0e1f2a3b4c5d",
        f"task-{_UUID}",
        f"open disk-{_UUID}_7 now",
        f"https://example.test/risk-{_UUID}/desk-{_UUID}",
        "",
    ],
)
def test_normal_text_is_not_changed(events, text):
    @listen_toolkit()
    def echo(self, text):
        return text

    assert _event_text(text) == text
    assert echo(_Toolkit(), text) == text
    assert _messages(events) == [repr(text), text]


@pytest.mark.unit
@pytest.mark.parametrize("value", [UUID_VALUE, f"{UUID_VALUE}_12", LONG_VALUE])
@pytest.mark.parametrize(
    "template",
    [
        "{}",
        "use {} now",
        "'{}'",
        '"{}"',
        "[{}]",
        "({})",
        "value:{}",
        "VALUE={}",
        "first\n{}",
        "first\\n{}",
        "first\\t{}",
    ],
)
def test_sk_value_at_a_word_start_is_masked(template, value):
    assert _event_text(template.format(value)) == template.format(MASK)


@pytest.mark.unit
@pytest.mark.parametrize("value", [UUID_VALUE, f"{UUID_VALUE}_12", LONG_VALUE])
@pytest.mark.parametrize("lead", ["ta", "di", "ri", "x9"])
def test_sk_value_inside_a_longer_word_is_not_changed(lead, value):
    text = f"open {lead}{value} now"

    assert _event_text(text) == text


@pytest.mark.unit
def test_value_at_the_truncation_point_is_not_shown_in_part():
    lead = "x" * (MAX_LENGTH - 10)
    text = f"{lead} {LONG_VALUE} " + "y" * 10000

    shown = _event_text(text)

    assert shown.startswith(f"{lead} {MASK[:9]}...")
    assert LONG_VALUE[:8] not in shown
    assert f"total length: {len(text)} chars" in shown


@pytest.mark.unit
def test_value_at_the_scan_limit_is_not_shown_in_part():
    # Whole blocks shrink enough for the end of the scanned part to be shown.
    block = f"{PEM_VALUE}\n"
    lead_length = toolkit_listen._MASK_SCAN_LENGTH - 12
    lead = (block * (lead_length // len(block))).ljust(lead_length)
    text = f"{lead}{LONG_VALUE} tail"

    shown = _event_text(text)

    assert shown.startswith(f"{MASK}\n{MASK}\n")
    assert _PEM_BODY not in shown
    assert LONG_VALUE[:6] not in shown
    assert shown.endswith(f"... (truncated, total length: {len(text)} chars)")


@pytest.mark.unit
def test_long_unbroken_text_keeps_its_visible_start():
    text = "a" * 6000

    assert _event_text(text) == (
        "a" * MAX_LENGTH + "... (truncated, total length: 6000 chars)"
    )


@pytest.mark.unit
def test_unterminated_block_is_masked_to_the_end():
    cut = PEM_VALUE[: len(PEM_VALUE) // 2]

    assert _event_text(f"file: {cut}") == f"file: {MASK}"


@pytest.mark.unit
def test_event_text_never_raises():
    class Unprintable:
        def __str__(self):
            raise RuntimeError("no text")

    assert _event_text(Unprintable()) == MASK
    assert _event_text(12345) == "12345"
    assert _event_text(None) == "None"


# =============================================================================
# Event text for tool calls that listen_toolkit does not wrap
# =============================================================================


@pytest.mark.unit
def test_arguments_text_masks_named_arguments_and_value_shapes():
    arguments = {
        "query": f"find {UUID_VALUE}",
        "api_key": "plain-value-1",
        "password": None,
        "options": {"token": "plain-value-2", "items": [LONG_VALUE, 3, None]},
    }
    snapshot = json.dumps(arguments)

    shown = event_text_for_arguments(arguments)

    assert json.loads(shown) == {
        "query": f"find {MASK}",
        "api_key": MASK,
        "password": None,
        "options": {"token": "plain-value-2", "items": [MASK, 3, None]},
    }
    assert json.dumps(arguments) == snapshot


@pytest.mark.unit
def test_arguments_text_without_masked_values_is_plain_json():
    arguments = {"path": "notes/é.md", "lines": [1, 2.5, True, None]}

    assert event_text_for_arguments(arguments) == json.dumps(
        arguments, ensure_ascii=False
    )


@pytest.mark.unit
def test_arguments_text_is_not_truncated_and_stays_valid_json():
    arguments = {
        "content": "x" * 5000 + f" {PEM_VALUE[:60]}",
        "after": CLOUD_ID_VALUE,
    }

    shown = json.loads(event_text_for_arguments(arguments))

    assert shown == {"content": "x" * 5000 + f" {MASK}", "after": MASK}


@pytest.mark.unit
def test_result_text_masks_strings_in_full_and_truncates_other_values():
    text = "y" * 5000 + f" {UUID_VALUE}"
    values = [LONG_VALUE, "z" * 600]

    assert event_text_for_result(text) == "y" * 5000 + f" {MASK}"
    assert event_text_for_result({"value": MAPS_VALUE}) == repr(
        {"value": MASK}
    )
    assert event_text_for_result(values) == (
        repr([MASK, "z" * 600])[:MAX_LENGTH]
        + f"... (truncated, total length: {len(repr([MASK, 'z' * 600]))} chars)"
    )
    assert values == [LONG_VALUE, "z" * 600]


@pytest.mark.unit
def test_unwrapped_event_text_never_raises():
    class Unprintable:
        def __repr__(self):
            raise RuntimeError("no text")

    nested = current = {}
    for _ in range(5000):
        current["next"] = {}
        current = current["next"]

    assert event_text_for_arguments({"value": object()}) == MASK
    assert event_text_for_arguments(nested) == MASK
    assert event_text_for_arguments(None) == "null"
    assert event_text_for_result(Unprintable()) == MASK
    assert event_text_for_result(None) == "None"
