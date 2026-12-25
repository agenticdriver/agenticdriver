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

## ACP adapter and the Antigravity entry (slice 08, first pass)

Built without an account; what still needs one is listed in the README.

- **Hand-rolled client** (the recommended delegated option), in the style of
  `codex-app-server.ts`, on `runProcess`. Ids are integers the client issues once, and
  each settles once. An unknown or repeated response id is `INVALID_CLI_OUTPUT`; the
  probe ignored it. A message is limited to 1 MB, open requests to 8, and lifetime
  output to the existing 2 MB `runProcess` cap. A normal probe turn was about 30 KB.
- **Pin: agy 1.6.1 replaces 1.5.1** for the ACP entry, the version probe 02 qualified.
  The old adapter still requires 1.5.1, so it refuses this host until the cutover
  deletes it. The pin is exact: 1.6.2 would need requalifying.
- **The registry is data; the policy is named.** An entry holds an id, an exact version,
  a launch (binary name or absolute path plus arguments), the profile flag, an optional
  profile variable (`GEMINI_HOME`, which probe 02 also set), the variables it passes
  through, fixed values, its permitted sign-in methods and a `policy` name. Code under
  that name owns the pre-execution gate (`acp-antigravity.ts`). The schema rejects
  ranges, credential-like pass-through names, and a credential variable that also passes
  through.
- **Restricted mode fails closed on every native step.** Each `session/request_permission`
  gets the single-use reject option, or `cancelled` when there is none (never an allow
  option, never a persistent reject), and then the run fails. A `tool_call` or
  `tool_call_update` fails the run, even a hook-denied one. So do `plan`, mode changes,
  non-text message content and unknown update kinds. `fs/*` and `terminal/*` are not
  advertised, and a request for either fails the run.
- **Antigravity's gate is probe 02's.** The owned `hooks.json` (the existing
  `antigravity-hook.ts`), strict `settings.json` and an empty MCP config are mounted
  read-only over empty mount points in the private profile. Only the audit log is
  writable. Each run starts with a blocked control turn, which must leave a
  `SessionStart` record for 1.6.1 and a `PreInvocation(block)` record, with no text and
  no reported turn usage. Then exactly one `PreInvocation(run)`, a `PostInvocation` and no
  `PreToolUse`. The model and `thought_level` must come back as `currentValue`, and `mode`
  must be `default`. Nothing falls back.
- **Slash commands.** ACP keeps advertising agy's built-ins. The application prompt is the
  same JSON envelope the old adapter sends, so it never starts with `/`; a seam test
  checks that. Whether a hook would stop a slash command is untested.
- **Sign-in methods.** Only `terminal-login` (`--login`) is permitted, as a
  `browser-code` method on `https://accounts.google.com`. `oauth-personal` through
  `authenticate` can open a browser on the host. None of agy's methods is typed
  `env_var` or names a variable, so no key is injected. The generic `agent` and `env_var`
  handlers exist for later entries. `SetupMethod.interaction` gained `"none"` for
  `agent` methods, where the agent finishes sign-in itself. The method kind is the entry
  id (`antigravity`). Whether the config kind stays `antigravity` or becomes `acp` is
  still the cutover's call.
- **"Consent before the URL" reading.** No protocol change: the handler never opens
  anything, and the process gets no display or browser variable, so it cannot open
  anything either. The URL reaches the user only as an origin-checked `browser-code`
  interaction, after they started the attempt. The code is awaited only after that
  interaction is published, and written once. The other reading, a separate consent
  action before the URL is even published, would change contract 3, and was not taken.
- **`runProcess` reads stderr lines** (`onStderrLine`), because nobody knows which
  stream `--login` prints its URL on.
- **Not live yet.** There is no `kind: "acp"`, no provider definition, no
  `provider-setup` registration and no export from `providers/index.ts`. A seam test
  checks this, so `antigravity.ts` stays the only Antigravity owner until the real gate
  passes.

