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

| Variable                           | Default             | Description                                                                                               |
| ---------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------------- |
| `EIGENT_BRAIN_PORT`                | 5001                | Listening port                                                                                            |
| `EIGENT_BRAIN_HOST`                | 127.0.0.1           | Listening address; any other address needs `EIGENT_BRAIN_ACCESS_TOKEN`                                    |
| `EIGENT_BRAIN_AUTH_PROVIDER`       | -                   | `signed_token` to check a signed token; see [Signed access tokens](#signed-access-tokens)                 |
| `EIGENT_BRAIN_ACCESS_TOKEN`        | -                   | Access token that every client sends; see [Network access](#network-access)                               |
| `EIGENT_CORS_ORIGINS`              | (any origin)        | Comma-separated web origins allowed to call the Brain                                                     |
| `EIGENT_DEBUG`                     | -                   | Set to 1/true to enable reload                                                                            |
| `EIGENT_WORKSPACE`                 | ~/.eigent/workspace | Working directory                                                                                         |
| `EIGENT_DEPLOYMENT_TYPE`           | (auto)              | `local` / `cloud_vm` / `sandbox` / `docker`; determines Hands capabilities (see ADR-0006)                 |
| `EIGENT_SPACE_ROOT`                | -                   | Away from `local`, a Space may use a folder inside this one; any other folder is refused                  |
| `EIGENT_SPACE_FOLDERS`             | -                   | Away from `local`, set to `true` when the disk is kept: a Space keeps one folder that Eigent makes for it |
| `EIGENT_HANDS_MODE`                | -                   | Set to `remote` to enable `RemoteHands` (remote cluster resource mode)                                    |
| `EIGENT_HANDS_CLUSTER_CONFIG_FILE` | -                   | Path to `RemoteHands` config file (TOML); **recommended**                                                 |
| `EIGENT_HANDS_TERMINAL`            | -                   | Override terminal hand: `1`/`true`/`yes` or `0`/`false`/`no`                                              |
| `EIGENT_HANDS_BROWSER`             | -                   | Override browser hand                                                                                     |
| `EIGENT_HANDS_FILESYSTEM`          | -                   | Override filesystem scope: `full` / `workspace_only`                                                      |
| `EIGENT_HANDS_MCP`                 | -                   | Override MCP mode: `all` / `allowlist`                                                                    |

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

### Signed access tokens

Instead of one shared token, a standalone Brain can check a signed token (a
JWT) that a sign-in service of yours issues to each person. The Brain keeps
only the public keys, so it holds no secret, and each token says who is
calling and expires on its own.

```bash
export EIGENT_BRAIN_AUTH_PROVIDER=signed_token
export EIGENT_BRAIN_TOKEN_ISSUER=https://signin.example.com
export EIGENT_BRAIN_TOKEN_AUDIENCE=my-brain
export EIGENT_BRAIN_TOKEN_KEYS_URL=https://signin.example.com/keys.json
uv run python main.py
```

| Variable                        | Description                                                                      |
| ------------------------------- | -------------------------------------------------------------------------------- |
| `EIGENT_BRAIN_AUTH_PROVIDER`    | `signed_token`, or another provider; see [Replaceable parts](#replaceable-parts) |
| `EIGENT_BRAIN_TOKEN_ISSUER`     | Required. The issuer (`iss`) that a token must name                              |
| `EIGENT_BRAIN_TOKEN_AUDIENCE`   | Required. The audience (`aud`) that a token must name: this Brain                |
| `EIGENT_BRAIN_TOKEN_KEYS_FILE`  | Public keys in a file: a JSON Web Key Set, one JWK, or a PEM public key          |
| `EIGENT_BRAIN_TOKEN_KEYS_URL`   | Or an `https` address that serves a JSON Web Key Set                             |
| `EIGENT_BRAIN_TOKEN_ALGORITHMS` | Optional. Accepted signature algorithms, comma-separated                         |
| `EIGENT_BRAIN_TOKEN_CLAIMS`     | Optional. Other claim names, for example `tenant_id=tid,role=groups`             |

- **Token.** Clients send it in `X-Eigent-Brain-Token`, like the shared token.
  It must be signed with one of the public keys and carry `exp`, the issuer
  and the audience above, `sub` (the person) and `tenant_id` (the account the
  person acts for). `role` and `channel` are optional. Only public-key
  algorithms are accepted: ES256, ES384, ES512, EdDSA, PS256, PS384, PS512,
  RS256, RS384 and RS512.
- **Refusals.** `401` with a `detail.code` of `brain_access_token_required`,
  `brain_access_token_invalid` or `brain_access_token_expired`. `503` with
  `brain_access_keys_unavailable` while the keys cannot be read.
- **Keys.** The Brain reads the keys again every five minutes, and at once
  when a token names a key it does not know, so keys can be replaced without
  a restart. Give it one of the file and the address, not both.
- **Whose data.** A request works on the files and settings of the person
  its token names. The `email` and `user_id` that a request carries, in the
  query or in a JSON body, and the `X-User-ID` header are replaced with that
  person. A `channel` in the token replaces `X-Channel`.
- **Whose Tasks.** A Session or a Space belongs to the person who first uses
  it, with everything in it. For anybody else, requests that name one of its
  ids get `404`, and lists leave it out. The same goes for Sessions from
  before the provider was set: they belong to nobody. Two people cannot work
  in one Space yet. Connectors that are signed in on this computer and the
  browser's cookies are still shared by everybody who uses the Brain.
  `POST /v1/brain/shutdown` answers `403`.
- **Whose files.** A Task's tools refuse paths in another person's folders
  under `~/eigent` and `~/.eigent`, and files that another person uploaded.
  With the `local` sandbox a command can still get around that, because every
  command runs as the same system user. When several people use one Brain, set
  `EIGENT_SANDBOX_PROVIDER=container` as well.
- **Host names.** The Brain answers requests addressed to `localhost`,
  `127.0.0.1` and `::1`. List every other name that clients or a reverse proxy
  use for it in `EIGENT_BRAIN_ALLOWED_HOSTS`, separated by commas
  (`brain.example.com`, `*.example.com`, or `*` for any). Other requests get
  `400` with `brain_host_not_allowed`.
- **Web pages.** A web page may call the Brain only when its origin is in
  `EIGENT_CORS_ORIGINS`, or when the Brain served the page itself. Other pages
  get `403` with `brain_origin_not_allowed`, and with no origin listed the
  Brain sends no CORS headers. Clients that are not web pages are not
  affected.
- **Shared token.** `EIGENT_BRAIN_ACCESS_TOKEN` is not used while a provider
  is set, and file links need the signed token too.
- **Folders.** Away from `local`, each caller works in the folders that Eigent
  makes for them (`EIGENT_SPACE_FOLDERS`). `EIGENT_SPACE_ROOT` is not used
  while a provider is set, because it is one folder for everybody.
- **Starting.** With a setting that cannot be used, the Brain does not start.
  Any listening address is allowed, because every request needs a token.

The desktop app and `eigent brain start` do not use these variables.

### Replaceable parts

Some parts of the Brain can be replaced by a setting. Each has an interface, a
setting that names the provider to use, and a default that keeps the behaviour
described above.

| Part                          | Setting                             | Default | Built in               |
| ----------------------------- | ----------------------------------- | ------- | ---------------------- |
| Who may call the Brain        | `EIGENT_BRAIN_AUTH_PROVIDER`        | `none`  | `none`, `signed_token` |
| Where files are kept          | `EIGENT_STORAGE_PROVIDER`           | `local` | `local`                |
| Sandbox for a Session's tools | `EIGENT_SANDBOX_PROVIDER`           | `local` | `local`, `container`   |
| Backup of the run records     | `EIGENT_RUN_RECORD_BACKUP_PROVIDER` | `none`  | `none`                 |

- **Adding a provider.** Put it in a module of its own that defines
  `register_providers(registry)` and calls
  `registry.register("sandbox", "my-name", MyProvider)`. Name the module in
  `EIGENT_PROVIDER_MODULES` (a comma-separated list of importable module
  names), and select the provider with the setting of its kind. No existing
  file changes.
- **When settings are read.** Once, when the Brain starts, from the environment
  it was started with (including `~/.eigent/.env`). A Task, a request or a saved
  connector value cannot change which provider runs. Restart to change one.
- **A wrong setting stops the Brain at start.** An unknown provider name, or a
  module that cannot be loaded, is an error that names the setting. The Brain
  never falls back to the default without saying so.

### Where files are kept

One path resolver (`app/file_access/path_resolver.py`) decides every folder the
Brain uses. A storage provider sits behind it and says where the files in those
folders really live. It is asked when a Task's folders are fixed, after a tool
that may have changed files, and when the Task stops.

The built-in provider, `local`, keeps files in those folders and does nothing
more. Another one implements `IStorageProvider`
(`app/file_access/interface.py`) and is registered as kind `storage`. If it
fails while it saves or closes, the Task's result does not change; the failure
is in the Brain's log.

### Run a Session's commands in a container

With `EIGENT_SANDBOX_PROVIDER=local` (the default) a Session's tools run as the
Brain's own process, as they always have.

With `EIGENT_SANDBOX_PROVIDER=container` the terminal tool runs each Session's
commands in a container of its own, started through a container command line
such as `docker`.

| Variable                                | Default   | Description                                                             |
| --------------------------------------- | --------- | ----------------------------------------------------------------------- |
| `EIGENT_SANDBOX_CONTAINER_IMAGE`        | -         | Required. The image commands run in; it supplies every tool they need   |
| `EIGENT_SANDBOX_CONTAINER_RUNTIME`      | `docker`  | The container command line, for example `podman`                        |
| `EIGENT_SANDBOX_CONTAINER_SHELL`        | `sh`      | The shell in the image that runs a command, for example `bash`          |
| `EIGENT_SANDBOX_CONTAINER_NETWORK`      | `default` | `default` leaves the runtime's network on; `none` gives no network      |
| `EIGENT_SANDBOX_CONTAINER_IDLE_SECONDS` | `900`     | How long a container is kept after its Session's last Task has finished |
| `EIGENT_SANDBOX_CONTAINER_USER`         | -         | Who commands run as, for example `root`; see below for the default      |

- **What a command can see.** Only the folders the container was given, each at
  the same path as on the Brain's machine. Today that is the Session's working
  folder. The Brain's environment variables are not passed in.
- **Who a command runs as.** On Linux, the Brain's own user, so files a command
  makes in the Space folder belong to that user. Where the container runtime
  already takes care of that (macOS, or a runtime that runs without root), and
  for a Brain that runs as root, the image's default user.
- **The image.** The first Task fetches it when the machine does not have it,
  and fails if that takes more than five minutes. Fetch a large image first.
- **What still runs in the Brain's own process.** Everything except terminal
  commands: file tools, the browser, and MCP servers.
- **This is not a security boundary.** It limits which folders a command sees.
  It sets no CPU or memory limits, does not filter the network beyond on or
  off, and does not block the addresses a cloud host reserves for its own
  services. Do not rely on it to separate people who do not trust each other.
- **Limits.**
  - The Brain must run on Linux or macOS and be able to run the container
    command line. It does not start with this setting on Windows.
  - Commands that need a Workspace's protected environment values are refused.
  - A Space that works in a separate checkout for each agent gets one container
    for each checkout, because a running container cannot be given more
    folders. `git` does not work inside those containers: the checkout points
    at a repository folder that the container cannot see.
  - A Brain that did not stop normally leaves its containers behind. They are
    removed when it next starts a container. Stopping it normally removes all
    of them.
  - If the container cannot be started, the terminal tool fails with the
    reason. Commands are never run outside the container instead.

### Back up the run records

The run records (Sessions, Tasks and their history) are one database file on the
machine's own disk, `~/.eigent/run-journal.sqlite3`. A backup provider can copy
it out and bring it back:

- At start, when the machine has no run records, the provider is asked for the
  last saved copy before the records are opened. Records that exist are never
  replaced. If the restore fails, the Brain does not start.
- After run events are saved, the provider is told, and it can ask for a
  consistent copy of the file while the Brain keeps writing.
- Before the records are closed, the provider gets a last chance to copy.

The built-in provider, `none`, does nothing. The database file itself stays on
a local disk: do not point `EIGENT_RUN_JOURNAL_PATH` at a network mount.

### Run the Brain in a container

`backend/Dockerfile` builds an image that runs the Brain with no window. Build
it from the repository root:

```bash
docker build -f backend/Dockerfile -t eigent-brain .

docker run -d --name eigent-brain \
  -p 5001:5001 \
  -v eigent-data:/data \
  -e EIGENT_BRAIN_ACCESS_TOKEN="$(openssl rand -hex 32)" \
  -e EIGENT_MODEL_PLATFORM=openai \
  -e EIGENT_MODEL_TYPE=gpt-5.2 \
  -e EIGENT_MODEL_API_KEY=sk-... \
  eigent-brain

curl http://localhost:5001/health
```

- **Settings.** All of them come from the environment. Nothing is read from a
  file in the image.
- **State.** Everything the Brain keeps is under `/data` (the image sets
  `HOME=/data`, and the Brain writes to `~/.eigent`). Mount a volume there.
  Only the Brain's process id file is written elsewhere, in the image's own
  `runtime` folder.
- **Access.** The image listens on every address, so it does not start without
  `EIGENT_BRAIN_ACCESS_TOKEN`. See [Network access](#network-access).
- **Folders.** A Space works in a folder inside `EIGENT_SPACE_ROOT`, which the
  image sets to `/data`. Make the folder first, for example
  `docker exec eigent-brain mkdir /data/my-project`, or mount one of yours at
  `/data/my-project`. The image runs as user id 10001, which must be able to
  write there. Any other folder is refused, and so is the Brain's own
  `/data/.eigent`.
- **What it can do.** Inside a container the Brain limits file access to its
  workspace folder and has no browser. The image has `git` and Python. It has
  no Node.js, so MCP servers started with `npx` do not run in it.
- **Not included.** The container sandbox above needs a container command line
  on the Brain's machine, and this image has none.

| Variable                            | Default in the image                | Description                                                                         |
| ----------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------- |
| `EIGENT_BRAIN_ACCESS_TOKEN`         | - (required)                        | Token every client sends                                                            |
| `EIGENT_BRAIN_HOST`                 | `0.0.0.0`                           | Listening address                                                                   |
| `EIGENT_BRAIN_PORT`                 | `5001`                              | Listening port                                                                      |
| `HOME`                              | `/data`                             | The one folder that holds state                                                     |
| `EIGENT_WORKSPACE`                  | `/data/.eigent/workspace`           | Working folder for Sessions                                                         |
| `EIGENT_SPACE_ROOT`                 | `/data`                             | A Space may only use a folder inside this one                                       |
| `EIGENT_SPACE_FOLDERS`              | `true`                              | A Space with no folder of its own keeps one that Eigent makes, with version history |
| `EIGENT_RUN_JOURNAL_PATH`           | `/data/.eigent/run-journal.sqlite3` | The run records; keep it on a local disk                                            |
| `EIGENT_MODEL_PLATFORM`             | -                                   | Model provider for Tasks started with no app                                        |
| `EIGENT_MODEL_TYPE`                 | -                                   | Model name                                                                          |
| `EIGENT_MODEL_API_KEY`              | -                                   | Model key                                                                           |
| `EIGENT_MODEL_API_URL`              | -                                   | Only for compatible or local endpoints                                              |
| `EIGENT_CLI_ACCESS`                 | -                                   | Set to `1` to let `eigent` inside the container reach it                            |
| `EIGENT_CORS_ORIGINS`               | (any origin)                        | Web origins allowed to call the Brain                                               |
| `EIGENT_DEPLOYMENT_TYPE`            | (detected: container)               | See the table at the top of this file                                               |
| `EIGENT_PROVIDER_MODULES`           | -                                   | Extra provider modules; see [Replaceable parts](#replaceable-parts)                 |
| `EIGENT_SANDBOX_PROVIDER`           | `local`                             | See [Replaceable parts](#replaceable-parts)                                         |
| `EIGENT_RUN_RECORD_BACKUP_PROVIDER` | `none`                              | See [Back up the run records](#back-up-the-run-records)                             |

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

- **Model.** Tasks started this way use the model in Eigent's own settings, in
  the environment or in `~/.eigent/.env`. The key is never sent by the CLI.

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
