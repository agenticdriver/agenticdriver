# Managed provider runtimes

On Linux x64 hosts AgenticDriver can keep its own private copy of a vendor CLI,
current with the vendor's latest release. It never touches the CLI installed on the
machine: that copy keeps its own version, updater and accounts.

| Kind          | Vendor release channel                                                    | Verified against                                              |
| ------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `codex`       | GitHub's latest `openai/codex` release, the `codex-package` musl archive   | the release API's SHA-256 digest and size                     |
| `claude-code` | `downloads.claude.ai/claude-code-releases/latest` and its `manifest.json`  | Anthropic's release-key signature over the manifest, then its SHA-256 and size |
| `antigravity` | Google's Antigravity updater manifest                                     | the manifest's SHA-512                                        |

The Antigravity copy is not used by connections yet. The live Antigravity adapter
drives `agy` 1.5.1 through print mode and accepts only that version, so a current
managed copy cannot serve it. Install, update and checks work so that the ACP
adapter has a runtime when it goes live.

Choose the execution host first: a remote installation happens on that host. In
**Add provider**, install the runtime, then choose **Use this copy**. The
connection stores the path of the *active* copy, so later updates reach it without
editing settings. Installation never signs in, configures a provider, runs a model
or grants application access.

## Install, check, activate

1. Read the version, URL and checksum from the vendor's channel over
   certificate-verified HTTPS. Redirects are followed only to listed origins.
2. Check the free space, download into a private staging directory, and verify the
   byte count and checksum before anything is extracted or run.
