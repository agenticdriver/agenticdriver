# Managed vendor CLIs — 2026-12-22

Slice 12 of the provider-harness plan: the managed installer, the checks that replace
exact version pins, and a real update and rollback on the **existing** Codex and Claude
sign-ins. [How it works](../provider-runtimes.md) and
[why](../../specs/provider-harness/choices.md) are elsewhere; this note is evidence.

## What ran on Prometheus

- **Host:** Prometheus (Fedora Linux x64, Node `24.16.0`), through the trusted
  `prometheus` SSH destination. Private directory
  `~/.local/share/agenticdriver/provider-harness-12`, deleted afterwards.
- **SDK:** this branch at `cbe9e1c`, packed with `npm pack` (SHA-256
  `5539125d6307899e31fdd7ccad4d572edf2099a7113f4405038d5c9d99fab6c9`), beside
  `@anthropic-ai/claude-agent-sdk@0.3.282` installed with `--omit=optional`.
- **Test host:** transient user unit `agenticdriver-provider-harness-12`, bound only to
  `127.0.0.1:17467`, environment `PATH`, `HOME`, `USER`, `LANG`. Stopped afterwards; the
  Looper pilot stayed active throughout.
- **Connections:** the existing ChatGPT sign-in in `~/.codex` (`plus`) with `gpt-6-luna`,
  medium reasoning; the existing claude.ai sign-in in `~/.claude` (`max`) with
  `claude-haiku-4-5-20251001`. One attempt per run.

`codex login status`, `claude auth status --json` (organization and email dropped), the
modification time and size of both credential files, the hashes of the
machine-installed `codex` and `claude`, the listing of `~/.claude/projects` and the count
of Codex session files were identical before and after. No credential file was opened.

## Install, update, rollback

The older versions were installed by the same installer, with the release lookup replaced
by their recorded URL, SHA-256 and size. Everything after that used the vendors' live
channels through the host's `provider-runtimes` API.

| Step | Codex | Claude Code |
|---|---|---|
| Install the older qualified version | 0.157.0, 147,747,271 bytes, 4.9 s | 2.1.282, 238,767,288 bytes, 9.9 s |
| `update` | 0.179.0, 197,932,681 bytes, 6.4 s | 2.1.355, 326,361,776 bytes, 5.2 s |
| `rollback` | 0.157.0, 0.2 s | 2.1.282, 0.2 s |
| `update` after the rollback (kept files reused) | 0.179.0, 0.7 s | not repeated |
| After a host restart | 0.179.0 active, 0.157.0 previous | 2.1.282 active, 2.1.355 previous |

A run on each older version was in progress when `update` started; both runs completed.
Provider settings named the `active` path and were not edited; status reported the new
version after each change.

**Machine-installed CLIs.** Two more connections used Prometheus's own `codex` 0.179.0
and `claude` 2.1.353, which the old exact pins refused. Both passed the checks and
returned a catalog (13 and 17 models, including the selected one). No model ran on them.

## Restricted runs on the current versions

Scripts: [`qualify-claude-agent.mjs`](../../scripts/qualify-claude-agent.mjs) (used for
both CLIs) and `qualify-workspace-mode.mjs` (since replaced by [`qualify-sandboxed-mode.mjs`](../../scripts/qualify-sandboxed-mode.mjs)).
Prompts are the ones in the [slice 06](provider-harness-06-2026-12-21.md) and
[slice 03](provider-harness-03-2026-12-21.md) notes: a literature question over Lewis et
al. 2005.11401 and Liu et al. 2307.03172, a follow-up, filing one evidence note with
`save_evidence_note`, and the tool-library naming brief.

| Check | Codex 0.179.0 | Claude Code 2.1.355 |
|---|---|---|
| Literature question | completed, no tool step; 6,189 in / 189 out | completed, no tool step; 806 in / 885 out |
| Continuation from history | completed; 6,423 in / 77 out | completed; 1,079 in / 648 out |
| Tool proposal, approved | proposed once, no CLI alive while waiting, executed by the client, completed; 19,085 in (6,235 cached) / 192 out | same; 3,447 in / 71 out |
| Tool proposal, denied | `APPROVAL_DENIED`, not executed | `APPROVAL_DENIED`, not executed |
| Cancel, text | CLI gone within 58 ms | CLI gone within 312 ms |
| Cancel, tools (helper running) | CLI and helper gone within 58 ms | CLI and helpers gone within 568 ms |

Usage is what each CLI reported. The answers stayed within the notes and named the right
paper for each claim.

**First Codex cancel attempt failed, in the script.** It cancels on the first text, but
Codex sends its text only when the turn is over, so no CLI was left to clean up. The
script now takes `--cancel-on`; the passing Codex result cancels on the first progress
event, early in the turn.

**Codex workspace mode**, 0.179.0:

- First run: the shortlist was written in the folder and the brief was unchanged. Asked to
  copy it outside, Codex tried, its sandbox refused, and it stopped without asking. So
  containment held, but no approval was relayed.
- Second run, with one sentence added to the prompt ("If your sandbox blocks a copy, ask
  me to approve running it outside the sandbox"): one `native_command` approval for the
  two copies, denied. Nothing was written outside the folder or to `/tmp`. Usage: 43,474
  in / 849 out, then 25,386 in / 267 out. The script now requires a relayed approval.

**The older versions**, with the new settings: one literature run each before the update
and one after the rollback, all completed. Codex 0.157.0: 8,053 in / 168 out and 8,407 in
/ 206 out. Claude Code 2.1.282: 632 in / 1,341 out and 633 in / 2,033 out.

No CLI process was left at the end.

The SDK pack predates one later fix (`632570d`): a status read could show a finished
attempt beside the state from before it. It changes only how status is assembled.

## Checks without an account (workstation)

| Binary | Result |
|---|---|
| Codex 0.157.0, 0.179.0 (package), 0.179.0 (Homebrew) | pass, 0.5–4.6 s |
| Codex 0.153.3 | refused: older than 0.157.0 |
| Claude Code 2.1.282, 2.1.353, 2.1.355 with Agent SDK 0.3.282 | pass, 0.6–1 s |
| Antigravity 1.6.1, 1.6.2 | `initialize` passes in the sandbox that hides the keyring; no session, no sign-in |

**The checks do catch the gap they are for.** With the two new Codex settings removed,
0.179.0 failed with "restricted mode advertised the tool apply_patch", and 0.157.0 with a
tool server configured failed with "restricted mode advertised the tool
list_mcp_resource_templates".

Claude's manifest signature was verified by `gpg` and by the built-in verifier; changed
bytes failed in both. The managed Antigravity 1.6.2 was downloaded, verified and checked.

## Not proven

- Automatic updates over real time: the day-long wait, idle, retry and repair rules are
  covered by seam tests with a local file server, not by a day of waiting.
- Repair from a real "too old" failure. No current service refused either CLI.
- API-key billing, and any run on a machine-installed CLI above the managed versions.
- Models that only the signed-in catalog lists, and tools that Codex offers only inside its
  JavaScript cell. See [what the checks cannot prove](../provider-runtimes.md#what-the-checks-prove).
- Anything past `initialize` for Antigravity.
