# Provider sign-in

The desktop and shared provider panel can guide **Codex device-code sign-in** on
a connected local or remote host. The official native runtime exchanges and
stores credentials. AgenticDriver receives a device interaction and verified
account metadata; it does not extract provider tokens or browser cookies.

Codex device sign-in is included in SDK and desktop RC.2. Other native providers
retain their existing-session setup until their own integration is qualified. API
keys use the write-only host credential store. Post-RC.2 source also offers
[managed Codex installation](provider-runtimes.md) before sign-in on supported
hosts.

## Connect an account

1. Select the intended host, then **Add provider → Codex → Sign in with ChatGPT**.
2. Name the connection. In **Advanced settings**, select the qualified Codex
   **0.157.0** executable if the host's `codex` command is a different version.
   Hosts advertising managed runtimes also offer **Install Codex 0.157.0**, then
   **Use for this connection**, without a terminal installation.
   The host currently needs Linux x64 and a persistent `usage.hostId` in its
   configuration. CLI bootstrap and desktop-created hosts supply that identity.
3. Choose **Start sign-in**, open the official ChatGPT device page, and enter the
   displayed code. The account must permit Codex device-code authentication.
4. Return to the panel. After Codex completes sign-in and a fresh `account/read`
   verifies the account, inspect the displayed identity and choose **Confirm
   account**. **Cancel sign-in** stops only this attempt.

The browser opens `https://auth.openai.com/codex/device`; no callback listener
or SSH port forwarding is needed for this method. For remote hosts, the app's
backend still needs a reachable, certificate-verified HTTPS connection to the
host. Metadata polling keeps the same attempt visible when the panel refreshes.

A separate private account directory is created for every attempt. Existing
shared CLI accounts are never signed out or replaced. Confirmation adds a new
provider instance with the reviewed account ID; leaving that ID blank in the
panel generates a stable one. New instances allow all explicitly selected
models unless an override was supplied. Existing application grants remain
unchanged. Account verification does not imply quota, model availability or live
model qualification, and no model prompt is sent by this workflow.

## SDK contract

Discover `provider-setup` in `client.protocol().features` and the sign-in
methods in `management.providerDefinitions`. Both require `manageProviders`.
A sign-in method has credential owner `native-runtime` and interaction
`device-code` or `browser-code`; `start` names it by its method ID. Codex
advertises `codex-device` (`device-code`). The host rejects a method ID it has
no handler for. The definition is setup metadata, not proof that the executable
is installed or the account can authenticate. Hosts without the feature omit
the sign-in methods; the panel hides them.

| Language              | Operation                            |
| --------------------- | ------------------------------------ |
| TypeScript            | `client.providerSetup(request)`      |
| Python sync / async   | `client.provider_setup(request)`     |
| Go                    | `client.ProviderSetup(ctx, request)` |
| Rust blocking / async | `client.provider_setup(&request)`    |

Every operation uses `POST /v1/management/setup`. Typed `ProviderSetupRequest`
and `ProviderSetupSnapshot` contracts are provided in each package.

```ts
const settings = await client.management();
const started = await client.providerSetup({
  action: "start",
  revision: settings.revision,
  method: "codex-device",
  provider: {
    kind: "codex",
    id: "codex-work",
    name: "Work account",
    accountId: "work-account",
    binary: "/absolute/path/to/qualified/codex",
  },
});
const id = started.attempts[0].id;
const status = await client.providerSetup({ action: "status", id });
// Display status; only offer confirmation after phase === "ready".
// On the user's confirmation:
await client.providerSetup({ action: "accept", id });
// Or, while pending:
// await client.providerSetup({ action: "cancel", id });
```

`{ action: "list" }` returns only this credential's attempts. All responses have
`{ version: 2, attempts: [...] }`; there is no version 1 compatibility. Single-attempt operations return exactly one
matching attempt; clients reject mismatched provider/account/revision or attempt
IDs. A setup attempt contains:

- Opaque ID, provider/account IDs, name, method and starting configuration revision.
- `starting`, `waiting`, `verifying`, `ready`, `succeeded`, `failed`, `cancelled`
  or `expired` phase, with creation/update/expiry timestamps.
