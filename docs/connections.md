# Use Eigent on another machine from the app

The desktop app starts its own Eigent on this computer and talks to it. It can
also talk to an Eigent that runs somewhere else, for example on a server you
own. Each Eigent the app can reach is a **connection**: an address and where
its access token is kept.

A Space runs in one place: on one of your computers, or in an Eigent that you
have a connection to. That place is part of the Space and is saved with it in
your account, so every device agrees on it. Each device that should run Tasks
there needs its own connection.

With no connection set up, nothing changes.

This is a first, experimental step. The connections are set up in a file, and
the [limits](#limits-today) below apply.

## Set up a connection

1. Start Eigent on the other machine with an access token; see
   [Network access](../backend/README.md#network-access). It has to be a
   version that states a `brain_id` in `GET /health`.
2. On this computer, keep that token in an environment variable or in a file
   that only you can read.
3. Create `~/.eigent/connections.json`:

   ```json
   {
     "version": 1,
     "connections": [
       {
         "id": "office",
         "name": "Office server",
         "url": "https://eigent.example",
         "tokenEnv": "EIGENT_OFFICE_TOKEN"
       }
     ]
   }
   ```

4. Restart the app.
5. Open the menu of a Space on Home and choose **Change computer**. For a Space
   with a folder, give the full path of the folder on that machine.

| Field         | Meaning                                                                            |
| ------------- | ---------------------------------------------------------------------------------- |
| `id`          | A short name of your choice: letters, digits, `.`, `_` and `-`. `local` is taken   |
| `name`        | Optional. A name for people                                                        |
| `url`         | The address of that Eigent, `http` or `https`. Use `https` when it is on a network |
| `tokenEnv`    | The name of the environment variable that holds the access token                   |
| `tokenFile`   | Or: a file that holds the access token. `~` is your home folder                    |
| `sendAccount` | Optional, `false` by default. `true` also sends your Eigent sign-in to that Eigent |

Give exactly one of `tokenEnv` and `tokenFile`. The token itself never goes
into this file. An entry with a mistake is left out, and the app's log says
which one and why.

With an `http` address to another machine, others on the network can read the
access token, your Tasks and your files. The app warns about it in **Change
computer** and in its log.

## What happens

- Everything about the Space, its Sessions and its Tasks goes to the Eigent
  where the Space runs, with that Eigent's access token. Tasks there use that
  machine's folders, files and tools.
- Everything else stays with the Eigent inside the app, whichever Space is
  open: Settings, connectors, Skills, the browser and Remote Control. Its
  credential is never sent to another machine, and the other machine's token is
  never sent to it.
- A Task keeps its timeline, and can ask you for approval, while you look at
  another Space. It keeps running on its machine when you close the app.
- If the connection drops, is closed on the way, or goes silent for 45
  seconds, the app opens the event stream again after the last event it
  received.
- When you take a connection out of the file, its Spaces stay where they are.
  On this computer you can read their Sessions and not run Tasks, until you set
  up the connection again or move the Space.
- The app remembers which Eigent answered at an address. If another one answers
  there, it gets nothing about your Spaces.
- The app checks that it and that Eigent can work together before it starts a
  Task, and says which one to update when they cannot.

Moving a Space copies no files. A Space with a Task that runs or waits for you
can't be moved.

## Models

- An Eigent Cloud model works as usual. Starting a Task sends the key for it to
  that Eigent, as it does for the one inside the app. Only connect to a machine
  you trust with that key.
- Your own model keys and sign-ins stay on this computer. That Eigent then uses
  the model from its own settings, `EIGENT_MODEL_PLATFORM`,
  `EIGENT_MODEL_TYPE` and the others in the
  [Brain's settings](../backend/README.md), and the app tells you so.

## Limits today

- Files on this computer can't be attached in such a Space. Put them in its
  folder on the other machine.
- Connectors, tool servers and browsers set up on this computer are not used
  there. The connectors of your account are used only with `sendAccount`.
- Remote Control can't send messages to such a Space, and Automations don't run
  in it.
- The Memory page lists the memory of this computer's Spaces.
- A web build has one connection, set when it is built (`VITE_BRAIN_ENDPOINT`
  and `VITE_BRAIN_ACCESS_TOKEN`).

For the command line, see
[With Eigent on another machine](cli.md#with-eigent-on-another-machine). How a
client talks to Eigent is in [Channel protocol v1](channel-protocol.md).