## Antigravity account model (decided 2026-12-22: option 2)

Probe 02 showed that `--gemini-dir` does not isolate accounts. agy 1.6.1 loads its Google
sign-in from the shared OS keyring (Secret Service over `/run/user/UID/bus`), whatever
the profile. The adapter currently hides the bus. A run therefore authenticates only if
the profile itself holds a sign-in, and otherwise fails closed to `CLI_AUTH_REQUIRED`.
Choose one:

1. **Read-only Secret Service proxy (probe 02's route).** `xdg-dbus-proxy` forwards only
   Secret Service lookups and reads into the sandbox.
   - For: it worked in Phase B, needs no new sign-in, and leaves the keyring unchanged.
   - Against: every connection on the host uses whichever Google account the keyring
     holds, so there is one account per OS user. A token refresh cannot be written back:
     it was not exercised, and could fail once the token expires. It adds a
     `xdg-dbus-proxy` dependency, and the keyring must be unlocked.
2. **Fresh login per profile**, if `agy acp --login` with the keyring hidden stores its
   token in the profile (Phase A found agy looking up
   `<app-data-dir>/antigravity-oauth-token`).
   - For: real per-connection accounts, the same model as Codex and Claude, and no
     keyring access at all.
   - Against: it is unverified. If the token lands in the profile only with the
     undocumented `AGY_CLI_FORCE_FILE_TOKEN_STORAGE`, the scope firewall rules this out
     (undocumented internals). The first account check of the next pass answers this.
3. **One account per host (or per OS user).** Grant the real keyring bus to the sandbox
   and document that the host's single Antigravity sign-in serves every connection.
   - For: simplest, and matches how agy is designed today.
   - Against: there is no isolation between connections, and agy, not AgenticDriver,
     decides which account runs. A sign-in through AgenticDriver would replace the
     account every other agy use on the machine sees.

Recommended order: test option 2 first. If it holds without undocumented variables, take
it. Otherwise choose between 1 and 3.

## 2026-12-22: updates, accounts and modes

- **Checks instead of exact pins.** Pins kept restricted mode honest but broke within
  weeks. A version is now accepted because it passes the checks, not because it is listed.
- **Automatic updates on by default**, unlike T3 Code, at the user's request. The one-day
  wait and rollback limit the damage of a bad release.
- **Switching.** T3 Code has no automatic multi-account switcher "to avoid risking
  provider TOS bans". OpenAI's terms forbid circumventing rate limits; Antigravity's
  forbid using its tokens outside its runtime and pooling across users; Anthropic forbids
  intermediating Claude.ai credentials. No vendor text found forbids holding several
  accounts. A person choosing another of their own accounts is a smaller, unsettled risk,
  not a guarantee.
- **Outer sandbox.** Strands Box does not support ChatGPT sign-in. `sandbox-runtime`
  weakens its write rules when nested namespaces are allowed, which Codex needs. Plain
  bubblewrap already ships for Antigravity, and Codex 0.157.0's sandbox was shown to
  nest inside it (tested with `codex sandbox`, not `app-server`).

## Managed runtimes (slice 12)

Read and measured on 2026-12-22 from `openai/codex` tags `rust-v0.157.0` and
`rust-v0.179.0`, the vendors' release channels, and the released binaries with empty
homes and no account.

### Codex 0.157.0 → 0.179.0, for what our adapter relies on

| Area | Change | Effect here |
|---|---|---|
| Server requests | No new type. `currentTime/read` is gone; the result type of `item/tool/call` was renamed | The three relayed approval methods are unchanged. Everything else is still refused with `-32601` and ends the run |
| Approvals | Command approvals can carry the kind `HumanCommand`, only for clients that declare a capability we do not. A sandbox retry keeps the item id and has its own `approvalId` | The mapper already prefers `approvalId` |
| `thread/start` | Adds `useSearchMcp`, `daybreakProgramPropagationEnrolled` and `isolatedDynamicTools` | Not sent |
| `turn/start` | Adds `parentTurnId`, `rootTurnId` and a client-metadata patch. `environments: []` still "disables environment access for this turn" | Unchanged |
| Items and events | Timestamps, `moderation` on agent messages, `sandboxType` on commands, `environmentId` on MCP calls, `contentTokenCount` on completion | Additive; ignored |
| Settings | Every setting in our list is still accepted under `--strict-config`. `features.memory_tool` prints a deprecation notice | Unchanged |
| **Tool inventory** | **`environments: []` no longer removes `apply_patch`, and MCP resource tools are listed without any server** (`core/src/tools/spec_plan.rs`; the `has_environment()` guard is gone) | **The restricted inventory control failed.** See below |

**The failing control and the answer.** With our 0.157.0 settings, 0.179.0 advertises
`apply_patch` to every bundled model. A call has no environment to act on, but the
inventory was no longer the documented one. (0.157.0 had a smaller form of the same gap:
with an MCP server configured it listed MCP resource tools to gpt-6-astra.) Two settings, accepted by both versions,
restore it: `features.code_mode.excluded_tool_namespaces=["functions"]` removes all
native tools from the JavaScript cell, and `features.code_mode_only=true` removes
direct native tools. They apply to restricted runs only; workspace mode needs the
native tools.

The one visible change: models that used direct tools (gpt-5.5) had an empty inventory
on 0.157.0 and now have the empty JavaScript cell and its `wait`, the same documented
utilities `gpt-6-luna` always had. The cell has no file, network or process access and
no nested tool. `isolatedDynamicTools` would remove even that, but it forbids MCP and
injected history and needs replaced base instructions, so tool runs could not use it.

### What we install

- **Codex: the `codex-package` archive, not the bare binary.** The bare archive lacks
  `codex-code-mode-host`. Without it, models that only use the JavaScript cell have no
  working tools, including the owned application tool.
- **Claude: the manifest's signature is verified.** Anthropic publishes the release key
  (fingerprint `31DDDE24DDFAB679F42D7BD2BAA929FF1A7ECACE`). The public key is in the
  source, and the OpenPGP signature is checked with Node's crypto, so hosts need no
  `gpg`. A rotated key fails closed until an AgenticDriver release carries the new one.
- **Agent SDK 0.3.282 stays pinned.** It drives 2.1.355 with the same restricted
  controls: identical arguments, and an empty tool, command and memory inventory.
  Anthropic's manifest lists newer SDK releases as tested with 2.1.355 (0.3.321 to
  0.3.354), so our own check is the evidence, not the vendor's list.
