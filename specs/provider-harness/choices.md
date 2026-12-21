# Provider harness choices

Decisions behind the [plan](README.md), with what was rejected and why. Gathered
2026-12-21.

## Why mirror T3 Code, and which parts

T3 Code (MIT, `github.com/pingdotgg/t3code`, read at upstream commit `e951d0e8`) lets
users run their own Codex, Claude, Antigravity and ACP-agent subscriptions. Its main
paths keep the vendor's own program in charge of sign-in and credentials, which is
what the vendors allow. Files studied: `apps/server/src/provider/{ClaudeAuth.ts,
ClaudeProvider.ts, Drivers/ClaudeHome.ts, CodexCliAuth.ts, CodexProvider.ts,
CodexHomeLayout.ts, AntigravityAuth.ts, antigravityAuthSupport.ts}`,
`apps/server/src/orchestration-v2/Adapters/`, `packages/{effect-acp, provider-acp,
provider-acp-registry, effect-codex-app-server}`.

**Copied:** vendor CLI/SDK run unmodified from the user's install; app identified the
documented way (Claude `CLAUDE_AGENT_SDK_CLIENT_APP`, Codex `clientInfo`; T3 Code's
`CLAUDE_CODE_ENTRYPOINT` is undocumented, per probe 01); login via the vendor's
own command (`claude auth login`, Codex `account/login/start`, `agy acp --login`, ACP
authenticate/terminal) with only the URL, device code or pasted code relayed; state
read only through vendor interfaces (`claude auth status --json`, SDK initialization
account, `account/read`); one config directory per account and `HOME` never changed;
sign-in always on the execution host; one-time codes never logged.

**Not copied, because T3 Code does not stay within vendor terms here** (verified in
source): `claudeResetCredits.ts` reads the Claude OAuth token from
`.credentials.json` and calls undocumented `/api/oauth/usage` and
`reset_rate_limits` with a `claude-cli` user agent (contradicting its own comment in
`ClaudeAuth.ts`); `usage/cliproxyApi.ts` spoofs `claude-code`, `Codex Desktop` and
`grok-cli` identities; "managed Codex" makes T3 the OAuth client, stores ChatGPT tokens
and transfers them between machines; `CODEX_INTERNAL_ORIGINATOR_OVERRIDE`; a fake
`SSH_CONNECTION` and copied token files for Antigravity; the experimental Claude SDK
usage call. Being a large project does not make these permitted.

## Vendor terms (as read 2026-12-21)

Anthropic's legal and compliance page (`code.claude.com/docs/en/legal-and-compliance`,
undated) allows running the unmodified Claude Code binary in products, including hosted
sandboxes, under the Commercial Terms, with "each end user [authenticating] with their
own … Claude subscription plan credentials", and does not prevent "an end user from
signing in to the unmodified Claude Code binary with their own Claude subscription".
It forbids offering Claude.ai login in a third-party app, routing requests through plan
credentials on users' behalf, collecting or intermediating Claude.ai credentials or
session tokens, and paying for or reselling users' usage. It says developers building
on the Agent SDK "should" use API keys. The support article
(`support.claude.com/en/articles/15036540`, dated 2026-10-30) says the May 2026
Agent-SDK credit plan was paused on 2026-06-15 and that Agent SDK, `claude -p` and
third-party app usage still draw from subscription limits.

So the line is not *whose* subscription but *who touches the sign-in*: the vendor
binary signs in, AgenticDriver never sees a token. The user confirmed this was always
the plan. OpenAI explicitly supports embedding Codex. Gemini CLI rejected personal
Google sign-in in September validation.

**Known review point:** a sign-in action in AgenticDriver's panel, and relaying the
claude.ai one-time code from the panel into the binary's stdin (T3 Code does both), sit
close to "offering Claude.ai login". Recommended: the action lives only in the host
owner's management panel/desktop, never in a consumer app's UI; it runs the unmodified
`claude auth login`; the URL and page stay Anthropic's own; code relay only for hosts
the user owns. Revisit if Anthropic's terms change. Open for the user (README question 2).

## Harness depth: restricted default plus opt-in workspace

Asked: keep restricted only, add opt-in workspace, or run full agents like T3. User
chose both. Restricted stays the default because the apps (brand brainstorming,
literature review, email) need only their own typed tools and it is already qualified.
Workspace mode gives apps T3-style agents when they want them.

Containment: chosen = each agent's own sandbox and permission system, every native
request relayed as an SDK approval. Rejected = also requiring an OS sandbox
(bubblewrap): stronger but Linux-first and more to qualify. Consequence: docs must say
it is not an OS boundary; untrusted work needs separate OS users or containers.

## Claude runner: Agent SDK replaces `claude -p`

