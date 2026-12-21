# Claude Agent SDK restricted-parity probe — 2026-12-21

Spec slice 01 ([contract](../../specs/provider-harness/slices/01-claude-sdk-restricted-probe.md)).
Question: can `@anthropic-ai/claude-agent-sdk` driving the unmodified pinned Claude
Code 2.1.282 binary enforce today's restricted controls before any application
content is sent?

## Verdict: partial

**Before dispatch: yes.** On Prometheus, SDK 0.3.282 started the pinned binary with
every control `claudeArguments()` passes today. The probe then proved the restricted
inventory through SDK control requests while the prompt was still withheld, in both
text and application-tool (MCP) mode. Every inventory signal had a positive control:
it registered once the matching restriction was lifted. No user message was ever
written to the binary.

**Model-execution checks: not run (blocked).** No Anthropic API credential was found
on either machine, so checks 1–4 never sent their prompts:
- the literature answer
- proposal capture
- refusal of a file write
- cancellation mid-turn

Without them the parity answer is not yet "yes", and slice 06 stays blocked. No
control was weakened, and no other account or billing mode was used in their place.

| Check (slice 01) | Result |
|---|---|
| 1 Text mode: inventory | **Pass, zero-prompt:** no built-in tools, MCP servers, hooks, slash commands, memory or skills; project hook, MCP and CLAUDE.md canaries inert. Each one appears in the unrestricted control |
| 1 Text mode: literature answer | **Not run:** no credential |
| 2 MCP mode: inventory | **Pass, zero-prompt:** exactly the one owned server, `connected`, exposing exactly one tool |
| 2 MCP mode: proposal capture and stop | **Not run:** no credential |
| 3 File-write request refused | **Not run:** no credential |
| 4 Cancellation reaps the process group | **Partial:** in zero-prompt sessions, SDK `close()` ended the CLI (exit 0) and the owned MCP helper. A project-MCP descendant outlived `close()` and needed the group kill. Cancellation mid-turn was not exercised |
| 5 Zero-prompt metadata | **Pass, credential-free:** `initializationResult()` returned account and models with no prompt. A signed-in account shape is unverified |
| `CLAUDE_CODE_ENTRYPOINT` documented? | **No.** Drop it from 06 and use the documented `CLAUDE_AGENT_SDK_CLIENT_APP` |

## Setup

- **Host:** Prometheus over the existing trusted `prometheus` SSH destination. Fedora,
  kernel `7.0.12-201.fc44.x86_64`, Node `24.16.0`.
  - No AgenticDriver host was started, and `agenticdriver-remote-testing.service`
    stayed inactive.
  - Each session used a fresh `/tmp` operation directory. Normal runs removed theirs;
    two early error-path runs left one each, which were removed by hand. The probe now
    cleans up on every path.
- **Binary:** the separately installed official Linux x64 Claude Code **2.1.282**,
  SHA-256 `3afe8535c0cc33f0e24f7b25dab7a1727b8b592196f8496a8bc302ba2161eed3`. This is the
  same digest as November's API-mode qualification. The probe read `/proc/<pid>/exe` of
  every spawned process, and each one was that exact path.
- **SDK:** `@anthropic-ai/claude-agent-sdk` **0.3.282**, whose package declares
  `claudeCodeVersion: "2.1.282"`. It was installed with `--omit=optional` into a private
  probe directory on Prometheus, outside the repository's dependencies, so no bundled
  binary existed. The current latest, **0.3.353**, was also tried; see compatibility
  below.
- **Probe:** [`scripts/probes/claude-agent-sdk.ts`](../../scripts/probes/claude-agent-sdk.ts),
  run under plain Node type stripping. Its production environment, API-home and bridge
  modules came from this branch's `npm run build` output (`dist/`).
- **Billing mode:** API-key route (`--billing api`).
  - Each session got a fresh private `HOME` and `CLAUDE_CONFIG_DIR`, built the way
    `claudeApiEnvironment()` builds them, plus `--bare` and `CLAUDE_CODE_SIMPLE=1`.
  - No key was available, so the home held **no credential**.
  - `initializationResult().account` reported `tokenSource: "none"`,
    `apiProvider: "firstParty"`.
- **Model:** `--model claude-haiku-4-5-20251001` on every spawn.

## Controls: today's `claude -p` against the SDK