3. Run the [checks](#what-the-checks-prove).
4. Move the version into its own directory and make it active in one atomic step.

If any step fails, the version that was active stays active and the reason is shown.
The previous version is kept for **Roll back**. Older versions are deleted once no
process of the host user runs from them. A run keeps the version it started with.

AgenticDriver runs every vendor CLI with the vendor's own updater turned off
(`DISABLE_UPDATES` and `DISABLE_AUTOUPDATER` for Claude Code,
`AGY_CLI_DISABLE_AUTO_UPDATE` for Antigravity; the Codex app-server has no updater).

Runtime files live beside the host's private configuration:

```text
provider-runtimes/
  state.json
  codex/active -> 0.179.0
  codex/0.179.0/
```

File hashes are recorded at installation. They are checked again after a restart and
whenever a file's metadata changes. The host needs `tar`, and free space for the
download and its extracted files; the largest vendor release needs about 1 GiB.

## Updates

Automatic updates are **on** by default for a managed copy and can be turned off for
each one. The host looks for a new release every 30 minutes, for installed runtimes
only. It installs one when all of these hold:

- the release has been the vendor's latest for a full day, as seen by this host;
- no run is in progress;
- it is newer than the active version, and is not one you rolled back from.

A failed automatic update is tried once more a day later, then left alone until a
newer release appears. **Update now** skips the wait and these limits.

**Repair.** When a run fails because the CLI is too old or its protocol does not
match (`CLI_UPGRADE_REQUIRED` or `INVALID_CLI_OUTPUT`) and that connection uses a
managed copy, a newer release is installed at once. The failed run is never replayed,
because it may have had effects. Rate limits, sign-in and network failures never
start an update. Turning automatic updates off turns repair off too.

A CLI installed on the machine is never updated by AgenticDriver. It must pass the
same checks; otherwise its runs fail with `CLI_UPGRADE_REQUIRED` and the advice to use
the managed copy.

## What the checks prove

The checks replace exact version pins. They send nothing to a model and use an empty
temporary home, so they cannot see an account. Known-broken versions and versions
below the first qualified one (Codex 0.157.0, Claude Code 2.1.282, Antigravity
1.6.1) are refused before any check runs.

- **Codex.** Starts the app-server with restricted mode's exact settings, thread and
  turn parameters, once for each model the CLI bundles. The model address is a closed
  local port, so the request goes nowhere; Codex's own trace records what it would
  have sent. The tools in that request may only be the documented utilities (the
  JavaScript cell and its `wait`, the clock, and asynchronous messages to the user).
  Codex's MCP inventory must be empty, or with application tools on hold exactly the
  owned server and tool; that pass uses one model. A control pass with an
  environment must show the shell and patch tools, which proves that the check can
  see them. A skill planted in the empty home must be found by Codex and yet never
  appear in a request, even when the prompt names it. Reading the trace needs Node 22.15 or newer; on older releases the check
  fails and names the reason.
- **Claude Code.** Starts the pinned Agent SDK against the binary and requires the
  inventory every run requires: no built-in tools, commands or memory files, and no MCP
  server but the owned one. A control pass with a built-in tool, a memory file and
  commands enabled must show them.
- **Antigravity.** Sends ACP `initialize` inside the sandbox that hides the keyring,
  and requires protocol version 1 and an agent version that matches the binary.

They run once for each executable and again when its file changes. The gates inside
every run stay in place and still fail closed.

**They cannot prove**, without a prompt:

- that the account can sign in, has allowance, or may use a model;
- the tools of a model that only the signed-in account's catalog lists: Codex decides
  part of the inventory from per-model data, and only bundled models are checked;
- tools that Codex offers only inside the JavaScript cell. They are not in the request;
  the settings that remove them are proven by their effect on the listed tools and on
  the MCP inventory;
- account or organization policy that arrives after sign-in;
- the format of streamed answers and usage, and that a tool proposal, denial or
  cancellation behaves as expected. Every run's parser fails closed on these;
- that Codex asks for approval in sandboxed and on-device mode, and that its own sandbox holds. The
  check does confirm that Codex accepts and activates the permission profile that hides
  the account from its commands. For Claude Code it confirms that a sandbox is demanded
  (without its tools, Claude Code must refuse to start), not what that sandbox denies;
- for Antigravity, everything after `initialize`, including its hook gate.

## Management contract

Discover `provider-runtimes` in the authenticated protocol features. The feature
and `POST /v1/management/runtimes` require the separate `manageProviders` grant.
Execution access alone does not permit installation.

| Client                  | Operation                              |
| ----------------------- | -------------------------------------- |
| TypeScript / JavaScript | `client.providerRuntime(request)`      |
| Python sync / async     | `client.provider_runtime(request)`     |
| Go                      | `client.ProviderRuntime(ctx, request)` |
| Rust blocking / async   | `client.provider_runtime(&request)`    |

```json
{"action":"status","kind":"codex"}
{"action":"check","kind":"codex"}
{"action":"install","kind":"codex"}
{"action":"update","kind":"codex"}
{"action":"rollback","kind":"codex"}
{"action":"configure","kind":"codex","automaticUpdates":false}
{"action":"cancel","kind":"codex","id":"<attempt UUID>"}
```

`status` reads local state only. `check` asks the vendor for the latest release and
installs nothing. `install` does nothing when a version is active; `update` replaces
the active version. Callers cannot supply a URL, version, command or path.

`install`, `update` and `rollback` acknowledge scheduling; poll `status`. Responses
have `{ "version": 2, "runtimes": [...] }` with the one requested runtime:

- `active`: its `version` and host-local `binary` path. It is present only when the
  files passed their integrity check;
- `previous`: the version **Roll back** returns to;
- `latest`: the vendor's latest `version`, and `since` when this host first saw it;
- `checkedAt` and `automaticUpdates`;
- `attempt`: the last installation, update or rollback in this host process, with its
  `phase` (`downloading`, `verifying`, `checking`, `installed`, `failed` or
  `cancelled`), byte counts and, when it failed, an `error`;
- `error`: a problem with the store itself.

`canCancel` is caller-specific: cancellation belongs to the credential that started
the attempt. Automatic attempts belong to the host. A transport disconnect does not
cancel an acknowledged attempt; explicit cancellation or a graceful shutdown does.

The shared provider panel exposes the same actions through
`{ "action": "runtime", "request": ... }`. In consuming applications, mount the panel
behind their existing settings authorization and CSRF checks.

## Recovery

| Code                       | Meaning and next step                                                                                           |
| -------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `RUNTIME_DOWNLOAD_FAILED`  | The vendor's channel or download failed, or redirected somewhere unlisted. Check the host's network and retry.   |
| `RUNTIME_INTEGRITY_FAILED` | A checksum, signature or size did not match. Nothing was installed.                                             |
| `RUNTIME_CHECK_FAILED`     | The new version failed a check. The message names the control; the active version did not change.                |
| `RUNTIME_STORAGE_REQUIRED` | Not enough free space. The message gives the amount needed.                                                     |
| `RUNTIME_DAMAGED`          | The active copy changed after installation. **Update now** or **Roll back** replaces it.                         |
| `RUNTIME_BUSY`             | Another attempt or host process holds `.install-lock`.                                                          |

If an abrupt crash leaves `.install-lock` or a staging directory behind, stop the
host, confirm no installer is running, and remove only those. Automatic takeover of a
stale lock is deliberately absent. Provider credentials and configuration are separate.

Installations made by RC.3 (`provider-runtimes/codex-0.157.0-linux-x64/`) are not
adopted. A connection that names that path keeps working as a machine-installed CLI;
install the managed runtime and select it to receive updates.

The [slice 12 real check](validation/provider-harness-12-2026-12-22.md) records an
install, update, rollback and restricted runs on Prometheus. The earlier
[RC.3 qualification](validation/managed-runtime-2026-09-30.md) is historical.
