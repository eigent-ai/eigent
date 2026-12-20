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
import json
import logging
import re
import string
from collections.abc import Callable
from datetime import datetime
from functools import wraps
from inspect import Signature, iscoroutinefunction, signature
from typing import Any, TypeVar

from app.agent.toolkit.abstract_toolkit import AbstractToolkit
from app.service.task import (
    ActionActivateToolkitData,
    ActionDeactivateToolkitData,
    get_task_lock,
    process_task,
)
from app.utils.event_loop_utils import _schedule_async_task

logger = logging.getLogger("toolkit_listen")

MAX_LENGTH = 500

# Shown in event text in place of a value that is not displayed.
MASK = "[REDACTED]"

# Event text never displays the value of an argument with one of these names,
# or with a name that ends in one of them after an underscore.
_MASKED_ARGUMENT_NAMES = (
    "api_key",
    "apikey",
    "token",
    "secret",
    "password",
    "authorization",
    "credential",
    "credentials",
)
# Nor that of an argument with a name that ends in this. An argument named
# just "key" (a keyboard key, a dictionary key) is displayed.
_MASKED_ARGUMENT_NAME_ENDING = "_key"
_CAMEL_CASE_BOUNDARY = re.compile(r"(?<=[a-z0-9])(?=[A-Z])")

_KEY_CHARACTERS = string.ascii_letters + string.digits + "_-"
_HEX = "[0-9a-fA-F]"
# "sk-" at the start of a word, that is, not directly after a letter or digit.
# An escaped line break or tab before it also counts as a word start.
_SK_AT_WORD_START = r"sk-(?:(?<![A-Za-z0-9]sk-)|(?<=\\[nrt]sk-))"
# Event text never displays values of these shapes, wherever they appear.
_MASKED_VALUE_PATTERNS = (
    # PEM private key block. A block without its end line runs to the end.
    re.compile(
        r"-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----"
        r".*?(?:-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----|\Z)",
        re.DOTALL,
    ),
    # "sk-" followed by a UUID, with an optional "_<digits>" suffix.
    re.compile(
        rf"{_SK_AT_WORD_START}"
        rf"{_HEX}{{8}}-{_HEX}{{4}}-{_HEX}{{4}}-{_HEX}{{4}}-{_HEX}{{12}}"
        r"(?:_[0-9]+)?"
    ),
    # Other "sk-" values of 20 or more characters.
    re.compile(rf"{_SK_AT_WORD_START}[A-Za-z0-9_\-]{{20,}}"),
    re.compile(r"AKIA[0-9A-Z]{16}"),
    re.compile(r"AIza[A-Za-z0-9_\-]{35}"),
)
# Only the start of a long text can reach an event, so only that is scanned.
_MASK_SCAN_LENGTH = MAX_LENGTH + 4096
# Longer than any single-word value above that is too short to match.
_MASK_SCAN_TAIL = 64


def _current_tool_call_id() -> str | None:
    # Imported lazily because importing app.agent toolkits while app.agent's
    # package initializer is still assembling factories creates a cycle.
    from app.run_runtime.tool_checkpoint import get_current_tool_checkpoint

    checkpoint = get_current_tool_checkpoint()
    return checkpoint.tool_call_id if checkpoint is not None else None


def _truncate(
    text: str,
    max_length: int = MAX_LENGTH,
    total_length: int | None = None,
) -> str:
    """Truncate text if it exceeds max_length."""
    total = len(text) if total_length is None else total_length
    if total > max_length:
        return (
            f"{text[:max_length]}... (truncated, total length: {total} chars)"
        )
    return text


def _is_masked_argument_name(name: object) -> bool:
    """Return whether an argument with this name is displayed as MASK."""
    if not isinstance(name, str):
        return False
    normalized = _CAMEL_CASE_BOUNDARY.sub("_", name).replace("-", "_").lower()
    return normalized.endswith(_MASKED_ARGUMENT_NAME_ENDING) or any(
        normalized == masked or normalized.endswith(f"_{masked}")
        for masked in _MASKED_ARGUMENT_NAMES
    )