- **Antigravity cannot use its managed copy yet.** The live adapter relies on 1.5.1's
  print mode and stays pinned to it. The managed copy waits for the slice 08 cutover.

### Checks without a prompt

- **Codex's inventory is read from its own rollout trace**, with the model address set
  to a closed local port. A local HTTP listener would be simpler to read, but it would
  be a stand-in model server. If a later version drops the trace, the check fails and
  the old version stays.
- **Every inventory check has a control pass** in which the forbidden tools must
  appear. A renamed field would otherwise look like an empty inventory.
- **The owned MCP tool is proven through Codex's own MCP inventory**
  (`mcpServerStatus/list`), because both versions list it only inside the JavaScript
  cell and never in the request.
- **One check owner for managed and machine-installed CLIs**, cached by file identity.

### Smaller choices

- `configure` was added to the spec's request actions, for the automatic-updates switch.
- Turning automatic updates off also turns repair off: both install without being asked.
- A rolled-back-from version is not reinstalled automatically. **Update now** clears that.
- Provider settings store the `active` path. Adapters resolve it once when a run starts,
  so an update cannot change the version under a run.
- `INVALID_CLI_OUTPUT` triggers repair; `CLI_POLICY_VIOLATION` does not. The second is
  usually a model or an account at work, not a version.

