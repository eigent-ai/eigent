# The `eigent` command line

`eigent` starts, follows and steers Tasks from a terminal. It works in two
ways:

| You want to                                   | Use                             | Needs                                               |
| --------------------------------------------- | ------------------------------- | --------------------------------------------------- |
| Watch or steer a Task running in the app      | `eigent follow`, `approve`, ... | The app on this machine, CLI access on              |
| Run Tasks with no app open (scripts, servers) | `eigent run`                    | Your Eigent account (`eigent login`) or a model key |

Words used here match the app: a **Space** is a folder you work in, a
**Session** is one conversation in a Space, and a **Task** is one request and
the work it leads to.

## Install

### With the desktop app

The app writes a launcher to `~/.eigent/bin` every time it starts
(`eigent` on macOS and Linux, `eigent.cmd` on Windows). Put it on your PATH
once:

```bash
~/.eigent/bin/eigent install-path
```

On Windows:

```powershell
& "$env:USERPROFILE\.eigent\bin\eigent.cmd" install-path
```

Then open a new terminal and run `eigent --help`.

`install-path` adds `~/.eigent/bin` to your user PATH on Windows. On macOS
and Linux it links the launcher into `~/.local/bin` when that folder is on
your PATH, and otherwise prints the line to add to your shell profile. It
never edits your shell profile.

### Without the desktop app

