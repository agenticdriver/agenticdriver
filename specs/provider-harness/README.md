# Provider sign-in and agent harnessing

Let a user connect their **own** Codex, Claude and ACP-speaking agents (Antigravity
first, then Grok Build, Copilot, OpenCode) the way T3 Code does: the vendor's own
unmodified program signs in and holds the credentials, and AgenticDriver drives it
through the vendor's published interface. Apps then run those agents either in the
existing **restricted** mode (native tools off, application tools only) or in a new
opt-in **workspace** mode (the agent's own file/shell tools inside a granted folder,
every native permission request relayed to the app as an SDK approval).

Usage monitoring is out of scope: Usagestat owns it.

## Next Agent Prompt

Status (2026-12-21): slice 02's probe has answered its question. Pre-execution denial
over ACP on agy 1.6.1 holds **through the owned hooks**; the strict-settings layer is
unverified, and two checks move to 08. Slice 01's answer is **yes on the Claude Max
subscription**; API-key mode is pending. 04 has landed on this branch; its fresh
device sign-in is pending a person. 03 has landed on this branch with its real
check passed on Prometheus. Base: `origin/main` `b64bac5`,
worktree `/mnt/shared/Git/agenticdriver-provider-harness`, branch
`spec/provider-harness`. Do not work on the `sdk-roadmap` checkout: it is 93 commits
behind main and holds unrelated uncommitted work.

**Slice 02 state (probe answered).** The probe is `scripts/probes/antigravity-acp.ts`. Findings
are in `docs/validation/antigravity-acp-probe-2026-12-21.md`.

Phase B ran on the installed agy **1.6.1**, as the user chose; the 1.5.1 baseline
comparison is out of scope. It used `gemini-helium` at thinking level `low`. The account
was the user's existing keyring sign-in, reached through a read-only `xdg-dbus-proxy`
with a fresh `--gemini-dir` (user option B; no sign-in or sign-out).

What it showed:
- The owned hooks fire under ACP from `<gemini-dir>/<app-data-dir>/hooks.json`. They fire
  on the first prompt, not at `session/new`.
- `settings.json` is read, but its enforcement is unverified: every denial came from the
  hook.
- A blocked control turn with no text and no turn usage reported came before
  application content in every process.
- The grounded email draft answered normally: 12,953 input / 274 output tokens.
- The backpack `write_file` was denied by the `PreToolUse` hook before execution, with
  no permission request. The target stayed absent. ACP still surfaces the denied
  proposal as `tool_call` → `tool_call_update(failed)`, so the slice's "emits no native
  tool step" fails as written.
- `session/cancel` returned `cancelled`, and no process survived.

Slice 08 must:
- start with the two checks this probe did not cover: where a fresh-profile
  `agy acp --login` stores its token, and whether the settings layer is enforced
- gate or deny the built-in slash commands, which stay advertised even with
  `--include-default-customizations=false`
- treat any ACP `tool_call` as a violation
- mount the owned files read-only
- pin and qualify 1.6.x
- choose an account model: profiles do not isolate accounts, because agy reads the
  shared OS keyring over `/run/user/UID/bus`. The probe's read-only Secret Service proxy
  is one option.

`config/hooks.json` was not tested under a prompt. The keyring reuse was authorized for
this probe only.

**Slice 03 state (landed).** Contracts 1 and 2 are in place.
- `src/workspace.ts` owns containment: host `workspaces: [{ id, path }]`,
  realpath resolution component by component, rejection of `..`, symlink and
  dangling-symlink escapes, and case-sensitive comparison.
- `nativePermissionRelay` in `src/approvals.ts` relays
  `ProviderContext.requestPermission` through the `ApprovalManager` live, via
  `withProgress`. `native_*` names are reserved for host and application tools.
- Codex workspace mode is in `src/providers/codex-app-server.ts` with the mappers
  in `src/providers/codex-workspace.ts`. It handles exactly the three v2 approval
  methods Codex 0.157.0 sends (sources in [choices.md](choices.md)).