def _mask_text(text: str) -> str:
    """Replace every value matching _MASKED_VALUE_PATTERNS with MASK."""
    for pattern in _MASKED_VALUE_PATTERNS:
        text = pattern.sub(MASK, text)
    return text


def _event_text(text: Any) -> str:
    """Mask, then truncate, the text shown in a toolkit event.

    Only the returned text changes; the caller's value is left as it is.
    Never raises.
    """
    try:
        if not isinstance(text, str):
            text = str(text)
        scanned = text[:_MASK_SCAN_LENGTH]
        if len(scanned) == len(text):
            return _truncate(_mask_text(scanned))
        # A value cut off by the scan limit is dropped, not shown in part.
        head = scanned[:-_MASK_SCAN_TAIL]
        tail = scanned[-_MASK_SCAN_TAIL:].rstrip(_KEY_CHARACTERS)
        return _truncate(_mask_text(head + tail), total_length=len(text))
    except Exception:
        return MASK


def _mask_strings(value: Any) -> Any:
    """Copy JSON-like data with every string passed through _mask_text."""
    if isinstance(value, str):
        return _mask_text(value)
    if isinstance(value, dict):
        return {
            _mask_strings(key): _mask_strings(item)
            for key, item in value.items()
        }
    if isinstance(value, (list, tuple)):
        return [_mask_strings(item) for item in value]
    return value


def event_text_for_arguments(arguments: Any) -> str:
    """Format a tool call's keyword arguments as JSON text for an event.

    For tool calls that listen_toolkit does not wrap. The same values are
    masked as in listen_toolkit event text: a top-level argument with a masked
    name, and every masked value shape inside a string. The text is not
    truncated. Only the returned text changes; ``arguments`` is left as it
    is. Never raises.
    """
    try:
        if not isinstance(arguments, dict):
            return json.dumps(_mask_strings(arguments), ensure_ascii=False)
        shown = {
            _mask_strings(name): (
                MASK
                if value is not None and _is_masked_argument_name(name)
                else _mask_strings(value)
            )
            for name, value in arguments.items()
        }
        return json.dumps(shown, ensure_ascii=False)
    except Exception:
        return MASK


def event_text_for_result(result: Any) -> str:
    """Format a tool call's result as the text for an event.

    For tool calls that listen_toolkit does not wrap. A string is masked and
    shown in full; any other value is shown as its ``repr``, masked and
    truncated. Only the returned text changes; ``result`` is left as it is.
    Never raises.
    """
    try:
        if isinstance(result, str):
            return _mask_text(result)
        return _event_text(repr(result))
    except Exception:
        return MASK


def _positional_argument_names(
    call_signature: Signature | None, count: int
) -> list[str | None]:
    """Name the parameter each of ``count`` positional arguments binds to.

    The first positional argument is the toolkit instance. Unknown names are
    None. Never raises.
    """
    names: list[str | None] = []
    variadic: str | None = None
    try:
        parameters = (
            call_signature.parameters.values()
            if call_signature is not None
            else ()
        )
        for parameter in parameters:
            if parameter.kind in (
                parameter.POSITIONAL_ONLY,
                parameter.POSITIONAL_OR_KEYWORD,
            ):
                names.append(parameter.name)
            elif parameter.kind == parameter.VAR_POSITIONAL:
                variadic = parameter.name
    except Exception:
        names, variadic = [], None
    # A signature read from a bound callable does not list the instance.
    if not names or names[0] not in ("self", "cls"):
        names.insert(0, None)
    names = names[:count]
    names.extend([variadic] * (count - len(names)))
    return names


def _format_argument(name: str | None, value: Any) -> str:
    if value is not None and _is_masked_argument_name(name):
        return MASK
    return repr(value)


def _format_args(
    args: tuple,
    kwargs: dict,
    inputs_formatter: Callable[..., str] | None,
    call_signature: Signature | None = None,
) -> str:
    """Format function arguments as the text shown in an event."""
    if inputs_formatter is not None:
        return _event_text(inputs_formatter(*args, **kwargs))

    names = _positional_argument_names(call_signature, len(args))
    # Remove first param (self)
    parts = [
        _format_argument(name, arg) for name, arg in zip(names[1:], args[1:])
    ]
    parts.extend(f"{k}={_format_argument(k, v)}" for k, v in kwargs.items())

    return _event_text(", ".join(parts))


