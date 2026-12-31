# AutoVinted remote control V1 contract

This is a private, single-operator integration over the existing shared business
database. It does not introduce tenant isolation or extend any country/device
route. ChatGPT is a command and reporting surface; the desktop remains the
executor of the established business workflows.

## Boundaries

- Authenticated MCP tools expose only fixed business operations. An MCP token
  cannot use the desktop SQL transport or shared Xinlan credential endpoints.
- Remote-control metadata is in `online_auth_control_*`, accessible only to the
  restricted auth role. Business queries use parameterized, fixed projections.
- No raw account fields, passwords, code values, proxy strings, refresh URLs,
  email bodies, Recorder payloads, local file paths or free-form runtime errors
  are returned by these tools. Business status is an enumerated projection.
- The existing business library is shared between authorized operators. Control
  plans, batches, executor bindings and their controls are owner-scoped; this
  does not turn the underlying account library into a multi-tenant database.
- File import, manual status editing, standalone appeals/verification, resource
  deletion, device maintenance, raw screenshots/video, and forced termination
  are outside V1. Existing workflow branches continue in the original worker.

## Service interfaces

`createControlService({authPool,businessPool})` exports:

- `invoke(user, tool, args)` for MCP business tools. `user.user_id` is a UUID;
  `user.scopes` is an array. Query tools require `autovinted:read`; write tools
  require `autovinted:control`.
- `executor(user, action, body)` for the trusted desktop session API. The HTTP
  adapter must authenticate an existing desktop session and must not accept
  MCP credentials on executor endpoints.
- `ControlError` has `status` and stable `code` fields. Unexpected database or
  internal errors must be rendered as a generic failure by the HTTP adapter.

Executor actions are POST operations under
`/api/v1/control/executor/{action}`. Every action binds `deviceId` (stable install
UUID) and `instanceId` (current process UUID). Neither identifier is a password.
Actions are `register`, `heartbeat`, `status`, `claim`, `start`, `event`, `gate`
and internal process recovery `recover`.

### Registration and heartbeat

`register` and `heartbeat` accept:

```json
{
  "deviceId": "installation UUID",
  "instanceId": "process UUID",
  "name": "computer display name",
  "version": "0.1.19",
  "enabled": false,
  "capabilities": {
    "routes": {"bit": ["GB", "IT"], "ios": ["GB"]},
    "iosDevices": [],
    "services": {"worker": "ready", "recorder": "ready", "bitbrowser": "unknown", "online": "ready"},
    "networkCounts": {"GB": {"total": 2, "free": 1}}
  }
}
```

Only existing supported routes should be advertised. The server limits iOS to
GB and sanitizes device/health metadata. Heartbeat is 15 seconds; offline display
threshold is 60 seconds. A new process cannot replace a fresh instance. A stale
instance can be replaced only by the original bound user; it is then fenced.
Offline recovery, instance replacement and disabling remote execution pause
future dispatch. Resumption is an explicit batch operation.

### Claiming and authorizing execution

`claim` additionally accepts `capacity` (0–16), the current process's free slots.
It returns `{items:[...]}`. Each item has:

```json
{
  "itemId": "UUID",
  "batchId": "UUID",
  "country": "GB",
  "accountId": "decimal string",
  "route": "ios",
  "taskId": "UUID",
  "claimToken": "UUID",
  "state": "claimed",
  "phase": "dispatch",
  "code": null
}
```

The server enforces batch concurrency and serializes claims through its executor
and batch rows. A claim grants no right to perform a business action. A received
claim must be journaled on the desktop before requesting start authorization.

`start` additionally accepts `itemId` and `claimToken`. A first valid response
is `{authorized:true,taskId}`. The desktop must pass this stable task ID into
the existing registration-task creation and, for iOS, the corresponding iOS job.
No UUID may be regenerated on transport retry. Desktop eligibility, resource,
Recorder, ownership and supported-route rules are still authoritative.

Pause/cancel is serialized with start authorization. A paused claim is returned
to pending and `start` returns `{authorized:false,terminal:false}`; the desktop
may discard that received receipt. A cancelled or rejected item is terminal.
If authorization already happened, a repeated `start` returns
`{authorized:false,terminal:true,reason:"delivery_uncertain"}` without resetting
the item. A lost start response never permits an implicit business retry.

`status` returns claimed-only items for the exact current instance, including
claim tokens for recovery of a lost claim response, plus
`batches:[{id,country,route,status}]`. Started/interrupted work is never delivered
as a new claim. Replacing an instance resets only never-authorized claims,
pauses affected batches, and preserves started items as interrupted.

### Progress events

`event` additionally accepts `itemId`, `claimToken`, unique `eventId`, `phase`,
`state` and `code`. Repeating the identical event returns `{accepted:true}`;
reusing its ID for different contents is rejected.

