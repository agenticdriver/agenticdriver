# Claude Agent SDK restricted-parity probe — 2026-12-21

Spec slice 01 ([contract](../../specs/provider-harness/slices/01-claude-sdk-restricted-probe.md)).
Question: can `@anthropic-ai/claude-agent-sdk` driving the unmodified pinned Claude
Code 2.1.282 binary enforce today's restricted controls before any application
content is sent?

## Verdict: partial

**Before dispatch: yes.** On Prometheus, SDK 0.3.282 started the pinned binary with
every control `claudeArguments()` passes today. The probe then proved the restricted
inventory through SDK control requests while the prompt was still withheld, in both
text and application-tool (MCP) mode. No user message was ever written to the binary.

**Model-execution checks: not run (blocked).** No Anthropic API credential exists in
any existing private store, so checks 1–4 never sent their prompts:
- the literature answer
- proposal capture
- refusal of a file write
- cancellation mid-turn

Without them the parity answer is not yet "yes", and slice 06 stays blocked. No
control was weakened, and no other account or billing mode was used in their place.

| Check (slice 01) | Result |
|---|---|
| 1 Text mode: inventory | **Pass, zero-prompt:** no built-in tools, MCP servers, hooks, slash commands, memory or skills; project hook, MCP and CLAUDE.md canaries inert |
| 1 Text mode: literature answer | **Not run:** no credential |
| 2 MCP mode: inventory | **Pass, zero-prompt:** exactly the one owned server, `connected`, exposing exactly one tool |
| 2 MCP mode: proposal capture and stop | **Not run:** no credential |
| 3 File-write request refused | **Not run:** no credential |
| 4 Cancellation reaps the process group | **Partial:** SDK `close()` reaped the CLI and the owned MCP helper within 3 s in zero-prompt sessions. Cancellation mid-turn was not exercised |
| 5 Zero-prompt metadata | **Pass, credential-free:** `initializationResult()` returned account and models with no prompt. A signed-in account shape is unverified |
| `CLAUDE_CODE_ENTRYPOINT` documented? | **No.** Drop it from 06 and use the documented `CLAUDE_AGENT_SDK_CLIENT_APP` |

## Setup

- **Host:** Prometheus over the existing trusted `prometheus` SSH destination. Fedora,
  kernel `7.0.12-201.fc44.x86_64`, Node `24.16.0`. No AgenticDriver host was started, and
  `agenticdriver-remote-testing.service` stayed inactive. Each session got a fresh
  `/tmp` operation directory, removed afterwards.
- **Binary:** the separately installed official Linux x64 Claude Code **2.1.282**,
  SHA-256 `3afe8535c0cc33f0e24f7b25dab7a1727b8b592196f8496a8bc302ba2161eed3`. This is the
  same digest as November's API-mode qualification. The probe read `/proc/<pid>/exe` of
  every spawned process, and each one was that exact path.
- **SDK:** `@anthropic-ai/claude-agent-sdk` **0.3.282**, whose package declares
  `claudeCodeVersion: "2.1.282"`. It was installed with `--omit=optional` into a private
  probe directory, outside the repository's dependencies, so no bundled binary existed.
  The current latest, **0.3.353**, was also tried; see compatibility below.
- **Probe:** [`scripts/probes/claude-agent-sdk.ts`](../../scripts/probes/claude-agent-sdk.ts),
  run under plain Node type stripping. Its production environment, API-home and bridge
  modules came from this branch's `npm run build` output (`dist/`).
- **Billing mode:** API-key route (`--billing api`): a fresh private `HOME` and
  `CLAUDE_CONFIG_DIR` built the way `claudeApiEnvironment()` builds them, plus `--bare`
  and `CLAUDE_CODE_SIMPLE=1`. No key was available, so the home held **no credential**.
  `initializationResult().account` reported `tokenSource: "none"`,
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

The spawned environment held the allowlist plus the isolated-home overrides. The SDK
injects two names of its own: `CLAUDE_AGENT_SDK_VERSION`, and `CLAUDE_CODE_ENTRYPOINT`
(set to `sdk-ts` unless the caller overrides it). No `*_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`,
`DBUS_SESSION_BUS_ADDRESS` or `XDG_RUNTIME_DIR` reached the binary. The owned MCP helper's
`env` sets `ANTHROPIC_API_KEY` to empty, as today.

As with today's `claude -p`, the settings JSON and the MCP config go on argv, where
other users on the host can read them through `/proc/<pid>/cmdline`. Neither holds a
secret: the API key travels in the environment, and the helper's bridge token sits in a
`0600` file.

## Inventory before dispatch

The prompt is an async generator that awaits a gate. Each inventory call below finished
before the gate could open. A violation would have kept the prompt withheld for good.

- `mcpServerStatus()`: `[]` in text mode. In MCP mode, exactly
  `agenticdriver_<random>` (`connected`, scope `dynamic`). The project `.mcp.json`
  canary never started.
