# Provider adapters

Development source supports isolated Antigravity text execution on Linux x64.
The [installed SDK qualification](validation/antigravity-sdk-2026-11-06.md)
records the real native account route, startup gate, model usage and rejected
native action. Application tools remain unavailable for this adapter.

Model IDs are deliberately supplied by the
application or host; this SDK does not silently pick a model or change billing modes.

| Factory                                 | Instance default    | Authentication                        | Application tool loop                                 |
| --------------------------------------- | ------------------- | ------------------------------------- | ----------------------------------------------------- |
| `openai({ apiKey })`                    | `openai`            | OpenAI API key; Responses API         | Yes                                                   |
| `anthropic({ apiKey })`                 | `anthropic`         | Anthropic API key; Messages API       | Yes                                                   |
| `gemini({ apiKey })`                    | `gemini`            | Gemini API key; streamGenerateContent | Yes                                                   |
| `xai({ apiKey })`                       | `xai`               | xAI API key; Chat Completions         | Yes                                                   |
| `xaiResponses({ apiKey })` (unreleased) | `xai`               | xAI API key; Responses                | Yes                                                   |
| `openaiCompatible({ baseUrl, apiKey })` | `openai-compatible` | Compatible API key                    | Yes, if endpoint supports functions                   |
| `codex()`                               | `codex`             | Official CLI's existing session       | Text; opt-in application tools on qualified Linux x64 |
| `claudeCode()`                          | `claude-code`       | Official CLI's existing session, through the Claude Agent SDK | Text; unreleased opt-in MCP tools on qualified Linux x64       |
| `geminiCli()`                           | `gemini-cli`        | Official CLI's cached authentication  | Text only                                             |
| `antigravity()` (unreleased) | `antigravity` | Existing native Antigravity sign-in | Text only; owned native-action denial on qualified Linux x64 |

An API key may be a string or an async credential resolver, so a host can integrate
a secrets manager. Execution and catalog discovery stop waiting for that resolver
when cancelled; the resolver owns stopping its underlying work. Options also
include `id`, `name`, `models`, and an optional server-owned `baseUrl`. `models` is an allowlist, not just presentation metadata.
CLI options include a trusted `binary` and absolute `accountDirectory`; remote
requests cannot choose binaries, arguments, environment variables, or directories.

Custom local or enterprise integrations can use the [provider extension kit](provider-extensions.md).
It supplies a versioned construction contract, trusted host registration and
real service integration without changes to the runtime or language clients.

## Antigravity native text

`antigravity()` uses the selected existing native profile with qualified CLI
**1.5.1** and Bubblewrap on **Linux x64**. Host JSON and CLI init use provider kind
`antigravity`; guided setup offers the existing-sign-in method and uses the shared
provider-icons library. Supply an absolute trusted `binary` or use host PATH
lookup. `accountDirectory` defaults to `~/.gemini/antigravity-cli` and selects the
native profile, not application data. No API key or alternate account is supplied.
Missing sign-in reports `CLI_AUTH_REQUIRED`.

Each operation gets a private home and empty workspace. The existing native auth
state is mounted read-only; inherited user/project hooks, MCP and plugins are not
loaded. Owned hooks/settings/control files are read-only inside the native view.
A blocked control turn must prove zero model usage, the owned hook nonce and the
mounted binary version before application content is sent. Native strict resource
rules and a deny-all pre-tool hook block actions; any native tool event fails the
SDK run. The advertised catalog may still list tools and is not an execution grant.

This is a text adapter: no SDK application tools, images/PDF input or native
session continuation. Portable application history is supplied as text. Native
post-invocation termination bounds the native loop; it does not replace the
pre-tool denial. Usage is `cli-report`; cost and subscription charge are unknown.
The native print timeout is disabled; only startup/catalog checks are bounded.
Use the existing SDK cancellation and explicit inactivity controls for runs.

The temporary filesystem must enforce private ownership and permissions. Check
this host without model execution using:

```sh
npm run check:antigravity -- --binary /absolute/path/to/agy --model gemini-3.8-flash-low
```

This command exercises the same production startup gate and closes before the
application turn. It does not certify a model response. The native runtime and
host remain trusted components; this is not hostile-tenant OS isolation.

## Explicit Claude native API billing