- While waiting, one interaction, discriminated by `type`:
  - `device-code`: the official verification URL and the code to enter there.
  - `browser-code`: an HTTPS `url` to open. The vendor page then shows a one-time
    code that the user pastes back with `submit`. The host only publishes a URL
    whose origin the method allowlists.
- `submit { id, code }` is the only write-only action. It is accepted once, only
  while the attempt is `waiting` on a `browser-code` interaction, and only from
  the attempt's caller. The attempt then moves to `verifying`. The code goes to
  the native runtime and never appears in snapshots, errors, receipts, audit or
  logs. `device-code` attempts reject `submit`.
- After native verification, account email when reported, plan and optional
  native account ID. `ready` still requires explicit acceptance.
- Fixed public error codes/messages on failure, without native diagnostics.

The shared panel bridge forwards `{ action: "setup", request }` and includes
optional `setup` in its snapshot. Device codes and account metadata stay in
memory; they are not model preferences or browser storage. Backend routes must
retain the consuming application's existing settings authorization, CSRF
protection, no-store responses and body-log redaction.

## Ownership and lifecycle

The host binds each attempt to the authenticated principal and the exact
transport credential. Another administrator, a rotated credential, or a forged
caller field cannot inspect or complete it. Applications that deliberately share
one service credential also share that setup caller; use separate management
connections when users must not share interactions.

The provider/account/method and revision are immutable. Existing provider IDs
cannot start replacement sign-in. A host configuration change invalidates a
pending attempt. Confirmation checks the original revision again through the
normal atomic configuration writer. A replay of acceptance or cancellation is
rejected. Call `status` to reconcile a lost acceptance response; do not blindly
retry the mutation.

Each method plugs into the same host-owned attempt lifecycle. The method runs
the vendor's native login; the host keeps caller binding, expiry, revision
checks, cancellation and the per-attempt private directory. Methods may choose a
shorter lifetime, never a longer one.

The Codex device authentication lifetime is 15 minutes, matching the native flow.
This is credential expiry, **not an inference deadline**. No run, tool or idle
timeout is introduced. At most four attempts are pending per host and two per
caller; the host retains at most 32 process-local receipts. Listing metadata
does not start sign-in, refresh provider credentials, or cancel model runs.

Graceful host shutdown, cancellation, expiry and failed setup stop the owned
process and remove its unpublished profile. Confirmed profiles remain private
under `provider-accounts/codex-*` and the committed provider configuration
references them. The native runtime owns subsequent credential refresh.
Attempts do not resume after a process crash. A crash can leave an unreferenced
private profile; reconcile it against the host configuration with the host
stopped before removing it. Shared or confirmed profiles must be preserved.

## Native account changes

A sign-in or sign-out made outside AgenticDriver, such as `codex logout` in a
terminal, shows up in `agenticdriver status` without a host restart. Discovery
watches only the existence and modification time of `auth.json` in the
account's `CODEX_HOME`; it never opens the file. A change discards the cached
discovery result.

## App identification

Native runtimes see AgenticDriver through their documented client
identification. Codex `initialize` reports `clientInfo` with the installed SDK
version.

## Agent Client Protocol methods

ACP agents map onto this contract as follows:

- `env_var` methods use the existing `api-key` and `secret-reference` methods.
  Exactly that one variable is injected.
- `agent` methods drive ACP `authenticate` through a sign-in attempt that has no
  interaction.
- `terminal` methods, such as Antigravity's `agy acp --login`, run on the host and
  relay only their sign-in URL and the pasted code, as `browser-code`. There is no
  remote terminal. The process gets no display or browser variable, so it cannot
  open the URL itself.

No ACP method is offered yet. The handlers exist, but Antigravity keeps its current
adapter until the ACP owner passes its real qualification.

## Qualification

The native contract follows the pinned official
[Codex account processor](https://github.com/openai/codex/blob/rust-v0.157.0/codex-rs/app-server/src/request_processors/account_processor.rs)
and [device authentication implementation](https://github.com/openai/codex/blob/rust-v0.157.0/codex-rs/login/src/device_code_auth.rs).
`account/login/completed` alone is insufficient: the SDK performs a separate
native `account/read` before offering confirmation.

The [dated validation record](validation/provider-sign-in-2026-09-26.md) describes
historical checks. Its simulated issuer and native harness were removed. New sign-in
qualification must use the selected provider's actual account flow; saved native
sessions can be inspected without signing out or creating another account.
