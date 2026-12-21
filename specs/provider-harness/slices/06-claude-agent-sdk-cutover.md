# 06 — Claude Agent SDK cutover

## Contract unlocked
One Claude execution owner built on `@anthropic-ai/claude-agent-sdk`, replacing
`claude -p`. Needs 01 (parity "yes") and 05 (a signed-in subscription account).

## Seam
New `src/providers/claude-agent.ts`, the sole Claude `ProviderAdapter`:
- `query()` with `pathToClaudeCodeExecutable` = configured binary; missing binary fails
  closed (no bundled binary).
- Explicit env from `cliEnvironment()` plus `CLAUDE_CONFIG_DIR`, and
  `CLAUDE_AGENT_SDK_CLIENT_APP=agenticdriver/<version>`. 01 found
  `CLAUDE_CODE_ENTRYPOINT` undocumented, so it is not set. `process.env` is never
  inherited.
- `inspect()`: `claude auth status --json` plus zero-prompt SDK initialization for
  account (email masked, plan) and models. Replaces `claude-catalog.ts`'s probe.
- Restricted mode: the exact controls qualified in 01. Application tools keep the one
  proposal bridge (`native-mcp-bridge.ts`) as an external MCP server; no in-process SDK
  MCP server. Portable history continuation semantics unchanged.
- API-key billing carries over unchanged.

## Deletion (same slice, after the gate passes)
Claude branches of `src/providers/local-cli.ts`, `claude -p` flag checks, the old
initialization transport, `claude-catalog.ts` if fully replaced,
`claude-cli-errors.ts` branches that become orphans. `local-cli.ts` keeps only Gemini
CLI (rename to `gemini-cli.ts` if that is cleaner). Existing saved Claude connections
are re-created through 05; no migration.

## What the human can run or see
`agenticdriver status --refresh --json` shows the Claude account and catalog with no
prompt sent; `npm run test:real` Claude cases pass on the new owner.

## Verification
Real `claude-haiku-4-5-20251001` on Prometheus, subscription and API billing:
literature question over a public paper, application-tool proposal approve and deny,
portable continuation, cancellation and cleanup. Re-point (never delete or weaken)
`tests/claude-tools.test.ts`, `claude-api-mode.test.ts`,
`claude-diagnostics.test.ts` onto the new owner. Installed-package check.

## Stays green
Codex all modes, Gemini CLI, API providers, four clients.

## Delegated
Module split; SDK as optional peer (recommended) vs pinned dependency, unless the user
answers README open question 3.