## Claude sign-in (slice 05)

Observed on 2026-12-22 with Claude Code 2.1.353, no account involved
([note](../../docs/validation/provider-harness-05-2026-12-22.md)).

- **The printed link, not the one given to `$BROWSER`.** The `$BROWSER` link returns to a
  port on the host, so a remote user's browser could never finish. The printed link shows
  a code instead. `BROWSER=true` makes sure nothing opens on the host.
- **One relay for terminal logins.** `terminal-login.ts` now serves both Claude and the
  ACP `terminal` methods. A refused code ends the attempt, because contract 3 delivers a
  code exactly once.
- **Three methods, one shown first.** Subscription sign-in and the existing sign-in are
  the visible choices. SSO, Anthropic Console, API key and host credential sit behind
  **More ways to connect**.
- **Remote relay is a compliance review point.** The user approved it for hosts they own.
  Anthropic's terms do not mention relaying a one-time code; recheck before a public
  release offers it.

## Several accounts and switching (slice 13)

- **A suggestion, computed per caller when the error is delivered.** Alternatives are not
  stored with the run's identity: a replayed run and a stored job event are filtered by
  the reader's current grants, so one caller never sees another's connections.
- **"Same provider" means the same `vendor`.** Unnamed OpenAI-compatible gateways share a
  vendor name but are unrelated, so they suggest nothing. Connections bound to the same
  `accountId` are left out, as are those that would refuse the same request.
- **API-key connections of the same vendor are listed** and marked as billed per use. They
  are the user's own and often the reason a second connection exists. The label keeps the
  billing change visible before the click.
- **Reset times only from structured vendor fields:** Claude's `rate_limit_event`, Codex's
  `account/rateLimits/updated`, and an HTTP `Retry-After`. Gemini CLI's was not verified,
  so it stays unknown. Codex's own `usageLimitExceeded` code is now recognised; it was
  reported as `CLI_FAILED`.
- **The application supplies usage.** The panel takes an optional callback and never calls
  Usagestat itself, because account bindings live on the application's trusted server.
  Without it, usage is unknown. The desktop does not supply one yet: it shows Usagestat
  separately and does not infer which quota belongs to which connection.
- **Antigravity: one login per profile** (option 2 under "Antigravity account model").
  `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` is undocumented, which that section argued against.
  The user's 2026-12-22 decision for separate accounts supersedes it. Sign-in fails if no
  account file appears in the profile. The registry may set a credential-like
  variable only to an on/off value, never to a secret.

## Sandboxed mode (slice 14)

Measured on 2026-12-22 on Prometheus with the existing ChatGPT sign-in, `gpt-6-luna` at
medium, and Codex 0.157.0 and 0.179.0
([note](../../docs/validation/provider-harness-14-2026-12-22.md)).

- **The proxy works, so the slice went ahead.** `codex app-server` completes real turns
  with no direct network, through an HTTP CONNECT proxy given as `HTTPS_PROXY`. The smallest
  list for a turn is **`chatgpt.com`**. `auth.openai.com` is added because Codex's source
  sends its token refresh there; it was reachable through the proxy, but no refresh
  happened. Codex also tried one `oaiusercontent.com` host once per process; it is refused
  without visible effect.
- **The forwarder is outside the agent's sandbox.** A first `bwrap` creates only the private
  network. In it a small Node program forwards a loopback port to the proxy's Unix socket
  and starts a second `bwrap`, the real sandbox, in the same network. Rejected: running the
  forwarder inside the sandbox. It needed Node and the proxy socket mounted there, and
  failed for a Node with libraries outside `/usr`.
- **An allowlist of mounts**, not the read-only host with holes that Antigravity uses. A
  socket or directory nobody thought of is then absent rather than exposed.
