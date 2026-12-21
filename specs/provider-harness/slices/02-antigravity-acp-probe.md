# 02 — Antigravity ACP login and restricted-enforcement probe

## Contract unlocked
Evidence for three questions slice 08 depends on:
1. Does the pinned `agy` support `agy acp`, `agy acp --login` and `--gemini-dir`, and
   does login with a fresh private profile leave existing profiles untouched?
2. Over ACP, can AgenticDriver establish the same **pre-execution denial** that today's
   owned execution gate proves (a blocked, zero-usage control turn before application
   content)? A denied `session/request_permission` is not enough: tools an agent runs
   without asking must also be blocked.
3. Does the owned hook/rule isolation in `src/providers/antigravity.ts` and
   `antigravity-hook.ts` still apply when `agy` runs in ACP mode?

Production code is not changed.

## Seam
Disposable `scripts/probes/antigravity-acp.ts`: a minimal hand-rolled stdio JSON-RPC
client (initialize, authenticate, session/new, session/prompt, session/cancel,
session/update, session/request_permission). No client `fs/*` or `terminal/*`
capabilities advertised.

## What the human can run or see
`npx tsx scripts/probes/antigravity-acp.ts login|inspect|restricted` with a fresh profile
directory. The login step shows the official Google URL and accepts a pasted code. The
report lists advertised auth methods, capabilities, models, and each check's outcome.

## Verification
Compare with `npm run check:antigravity` and
`docs/validation/antigravity-sdk-2026-11-06.md`:
- fresh-profile login and a subsequent authenticated `initialize`;
- a grounded email-draft prompt answers normally;
- a request to write a backpack brief to a file leaves the target unchanged and emits
  no native tool step;
- cancellation reaps the process.

The live part needs an authorized host and account (README open question 1). The
version and flag inventory (`agy --version`, `agy acp --help`) can run first.

**Exclude T3 Code's fake `SSH_CONNECTION` workaround.** If file-based token storage
needs it, find the documented mechanism or report the blocker.

## Stop condition
No pre-execution denial over ACP → 08 is blocked for restricted mode; the current
Antigravity adapter stays and the README records the blocker. Workspace-only ACP use
can still be decided later.

## Stays green
Everything; no production code changes.

## Delegated
Probe layout; whether to start from `@agentclientprotocol/sdk` types for the probe only.
