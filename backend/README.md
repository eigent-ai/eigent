```bash
# Option 1: Start with uvicorn directly
uv run uvicorn main:api --port 5001

# Option 2: Standalone mode (no Electron dependency)
uv run python main.py

# Option 3: If uv run hangs, delete lock files and retry, or use venv directly:
.venv/bin/python main.py
# or
.venv/bin/uvicorn main:api --port 5001

# If uv hangs, delete lock files first: rm -f uv_installing.lock uv_installed.lock
```

### Environment Variables (Standalone)

| Variable                           | Default             | Description                                                                               |
| ---------------------------------- | ------------------- | ----------------------------------------------------------------------------------------- |
| `EIGENT_BRAIN_PORT`                | 5001                | Listening port                                                                            |
| `EIGENT_BRAIN_HOST`                | 127.0.0.1           | Listening address; any other address needs `EIGENT_BRAIN_ACCESS_TOKEN`                    |
| `EIGENT_BRAIN_ACCESS_TOKEN`        | -                   | Access token that every client sends; see [Network access](#network-access)               |
| `EIGENT_CORS_ORIGINS`              | (any origin)        | Comma-separated web origins allowed to call the Brain                                     |
| `EIGENT_DEBUG`                     | -                   | Set to 1/true to enable reload                                                            |
| `EIGENT_WORKSPACE`                 | ~/.eigent/workspace | Working directory                                                                         |
| `EIGENT_DEPLOYMENT_TYPE`           | (auto)              | `local` / `cloud_vm` / `sandbox` / `docker`; determines Hands capabilities (see ADR-0006) |
| `EIGENT_HANDS_MODE`                | -                   | Set to `remote` to enable `RemoteHands` (remote cluster resource mode)                    |
| `EIGENT_HANDS_CLUSTER_CONFIG_FILE` | -                   | Path to `RemoteHands` config file (TOML); **recommended**                                 |
| `EIGENT_HANDS_TERMINAL`            | -                   | Override terminal hand: `1`/`true`/`yes` or `0`/`false`/`no`                              |
| `EIGENT_HANDS_BROWSER`             | -                   | Override browser hand                                                                     |
| `EIGENT_HANDS_FILESYSTEM`          | -                   | Override filesystem scope: `full` / `workspace_only`                                      |
| `EIGENT_HANDS_MCP`                 | -                   | Override MCP mode: `all` / `allowlist`                                                    |
| `EIGENT_RUN_SYNC_SERVER`           | -                   | The one server that may receive Task records; see [Task records](#task-records)           |

### Network access

By default a standalone Brain listens on `127.0.0.1` and serves clients on the
same computer. To reach it from anywhere else, including from a Docker host or
through a reverse proxy, give it an access token:

```bash
export EIGENT_BRAIN_ACCESS_TOKEN="$(openssl rand -hex 32)"
export EIGENT_BRAIN_HOST=0.0.0.0
uv run python main.py

curl -H "X-Eigent-Brain-Token: $EIGENT_BRAIN_ACCESS_TOKEN" \
  http://BRAIN_ADDRESS:5001/skills
```

|                                        | No token       | Token set                |
| -------------------------------------- | -------------- | ------------------------ |
| Clients on the same computer           | Accepted       | Need the token           |
| Clients on other computers             | `403`          | Need the token           |
| Run, permission and other control APIs | `503`          | Available with the token |
| `python main.py` on `0.0.0.0`          | Does not start | Starts                   |
| `GET /health` (without `?detail`)      | Accepted       | Accepted                 |

- **Header.** Send the token in `X-Eigent-Brain-Token` on every HTTP and
  WebSocket request, except for the file links below. `Authorization` still
  carries the Eigent account token. A refused request gets a `detail.code` of
  `brain_access_token_required` or `brain_access_token_invalid` (`401`), or
  `brain_access_token_unconfigured` (`403`). A WebSocket is closed with code
  `1008`.
- **File links.** `POST /files/access` returns a grant for one project's files
  that lasts one hour. `/files/stream` and `/files/preview` accept it in the URL
  instead of the header, so a browser can show images, media, PDFs and HTML
  pages. Anyone with such a link can read that project's files until it expires.
- **Docker.** Requests through a published port do not come from the
  container's own loopback address. Set `EIGENT_BRAIN_ACCESS_TOKEN` and
  `EIGENT_BRAIN_HOST=0.0.0.0` in the container. The health check needs no token.
- **Reverse proxy.** Clients behind a proxy on the same computer can look like
  local ones, so set the token. Let the proxy pass `X-Eigent-Brain-Token`
  through, and use HTTPS between clients and the proxy.
- **Web client.** Build it with `VITE_BRAIN_ENDPOINT` and
  `VITE_BRAIN_ACCESS_TOKEN`. The built files then contain the token, so serve
  them only to people who may use this Brain.
- **Command line.** Set the same `EIGENT_BRAIN_ACCESS_TOKEN` for `eigent` when
  it talks to a standalone Brain that has CLI access turned on.
- **Starting with `uvicorn`.** `uvicorn main:api` follows the same rules. With
  `--host 0.0.0.0` and no token it starts, and accepts local clients only.

The Brain reads the token once at startup and removes it from its environment,
so commands and tools that Tasks run do not inherit it. This only keeps it out
of inherited environments: programs running as the same user, including a
Task's shell commands, can still read it from the process that launched the
Brain (on Windows, the venv's `python.exe` launcher) or, on Linux, from
`/proc/<pid>/environ`. Restart to change it.
The desktop app and `eigent brain start` do not use this variable.

### Task records

A Brain sends the records of its Tasks to a server only when
`EIGENT_RUN_SYNC_SERVER` names that server and `SERVER_URL` points at the same
one (same scheme, host and port). With the setting empty, the records stay on
this computer. Changing `SERVER_URL` alone never starts sending them somewhere
new. The Brain reads the setting once, when it starts.

The desktop app sets it to the hosted server the app was built for, and leaves
it empty in a build made for a server on your own machine. To choose another
server, or none, set `EIGENT_RUN_SYNC_SERVER` in your environment or in
`~/.eigent/.env` (an empty value means none) and restart Eigent.

### Command-line client (`eigent`)

The user guide, including how to put `eigent` on your PATH, is in
[`docs/cli.md`](../docs/cli.md). This section is the developer reference.

Start, follow and steer Tasks from a terminal, next to the app or with no app
open. In the app, CLI access is off by default. Turn it on with
**Command line access** in Settings > General, or by setting
`EIGENT_CLI_ACCESS=1` (in your environment or in `~/.eigent/.env`), and
restart Eigent. An Eigent started by the CLI itself always has it on.

The CLI verifies the published local instance before each authenticated
request. `~/.eigent/cli/brain.json` stores discovery metadata and
`~/.eigent/cli/token` holds a fresh token for this process. A supplied
`--url`, `EIGENT_BRAIN_URL` or `EIGENT_CLI_TOKEN` must match the running
instance. Requests use numeric loopback addresses and ignore proxy settings.

You can restrict the operations available to programs running under your
OS account. Set `EIGENT_CLI_SCOPES` to a comma-separated list and restart.
An unset list enables all five grants when command line access is on.
An unknown scope disables CLI access for that startup.

| Scope      | Operations                                                                                |
| ---------- | ----------------------------------------------------------------------------------------- |
| `read`     | Inspect Tasks, queues, events and pending requests                                        |
| `dispatch` | Start, queue and resume CLI Tasks                                                         |
| `decide`   | Answer questions, select options, deny actions and approve individual routine file writes |
| `cancel`   | Stop a Task or cancel a queued CLI Task                                                   |
| `shutdown` | Stop the CLI-started instance                                                             |

Use `read` alone for monitoring or `read,dispatch` to start and follow Tasks.
Many commands read the current Task before submitting changes. Keep
`shutdown` for a background instance you need to stop from the CLI.

```bash
uv run python -m eigent_cli status            # Is Eigent up, which Sessions need you
uv run python -m eigent_cli tasks             # Active Tasks across Sessions
uv run python -m eigent_cli show TASK_ID
uv run python -m eigent_cli follow TASK_ID    # Timeline until the Task ends
uv run python -m eigent_cli answer TASK_ID "use the docs folder"
uv run python -m eigent_cli approve TASK_ID --scope once
uv run python -m eigent_cli deny TASK_ID
uv run python -m eigent_cli stop TASK_ID
uv run python -m eigent_cli --json follow TASK_ID   # One event per line
```

`follow` exits with how the Task ended: `0` completed, `1` failed, `3` waiting
for you (when no one is at the terminal), `4` stopped, `5` deadline reached,
`6` interrupted, `7` cannot reach or sign in to Eigent.

#### Start Tasks with no app open

`run` starts a Task in a folder and follows it to the end, with the same exit
codes. When Eigent is not running, it starts one in the background.

```bash
uv run python -m eigent_cli run "Summarise the open TODOs" --space ~/work/repo
uv run python -m eigent_cli --json run "..." --space DIR   # For scripts
uv run python -m eigent_cli run "..." --space DIR --detach # Start and return
uv run python -m eigent_cli run "and now fix them" --session SESSION_ID
uv run python -m eigent_cli send SESSION_ID "one more thing"  # Queues if busy
uv run python -m eigent_cli resume TASK_ID     # After an interruption
uv run python -m eigent_cli brain start        # Background Eigent, no app
uv run python -m eigent_cli brain stop
```

- **Model.** After `eigent login`, new Sessions use your Eigent account's
  models (see [Which model Tasks use](../docs/cli.md#which-model-tasks-use)).
  The CLI sends the sign-in with each Task, and the Brain keeps it in memory
  only. The Brain accepts sign-ins of one Eigent server: `EIGENT_SERVER_URL`,
  or `https://dev.eigent.ai` when it is not set. Otherwise Tasks started this
  way use the model in Eigent's own settings, in the environment or in
  `~/.eigent/.env`. The key is never sent by the CLI.

  | Variable                | Example                     | Notes                                    |
  | ----------------------- | --------------------------- | ---------------------------------------- |
  | `EIGENT_MODEL_PLATFORM` | `openai`                    | Provider name, as in the app             |
  | `EIGENT_MODEL_TYPE`     | `gpt-5.2`                   | Model name; `--model` overrides it       |
  | `EIGENT_MODEL_API_KEY`  | `sk-...`                    | Optional when `EIGENT_MODEL_API_URL` set |
  | `EIGENT_MODEL_API_URL`  | `http://localhost:11434/v1` | Only for compatible or local endpoints   |

- **Space.** `--space DIR` sets the working folder. New Tasks use the
  [Desktop permission mode and protected list](../docs/cli.md#permissions-and-protected-files)
  for a verified folder. The default is to request approval.

- **Session.** A new Session is created on the first `run`; its ID is printed.
  `--session ID` and `send` continue it. While a Task is running, the next
  message waits in a durable queue. Dispatch pauses when access is off or
  the configured model destination changes. Use `stop TASK_ID --queued` to
  cancel a pending Task. CLI Sessions stay out of account sync.

- **Mode.** A new Session uses one agent unless you pass `--mode workforce`.

- **Approvals.** Scripts must pass the reviewed `--interaction` ID to
  `answer`, `approve` and `deny`. Both approval commands also require the
  corresponding `--action-digest`. See the [script examples](../docs/cli.md#scripts).
  Higher-impact actions require Desktop review when the policy asks.

- **One Eigent per data folder.** A background Eigent refuses to start when
  another one is already using `~/.eigent/run-journal.sqlite3`. Sessions
  started from the command line are not listed in the app.

- **Background access.** An instance started by the CLI accepts only
  authorized local CLI operations and a basic health probe. It defaults
  to no browser origins.

RemoteHands config file example:

```bash
cp backend/config/hands_clusters.example.toml ~/.eigent/hands_clusters.toml
export EIGENT_HANDS_MODE=remote
export EIGENT_HANDS_CLUSTER_CONFIG_FILE=~/.eigent/hands_clusters.toml
```

i18n operation process: https://github.com/Anbarryprojects/fastapi-babel

```bash

pybabel extract -F babel.cfg -o messages.pot . --ignore-pot-creation-date  # Extract multilingual strings from code to messages.pot file
pybabel init -i messages.pot -d lang -l zh_CN   # Generate Chinese language pack, can only be generated initially, subsequent execution will cause overwrite
pybabel compile -d lang -l zh_CN                # Compile language pack


pybabel update -i messages.pot -d lang
# -i messages.pot: Specify the input file as the generated .pot file
# -d translations: Specify the translation directory, which typically contains .po files for each language
# -l zh: Specify the language code
```

```bash
# regular search
\berror\b(?!\])
```
