# Channel protocol v1

A **channel** is anything a person uses to reach Eigent: the desktop app, the
`eigent` command line, a web page. A channel shows what happens and sends what
the person asks. The **Brain** (the `backend/` service) does the work and keeps
the state, so a Task keeps running when every channel is closed.

This page describes how a channel talks to a Brain. It describes the routes as
they work today. The `eigent` command line uses only what is on this page.

## Words

| On screen | In the API                | What it is                                 |
| --------- | ------------------------- | ------------------------------------------ |
| Space     | `space_id`                | A folder that Eigent works in              |
| Session   | Project, `project_id`     | One conversation in a Space                |
| Task      | Run, `run_id` (`task_id`) | One request and the work it leads to       |
| -         | Attempt, `attempt_id`     | One try at a Task. A resume adds a new one |

`task_id` and `run_id` are the same value on the routes below.

## Requests

A Brain listens on one address, for example `http://127.0.0.1:5001`. Requests
and answers are JSON over HTTP. The event stream is `text/event-stream`.

| Header                   | Value                                                                                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `X-Channel`              | Which channel is calling: `desktop`, `web`, `cli` and others. Default `desktop`                                                            |
| `X-Session-ID`           | An ID for this client's uploads. The Brain makes one when it is missing and returns it                                                     |
| `X-Eigent-Account-Token` | The sign-in of an Eigent account, only on a request that starts or resumes a Task; see [Whose model a Task uses](#whose-model-a-task-uses) |

`X-Session-ID` is not a Session. A Session is always named by `project_id`.

### Who may call

How a Brain was started decides which credential it accepts.

| Brain started by               | Credential                                                                                | From another computer |
| ------------------------------ | ----------------------------------------------------------------------------------------- | --------------------- |
| The desktop app                | The app's own window: `X-Eigent-Local-Capability`. The command line: `X-Eigent-CLI-Token` | No                    |
| `eigent brain start`           | `X-Eigent-CLI-Token`                                                                      | No                    |
| `python main.py`, no token set | None. The Task and Run routes below answer `503`                                          | No                    |
| `python main.py`, token set    | `X-Eigent-Brain-Token` on every request                                                   | Yes                   |

The token of the last row is `EIGENT_BRAIN_ACCESS_TOKEN`; see
[Network access](../backend/README.md#network-access). The CLI token is on only
when Command line access is on; see [the command line guide](cli.md). It opens
the routes marked **CLI** below and no others, and each belongs to one scope:
`read`, `dispatch`, `decide`, `cancel` or `shutdown`.

The command line uses the CLI token for the Brain on its own computer. For a
Brain it reaches by address (`eigent --url`), it sends `X-Eigent-Brain-Token`
and nothing else.

### Health

`GET /health` needs no credential.

```json
{
  "status": "ok",
  "service": "eigent",
  "version": "1.0.13",
  "protocol_version": 1,
  "account_server": "https://dev.eigent.ai",
  "capabilities": null
}
```

`version` is the version of the Brain, or `unknown` when it cannot tell.
`protocol_version` is the version of this page that it speaks; see
[Versions](#versions). `account_server` is the Eigent server whose accounts
this Brain can run Tasks on. It is `null` when the address it is set up with
cannot be used, and missing on a Brain that cannot run Tasks on an account.

`GET /health?detail=true` fills `capabilities` with what this Brain can do
(terminal, browser, file system, MCP). Unlike the plain check, it needs the
access token on a Brain that has one, and the CLI token does not open it.

## Start a Task

`POST /v1/tasks` (**CLI**, scope `dispatch`) starts a Task. The answer is `202`.

| Field             | Required          | Meaning                                                                                            |
| ----------------- | ----------------- | -------------------------------------------------------------------------------------------------- |
| `prompt`          | Yes               | What the person asks                                                                               |
| `project_id`      | To continue       | The Session to continue. Without it, a new Session is created                                      |
| `space_root_path` | For a new Session | The Space folder, as a path on the Brain's machine                                                 |
| `session_mode`    | For a new Session | `single-agent` or `workforce`                                                                      |
| `request_id`      | No                | Becomes the Task ID. Sending the same request again returns the same Task                          |
| `attachments`     | No                | Up to 32 file paths on the Brain's machine                                                         |
| `model_source`    | No                | For a new Session: `own` (default) or `account`                                                    |
| `model_type`      | No                | A model name on the provider the Brain is set up with, or for `account` a model ID of that account |
| `language`        | No                | Language for a new Session. Default `en`                                                           |
| `timezone`        | No                | Time zone for a new Session                                                                        |

```json
{
  "task_id": "4f1c...",
  "run_id": "4f1c...",
  "project_id": "cli-9a2e...",
  "space_id": "...",
  "session_mode": "single-agent",
  "model_source": "own",
  "status": "started",
  "events": "/runs/4f1c.../stream"
}
```

`status` is `started`, or `queued` when another Task is running in the
Session. A queued Task starts when the running one ends.

A `request_id` may hold letters, digits, `.`, `_` and `-`. A repeat with the
same `request_id` and the same content returns the first Task, also while that
Task is still being prepared. A repeat with different content is refused with
`request_id_reused`.

Only a Session that was started on this route can be continued on it. Others
are refused with `session_not_started_here`.

| Route                              | CLI scope  | What it does                                                    |
| ---------------------------------- | ---------- | --------------------------------------------------------------- |
| `GET /v1/tasks?session=PROJECT_ID` | `read`     | Tasks queued in a Session, oldest first                         |
| `GET /v1/tasks/{task_id}`          | `read`     | Status of a started or queued Task                              |
| `POST /v1/tasks/{task_id}/cancel`  | `cancel`   | Cancel a Task that is still queued                              |
| `POST /v1/tasks/{task_id}/resume`  | `dispatch` | Run an interrupted Task again. Optional body `{ "request_id" }` |

`GET /v1/tasks/{task_id}` answers with `task_id`, `run_id`, `project_id`,
`status`, `terminal_reason` and `queued`. A queued Task that cannot start has a
`paused_reason` that says what to change.

### Whose model a Task uses

A request never carries a model key. `model_source` says where a new Session
gets its model, and the Session keeps it.

- `own`: the Brain's own settings (`EIGENT_MODEL_PLATFORM`,
  `EIGENT_MODEL_TYPE`, `EIGENT_MODEL_API_KEY`).
- `account`: the models of an Eigent account. The channel sends that account's
  sign-in in `X-Eigent-Account-Token`, and the Brain uses it to get the model
  list and a model key, and to report the Task so the account is charged.

A channel that offers `account` follows these rules:

- Read `account_server` from `GET /health` first. Send the sign-in only when it
  came from that server, and only over `https` or to this computer. The Brain
  never takes the server's address from a request.
- Use `X-Eigent-Account-Token`, not `Authorization`. The desktop app uses
  `Authorization` to sign the Brain in for its own work with the server.
- Send the sign-in with every request that starts or resumes a Task in an
  `account` Session. When you do not know which kind a Session is, send the
  request without it. If the answer is `account_sign_in_required`, send the
  same request again, with the same `request_id` and the sign-in.
- The Brain keeps the sign-in in memory while a Task that came with it runs or
  waits in the queue, and never stores it. After a restart, or when the server
  no longer accepts the sign-in, a queued Task pauses. It continues when any
  request that starts or resumes a Task in that Session brings a valid sign-in.
  Sending the queued Task again, with the same `request_id`, does this too.
- A Session stays on the account it started on.

## Task status

`GET /runs/{run_id}` (**CLI**, scope `read`) returns the Task with its
attempts, approvals, questions and tool calls.

| `status`           | Meaning                                           | Final |
| ------------------ | ------------------------------------------------- | ----- |
| `pending`          | Accepted, not running yet                         | No    |
| `running`          | Working                                           | No    |
| `waiting_for_user` | Needs an answer or an approval                    | No    |
| `interrupted`      | The work stopped early. The Task can be run again | No    |
| `completed`        | Finished                                          | Yes   |
| `failed`           | Ended with an error                               | Yes   |
| `cancelled`        | Stopped by a person                               | Yes   |
| `timed_out`        | Reached its deadline                              | Yes   |

`terminal_reason` and `terminal_detail` say why a Task ended.

| Route                                      | CLI scope | What it does                                                           |
| ------------------------------------------ | --------- | ---------------------------------------------------------------------- |
| `GET /runs?project_id=ID&status=S&limit=N` | `read`    | Tasks of a Session, last changed first. `status` may repeat. Up to 100 |
| `GET /runs/attention`                      | `read`    | Sessions with a Task that is `running` or `waiting`                    |

## Events

Everything a Task does is written as an event before any channel sees it.
Events of one Task are numbered 1, 2, 3 and so on in `sequence`, with no gaps.

```json
{
  "schema_version": 1,
  "event_id": "...",
  "project_id": "cli-9a2e...",
  "run_id": "4f1c...",
  "sequence": 12,
  "run_sequence": 12,
  "run_version": 7,
  "event_type": "tool.completed",
  "legacy_step": null,
  "payload": {},
  "created_at": 1767000000.0,
  "occurred_at": 1767000000.0,
  "origin": "local"
}
```

`run_sequence` repeats `sequence`, and `occurred_at` repeats `created_at`.
`legacy_step` names the matching step of the older `/chat` stream, when there
is one.

### Follow a Task

`GET /runs/{run_id}/stream?after_sequence=N` (**CLI**, scope `read`) sends the
stored events after `N` in order, and then each new event as it is written.

```text
id: 12
event: run_event
data: {"schema_version":1,"sequence":12,...}
```

Besides `run_event`, the stream sends these. They have no `id` and are not
stored.

| `event`            | Meaning                                                                          |
| ------------------ | -------------------------------------------------------------------------------- |
| `replay_caught_up` | Every stored event has been sent. What follows is new                            |
| `heartbeat`        | Sent every 15 seconds while nothing else is                                      |
| `runtime_detached` | The Task has not ended, but nothing in this Brain is running it. The stream ends |
| `runtime_error`    | The work stopped unexpectedly. The stream ends                                   |
| `replay_required`  | This client fell too far behind. The stream ends; connect again                  |

Each of them carries `run_id` and `after_sequence`, the last sequence sent.

The stream ends when the Task's work in this Brain ends. Closing the stream
does not stop the Task.

### Continue after a break

Keep the last `sequence` you saw and connect again with
`after_sequence=<that number>`. The `Last-Event-ID` header works too; the Brain
uses the larger of the two. Because events are stored first, nothing is lost
and nothing is sent twice.

`GET /runs/{run_id}/events?after_sequence=N&limit=M` (**CLI**, scope `read`)
reads the same events in pages. The answer has `events`, `next_sequence` and
`has_more`. `limit` is 500 by default and at most 5000.

### Event types

| `event_type`                                                           | Meaning                                     |
| ---------------------------------------------------------------------- | ------------------------------------------- |
| `user.message`                                                         | What the person asked, in `payload.content` |
| `assistant.final`                                                      | The final answer                            |
| `tool.prepared`, `tool.dispatched`, `tool.completed`, `tool.failed`    | One tool call, step by step                 |
| `tool.timed_out`, `tool.outcome_unknown`                               | A tool call whose result is missing         |
| `interaction.requested`, `interaction.resolved`                        | A question, asked and answered              |
| `approval.requested`, `approval.decided`                               | An approval, asked and decided              |
| `run.completed`, `run.failed`, `run.cancelled`, `run.deadline_reached` | The Task ended                              |
| `run.interrupted`, `runtime.interrupted`                               | The Task was interrupted                    |

Other types exist and more can be added. Many payloads carry `display_title`
and `display_summary`, which are ready to show. After an event that ends the
Task, read `GET /runs/{run_id}` for the final `status`.

## Questions and approvals

When a Task needs a person, its status becomes `waiting_for_user`.

`GET /runs/{run_id}/interactions?status=pending` (**CLI**, scope `read`) lists
what it waits for. `status=all` includes closed ones.

| Field              | Meaning                                                                     |
| ------------------ | --------------------------------------------------------------------------- |
| `interaction_id`   | ID of the request                                                           |
| `interaction_type` | `question`, `choice`, `approval`, or a type that only the app can answer    |
| `status`           | `requested` or `presented` while open. `resolved` means answered            |
| `version`          | Send it back as `expected_version`                                          |
| `request`          | What is asked. For an approval: the action and `allowed_scopes`             |
| `options`          | For a choice: `option_id`, `label`, `value`, `description`                  |
| `action_digest`    | For an approval: a digest of the exact action                               |
| `response`         | The recorded answer, once resolved                                          |
| `cli_can_approve`  | With the CLI token only: whether this approval can be given from a terminal |

`POST /runs/{run_id}/interactions/{interaction_id}/decisions` (**CLI**, scope
`decide`) answers one request.

```json
{
  "decision_request_id": "a-new-id-for-this-answer",
  "expected_version": 1,
  "decision": { "decision": "approved", "scope": "once" },
  "action_digest": "..."
}
```

| Request            | `decision`                                                                    |
| ------------------ | ----------------------------------------------------------------------------- |
| Question or choice | `{ "reply": "text" }` or `{ "option_id": "..." }`                             |
| Approval           | `{ "decision": "approved" or "rejected", "scope": "once", "run" or "space" }` |

- An approval needs the `action_digest` of the request it answers. If the
  action changed, the answer is refused.
- `scope` must be one of the request's `allowed_scopes`. `once` covers this
  action only. `run` and `space` also cover later matching actions in the Task
  or the Space.
- The answer returns the request with `response` set to what was recorded. If
  someone else answered first, their answer is returned and yours is not
  applied, so compare `response` with what you sent.
- With the CLI token, a decision always has scope `once`, an approval is
  accepted only for one routine file write inside the Space folder, and other
  request types need the app.

## Stop a Task

`POST /runs/{run_id}/cancel` (**CLI**, scope `cancel`) stops a Task that has
started. The body is `{ "request_id": "a-new-id", "reason": "explicit_cancel" }`
and the answer is the Task. A Task that is still queued is cancelled with
`POST /v1/tasks/{task_id}/cancel`.

`POST /v1/brain/shutdown` (**CLI**, scope `shutdown`) stops a Brain that was
started on its own. Tasks that are running become `interrupted`. The Brain
inside the desktop app answers `409` with `not_standalone`.

## Files

These routes do not accept the CLI token.

| Route                                | What it does                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------------ |
| `POST /files`                        | Upload one file (form field `file`). Needs `X-Session-ID`. Returns a `file_id` |
| `GET /files`                         | List the files of a Session. Each entry has a `url` for `/files/stream`        |
| `POST /files/access`                 | Get a grant for one Session's files. It lasts one hour                         |
| `GET /files/stream`                  | Read one file by `path`, relative to the Session's folder                      |
| `GET /files/preview/{access}/{path}` | Read one file with the grant in the path, so links inside an HTML page work    |
| `GET /files/changes`                 | Files that one Task created or changed                                         |

- An upload is at most 50 MB, and one `X-Session-ID` holds at most 20 uploads.
- `GET /files`, `POST /files/access`, `GET /files/stream` and
  `GET /files/changes` name the Session with `project_id` and `email`, and
  optionally `space_id` and `user_id`.
- `GET /files/stream` and `GET /files/preview` accept the grant in the URL
  (`access=...`) in place of a header, so a browser can show images, PDFs and
  pages.

## Errors

A refused request has an HTTP status of 400 or above and a JSON body with
`detail`.

```json
{ "detail": { "code": "model_not_configured", "message": "..." } }
```

`detail` is an object with a stable `code` and a `message` for people, or a
plain string. A body that fails validation has a list in `detail`. Read `code`
when it is there.

| Status              | Meaning                                                                       |
| ------------------- | ----------------------------------------------------------------------------- |
| `401`, `403`        | The credential is missing, wrong, or not allowed to do this                   |
| `404`               | No such Task, Session or request                                              |
| `409`               | The request does not fit the current state. Read the state again before retry |
| `422`               | The request is not valid                                                      |
| `502`, `503`, `504` | The Brain could not answer just now. The same request may work later          |

Codes for a refused credential:

| `code`                                                      | Status | Meaning                                                |
| ----------------------------------------------------------- | ------ | ------------------------------------------------------ |
| `brain_access_token_required`, `brain_access_token_invalid` | `401`  | The access token is missing or wrong                   |
| `brain_access_token_unconfigured`                           | `403`  | This Brain serves its own computer only                |
| `cli_token_required`, `cli_token_invalid`                   | `401`  | The CLI token is missing or wrong                      |
| `cli_access_disabled`                                       | `403`  | Command line access is off                             |
| `cli_scope_required`, `cli_operation_forbidden`             | `403`  | The CLI token may not do this                          |
| `local_control_loopback_required`                           | `403`  | This credential works on the Brain's own computer only |
| `local_control_capability_required`                         | `401`  | The request did not come from the app's own window     |
| `local_control_auth_unconfigured`                           | `503`  | This Brain has no token, so Task routes are off        |

Codes when starting a Task:

| `code`                                                                          | Status       | Meaning                                                           |
| ------------------------------------------------------------------------------- | ------------ | ----------------------------------------------------------------- |
| `prompt_required`, `space_folder_required`, `session_mode_required`             | `422`        | A required field is missing                                       |
| `space_folder_not_found`, `protected_space`, `protected_attachment`             | `422`        | A folder or file cannot be used                                   |
| `invalid_request_id`                                                            | `422`        | `request_id` has unsupported characters                           |
| `session_not_found`, `task_not_found`                                           | `404`        | No such Session or Task                                           |
| `session_not_started_here`                                                      | `409`        | The Session was not started on `/v1/tasks`                        |
| `session_mode_mismatch`, `session_model_mismatch`                               | `409`        | A Session keeps its mode, model and `model_source`                |
| `model_not_configured`                                                          | `409`        | The Brain has no model settings                                   |
| `request_id_reused`                                                             | `409`        | The `request_id` belongs to a different Task                      |
| `account_sign_in_required`, `account_sign_in_expired`                           | `409`        | The Session needs an account's sign-in, or the one sent has ended |
| `session_account_mismatch`                                                      | `409`        | The Session belongs to another account                            |
| `account_no_credits`, `account_trial_limit`                                     | `402`        | The account has no credits, or its trial is used up               |
| `cloud_model_not_found`                                                         | `422`        | The account has no such model                                     |
| `account_server_not_allowed`                                                    | `409`        | The Brain's Eigent server address cannot be used                  |
| `account_server_unreachable`, `cloud_models_unavailable`, `account_budget_sync` | `503`        | The Eigent server could not answer just now                       |
| `account_server_error`                                                          | `502`, `503` | The Eigent server refused the request or failed                   |
| `account_key_unavailable`, `account_model_address_not_allowed`                  | `502`        | The Eigent server returned no usable model key                    |
| `queued_task_paused`                                                            | `409`        | A queued Task cannot start until settings change                  |
| `project_run_active`                                                            | `409`        | Another Task in the Session must end first                        |
| `task_not_interrupted`, `task_already_started`                                  | `409`        | The Task is not in the state this route needs                     |

## Versions

This is protocol version 1.

- `GET /health` states it as `protocol_version`. A Brain that leaves the field
  out speaks version 1.
- Every event carries `schema_version: 1`.
- The Task routes carry the version in their path, `/v1/tasks`.

The number goes up only for a change that a client built for the version
before cannot use. Adding a route, a field or an event type does not change it.

A channel reads `GET /health` before it starts work and compares
`protocol_version` with the versions it knows. When they do not match, it says
which side to update and starts no Task. The command line checks before every
command except `eigent stop` and `eigent brain stop`, which must reach any
Brain. The desktop app checks before it starts a Task.

## Older routes

Two older ways to start a Task still work. New channels do not use them.

| Route            | How it differs                                                                                                                                           |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /chat`     | The caller sends the model, its key and the folder in the request, and events come back on that same request. The desktop app starts Tasks here          |
| `POST /messages` | Takes `content` and optional `project_id`, `task_id` and `attachments`, fills in the rest of a `/chat` request, and answers with the same kind of stream |

Routes that steer a Task started on `/chat` are older in the same way:
`/chat/{id}` and the routes under it (`human-reply`, `skip-task`, `add-task`,
`remove-task`, `status`), and `/task/{id}` and the routes under it.

A Task started on an older route is written to the same event log, so the
`/runs` routes on this page read and follow it too.