def _format_result(
    res: Any,
    error: Exception | None,
    return_msg_formatter: Callable[[Any], str] | None,
) -> str:
    """Format the result or error as the text shown in an event."""
    if error is not None:
        return _event_text(str(error))

    if return_msg_formatter is not None:
        return _event_text(return_msg_formatter(res))

    if isinstance(res, str):
        return _event_text(res)

    try:
        text = json.dumps(res, ensure_ascii=False)
    except TypeError:
        text = str(res)
    return _event_text(text)


def _get_context(
    toolkit: "AbstractToolkit",
    func_name: str,
) -> tuple[str, str, str, bool]:
    """
    Extract common context from toolkit and function.

    Returns:
        (toolkit_name, method_name, process_task_id, skip_workflow_display)
    """
    toolkit_name = toolkit.toolkit_name()
    method_name = func_name.replace("_", " ")
    skip_workflow_display = func_name == "send_message_to_user"

    # Multi-layer fallback to get process_task_id
    process_task_id = process_task.get("")
    if not process_task_id:
        process_task_id = getattr(toolkit, "api_task_id", "")
        if not process_task_id:
            logger.warning(
                f"[toolkit_listen] Both ContextVar process_task "
                f"and toolkit.api_task_id are empty for "
                f"{toolkit_name}.{method_name}"
            )

    return toolkit_name, method_name, process_task_id, skip_workflow_display


def _create_activate_data(
    toolkit: "AbstractToolkit",
    toolkit_name: str,
    method_name: str,
    process_task_id: str,
    args_str: str,
) -> ActionActivateToolkitData:
    """Create activation data for toolkit method call."""
    data = {
        "agent_name": toolkit.agent_name,
        "process_task_id": process_task_id,
        "toolkit_name": toolkit_name,
        "method_name": method_name,
        "message": args_str,
    }
    tool_call_id = _current_tool_call_id()
    if tool_call_id is not None:
        data["tool_call_id"] = tool_call_id
    return ActionActivateToolkitData(data=data)


def _create_deactivate_data(
    toolkit: "AbstractToolkit",
    toolkit_name: str,
    method_name: str,
    process_task_id: str,
    res_msg: str,
) -> ActionDeactivateToolkitData:
    """Create deactivation data for toolkit method call."""
    data = {
        "agent_name": toolkit.agent_name,
        "process_task_id": process_task_id,
        "toolkit_name": toolkit_name,
        "method_name": method_name,
        "message": res_msg,
    }
    tool_call_id = _current_tool_call_id()
    if tool_call_id is not None:
        data["tool_call_id"] = tool_call_id
    return ActionDeactivateToolkitData(data=data)


def _log_deactivate(
    toolkit_name: str,
    method_name: str,
    process_task_id: str,
    agent_name: str,
    error: Exception | None,
) -> None:
    """Log toolkit deactivation."""
    status = "ERROR" if error is not None else "SUCCESS"
    timestamp = datetime.now().isoformat()
    logger.info(
        f"[TOOLKIT DEACTIVATE] Toolkit: {toolkit_name} | "
        f"Method: {method_name} | Task ID: {process_task_id} | "
        f"Agent: {agent_name} | Status: {status} | "
        f"Timestamp: {timestamp}"
    )


def _filter_kwargs_for_callable(
    func: Callable[..., Any], kwargs: dict
) -> dict:
    """Drop unexpected kwargs unless the callable accepts **kwargs."""
    if not kwargs:
        return kwargs
    try:
        sig = signature(func)
    except (TypeError, ValueError):
        return kwargs
    if any(
        param.kind == param.VAR_KEYWORD for param in sig.parameters.values()
    ):
        return kwargs
    allowed = set(sig.parameters.keys())
    return {k: v for k, v in kwargs.items() if k in allowed}


