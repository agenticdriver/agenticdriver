# Antigravity ACP probe, Phase A: 2026-12-21

Slice 02 of the [provider-harness spec](../../specs/provider-harness/slices/02-antigravity-acp-probe.md),
Phase A only: the version and flag inventory, an `initialize` handshake against a fresh
private profile, and a source reading of whether today's owned execution gate carries
over to ACP. There were no prompts and no model calls. Production code and
`package.json` did not change. Phase B (login, an email draft, a refused file write,
cancellation) needs account authorization and has not run.

Probe: [`scripts/probes/antigravity-acp.ts`](../../scripts/probes/antigravity-acp.ts), a
hand-rolled stdio JSON-RPC client that advertises `fs.readTextFile: false`,
`fs.writeTextFile: false` and `terminal: false`. Node 26 runs it directly with
`node scripts/probes/antigravity-acp.ts …`. The worktree has no `node_modules`, so
`npx tsx` would fetch from the network. `agy` runs under bwrap on a read-only host: only
the fresh profile and a scratch workspace are writable, and `/tmp`, `~/.gemini`,
`~/.config` and `/run/user/UID` are empty tmpfs mounts.

Phase A never sends `authenticate`, because with `oauth-personal` it can start a browser
sign-in. Sign-in goes through `agy acp --login`. Phase B's `restricted` command then
calls `authenticate` before `session/new`, as T3 Code does, so the agent uses the
profile's stored sign-in.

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

## Phase B: what is needed from the user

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
  probe option that leaves `/run/user/UID` visible, and the profile files stay untouched.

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