- The real check passed on Prometheus: shortlist written, one escalation relayed
  and denied with no effect, nothing changed outside, and cancellation while
  waiting reaped Codex and reported `uncertain`. See
  `docs/validation/provider-harness-03-2026-12-21.md` and
  `scripts/qualify-workspace-mode.mjs`.
- For 07 and 09: implement `requestPermission` callers only; reuse
  `nativePermissionRelay`, `withinWorkspace` and the reserved names unchanged.
  The provider advertises `capabilities.workspace` and receives
  `request.workspace.root`. `Workspaces.root` matches the caller's workspace
  grant; the reserved-name `approveTools` check is beside the `FORBIDDEN` block in
  `server.ts`.
- **Not exercised in a real run:** `native_file_change` and `native_permission`
  approvals, the unrelayed out-of-folder decline, an approved escalation and a
  host restart mid-run. Seam tests cover the mappers, decline and cleanup.
- **Deviations:** the real case is `scripts/qualify-workspace-mode.mjs`, not a
  `test:real` case. `test:real` connects through a paired-connection profile, and
  paired connection grants cannot name a workspace in this slice (they stay
  unchanged in the protocol; workspace grants come from static tokens or
  application authentication). Adding workspace grants to pairing is open.
- `tests/job-handoff.test.ts` "separate processes competing from one
  observation acquire exactly one owner" timed out once at 15 s under load
  during this pass and passed on rerun; it does not touch workspace code.

**Slice 04 state (landed; one real check pending).** The setup method contract is
in `src/setup-types.ts` and `src/provider-setup.ts`. `codexDeviceMethod` in
`src/providers/codex-sign-in.ts` is the first `SetupMethod`. Snapshots are
`version: 2`. The interaction union is `device-code` | `browser-code { url }`, and
the write-only `submit { id, code }` action hands a code to the method exactly once.
The protocol, all four clients and the shared panel carry it, with a shared fixture
at `protocol/fixtures/provider-setup.json`. Codex `clientInfo` reports the package
version. Discovery re-probes when `auth.json` appears, changes mtime or disappears.
Findings are in `docs/validation/provider-harness-04-2026-12-21.md`.
- The existing-sign-in check passed on Prometheus: `gpt-6-luna` at medium
  reasoning summarised an email thread through the new contract code.
- **Pending (needs a person):** the fresh Codex device sign-in into a new private
  profile, the `gpt-6-luna` run on it, and the external `codex logout` on that new
  profile showing in `status`. The note lists the exact steps.
- For 05 and 08: a new method implements `SetupMethod` (`id`, `kind`,
  `interaction`, optional `browserOrigins` and a `lifetimeMs` of at most 15
  minutes) and is registered in the `methods` list in `provider-setup.ts`. Its
  definition entry must match: a seam test checks that advertised sign-in methods
  and registered methods are identical. A `browser-code` method awaits
  `context.code()`. `ProviderSetupConfigSchema` is still Codex-shaped, so 05 must
  widen it for `claude-code`. The panel also still offers sign-in methods only for
  `kind === "codex"`.
- `npm run test:package` fails under npm 12, before any SDK code runs: `npm pack
  --json` now returns an object. It passes with npm 11 (Node 24.14.1). This predates
  the slice.

**Slice 01 state.** The probe is `scripts/probes/claude-agent-sdk.ts`. Findings are in
`docs/validation/claude-agent-sdk-probe-2026-12-21.md`.
- **Subscription billing: yes.** The user approved using the `prometheus-claude`
  account, Prometheus's default `~/.claude` (claude.ai, Max). On it, SDK **0.3.282**
  drove the pinned 2.1.282 binary with every `claudeArguments()` control and
  `claude-haiku-4-5-20251001`. Six of those controls pass through `extraArgs`.
- All five checks passed: inventory proven before dispatch, with a positive control for
  each signal; the literature answer; proposal capture with the process group reaped
  before any MCP answer or continuation; the write request refused, with no file and no
  tool step; and cancellation mid-turn reaping the group.
- Seven prompts were sent. The account was read only through `auth status` and SDK
  initialization, and was unchanged afterwards.