- Phases: `dispatch`, `prepare`, `task-one`, `task-two`, `task-three`,
  `registration`, `email-verification`, `appeal`, `network-cleanup`, `finished`.
- Reported states: `running`, `finished`, `interrupted`, `rejected`,
  `waiting_resources`.
- Codes: `started`, `completed`, `failed`, `start_rejected`,
  `resource_unavailable`, `interrupted`, `delivery_uncertain`.

No free-form event details are accepted. A reported success alone cannot finish
an item: the cloud reads the matching persisted business task. A `rejected`
event may finish an item only when no business task exists and the executor has
proved the business start did not occur. Ambiguous exceptions are interrupted.
The desktop retains an outbox for events whose delivery is unconfirmed.
Before start authorization, a claimed item may report only `waiting_resources`
or a proven `rejected` result. Neither report authorizes a business action.

### Recovering a stopped executor process

After verifying that the previous process has exited and running existing
business recovery, the new process may send `recover` with `itemId`,
`previousInstanceId`, the original `claimToken`, and
`previousProcessStopped:true`. The original task and claim must match the same
bound user and device. The server finishes the item only from a definitive
persisted business result, or rejects it when the task never existed and the
authorized executor has proved the old process stopped. A still-running business
record stays interrupted and reserved. Recovery never submits business actions,
requeues an executed item or releases phone/network occupancy.

Never-authorized old claims are reset on instance replacement; a journal receipt
that remained in the received stage can be discarded after proving the old
process stopped. Authorizing/started receipts retain their original claim for
the explicit recovery operation.

### Local/remote dispatch exclusion

`gate` is used by both desktop and remote dispatch. It accepts `country`, `token`
and `action`:

- `acquire`: a local caller acquires the device/country gate. The same local
  token and instance are reentrant; another token or a remote batch is rejected.
- `release`: release only the matching local token and instance. No resource
  occupation is changed.
- `recover`: the new current instance passes the old local token and
  `previousProcessStopped:true` only after verifying the original process has
  exited and performing existing business recovery. The server additionally
  requires no running registration/iOS jobs on that device/country. Only a local
  gate owned by a different instance can be recovered.

`start_batch` reserves the same device/country gate as `kind=remote`. Remote
task execution uses the existing remote gate instead of acquiring a second
local one. A remote gate is removed only when there are no pending, claimed,
running or interrupted items in that batch. Neither heartbeat expiry nor local
gate recovery changes phone, network or window occupancy.

## MCP tool arguments

| Tool | Arguments |
|---|---|
| `list_executors` | none |
| `search_accounts` | optional `country`, `status`, `route`, `importId`, `query`, `limit` (1–100), `offset` |
| `get_overview` | optional `country`, `since`, `until` (ISO dates; task creation-time window) |
| `prepare_batch` | `country`, `accountIds` (1–100 decimal strings), `deviceId`, `route`, optional `concurrency` (1–16, default 1) |
| `start_batch` | `planId` |
| `list_batches` | optional `country`, `limit`, `offset` |
| `get_batch` | `batchId` |
| `get_task` | `itemId` |
| `pause_batch`, `resume_batch`, `cancel_pending_items` | `batchId` |

Plans fix accepted IDs and rejected reasons and expire in 10 minutes. Preparing
a plan does not reserve execution resources. Starting a plan while its executor
is disabled, offline or changed in capability is rejected. Each plan produces
at most one batch; repeated calls return that same batch. Eligibility is checked
again at creation, claim, authorization and by the existing desktop workflow.
The cloud classifier is advisory and must never substitute for desktop policy.

## Results and evidence

Task reads contain separate dispatch state, persisted business status, execution
state and cleanup state. Original registration task, iOS job and Recorder IDs
remain linked. A task can have ended while cleanup is still pending or failed.
`actual.executionOutcome` is allowlisted independently from task termination;
`actual.reasonCode` explains known quota, registration, verification, interruption
or blocked-flow results without transmitting raw error text. A finished failed
task is never reported as a successful execution merely because it terminated.
For cloud reads, terminal facts come from the exact task ID, account, country,
route and original executor; the current account alone cannot replace evidence
from an older attempt. Raw Recorder evidence remains local.

## Deployment materials and limits

Apply `016_remote_control.sql` using the migration owner after the existing
business migrations. It grants auth-role DML only on private control tables and
revokes business-role and public access. No private control table has a serial
sequence. Existing custom role names require equivalent explicit grants.

The parent HTTP/MCP integration supplies OAuth, HTTPS routing, request limits,
origin handling and safe error rendering. The desktop supplies local enablement,
process recovery, task-ID propagation and update-drain handling. These modules
do not install a daemon, publish a plugin, deploy services or start real business
tasks by themselves. No tests, build, lint, typecheck or runtime checks were run
while implementing this contract, in accordance with this repository's rules.