def _call_signature(func: Callable[..., Any]) -> Signature | None:
    try:
        return signature(func)
    except (TypeError, ValueError):
        return None


def _safe_put_queue(task_lock, data):
    """Safely put data to the queue, handling both sync and async contexts"""
    try:
        try:
            asyncio.get_running_loop()
            has_running_loop = True
        except RuntimeError:
            has_running_loop = False

        scheduled = _schedule_async_task(task_lock.put_queue(data))
        if scheduled is None:
            logger.error(
                "[SAFE_PUT_QUEUE] Failed to schedule queue event",
                extra={"event_type": data.__class__.__name__},
            )
            return

        if isinstance(scheduled, asyncio.Task):
            if hasattr(task_lock, "add_background_task"):
                task_lock.add_background_task(scheduled)

            def handle_task_result(t):
                try:
                    t.result()
                except Exception as e:
                    logger.error(
                        f"[SAFE_PUT_QUEUE] Background task failed: {e}"
                    )

            scheduled.add_done_callback(handle_task_result)
            return

        if has_running_loop:

            def handle_threadsafe_result(t):
                try:
                    t.result()
                except Exception as e:
                    logger.error(f"[SAFE_PUT_QUEUE] put_queue failed: {e}")

            scheduled.add_done_callback(handle_threadsafe_result)
            return

        try:
            scheduled.result(timeout=1.0)
        except TimeoutError:
            logger.warning(
                f"[SAFE_PUT_QUEUE] Thread-safe queue scheduling did not "
                f"finish within 1s for {data.__class__.__name__}"
            )
        except Exception as e:
            logger.error(f"[SAFE_PUT_QUEUE] put_queue failed: {e}")
    except Exception as e:
        logger.error(f"[SAFE_PUT_QUEUE] Failed to send data to queue: {e}")


