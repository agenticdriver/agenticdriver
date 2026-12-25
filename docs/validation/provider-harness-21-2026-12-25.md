# Conversations that last — 2026-12-25

Slice 21 of the provider-harness plan, and jobs for sandboxed runs without `nativeRuns` in the host
configuration. [How it works](../sessions.md#across-restarts) and
[why](../../specs/provider-harness/choices.md) are elsewhere; this note is evidence.

## What ran on Prometheus

- **Host:** Prometheus, through the trusted `prometheus` SSH destination, in a private directory and
  transient user units on `127.0.0.1:17561-17564`. All removed afterwards; both sign-ins worked.
- **SDK:** this branch, packed with `npm pack` (`28c1c9b0…`).
- **Connections:** the existing sign-ins. Codex 0.180.0 with `gpt-6-luna`, medium; Claude Code
  2.1.357 with `claude-haiku-4-5-20251001`.
- **Host configuration:** `jobs` without `nativeRuns`, so by the new default.

## Stopped, killed and cancelled

Script: [`qualify-lasting-conversation.mjs`](../../scripts/qualify-lasting-conversation.mjs), which
holds the prompts and starts and kills the host itself. Both agents passed every step.

| Step                                                    | Checked                                                                                                                                                                                                                   |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Logo as a job, then the host stopped and started        | conversation `ready` at the same revision                                                                                                                                                                                 |
| "Make the logo blue", host killed (`SIGKILL`) meanwhile | the agent's processes (six) were gone within a second; job `interrupted`; the same request sent again fails with `SESSION_REVISION_CONFLICT`; conversation `interrupted`, one revision on, with the marker in its history |
| The same, host told to stop (`SIGTERM`) meanwhile       | the same, one revision on, not two                                                                                                                                                                                        |
| "Make the logo blue" with the new revision              | the exact leaf paths of the first logo, so the file came from the store                                                                                                                                                   |
| A command writing in the granted folder, cancelled      | right after the cancel the conversation was still `running`; once it was not, nothing was written for two seconds; the next run in that folder counted the lines correctly                                                |

Tokens in / out, first logo and blue logo: Codex 23,319 / 583 and 32,801 / 269; Claude Code
12,508 / 1,065 and 20,214 / 667.

`qualify-background-conversation.mjs` passed too, now with a run that goes on after a cancelled one.
Its first Codex run failed on the script's own comparison: it did not expect the line that turn 3 had
added. The logo was right.

## Seen

A killed host leaves the run's private folder and two of its own folders in its `TMPDIR`. This was so
before; nothing removes them later.

## Not tested

- A `native` conversation or application tools with a real account; that needs an API key.
- An on-device run whose host is killed. The sandbox ends with its host; on-device has no sandbox.
- A disk that is full (only a refused write in a seam test), a crash of the whole computer, and a
  conversation left for days.

## Local checks

`npm run check`: 263 tests, 262 passed, 1 skipped (needs a Usagestat URL). The conversation and
job tests also passed on Node 22.13.0, the oldest supported version. `npm run test:clients`,
`npm run test:package` and the desktop's own 7
tests passed. The desktop's controller, started twice with `sessions.path` set, held the file while its
host ran and freed it when the host stopped; no conversation was run in the desktop app.