From a checkout of this repository, with [uv](https://docs.astral.sh/uv/):

```bash
cd backend
uv sync
uv run python -m eigent_cli install-path
```

That writes the same launcher, pointing at this checkout.

### Tab completion

```bash
eigent completion bash >> ~/.bashrc
eigent completion zsh >> ~/.zshrc
eigent completion fish > ~/.config/fish/completions/eigent.fish
```

## Next to the app

CLI access is off by default. Turn on **Command line access** in
**Settings > General** and restart the app. (The switch writes
`EIGENT_CLI_ACCESS=1` to `~/.eigent/.env`; you can also set it there or in
your environment.)

![Command line access in Settings with the restart reminder](assets/cli-access.png)

```bash
eigent status                 # Is Eigent up, which Sessions need you
eigent tasks                  # Active Tasks
eigent follow TASK_ID         # Timeline until the Task ends
eigent answer TASK_ID "use the docs folder"
eigent approve TASK_ID        # Review an eligible file write
eigent deny TASK_ID           # Reject a pending action
eigent stop TASK_ID
```

Other programs running under your OS account can use the same CLI access.
Leave it off when you do not need it. Restarting Eigent rotates the token.
To limit a terminal to monitoring, set `EIGENT_CLI_SCOPES=read` in
`~/.eigent/.env` and restart Eigent. See the
[scope reference](../backend/README.md#command-line-client-eigent) for other options.

## Permissions and protected files

Each new CLI Task uses the permission mode you selected in Desktop for the
same folder. Eigent checks the saved Space binding, folder identity and
account that set the mode. **Full access** lets the agent perform ordinary
actions without asking. **Read only**, **Ask me first** and **Approve
for me** use the same rules as in Desktop. A change applies to the next
Task. Continuing an interrupted Task preserves its original mode.

For a new folder, or if Eigent cannot identify a unique matching Space, it
asks for approval by default. A matching Read only restriction takes
precedence. CLI Sessions keep their own history and never copy a Desktop
account's credentials or saved approval rules.

All modes apply the same protected list. File tools skip protected results in
searches and refuse direct access, including through symlinks. CLI attachments
and explicit shell targets are checked too. The
[default list](../backend/app/permission_policy/protected.py) includes

- Eigent settings, local credentials, CLI state, Space bindings and the Task journal
- environment files such as `.env`, `.env.local` and `.env.production`, SSH
  and GPG directories, private keys, shell histories, browser cookie and
  password stores, and common password stores
- cloud, Kubernetes, Git, Docker and package registry credentials

Templates and shared defaults such as `.env.example`, `.env.development` and
`.env.test` remain readable. A `.pem` or `.key` file is protected when it
holds a private key, so certificates and Keynote files stay readable. Project
files keep the same rules when a Task works in a copy under `~/.eigent`.

In a shell command, Eigent checks the words that name files: paths,
redirection targets, files that exist in the folder and credential file names
such as `id_rsa`. Search patterns, edit text, package names, branch names and
URLs are not file targets.
Agent terminals filter inherited API keys, tokens, passwords and authentication
handles. Explicitly authorized Workspace Bundle secrets remain available to
their designated processes. These checks cover known locations and tool
arguments. A native process running under your OS account can still access
other data as that account. Use a separate OS account or isolated environment
for untrusted code.

## Sign in to your Eigent account

```bash
eigent login
```

This opens eigent.ai in your browser. Sign in there and confirm that you want
to sign in on this computer. The terminal then prints
`Signed in as you@example.com`. From then on, new Sessions you start from the
command line run on your account's models and use its credits (see
[Which model Tasks use](#which-model-tasks-use)).

```bash
eigent models     # Your plan, credits and the models on your account
eigent logout     # Sign this computer out
```

- The browser comes back to an address on this computer (`127.0.0.1`) that
  exists only while `eigent login` is waiting. It carries a one-time code, not
  your sign-in. The code works once, for a short time, and only for the
  terminal that started the sign-in.
- A sign-in lasts a week. After that, run `eigent login` again.
- `eigent logout` ends this computer's sign-in on the Eigent server, then
  removes it from this computer. The app and your other devices stay signed
  in. If the server cannot be reached, the sign-in is still removed from this
  computer, and the command tells you that it may stay active on the server
  until it expires.

### On a machine with no browser

`eigent login --no-browser` prints the sign-in address and waits. Open the
address on any device and sign in. That device's browser ends on a page it
cannot load, because the address belongs to the machine you are signing in.
Paste that page's address into the waiting terminal. Only the address from the
sign-in that terminal started is accepted.

For automation that already holds a sign-in token,
`eigent login --with-token` reads the token from standard input and checks it
with the server before saving it.

### Another Eigent server

`eigent login --server https://eigent.example.com` signs in to another Eigent
service. `EIGENT_SERVER_URL` (its API) and `EIGENT_SITE_URL` (its sign-in
website) set the same addresses.

- Addresses must start with `https://`. Plain `http://` is accepted only for
  this computer (`localhost`, `127.0.0.1` or `[::1]`).
- A server or sign-in page other than the default is shown on screen, and
  `eigent login` asks you to confirm it before anything is sent. With no
  terminal to ask in, pass the server with `--server`. An environment variable
  alone is refused.

## Which model Tasks use

Tasks you start with `eigent run` or `eigent send` need a model, with or
without the app open. Use your Eigent account, or your own model key.

### Your Eigent account

After `eigent login`, a new Session runs on your account's cloud models and
uses its credits, like Tasks in the app. Eigent tells your account when each
Task starts and stops, and the credits it used are taken within a few minutes
after it stops. That report holds the Session's ID and the model, never your
request or the Task's files. Your account's usage page lists these charges as
"Command line".

```bash
eigent models                                      # Models you can use
eigent run "..." --space DIR --model gpt-6.2-sol   # Pick one by its ID
```

- Without `--model`, a new Session uses your account's default model. A
  Session keeps the model it started on. If that model is retired, the Session
  moves to the model that replaced it.
- Eigent asks the Eigent server for your model list and a model key each time
  a Task starts. The key is kept in memory for that Task and is never saved or
  shown.
- Before every Task, Eigent checks the server address saved with your sign-in
  against the same rule as `eigent login`: `https://`, or this computer. The
  address the server returns for the model service must pass the same rule. If
  either fails, the Task does not start and nothing is sent.
- Your sign-in is only ever sent to that server. If the server answers with a
  redirect, Eigent stops and does not follow it.
- When the sign-in has expired or you signed out, Tasks stop with a message
  that asks you to run `eigent login` again (exit code 7).
- The Tasks, their files and their history stay on this computer, as for any
  command-line Session.

### Your own model key

In `~/.eigent/.env` or your environment:

```bash
EIGENT_MODEL_PLATFORM=openai
EIGENT_MODEL_TYPE=gpt-5.2
EIGENT_MODEL_API_KEY=sk-...
# Only for compatible or local endpoints:
# EIGENT_MODEL_API_URL=http://localhost:11434/v1
```

Then `eigent brain stop` if a background Eigent is running, so the next
command starts one with these settings.

### When you have both

New Sessions use your account while this computer is signed in. To use your
own key anyway, set `EIGENT_MODEL_SOURCE=own`. Set it to `account` to always
use the account. A Session keeps what it started with: one started on your own
key stays on it after you sign in, and one started on your account needs the
sign-in for its later Tasks.

## With no app open

```bash
eigent run "Summarise the open TODOs" --space ~/work/repo
```

Run this after `eigent login`, or with your own model key set up (see
[Which model Tasks use](#which-model-tasks-use)). `run` starts Eigent in the
background if it is not running, starts a Task in a new Session in that
folder, prints its timeline and exits when it ends.

```bash
eigent run "and now fix them" --session SESSION_ID   # Continue the Session
eigent send SESSION_ID "one more thing"              # Queues if a Task is running
eigent run "..." --space DIR --detach                # Start and return
eigent resume TASK_ID                                # After an interruption
eigent brain stop                                    # Stop the background Eigent
```

- A new Session uses one agent. Pass `--mode workforce` for a team of agents.
- A background instance enables CLI access for its lifetime. Use
  `eigent brain stop` when finished.
- Command-line Sessions stay local and are absent from the Desktop Session
  list. Their Task events and artifacts are excluded from account sync.
  Running a Task can still send data to its configured model and tools.
- Queued Tasks pause while CLI dispatch is disabled or when the provider,
  model or endpoint changes. Run `eigent tasks --session SESSION_ID` to
  see the reason. Restore the original settings to continue or use
  `eigent stop TASK_ID --queued` to cancel. For older Tasks without saved
  model settings, resend the same message and attachments in the same
  Session with `--request-id TASK_ID` to confirm the current settings.
- In a Session that uses your account, queued Tasks pause while this computer
  is signed out, or signed in to another account or server. Sign in to the
  same account again to continue. A queued Task whose sign-in the server no
  longer accepts, or whose account is out of credits, is closed with that
  reason: sign in or add credits, then send it again.
- Only one Eigent can use `~/.eigent` at a time. If the app is running, `run`
  uses it (with CLI access on) instead of starting a second one. If the app
  is still starting, `run` waits for it.

### Scripts

```bash
eigent --json run "..." --space DIR > events.jsonl
echo "exit code: $?"
```

`--json` prints one JSON object per line: first the Task that was started,
then its events, unchanged.

| Exit code | Meaning                                        |
| --------- | ---------------------------------------------- |
| 0         | Task completed                                 |
| 1         | Task failed, or the command hit an error       |
| 2         | Wrong usage                                    |
| 3         | The Task is waiting for a person               |
| 4         | Task stopped                                   |
| 5         | Task reached its deadline                      |
| 6         | Task interrupted (resume with `eigent resume`) |
| 7         | Cannot reach or sign in to Eigent              |

When a Task needs input, `run` exits with code 3 in scripts. Review
`pending_interactions` in `eigent --json show TASK_ID` before responding.
Check the proposed action and target. Use the interaction ID and, for
approvals and denials, the action digest from the same request.

```bash
eigent --json show TASK_ID
eigent answer TASK_ID "use the docs folder" --interaction QUESTION_ID
eigent approve TASK_ID --interaction APPROVAL_ID --action-digest DIGEST
eigent follow TASK_ID
```

The terminal can approve one routine file write inside the workspace when
`cli_can_approve` is true. Other approvals and persistent grants require
Desktop review. For a CLI-only Session, deny the action or stop the Task
if that review is unavailable. A pending request never grants permission
by itself. A conflicting recorded decision exits with code 1. Inspect the
current Task before retrying.

When Eigent is busy, `answer`, `approve` and `deny` wait and check that your
decision was recorded. If Eigent never confirms it, they exit with code 7.
Run `eigent show TASK_ID`: a request still listed there was not decided.

## Files it keeps

| File                         | What                                            |
| ---------------------------- | ----------------------------------------------- |
| `~/.eigent/bin/eigent`       | The launcher                                    |
| `~/.eigent/.env`             | Settings: `EIGENT_CLI_ACCESS`, `EIGENT_MODEL_*` |
| `~/.eigent/cli/token`        | Fresh token for this instance of Eigent         |
| `~/.eigent/cli/account.json` | Your Eigent sign-in from `eigent login`         |
| `~/.eigent/cli/brain.json`   | Where the Eigent on this machine listens        |
| `~/.eigent/cli/brain.log`    | Log of a background Eigent                      |

`account.json` works like a password for your Eigent account until you run
`eigent logout` or it expires. On macOS and Linux only your user can read it
(mode `0600`, in a folder with mode `0700`). Windows has no such file mode:
there the file is protected by the permissions of your user profile folder,
which normally allow your account, SYSTEM and Administrators. Like the rest of
`~/.eigent/cli`, it is on the protected list that agent tools refuse.

The account's model key is not in any of these files. It is fetched when each
Task starts and kept in memory only.

## When something goes wrong

| Message                                              | What to do                                                              |
| ---------------------------------------------------- | ----------------------------------------------------------------------- |
| "No running Eigent with CLI access was found"        | `eigent brain start`, or turn CLI access on in the app and restart it   |
| "No model is configured"                             | `eigent login`, or add the `EIGENT_MODEL_*` settings above and retry    |
| "Eigent is already running ... without CLI access"   | The app is open. Turn on Command line access in Settings and restart it |
| "This Session was not started from the command line" | Continue that Session in the app                                        |
| "You are not signed in"                              | `eigent login`                                                          |
| "Your Eigent sign-in is not valid any more"          | It expired or was signed out. `eigent login` again                      |
| "That sign-in code is not valid any more"            | `eigent login` again, and finish in the browser without a long pause    |
| "Refusing the server address ... it is not https://" | Use your Eigent server's `https://` address                             |
| "Your Eigent sign-in has expired or was signed out"  | `eigent login` again                                                    |
| "The saved Eigent sign-in cannot be used"            | Its server address is not `https://`. `eigent login` again              |
| "Your Eigent account is out of credits"              | Add credits or upgrade at eigent.ai/pricing                             |
| "Your Eigent account has no model ..."               | `eigent models` lists the IDs you can pass to `--model`                 |
| "This Session started on the model ..."              | That model is gone from your account. Start a new Session               |
| A Task shows as interrupted                          | Eigent stopped while it ran. `eigent resume TASK_ID`                    |