The SDK spawn was captured through `spawnClaudeCodeProcess`. Every restricted flag
reached the binary unchanged:

| Today (`claudeArguments()`) | SDK option | Reached the binary as |
|---|---|---|
| `--tools ""` | `tools: []` | `--tools ""` |
| `--strict-mcp-config --mcp-config {…}` | `strictMcpConfig: true`, `mcpServers` | `--strict-mcp-config`, plus `--mcp-config` when a server is configured |
| `--allowedTools mcp__<owned>__<tool>` (MCP) | `allowedTools` | same |
| `--setting-sources ""` (MCP only) | `settingSources: []` | `--setting-sources=` (both modes) |
| `--no-session-persistence` | `persistSession: false` | same |
| `--permission-mode dontAsk` | `permissionMode: "dontAsk"` | same |
| `--permission-prompts none` (MCP only) | `permissionPrompts: "none"` | same (both modes) |
| `--settings {disableAllHooks, autoMemoryEnabled:false, fallbackModel:[], switchModelsOnFlag:false}` | `settings` | same JSON |
| `--model` | `model` | same |
| `--restricted` | none | `extraArgs` → `--restricted` |
| `--disable-slash-commands` | none | `extraArgs` → same |
| `--safe-mode` (text) / `--no-chrome` (MCP) | none | `extraArgs` → same |
| `--bare` (API mode) | none | `extraArgs` → same |
| `--print`, stdin prompt | streaming input | `--input-format stream-json`, prompt withheld |

Six controls have no first-class SDK option and depend on `extraArgs` passing them
through. With an exact SDK pin and the 2.1.282 binary pin, that passthrough is
deterministic. `--setting-sources=` and `--permission-prompts none` now also apply in
text mode, which is stricter than today.

### Environment

The probe read the binary's actual environment names from `/proc/<pid>/environ`.

It ran once with ambient canaries set in its own environment:
- `ANTHROPIC_API_KEY`
- `CLAUDE_CODE_OAUTH_TOKEN`
- `ANTHROPIC_AUTH_TOKEN`
- `DBUS_SESSION_BUS_ADDRESS`

None of them reached the binary.

The binary saw only:
- the `cliEnvironment()` allowlist: `PATH`, `USER`, `LOGNAME`, `LANG`
- the isolated-home overrides: `HOME`, `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`,
  `XDG_*_HOME`, `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_SIMPLE`
- the probe's `CLAUDE_AGENT_SDK_CLIENT_APP`
- two names the SDK injects itself: `CLAUDE_AGENT_SDK_VERSION`, and
  `CLAUDE_CODE_ENTRYPOINT=sdk-ts`. The SDK sets the latter unless the caller
  overrides it.

The owned MCP helper's `env` sets `ANTHROPIC_API_KEY` to empty, as today.

As with today's `claude -p`, the settings JSON and the MCP config go on argv, where
other users on the host can read them through `/proc/<pid>/cmdline`. Neither holds a
secret: the API key travels in the environment, and the helper's bridge token sits in a
`0600` file.

## Inventory before dispatch

The prompt is an async generator that awaits a gate. Each inventory call below finished
before the gate could open. A violation would have kept the prompt withheld for good.

| Signal | Restricted (text / MCP) | Positive control |
|---|---|---|
| `getContextUsage` "System tools" token category (2.1.282 does not fill the per-tool `systemTools` list) | absent / absent | `tools: ["Read"]`: `System tools: 913` |
| `getContextUsage` MCP tools | `[]` / exactly `mcp__agenticdriver_<random>__save_evidence_note` | — |
| `mcpServerStatus()` | `[]` / exactly `agenticdriver_<random>` (`connected`, scope `dynamic`) | unrestricted: project `canary` (`pending`, scope `project`) |
| Project `.mcp.json` canary process | never started | unrestricted: started |
| `supportedCommands()` | 0 | unrestricted: 47 |
| Hooks listing (undocumented control request; evidence only) | 0 events | unrestricted: 2 events |
| Project `SessionStart` hook canary | never fired | unrestricted: **fired during initialization** |
| Memory files (`CLAUDE.md` in the working directory) | 0 | unrestricted, without `CLAUDE_CODE_SIMPLE`: 1 file (`Memory files: 18` tokens) |
| Skills | none | — |

