# Use Eigent on another machine from the app

The desktop app starts its own Eigent on this computer and talks to it. It can
also talk to an Eigent that runs somewhere else, for example on a server you
own. Each Eigent the app can reach is a **connection**: an address and where
its access token is kept. A Space uses one connection.

With no connection set up, nothing changes: every Space uses the Eigent
inside the app.

This is a first, experimental step. There is no screen for it yet: you set it
up in a file, and the [limits](#limits-today) below apply.

## Set up a connection

1. Start Eigent on the other machine with an access token; see
   [Network access](../backend/README.md#network-access).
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
         "tokenEnv": "EIGENT_OFFICE_TOKEN",
         "spaces": ["SPACE_ID"]
       }
     ]
   }
   ```

4. Restart the app.

| Field         | Meaning                                                                              |
| ------------- | ------------------------------------------------------------------------------------ |
| `id`          | A short name of your choice: letters, digits, `.`, `_` and `-`. `local` is taken     |
| `name`        | Optional. A name for people                                                          |
| `url`         | The address of that Eigent, `http` or `https`. Use `https` when it is on a network   |
| `tokenEnv`    | The name of the environment variable that holds the access token                     |
| `tokenFile`   | Or: a file that holds the access token. `~` is your home folder                      |
| `spaces`      | The IDs of the Spaces that use this connection. Every other Space uses the app's own |
| `sendAccount` | Optional, `false` by default. `true` also sends your Eigent sign-in to that Eigent   |

Give exactly one of `tokenEnv` and `tokenFile`. The token itself never goes
into this file. An entry with a mistake is left out, and the app's log says
which one and why.

## What happens

- When you open a Space that uses a connection, the app sends its requests to
  that address, with that access token. Tasks there run on that machine: its
  folders, its files, its tools.
- The app's own Eigent keeps running. Its credential is never sent to another
  machine, and the other machine's token is never sent to it.
- A Task keeps running on its machine when you switch to another Space or
  close the app. When you open its Space again, the timeline continues after
  the last event you saw.
- If the connection drops, is closed on the way, or goes silent for 45
  seconds, the app opens the event stream again after the last event it
  received.
- If a Space names a connection that is not in the file any more, its requests
  fail with a message that says so. They are not sent to another Eigent.
- The app checks that it and that Eigent can work together before it starts a
  Task, and says which one to update when they cannot.

## Limits today

- Starting a Task sends the model you chose and its key to that Eigent, as it
  does for the one inside the app. Only connect to a machine you trust with
  that key.
- The folder of such a Space is a folder on that machine. A folder you picked
  on this computer is not there.
- Files on the other machine cannot be previewed or downloaded in the app
  yet, and attachments are read as paths on that machine.
- Remote Control and the install and restart steps work with the app's own
  Eigent only.
- A web build has one connection, set when it is built (`VITE_BRAIN_ENDPOINT`
  and `VITE_BRAIN_ACCESS_TOKEN`).

For the command line, see
[With Eigent on another machine](cli.md#with-eigent-on-another-machine). How a
client talks to Eigent is in [Channel protocol v1](channel-protocol.md).
