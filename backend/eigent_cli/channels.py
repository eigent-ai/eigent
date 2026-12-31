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
"""``eigent channels``: chat with this Eigent from Telegram.

For an Eigent without the desktop app, which has no Settings page. Next to
the app these commands only show what is set up there.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import click

from eigent_cli.client import CliError
from eigent_cli.main import Context, cli, pass_context

_STATES = {
    "off": "off",
    "connecting": "connecting",
    "connected": "connected",
    "reconnecting": "trying to reconnect",
    "needs_attention": "needs attention",
    "standing_by": "waiting for another Eigent process to exit",
}

_channel = click.argument("channel", metavar="CHANNEL")


@cli.group(name="channels", invoke_without_command=True)
@click.pass_context
def channels_group(click_ctx: click.Context) -> None:
    """Chat with Eigent from Telegram.

    With no command, shows the channels and the chats that may use them.
    """

    if click_ctx.invoked_subcommand is None:
        ctx: Context = click_ctx.obj
        with ctx.client() as client:
            data = client.get("/channels")
        if ctx.as_json:
            ctx.emit(data)
            return
        for item in data["channels"]:
            _show(item)
        if not data["model"]["configured"]:
            click.echo(
                "No model is configured, so chats cannot start Tasks yet. "
                "Set EIGENT_MODEL_PLATFORM, EIGENT_MODEL_TYPE and "
                "EIGENT_MODEL_API_KEY in ~/.eigent/.env."
            )


def _show(item: dict[str, Any]) -> None:
    line = f"{item['label']}: {_STATES.get(item['state'], item['state'])}"
    if item["account"]:
        line += f" as {item['account']}"
    click.echo(line)
    if item["problem"]:
        click.echo(f"  {item['problem']}")
    for folder in item["folders"]:
        problem = "  (cannot be used)" if folder["problem"] else ""
        click.echo(f"  Space  {folder['path']}{problem}")
    for chat in item["chats"]:
        allowed = (
            "may allow every action"
            if chat["approve_all"]
            else "may allow file writes"
        )
        click.echo(f"  Chat   {chat['chat_id']}  {chat['name']}  ({allowed})")


def _changed(ctx: Context, item: dict[str, Any]) -> None:
    if ctx.as_json:
        ctx.emit(item)
    else:
        _show(item)


def _space_option(required: bool = False):
    return click.option(
        "--space",
        "spaces",
        multiple=True,
        required=required,
        type=click.Path(
            exists=True, file_okay=False, resolve_path=True, path_type=Path
        ),
        help="A folder chats may work in. Repeat it for more folders; the "
        "first is where a new chat starts.",
    )


@channels_group.command(name="connect")
@_channel
@_space_option()
@click.option(
    "--token-file",
    type=click.Path(exists=True, dir_okay=False, path_type=Path),
    help="Read the bot token from this file instead of asking for it.",
)
@pass_context
def connect(
    ctx: Context,
    channel: str,
    spaces: tuple[Path, ...],
    token_file: Path | None,
) -> None:
    """Connect a chat app, for example "eigent channels connect telegram".

    Asks for the token of your own bot, which @BotFather on Telegram gives
    you. The token stays on this computer.
    """

    with ctx.client() as client:
        listed = client.get("/channels")["channels"]
        item = next((c for c in listed if c["channel"] == channel), None)
        if item is None:
            names = ", ".join(c["channel"] for c in listed) or "none"
            raise CliError(f"No such channel here. Available: {names}.")
        if not spaces and not item["folders"]:
            raise CliError("Choose a folder chats may work in with --space.")
        credentials: dict[str, str] = {}
        for field in item["credentials"]:
            if token_file is not None:
                value = token_file.read_text(encoding="utf-8").strip()
            else:
                # Never an argument: other programs can read those.
                value = click.prompt(
                    field["label"], hide_input=field["secret"], err=True
                )
            credentials[field["name"]] = value
        body: dict[str, Any] = {"enabled": True, "credentials": credentials}
        if spaces:
            body["folders"] = [str(folder) for folder in spaces]
        item = client.request("PUT", f"/channels/{channel}", json=body)
        if item["state"] != "connected":
            _changed(ctx, item)
            raise CliError(f"{item['label']} is not connected.")
        if not ctx.as_json:
            _show(item)
        _pair(ctx, client, channel)


def _pair(ctx: Context, client: Any, channel: str) -> None:
    code = client.post(f"/channels/{channel}/pairing-code")
    if ctx.as_json:
        ctx.emit(code)
        return
    minutes = max(1, round(code["seconds_left"] / 60))
    click.echo(
        f"To pair a chat, send it this code within {minutes} minutes: "
        f"{code['code']}"
    )
    if code["link"]:
        click.echo(f"Or open {code['link']}")
    click.echo("Whoever sends the code first can start Tasks here.")


@channels_group.command(name="pair")
@_channel
@pass_context
def pair(ctx: Context, channel: str) -> None:
    """Get a one-time code that lets one more chat in."""

    with ctx.client() as client:
        _pair(ctx, client, channel)


@channels_group.command(name="spaces")
@_channel
@_space_option(required=True)
@pass_context
def spaces(ctx: Context, channel: str, spaces: tuple[Path, ...]) -> None:
    """Set the folders chats may work in, replacing the current ones."""

    with ctx.client() as client:
        item = client.request(
            "PUT",
            f"/channels/{channel}",
            json={"folders": [str(folder) for folder in spaces]},
        )
    _changed(ctx, item)


@channels_group.command(name="allow")
@_channel
@click.argument("chat_id")
@click.option(
    "--every-action/--file-writes",
    "every",
    required=True,
    help="What this chat may allow a Task to do. Every action includes "
    "terminal commands. Each action is still asked about once.",
)
@pass_context
def allow(ctx: Context, channel: str, chat_id: str, every: bool) -> None:
    """Set which actions a chat may allow."""

    with ctx.client() as client:
        item = client.request(
            "PATCH",
            f"/channels/{channel}/chats/{chat_id}",
            json={"approve_all": every},
        )
    _changed(ctx, item)


@channels_group.command(name="unpair")
@_channel
@click.argument("chat_id")
@pass_context
def unpair(ctx: Context, channel: str, chat_id: str) -> None:
    """Disconnect one chat and stop the Task it started."""

    with ctx.client() as client:
        item = client.request("DELETE", f"/channels/{channel}/chats/{chat_id}")
    _changed(ctx, item)


@channels_group.command(name="disconnect")
@_channel
@pass_context
def disconnect(ctx: Context, channel: str) -> None:
    """Turn a channel off and delete its token and its chats."""

    with ctx.client() as client:
        item = client.request("DELETE", f"/channels/{channel}")
    _changed(ctx, item)
