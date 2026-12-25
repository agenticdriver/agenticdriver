# Explicit conversation sessions

Sessions let an application continue a conversation across runs without sending
its full history each time. Storage is opt-in and bounded, in the host's memory or also in a
[private file](#across-restarts). Each
session belongs to an authenticated subject, provider instance, account binding
and model. Ordinary runs remain stateless unless they select a session.

The host must choose an idle retention period and give the provider a stable,
opaque account ID using the existing usage identity configuration:

```ts
const driver = new AgenticDriver({
  providers: [provider],
  usage: { hostId: "personal-driver", accounts: { personal: "account-one" } },
  sessions: { retentionMs: 86_400_000 },
});
const host = await serve(driver, {
  tokens: [
    {
      token: appToken,
      subject: "application-user-42",
      providers: ["personal"],
      sessions: ["create", "read", "continue", "delete"],
    },
  ],
});
```

Use the configured provider instance's actual ID in `accounts`. Host JSON accepts
the same `sessions` policy; its provider's `accountId` supplies the account binding.
Update that binding whenever an instance switches accounts. The SDK does not
infer an account from a secret, model name or CLI login. An unbound instance can
still run stateless requests; session creation returns `SESSION_ACCOUNT_REQUIRED`.

## Continue and delete

```ts
const created = await client.createSession({
  provider: "personal",
  model: "YOUR_MODEL",
  mode: "history",
  instructions: "Help the user explore this topic",
});
const first = await client.run({
  provider: "personal",
  model: "YOUR_MODEL",
  input: "Propose three directions",
  session: { id: created.session.id, revision: created.session.revision },
});
const second = await client.run({
  provider: "personal",
  model: "YOUR_MODEL",
  input: "Develop the second direction",
  session: { id: first.session!.id, revision: first.session!.revision },
});
await client.deleteSession({ id: second.session!.id });
```

Copy only `id` and `revision` into a run's session handle. Successful results
return session metadata with the next revision. Only one turn may run in a
session at a time. A stale revision returns `SESSION_REVISION_CONFLICT`; an active
turn returns `SESSION_BUSY`. Neither starts another model call. Streaming runs,
interactive approvals and application-owned functions use the same contract, and so do
[detached jobs](jobs.md#continue-a-conversation).

`readSession({ id })` returns metadata, instructions and portable visible history.
It can reconcile a lost final response; it does not extend retention. Creation
may import a bounded `history` of `{ role: "user" | "assistant", content }`
messages. History and instructions belong to the session after creation, so a
run cannot override them. No endpoint accepts native state from a client.

| Binding                              | Create                      | Read/export                  | Delete                         |
| ------------------------------------ | --------------------------- | ---------------------------- | ------------------------------ |
| TypeScript client or embedded driver | `createSession(input)`      | `readSession({ id })`        | `deleteSession({ id })`        |
| Python sync / async                  | `create_session(input)`     | `read_session({"id": id})`   | `delete_session({"id": id})`   |
| Go                                   | `CreateSession(ctx, input)` | `ReadSession(ctx, identity)` | `DeleteSession(ctx, identity)` |
| Rust blocking / async                | `create_session(&input)`    | `read_session(&identity)`    | `delete_session(&identity)`    |
| HTTP POST                            | `/v1/sessions/create`       | `/v1/sessions/read`          | `/v1/sessions/delete`          |

Await Python/Rust async methods. In Go, use `SessionInfo.SessionHandle`; in Rust,
use `SessionInfo.handle` and `.identity()`. Embedded TypeScript methods accept a
trusted `SessionPrincipal` as their second argument, defaulting to subject `local`.
Remote clients cannot supply subject, account or permissions. Each operation has
its own token grant and also checks the provider grant. Deletion can cancel a
waiting run even when all concurrent run slots are occupied.

## Visible history and provider state

Choose a mode explicitly:

- `history` retains the submitted user text and final visible assistant text.
  It omits tool exchanges and private provider data from subsequent runs.
- `native` also retains the provider's JSON state and completed tool exchanges
  inside the host, preserving signed/encrypted blocks needed for continuation.
  The public history export still contains only visible user/assistant messages.

Discovery advertises `historyContinuation` and `nativeContinuation` separately.
The OpenAI Responses, Anthropic and Gemini API adapters implement native state
replay through their existing message contracts. Earlier simulated preservation
checks are historical evidence; those harnesses were removed. Live continuation
must be qualified against the selected account before use. Current
CLI adapters and OpenAI-compatible/xAI adapters advertise only history mode;
they do not silently resume a native CLI session or switch billing modes.
Unsupported modes return `UNSUPPORTED_CONTINUATION`.

A stored session cannot change provider, account or model. To switch explicitly,
read its visible history, select what the new model should receive, and create a
new session with that history. Opaque state is never portable. This may lose
provider-specific context and tool exchange detail; no automatic conversion or
fallback takes place.

Stored sessions currently accept text and application tools. Combining a session
with `attachments` or `retrieval` returns `SESSION_CONTEXT_UNSUPPORTED`, before
model execution. For grounded conversations, applications can continue using
the existing `history` field with freshly authorized context/retrieval on each
stateless run. This keeps canonical revisions and source permissions in the
application. A history export is conversation text, not source provenance.

## Files of sandboxed runs

A sandboxed run without a granted folder works in a private folder that is deleted afterwards.
In a conversation the next such run gets the files back in its own new folder, so "make it
blue" changes the logo that is there. The host keeps the regular files of the last such run's
folder in memory or [file](#across-restarts), at most 32 files and 1.4 MB as sent for each conversation, on
top of `maxRecordBytes`. `maxFileBytes` limits all conversations together, 250 MB by default;
past it, a conversation keeps no files and the next agent is told. It keeps no permissions, links, empty folders or `.git`. These limits
cover everything in the folder, not each turn's changes, and files are kept in the order of
their names. The next agent is told which files did not fit; `result.omittedArtifacts` does not
name a file that the turn left unchanged. Applications should save the files they want to keep. Deleting or losing the conversation removes them. A run with a
granted folder finds its files there and changes nothing about the kept ones. A run on a
[copy](native-tools.md#work-on-a-copy) starts from the real folder again, with only the
changes the application saved there.

## Retention, bounds and recovery

`retentionMs` is required when enabling storage. It counts idle time after
creation or the last finished/interrupted turn. Retention is suspended throughout
an active run, including approval and tool waits. It never creates a total run
deadline; `idleTimeoutMs` remains separately opt-in and progress-based. Idle
records expire automatically through unreferenced timers, with access-time
checks as well. Session timestamps use UTC with millisecond precision.

Defaults are 1,000 records, 100 visible messages and 1,000,000 bytes per record.
`maxEntries`, `maxMessages` and `maxRecordBytes` can tighten these limits. The
encoded history, provider messages and instructions count towards the byte
bound; native exchanges also have a 2,048-message limit. No truncation or
summarization happens implicitly. Full storage rejects new sessions; a context
limit rejects growth. Applications choose any smaller history explicitly.

Cancellation, disconnect, a time or account limit, or another failure after model work starts
marks a session `interrupted`. In `history` mode it can go on:

1. Until the agent's process has really ended, the session is `running` and a new turn gets
   `SESSION_BUSY`. This is usually a moment.
2. Its revision has moved on, so the old handle gives `SESSION_REVISION_CONFLICT`. Call
   `readSession` for the new one. The lost request is never run again by itself.
3. The history ends with that turn's text and, as its answer, "[This turn was stopped before it
   finished. Its answer is missing, and what it changed may be incomplete or gone.]". The next
   agent sees it too. Check the effects of tools and edits before you go on.

A `native` session stays closed after such a turn and refuses with `SESSION_INTERRUPTED`: the
provider's own state may end in an open tool call. Its last successful visible history remains
available for a replacement. If work never started, the session returns to what it was. SDK idempotency can replay an accepted outcome without
advancing the revision; replay still checks current session access and cannot
recreate deleted state.

Deletion removes the session and aborts its active turn. It cannot undo external
tool effects, copies already held by an application, or independently configured
operation logs/provider retention. Route related requests to the same host process.

## Across restarts

Without more, conversations live in the host's memory and a restart loses them. The host owner
can keep them in one private SQLite file (Node 22.13 or later):

```json
{
  "sessions": {
    "retentionMs": 1209600000,
    "path": "private/sessions.sqlite"
  }
}
```

- A turn is recorded before the provider starts and its result before it is reported. A turn that
  was running when the host ended is `interrupted`, as above.
- Retention goes on while the host is off. `retentionMs` is at most about 24 days.
- The file holds texts, instructions, returned files and a `native` session's provider state,
  unencrypted, readable only by the host's user. Deleting or expiring a conversation erases it.
- A sandboxed agent ends with its host. An on-device agent has no sandbox to end it, so after a
  host was killed, check that it is gone before you go on.
- One host at a time: a second one stops with `SESSION_STORE_BUSY`. `agenticdriver serve` and the
  desktop app open the file. In your own host, pass `configuredSessionStore(config, path)` as
  `sessionStore` and close it after the server; without it, sessions are unavailable. The hosts in
  `deploy/` do not open it yet.
- A [job](jobs.md) and its conversation are saved one after the other. If the host is killed
  between them, the job says `interrupted` while the conversation has the answer. That turn's
  returned files are then only in the conversation: the next run has them.
