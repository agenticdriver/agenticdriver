# 01 — Claude Agent SDK restricted-parity probe

## Contract unlocked
A yes/no answer, with evidence, to: *can `@anthropic-ai/claude-agent-sdk` driving the
unmodified Claude Code 2.1.282 binary enforce the same restricted controls the current
`claude -p` owner enforces, before any application content is sent?* Slices 06–07
depend on "yes". Production code is not changed.

## Seam
A disposable probe script under `scripts/probes/claude-agent-sdk.ts` (deleted or folded
into 06's check once 06 lands). It builds the SDK `query()` with
`pathToClaudeCodeExecutable` = the pinned binary, a private `CLAUDE_CONFIG_DIR`, an
explicit `cliEnvironment()` env, `CLAUDE_CODE_ENTRYPOINT=agenticdriver`, and the
restricted options (no built-in tools, strict empty MCP config except the owned
proposal bridge when testing tool mode, no session persistence, no fallback model, no
hooks, no memory, no slash commands).

Compare against today's controls in `src/providers/local-cli.ts`,
`src/providers/claude-catalog.ts` and the rules in
`specs/provider-completion/choices.md` ("explicit Claude tool mode replaces blanket safe
mode").

## What the human can run or see
`npx tsx scripts/probes/claude-agent-sdk.ts --mode text|mcp --billing api|subscription`
prints a redacted report: SDK version, binary version, the native tool/MCP/hook
inventory the session reports at initialization, `initializationResult().account`
shape (email masked), and the result of each check below.

## Verification
Real runs with `claude-haiku-4-5-20251001` on Prometheus, API-key billing first (the
subscription profile is signed out until 05):
1. Text mode: inventory shows no built-in tools, no inherited MCP, no hooks; a
   literature question over a public paper excerpt answers normally.
2. MCP mode: the inventory shows exactly the one owned proposal tool; a proposal is
   captured and the native process stops before any effect, matching today's bridge.
3. A prompt that asks the agent to write a file produces no file and no tool step.
4. Cancellation mid-turn reaps the process group.
5. Zero-prompt metadata: account and model info obtainable without sending a prompt.

Record SDK version compatibility with 2.1.282 (T3 Code uses `^0.3.321`).
Also establish whether `CLAUDE_CODE_ENTRYPOINT` is a documented identification
mechanism (T3 Code sets it to `t3-code`); if it is undocumented, record that and drop it
from 06 rather than relying on an internal.

## Stop condition
If any control cannot be established before application dispatch, stop: 06 and 07 are
blocked, `claude -p` stays, and the README records the blocker. Do not relax a control.

## Stays green
Everything; no production code changes.

## Delegated
Probe file layout, report formatting, which SDK version to try first.

## Feedback that would change this slice
User decides subscription-mode evidence is required before 06 even with API-mode parity
(then 01 waits for 05).