Chosen for zero-prompt account/plan metadata, per-tool `canUseTool` callbacks
(workspace mode needs them) and parity with T3 Code. Both runners draw on the
subscription the same way. Rejected: keeping `-p` and building approvals on
stream-json. Guarded by probe 01: if the SDK cannot enforce today's restricted controls
before dispatch, the cutover stops.

## ACP: one adapter, Antigravity moves onto it

Chosen over leaving Antigravity on its own adapter (two Gemini paths) or deferring ACP.
Risk recorded by all three drafts: denying `session/request_permission` does not stop
tools an agent runs without asking, so Antigravity's current pre-execution gate must be
reproduced over ACP (probe 02) before deletion. Entries without such a gate are
workspace-only.

## Gemini CLI kept

User chose to keep it (recommendation was to delete it). It remains restricted-only and
untouched; it becomes the sole occupant of `local-cli.ts` after the Claude cutover.

## No compatibility, no migrations

User chose hard cutovers. Each old owner is deleted in the slice whose gate proves its
replacement. Saved connections are re-created through the new sign-in.

## Slice ordering: probes first, but not blocking

Three independent drafts were synthesized (fewest-slices/Claude Fable 5.2,
risk-first/GPT-6.3 Astra, seam-quality/Gemini Neon). Astra front-loaded probes for the
Claude SDK and ACP enforcement; Fable started with the Codex permission relay because
Codex is signed in and pinned; Neon started with the setup contract. Synthesis: run the
two probes and the Codex relay in parallel, since the probes can only kill their own
branches. Rejected: a separate "env policy" module (Neon) — `cliEnvironment()` is
already the allowlist owner. Rejected: a final "wire everything into clients and panel"
slice (Neon S7) — each contract slice updates protocol, clients and panel itself so no
slice ships half a contract.

## Workspace mode limits in this ladder

Workspace mode and application tools are mutually exclusive per run, because the
application-tool bridge closes the native process for each proposal. Workspace runs are
not detached-job eligible and restart mid-run reports `uncertain`. These are named
later-slice candidates, not omissions.

## Usage monitoring

Out of scope: Usagestat owns it. Note for whoever ships Usagestat to other people's
machines: `crates/usagestat-plugins/src/claude_quota.rs` reads Claude's `accessToken`
the same way T3 Code does, which the same Anthropic rule covers.

## Remote reachability (HashConnect)

Separate track. On 2026-12-21 the requirements for using HashConnect as AgenticDriver's
remote route (replacing AD-015) were sent to the HashConnect thread and recorded there
as its slice 4c, after usagestat. Its pushback: HashConnect has no accounts yet, so
keeping a subscription to its owner's use is AgenticDriver's policy, and a multi-user
hosted backend keeps one HashConnect device folder per user.

## Codex 0.157.0 approval methods (slice 03)

Read from `openai/codex` at tag `rust-v0.157.0` (commit `00c972ed5d6f`), read-only.
`codex-rs/app-server-protocol/src/protocol/common.rs:1761-1832` declares eleven
server requests. Only three are approvals sent by the v2 `turn/start` path:

| Method                                  | Emitted at (`codex-rs/app-server/src/`) | Reply                                      |
| --------------------------------------- | --------------------------------------- | ------------------------------------------ |
| `item/commandExecution/requestApproval` | `bespoke_event_handling.rs:804`         | `{ decision: accept \| decline \| … }`     |
| `item/fileChange/requestApproval`       | `bespoke_event_handling.rs:653`         | `{ decision: accept \| decline \| … }`     |
| `item/permissions/requestApproval`      | `bespoke_event_handling.rs:958`         | `{ permissions: <granted profile>, scope }` |

The deprecated `execCommandApproval` and `applyPatchApproval` are still declared
(`common.rs:1819-1831`, "used for Turns started via the legacy APIs"), but no
non-test code in the tag sends them. The only construction is inside
`#[cfg(test)] mod tests` in `outgoing_message.rs:1472`. `codex-rs/exec` and
`codex-rs/tui` only consume them. So the adapter handles exactly the three v2
methods and refuses every other request, the legacy pair included.

What the source also settles:
- `item/permissions/requestApproval` is reachable only through the
  `request_permissions_tool` and `exec_permission_approvals` features, both
  `default_enabled: false` (`codex-rs/features/src/lib.rs:1200-1222`). The
  adapter maps it but pins both features off, so the real check cannot exercise
  it.
- File-change approval params carry no paths (`v2/item.rs:1627`). The paths are
  in the `fileChange` item sent by `item/started` before the orchestrator asks
  (`codex-rs/core/src/tools/handlers/apply_patch.rs:595`), keyed by the same call
  id. The adapter remembers them and declines an approval for an unknown id.