- **Codex's permission profile replaces its `workspace-write` policy.** A profile can deny
  reading a path. With the account profile denied, Codex keeps its sandbox for approved
  commands too (`sandbox_override_for_first_attempt` in 0.179.0,
  `sandbox_permissions_preserving_denied_reads` in 0.157.0). Real approved commands on both
  versions could not read the profile or open any socket, including the proxy's. This is
  stronger than the known limit the slice expected.
- **So an approval can no longer let a command out.** Relaying is kept: the person still
  sees and can refuse what the agent asks for, and slices 07 and 09 may rely on it more.
- **`mode` with `workspace` as its folder.** The run field `workspace` stays only as the
  folder's id and is refused without `mode: "sandboxed"`.
- **The three `native_*` approval grants are the grant for the mode.** A fresh folder has no
  workspace grant to check, and these names already mean "may direct a native agent".
- **Files that do not fit are reported, not fatal.** Failing a finished run over a large
  file would waste the work.
- **1.4 MB of returned content**, so that the final event stays inside the 2 MB frame every
  client enforces.
- **Readiness is checked per run, not in `capabilities`.** The capability says the adapter
  supports the mode. The check builds the whole sandbox with a second one nested in it, as
  Codex will.

## Setup profiles (slice 16)

Probed without a prompt or an account on Claude Code 2.1.353 with Agent SDK 0.3.282, and on
Codex 0.157.0 and 0.179.0, then run on Prometheus
([note](../../docs/validation/provider-harness-16-2026-12-22.md)).

- **The skills are listed in the instructions, for both vendors.** Both have a loader that can
  be limited to one folder. Each would have weakened a control:
  - **Claude Code**: a local plugin plus `skills: ["<plugin>:<name>"]` shows exactly the chosen
    skill. It needs `--safe-mode` and `--disable-slash-commands` removed, which brings about 30
    built-in commands back, so the inventory check could no longer demand none. Native loading
    also honours a skill's `allowed-tools`, hooks and shell expansion.
  - **Codex**: `selectedCapabilityRoots` in `thread/start` is experimental, needs the skill
    listing on, and 0.179.0 leaves the descriptions out. A skill there may ask for an MCP
    server to be installed.
  - One mechanism means both vendors get the same words, and a skill is only text and files.
- **Codex's own skills were never off.** `features.skip_host_skill_discovery` is ignored by the
  app-server, which registers its host provider regardless. The account's, the folder's and
  the bundled skills were listed in every mode, and a `$name` in the prompt loaded one. Now
  the listing is off, and each skill `skills/list` finds is disabled by path for the thread.
  The version check plants one and must not see it.
- **A Codex account's global `AGENTS.md` is hidden by the sandbox**, as no setting turns it
  off. `thread/start` reports `instructionSources`; a sandboxed run stops unless it is empty.
  Rejected: doing the same for restricted and on-device runs, which have no mounts of ours.
- **A folder's name is the skill's name.** The front matter's `name` may differ and is not
  needed; two names for one skill would need a rule for which wins.
- **`yaml` is a new dependency** (ISC, none of its own). Descriptions in real skills use
  quotes, colons and folded blocks; a hand-written subset would misread some silently.
- **hashstack owns the folder format**; we take its format 1 as it is and check it as another
  tool's data. Its `skills` and `rules` lists are not read: the checked files already say it,
  and a second source could disagree.
- **Each file is hashed from the bytes that are then written to the copy**, so nothing can
  change between check and use.
- **A workspace may not contain a profile or lie in one.** The agent could otherwise rewrite
  the skills of every later run, with matching hashes.
- **The panel checks a profile as a run does**, by copying it. A cheaper check could call a
  profile ready that a run then refuses.
- Rejected: a profile for paired connections (they cannot name a workspace either), and
  profiles in restricted mode, where the agent could not open a skill.

## On-device mode (slice 15)