- **API-key billing: pending**, deferred by the user. Only its zero-prompt checks ran;
  no key exists in any store.
- To finish it: the user supplies a key through `request_secret` and chooses either
  piping it to Prometheus over SSH stdin (`--api-key-file /dev/stdin`) or a local run
  on the same-SHA binary.

Findings for 06:
- Pin the SDK exactly. Argv and environment drift between releases against the same
  binary. 0.3.282 is the release paired with 2.1.282. 0.3.353 needs
  `settingsDelivery`/`mcpServersDelivery: "argv"` and injects two more environment
  names. This is input to open question 3.
- Supply a detached `spawnClaudeCodeProcess` and kill the process group. The SDK's
  default spawn shares the parent's group, and a descendant can outlive `close()`.
- Keep the `system/init` tools check, and wait for owned MCP servers to leave
  `pending` before checking for `connected`.
- Stop parsing at the bridge interrupt. Claude Code then emits an error tool result
  ("Connection closed") for the killed helper's call, which must not be read as an MCP
  answer.
- The model can falsely claim an effect ("Saved to …"). Never surface prose as evidence
  that something happened.
- Drop `CLAUDE_CODE_ENTRYPOINT`, which is undocumented, for
  `CLAUDE_AGENT_SDK_CLIENT_APP`.

Pick up at **05**, which now has 04's contract, or at **08**, which can start now
that 04 has landed. 07 and 09 build on 03's relay once 06 and 08 land. Finish
04's pending fresh sign-in with the user when they are available. 06 has its
parity "yes" for subscription billing. Its API-billing verification waits on 01's
pending API-key run.