Development source also supports `claudeCode({ apiKey })`. This selects a separate
native CLI connection, with default ID `claude-code-api` and `authMode: "api-key"`;
it does not repair or reuse a signed-out subscription connection. Supply a string
or the existing async secret resolver. A host config uses `kind: "claude-code"`
with `apiKeyRef` instead of `accountDirectory`. The CLI equivalent is
`init --provider claude-code --api-key-env ANTHROPIC_API_KEY`. Use a separate
provider ID/account binding; management rejects changing an existing instance's
billing mode. Guided setup offers the same explicit API-key and host-credential choices.

Each operation receives a fresh private native home, `--bare`, and only its
explicit API credential. Native authentication must report the API-key method
before a prompt is submitted. Native sign-in, alternate accounts and ambient API
keys are never fallback routes. The owned proposal helper receives no API key.
This mode uses the same [Agent SDK runtime](#claude-agent-sdk-runtime) and
version checks as subscription mode and supports the same
explicit `applicationTools: "mcp"` option. Usage remains native `cli-report`;
CLI cost estimates do not become invoice evidence. The direct `anthropic()` API
adapter remains a separately selected connection.

[Current native controls and API-mode application acceptance](validation/claude-tools-2026-11-05.md)
record what has actually been exercised.

## Claude Agent SDK runtime

`claudeCode()` drives Claude Code through `@anthropic-ai/claude-agent-sdk`, an
optional peer dependency pinned to exactly **0.3.282**. Install it beside the SDK
on every host that runs Claude:

```sh
npm install --save-exact --omit=optional @anthropic-ai/claude-agent-sdk@0.3.282
```

`--omit=optional` skips the Agent SDK's bundled Claude Code binary, which this
adapter never runs. Without the peer, or with another version, discovery reports
`CLI_UPGRADE_REQUIRED` and runs fail with that code before any Agent SDK session
starts or any prompt is sent. Other Agent SDK releases change the native arguments
and environment even against the same binary, so this pin is exact and moves only
after requalification.

The configured binary must be Claude Code 2.1.282 or newer and pass the
[version checks](provider-runtimes.md#what-the-checks-prove): the pinned Agent SDK
starts it with every restriction and requires an empty tool, command and memory
inventory. A missing or refused binary fails closed; the adapter never falls back to
a bundled or different binary.

The native process gets an explicit environment: the CLI allowlist, the selected
`accountDirectory` as `CLAUDE_CONFIG_DIR`, and
`CLAUDE_AGENT_SDK_CLIENT_APP=agenticdriver/<SDK version>`, the Agent SDK's
documented application identifier. The adapter's own process environment is
never inherited. The Agent SDK adds its own `CLAUDE_AGENT_SDK_VERSION` and
`CLAUDE_CODE_ENTRYPOINT=sdk-ts`; AgenticDriver does not set the latter.

Claude Code runs in its own process group. A confirmed application-tool proposal
or a cancellation sends `SIGTERM` to the whole group at once, then `SIGKILL` after
one second, without waiting for the Agent SDK's graceful close. The group is also
reaped when the native process exits, and the operation settles only after it has
exited. After a proposal interrupt the SDK stops reading native messages: Claude
Code's own error result for the closed helper connection is never an MCP answer.
Model text claiming an effect (for example "saved to …") is never evidence that
anything happened; only SDK events are.

Discovery reads the account through `claude auth status --json` and the model
catalog through the Agent SDK's initialization response, in a separate restricted
process that never sends a prompt. AgenticDriver never reads Claude credential
files. Saved Claude connections keep working unchanged once the peer is installed.

The [four-language API tool checks](validation/api-tools-2026-11-05.md) record
actual OpenAI Responses and Anthropic Messages execution, application approvals,
reported usage and content-review limits.
Implementation availability and qualification of a particular account/model
remain separate.

## Subscription mode is provider-specific

Codex supports a ChatGPT sign-in as well as API-key authentication, and OpenAI
documents programmatic SDK integrations. The Codex adapter runs the official
`codex app-server --stdio` protocol and leaves authentication to that CLI.
Development source accepts CLI 0.157.0 or newer when it passes the
[version checks](provider-runtimes.md#what-the-checks-prove); the published
0.1.0 package still contains the older exec adapter.
[Codex authentication](https://learn.chatgpt.com/docs/auth),
[Codex app server](https://learn.chatgpt.com/docs/app-server).

Claude Code can run as an unmodified binary with the end user's own sign-in.
Anthropic's documentation distinguishes this from offering Claude.ai sign-in in
a third-party application or routing users' consumer credentials through a
service. Use the API adapter for a conventional hosted Claude product; assess
the official integration requirements for an end-user CLI deployment.
[Claude Code integration and authentication requirements](https://code.claude.com/docs/en/legal-and-compliance).

Gemini CLI documents headless mode and reuse of cached authentication. Its
available quotas depend on the user's authentication method and account.
[Headless mode](https://geminicli.com/docs/cli/headless/),
[authentication](https://geminicli.com/docs/get-started/authentication/).

Live checks on 2026-09-21 found that the selected personal Google sign-in was
rejected as an unsupported client route on Gemini CLI 0.58.0 and the current
stable 0.60.0. The SDK reports `CLI_AUTH_UNSUPPORTED`; it does not infer quota,
subscription tier or successful model access from cached credentials. See the
[recorded validation limits](validation/gemini-cli-2026-09-21.md). Google's
[Antigravity migration guidance](https://antigravity.google/docs/cli/overview/#migrating-from-gemini-cli)
describes a separate route; it is not an automatic fallback in this SDK.

AgenticDriver currently supports Grok through the xAI API. Official Grok Build
headless/ACP and native sign-in interfaces now provide an integration route,
but its SDK adapter and live certification are pending. See the
[dated feasibility decision and implementation work](validation/grok-subscription-2026-09-21.md).
An isolated test of Grok Build 1.0.40 found that setting native inference idle to
zero still terminates after ten seconds of silence. It also attempted separate
session-title generation. These controls need qualification before the SDK can
offer its default disabled-inactivity contract through that native route; the
test used only a synthetic local endpoint, with no account or paid inference.
The published 0.1.0 `xai()` adapter retains Chat Completions. Development source
also offers an explicit `xaiResponses()` factory and `xai-responses` host kind;
see [the unreleased Responses adapter and migration guide](xai-responses.md).
[xAI recommends Responses for new integrations](https://docs.x.ai/developers/model-capabilities/text/comparison).
Both API paths remain separate from the pending Grok Build native-session route.

The normalized mode is called `cli-session`: an existing CLI login may itself use
subscription or API billing. The SDK does not infer the plan, scrape browser
cookies, extract OAuth tokens, or treat subscriptions as universal API credits.

## CLI execution policy

The adapters use an empty temporary working directory, stdin for user content,
an explicit environment allowlist, bounded stdout/stderr, process-group
termination, and runtime feature checks. Ambient application API keys are not
forwarded to a CLI. A host-owned account directory selects a separate account
without copying its credentials.
For Gemini, `accountDirectory` is the home directory containing `.gemini`, as
used by `GEMINI_CLI_HOME`; it is not the `.gemini` directory itself.

- Codex starts an ephemeral app-server thread and turn with `environments: []`,
  a read-only sandbox and no application tools or capability roots. It disables
  agents, goals, hooks, plugins, apps and web search, and explicitly disables
  every inherited MCP server before creating the thread. Ambiguous MCP names
  fail before the prompt is sent. `features.code_mode_only` and
  `features.code_mode.excluded_tool_namespaces=["functions"]` remove the native tools
  that newer versions list even without an environment. The native model still
  advertises a JavaScript cell with no nested tools, its `wait`, a clock and an
  asynchronous question utility; the SDK rejects
  client-side authority requests. An explicitly configured
  [application-tool bridge](native-tools.md) exposes only selected SDK tools
  through an owned MCP helper; inherited MCP servers stay disabled.
  Native shell, file, image, agent, MCP and goal operations are unavailable in
  the default text registry. The global `AGENTS.md` still enters the prompt; the
  account's skills do not, listed or named with `$`. See the [native evidence and limits](validation/codex-2026-09-25.md).
- Claude Code runs through the official Claude Agent SDK, which drives the
  configured, unmodified Claude Code binary; the SDK's bundled binary is never
  used. See [Claude Agent SDK runtime](#claude-agent-sdk-runtime). Each run uses
  restricted mode, safe mode (text) or disabled Chrome (application tools), no
  built-in tools, no slash commands, strict empty MCP configuration, no setting
  sources, no session persistence, noninteractive permissions, and settings that
  disable hooks, automatic memory, fallback chains and switching models after a
  flagged response; a refusal remains a refusal on the selected model. Before any
  application content is sent, the SDK's zero-prompt initialization must report
  no built-in tools, no slash commands and exactly the owned MCP server and tools
  (none in text mode). The first native `system/init` message must agree. The
  [dated execution qualification](validation/claude-2026-09-26.md) and the
  [Agent SDK cutover check](validation/provider-harness-06-2026-12-21.md) record
  what has actually run.
- Gemini CLI uses a settings override with an empty effective tool allowlist,
  disabled hooks/extensions/MCP/skills/agents/auto-memory, an empty context configuration, and a
  supplemental deny-tools policy. Host administrators' policies still apply.

These are CLI controls, not an operating-system isolation boundary. Run separate
hosts or OS users/containers for mutually untrusted accounts. `maxOutputTokens`
is passed to API providers; CLI text adapters currently rely on their native
output limits and the SDK's output-byte limit. Inactivity timeouts are optional
and disabled by default for both CLI and API providers.

API adapters request SSE and forward text deltas before a turn completes. Claude
Code streams the Agent SDK's partial messages; Gemini CLI uses `stream-json`.
The Codex adapter emits completed message items and uses native deltas for
progress, so it conservatively advertises `textStreaming: false`. Quiet native reasoning is observable
only when the CLI emits an event. A provider that returns JSON instead of SSE
remains usable, with progress visible only when that response completes.

Gemini startup and streamed failures preserve fixed actionable codes:
`CLI_AUTH_UNSUPPORTED` for the unsupported account route, `CLI_AUTH_REQUIRED`
for recognized missing/expired authentication, `RATE_LIMITED` for recognized
quota/rate failures and `UNSUPPORTED_MODEL` for an unavailable model. Unknown
native failures remain `CLI_FAILED`. Native stderr is privately inspected only
on failed exits, bounded to 64 KiB for classification, and is never copied into
public error messages. CLI JSON result failures are classified before a nonzero
exit can obscure them. These mappings do not add automatic retries.

Claude Code's structured session-limit rejection maps to `RATE_LIMITED`, before
the native process's nonzero exit can obscure it. The SDK returns fixed text;
raw native diagnostics stay private. `resetsAt` comes only from its structured
rate-limit event. Ordinary
assistant text and nonterminal quota warnings do not become failures. Catalog
availability can remain visible while the selected subscription is exhausted.

Codex's recognized native HTTP 401 and permanent session-refresh failures,
rate-limit and missing-model diagnostics map
to `CLI_AUTH_REQUIRED`, `RATE_LIMITED` and `UNSUPPORTED_MODEL`. A used-up ChatGPT
allowance is also `RATE_LIMITED`, with the reset time Codex reported for it. Unknown errors
remain `CLI_FAILED`; native diagnostic bodies and endpoint URLs stay private.
The native CLI owns credential refresh. Its auth recovery can make multiple
HTTP attempts within one execution. If startup refresh invalidates native network
policy before initialization replies, the adapter can reopen the process once
under freshly loaded native policy, before sending any thread or prompt. It never
replays a submitted prompt through that recovery path. A repeated policy change
returns `CLI_POLICY_CHANGED`; no native permission is bypassed.
These mappings and the additional Codex options below are development changes
after the published 0.1.0 release.

Set `reasoningEffort` on a Codex provider instance (or its host configuration)
when the application needs an explicit native reasoning setting:

```ts
codex({
  id: "selected-codex",
  models: ["gpt-6-luna"],
  reasoningEffort: "medium",
});
```

The native CLI validates the effort against the selected model. Omitting it
uses the native CLI/model configuration. Set it explicitly when the application
requires a particular effort. This is a
host-owned setting; applications select a configured provider instance rather
than passing arbitrary native configuration in remote requests. Availability
depends on the account and model; the SDK never substitutes another model.

## Provider state and usage

OpenAI Responses output items, Anthropic content blocks, Gemini thought
signatures, and compatible assistant messages stay intact inside a tool loop.
They are not exposed as application data. Refusals, invalid JSON, truncated tool
calls, nonzero CLI exits, and missing terminal markers fail explicitly.

Token totals include cached input; cached-input tokens are also reported as a
subset when available. Gemini API output includes reported thought tokens; Gemini
CLI streaming reports its native output count, with reasoning tokens unavailable. Usage
measurements remain absent when unavailable. Claude CLI's `costUsd`, when
reported, is its API-equivalent estimate and does not establish the amount
charged to a subscription account. Never treat missing cost as zero.

API format references:
[OpenAI function calling](https://developers.openai.com/api/docs/guides/function-calling),
[Anthropic API overview](https://platform.claude.com/docs/en/api/overview),
[Gemini generateContent](https://ai.google.dev/api/generate-content),
[Gemini function calling](https://ai.google.dev/gemini-api/docs/function-calling).

Streaming format references:
[OpenAI streaming](https://developers.openai.com/api/docs/guides/streaming-responses),
[Anthropic streaming](https://platform.claude.com/docs/en/build-with-claude/streaming),
[xAI streaming](https://docs.x.ai/developers/model-capabilities/text/streaming).
