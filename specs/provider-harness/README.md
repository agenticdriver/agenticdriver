# Provider sign-in and agent harnessing

Let a user connect their **own** Codex, Claude and ACP-speaking agents (Antigravity
first, then Grok Build, Copilot, OpenCode) the way T3 Code does: the vendor's own
unmodified program signs in and holds the credentials, and AgenticDriver drives it
through the vendor's published interface. Apps then run those agents either in the
existing **restricted** mode (native tools off, application tools only) or in the opt-in
**sandboxed** mode (the agent's own file/shell tools inside an OS sandbox, every native
permission request relayed to the app as an SDK approval, files returned).

Usage monitoring is out of scope: Usagestat owns it.

## Next Agent Prompt

Status (2026-12-22): **05, 07, 12, 13, 14 and 15 have landed on
`feat/runtimes-accounts-modes`, and 16 on `feat/setup-profiles`** (worktree
`/mnt/shared/Git/agenticdriver-runtimes`, not pushed). Every remaining slice waits for the user: **08** needs an Antigravity account, and
09, 10 and 11 follow it.

**16:** the host config names folders of skills and rules in hashstack's format 1, and a
sandboxed run asks for one by ID. Skills are listed in the instructions and mounted read-only;
neither vendor's own skill loader is used. `src/setup-profile.ts` is the one owner. An adapter
for another agent (09) should do the same and keep the account's own skills out. Evidence:
`docs/validation/provider-harness-16-2026-12-22.md`.

**17:** agent and commands now run in two separate sandboxes, the same for every agent, and
the sign-in file is covered while the agent works. This replaces what 07 and 14 say about the
agent's own sandbox protecting the sign-in. `src/sandboxed-commands.ts` and `native/stand-in`
run the commands; `src/login-lock.ts` owns the cover.
- **For 09:** give `openSandbox` the sign-in file, its renewal hosts and any shell the vendor
  ships (`shells`). Call `signIn.lock()` once the agent has started and before it gets a
  prompt. Find out what it does when its access runs out while the file is covered.
- Evidence: `docs/validation/provider-harness-17-2026-12-22.md`.

**07:** Claude runs in slice 14's sandbox with only its own hosts. Evidence: `docs/validation/provider-harness-07-2026-12-22.md`.

**15:** `mode: "device"` runs Codex with full access to the computer, off unless the host
config enables it and grants it to one static token. Everything asks except simple reading
commands; interactive terminals are off because Codex does not ask before typing into one.
Evidence: `docs/validation/provider-harness-15-2026-12-22.md`. `deviceAccess: "unattended"`
was not run for real.

**14:** Codex runs in a bubblewrap sandbox with no network except a proxy to
`chatgpt.com` and `auth.openai.com`; ChatGPT sign-in works through it. An approved command
could reach nothing outside. Evidence and what is not proven:
`docs/validation/provider-harness-14-2026-12-22.md`.
- `src/sandbox.ts` is the one sandbox owner: `openSandbox({ root, profile, programs, env,
  hosts })` returns the command prefix to launch through, `checkSandbox` refuses a host
  that cannot build it, `changedFiles` collects what to return. `src/workspace.ts` still
  owns which folder a caller may name.
- **For 09:** advertise `capabilities.sandboxed`, launch through `openSandbox` when
  `request.sandbox` is set, and supply the vendor's own host list (probe it first). Test it
  with a real command before shipping.
- **Pending:** a token refresh through the proxy has been seen for both (17).
  API-key profiles are not offered, and CI does not install bubblewrap, so sandbox tests skip
  there.

