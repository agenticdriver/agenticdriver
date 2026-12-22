# Native application tools

Development source supports opt-in application tools with **Codex CLI** on Linux
x64. An unreleased **Claude Code** Linux x64 implementation, driven through the
Claude Agent SDK, uses the same contract. Both accept the versions that pass the
[version checks](provider-runtimes.md#what-the-checks-prove). It
passed a real proposal run on a Claude Max subscription, approved and denied
([Agent SDK cutover check](validation/provider-harness-06-2026-12-21.md)). Its
API-key mode has not run on the Agent SDK yet; the replaced `claude -p` owner
passed one ([Claude readiness evidence](validation/claude-tools-2026-11-05.md)). The
registry's original SDK 0.1.0 predates this feature. Native tools remain disabled by default.

```ts
import { codex } from "@agenticdriver/sdk/providers";

const provider = codex({
  id: "my-codex",
  binary: "/opt/agenticdriver/codex/bin/codex",
  accountDirectory: "/private/selected-codex-account",
  applicationTools: "mcp",
  reasoningEffort: "medium",
});
```

The same `applicationTools: "mcp"` setting is accepted on a Codex or Claude Code provider in
host JSON or a revision-checked `configureProvider` request. It enables the
adapter's `tools` capability. Register and select tools through the existing
[application-tool contract](application-tools.md) and grant remote callers the
required tool and approval scopes. Changing a provider does not grant callers
new authority. Select the provider, account and model explicitly as usual.
Use a versioned executable path: automatically replacing a global CLI can make
the connection unavailable until that version passes native qualification.

The helper exposes only the requested tool definitions. Its MCP calls record
proposals and perform no application effects. The SDK matches each native call
to its helper confirmation, interrupts the native turn, collects reported usage,
and reaps native processes before returning the proposed batch. Unconfirmed,
duplicate or unexpected protocol records fail the batch. Loopback proposal
transport uses a private per-invocation credential; the manifest is mode 0600
inside a private temporary directory and is removed after use.

The normal SDK pipeline then checks usage/resource policies and the **whole
batch** of tool arguments before asking for approval or invoking any callback.
Remote execution tickets, idempotency and uncertain-effect handling retain their
existing behavior. Denial stops the SDK run rather than returning a tool denial
to a continuing native model loop. Missing native usage remains unknown and
stops execution when the host's resource policy requires known usage.

After an approved tool returns, the next model step uses a fresh ephemeral
native thread and the official `thread/inject_items` history interface, retaining
message roles, call IDs, tool names, arguments and completed tool results. This
is portable application history, not native
thread resumption. The native MCP timeout covers proposal transport only;
application work and human approval happen after that native process has closed.
There is no default application-tool, approval, run or inactivity deadline.

Claude Code implements the same opt-in with `claudeCode({ applicationTools: "mcp", ... })`,
through the [Claude Agent SDK runtime](providers.md#claude-agent-sdk-runtime).
Its text default retains native safe mode. Tool mode replaces that blanket flag
with restricted execution, empty filesystem setting sources, no built-in tools,
strict owned MCP, disabled slash commands/Chrome/permission prompts, and settings
disabling hooks, memory and fallback. The proposal helper is an external stdio
MCP server, never an in-process SDK server. Before the prompt is sent, the
Agent SDK's zero-prompt initialization must show the owned server `connected`
(after it leaves `pending`) and exactly the owned MCP tools; the first native
`system/init` must agree. The SDK rejects native tools and any tool result that
arrives before the proposal interrupt. After the interrupt it stops reading
native messages, so Claude Code's own error result for the closed helper
connection is never treated as an MCP answer.
Claude continuation uses an explicit JSON application transcript containing calls
and results, rather than Codex's native role-injection interface. Private native
session state is not replayed. Interrupted proposal-turn usage is reported only
when the native assistant event provides it; missing cost remains unknown.

Inherited MCP servers, hooks and local execution capabilities remain disabled
by the qualified adapter controls. Codex's internal sandboxed
JavaScript, clock and MCP metadata operations remain native utilities; they are
not SDK application callbacks. Global native instructions/skill descriptions can
still enter context, and these controls are not an OS isolation boundary. Keep
untrusted tenants in separate restricted host processes/containers. Native CLI
retries and provider-side limits retain the limitations in [provider setup](providers.md).

Native invocation cleanup on POSIX reaps the owned process group as soon as the
CLI parent exits, including children that still hold stdout/stderr open. Buffered
parent output is drained before the operation settles. Explicit cancellation
first sends `SIGTERM`, with a one-second `SIGKILL` cleanup grace for an unresponsive
group; this grace is not a run or inactivity deadline. A process that creates a
separate session/group can escape this mechanism. Windows process-tree cleanup
and isolation between mutually untrusted accounts remain under AD-012; use
separate restricted OS users/containers for that trust boundary.

The process-only [cleanup regressions](../tests/cli-process.test.ts) cover
normal/error parent exit with inherited pipes, explicit cancellation of a
SIGTERM-resistant group, output/parser failure and throwing exit callbacks.
They do not certify arbitrary native plugins or hostile-code containment.

The [current real-account report](validation/security-real-2026-09-29.md) records
actual proposals, approvals, application reads, denial, uncertainty and restart
recovery. The earlier [offline report](validation/codex-application-tools-2026-09-26.md)
is retained as historical protocol evidence. Capability availability does not qualify every model
or account, and no fallback is introduced.

## Workspace mode (Codex) — unreleased

Restricted mode stays the default. Workspace mode is a separate opt-in in which
the native agent uses its **own** file and shell tools inside one folder the host
has granted, and every permission request the agent raises reaches the
application as an ordinary [approval](approvals.md). It is development source
for **Codex CLI on Linux x64** only; the provider advertises
`capabilities.workspace`.

The host names folders; callers name only an id:

```json
{
  "workspaces": [{ "id": "brand-brief", "path": "/srv/brand/brief" }],
  "approvals": { "interactive": true },
  "tokens": [
    {
      "id": "brand-app",
      "subject": "brand-app",
      "providers": ["my-codex"],
      "workspaces": ["brand-brief"],
      "approveTools": [
        "native_command",
        "native_file_change",
        "native_permission"
      ],
      "tokenRef": { "file": "credentials/brand-app.token" }
    }
  ]
}
```

A run selects it with `workspace: "brand-brief"`. A remote caller never sends a
path. The host resolves the configured path with `realpath` when the run starts.
Workspace grants come from host configuration: a static token's `workspaces`, or
the `workspaces` of a principal returned by application authentication. A paired
connection's grant cannot name a workspace yet.

### What is checked before dispatch

A workspace run is rejected before the native agent starts unless all of these
hold:

- the provider advertises `workspace`;
- the run names a configured workspace id, and the caller's token grants it;
- the run has an interactive approval policy (`approvals`, so `stream()`), or the
  host has an `approve` callback;
- the caller's `approveTools` grant includes all three reserved names,
  `native_command`, `native_file_change` and `native_permission`;
- the run selects no `tools` or `applicationTools`. One run is either a workspace
  run or an application-tool run, never both;
- it is not a detached job.

The reserved `native_*` names belong to the SDK: neither a host tool nor an
application tool may use a name that starts with `native_`.

### How permission requests are relayed

Codex starts with its `workspace-write` sandbox. The folder is the working
directory and the only writable root. `/tmp`, `$TMPDIR` and network access are
excluded. Approval requests go to the user reviewer (`on-request`), never to
Codex's automatic reviewer.

Codex raises three approval requests, the same in 0.157.0 and 0.179.0. Each becomes one approval with a
reserved name:

| Codex request                           | Approval name        | Arguments shown to the reviewer                                |
| --------------------------------------- | -------------------- | -------------------------------------------------------------- |
| `item/commandExecution/requestApproval` | `native_command`     | `command`, `cwd`, optional `reason`, network host, extra paths |
| `item/fileChange/requestApproval`       | `native_file_change` | each changed `path` and its `kind`, optional `reason`          |
| `item/permissions/requestApproval`      | `native_permission`  | requested read/write paths, network, optional `reason`         |

Every other request Codex can send (questions, MCP elicitations, dynamic tools,
token refresh, attestation, clock reads) is refused, and the run fails.

The approval events are the existing `approval.requested` and
`approval.resolved`. They arrive while the native turn is still running, and
the decision is the usual `decideApproval` call with the same subject and grant
rules. The native activity itself is reported as `run.progress`.

| Decision                    | What Codex receives       | Run                                                  |
| --------------------------- | ------------------------- | ---------------------------------------------------- |
| `approve`                   | `accept` (this call only) | continues                                            |
| `deny`, or approval expiry  | `decline`                 | continues; the agent is told the action was declined |
| `cancel`, abort, disconnect | none; process ends        | `run.cancelled`                                      |

Approval never grants "for the session" or a standing rule; each request is
decided on its own.

Requests that name a location outside the folder are declined by the SDK
**without** asking the application: a file change with a path or grant root
outside it, a command whose working directory is outside it, or a permission
request for an outside path. Paths are compared after resolving symlinks and
`..`, and comparison is case-sensitive. A file-change request whose paths Codex
did not report first, or a request too large to show for review, is also
declined.

### Limits

- **In-folder actions run without asking.** Only what Codex asks about is
  relayed. Writes inside the folder, and commands Codex's sandbox already
  allows, run without an approval. Grant a folder only if anything in it may be
  changed.
- **This is not an OS boundary.** Containment is Codex's own sandbox plus the
  relay. The sandbox lets commands _read_ outside the folder. An approved
  command escalation runs outside Codex's sandbox, and the SDK can check its
  working directory and requested paths but not what the shell text does. Keep
  untrusted work in separate OS users or containers.
- **No application tools in the same run.** The application-tool bridge closes
  the native process for each proposal, which workspace mode cannot do.
- **No detached jobs and no resume.** If a run fails or is cancelled after it
  was handed to the native agent, the error has `outcome: "uncertain"`:
  in-folder changes may already exist. This also covers a provider that failed
  before Codex started, which over-reports. If the host restarts mid-run, the
  stream is lost; a run with an `idempotencyKey` then replays as
  `OPERATION_UNCERTAIN`. Pending approvals are process-local and are never
  restored. Inspect the folder before starting a replacement run.

[`scripts/qualify-workspace-mode.mjs`](../scripts/qualify-workspace-mode.mjs)
runs the real check beside the host: a brand brief in the granted folder, a
shortlist written there, every approval denied, and nothing changed outside.