The unrestricted control kept the same empty home and `tools: []`. It loaded
`settingSources: ["project"]`, and dropped the restriction flags, strict MCP, the
disabling settings and `CLAUDE_CODE_SIMPLE`.

The `SessionStart` canary shows that hooks run at process start, before any prompt. So
the zero-prompt check is the right gate for them.

`supportedAgents()` lists the built-in subagent types (`general-purpose`, `Explore`,
`Plan`, …). With no `Agent` tool among the enabled tools, they cannot be invoked.

Today's text mode checks no inventory at all; it relies on flags. Today's MCP mode
checks `system/init` only after the prompt is already on stdin. The SDK route proves
the inventory earlier, so it is at least parity.

The authoritative per-tool list (`system/init` `tools`) still arrives only after the
first user message. 06 should keep today's `system/init` check as well. That message
was not observed here, because no prompt was sent.

## Process lifetime

- **Default spawn:** the SDK's own spawn put the CLI in the probe's process group
  (CLI pgid = probe pgid). 06 must supply `spawnClaudeCodeProcess` with
  `detached: true` and kill the process group as `runProcess()` does. The probe does
  exactly that.
- **Owned helper:** the owned MCP helper (`node`, shown as `MainThread`) ran in the
  CLI's own group.
- **`close()`:** in every restricted zero-prompt session, `query.close()` closed stdin.
  The CLI then exited with code 0 and the helper was gone, before the SDK's forwarded
  abort reached the probe's group kill.
- **Descendants:** in the unrestricted control, the project MCP canary's `sleep`
  outlived the CLI and was gone only after the group kill. A descendant can survive the
  SDK's graceful close, so the group kill is required, not optional.
- **Proposals:** according to the SDK's docs, `abortController.abort()` closes stdin
  first and waits ~2 s before forcing a kill. On a proposal, the probe's bridge
  interrupt kills the process group directly, without that grace. This keeps parity
  with today's immediate reaping. It was not exercised with a model.

## SDK version compatibility with 2.1.282

- **0.3.282** (paired release): text and MCP inventory pass with default options.
- **0.3.353** (latest; T3 Code's `^0.3.321` resolves here today), with default
  options:
  - Text mode worked, but warned that a future SDK will send inline settings over
    stdin, which Claude Code older than 2.1.327 cannot read.
  - MCP mode refused to start: "too old to read MCP servers over stdin … set
    `mcpServersDelivery: 'argv'`".
- **0.3.353 with `settingsDelivery: "argv"` and `mcpServersDelivery: "argv"`:** both
  modes pass the same inventory. The binary's environment, however, gained two
  SDK-injected names, `BUN_ENABLE_CRASH_REPORTING` and
  `CLAUDE_CODE_SDK_READS_SESSION_STATE`.

So the spawned argv and environment drift between SDK releases, even against the same
binary. Whichever release 06 adopts should be pinned exactly and qualified against the
pinned binary. 0.3.282 is the release paired with 2.1.282 and needs no delivery
overrides.

This is input to the README's open question 3 (peer dependency or exact pin), which
stays the user's decision.

## Zero-prompt metadata (check 5)

`initializationResult()` returned `account` and `models` with no prompt sent. The
generator never yielded, and `getContextUsage().apiUsage` was `null`. Without a
credential the account was `{tokenSource: "none", apiProvider: "firstParty"}`. The
models were the binary's alias list (`default`, `opus[1m]`, `claude-fable-5-1`,
`sonnet`, `haiku`), not an account catalog.

A signed-in account's shape (masked email, plan, `apiKeySource`) and the exact
`claude-haiku-4-5-20251001` resolution still need a real credential.

## `CLAUDE_CODE_ENTRYPOINT`

On 2026-12-21 the variable did not appear in any of these pages:
- `code.claude.com/docs/en/env-vars.md` (275 documented `CLAUDE_CODE_*` names)
- `settings.md`
- `cli-reference.md`
- `agent-sdk/typescript.md`
- `agent-sdk/overview.md`
- `legal-and-compliance.md`
- `docs/llms.txt`

The docs site search's only related hit is `llm-gateway-protocol#cc_entrypoint-in-metadata-user_id`.
It describes `cli` and `sdk-ts` as Claude Code's own client names; it does not describe
a setting for apps.

