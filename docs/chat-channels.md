# Chat with Eigent from Telegram

Start a Task from your phone, follow it, answer its questions and allow a file
write, all in a Telegram chat. The Task runs on your computer, in a Space you
chose, so the computer has to be on and Eigent has to be running.

## Set it up

1. In Telegram, open [@BotFather](https://t.me/BotFather), send `/newbot` and
   follow it. It gives you a token. The bot is yours; Eigent has no shared bot.
2. In Eigent, open **Settings > Channels**, paste the token and select
   **Connect**.
3. Under **Spaces for chats**, add the Spaces chats may work in. A new chat
   starts in the first one.
4. Under **Model for chats**, choose a model. Codex models need the app
   window, so chats cannot use them.
5. Under **Chats**, select **Add chat** and send the code to your bot, or open
   the link on your phone. The code works once and for ten minutes. Whoever
   sends it first is connected.

Without the app, use the command line. The model comes from the
`EIGENT_MODEL_*` settings described in [the CLI guide](cli.md#with-no-app-open).

```bash
eigent channels connect telegram --space ~/projects/site
eigent channels                                   # state and connected chats
eigent channels pair telegram                     # code for one more chat
eigent channels spaces telegram --space ~/a --space ~/b
eigent channels unpair telegram CHAT_ID
eigent channels disconnect telegram
```

## In the chat

Send a message to start a Task. The next message continues the same Session.
You can attach files; they are saved with the Session. Files that a Task makes
are offered with a button, and are sent only when you tap it.

| Command    | What it does                                          |
| ---------- | ----------------------------------------------------- |
| `/new`     | Start a new Session                                   |
| `/space`   | Show or change the Space                              |
| `/status`  | What Eigent is doing                                  |
| `/stop`    | Stop the Task                                         |
| `/unpair`  | Disconnect this chat and delete what is kept about it |
| `/privacy` | Where your messages go                                |

Sessions started from a chat stay on this computer and, like Sessions started
from the command line, are not listed in the app yet. `eigent tasks` shows
them.

## What a chat may allow

A Task from a chat always asks before it changes something, also in a Space
that has full access. A Space that is read only stays read only.

By default a chat may allow ordinary file writes in its Space, one at a time.
To let one chat also allow terminal commands and other actions, turn on
**Allow every action** for it, or run
`eigent channels allow telegram CHAT_ID --every-action`. Eigent still asks
about each action. Anyone who holds an unlocked phone with that chat can
answer.

Only a private chat with the person who sent the code works. Messages from
other people and from groups start nothing.

## Privacy

- Messages and answers pass through Telegram and are stored there. Bot chats
  are not end-to-end encrypted.
- Your messages go to the model you chose and to the tools a Task uses.
- Eigent does not use them to train models.
- The token and the list of chats are kept in `~/.eigent/channels`, a protected
  folder that agents may not read. Disconnecting deletes them.

## Limits

Telegram lets a bot receive files up to 20 MB and send files up to 50 MB. One
program at a time can use a bot, so give Eigent a bot of its own. A message
sent while Eigent was off is not run later: the chat shows it and asks you to
send it again.

## WhatsApp

WhatsApp is off by default and not part of a normal installation yet. It uses
Meta's official Cloud API, never a linked personal account. Meta delivers
messages only to a public server, so they pass through the Eigent server you
are signed in to, which keeps them encrypted until your computer has them, for
a day at most. To try it, set `EIGENT_WHATSAPP_CHANNEL=1` in `~/.eigent/.env`,
restart Eigent and open **Settings > Channels**. The server must offer it too.

It works like Telegram, with these differences:

- Only phone numbers from countries that the server allows can use it. Meta's
  terms bar AI assistants on WhatsApp except in the countries Meta lists.
- WhatsApp lets Eigent write only within 24 hours of your last message. What a
  Task has to say after that is kept on your computer. Send any message to get
  it.
- Messages cannot be changed once sent, so progress is not shown while a Task
  works. `/status` tells you.
- Files up to 20 MB. WhatsApp carries PDF, Office files and pictures. Other
  text files arrive as `.txt`, and anything else stays on your computer.

## Add another chat service

A channel is one adapter that implements `IChannelAdapter` in
[`backend/app/channels/interface.py`](../backend/app/channels/interface.py) and
one entry in [`registry.py`](../backend/app/channels/registry.py). The adapter
receives, sends and says who it is. Pairing, Tasks, approvals and limits live
in `conversation.py` and are the same for every service.
