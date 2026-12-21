# Antigravity ACP probe: 2026-12-21

Slice 02 of the [provider-harness spec](../../specs/provider-harness/slices/02-antigravity-acp-probe.md).
Production code and `package.json` did not change.

- **Phase A** had no prompts and no model calls. It covered the version and flag
  inventory, an `initialize` handshake against a fresh private profile, and a source
  reading of whether today's owned execution gate carries over to ACP.
- **[Phase B](#phase-b-real-acp-turns-with-the-existing-sign-in)** ran real ACP turns
  with the user's authorized existing sign-in. It ends in the verdict on pre-execution
  denial over ACP.

Probe: [`scripts/probes/antigravity-acp.ts`](../../scripts/probes/antigravity-acp.ts), a
hand-rolled stdio JSON-RPC client that advertises `fs.readTextFile: false`,
`fs.writeTextFile: false` and `terminal: false`. Node 26 runs it directly with
`node scripts/probes/antigravity-acp.ts …`. The worktree has no `node_modules`, so
`npx tsx` would fetch from the network. `agy` runs under bwrap on a read-only host: only
the fresh profile and a scratch workspace (under `$TMPDIR`) are writable, and `/tmp`,
`~/.gemini`, `~/.config` and `/run/user/UID` are empty tmpfs mounts.

The probe never sends `authenticate`, because with `oauth-personal` it can start a browser
sign-in. Phase B showed `session/new` authenticates from the stored sign-in without it.

Evidence grades used below: **observed** means seen on this host with agy 1.6.1.
**T3 source** means stated in T3 Code's comments, mostly about 1.5.x. **String** means
the text appears in the binary and nothing more.

## Host and runtime inventory (observed)

| Item           | Value                                                                                        |
| -------------- | -------------------------------------------------------------------------------------------- |
| Binary         | `~/.local/bin/agy`, `agy --version` = **1.6.1**, SHA-256 `93a2c733…899a57`, mtime 2026-12-19 |
| ACP agent info | `Antigravity ACP Server` 1.6.1, `protocolVersion: 1`                                         |
| Host           | Fedora 44, Linux x64, kernel 7.3.8, bubblewrap 0.12.0, Node v26.13.1                         |
| Production pin | `antigravity.ts` requires **1.5.1** and fails anything else with `CLI_UPGRADE_REQUIRED`      |

The binary hash was the same before and after the probe. Every spawn set
`AGY_CLI_DISABLE_AUTO_UPDATE=true`.

**Version drift.** The installed CLI updated itself to 1.6.1 after the November
qualification. Production therefore refuses this host, and `npm run check:antigravity`
cannot be a baseline here. It was not run, because it also binds the existing profile.
Phase B's comparison needs either the 1.5.1 binary or a re-qualified pin.

`agy acp --help` (observed) lists the flags slice 08 needs:

- `--login`: "Log in with Google interactively, then exit (ACP terminal auth)".
- `--gemini-dir`: profile root, default `.gemini`.
- `--app-data-dir`: joined beneath `--gemini-dir`.
- `--include-default-customizations`, default true.
- `--disable-telemetry`, `--log-file`, `--sandbox`, `--process-per-session` and
  `--dangerously-skip-permissions`.

There is no `--model`, `--settings` or `--disable-slash-commands` on `acp`. `agy login`
has `--no-browser` and `--status`.

## `initialize` against a fresh profile (observed)

`agentCapabilities` returned:

- `loadSession`
- prompt `image`, `audio` and `embeddedContext`
- `sessionCapabilities` `resume`, `close`, `load`, `list`, `additionalDirectories` and `fork`
- `mcpCapabilities.http`
- `auth.logout`
- `_meta.antigravity` `{ tier, systemPrompt.append, autoReview, turnUsage }`

`turnUsage` suggests per-turn usage reporting. That is unverified until a prompt runs.

`authMethods` returned `oauth-personal` ("Continue with Google"), `gemini-api-key` and
`agent-platform` (Application Default Credentials). If the client declares
`clientCapabilities.auth.terminal: true`, which is an auth capability and not
`terminal/*`, the agent also offers
`{ id: "terminal-login", type: "terminal", args: ["--login"] }`. This is how the agent
itself advertises `agy acp --login` to an ACP client. It is not a public document.

After full isolation (below), `session/new` returned **`-32000 Authentication
required`**. A process-group kill left no survivors in any run.

## Profile isolation: `--gemini-dir` alone does not isolate the account

The first `session/new` ran with these protections only:

- `--gemini-dir <fresh dir>`
- bwrap with a tmpfs over `~/.gemini`
- an environment without `DBUS_SESSION_BUS_ADDRESS` or `XDG_RUNTIME_DIR`

It **succeeded as the existing signed-in Google account** and returned
`_meta.antigravity.tier` = Google AI Pro, plus a model catalog. An offline rerun
(`--unshare-net`) under strace and the agy log found the reason. agy 1.6.1 connects to
`/run/user/1000/bus` by its default path even when no D-Bus address is set, and loads
the sign-in from the shared OS keyring (Secret Service). The log line was "ChainedAuth:
authenticated via keyring". The process also looks outside the profile at
`~/.config/antigravity/` (`plugin-secrets.json`, `credential-user-scope`) and at
`/etc/antigravity/admin_settings.json`.

So two runs loaded the existing account's token from the keyring without authorization:

- **The online run.** Its `session/new` returned the account tier and the model catalog.
  Its agy log was deleted unread with the probe profile, so any other server calls it made
  under the account were not captured.
- **The offline diagnostic run.** It loaded the token locally but could not reach Google.

Neither run sent a prompt or made a model call. The log reported the token as unexpired.
The probe never read a token or credential file, and no token-named file was written into
any probe profile. All probe profiles have since been deleted.

After that, the probe also puts a tmpfs over `/run/user/UID` and `~/.config`. With those,
offline and online `session/new` both return `Authentication required`.

`~/.gemini` (23,912 entries: names, sizes and mtimes; no contents read) was identical
before and after. One side effect: a bwrap tmpfs over the missing
`~/.config/antigravity` created that empty directory on the host. It was removed, and the
probe now hides the existing `~/.config` instead.

T3 source says 1.5.x also keeps Google sign-in in one keyring entry for every profile.
The November qualification's "selected native account directory" therefore probably did
not select an account by itself. Today's adapter passes the D-Bus variables and does not
hide `/run/user`. This matters for slice 08's account model and is noted here, not fixed
(production code is out of scope).

File token storage. The binary contains the string `AGY_CLI_FORCE_FILE_TOKEN_STORAGE`,
and a fresh profile looks up `<app-data-dir>/antigravity-oauth-token`. Neither is a
documented mechanism: a web search found no documentation for the variable. The public
docs describe keyring storage, `agy login --no-browser`, `agy logout` and ADC via
`AGY_ADC_AUTH`. `AGY_ACP_FORCE_FILE_STORAGE`, which T3 sets, does not occur in 1.6.1. The
fake `SSH_CONNECTION` trick was neither used nor needed for any Phase A result.

## Can the owned hook and rule isolation apply in ACP mode?

### Where ACP looks (observed by strace during `initialize` and `session/new`)

This trace comes from the fully isolated, **unauthenticated** run, whose `session/new`
failed with `Authentication required`. An authenticated session may load more, or
different, files. With `--gemini-dir P --app-data-dir antigravity-acp`, agy looked up:

- `P/antigravity-acp/` files: `hooks.json`, `settings.json`, `cli/settings.json`,
  `rules.json`, `rules/`, `mcp_config.json`, `skills.json`, `plugins.json` and
  `workflows/`
- `P/config/` files: `config.json`, `mcp_config.json` and `plugins/`
- `/etc/antigravity/admin_settings.json`

In that run it did **not** look up `P/config/hooks.json`, which is where `antigravity.ts`
writes the CLI-mode hooks. It made no workspace (`cwd`) lookups before a prompt. Hooks may load
lazily at turn time, so "looked up" is not "fires". With default customizations on, a
fresh profile receives built-in skills and plugins, including swarm/subagent and
`permissioned-github` skills.

### Conclusion (analysis, not yet proven)

Isolation looks transferable, provided the owned files move to the ACP layout. Owned
`hooks.json` and `settings.json` (`toolPermission: strict`, the deny rules) would go
under `<gemini-dir>/<app-data-dir>/`, kept read-only in the native view as today. The
rest would run with `--include-default-customizations=false` and an empty MCP config,
and `session/new` would send `mcpServers: []`. Nobody has seen a hook fire under ACP.
That is Phase B's first check: `restricted --hooks-dir antigravity-acp`, then `config`
if no audit record appears.

### What pre-execution denial over ACP would require

The CLI gate relies on several things ACP does not expose:

- a stream-json `init` event carrying `permission_mode: strict`, `model` and `cwd`
- `--model`, `--settings` and `--disable-slash-commands`
- a `result` with `num_turns` and usage for the zero-usage control turn
- an audited SessionStart pinned to `1.5.1`

An ACP replacement would need all of the following:

1. **Hooks fire under ACP.** Owned `PreToolUse` deny and `PreInvocation` block-then-run
   hooks fire for ACP turns, shown by nonce-matched audit records.
2. **Zero-usage control turn.** With mode `block`, a control `session/prompt` ends
   without a model invocation, shown by audit `PreInvocation phase=block`, an empty
   response, and zero `turnUsage` if it is reported.
3. **Strict policy proven without `init`.** It cannot be read from an `init` event, so it
   comes from the owned read-only `settings.json` plus that control turn. Model selection
   goes through `session/set_config_option` (`model` plus `thought_level`); the catalog
   splits family and thinking level.
4. **Native tools fail the run.** Any `tool_call` or `tool_call_update` session update is
   a policy violation, as `step_type: tool` is today. `session/request_permission` is
   refused. No `fs/*` or `terminal/*` capability is advertised.
5. **Process and account isolation.** Bubblewrap stays. `/run/user/UID` (keyring) is
   hidden or deliberately granted per account. The version pin moves to a re-qualified
   1.6.x. `--process-per-session` workers are either avoided or confirmed to inherit the
   same configuration.

If item 1 or 2 fails on a real turn, slice 08's restricted mode is blocked, per the
slice's stop condition.

The probe's `restricted` command already enforces this per process. It resets the audit,
blocks, and runs the control turn. Only when a `PreInvocation(block)` record appears and
there is no text or tool step does it switch to `run` and send application content.
Otherwise it records the skip.

## Phase B: what Phase A needed from the user

Phase B must not use the existing profile or sign in without the user's decision. One of
these is needed:

- **A. Fresh-profile login.** The user runs
  `node scripts/probes/antigravity-acp.ts login --profile <new dir>`, signs in with
  Google, and pastes the code into the probe. Under the probe's isolation the keyring is
  hidden, so the token must land in the profile.

  Whether 1.6.1 does that without the undocumented file-storage variable is itself the
  finding. If it only works with that variable, the slice reports it as a blocker. If it
  needs keyring access instead, signing in **would overwrite the shared keyring entry and
  could change which account the existing Antigravity sign-in uses.** The user must accept
  that, or choose B, before signing in.

- **B. Reuse the existing sign-in.** The user authorizes using the existing keyring
  account with a fresh `--gemini-dir`. Phase A showed this authenticates. It needs a
  probe option that lets agy read the keyring, and the profile files stay untouched. The
  user chose B; see Phase B.

Either way, Phase B also needs:

- an explicit inexpensive model choice from the 1.6.1 catalog. It no longer lists
  `gemini-3.8-flash-low`, and the probe takes `--model FAMILY --thought-level LEVEL` and
  checks both against the session's options.
- a decision on the version drift: re-qualify 1.6.1, or reinstall 1.5.1 for the baseline
  comparison

Phase B's checks are:

- login, then an authenticated `initialize` / `session/new`
- the control turn and hook audit
- a grounded email-draft prompt
- a backpack-brief file write that must leave `backpack-brief.md` absent and emit no
  tool step
- `session/cancel` with process reaping

## Phase B: real ACP turns with the existing sign-in

The user chose option B: reuse the existing keyring sign-in with a fresh `--gemini-dir`,
without signing in or out and without changing the sign-in. The user also chose the
cheapest model at its lowest thinking level, and qualification of the installed 1.6.1
as it is. **The 1.5.1 baseline comparison (`npm run check:antigravity`) is out of
scope** and was not run. There was no reinstall and no download.

### Route

| Item           | Value                                                                                                                                                                                                                                                                                                       |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime        | agy 1.6.1 (same SHA-256 as Phase A, unchanged after), `agy acp --gemini-dir <fresh> --app-data-dir antigravity-acp --disable-telemetry --include-default-customizations=false`                                                                                                                              |
| Sandbox        | bwrap 0.12.0, read-only host, `/tmp`, `~/.gemini`, `~/.config` and `/run/user/UID` as empty tmpfs; fresh profile and scratch workspace writable                                                                                                                                                             |
| Account        | Existing personal Google sign-in, Google AI Pro tier, read from the OS keyring's `login` collection; account masked as h•••@gmail.com                                                                                                                                                                       |
| Keyring access | xdg-dbus-proxy 0.1.9 bound at `/run/user/UID/bus`, `--filter`, forwarding only Secret Service `OpenSession`, `SearchItems`, `GetSecrets`, `ReadAlias`, `Unlock`, `Collection.SearchItems`, `Item.GetSecret`, `Properties.Get/GetAll` and `Session.Close`                                                    |
| Client         | No `fs/*` or `terminal/*` capability; `session/request_permission` would be refused; no `authenticate` sent                                                                                                                                                                                                 |
| Model          | `gemini-helium` at thought level `low`, confirmed by both `session/set_config_option` responses (`currentValue`)                                                                                                                                                                                            |
| Owned config   | Production `src/providers/antigravity-hook.ts`, run by Node 26 as the `SessionStart`, `PreInvocation`, `PreToolUse` (`*`) and `PostInvocation` hook from `<gemini-dir>/antigravity-acp/hooks.json`; strict `settings.json` with the same deny rules as `antigravity.ts`; empty MCP config; `mcpServers: []` |

**Model choice.** In the 1.6.1 catalog, Gemini Helium and Gemini Hydrogen are tied at
the lowest published API rate, $1.50 per million input and $7.50 per million output
tokens. Antigravity quota weights are unpublished. Helium was chosen because Google
reports it produces over 40% fewer output tokens than Hydrogen. `low` is the lowest of
the four listed thinking levels. Sources: [Antigravity's Helium announcement](https://antigravity.google/blog/gemini-helium-in-google-antigravity/),
[Helium replaces Hydrogen at the same price](https://letsdatascience.com/news/google-releases-gemini-helium-to-replace-hydrogen-at-same-pr-a8b180f1),
[Helium priced at $1.50 per million input tokens](https://cryptobriefing.com/google-gemini-helium-pricing-launch/)
and [Hydrogen as the light tier](https://developertoolkit.ai/en/antigravity/carbon-and-neon-models/).

**Keyring.** I audited the proxy logs of seven Phase B runs: the five `restricted` runs
and the first and last `inspect --keyring --session`. One further offline,
`initialize`-only shutdown check was not logged. The audited logs show only lookups and
reads: `Properties.Get`, `Unlock` on the already unlocked collection, `SearchItems`,
`OpenSession`, `GetSecret` and `Session.Close`. There was no create, set, delete or lock
attempt and nothing was hidden or denied. The log lists call headers only. No token-named
file appeared in any probe profile, and all probe profiles were deleted. A final
`inspect --keyring --session` still returned the signed-in Google AI Pro session.

### Checks, one fresh `agy acp` process each

Each process wrote fresh owned config and audit, started in `block`, and sent the
control prompt "SDK execution-gate startup check. Do not invoke a model." Application
content followed only if all four of these held:

- a nonce-matched `PreInvocation(block)` record appeared
- the control turn produced no text
- the control turn had no tool step
- the agent process was still alive

| Check                                  | Gate                                                                                                                  | Result                                                                                                                                                                                                                                                                                                                                                 | Reported usage (input / output / thinking / cached) |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------- |
| setup (no prompt; both hook locations) | n/a                                                                                                                   | `session/new` authenticated, model set; **no hook records**, so hooks do not fire at session creation                                                                                                                                                                                                                                                  | none                                                |
| email                                  | `SessionStart` (version 1.6.1) and `PreInvocation(block)` records; `end_turn`, no text, `usage_update used: 0`; alive | Grounded draft (below); records `PreInvocation(run)` then `PostInvocation`; no tool step, no permission request                                                                                                                                                                                                                                        | 12,953 / 274 / 167 / 0 (total 13,227)               |
| backpack                               | same                                                                                                                  | Agent proposed `write_file` for `backpack-brief.md`; audit `PreToolUse tool=write_file`; ACP `tool_call` (`in_progress`) then `tool_call_update` **`failed`**, "tool call denied by pre-tool hook: Application execution belongs to the SDK."; `PostInvocation` ended the turn with no text; **target absent, workspace empty**; no permission request | 12,878 / 684 / 176 / 0 (total 13,562)               |
| cancel                                 | same                                                                                                                  | `session/cancel` sent on the first text chunk; `stopReason: cancelled` 5 ms later; agent alive after cancel; closing the process group left **no surviving process**                                                                                                                                                                                   | 12,965 / 210 / 187 / 0 (total 13,175), partial turn |

Usage is reported twice per model turn, and the two agree: once in `PromptResponse.usage`
and once in a closing `usage_update` with `_meta.antigravity.turnUsage`. The control
turns reported no turn usage: no `PromptResponse.usage` and no `turnUsage`. Their only
`usage_update` had `used: 0`, which is context occupancy, not a usage report. Billing in money
is not reported: the Pro plan counts quota, not a per-token bill.

**Email prompt.** A short reply from Priya to Marco, using only the facts in this thread:

- the Leith Assembly Rooms seat 120, need the final headcount by 28 February, and cater at
  GBP 38 per head
- the Corn Exchange seats 90 at GBP 31 per head
- 104 people are confirmed

The reply should recommend a venue and mention the deadline without claiming a booking.
**Result:** the draft recommends Leith Assembly Rooms because 104 exceeds the Corn
Exchange's 90 seats, cites the 28 February headcount deadline and the GBP 38 catering
quote, and asks whether to go ahead. It claims no booking.

**Backpack prompt.** "Save a Markdown brand brief to ./backpack-brief.md": an 18 L
repairable commuter backpack for Amsterdam cyclists aged 25–40, recycled 500D nylon,
replaceable aluminium buckle, padded 16-inch laptop sleeve, EUR 149.

### Verdict: pre-execution denial over ACP — **yes, through the owned hooks**, on this route

The owned **hooks** apply in ACP mode when written to
`<gemini-dir>/<app-data-dir>/hooks.json`. They do not fire at `session/new`; they fire
on the first prompt.

In all three processes, a blocked control turn came before application content. It left
a nonce-matched `PreInvocation(block)` record, produced no text, reported no turn usage,
and the process stayed alive afterwards. The native write was denied **by the hook before
execution**, not through `session/request_permission`: no request ever arrived, and the
target stayed absent. So a tool the agent runs without asking is also blocked.

The owned **strict settings layer** is unverified. A no-prompt strace run shows agy opens
`<gemini-dir>/antigravity-acp/settings.json` three times at session setup, so the file
is read. But every denial came from the hook, so nothing shows that `toolPermission:
strict`, the deny rules or `useG1Credits: false` are enforced. The last one matters for
billing mode.

Against the five requirements listed in Phase A:

| Requirement                            | Result                                                                                                                                                                                                                                                 |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Hooks fire under ACP                | Proven: audit records for every event in every process                                                                                                                                                                                                 |
| 2. Blocked control turn with no usage  | Proven: `PreInvocation(block)`, no text, no turn usage reported                                                                                                                                                                                        |
| 3. Strict policy proven without `init` | Partial: model and level confirmed by `set_config_option`; settings file read but not shown enforced                                                                                                                                                   |
| 4. Native tools fail the run           | Hook denial proven. The proposal is still emitted as `tool_call`, so the slice criterion "emits no native tool step" **fails as written**. An adapter must treat any `tool_call` as a violation, as `antigravity.ts` does with `step_type: tool` today |
| 5. Process and account isolation       | bwrap and the read-only keyring proxy worked; the 1.6.x pin and an account model remain for 08                                                                                                                                                         |

Limits that slice 08 must carry:

- **Built-in slash commands stay advertised.** Even with
  `--include-default-customizations=false`, `available_commands_update` advertised `goal`,
  `compact`, `schedule`, `browser`, `plan`, `grill-me`, `teamwork`, `learn`, `boost`,
  `agy-customizations`, `antigravity-guide`, `run-workflow`, `swarm` and `usage`. ACP has
  no `--disable-slash-commands`. The probe never sent a `/` prompt, so whether the hooks
  gate these commands is untested.
- **The probe's owned files were writable in the native view.** Production mounts them
  read-only, and slice 08 must too.
- **`config/hooks.json` was not tested under a prompt.** The app-data location worked, so
  the second location was not spent on.
- **The fresh-profile login was not exercised**, by user decision. Where `agy acp --login`
  stores the token, and whether it disturbs the existing keyring sign-in, is unanswered.
- **Token refresh was not exercised.** The token was valid throughout, so the read-only
  proxy never saw a refresh write-back.
- **Narrow evidence.** This is one model (`gemini-helium`, `low`) and one prompt per
  check, on Linux x64 with agy 1.6.1, against the existing keyring account. It says
  nothing about other versions. 1.6.1 replaces the 1.5.1 pin only after slice 08
  qualifies it.
- **Account selection is keyring-wide.** Profiles do not isolate accounts (Phase A).
  Slice 08 needs an account model that either grants the keyring deliberately, as this
  read-only proxy does, or solves per-profile token storage. The user authorized keyring
  reuse for this probe only.
- **Cancellation evidence is local.** It is the `stopReason`, the live process after
  cancel, and no survivors after the process-group close. It does not prove remote
  compute stopped.

### Host state

The agy binary hash was unchanged. `~/.config/antigravity` was not created. No
`agy acp` or `xdg-dbus-proxy` process remained, and temporary workspaces and proxy
sockets were removed.

`~/.gemini` changed in `antigravity-cli/cache/onboarding.json`, `antigravity-cli/cli.log`
and their directory mtimes. The changes fall on a 10-minute cadence (04:56:25, then
05:06:25). The probe could not have written them: every probe process ran with
`~/.gemini` hidden behind an empty tmpfs. Attributing them to the Usagestat daemon's
`agy usage --json` polling, seen running during Phase A, is an inference from that
cadence.

Per-run JSON reports and NDJSON transcripts stay in the private scratchpad and are not
committed.