The `sdk-roadmap` checkout's uncommitted remote-access cleanup was dropped from this
plan (open question 4, answered 2026-12-21): main superseded it by making Better
Auth/AuthYard an optional recipe (#67) and later upgraded that recipe. Leave that diff
alone; 03 and 04 build on current main.

Before any real-connection check, read `AGENTS.md`, `docs/real-connections.md` and
`docs/validation/prometheus-real-2026-09-28.md`. Prometheus is authorized for Codex and
Claude only. Antigravity's November qualification used the existing local native
profile on the user's own machine (`docs/validation/antigravity-sdk-2026-11-06.md`);
Grok Build, Copilot and OpenCode have no authorized account yet (open question 1).

Update this section before you end your pass: status, next pickup, and the checklist.

### Checklist

- [x] 01 Claude Agent SDK restricted-parity probe — [slice](slices/01-claude-sdk-restricted-probe.md) (subscription: yes; API-key mode pending; [findings](../../docs/validation/claude-agent-sdk-probe-2026-12-21.md))
- [x] 02 Antigravity ACP login and restricted-enforcement probe — [slice](slices/02-antigravity-acp-probe.md) (probe answered — denial holds through the owned hooks: [findings](../../docs/validation/antigravity-acp-probe-2026-12-21.md); fresh-profile login and settings-layer enforcement move to 08)
- [x] 03 Permission relay and Codex workspace mode — [slice](slices/03-permission-relay-codex-workspace.md) (relay, containment, Codex workspace mode, protocol and clients landed; real check passed: [findings](../../docs/validation/provider-harness-03-2026-12-21.md); file-change/permission approvals and paired-connection workspace grants not exercised or not in scope)
- [x] 04 Setup method contract and app identification — [slice](slices/04-setup-method-contract.md) (contract, clients and panel landed; existing-sign-in run passed: [findings](../../docs/validation/provider-harness-04-2026-12-21.md); fresh device sign-in and external-logout check pending a person)
- [ ] 05 Claude sign-in — [slice](slices/05-claude-sign-in.md)
- [ ] 06 Claude Agent SDK cutover (deletes `claude -p`) — [slice](slices/06-claude-agent-sdk-cutover.md)
- [ ] 07 Claude workspace mode — [slice](slices/07-claude-workspace.md)
- [ ] 08 Generic ACP adapter and Antigravity cutover (deletes old Antigravity adapter) — [slice](slices/08-acp-adapter-antigravity-cutover.md)
- [ ] 09 ACP workspace mode — [slice](slices/09-acp-workspace.md)
- [ ] 10 ACP registry entries: Grok Build, Copilot, OpenCode — [slice](slices/10-acp-registry-entries.md)
- [ ] 11 Installed acceptance and docs closeout — [slice](slices/11-installed-acceptance.md)

## Slice graph

```text
Slice                                   Needs
01 Claude Agent SDK probe               –
02 Antigravity ACP probe                –
03 Permission relay + Codex workspace   –
04 Setup method contract                –
05 Claude sign-in                       04
06 Claude Agent SDK cutover             01, 05
07 Claude workspace                     03, 06
08 ACP adapter + Antigravity cutover    02, 04
09 ACP workspace                        03, 08
10 Registry entries (optional tail)     08 (09 for workspace)
11 Installed acceptance                 everything shipped
```

Slice 10 is an optional tail: the core ladder is 01–09 plus 11. Given the
"narrow the SDK" verdict, add registry entries only when an app needs one.

A failed probe blocks only its own branch: 01 failing stops 06–07 (Claude stays on
`claude -p`), 02 failing stops 08–10 (Antigravity keeps its current adapter). Report
the blocker; never weaken a control to get through.

## Binding decisions (user, 2026-12-21)

| Decision | Source |
|---|---|
| Mirror T3 Code's sign-in and harnessing paths, keeping only the ones that stay within vendor terms | User: "mirror the t3 code sign in and ai usage flow" |
| Usage monitoring stays in Usagestat | User: "For usage monitoring I will just use my usagestat" |
| Restricted mode stays the default; add opt-in workspace mode | User chose "both options" |
| Workspace containment = each agent's own sandbox/permission system + every native request relayed as an SDK approval; documented as not an OS boundary | User |
| Claude Agent SDK replaces `claude -p` (hard cutover) | User |
| One generic ACP adapter; Antigravity moves onto it; then Grok Build, Copilot, OpenCode | User |
| Keep the Gemini CLI adapter | User |
| No backward compatibility, no migrations; saved connections are re-created through the new sign-in | User |

Rationale, rejected alternatives and the T3 Code research are in [choices.md](choices.md).

## Contracts (one owner each)

1. **Permission relay** — `ProviderContext.requestPermission(call)` → existing
   `ApprovalManager` → existing `approval.requested` / `approval.resolved` events with
   reserved names `native_command`, `native_file_change`, `native_permission`.
   Defined in 03; reused unchanged by 07 and 09.
2. **Workspace grant** — host config `workspaces: [{ id, path }]` plus per-caller grant;
   `RunRequest.workspace` carries an **id**, never a host path. Realpath containment is
   checked by one owner. Defined in 03.
3. **Setup method** — `providerDefinitions` advertise method ids; an attempt's
   interaction is `device-code` | `browser-code { url }`; one write-only
   `submit { id, code }`. Defined in 04; reused by 05 and 08.
4. **Execution owner per vendor** — Codex: `codex-app-server.ts`. Claude: the Agent SDK
   owner from 06. ACP agents: the ACP adapter from 08 plus data-only registry entries.
   Gemini CLI: what remains of `local-cli.ts`.

## Single-owner invariants (every pass inherits these)

- `ApprovalManager` owns every approval, application or native. Adapters never decide
  a native permission themselves except the out-of-folder denial in the workspace owner.
- `cliEnvironment()` (`src/providers/cli-process.ts`) is the only environment allowlist.
  It is a strict allowlist (no `*_API_KEY` passes), so ambient keys never reach a CLI; a
  chosen method injects exactly the one credential it needs. Do not add a parallel
  env-policy module.
- `native-mcp-bridge.ts` stays the only application-tool transport.
- `provider-setup.ts` owns sign-in attempts; the native runtime owns credentials.
  AgenticDriver never reads, copies or forwards a credential file or token.
- One execution owner per vendor. Each cutover deletes the old owner in the same slice
  once its gate passes; nothing is kept as a fallback.
- End state reads as designed today, not bolted on: no `v1`/`legacy` branches, no
  compatibility shims, no migration code.

## Scope firewalls

- **Never implement** (T3 Code does these; they break vendor terms or rely on
  internals): reading `.credentials.json` or any token file; calling undocumented
  vendor endpoints; spoofed user agents; Claude SDK `usage_EXPERIMENTAL…`;
  `CODEX_INTERNAL_ORIGINATOR_OVERRIDE`; holding or transferring ChatGPT tokens
  ("managed Codex"); fake `SSH_CONNECTION`; copying Antigravity token files; an
  AgenticDriver-drawn Claude.ai login form.
- No usage or quota polling (Usagestat).
- No OS-sandbox claim for workspace mode.
- Workspace mode and application tools are mutually exclusive per run in this ladder;
  workspace runs are not eligible for detached jobs.
- No runtime `npx`/`uvx` fetching, no automatic upgrades, no managed installs for ACP
  agents in this ladder.
- Gemini CLI untouched except that it becomes the sole occupant of `local-cli.ts`.
- Remote reachability (HashConnect, AD-015) is a separate track; requirements were sent
  to the HashConnect thread on 2026-12-21.

## Verification standard

- Real connections only (`AGENTS.md`): no mock providers, fake model servers or canned
  responses. Deterministic tests are allowed at protocol seams (framing, mappers,
  containment, state machines) using a generic process, never a pretend model.
- Inexpensive models: Codex `gpt-6-luna` medium, Claude `claude-haiku-4-5-20251001`.
  Record provider/CLI version, model, account path, billing mode, prompt, result and
  reported usage; keep connection check, model execution and application acceptance
  separate.
- Realistic prompts: a brand brief for Brandstorm-style work, a question over a public
  paper for LitAgent-style work, an email thread for AI Workspace-style work.
- Visual gate: any slice that changes the panel or desktop must compare against the
  current panel screenshots with the `compare-screenshots` skill and finish with an
  unprimed `screenshot-critique` before acceptance.
- Every slice keeps green: `npm run check`, `npm run test:clients`,
  `npm run test:package`, and the restricted-mode real checks that exist today.

## Decisions the plan made (confirm or change)

These came from the drafts, not from the user:
- Workspace mode and application tools are mutually exclusive per run.
- Workspace runs cannot be detached jobs. This matters for the HashConnect remote
  route, where long runs would want job replay after a disconnect.
- ACP agents get no remote terminal sign-in and no runtime `npx`/`uvx` fetching, so
  Copilot and OpenCode sign-in is host-local.
- "Both options" was read as restricted default plus opt-in workspace mode.

## Open questions for the user

1. Antigravity: answered for 02. The user authorized reusing the existing keyring
   sign-in with a fresh profile, read-only. Slice 08's account model is still open.
   Which accounts may be used for Grok Build, Copilot and OpenCode? (Blocks 10.)
2. Claude sign-in entry point. Anthropic forbids apps offering Claude.ai login. The
   plan puts a "sign in" action that runs the unmodified `claude auth login` in the
   **host owner's** management panel/desktop only, never in a consumer app's UI, and
   relays the claude.ai one-time code into the binary's stdin for remote hosts the user
   owns (as T3 Code does). Accept that boundary, or restrict Claude sign-in to a local
   terminal on the host?
3. Ship the Agent SDK as an optional peer dependency (recommended, like
   `@huggingface/transformers`) or an exact-pinned dependency?
4. Answered 2026-12-21: leave the `sdk-roadmap` remote-access cleanup uncommitted and
   out of this plan. Main superseded it with optional Better Auth/AuthYard (#67).
5. Codex command escalations in workspace mode (found reviewing 03). The SDK can
   check an escalation's working directory and requested paths, but not what its shell
   text does, and an approved escalation runs outside Codex's sandbox. Keep relaying
   them to the app (documented in `docs/native-tools.md`), or decline every command
   escalation without relaying so a workspace run never leaves the sandbox? Slices 07
   and 09 inherit the answer. The approve path has no real-run evidence yet.
