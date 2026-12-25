# Detached jobs

Durable jobs are opt-in. They keep an accepted run alive when its submitting
client disconnects and let authorized clients inspect status, cancel it, or read
committed events after an ordered cursor. The ordinary `run`/`stream` APIs keep
their existing cancellation-on-disconnect behavior.

Applications still own review stages, inbox checkpoints, canonical documents,
tool transactions, proposal acceptance and reconciliation. A job is one bounded
SDK model/tool loop, not an application workflow engine. Usage goes through the
existing per-run Usagestat integration; polling and replay do not generate new
usage records or provider calls.

## Enable storage and permissions

The built-in store uses a dedicated SQLite database in a private, host-owned
directory and requires Node 22.13+. It commits before acknowledging submission
or advancing execution past an event. It does not install a database service.
The filesystem must preserve private ownership and permissions: a shared mount
that keeps reporting permissive modes after `chmod` cannot hold this store. Use
a private host data directory on a filesystem that enforces those permissions;
do not weaken storage checks to accommodate the mount.

```ts
import { AgenticDriver, SqliteJobStore } from "@agenticdriver/sdk";
import { serve } from "@agenticdriver/sdk/server";
import { openai } from "@agenticdriver/sdk/providers";

const store = await SqliteJobStore.open("/private/driver/jobs.sqlite", {
  retentionMs: 7 * 24 * 60 * 60 * 1000,
  maxJobs: 1000,
  maxJobsPerSubject: 100,
  maxBytes: 64_000_000,
  maxJobBytes: 8_000_000,
});
const driver = new AgenticDriver({
  providers: [
    openai({
      id: "research-api",
      apiKey: process.env.OPENAI_API_KEY!,
      models: [process.env.AGENTICDRIVER_MODEL!],
    }),
  ],
  usage: {
    hostId: "review-host",
    accounts: { "research-api": "research-account" },
  },
});
const host = await serve(driver, {
  port: 7433,
  tokens: [
    {
      token: process.env.DRIVER_TOKEN!,
      subject: "review-service",
      providers: ["research-api"],
      jobs: ["submit", "read", "cancel"],
    },
  ],
  jobs: { store, leaseMs: 30_000, pollIntervalMs: 250, maxWorkers: 32 },
});
// On shutdown: await host.close(); await store.close();
```

`retentionMs` is required. Database storage, job permissions and account bindings
are never silently enabled. Each provider used by a job needs a persistent
`usage.hostId` and an explicit `accountId`. TLS remains required outside loopback.
Token job grants are separate from provider/tool/corpus grants; all applicable
grants must allow the operation. Knowing a job UUID does not grant access.

The CLI host accepts the equivalent `jobs` configuration:

```json
{
  "jobs": {
    "path": "private/jobs.sqlite",
    "retentionMs": 604800000,
    "maxJobs": 1000,
    "maxJobsPerSubject": 100,
    "worker": { "leaseMs": 30000, "pollIntervalMs": 250, "maxWorkers": 32 }
  }
}
```

Add `jobs: ["submit", "read", "cancel"]` to the appropriate existing token
entries and `accountId` to the selected provider. Paths resolve relative to the
config file. `doctor` validates configuration without opening the database;
`serve` opens and closes the configured store. A store supplied directly to
`serve` stays caller-owned; a store factory is opened and closed by the host.

## Submit, inspect and reconnect

```ts
const job = await client.submitJob({
  key: "review-42-extraction-v3",
  request: {
    provider: "research-api",
    model: process.env.AGENTICDRIVER_MODEL!,
    input: "Summarize selected evidence",
  },
});
const status = await client.readJob({ id: job.id });
const page = await client.jobEvents({ id: job.id, after: 0, limit: 100 });
// Persist page.nextCursor alongside the application's accepted checkpoint.
// Reconnect with that cursor; keep polling while the job is queued/running.
// Cancellation is an explicit operation:
await client.cancelJob({ id: job.id });
```

| Binding             | Submit       | Inspect    | Cancel       | Event page   |
| ------------------- | ------------ | ---------- | ------------ | ------------ |
| TypeScript          | `submitJob`  | `readJob`  | `cancelJob`  | `jobEvents`  |
| Python sync/async   | `submit_job` | `read_job` | `cancel_job` | `job_events` |
| Go                  | `SubmitJob`  | `ReadJob`  | `CancelJob`  | `JobEvents`  |
| Rust blocking/async | `submit_job` | `read_job` | `cancel_job` | `job_events` |

