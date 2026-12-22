# Provider sign-in

The desktop and shared provider panel can guide **Codex** and **Claude Code**
sign-in on a connected local or remote host. The official native runtime signs in,
exchanges the code and stores the credentials. AgenticDriver receives a device code
or a sign-in link and the verified account's metadata; it does not extract provider
tokens or browser cookies.

Codex device sign-in is included in SDK and desktop RC.2; Claude sign-in is later
source. Other native providers retain their existing-session setup until their own
integration is qualified. API keys use the write-only host credential store. Hosts can
also offer [managed CLI copies](provider-runtimes.md), so nothing has to be installed
by hand before sign-in.

## Existing sign-in or a separate account

**Add provider** offers both, and you can add the same provider several times:

- **Use the existing sign-in on this host** uses the account the CLI is already signed
  in to.
- **Add a separate account** starts a new sign-in in its own private profile, a
  `CODEX_HOME` or `CLAUDE_CONFIG_DIR` that only this connection uses. It never changes
  the host's own sign-in.

One [managed CLI copy](provider-runtimes.md) serves every profile. An application can use
a new connection only after you grant it to that application.

### When an account reaches its limit

A run on an exhausted account fails with `RATE_LIMITED`. The error carries `resetsAt`
when the vendor reported a reset time, and `alternatives`: the ids of the caller's other
granted connections for the same provider that accept the same request. The
[panel](provider-panel.md#usage-limits-and-switching) shows what each has left and
offers **Switch**.

Switching is always a person's action and applies to the next run. AgenticDriver never
switches, rotates or pools accounts, has no setting for it, and never sends the failed run
again. An API-key connection for the same provider is listed too, marked as billed per use.

To continue a conversation on the other account, start a
[session](sessions.md#visible-history-and-provider-state) there with the first one's
visible history. Native session state stays with its account.

Accounts must be your own. Vendors differ on several accounts, so check their terms.

## Connect a Codex account

1. Select the intended host, then **Add provider → Codex → Add a separate ChatGPT account**.
2. Name the connection. In **Advanced settings**, select another Codex
   executable if the host's `codex` command is not the one to use. Hosts advertising
   managed runtimes also offer **Install Codex**, then **Use this copy**,
   without a terminal installation.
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

## Connect a Claude account

Sign in with your own account, on a host you own.

1. Select the host, then **Add provider → Claude Code → Add a separate Claude account**.
   **More ways to connect** holds single sign-on, an Anthropic Console account and
   API keys. A Console account bills that organization's API usage, not a subscription.
2. Choose **Start sign-in**. The host starts the unmodified `claude auth login` in a new
   private profile, and the panel shows the link Claude Code printed.
3. Open the link, sign in on Anthropic's page, and copy the code it shows.
4. Paste the code and choose **Submit code**. The host writes it to Claude Code once.
   A code that Claude Code refuses ends the attempt; start again for a new one.
5. After `claude auth status` verifies the account, check it and choose **Confirm
   account**.

The panel shows links on `claude.ai`, `claude.com`, `platform.claude.com` and
`console.anthropic.com` only. The host opens no browser of its own: Claude Code would
send that browser to a local callback port, which a remote user cannot reach. The host
needs Linux x64, `usage.hostId` and the optional Agent SDK peer, as Claude runs do.

**Or sign in from a terminal on the host.** This needs no panel, and suits a host you
reach by SSH:

```sh
mkdir -m 700 -p ~/.local/share/agenticdriver/claude-work
CLAUDE_CONFIG_DIR=~/.local/share/agenticdriver/claude-work claude auth login
```

Then add Claude Code with its existing sign-in, and set that absolute path as the
**Account directory** under **Advanced settings**. Leave `HOME` alone: Claude Code keeps
some sign-ins in the OS keychain, which a changed home would hide.

**Where this may be offered.** Only in the host owner's own management panel or
desktop. Never put Claude sign-in in a consumer application's interface: Anthropic does
not permit third-party products to offer Claude.ai login. AgenticDriver draws no login
form and never sees a password or token, but relaying the one-time code from a remote
panel is our own reading of those terms. **Compliance review point:** recheck it
against Anthropic's current terms before any public release that offers it.

## What every sign-in does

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
advertises `codex-device` (`device-code`). Claude Code advertises
`claude-subscription`, `claude-sso` and `claude-console` (`browser-code`). The host rejects a method ID it has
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

A sign-in attempt lasts at most 15 minutes, matching the native Codex flow.
This is credential expiry, **not an inference deadline**. No run, tool or idle
timeout is introduced. At most four attempts are pending per host and two per
caller; the host retains at most 32 process-local receipts. Listing metadata
does not start sign-in, refresh provider credentials, or cancel model runs.

Graceful host shutdown, cancellation, expiry and failed setup stop the owned
process and remove its unpublished profile. Confirmed profiles remain private
under `provider-accounts/<kind>-*` and the committed provider configuration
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

Antigravity keeps one sign-in for the whole computer in the OS keyring unless
`AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` is set. AgenticDriver sets it for each profile.
Google does not document that variable, so a sign-in succeeds only if the profile itself
then holds an account file. Only its existence is checked; it is never opened.

No ACP method is offered yet. The handlers exist, but Antigravity keeps its current
adapter until the ACP owner passes its real qualification.

## Qualification

The native contract follows the pinned official
[Codex account processor](https://github.com/openai/codex/blob/rust-v0.157.0/codex-rs/app-server/src/request_processors/account_processor.rs)
and [device authentication implementation](https://github.com/openai/codex/blob/rust-v0.157.0/codex-rs/login/src/device_code_auth.rs).
`account/login/completed` alone is insufficient: the SDK performs a separate
native `account/read` before offering confirmation.

The Claude flow follows the output of `claude auth login` as
[observed on 2026-12-22](validation/provider-harness-05-2026-12-22.md). A zero exit alone
is insufficient there too: `claude auth status --json` must report the account from the
new profile.

The [dated validation record](validation/provider-sign-in-2026-09-26.md) describes
historical checks. Its simulated issuer and native harness were removed. New sign-in
qualification must use the selected provider's actual account flow; saved native
sessions can be inspected without signing out or creating another account.