- Shell and `apply_patch` exist only when the turn has an environment
  (`codex-rs/core/src/tools/spec_plan.rs:1041`, `:1216`); `environments: []`
  removes them. Workspace mode therefore omits `environments` and enables
  `shell_tool`, while restricted mode keeps every current control.
- `thread/start.sandbox` is only the mode. Writable roots, network and the `/tmp`
  and `$TMPDIR` exclusions are on `turn/start.sandboxPolicy`
  (`v2/permissions.rs:557`), whose defaults leave both temp locations writable.
- `approvalsReviewer` can route requests to Codex's automatic reviewer
  (`v2/shared.rs`); workspace mode pins `"user"` so account config cannot bypass
  the relay.

Choices made on top of that:
- Replies are only `accept`, `decline` or (on cancellation) none. Session-wide
  approvals and exec-policy or network amendments are never sent, so one
  decision covers one action.
- A denied or expired native approval is a `decline` and the turn continues. It
  is not `APPROVAL_DENIED`: the native agent is still running and can finish
  without the action. Cancellation ends the run.
- File-change approvals show paths and kinds, not diffs. A call over the
  128,000-byte approval bound is declined without relaying.
- The outcome is `uncertain` once the run is handed to the provider, because
  in-folder writes happen without asking. The driver cannot see when Codex's
  turn starts, so a provider that fails before starting over-reports.
- The workspace-id grant is matched by the workspace owner (`Workspaces.root`,
  fed the caller's grants through the trusted `RunOptions.workspaces`) before any
  operation is claimed. The reserved-name `approveTools` check sits with the
  existing `FORBIDDEN` checks in `server.ts`. Embedded callers are trusted, as
  for every other grant.
- Paired connection grants (`ConnectionGrantSchema`) cannot name a workspace in
  this slice; static tokens and application authentication can.
- Containment compares canonical paths case-sensitively. On a case-insensitive
  filesystem a differently cased path that resolves to the same directory is
  only accepted if `realpath` returns the canonical case.

## Claude Agent SDK packaging and pin (slice 06)

README open question 3 was delegated to the slice; the recommended option was taken.

- **Optional peer dependency, exactly `0.3.282`**, like `@huggingface/transformers`.
  The adapter resolves it at call time with `import.meta.resolve`, checks the
  installed `package.json` version and fails closed with `CLI_UPGRADE_REQUIRED`
  otherwise. It is not a dependency or devDependency: the Agent SDK's optional
  platform packages carry a bundled Claude Code binary (about 240 MB for Linux
  x64) that the adapter never runs, and its required peers (`@anthropic-ai/sdk`,
  `@modelcontextprotocol/sdk`) would ride along for every user, Claude or not.
  Types come from a narrow local interface of the 0.3.282 surface the adapter
  uses, checked against that release's `sdk.d.ts` once by hand. Rejected: an
  exact-pinned dependency (forces the bundle on everyone) and a devDependency
  (pulls the bundled binary into CI's `npm ci`).
- **Exact pin.** Probe 01 showed 0.3.353 changes argv and environment against the
  same 2.1.282 binary. 0.3.282 is the release paired with 2.1.282 and needs no
  delivery overrides. Moving it is a requalification.
- **Every mode now requires the exact 2.1.282 binary.** The old text mode accepted
  any version whose `--help` listed the restricted flags; that check was a
  `claude -p` flag check and was deleted with it. The SDK's argv is only qualified
  against 2.1.282.
- **No `accountStamp()` for Claude.** Slice 04's hook stamps Codex from
  `auth.json` metadata. The Claude equivalent would stat `.credentials.json`, and
  on macOS the credential lives in the keychain, so the stamp would not hold. The
  brief limits account reads to `claude auth status --json` and SDK
  initialization. Discovery's TTL and `--refresh` still apply.
- **Process group and interrupt.** The adapter supplies `spawnClaudeCodeProcess`
  with `detached: true`; proposal interrupts and cancellation kill the group at
  once (SIGTERM, SIGKILL after 1 s), skipping the SDK's stdin-EOF grace. Message
  parsing stops at the interrupt.
- **No `canUseTool`.** Setting it makes the SDK add `--permission-prompt-tool
  stdio`, which probe 01 did not qualify. Without it, `permissionMode: "dontAsk"`
  and `permissionPrompts: "none"` stay the qualified argv.
- **Desktop.** The desktop companion hosts providers in-process from
  `@agenticdriver/sdk` and does not install the peer, so a Claude connection there
  reports `CLI_UPGRADE_REQUIRED` until the peer is added to its package. Left
  for the user to decide (bundle size, the bundled-binary omission).
