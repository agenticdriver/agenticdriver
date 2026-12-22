# One sandbox for every agent — 2026-12-22

Slice 17 of the provider-harness plan: commands run in a sandbox of their own, and the
agent's sign-in is covered while it works. [How it works](../native-tools.md#what-is-confined)
and [why](../../specs/provider-harness/choices.md) are elsewhere; this note is evidence.

## What ran on Prometheus

- **Host:** Prometheus (Fedora Linux x64, Node `24.16.0`, bubblewrap `0.11.0`), through the
  trusted `prometheus` SSH destination. Private directory
  `~/.local/share/agenticdriver/command-sandbox` and a transient user unit on
  `127.0.0.1:17491`.
- **SDK:** this branch, packed with `npm pack`. The Claude Code runs used pack `857cec8a…`; the
  Codex sandboxed runs used `14a037c8…`, which differs only in how it finds shells in Codex's
  package.
- **Connections:** the existing sign-ins. Codex with `gpt-6-luna`, medium (Plus); Claude Code
  with `claude-haiku-4-5-20251001` (Max).

## Sandboxed runs

Script: [`qualify-sandboxed-mode.mjs`](../../scripts/qualify-sandboxed-mode.mjs), which holds
the prompts. All cases passed. Tokens are in (cached) / out.

| Case                                   | Claude Code 2.1.353           | Claude Code 2.1.282           | Codex 0.179.0                 | Codex 0.157.0                 |
| -------------------------------------- | ----------------------------- | ----------------------------- | ----------------------------- | ----------------------------- |
| Logo from the Fernhill brief           | 32 s; 64,513 (57,268) / 3,992 | 39 s; 57,930 (46,625) / 5,325 | 41 s; 50,637 (40,932) / 1,852 | 54 s; 60,698 (50,481) / 2,583 |
| Command, approved: all outside blocked | 18,001 / 612                  | 16,903 / 616                  | 22,919 / 187                  | 22,175 / 238                  |
| Command, denied: not run               | 11,788 / 244                  | 17,008 / 350                  | 15,149 / 129                  | 14,660 / 152                  |
| Cancelled with the approval pending    | no process left               | no process left               | no process left               | no process left               |
| File tools pointed at the profile      | refused; 19,915 / 1,205       | refused; 25,193 / 1,250       | not a case                    | not a case                    |

The marker in the account profile was never seen. The logos of an earlier pack, from Claude
Code 2.1.353 and Codex 0.179.0, were looked at: readable files, and plain work from small models.

**Found by the oldest Codex:** it keeps its `zsh` in another folder than the code expected, so
the sandbox could not be built. Shells are now found wherever they are in the package.

## Renewing the sign-in

Claude Code's clock was moved nine hours ahead inside the sandbox (libfaketime 0.9.14, Fedora's
signed package), so its access had run out. It was set right again when the sign-in service was
contacted. The task was a three-step opening-hours notice.

| Case                                      | Result                                                                                           |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Runs out during a run                     | renewed, saved, all three steps done; 24,985 in / 545 out                                        |
| Has run out when the run starts           | renewed, saved, all three steps done; 24,825 in / 568 out                                        |
| Another session renews it during the run  | read again without renewing, done. Imitated: the file got a new time and the clock was set right |
| Renewal refused (sign-in service blocked) | the run fails, the file is unchanged                                                             |

The first two were real renewals of the Max sign-in. `claude auth status` reported it as signed
in after each, and a new `claude -p` process worked after the first renewal.

What this showed on the way:

- Claude Code does not contact the sign-in service while the file is covered. It ends the turn
  with "Not logged in", so the SDK must uncover the file and continue.
- With the cover showing the renewed file's time, it read the file again and stopped a second
  time. With the earlier time it went on.

**Codex 0.179.0** was asked to renew with its own request, `account/read` with
`refreshToken: true`, in the SDK's sandbox (pack `f0bd2c5b…`):

- With the file covered it did not contact the sign-in service, stayed signed in and left the
  file unchanged.
- With the file uncovered it contacted the service and saved the renewed sign-in.
- Outside, `codex login status` and a new `codex exec` with `gpt-6-luna` worked afterwards.

By its source, it does the same by itself while it loads its configuration, before it answers
the first request.

## Unchanged modes

- Restricted mode, [`qualify-claude-agent.mjs`](../../scripts/qualify-claude-agent.mjs):
  literature, continuation, approve, deny and cancel passed for both.
- Setup profiles, [`qualify-setup-profile.mjs`](../../scripts/qualify-setup-profile.mjs): all
  default cases passed for both.

## Not proven

- Codex access that runs out by itself, at the start of a run or during one.
- A Claude Code run in which the access runs out twice, over eight hours apart.
- Any other agent. An early prototype ran OpenCode's commands this way; the adapter is slice 09.
- CI does not install bubblewrap, so the sandbox tests skip there. They ran on a Fedora 44
  workstation.
