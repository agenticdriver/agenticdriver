# Continue a conversation in the background — 2026-12-25

Slice 20 of the provider-harness plan. [How it works](../jobs.md#continue-a-conversation) and
[why](../../specs/provider-harness/choices.md) are elsewhere; this note is evidence.

## What ran on Prometheus

- **Host:** Prometheus, through the trusted `prometheus` SSH destination. Private directory
  `~/.local/share/agenticdriver/sessions-check`, one transient user unit per check on
  `127.0.0.1:17531-17534`. All removed afterwards; both sign-ins still worked.
- **SDK:** this branch, packed with `npm pack` (`87238901…` for the table and the checks
  below it). The final code (`5aefaff4…`) differs in one guard and two client checks; the
  conversation script passed on it again with both agents.
- **Connections:** the existing sign-ins. Codex 0.180.0 with `gpt-6-luna`, medium; Claude Code
  2.1.357 with `claude-haiku-4-5-20251001`.

## Before the change

Two connected sandboxed turns in one conversation on `main` (`8e6b0e0`): a logo for the Fernhill
Tool Library, then "make it blue" with the tagline from the first reply. Both agents knew the
tagline. In a granted folder both changed the logo that was there. In private folders both drew
a different leaf, because the file was gone.

## After it

Script: [`qualify-background-conversation.mjs`](../../scripts/qualify-background-conversation.mjs),
which holds the prompts. Turns 1 and 2 were jobs whose submitting process was killed with
`SIGKILL`. Private folders. Both agents passed.

| Turn                                   | Codex, tokens in (cached) / out | Claude Code             | Checked                                                       |
| -------------------------------------- | ------------------------------- | ----------------------- | ------------------------------------------------------------- |
| 1. Logo, job                           | 23,353 (21,404) / 496           | 12,590 (10,425) / 1,117 | `logo.svg` returned                                           |
| 2. "Make it blue" and tagline, job     | 32,295 (29,864) / 543           | 45,510 (41,129) / 2,124 | exact same leaf paths; the tagline only the first reply named |
| 3. A line above the tagline, connected | 32,561 (24,008) / 389           | 20,275 (17,454) / 726   | next revision, file returned                                  |
| 4. Brand guide, job, cancelled         | cancelled                       | cancelled               | the next job is `failed` with `SESSION_INTERRUPTED`           |

The logos were looked at: each stays the same drawing through three turns. Codex's is clean.
Claude Code's name overlaps its leaf from the first turn on.

Also on Codex:

- "Prepare a stock-take for the tool library: with one shell loop, create tool-01.txt to
  tool-40.txt, each holding one line", then "How many of the 40 stock-take files are in the
  folder now? If any are missing, say which and why": 32 came back and 8 were named as omitted. The next turn found 32 and
  said which 8 were missing and why.
- Host restarted, then "Mark tool 7 as counted": the job is `failed` with `SESSION_NOT_FOUND`.

## With a PNG

Two jobs, final code, both agents: "Make a simple logo … Give me logo.svg and a 512 pixel wide
logo.png", then "run sha256sum on both logo files and quote the first 12 characters of each. Then
make the logo blue, in both files". The quoted checksums were those of the files the first job
returned, and both files came back changed. As sent they use 19 KB (Codex) and 31 KB (Claude Code)
of the 1.4 MB. Tokens in / out: Codex 77,461 / 1,743 and 61,107 / 1,057; Claude Code
186,323 / 6,291 and 56,415 / 1,922.

`qualify-sandboxed-mode.mjs` passed again on both agents.

## Not tested

- A conversation left for hours, and a
  job that continues a conversation in a granted folder (connected turns did, before the change).

## Local checks

`npm run check`: 253 tests, 252 passed, 1 skipped (needs a Usagestat URL). `npm run test:clients`
(Python, Go, Rust) and `npm run test:package` passed.