Codex 0.157.0 (`00c972e`) and 0.179.0 (`def35dc`), read in source and run on Prometheus on
2026-12-22 ([note](../../docs/validation/provider-harness-15-2026-12-22.md)).

- **`untrusted` asks before every command.** `render_decision_for_unmatched_command`
  returns `Prompt` for all of them; the old list of safe commands is gone. An edit always
  asks too (`assess_patch_safety`). Three ways around it were found and closed:
  - **Typing into a running command.** `write_stdin` asks only when the terminal's
    permissions differ from the current ones, and with full access they never do. One
    approved `bash` would then run anything. `features.unified_exec=false` does not help:
    Codex turns it back on unless an administrator's requirements pin it. With
    `features.unified_exec_tty=false` a command has no open input, and the handler refuses
    one that asks for it. The version check fails if the tools still mention a terminal.
  - **Rules files.** An `allow` rule skips the approval, and app-server cannot ignore rules.
    The run is refused if an active settings folder has any `*.rules`. Rejected: parsing
    them to tell an `allow` from a `forbidden`, which would make us own Codex's rule syntax.
  - **The working folder's own `.codex`.** With full access, `thread/start` trusts a project
    folder by itself, writes that to the account's `config.toml` and loads its `.codex`. The
    folder is passed as untrusted. Slice 14's sandboxed mode had the same side effect for a
    granted Git folder, so it gets the setting too.
- **The grant is looked up from the bearer, not from the principal.** The server keeps a map
  from the hash of each static token to `deviceAccess`. Whatever an authentication callback
  or a pairing record returns is never consulted, so neither can carry it by mistake.
- **`"ask"` or `"unattended"` on the token** rather than a second switch. Without
  `approvals` in the request an `ask` run is refused; nothing in a request can mean "do not
  ask". A request may ask where the token need not.
- **`workspace` is required**, although it confines nothing: an agent with full access should
  not start in a folder nobody chose.
- **Only a caller with the grant can decide** an approval of an on-device run.
- **An unasked action stops the run.** This is a tripwire for a future Codex version, not a
  control: the action has happened by then.

## Claude in sandboxed mode (slice 07)

Measured on 2026-12-22 on Prometheus with Claude Code 2.1.353 and 2.1.282
([note](../../docs/validation/provider-harness-07-2026-12-22.md)).

- **Claude Code's own sandbox keeps commands from the sign-in.** Without it, an approved
  command read a marker in the profile. A mount cannot help, because the process and its
  commands share what is mounted. Permission denies alone cannot either: they read the
  command's text, not what it does. The sandbox works unmodified inside ours, so its weaker
  nested setting is not used.
- **`--restricted` for the file tools**, which that sandbox does not cover. Rejected: deny
  rules for the profile, which `--restricted` made redundant and which need escaping for
  unusual paths; and leaving out the file tools, which would hide edits from the reviewer.
- **Background commands are off**, so that nothing can swap a link while a file tool checks
  it.
- **Commands ask, except those Claude Code considers read-only.** A forced `ask` rule for
  `Bash` would make an `ls` wait for a person although it is confined like everything else.
- **`CLAUDE_CONFIG_DIR` is always set inside.** Without it Claude Code also wants
  `~/.claude.json`, which would have to be mounted from the home folder.
- **socat is mounted from the host's `PATH`** and required by name in the error. Shipping one
  would make us a distributor of it.
- **No API-key connections**: the key would be in the commands' environment.
- **The sandbox demand is checked per version, only for sandboxed runs**, so that restricted
  mode's own check is unchanged. The control is negative: with the tools missing, Claude Code
  must refuse to start.
- **`canUseTool` is set only in sandboxed mode.** Slice 06's reason to avoid it holds for
  restricted mode, which still has no permission channel at all.

## One sandbox for every agent (slice 17)

Measured on 2026-12-22 on Prometheus
([note](../../docs/validation/provider-harness-17-2026-12-22.md)). This replaces slice 07's
use of Claude Code's own sandbox, its version check and `socat`.

