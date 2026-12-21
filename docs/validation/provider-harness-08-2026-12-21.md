# ACP adapter, account-free checks — 2026-12-21

Slice 08 of the [provider-harness plan](../../specs/provider-harness/slices/08-acp-adapter-antigravity-cutover.md),
first pass. It covers the generic ACP client and adapter (`src/providers/acp.ts`), the
data-only registry (`acp-registry.ts`), the Antigravity entry's owned-hook policy
(`acp-antigravity.ts`) and ACP sign-in on the setup method contract (`acp-sign-in.ts`).

The user was away, so **no account was used**: no sign-in, no `authenticate`, no
`session/new`, no prompt. The new code past `initialize` (the control-turn gate, the
application turn, cancellation, the login relay against agy and account verification)
has **not run against agy**. Only the seam tests cover it. That is not evidence that the
adapter works.

## What ran against the real agy

- **Host:** the user's Fedora 44 machine, Linux x64, kernel 7.3.8, bubblewrap 0.12.0.
- **Binary:** `~/.local/bin/agy`, `1.6.1`, SHA-256 `93a2c733…9b899a57`, the same binary
  probe 02 qualified.
- **Isolation:** a fresh, empty, `0700` profile in the session scratch area, deleted
  afterwards. Probe 02 found that agy reads the shared OS keyring over
  `/run/user/UID/bus` even without a bus address, and reads `~/.config/antigravity`. So
  `/tmp`, `~/.gemini`, `~/.config` and `/run/user/UID` were hidden, and neither
  `DBUS_SESSION_BUS_ADDRESS` nor `XDG_RUNTIME_DIR` was passed.

| Check                                                     | Route                                                                                  | Result                                                                                                                                                                                                                                                            |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--version` inside the sandbox                            | production `acpVersion` through the owned-hook sandbox (owned files mounted read-only) | `1.6.1`                                                                                                                                                                                                                                                           |
| `initialize`                                              | production `acpHandshake`, which can only send `initialize`                            | `Antigravity ACP Server` `1.6.1`, `protocolVersion: 1`; capabilities as probe 02 recorded (`loadSession`, session resume/close/load/list/fork, `mcpCapabilities.http`, `auth.logout`, `_meta.antigravity` `{ tier, systemPrompt.append, autoReview, turnUsage }`) |
| `initialize` declaring `clientCapabilities.auth.terminal` | probe 02's `inspect` without `--session`                                               | also advertises `terminal-login` (`type: "terminal"`, `args: ["--login"]`)                                                                                                                                                                                        |
| Agent environment                                         | production `acpEnvironment`                                                            | `AGY_CLI_DISABLE_AUTO_UPDATE`, `GEMINI_HOME`, `HOME`, `LANG`, `LOGNAME`, `PATH`, `USER`; no key, token, display or bus variable                                                                                                                                   |
| Profile afterwards                                        | —                                                                                      | only the three empty, `0600` mount points (`antigravity-acp/hooks.json`, `antigravity-acp/settings.json`, `config/mcp_config.json`) plus agy's own `antigravity-acp/log/` file. The read-only mounts kept agy from writing the owned files.                       |
| Processes afterwards                                      | —                                                                                      | no `agy` process survived                                                                                                                                                                                                                                         |

## Findings

- **Every advertised method is untyped.** `oauth-personal`, `gemini-api-key` and
  `agent-platform` have no `type`, so under ACP they are `agent` methods. None is an
  `env_var` method, and none names the variable an API key would use. The registry
  therefore permits no credential injection for Antigravity, and `gemini-api-key` is not
  offered.
- **`terminal-login` appears only when the client declares terminal auth.** The adapter
  does not declare it at run time. Sign-in launches `--login` from registry data instead.
- **`oauth-personal` is not permitted.** Through `authenticate` it can open a browser on
  the host, which would bypass the user's consent.
- **The owned files mount read-only over the private profile without bubblewrap creating
  host paths.** The policy writes empty mount points first, and only into the private
  profile.

## Pending (needs the user or an account)

- Where a fresh-profile `agy acp --login` stores its token, which stream prints the URL,
  the prompt format and the exit code. Until then, the login relay scans stdout and
  stderr for the first `https://accounts.google.com` URL.
- Whether the strict settings layer is enforced.
- The account model (see [choices.md](../../specs/provider-harness/choices.md)). With the
  keyring hidden, a run fails closed to `CLI_AUTH_REQUIRED` unless the profile itself
  holds a sign-in.
- The real qualification on the new owner: the blocked zero-usage control turn, the
  email task, a rejected native write (which must now fail the run at the first
  `tool_call`), and cancellation cleanup.
- Whether the hooks gate a built-in slash command. The adapter never sends a prompt that
  starts with `/`.