def listen_toolkit(
    wrap_method: Callable[..., Any] | None = None,
    inputs: Callable[..., str] | None = None,
    return_msg: Callable[[Any], str] | None = None,
):
    """
    Decorator that wraps toolkit methods to emit activate/deactivate
    events.

    When a decorated method is called, it sends an ActionActivateToolkitData
    event before execution and an ActionDeactivateToolkitData event after
    completion. These events are used to track toolkit usage in the workflow
    UI.

    Works with both sync and async methods. For sync methods called outside an
    async context, events are sent via a background thread.

    Args:
        wrap_method (callable, optional): Method to use for preserving
            function metadata (name, signature, etc.) via @wraps.
            Defaults to the decorated function.
        inputs (callable, optional): Callable to format the input
            arguments string. Receives (*args, **kwargs) and returns
            a string representation. If not provided, args are auto-formatted.
        return_msg (callable, optional): Optional callable to format the return
            value string. Receives the return value and returns a string
            representation. If not provided, the result is JSON-serialized
            or converted to str.

    Example:
        @listen_toolkit()
        async def create_note(self, title: str, content: str) -> str:
            ...

        @listen_toolkit(
            inputs=lambda self, path: f"path={path}",
            return_msg=lambda res: f"Created {len(res)} files"
        )
        def batch_create(self, path: str) -> list:
            ...
    """

    def decorator(func: Callable[..., Any]):
        wrap = func if wrap_method is None else wrap_method
        # The published schema follows ``wrap``, but the call binds to
        # ``func``. Keep func's signature so argument checks do not reject
        # a parameter that only ``wrap`` requires.
        call_signature = _call_signature(func)

        if iscoroutinefunction(func):
            # async function wrapper
            @wraps(wrap)
            async def async_wrapper(*args, **kwargs):
                toolkit: AbstractToolkit = args[0]
                if not hasattr(toolkit, "api_task_id"):
                    logger.warning(
                        f"[listen_toolkit] {toolkit.__class__.__name__} "
                        f"missing api_task_id, calling method directly"
                    )
                    return await func(*args, **kwargs)

                task_lock = get_task_lock(toolkit.api_task_id)
                args_str = _format_args(
                    args, kwargs, inputs, _call_signature(func)
                )
                ctx = _get_context(toolkit, func.__name__)
                toolkit_name, method_name, process_task_id, skip = ctx

                if not skip:
                    activate_data = _create_activate_data(
                        toolkit,
                        toolkit_name,
                        method_name,
                        process_task_id,
                        args_str,
                    )
                    await task_lock.put_queue(activate_data)

                error = None
                res = None
                try:
                    safe_kwargs = _filter_kwargs_for_callable(func, kwargs)
                    res = await func(*args, **safe_kwargs)
                except Exception as e:
                    error = e

                res_msg = _format_result(res, error, return_msg)
                _log_deactivate(
                    toolkit_name,
                    method_name,
                    process_task_id,
                    toolkit.agent_name,
                    error,
                )

                if not skip:
                    deactivate_data = _create_deactivate_data(
                        toolkit,
                        toolkit_name,
                        method_name,
                        process_task_id,
                        res_msg,
                    )
                    await task_lock.put_queue(deactivate_data)

                if error is not None:
                    raise error
                return res

            async_wrapper.__listen_toolkit__ = True
            async_wrapper.__listen_call_signature__ = call_signature
            # This wrapper drops keyword arguments ``func`` does not accept
            # (``_filter_kwargs_for_callable`` above), so a call that carries
            # one still runs. Argument checks read this to leave it alone.
            async_wrapper.__listen_drops_unknown_arguments__ = True
            return async_wrapper

        else:
            # sync function wrapper
            @wraps(wrap)
            def sync_wrapper(*args, **kwargs):
                toolkit: AbstractToolkit = args[0]
                if not hasattr(toolkit, "api_task_id"):
                    logger.warning(
                        f"[listen_toolkit] {toolkit.__class__.__name__} "
                        f"missing api_task_id, calling method directly"
                    )
                    return func(*args, **kwargs)

                task_lock = get_task_lock(toolkit.api_task_id)
                args_str = _format_args(
                    args, kwargs, inputs, _call_signature(func)
                )
                ctx = _get_context(toolkit, func.__name__)
                toolkit_name, method_name, process_task_id, skip = ctx

                if not skip:
                    activate_data = _create_activate_data(
                        toolkit,
                        toolkit_name,
                        method_name,
                        process_task_id,
                        args_str,
                    )
                    _safe_put_queue(task_lock, activate_data)

                error = None
                res = None
                try:
                    res = func(*args, **kwargs)
                    # Safety check: if the result is a coroutine,
                    # this is a programming error
                    if asyncio.iscoroutine(res):
                        error_msg = (
                            f"Async function {func.__name__} "
                            f"was incorrectly called in sync context. "
                            f"This is a bug - the function should be marked "
                            f"as async or should not return a coroutine."
                        )
                        logger.error(f"[listen_toolkit] {error_msg}")
                        res.close()
                        raise TypeError(error_msg)
                except Exception as e:
                    error = e

                res_msg = _format_result(res, error, return_msg)
                _log_deactivate(
                    toolkit_name,
                    method_name,
                    process_task_id,
                    toolkit.agent_name,
                    error,
                )

                if not skip:
                    deactivate_data = _create_deactivate_data(
                        toolkit,
                        toolkit_name,
                        method_name,
                        process_task_id,
                        res_msg,
                    )
                    _safe_put_queue(task_lock, deactivate_data)

                if error is not None:
                    raise error
                return res

            sync_wrapper.__listen_toolkit__ = True
            sync_wrapper.__listen_call_signature__ = call_signature
            return sync_wrapper

    return decorator


T = TypeVar("T")

# Methods that should not be wrapped by auto_listen_toolkit
# These are utility/helper methods that don't perform actual tool operations
EXCLUDED_METHODS = {
    "cleanup",  # Runtime teardown must work after TaskLock delivery ends
    "get_tools",  # Tool enumeration
    "get_can_use_tools",  # Tool filtering
    "toolkit_name",  # Metadata getter
    "run_mcp_server",  # MCP server initialization
    "model_dump",  # Pydantic model serialization
    "model_dump_json",  # Pydantic model serialization
    "dict",  # Pydantic legacy dict method
    "json",  # Pydantic legacy json method
    "copy",  # Object copying
    "update",  # Object update
    "clone_for_new_session",  # Runtime construction, not a tool action
    "get_openai_credentials",  # Client setup helper, not a tool action
    "get_grok_credentials",  # Client setup helper, not a tool action
}