**05 and 13:** the panel signs in to Claude by relaying the unmodified `claude auth login`,
and a provider can have several accounts. At a limit, the error names the caller's other
granted connections and the panel offers **Switch**; nothing switches by itself. Evidence:
`docs/validation/provider-harness-05-2026-12-22.md` and
`docs/validation/provider-harness-13-2026-12-22.md`. **Waiting for a person:** every real
sign-in, two real accounts side by side, and a sign-out of one of them. Do the
[sign-in session](#sign-in-session-for-the-user) with the user. The switching check used
one account for both connections. A real limit has not been seen yet.

**12:** Hosts install, check, update and
roll back their own Codex, Claude Code and Antigravity copies, and version checks replace
the exact Codex and Claude pins. Real update, rollback and restricted runs passed on
Prometheus: `docs/validation/provider-harness-12-2026-12-22.md`. The live Antigravity
adapter still accepts only 1.5.1, so its managed copy is unused until 08 cuts over.

Earlier (2026-12-21): **06 has landed on this branch**: Claude runs through the
Claude Agent SDK and `claude -p` is deleted. Its subscription gate passed on
Prometheus; API-key billing is pending. 03 and 04 have landed (04's fresh device
sign-in is pending a person). Slice 02's probe answered yes through the owned
hooks; slice 01 answered yes on the Claude Max subscription. **08 is partial**:
the ACP client, registry, Antigravity policy and ACP sign-in handlers are built and
seam-tested without an account, but they are not live, and the cutover waits for the
user (see the slice 08 state below). Base: `origin/main`
`b64bac5`, worktree `/mnt/shared/Git/agenticdriver-provider-harness`, branch
`spec/provider-harness`. Do not work on the `sdk-roadmap` checkout: it is 93
commits behind main and holds unrelated uncommitted work.

**Slice 08 state (partial; everything that needs an account is pending).** Built
without an account while the user was away. Evidence:
`docs/validation/provider-harness-08-2026-12-21.md`; choices and the account-model
options are in [choices.md](choices.md).
- **Built:**
  - `src/providers/acp.ts`: a hand-rolled stdio JSON-RPC client and restricted
    `ProviderAdapter`, with strict id correlation, bounded messages and open requests,
    and agent-request dispatch. Teardown goes through `runProcess` process groups. It
    advertises no `fs/*` or `terminal/*` capability. Every permission request is
    refused with the single-use reject option and fails the run. Any `tool_call` or
    `tool_call_update`, a plan, a mode change or an unknown update fails the run.
  - `acp-registry.ts`: data only. Antigravity is `agy acp --gemini-dir <profile>`,
    pinned to **1.6.1**, and permits only `terminal-login`.
  - `acp-antigravity.ts`: the entry's policy, probe 02's gate. Owned hooks, strict
    settings and an empty MCP config are mounted read-only over empty mount points in
    the private profile. It runs the blocked control turn and verifies the audit.
    `/tmp`, `~/.gemini`, `~/.config` and `/run/user/UID` are hidden.
  - `acp-sign-in.ts`: `terminal` → `browser-code`, `agent` → `authenticate` (new
    `SetupMethod.interaction: "none"`), and `env_var` → the existing secret methods.
  - `runProcess` gained `onStderrLine`.
  - Seam tests in `tests/acp.test.ts`.
- **Account-free agy check:** `--version` and `initialize` through the production
  sandbox and `acpHandshake`, which can send nothing else. Result: 1.6.1, protocol 1.
  Every auth method is untyped, so none is `env_var`. `terminal-login` appears only
  when the client declares terminal auth.
- **Not live, by design:** there is no `kind: "acp"`, no provider definition, no
  `provider-setup` registration, no panel and no export from `providers/index.ts`. A
  seam test checks the config kind, the definitions and the export. The
  `provider-setup` default list and the panel are unchanged. `antigravity.ts`, `antigravity-hook.ts` (the new
  policy reuses it), `kind: "antigravity"` and `check:antigravity` are untouched and
  remain the live owner. The old adapter still pins 1.5.1, so it refuses this host's
  1.6.1.
- **Unexercised:** everything past `initialize` has never run against agy: the gate,
  the turns, cancellation, the login relay and account verification.
- **Needs the user, in this order:**
  1. **Account model:** decided 2026-12-22, one login per profile (slice 13). The
     registry sets `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`, and a sign-in fails unless the
     profile then holds an account file.
  2. **Fresh-profile `agy acp --login`**, with the user signing in. Record where the
     token lands (profile or keyring), the stream the URL prints on, the prompt and
     the exit code. Confirm that the account file appears under a path in the entry's
     `accountFiles`.
  3. **Settings-layer enforcement**: whether strict `settings.json` denies anything
     on its own. Probe 02 saw every denial come from the hook.
  4. **Real qualification on the new owner** (`gemini-helium`, `low`): the blocked
     zero-usage control turn, the email task, the backpack write, which must now
     fail at the first `tool_call` with the target absent, and cancellation with no
     survivor. Also check whether a hook gates a built-in slash command.
  5. **Then the cutover**: wire the config kind (delegated: `antigravity` or
     `acp`), the provider definition, `provider-setup` registration, the panel
     sign-in (with the visual gate) and a re-pointed `check:antigravity`. Delete
     `antigravity.ts`, its `kind`, and the old adapter's tests' bindings. Move
     `antigravity-hook.ts` under the ACP policy. Delete
     `scripts/probes/antigravity-acp.ts`. Also at the cutover:
     - Make `thoughtLevel` required when the entry lists `thought_level`; omitting it
       today leaves agy's default, `high`.
     - State `antigravity-acp` once. It is written both in the registry arguments and
       in `acp-antigravity.ts`.
     - Run the real qualification from `dist`: the policy copies the compiled
       `antigravity-hook.js`.

**Slice 06 state (landed; API-key billing pending).** The sole Claude owner is
`src/providers/claude-agent.ts`.
- The Agent SDK is an optional peer pinned to exactly `0.3.282` (open question 3,
  delegated; reasons in [choices.md](choices.md)). It is resolved at call time;
  a missing or different peer reports `CLI_UPGRADE_REQUIRED`. It is not a
  devDependency, so `npm run check` never loads it: the real check does.
- Every Claude mode now requires the exact `2.1.282 (Claude Code)` binary; the old
  `--help` flag checks are gone.
- The owner runs probe 01's options verbatim, spawns detached and kills the group
  on a proposal or cancel, and proves the inventory before dispatch
  (`initializationResult`, `mcpServerStatus` after `pending`,
  `getContextUsage`, `supportedCommands`) as well as at `system/init` (now also in
  text mode). Parsing stops at the proposal interrupt.
- Discovery: `claude auth status --json` plus the SDK initialization catalog.
  `claude-catalog.ts` is deleted. No `accountStamp()` for Claude (it would stat
  `.credentials.json`).
- `local-cli.ts` keeps Gemini CLI, the `codex()` factory and the shared option
  types. The orphaned Codex exec branches went with the Claude ones. The slice 01
  probe script is deleted (last version at `3543fe9`).
- Real check: `docs/validation/provider-harness-06-2026-12-21.md` and
  `scripts/qualify-claude-agent.mjs`. Status with no prompt, literature,
  continuation, proposal approved and denied, cancellation with no survivor (text
  and tool mode), and the three `test:real` cases, on the gate pack, then again
  on the deletion and final packs. `deploy/account/Dockerfile.claude` now links
  the peer into the image (built locally, no account run).
- **Pending:** API-key billing on the new owner (no key; the user deferred it).
  To finish: the user supplies a key through `request_secret`, a separate unit
  configures a `claude-code` provider with `apiKeyRef`, and
  `qualify-claude-agent.mjs` runs against it.
- Desktop companion: fixed after the user approved it (2026-12-21). `apps/desktop`
  depends on the exact peer, and electron-builder excludes the per-platform
  `@anthropic-ai/claude-agent-sdk-*` binary packages; the desktop uses the user's
  configured `claude` binary. Not packaged and size-checked locally; CI's
  `package:linux` builds it.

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

**Slice 03 state (landed; its workspace mode was replaced by 14).** Contracts 1 and 2 are
in place. Names below are the current ones.
- `src/workspace.ts` owns containment: host `workspaces: [{ id, path }]`,
  realpath resolution component by component, rejection of `..`, symlink and
  dangling-symlink escapes, and case-sensitive comparison.
- `nativePermissionRelay` in `src/approvals.ts` relays
  `ProviderContext.requestPermission` through the `ApprovalManager` live, via
  `withProgress`. `native_*` names are reserved for host and application tools.
- The Codex relay is in `src/providers/codex-app-server.ts` with the mappers
  in `src/providers/codex-approvals.ts`. It handles exactly the three v2 approval
  methods Codex 0.157.0 sends (sources in [choices.md](choices.md)).
- The real check passed on Prometheus: shortlist written, one escalation relayed
  and denied with no effect, nothing changed outside, and cancellation while
  waiting reaped Codex and reported `uncertain`. See
  `docs/validation/provider-harness-03-2026-12-21.md`.
- For 09: implement `requestPermission` callers only; reuse
  `nativePermissionRelay`, `withinWorkspace` and the reserved names unchanged.
  The provider advertises `capabilities.sandboxed` and receives
  `request.sandbox.root`. `Workspaces.root` matches the caller's workspace
  grant; the reserved-name `approveTools` check is beside the `FORBIDDEN` block in
  `server.ts`.
- **Not exercised in a real run:** `native_file_change` and `native_permission`
  approvals, the unrelayed out-of-folder decline and a host restart mid-run (14
  exercised an approved escalation). Seam tests cover the mappers, decline and cleanup.
- **Deviations:** the real case is `scripts/qualify-sandboxed-mode.mjs`, not a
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

**Slice 01 state.** The probe was `scripts/probes/claude-agent-sdk.ts` (deleted by 06). Findings are in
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
- To finish it: see slice 06's pending API-key step (the probe was folded into
  06's owner and deleted).

**09** follows 08. **08** continues only with
the user: the fresh Antigravity login and the real qualification (list above). 04's fresh
Codex sign-in is part of the session below; 06's API-key run needs a key from the user.

### Sign-in session for the user

About 20 minutes at a browser, covering what 04, 05 and 13 left open. You need your Claude
account, a second Claude account if you have one, and your ChatGPT account. It uses a
separate test host on Prometheus and leaves its own `~/.claude` and `~/.codex` sign-ins
alone. Steps 1 to 3 and the `run` command were rehearsed on 2026-12-22.

1. **Build and copy the SDK** (workstation, Node 24.14.1; npm 12 fails here):

   ```sh
   export PATH=/home/hashim/.nvm/versions/node/v24.14.1/bin:$PATH
   B=$(mktemp -d /tmp/ad-signin.XXXX) && git -C /mnt/shared/Git/agenticdriver-runtimes archive HEAD | tar -x -C $B
   (cd $B && npm ci && npm run build && npm pack)
   ssh prometheus 'mkdir -m 700 -p ~/.local/share/agenticdriver/sign-in-session'
   scp $B/agenticdriver-sdk-*.tgz prometheus:.local/share/agenticdriver/sign-in-session/
   rm -r $B
   ssh prometheus 'cd ~/.local/share/agenticdriver/sign-in-session && echo "{\"private\":true}" > package.json && npm install --omit=optional ./agenticdriver-sdk-*.tgz @anthropic-ai/claude-agent-sdk@0.3.282'
   ssh prometheus 'stat -c "%n %Y" ~/.claude/.credentials.json ~/.codex/auth.json' | tee /tmp/ad-signin-before.txt
   ```

2. **Start the host** (terminal A, keep it open). It prints an `ad1.…` invitation that is
   valid for ten minutes:

   ```sh
   ssh -t prometheus 'cd ~/.local/share/agenticdriver/sign-in-session && umask 077 && node_modules/.bin/agenticdriver setup --provider claude-code --manage --port 17474 --config $PWD/host/config.json'
   ```

3. **Open the panel** (terminal B, keep it open). Open the printed link in your browser and
   paste the invitation:

   ```sh
   ssh -t -L 17475:127.0.0.1:17475 prometheus 'cd ~/.local/share/agenticdriver/sign-in-session && umask 077 && node_modules/.bin/agenticdriver panel --connection $PWD/host/panel.json --port 17475'
   ```

4. **A refused code (05).** **Add provider → Claude Code → Add a separate Claude account →
   Start sign-in**. Do not open the link; paste `not-a-real-code` and choose **Submit
   code**. Expect the attempt to fail without showing what you pasted. If it stays on
   "verifying", cancel it and note that.
5. **First Claude account (05).** Start again. Open the link, sign in, paste the code, check
   the email with **Reveal**, then **Confirm account**.
6. **Second Claude account (13).** Do the same with another account; use a private browser
   window. Without a second account, sign in to the same one again and say so in the note.
7. **Codex (04).** **Add provider → Codex → Add a separate ChatGPT account**, enter the
   code shown, then confirm.
8. **Let the test application use them.** Stop terminal A with Ctrl-C. Then allow every
   connection and start the host again in terminal A:

   ```sh
   ssh -t prometheus 'cd ~/.local/share/agenticdriver/sign-in-session && node -e "const f=\"host/config.json\",fs=require(\"fs\"),c=JSON.parse(fs.readFileSync(f));c.tokens.find(t=>t.id===\"local-app\").providers=c.providers.map(p=>p.id);fs.writeFileSync(f,JSON.stringify(c,null,2));for(const p of c.providers)console.log(p.id,p.accountDirectory??\"(this computer)\")" && node_modules/.bin/agenticdriver serve --config $PWD/host/config.json'
   ```

   It lists each connection's id and private directory. Use them below.
9. **Run once on each new connection** (terminal C). For Codex use `gpt-6-luna`:

   ```sh
   ssh prometheus 'cd ~/.local/share/agenticdriver/sign-in-session && node_modules/.bin/agenticdriver run --config $PWD/host/config.json --provider CONNECTION_ID --model claude-haiku-4-5-20251001 --input "Give three short subject lines for an email asking volunteers to confirm the January open evening by 7 January."'
   ```

10. **Sign out of one account only.** Use the first Claude connection's directory, then the
    Codex connection's:

    ```sh
    ssh prometheus 'CLAUDE_CONFIG_DIR=CLAUDE_DIRECTORY claude auth logout; CODEX_HOME=CODEX_DIRECTORY codex logout'
    ssh prometheus 'cd ~/.local/share/agenticdriver/sign-in-session && node_modules/.bin/agenticdriver status --refresh --config $PWD/host/config.json' | grep -E '"(id|code|status)"'
    ssh prometheus 'claude auth status --json >/dev/null && echo claude ok; codex login status >/dev/null 2>&1 && echo codex ok; stat -c "%n %Y" ~/.claude/.credentials.json ~/.codex/auth.json' ; cat /tmp/ad-signin-before.txt
    ```

    Expect `CLI_AUTH_REQUIRED` for the two signed-out connections only. The second Claude
    account and Prometheus's own two sign-ins stay signed in. A changed time on a
    machine sign-in can also be its own normal refresh.
11. **Record and clean up.** Add the results to the 04, 05 and 13 notes, without emails.
    Sign out of the remaining test account (`CLAUDE_CONFIG_DIR=… claude auth logout`), stop
    both terminals, then
    `ssh prometheus 'rm -r ~/.local/share/agenticdriver/sign-in-session'` and
    `rm /tmp/ad-signin-before.txt`.

Later, with the user: 08's `agy` login, and a real `RATE_LIMITED` when one happens.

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
- [x] 05 Claude sign-in — [slice](slices/05-claude-sign-in.md) (sign-in handler, protocol, clients and panel landed; observed up to the code prompt: [findings](../../docs/validation/provider-harness-05-2026-12-22.md); **real sign-in and refused code pending a person**)
- [x] 06 Claude Agent SDK cutover (deletes `claude -p`) — [slice](slices/06-claude-agent-sdk-cutover.md) (Agent SDK owner landed, `claude -p` deleted; subscription check passed: [findings](../../docs/validation/provider-harness-06-2026-12-21.md); API-key billing pending; Claude sign-in is slice 05; desktop peer fixed)
- [x] 07 Claude sandboxed mode — [slice](slices/07-claude-workspace.md) (adapter, permission relay and version check landed; real check passed: [findings](../../docs/validation/provider-harness-07-2026-12-22.md); its command sandbox was replaced by 17)
- [ ] 08 Generic ACP adapter and Antigravity cutover (deletes old Antigravity adapter) — [slice](slices/08-acp-adapter-antigravity-cutover.md) (**partial**: ACP client, registry, Antigravity policy and sign-in handlers built and seam-tested, not live; account-free `initialize` check: [findings](../../docs/validation/provider-harness-08-2026-12-21.md). Needs the user: fresh-profile login, settings enforcement, real qualification, then the cutover.)
- [ ] 09 ACP sandboxed mode — [slice](slices/09-acp-workspace.md)
- [ ] 10 ACP registry entries: Grok Build, Copilot, OpenCode — [slice](slices/10-acp-registry-entries.md)
- [x] 12 Managed CLIs that stay up to date — [slice](slices/12-managed-runtimes-updates.md) (installer, checks, updates, rollback, clients and panel landed; real check passed: [findings](../../docs/validation/provider-harness-12-2026-12-22.md); repair and the day-long wait are seam-tested only; Antigravity's copy waits for 08)
- [x] 13 Several accounts per provider, one-click switching — [slice](slices/13-accounts-and-switching.md) (limit details, suggestions, panel switch and Antigravity profile check landed; real switch passed on one shared account: [findings](../../docs/validation/provider-harness-13-2026-12-22.md); **two real accounts and one sign-out pending a person**)
- [x] 14 Sandboxed mode (replaces workspace mode) — [slice](slices/14-sandboxed-mode.md) (Codex only; sandbox, proxy, returned files, protocol and clients landed; real check passed: [findings](../../docs/validation/provider-harness-14-2026-12-22.md); token refresh through the proxy not seen)
- [x] 15 On-device mode — [slice](slices/15-device-mode.md) (Codex only; config, grant, relay, protocol, clients and panel label landed; real check passed: [findings](../../docs/validation/provider-harness-15-2026-12-22.md); running without asking not exercised for real)
- [x] 16 Setup profiles: shared skills and rules — [slice](slices/16-setup-profiles.md) (hashstack's format 1, both vendors, protocol, clients and panel landed; Codex no longer sees the account's own skills; real check passed, and a logo skill gave no reliable gain: [findings](../../docs/validation/provider-harness-16-2026-12-22.md); two different accounts not exercised)
- [x] 17 One sandbox for every agent — [slice](slices/17-one-sandbox.md) (commands in a second sandbox, sign-in covered while the agent works; real checks passed on the oldest and newest supported versions: [findings](../../docs/validation/provider-harness-17-2026-12-22.md); a Codex access that runs out by itself not seen)
- [x] 18 Runs that outlive the connection — [slice](slices/18-background-runs.md) (real runs passed on Codex and Claude Code: [findings](../../docs/validation/provider-harness-18-2026-12-24.md))
- [x] 19 Work on a copy — [slice](slices/19-work-on-a-copy.md) (real runs passed on Codex and Claude Code: [findings](../../docs/validation/provider-harness-19-2026-12-25.md); keeping changes is left to the application)
- [x] 20 Continue a conversation in the background — [slice](slices/20-continue-in-background.md) (real runs passed on Codex and Claude Code: [findings](../../docs/validation/provider-harness-20-2026-12-25.md))
- [x] 21 Conversations that last — [slice](slices/21-lasting-conversations.md) (real runs passed on Codex and Claude Code: [findings](../../docs/validation/provider-harness-21-2026-12-25.md))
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
07 Claude sandboxed                     06, 14
08 ACP adapter + Antigravity cutover    02, 04
09 ACP sandboxed                        08, 14
10 Registry entries (optional tail)     08 (09 for sandboxed)
12 Managed CLIs, updates                03, 06
13 Accounts and switching               12 (05, 08 for their sign-ins)
14 Sandboxed mode                       03, 12
15 On-device mode                       14
16 Setup profiles                       07, 14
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
| Restricted mode stays the default; other modes are opt-in | User chose "both options" |
| Sandboxed containment = an OS sandbox around the whole agent, its own sandbox inside, and every native request relayed as an SDK approval | User, 2026-12-22 (replaces "documented as not an OS boundary") |
| Claude Agent SDK replaces `claude -p` (hard cutover) | User |
| One generic ACP adapter; Antigravity moves onto it; then Grok Build, Copilot, OpenCode | User |
| Keep the Gemini CLI adapter | User |
| No backward compatibility, no migrations; saved connections are re-created through the new sign-in | User |
| Three run modes: restricted (default), sandboxed, on-device | User, 2026-12-22 (replaces "opt-in workspace mode") |
| Private managed CLI copies kept up to date, updated when broken, with a manual update button | User, 2026-12-22 |
| Several accounts per provider; at a limit, show the others and offer a one-click switch, never automatic | User, 2026-12-22 |

Rationale, rejected alternatives and the T3 Code research are in [choices.md](choices.md).

## Contracts (one owner each)

1. **Permission relay** — `ProviderContext.requestPermission(call)` → existing
   `ApprovalManager` → existing `approval.requested` / `approval.resolved` events with
   reserved names `native_command`, `native_file_change`, `native_permission`.
   Defined in 03; reused unchanged by 07 and 09.
2. **Run mode and folder** — `RunRequest.mode` is `restricted` (default), `sandboxed` or
   `device` (15).
   A sandboxed run uses a fresh private folder, or a granted one named by
   `RunRequest.workspace`: an **id**, never a host path, from host config
   `workspaces: [{ id, path }]` plus a per-caller grant. `src/sandbox.ts` owns the sandbox
   and the returned files, `src/workspace.ts` the folder grant. Defined in 03 and 14.
3. **Setup method** — `providerDefinitions` advertise method ids; an attempt's
   interaction is `device-code` | `browser-code { url }`; one write-only
   `submit { id, code }`. Defined in 04; reused by 05 and 08.
4. **Execution owner per vendor** — Codex: `codex-app-server.ts`. Claude: the Agent SDK
   owner from 06, `claude-agent.ts`. ACP agents: the ACP adapter from 08 plus
   data-only registry entries. Gemini CLI: what remains of `local-cli.ts`.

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
- No sandboxed run without the OS sandbox: a host that cannot build it refuses the run.
- Sandboxed mode and application tools are mutually exclusive per run in this ladder;
  both opt-in modes can be detached jobs (18).
- No runtime `npx`/`uvx` fetching. Only the private managed copies from slice 12 are
  installed or upgraded, never a machine-installed CLI.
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
- Sandboxed mode and application tools are mutually exclusive per run.
- Sandboxed runs could not be detached jobs. The user reversed this on 2026-12-24 (18).
- ACP agents get no remote terminal sign-in and no runtime `npx`/`uvx` fetching, so
  Copilot and OpenCode sign-in is host-local.
- "Both options" was read as restricted default plus an opt-in mode with native tools.

## Open questions for the user

1. Antigravity: answered for 02. The user authorized reusing the existing keyring
   sign-in with a fresh profile, read-only. Slice 08's account model: one login per profile (slice 13).
   Which accounts may be used for Grok Build, Copilot and OpenCode? (Blocks 10.)
2. Answered 2026-12-21: offer both. Sign in locally in a terminal on the host, or
   remotely from the host owner's panel/desktop, which runs the unmodified
   `claude auth login` and relays the one-time code. Never in a consumer app's UI.
3. Answered by slice 06 (delegated): the Agent SDK ships as an optional peer
   dependency pinned to exactly 0.3.282. See [choices.md](choices.md).
4. Answered 2026-12-21: leave the `sdk-roadmap` remote-access cleanup uncommitted and
   out of this plan. Main superseded it with optional Better Auth/AuthYard (#67).
5. Answered by slice 14: an outer sandbox confines approved commands, so they keep being
   relayed to the app.
