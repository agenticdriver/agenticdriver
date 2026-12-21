# 09 — ACP workspace mode

## Contract unlocked
Workspace mode for ACP agents: `session/request_permission` → workspace containment →
`requestPermission`, with `cwd` = granted root. Needs 03 and 08.

## Seam
`src/providers/acp.ts` workspace branch. Pick only one-shot allow/deny options; never
select a persistent "always allow" option. Missing one-shot options or unknown kinds
fail closed. Cancelling a turn cancels all pending permission requests.

## What the human can run or see
The slice-03 brand-brief scenario on Antigravity.

## Verification
Real run: approved edit, denied command, outside-folder rejection. Document which
native actions bypass permission requests. Re-run 08's restricted checks.

## Stays green
ACP restricted mode, Codex and Claude workspace.

## Delegated
Display-field mapping for ACP tool kinds.

## Feedback that would change this slice
User wants a remembered "always allow" for trusted folders → a separate slice with its
own persistence and revocation, never by selecting the agent's persistent option.