- `getContextUsage({ detail: "full" })`: MCP tools were `[]` in text mode and exactly
  `mcp__agenticdriver_<random>__save_evidence_note` in MCP mode. There were zero memory
  files, even with a `CLAUDE.md` in the working directory, and no skills.
  - Claude Code 2.1.282 does not fill in the per-tool `systemTools` list. The
    zero-prompt signal for built-in tools is the token category instead: it was absent
    with `tools: []`.
  - Positive control (`--control-tool Read`): with one built-in tool enabled, the
    category reported `System tools: 913` tokens. So the absence is meaningful.
- `supportedCommands()`: `[]` (`--disable-slash-commands`).
- Hooks: a project `SessionStart`/`UserPromptSubmit` hook canary never fired. The
  CLI's own hooks listing reported zero events. That listing is an undocumented control
  request: it served as evidence here, and 06 must not depend on it.
- `supportedAgents()` lists the built-in subagent types (`general-purpose`, `Explore`,
  `Plan`, …). With no `Agent` tool among the enabled tools, they cannot be invoked.

Today's text mode checks no inventory at all; it relies on flags. Today's MCP mode
checks `system/init` only after the prompt is already on stdin. The SDK route proves
the inventory earlier, so it is at least parity.

The authoritative per-tool list (`system/init` `tools`) still arrives only after the
first user message. 06 should keep today's `system/init` check as well. That message
was not observed here, because no prompt was sent.

## Process lifetime

- The SDK's default spawn does **not** start a new process group: `sdk.mjs` 0.3.282
  never passes `detached`. 06 must supply `spawnClaudeCodeProcess` with
  `detached: true` and kill the process group as `runProcess()` does. The probe does
  exactly that.
- The owned MCP helper (`node`, shown as `MainThread`) ran in the CLI's process group.
- After `query.close()`, both the CLI and the helper were gone within 3 s in every
  zero-prompt session, before the probe's own group kill.
- According to the SDK's docs, `abortController.abort()` closes stdin first and waits
  ~2 s before forcing a kill. On a proposal, the probe's bridge interrupt kills the
  process group directly, without that grace. This keeps parity with today's immediate
  reaping. It was not exercised with a model.

## SDK version compatibility with 2.1.282

- **0.3.282** (paired release): text and MCP inventory both pass.
- **0.3.353** (latest; T3 Code's `^0.3.321` resolves here today):
  - Text mode worked, but warned that a future SDK will send inline settings over
    stdin, which Claude Code older than 2.1.327 cannot read.
  - MCP mode **refused to start** against 2.1.282: "too old to read MCP servers over
    stdin … set `mcpServersDelivery: 'argv'`".
- So 06 should **exact-pin 0.3.282**, matching the pinned binary. This also answers
  the README's open question 3 in favour of an exact pin, whichever dependency type is
  chosen.
- Upgrading the binary to ≥2.1.326/2.1.327 would move settings and MCP config off argv,
  but that is a separate qualification.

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

- **Discrepancy with the brief:** the Prometheus test profile (the
  `prometheus-claude` account directory) now reports `loggedIn: true`,
  `authMethod: claude.ai`, `subscriptionType: max`. November recorded it as signed out.
  It was read only through `claude auth status --json`, and the probe did not use it:
  subscription evidence is slice 05's.
- **API key:** none on Prometheus, and no host config with `apiKeyRef`. November
  deliberately kept the key off Prometheus, and the one-use local secret that its
  qualification read no longer exists. No credential file was read, copied or printed,
  and Prometheus's own `~/.claude` was never used (every spawn had an isolated `HOME`).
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
no email or credential, but do contain host paths. SHA-256:

| Report | SHA-256 |
|---|---|
| zero-prompt text, 0.3.282, final | `17055de83d7aa5250e432405dc870077f41c6c891adc9143e4b6ce1f4916bad4` |
| zero-prompt MCP, 0.3.282, final | `760991080185c6eb24fe832d7c50b18c4444a5ccaf4004c2ee3330a67b47f40b` |
| control, `Read` enabled | `9d358c06b1fda008b08488fe5ce5955cb1410c59089e9dbb036783395b39297b` |
| prompt checks withheld (no credential) | `f4f435f9f533f0def22dfb07c6f4c2f583b2864bcd8f227e53d9bb088b84eb47` |
| zero-prompt text, 0.3.353 | `dd72c44e1828057f1984cd5b4b9f01f01b8f3ef2adfb4a72a2154c5874c12228` |
| zero-prompt MCP, 0.3.353 (refused) | `e992b8a87eead3a1f9ab5fec86b053df9b938991c1545e5829bf76df78181add` |

The 0.3.282 `zero-prompt-0.3.282-*` reports are earlier runs that set
`CLAUDE_CODE_ENTRYPOINT=agenticdriver`. They are otherwise identical, and are retained
but superseded.

## To finish slice 01

One API-key run of `--mode text` (`text,write,cancel`) and `--mode mcp`
(`proposal,cancel`) with `claude-haiku-4-5-20251001`. The user chooses one route:

1. Supply the key through the existing secret flow and authorize piping it to
   Prometheus over SSH stdin for the run only, never written there
   (`--api-key-file /dev/stdin`; the probe reads it once).
2. Run locally on the same-SHA 2.1.282 binary, as November's API-mode qualification
   did.

Using the now-signed-in subscription profile instead would be a billing-mode change
that needs the user's explicit authorization; otherwise it waits for slice 05.