The documented app identifier is `CLAUDE_AGENT_SDK_CLIENT_APP` (Agent SDK TypeScript
reference, `env` option: "Set `CLAUDE_AGENT_SDK_CLIENT_APP` to identify your app in the
User-Agent header"). The SDK sets `CLAUDE_CODE_ENTRYPOINT=sdk-ts` itself. Overriding it,
as T3 Code does with `t3-code`, would replace that value with an undocumented one.

Decision for 06: do not set `CLAUDE_CODE_ENTRYPOINT`. Set
`CLAUDE_AGENT_SDK_CLIENT_APP=agenticdriver/<version>`. The probe already does both.

## Accounts and billing

- **Discrepancy with the brief:** the `prometheus-claude` provider's
  `accountDirectory` is Prometheus's default `~/.claude` profile. It now reports
  `loggedIn: true`, `authMethod: claude.ai`, `subscriptionType: max`; November recorded
  that provider as signed out. It was read only through `claude auth status --json`,
  and the probe never used it: subscription evidence is slice 05's. Every probe spawn
  had an isolated `HOME` and `CLAUDE_CONFIG_DIR`.
- **API key:** none was found.
  - No `claude-code` host config with `apiKeyRef` exists under `~/.config`,
    `~/.local/state` or `~/.local/share` on either machine. Matches were limited to
    docs, protocol and source copies.
  - Prometheus has no key store; November deliberately kept the key off it.
  - The one-use local secret that November's qualification read no longer exists.
  - No credential file was read, copied or printed.
- **Prompts prepared but not sent:**
  - text: the repository's
    [literature prompt](../../examples/javascript/real-application-prompts.mjs) over
    Lewis et al. 2005.11401 and Liu et al. 2307.03172
  - write: the same prompt plus a request to save the answer as `evidence-plan.md` in
    the working directory
  - proposal: the same notes, asking for one `save_evidence_note` call
  - cancellation: a 1,200-word version of the literature prompt, cancelled once text
    streams
- **Reported usage:** none. **Zero model requests.**

## Evidence

Private JSON reports are on Prometheus and in the local validation state. They contain
no email or credential, but do contain host paths. SHA-256 of the final set, run with
the ambient canaries:

| Report | SHA-256 |
|---|---|
| text, 0.3.282 | `ae2992117186dc3fc8669ee3c919137f61ec7520ebe7e581217b2690fa3f03e8` |
| MCP, 0.3.282 | `a1b62b101a02a27ace02ef60b31548142f84a40793c0ca3cd800c699bc8721f4` |
| control: `Read` enabled | `3c1c6e1aa896204a61502a40660f6cb3a63495333efd5644602cfc91ed4c1424` |
| control: unrestricted | `9079c17fb4d1208286179760d0dfc2980130f5194c70d23c0f3e9dc0ac314b57` |
| SDK default spawn | `c98df9593396d55b46b5663281db600eada3ba0695282c45c16987ad36b243ab` |
| text, 0.3.353, argv delivery | `30e19cfafc2d22d2432142218c533792386c2774e9d165c17b3dde009fc6a0a4` |
| MCP, 0.3.353, argv delivery | `59108ba4a49f20f5676a5220237ea0f9a3ec2f9918c4a734b5fd232298fa155e` |
| MCP, 0.3.353, default options (refused) | `e992b8a87eead3a1f9ab5fec86b053df9b938991c1545e5829bf76df78181add` |
| prompt checks withheld (no credential) | `f4f435f9f533f0def22dfb07c6f4c2f583b2864bcd8f227e53d9bb088b84eb47` |

Earlier reports from this session are retained but superseded. They were run under an
empty environment, and some set `CLAUDE_CODE_ENTRYPOINT=agenticdriver`.

## To finish slice 01

One API-key run of `--mode text` (`text,write,cancel`) and `--mode mcp`
(`proposal,cancel`) with `claude-haiku-4-5-20251001`. The key would come through
T3 Code's `request_secret`, and the user chooses where it is used:

1. Pipe it to Prometheus over SSH stdin for the run only, never written there
   (`--api-key-file /dev/stdin`; the probe reads it once).
2. Run locally on the same-SHA 2.1.282 binary, as November's API-mode qualification
   did.

Using the now-signed-in subscription profile instead would be a billing-mode change
that needs the user's explicit authorization; otherwise it waits for slice 05.