- **Commands leave the agent's sandbox.** Rejected: only tested versions of each vendor's
  sandbox (work for every release, and nothing for an agent without one); our own command tool
  (agents behave worse without their own, and each needs its own wiring); a wrapper set as the
  agent's shell (when it was missing, Claude Code silently used the normal one).
- **The sign-in is covered, not removed or replaced.** Rejected: a fake sign-in with a proxy
  that puts in the real one, as Docker does, because the SDK would then handle subscription
  tokens; and passing the login in and deleting it, because the renewed one would be lost.
- **The cover shows a file time.** Claude Code reads its sign-in again when the time changes,
  and then finds the cover. After it has renewed the sign-in itself it still expects the old
  time; after another session has, the new one.
- **Claude Code gets "Continue." after its access ran out.** It reports that it is not logged in
  as soon as it finds the cover, before it contacts the sign-in service, so waiting for that
  connection does not work.
- **Codex is not continued.** It renews while it starts, and its access lasts for days. The
  failure is safe: covered, it does not contact the sign-in service.
- **A committed Go binary for the stand-in**, because it must start in an empty sandbox. CI
  rebuilds it and compares.
- **Shells in a vendor's package are covered wherever they are.** Codex 0.157.0 and 0.179.0
  keep them in different places.

## Runs that outlive the connection (slice 18)

- **Detached jobs, not a new kind of run.** They already outlive the client, keep an ordered
  event log and refuse to start work twice. Rejected: letting `/v1/runs` go on after a
  disconnect, because closing it is how every existing client cancels.
- **On-device runs too.** Leaving them out was the first plan, because nothing confines them.
  The user pointed out that T3 Code does the same, and an app only has this access if the host
  owner gave it (2026-12-24).
- **Allowed by default, with a limit of two hours.** At first the host owner had to name a limit
  to turn it on. The user asked why the host decides this and not the application (2026-12-25).
  The grants already decide who may run what, so the switch protected nothing more. The bound
  stays, because an unwatched agent needs one. Two hours is our number.
- **Waiting for an approval needs an expiry in jobs only.** In a foreground run the open
  connection bounds the wait.

## Work on a copy (slice 19)

- **A real copy, not an overlay.** The agent and its commands run in two sandboxes, and two
  overlay mounts may not share one upper folder. bubblewrap also gained overlays only recently.
- **The changes come back as files; the host applies nothing.** Applying on the host would need
  kept copies, a new route and a remote write into a host folder. An application on the same
  computer can write the files itself.
- **A flag on the request, not on the host's folder.** The agent is what is not trusted here,
  and the application chooses how to use it. It needs no grant because it allows less.
- **Everything is copied, ignored files too**, because builds and tests need them.

## Continue a conversation in the background (slice 20)

- **The returned files are put back, instead of keeping the folder.** The limits for returned
  files already bound them, and there is nothing to remove at shutdown. Rejected: keeping the
  folders, which sit in memory-backed `/tmp` for the whole retention time. Cost: files past the
  limits are lost, and the next agent is told so.
- **The conversation is not checked at submission.** A repeated submission must return its job.
- **Only `SESSION_*` refusals become `failed`.** Other errors after the start stay
  `interrupted`, as in slice 18.
- **No survival of a host restart.** It needed a stored conversation; see slice 21.

## Conversations that last (slice 21)

- **A stopped turn moves the revision on, and the next turn is allowed.** Rejected: allowing it
  on the old revision, because a client that repeats a lost request would then run it twice.
- **The history says that a turn was stopped**, in the place of its answer. It needs no new field
  in four clients, and the next agent sees it as well.
- **A second SQLite file with an exclusive lock**, not tables in the job file. Jobs have their
  own ownership, handoff and size rules, and a host can have conversations without jobs.
- **The host owner names the file.** Prompts and files do not land on disk unasked, as with jobs.
