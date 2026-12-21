# 10 — ACP registry entries: Grok Build, Copilot, OpenCode

## Contract unlocked
Each agent added as one data entry in `acp-registry.ts` plus one real check, with no
change to `acp.ts`. Needs 08 (and 09 for workspace).

## Rules
- Exact version pins and a locally installed binary; no runtime `npx`/`uvx`, no
  automatic upgrades (scope firewall).
- An entry without a proven pre-execution gate is **workspace-only**; restricted mode
  is not advertised for it.
- Grok Build: re-check the ten-second idle termination recorded in
  `docs/validation/grok-subscription-2026-09-21.md`; the SDK's disabled-inactivity
  default must hold or the entry is blocked.

## What the human can run or see
Each agent selectable in `agenticdriver init` and the panel; `status --refresh` shows
its advertised auth methods.

## Verification
Per entry: real sign-in, inspect, one realistic prompt, and the workspace scenario.
Unavailable accounts are reported as blocked, never simulated.

## Delegated
Order of entries, install instructions per entry.

## Stays green
ACP adapter unchanged; Antigravity restricted and workspace checks.

## Feedback that would change this slice
An app needs one of these agents now → that entry moves ahead; otherwise this tail
waits for demand.