All four endpoints use POST JSON: `/v1/jobs/submit`, `/read`, `/cancel`, `/events`.
The host advertises `durable-jobs` in authenticated protocol discovery. Submission
requires `{key, request}`; read/cancel use `{id}`; events use `{id, after, limit?}`.
The cursor starts at zero and refers to the last consumed event sequence.
Pages contain `{job, events, nextCursor, hasMore}`. `hasMore` means more events
are currently committed, not that execution has ended. Read `job.state` too.
An empty page at the current cursor is valid. A cursor ahead of the log fails.

Pages contain at most 100 events and approximately 1.5 MB of event JSON. Each event
is bounded to 1,500,000 UTF-8 JSON bytes, below the clients' 2 MB response limit.
Large outputs or a full log interrupt the job with an uncertainty barrier. Clients
validate contiguous sequences, run/job identities, metadata and terminal states.
Event pages are observations: they never automatically dispatch application tools.

Submission keys are scoped by authenticated subject. Reusing a key with the same
request returns its original job; a different request fails `IDEMPOTENCY_CONFLICT`.
If a submission response is lost, submit the same key and request to discover
the accepted job. Neither a client timeout nor an aborted submission response
proves the job was not accepted. Job keys and foreground `idempotencyKey` records
are separate namespaces; nested `request.idempotencyKey` is rejected.

## Sandboxed and on-device jobs — unreleased

A foreground run stops when its caller disconnects. Submit it as a job when it should go on:
the work continues, waits for approvals, and keeps its events and returned files for a caller
that comes back, on the same connection or a new one.

A host that has `jobs` accepts them. The application chooses, for each run, between a job and a
run that stops with its caller. The host owner sets how long such a job may work:

```json
{
  "jobs": {
    "path": "private/jobs.sqlite",
    "retentionMs": 604800000,
    "nativeRuns": { "maxActiveMs": 7200000 }
  }
}
```

`maxActiveMs` is how long such a run may work, at most seven days. Waiting for an approval does
not count. A run that reaches it is cancelled with `JOB_TIME_LIMIT`. Without `nativeRuns` the
limit is two hours. `"nativeRuns": false` refuses these jobs with `JOB_REQUEST_UNSUPPORTED`.

```ts
const job = await client.submitJob({
  key: "logo-fernhill-1",
  request: {
    provider: "my-codex",
    model: "gpt-6-luna",
    mode: "sandboxed",
    input: "Read this brand brief and make a logo as logo.svg: …",
    approvals: {
      mode: "interactive",
      idlePolicy: "pause",
      expiresAfterMs: 24 * 60 * 60 * 1000,
    },
  },
});
```

- **The grants are those of a foreground run**: `workspaces`, `profiles`, the three `native_*`
  names in `approveTools`, and `deviceAccess` for `mode: "device"`. They are checked again before
  the run starts and while it works, so withdrawing one ends it. Reading an on-device job needs
  `deviceAccess` too. Paired connections and application authentication never have it.
- **`approvals.expiresAfterMs` is required** with interactive approvals. A waiting run keeps one
  worker and one of its account's [places](scheduling.md). When the time is up the
  request is declined and the agent goes on without it.
- **An approval is open** while the job is `running` and no `approval.resolved` with its
  `approvalId` follows in the events. Send the decision with the exact call, as for a
  foreground run ([approvals](approvals.md)). `APPROVAL_NOT_FOUND` means that it is no longer
  open: read the events again, and never decide from an old page.
