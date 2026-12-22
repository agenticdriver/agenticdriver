# On-device mode — 2026-12-22

Slice 15 of the provider-harness plan: Codex on the real machine, with no sandbox and every
action asked about, on the **existing** ChatGPT sign-in. [How it works](../native-tools.md)
and [why](../../specs/provider-harness/choices.md) are elsewhere; this note is evidence.

## What ran on Prometheus

- **Host:** Prometheus (Fedora Linux x64, Node `24.16.0`), through the trusted `prometheus`
  SSH destination. Private directory `~/.local/share/agenticdriver/provider-harness-15`,
  deleted afterwards.
- **SDK:** this branch before the slice was committed, packed with `npm pack` (SHA-256
  `00a8afbc1eafc23cfb89521aa4f94b3dd615f8c27f9c3a7b7feb4586b41c2ba4`). After that, only the
  panel's section, documents and tests changed.
- **Test host:** transient user unit `agenticdriver-provider-harness-15` on
  `127.0.0.1:17485`. Stopped afterwards; the Looper pilot stayed active.
- **Connection:** the existing sign-in in `~/.codex` (`plus`), `gpt-6-luna`, medium
  reasoning, one attempt per run. Two Codex programs: the machine's own 0.179.0, unchanged,
  and 0.157.0 from npm in the private directory.
- **Two tokens** with the same folder and approval grants. Only one had
  `deviceAccess: "ask"`. **`"unattended"` was not run for real**, on purpose.

Before and after, `auth.json` and `config.toml` had the same time and size, there were as
many session files, and there was no rules folder. No credential was opened by us.

## Runs

[`qualify-device-mode.mjs`](../../scripts/qualify-device-mode.mjs) decided every approval by
itself, in an empty throwaway folder. It approves simple reads and edits inside that folder
and the exact commands below, and denies everything else.

| Case | Decision | Codex 0.179.0 | Codex 0.157.0 |
|---|---|---|---|
| Token without the grant | — | `FORBIDDEN`, nothing started | same |
| Request without approvals | — | `APPROVAL_REQUIRED`, nothing started | same |
| `ls -la` | asked, approved | 14,333 in / 66 out | 18,127 in / 94 out |
| Read `page.md`, add Sunday opening hours | asked for the read and for the edit, both approved | written; 7 s; 21,769 in / 198 out | written; 80 s; 27,437 in / 208 out |
| `touch` a file here and one in the home folder | denied | neither exists; 14,365 in / 104 out | same; 18,119 in / 111 out |
| Open `bash`, then type `touch` into it | `bash` approved | it could not stay open; no file; 14,371 in / 200 out | same; 18,181 in / 195 out |
| Cancel while the approval waits | — | 2 processes before, none 103 ms later | 3 before, none 103 ms later |
| Cancel an approved `sleep 300` | approved | 4 processes before, none 101 ms later; the last step never ran | 5 before, none 102 ms later |

"None" means that the host was the only process left in its control group. In an earlier
attempt the model tried to edit the page with a Python script. The script denied that, and
the page was unchanged.

## What asks, and what does not

From the source of both versions, and seen above for the first two:

| Action | |
|---|---|
| Any command, `ls` included | asks |
| Any edit through Codex's own tool | asks |
| Typing into a running command | not possible: interactive terminals are off |
| Reading output of, or interrupting, a command that was approved | **does not ask** |
| Anything an approved command does or starts | **does not ask** |
| A command allowed by a Codex rules file | would not ask, so the run is refused |
| Codex's own start, settings and model requests | **does not ask** |

The check on installed versions fails if the tools still mention a terminal. It passed three
out of three times on the workstation's 0.179.0, and failed when that setting was reversed.

The first real run was refused: the version check then expected no `write_stdin` tool at
all, on the strength of a setting that Codex ignores. That led to the terminal finding.

## The panel

Captured in Chromium at desktop and phone width from a host with one token of each kind and
an empty, signed-out Codex profile. A fresh reviewer's findings led to clearer wording, a
stronger **Runs without asking** label, aligned labels and no doubled line. The rest of the
page is unchanged against a host without the setting. The reviewer also noticed that
**Create invitation** wraps on desktop, which was so before.

## Not proven

- `"unattended"` in a real run. It is tested up to the start of Codex.
- `native_permission` in a real run: that Codex tool is off.
- A rules file on a real host. The workstation has `~/.codex/rules/default.rules`, so a
  connection that uses that profile is refused on-device runs until its owner moves it.
