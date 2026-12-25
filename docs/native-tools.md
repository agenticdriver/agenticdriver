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
not SDK application callbacks. The account's global `AGENTS.md` can still enter
Codex's context, and these controls are not an OS isolation boundary. Keep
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

## Sandboxed mode — unreleased

Restricted mode stays the default. In sandboxed mode the native agent uses its
**own** shell and file tools to make files, such as a logo as SVG and PNG, inside an
operating-system sandbox. The files come back with the result. It is development
source for **Codex CLI** with a ChatGPT sign-in and **Claude Code** with its own sign-in,
on Linux x64; the provider advertises `capabilities.sandboxed`.

```ts
for await (const event of client.stream({
  provider: "my-codex",
  model: "gpt-6-luna",
  mode: "sandboxed",
  input: "Read this brand brief and make a logo as logo.svg and logo.png: …",
  approvals: { mode: "interactive", idlePolicy: "pause" },
})) {
  // Decide each approval.requested; result.artifacts holds the files.
}
```

By default the run works in a fresh private folder, deleted when the run ends. In a
[conversation](sessions.md#files-of-sandboxed-runs) the next run gets its files back. To
work on existing files, the host names folders and callers name only an id
(`workspace: "brand-brief"`); a remote caller never sends a path:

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

A paired connection's grant cannot name a workspace, so it can only use the fresh
folder.

### Work on a copy

In a granted workspace the agent changes the real files. A tricked agent could leave
something there that runs later, when you open or build the project. With
`workspaceCopy: true` it works on a private copy, and **the folder itself is never changed**:

```ts
client.stream({
  provider: "my-codex",
  model: "gpt-6-luna",
  mode: "sandboxed",
  workspace: "website",
  workspaceCopy: true,
  input: "The library now also opens on Sunday 11:00-13:00. Update the site.",
  approvals: { mode: "interactive", idlePolicy: "pause" },
});
```

- **Your application decides what to keep.** New and changed files are in `result.artifacts`
  and deleted ones in `result.removedFiles`. Show them, then write or delete the chosen ones
  yourself. The folder may have changed since the run started, so compare before you overwrite.
- **The copy is deleted when the run ends.** A file past the
  [limits](#files-that-come-back) is then gone, and only named in `omittedArtifacts`. This mode
  suits edits, not a job that makes many files: always check `omittedArtifacts` before you
  rely on the result.
- **It copies everything**, `.git`, ignored files and secrets such as `.env` included, up to
  100,000 files and links and 1 GB; a larger folder is refused with `WORKSPACE_UNAVAILABLE`. A
  link is copied as a link, so one that leads outside the folder leads nowhere.
- The copy is in the host's temporary directory, which on many systems is memory, for as
  long as the run lasts or waits for an approval. Set `TMPDIR` for the host to use a disk. On the same Btrfs or XFS disk as the folder, a copy takes almost
  no space.
- A commit the agent makes in the copy is lost with it. `.git` is never returned.
- It needs no grant beyond the one for the workspace. A run that fails or is cancelled is not
  `uncertain`, because nothing outside the copy changed.
- On-device runs refuse it: nothing would keep the agent in the copy.

### What the host needs

- **[bubblewrap](https://github.com/containers/bubblewrap)** (`bwrap`), and permission
  for ordinary users to create nested user namespaces. Some distributions restrict
  this; Ubuntu does so through AppArmor.
- A Codex installed as the vendor's package: the
  [managed copy](provider-runtimes.md), or the npm package. Claude Code is a single file,
  so any installation of the native program works.

Every run checks this first. If the sandbox cannot be built, the run fails with
`SANDBOX_UNAVAILABLE` before the agent starts. It never runs with less confinement.

### What is checked before dispatch

A sandboxed run is rejected before the native agent starts unless all of these hold:

- the provider advertises `sandboxed`;
- the run has an interactive approval policy (`approvals`, so `stream()`), or the
  host has an `approve` callback;
- the caller's `approveTools` grant includes all three reserved names,
  `native_command`, `native_file_change` and `native_permission`. **This is what
  allows a remote caller to use the mode**;
- a named workspace is configured and granted to the caller, and its folder does not
  contain the host's home directory or the account profile;
- the run selects no `tools` or `applicationTools`;
- as a [detached job](jobs.md#sandboxed-and-on-device-jobs-unreleased), the host allows it.

The reserved `native_*` names belong to the SDK: neither a host tool nor an
application tool may use a name that starts with `native_`.

### What is confined

The agent and its commands run in **two separate sandboxes**, both the SDK's and the same
for every agent. The agent's own sandbox holds no shell and no other program from the host.
Where it looks for `bash`, `git` or `rg` it finds a small stand-in, which passes the command
to the SDK. The SDK runs it in a second sandbox and returns the output.

|                                            | The agent itself                | Its commands, approved or not |
| ------------------------------------------ | ------------------------------- | ----------------------------- |
| The run's folder                           | read, write                     | read, write                   |
| Private temporary directory                | read, write                     | read, write                   |
| The connection's sign-in                   | when it starts, and to renew it | not there                     |
| The rest of the account profile            | read, write                     | not there                     |
| Network                                    | its two hosts below             | **none**                      |
| Programs in `/usr`                         | not there                       | read                          |
| `/usr/share` and a few files in `/etc`     | read                            | read                          |
| Home directory, SSH keys, other profiles   | not there                       | not there                     |
| D-Bus, keyring, SSH and GPG agents, Docker | not there                       | not there                     |
| Host processes, and the agent's            | its own only                    | their own only                |

"Not there" means that the sandbox never mounts it. The host's network is not there
either: the process has a private network whose only way out is an HTTP CONNECT proxy
in the SDK. It accepts port 443 on exactly these hosts:

| Agent       | Host                  | Needed for                          |
| ----------- | --------------------- | ----------------------------------- |
| Codex       | `chatgpt.com`         | model requests on a ChatGPT sign-in |
| Codex       | `auth.openai.com`     | refreshing its own sign-in          |
| Claude Code | `api.anthropic.com`   | model requests and account details  |
| Claude Code | `platform.claude.com` | refreshing its own sign-in          |

A Codex profile signed in with an API key uses another host and does not work in this
mode, and a Claude connection with an explicit API key is not offered it.

**The sign-in is covered while the agent works.** The agent reads it when it starts. Before
it gets your text, the SDK covers the file inside the agent's sandbox, and the agent goes on
with what it has in memory. The SDK never opens the file.

- While the file is covered, the sign-in service cannot be reached. So a sign-in is never
  renewed without being saved, which would sign the account out.
- **Claude Code's access runs out every few hours.** When that happens during a run, its turn
  stops. The SDK uncovers the file and tells it to continue; it renews and saves its sign-in,
  and the file is covered again as soon as the model answers. No command can run in between.
- **Codex renews when it starts.** If its access of several days runs out during a run, the
  run fails with an error, the account is unharmed, and the next run renews it.

**What remains:**

- **The agent holds its access in memory.** Someone who takes over the agent's own program,
  not only its commands, could use that access at the agent's two hosts. The agents' file tools
  could not read it there ([check](validation/provider-harness-19-2026-12-25.md)).
- **The agents' own rules still apply** inside, as a second barrier. Codex gets a permission
  profile that denies its commands the account profile and the network, and the run stops if
  Codex does not report it as active. Claude Code's file tools run inside its own process;
  `--restricted` keeps them to the run's folder, links included.
- **Codex may change anything in the run's folder** without asking.
- Claude Code may leave an empty `.claude` folder in a granted workspace.
- **What the agent reads goes to the model provider**, as in every mode.
- A sandbox shares the host's kernel. It is not a virtual machine.
- The run's folder and the temporary directory have no disk quota.

### Skills and rules

A sandboxed run sees **no skill or rules file of the account, the folder or a plugin**. That
includes the global `AGENTS.md` of a Codex account, which restricted and on-device runs do
load: Codex has no setting against it, so the sandbox hides the file.

To give the agent skills and rules that you chose, the same for every account, name a
[setup profile](setup-profiles.md) in the request.

### Files that come back

After the agent has exited, every file it created or changed in the folder is added to
`result.artifacts`, next to a requested `outputArtifact`:

- `name` is the path inside the folder, with `/` separators. Check it before using it
  as a path on your side.
- `content` is the text, or base64 with `encoding: "base64"` for any other file.
  `sha256` is over the file's bytes. `mediaType` follows the file's extension.
- At most 32 files and 1.4 MB of encoded content (about 1 MB of images), less the length of the answer. Files that do
  not fit are left out and counted in `result.omittedArtifacts`, with up to 20 names. In
  a granted workspace they are still in the folder; in a fresh folder or a copy they are gone.
- When not everything fits, edited files are returned before new ones.
- Only regular files are returned. Symlinks are never followed, and `.git` is skipped.
- `result.removedFiles` counts the files that were in the workspace and no longer are, with up
  to 200 names. A renamed file is one removed and one new.

A run that fails or is cancelled returns no files.

### How permission requests are relayed

#### Codex

Approval requests go to the user reviewer (`on-request`), never to Codex's automatic
reviewer. Codex raises three, the same in 0.157.0 and 0.179.0. Each becomes one
approval with a reserved name:

| Codex request                           | Approval name        | Arguments shown to the reviewer                                |
| --------------------------------------- | -------------------- | -------------------------------------------------------------- |
| `item/commandExecution/requestApproval` | `native_command`     | `command`, `cwd`, optional `reason`, network host, extra paths |
| `item/fileChange/requestApproval`       | `native_file_change` | each changed `path` and its `kind`, optional `reason`          |
| `item/permissions/requestApproval`      | `native_permission`  | requested read/write paths, network, optional `reason`         |

Every other request Codex can send (questions, MCP elicitations, dynamic tools,
token refresh, attestation, clock reads) is refused, and the run fails. Work inside the
folder runs without asking.

#### Claude Code

Claude Code asks through the Agent SDK's permission callback. It has exactly four tools:

| Claude tool     | Asks first                                 | Approval name        | Arguments shown to the reviewer |
| --------------- | ------------------------------------------ | -------------------- | ------------------------------- |
| `Bash`          | yes, except for a simple read-only command | `native_command`     | `command`, optional `reason`    |
| `Edit`, `Write` | yes, every time                            | `native_file_change` | the `path` and its `kind`       |
| `Read`          | **no**; it cannot leave the folder         | —                    | —                               |

- **Claude Code decides what a simple read-only command is**, such as `ls`, `git status` or
  `cat` on a file in the folder. It runs in the same sandbox as an approved one.
- A command has no folder in its approval: Claude Code does not report it, and an earlier
  `cd` may have moved it inside the run's folder.
- `native_permission` is not used, but the grant is the same for every provider.
- A request for any other tool ends the run, and one for a path outside the folder is
  declined without asking. Web access, subagents, background commands, skills, memory,
  hooks and MCP servers are off.
- The command that runs is exactly the one that was approved.

#### For both

The approval events are the existing `approval.requested` and
`approval.resolved`. They arrive while the native turn is still running, and
the decision is the usual `decideApproval` call with the same subject and grant
rules. The native activity itself is reported as `run.progress`.

| Decision                    | What the agent receives  | Run                                                  |
| --------------------------- | ------------------------ | ---------------------------------------------------- |
| `approve`                   | a yes for this call only | continues                                            |
| `deny`, or approval expiry  | a no                     | continues; the agent is told the action was declined |
| `cancel`, abort, disconnect | none; process ends       | `run.cancelled`                                      |

Approval never grants "for the session" or a standing rule. **An approved command is
still confined** as in the table above: approving a download or a write to another
folder lets the agent try, and it fails.

Only what the agent asks about is relayed.

Requests that name a location outside the folder are declined by the SDK
**without** asking the application: a file change with a path or grant root
outside it, a command whose working directory is outside it, or a permission
request for an outside path. Paths are compared after resolving symlinks and
`..`, and comparison is case-sensitive. A file-change request whose paths Codex
did not report first, or a request too large to show for review, is also
declined.

### Limits

- **No application tools in the same run.** The application-tool bridge closes
  the native process for each proposal, which sandboxed mode cannot do.
- **No resume.** If a run in a granted workspace fails or is
  cancelled after it was handed to the native agent, the error has
  `outcome: "uncertain"`: changes in the folder may already exist. A run in a fresh
  folder or on a copy leaves nothing behind. If the host restarts mid-run, the stream is lost; a run
  with an `idempotencyKey` then replays as `OPERATION_UNCERTAIN`. Pending approvals are
  process-local and are never restored.

[`scripts/qualify-sandboxed-mode.mjs`](../scripts/qualify-sandboxed-mode.mjs) runs the
real check beside the host, and the
records of 2026-12-22 have the results for
[both agents in the separate sandboxes](validation/provider-harness-17-2026-12-22.md),
and before that [Codex](validation/provider-harness-14-2026-12-22.md) and
[Claude Code](validation/provider-harness-07-2026-12-22.md).

## On-device mode (Codex) — unreleased

In on-device mode the agent works on the **real machine**, with the permissions of the
user who runs the host, like a coding agent in a terminal. Nothing confines it. It is
development source for **Codex CLI on Linux x64**; the provider advertises
`capabilities.device`.

It is off until the host owner turns it on. **Three things are all required:**

1. `deviceMode: { "enabled": true }` in the host configuration;
2. `deviceAccess` on that one static token, together with a granted folder;
3. `mode: "device"` in the request.

```json
{
  "deviceMode": { "enabled": true },
  "workspaces": [{ "id": "website", "path": "/home/me/projects/website" }],
  "approvals": { "interactive": true },
  "tokens": [
    {
      "id": "my-editor",
      "subject": "my-editor",
      "providers": ["my-codex"],
      "workspaces": ["website"],
      "deviceAccess": "ask",
      "approveTools": [
        "native_command",
        "native_file_change",
        "native_permission"
      ],
      "tokenRef": { "file": "credentials/my-editor.token" }
    }
  ]
}
```

```ts
for await (const event of client.stream({
  provider: "my-codex",
  model: "gpt-6-luna",
  mode: "device",
  workspace: "website",
  input: "The contact form drops the phone number. Find out why and fix it.",
  approvals: { mode: "interactive", idlePolicy: "pause" },
})) {
  // Decide each approval.requested.
}
```

- **It is never a default and never a fallback.** A sandboxed run that cannot start fails.
- **A paired connection or an application's own authentication cannot receive it**, and
  cannot decide an approval of an on-device run either.
- **The folder is a starting point, not a boundary.** `workspace` is required.
- An embedded application passes `deviceMode` to `AgenticDriver` and `deviceAccess` in
  the trusted run options of each run.
- The [provider panel](provider-management.md) lists every such token to people who
  manage the host, as **Full access to this computer**.

### What asks first

With `deviceAccess: "ask"`, every command and every file change waits for a decision, with
the same three approval names as sandboxed mode. An approval covers that one action. **An
approved command can do anything the host's user can do**, on the network too, and so can
every program it starts. Read the command, not only its reason.

- Codex runs with `approvalPolicy: "untrusted"`. In 0.157.0 and 0.179.0 it then asks before
  **every** command, `ls` included, and before every edit. There is no built-in list of
  safe commands.
- **Codex does not ask before typing into a command that is still running**, so an approved
  `bash` would have been an open door. The adapter turns interactive terminals off: a
  command has no open input. What stays unasked is reading the output of a command the
  agent started, or interrupting it.
- **The one exception is Codex's own rules files** (`rules/*.rules`): a command they allow
  runs without asking. Codex adds one whenever someone picks "don't ask again" in its
  terminal. So the adapter:
  - keeps Codex from trusting the folder, so a `.codex` directory in it is not loaded (left
    alone, Codex would trust it and record that in the account's `config.toml`);
  - refuses the run with `CLI_POLICY_VIOLATION` when the connection's Codex profile or
    `/etc/codex` has a rules file. Move it away, or give the connection its own account.
- The run is stopped if Codex does not confirm these settings, or reports a command or edit
  it did not ask about. The second is an alarm, not a lock: that action has already run.
- A Codex version that offers the agent interactive terminals anyway fails the version check.
- A file change shows paths and kinds, not the content.

**Not asked, because the agent does not choose them:** Codex starting up, which reads its
own settings and the user's shell startup files, and its requests to the model.

`deviceAccess: "unattended"` lets that token run **without asking**. Only the host's
configuration can say so. No request field turns approvals off: with `"ask"`, a request
without `approvals` is refused. A request may be stricter: with `"unattended"` and
`approvals`, it asks. Each automatic approval goes to the host's `onApprovalAudit` sink as
`approval.automatic`.

### Afterwards

- Changed files are not returned; they are on the machine. An `outputArtifact` still works.
- **Nothing is undone.** A run that fails or is cancelled after it was handed to Codex has
  `outcome: "uncertain"`: look at what changed before running it again.
- Cancelling ends Codex and the commands it is running. A program that an approved command
  deliberately detached keeps running, as it would from a terminal.
- As in sandboxed mode: no application tools, no resume, and account tool
  servers, hooks and web search stay off.

[`scripts/qualify-device-mode.mjs`](../scripts/qualify-device-mode.mjs) runs the real
check, and the [2026-12-22 record](validation/provider-harness-15-2026-12-22.md) has the
results.
