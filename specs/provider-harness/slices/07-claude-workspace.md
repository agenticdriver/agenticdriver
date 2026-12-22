# 07 — Claude sandboxed mode

Written before slice 14 replaced workspace mode. Read "workspace mode" as `sandboxed`:
Claude runs inside `src/sandbox.ts`, `capabilities.sandboxed` is advertised, and Claude's
own Bash sandbox keeps its commands away from the account profile.

## Contract unlocked
Workspace mode on Claude through the Agent SDK's `canUseTool`, using contracts 1–2
unchanged. Needs 03 and 06.

## Seam
`src/providers/claude-agent.ts` workspace branch: `cwd` = granted root, permission mode
that asks, `canUseTool` → workspace owner containment → `requestPermission`. Unknown
tool kinds fail closed. Advertise `capabilities.workspace`.

## What the human can run or see
The slice-03 brand-brief scenario, run on Claude.

## Verification
Real `claude-haiku-4-5-20251001`: approved edit written, denied command has no effect,
outside-folder write rejected without relay. Record which native actions trigger
`canUseTool` and which run without asking (subagents, MCP, built-ins) in the docs.
Re-run 06's restricted checks afterwards.

## Stays green
Claude restricted mode, Codex workspace.

## Delegated
Mapping of Claude tool names to the reserved approval names' display fields.

## Feedback that would change this slice
Claude's `canUseTool` turns out not to cover built-in actions inside the folder → user
decides whether a partial relay is acceptable or Claude stays restricted-only.