# Methods with one of these in their name are client setup helpers, not tool
# actions, so auto_listen_toolkit does not wrap them either.
EXCLUDED_METHOD_NAME_PARTS = ("credential", "api_key", "secret", "token")


def _is_excluded_method(name: str) -> bool:
    """Return whether auto_listen_toolkit leaves this method unwrapped."""
    if name in EXCLUDED_METHODS:
        return True
    lowered = name.lower()
    return any(part in lowered for part in EXCLUDED_METHOD_NAME_PARTS)


def auto_listen_toolkit(
    base_toolkit_class: type[T],
) -> Callable[[type[T]], type[T]]:
    """
    Class decorator that automatically wraps all public methods
    from the base toolkit with the @listen_toolkit decorator.

    Excluded methods (not wrapped):
    - get_tools, get_can_use_tools: Tool enumeration/filtering
    - toolkit_name: Metadata getter
    - run_mcp_server: MCP server initialization
    - Pydantic serialization methods: model_dump, model_dump_json, dict, json
    - Object utility methods: copy, update
    - Client setup helpers: get_openai_credentials, get_grok_credentials and
      any method whose name contains one of EXCLUDED_METHOD_NAME_PARTS

    These methods are typically called during initialization or for metadata,
    and should not trigger activate/deactivate events.

    Usage:
        @auto_listen_toolkit(BaseNoteTakingToolkit)
        class NoteTakingToolkit(BaseNoteTakingToolkit, AbstractToolkit):
            agent_name: str = Agents.document_agent
    """

    def class_decorator(cls: type[T]) -> type[T]:
        base_methods = {}
        for name in dir(base_toolkit_class):
            # Skip private methods and excluded helper methods
            if not name.startswith("_") and not _is_excluded_method(name):
                attr = getattr(base_toolkit_class, name)
                if callable(attr):
                    base_methods[name] = attr

        for method_name, base_method in base_methods.items():
            # Check if method is overridden in the subclass
            if method_name in cls.__dict__:
                # Method is overridden, check if it already has
                # @listen_toolkit decorator
                overridden_method = cls.__dict__[method_name]

                # Check if already decorated by looking for
                # the __listen_toolkit__ marker
                # that listen_toolkit adds to its wrappers
                is_already_decorated = getattr(
                    overridden_method, "__listen_toolkit__", False
                )

                if is_already_decorated:
                    # Already has @listen_toolkit, skip
                    continue

                # Not decorated, wrap the overridden method
                decorated_override = listen_toolkit(base_method)(
                    overridden_method
                )
                setattr(cls, method_name, decorated_override)
                continue

            sig = signature(base_method)

            def create_wrapper(
                method_name: str, base_method: Callable
            ) -> Callable:
                # Unwrap decorators to check the actual function
                unwrapped_method = base_method
                while hasattr(unwrapped_method, "__wrapped__"):
                    unwrapped_method = unwrapped_method.__wrapped__

                # Check if the unwrapped method is a coroutine function
                if iscoroutinefunction(unwrapped_method):

                    async def async_method_wrapper(self, *args, **kwargs):
                        return await getattr(super(cls, self), method_name)(
                            *args, **kwargs
                        )

                    async_method_wrapper.__name__ = method_name
                    async_method_wrapper.__signature__ = sig
                    return async_method_wrapper
                else:

                    def sync_method_wrapper(self, *args, **kwargs):
                        return getattr(super(cls, self), method_name)(
                            *args, **kwargs
                        )

                    sync_method_wrapper.__name__ = method_name
                    sync_method_wrapper.__signature__ = sig
                    return sync_method_wrapper

            wrapper = create_wrapper(method_name, base_method)
            decorated_method = listen_toolkit(base_method)(wrapper)

            setattr(cls, method_name, decorated_method)

        return cls

    return class_decorator