- **Files come back in the last event**, `run.completed`, within the
  [usual limits](native-tools.md#files-that-come-back). A private folder or [copy](native-tools.md#work-on-a-copy)
  is deleted when the run ends, so a file that did not fit is only named in `omittedArtifacts`.
- **A host restart ends the run** as `interrupted`, and an open approval with it. An on-device run
  may already have changed the computer; inspect it first.
- The whole event log of one job counts toward `maxJobBytes`. A run that fills it is interrupted.

## Recovery and effects

| State                              | Recovery behavior                                                                                                               |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `queued`                           | May start after current permissions, configuration, account binding and admission are checked.                                  |
| `running`                          | Its current worker owns execution. Cancellation requests abort it; effects already committed remain.                            |
| `completed`, `failed`, `cancelled` | Recorded outcome is replayable while retained; the job is never executed again.                                                 |
| `interrupted`                      | Execution ownership or event persistence ended after starting. Reconcile effects in the application; no automatic continuation. |

A `tool.called` event is committed before requesting the generator's next event,
which permits tool execution. It establishes an uncertainty boundary, not proof
that an effect happened. A committed `tool.completed` records the returned result.
The crash window between an external effect and saving its result cannot be made
atomic by this SDK. Tools must enforce their own idempotency/transaction semantics
and observe cancellation. JavaScript callbacks can continue if they ignore their
abort signal. This is not an exactly-once external-effect guarantee.

The default SQLite implementation has one renewable worker owner per database,
with atomic fencing across processes. A second live owner gets `JOB_WORKER_BUSY`.
After a crash it can acquire ownership when the lease expires. It marks previously
running jobs interrupted and leaves queued jobs available. The old owner cannot
renew or append results once fenced. Clean shutdown records the same interruption
barrier immediately. Use a local filesystem suitable for SQLite locking, not a
shared network filesystem or a replicated multi-host database file.

The HTTP host persists a digest identifying the submitting credential, never its
bearer value. Dispatch after restart requires that credential still be configured
with its original subject and sufficient grants. Credential rotation/revocation,
scope removal or a changed provider account fails queued work before inference;
it does not silently transfer work to another account. Any current token for the
same subject with sufficient read/cancel and resource grants can inspect/cancel
the old job. Host tool code must enforce current application authorization when
accessing canonical data.

The job contract supports stateless history, [conversations](#continue-a-conversation),
host-registered tools and host approval callbacks. It rejects interactive approval of host
tools and application executor tickets. Use foreground runs for those interactions and
keep durable application checkpoints outside the driver. Do not turn historical
invocation events into fresh tool calls.

### Continue a conversation

`request.session` takes the same `{ id, revision }` handle as a foreground run, and jobs and
foreground runs can take turns in one [conversation](sessions.md). The result in the job's
last event carries the next revision; `readSession` has it too.

- Submitting needs `continue` in the token's `sessions`, checked again before dispatch and
  while the job works. Reading or cancelling the job needs `continue` or `read`.
- The conversation is claimed when the job starts, not when it is submitted. If it is gone,
  has moved on or is busy, the job fails with that `SESSION_*` code before
  anything ran. The job is `failed`, not `interrupted`.
- Submit a follow-up after the run before it has finished; its revision does not exist earlier.
- The finished job stays readable when the conversation has been deleted.
- A cancelled, failed or timed-out turn leaves the conversation `interrupted` with a new revision:
  [read it, then go on](sessions.md#retention-bounds-and-recovery).
- Conversations survive a restart only when the host [keeps them in a file](sessions.md#across-restarts).
  Otherwise a queued job of one fails with `SESSION_NOT_FOUND`.

RAG and authorized references are accepted and resolved at execution time.
Evidence-bearing events are exposed only after successful completion provides
a full snapshot to reauthorize. Every subsequent event read rechecks source
access/revisions without regenerating or re-embedding. Running/interrupted
evidence jobs return `CONTEXT_REPLAY_UNAVAILABLE` from event reads; their status
and cancellation remain available. Inline context belongs to the submitting
application; the SDK has no external permission resolver for inline copies.

## Retention, leases and scheduling

No default job deadline or inactivity timeout exists. Sandboxed and on-device jobs have the
host owner's `maxActiveMs`. An explicit
`request.idleTimeoutMs` measures model/tool/context inactivity only after dispatch.
Queue waiting, polling and lease renewal do not reset it. `leaseMs` measures
worker ownership and crash detection, not run duration; normal renewal can
continue for an arbitrarily long job. Heartbeats never fabricate model progress.

`retentionMs` begins when the job becomes terminal. Maintenance on store operations
and worker heartbeats removes expired requests/events, including tool inputs,
outputs and generated text. Reads then return `JOB_EXPIRED`. A small tombstone
retains job ID, subject, key hash, request fingerprint, state and expiry to prevent
reusing an accepted key. Tombstones count toward `maxJobs` and per-subject capacity;
the store fails `JOB_STORE_FULL` rather than silently dropping accepted keys.
An operator can archive/replace a full store only after applications reconcile
its keys and accept that deduplication does not cross independent databases.
Retention is logical removal; operators own database backups and file lifecycle.

The worker shares the host's [scheduler and resource policies](scheduling.md)
with foreground runs. Dispatch rotates subjects and candidates, skips busy caps,
and leaves waiting jobs in durable storage. It does not consume a second
in-memory waiting queue. `maxWorkers` bounds concurrent dispatch attempts/runs;
host/subject/account caps may lower execution concurrency. This is a single-host
queue; installation-wide distributed scheduling is an external responsibility.

For embedding, `JobService.open(driver, {store, resolvePrincipal, ...worker})`
requires a resolver for current trusted permissions. `JobStore` is a public
interface for custom stores. Implementations must atomically claim accepted
keys, fence expired/released workers, persist before acknowledgement, retain
tombstones, and never return started work to the queue. Production qualification must exercise these boundaries against a selected real
provider and deployment. The old canned-response jobs example was removed.

## Conditional host handoff — unreleased

A stopped host can be extended without replacing its queue through an explicit
conditional acquisition. This source-only capability is not in published RC.3.
A separate quietness check followed by ordinary acquisition is insufficient:
accepted work or another worker may appear between those operations.

`SqliteJobStore.inspect(path)` observes an existing store in a consistent read
transaction without retention or lease recovery. Its digest compares the current
logical snapshot and file identity; it is not ownership or a historical change
counter. Missing or uninitialized databases are rejected without creating their
database file/schema. SQLite may create/update WAL coordination files, so this
is not filesystem-immutable access.

The installed host CLI uses the same contract:

```sh
agenticdriver inspect-jobs --config /private/host.json --json
agenticdriver serve --config /private/host.json --handoff-snapshot SNAPSHOT_FROM_INSPECTION
```

Inspection exits successfully when observation succeeds, including when `quiet`
is false; check its blockers rather than treating the exit code as permission to
adopt. The startup flag applies only to that invocation and never edits the saved
configuration. Missing storage is not initialized. The snapshot does not pin
provider configuration or exclude older processes; review those separately.

For a configured host, preserve the saved configuration and add the inspection
request only to its runtime options:

```ts
const observed = await SqliteJobStore.inspect(originalJobsPath);
const options = await configuredServer(savedConfig, savedConfigPath);
if (!options.jobs) throw new Error("The original host has no durable store");
options.jobs.handoff = { snapshot: observed.snapshot };
const host = await serve(driver, options);
```

The configured factory opens the existing database rather than creating a
replacement. Acquisition atomically compares the snapshot and checks quietness
before maintenance or migration. Changed state, any lease (including expired),
pending work or uncertain/unknown outcomes refuse without changing job/lease
rows. Refusal never falls back to ordinary acquisition. Inspect/reconcile again;
started work is never automatically retried.

Successful first adoption explicitly upgrades the SQLite layout to version 2,
retaining original records and accepted keys. It adds a persistent ownership
generation and a per-job eligibility bit which survives payload erasure. Normal
version-1 startup does not perform that upgrade. Erased version-1 outcome evidence
is unknown and blocks adoption; a terminal state alone does not certify safety.
Initial version-1 comparison cannot detect a lease-only cycle returning to the
same state. Adoption fences every cooperating legacy handle, while later
version-2 generations also invalidate those ownership cycles.

Older SDK binaries cannot open the new layout and cannot honor generation
fencing if already running. Stop/exclude incompatible processes before adoption.
The SDK does not provide exclusion against an administrator or arbitrary SQL
writer. Preserve deployment ownership separately from application permissions.

`JobService.open(..., { store, handoff: { snapshot }, resolvePrincipal })` owns the
fresh acquired handle and closes it after shutdown/drain, including on release
failure. The original caller-provided handle remains caller-owned and stale.
Direct users of `store.acquireQuiet(owner, leaseMs, snapshot)` must use and close
its returned handle. A released/lost version-2 handle cannot be rebound; open a
fresh handle for another worker. Custom stores may implement this optional
capability only with the same atomic refusal and all-writer fence guarantees.
Unsupported stores reject requested handoff before dispatch.

No HTTP operation, client protocol change, provider/account/model fallback or
authentication migration is introduced. Existing language clients keep using
the durable job protocol. Ordinary recovery remains a separately selected mode;
conditional handoff never performs it on a refused attempt.

The [source qualification](validation/durable-handoff-2026-10-27.md) records the
actual native run, account-bound metering, restart/replay proof and scope limits.
