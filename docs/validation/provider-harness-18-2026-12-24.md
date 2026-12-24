# Runs that outlive the connection — 2026-12-24

Slice 18 of the provider-harness plan: sandboxed and on-device runs as detached jobs.
[How it works](../jobs.md#sandboxed-and-on-device-jobs-unreleased) and
[why](../../specs/provider-harness/choices.md) are elsewhere; this note is evidence.

## What ran on Prometheus

- **Host:** Prometheus (Fedora Linux x64, Node `24.16.0`), through the trusted `prometheus` SSH
  destination. Private directory `~/.local/share/agenticdriver/background-runs`, one transient
  user unit per check on `127.0.0.1:17501-17507`. All removed afterwards.
- **SDK:** this branch, packed with `npm pack` (`5a896292…`).
- **Connections:** the existing sign-ins. Codex 0.180.0 with `gpt-6-luna`, medium; Claude Code
  2.1.357 with `claude-haiku-4-5-20251001`.

## Background runs

Script: [`qualify-background-runs.mjs`](../../scripts/qualify-background-runs.mjs), which holds
the prompts. In every case a separate process submitted the job, saw it start and was killed
with `SIGKILL`. Nobody was connected for a while. A new client then returned with the job's id,
decided the approvals and read the events. All cases passed.

| Case                                                                   | Codex                                                                                       | Claude Code                                                                      |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Sandboxed: logo from the Fernhill brief                                | 50 s; both files returned; 44,112 (33,654 cached) in / 2,427 out                            | 34 s, four approvals; both files returned; 54,172 (43,633 cached) in / 4,218 out |
| Sandboxed: cancelled while it waits                                    | cancelled, command not run, no process left                                                 | the same                                                                         |
| Sandboxed: 30 s limit, approved after 35 s, then a five-minute command | not stopped while it waited; `JOB_TIME_LIMIT` after it had worked for 30 s, no process left | the same                                                                         |
| On-device with `ask`: one edit in a page                               | 12 s; one read and one edit approved after the return; page updated; 19,964 in / 201 out    | not offered                                                                      |

The logos were looked at. Claude Code's is readable and plain. In Codex's PNG the mark is cut off
and the wordmark is missing: the file arrived whole, and the drawing is the small model's work.

Every event number was read exactly once, across the pages. A second decision for an approval
that had been answered was refused with `APPROVAL_NOT_FOUND`.

The foreground checks passed again on the same versions: `qualify-sandboxed-mode.mjs` for both
agents and `qualify-device-mode.mjs` for Codex.

## Claude Code's access runs out while an approval waits

The logo job again, with pack `e185d0c9…` of the same code. While the first approval was open and
nobody was connected, the clock inside Claude Code's sandbox was moved nine hours ahead, as in
[slice 17](provider-harness-17-2026-12-22.md#renewing-the-sign-in), so its access had run out. It
was set right again when the sign-in service was contacted. The approval came from a new client.

| Case                                      | Result                                                                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Has run out when the approval is answered | renewed and saved after the approval; both files returned; 61,921 (54,668) in / 3,718 out                                |
| Runs out again before the next approval   | renewed and saved twice in one run; both files returned                                                                  |
| Real 12-minute wait, clock untouched      | both files returned after 749 s; 52,385 (40,496) in / 3,804 out. The runs above renewed the same sign-in while it waited |

These were real renewals of the Max sign-in. `claude auth status` reported it as signed in after
each, and no process was left.

## Not covered

- An approval that really waits for hours. The clock was moved instead, and the longest real wait
  was 12 minutes.
- Runs of several hours. The logo runs stored about 16 KB of events for half a minute of work,
  so the default 8 MB per job lasts for about four hours of steady output.
- A host restart in the middle of such a run, and a grant withdrawn in the middle of one. Both
  use the job worker's existing path. A grant withdrawn before the agent starts is tested.
- Paired connections for on-device runs, which stay refused.
