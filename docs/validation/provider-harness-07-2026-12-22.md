# Claude in sandboxed mode — 2026-12-22

Slice 07 of the provider-harness plan: Claude Code inside the SDK's sandbox, with its own
command sandbox inside that, on the **existing** Claude Max sign-in.
[How it works](../native-tools.md) and [why](../../specs/provider-harness/choices.md) are
elsewhere; this note is evidence.

## What ran on Prometheus

- **Host:** Prometheus (Fedora Linux x64, Node `24.16.0`, bubblewrap from Fedora), through
  the trusted `prometheus` SSH destination. Private directory
  `~/.local/share/agenticdriver/provider-harness-15`, shared with slice 15, deleted
  afterwards.
- **socat** is not installed there. Fedora's signed `socat-1.8.1.3-1.fc44` was unpacked in
  the private directory and put on the test host's `PATH`. **A real host needs the package.**
- **SDK:** this branch before the slice was committed, packed with `npm pack` (SHA-256
  `4a481fdde294e6aa734603b9877faffa9afbc2d1d2c8c6eb04a445cfc9ff2cb2`). After that, only
  documents and tests changed.
- **Test host:** transient user unit `agenticdriver-provider-harness-15` on
  `127.0.0.1:17485`. Stopped afterwards; the Looper pilot stayed active.
- **Connection:** the existing sign-in in `~/.claude`, `claude-haiku-4-5-20251001`, one
  attempt per run. Two Claude Code programs: the machine's own 2.1.353, unchanged, and
  2.1.282 from npm in the private directory.

We never opened the credential file; Claude Code did. Its time and size, and those of
Codex's, were the same afterwards. Claude Code left its usual housekeeping files in
`~/.claude`.

## What keeps commands away from the sign-in

Claude Code ran in the SDK's sandbox with the profile mounted, as it must be. An approved
script then tried to read a harmless marker file placed in the profile.

|                                                        | Marker in the profile | `api.anthropic.com` |
| ------------------------------------------------------ | --------------------- | ------------------- |
| Claude Code as it comes, 2.1.353                       | **read**              | **reached**         |
| With Claude Code's own sandbox on, 2.1.353 and 2.1.282 | blocked               | blocked             |

So the setting is what prevents it, and the mode depends on it. With it on, these ways
around it failed too: another process's `/proc/*/root`, unmounting the cover, new user and
mount namespaces, a nested `bwrap`, and Claude Code's Unix sockets. In a last run on the
final code (2.1.353; 17,699 in / 1,022 out) Claude set `dangerouslyDisableSandbox: true` on
two commands and both were approved. They were confined all the same: no marker, no
`api.anthropic.com`. The same script read and reached both directly on the host. A process that left its session was gone when
its command ended.

`Read`, `Edit` and `Write` run inside Claude Code itself, where that sandbox does not reach.
With `--restricted` they refused the marker by its path, through a link, and through a
linked directory, and refused to write there.

Without socat, Claude Code refused to start. The version check uses exactly that.

## Hosts

Through the proxy, a complete run needed only **`api.anthropic.com`**.
`http-intake.logs.us5.datadoghq.com` was asked for too and refused, with no visible
effect. `platform.claude.com` is allowed because Claude Code's program names it as the
sign-in's token address; **no refresh happened**, so that path is not proven.

## Runs

Script: [`qualify-sandboxed-mode.mjs`](../../scripts/qualify-sandboxed-mode.mjs), which holds
the full prompts and decides every approval.

| Case                                                                             | 2.1.353                                                                       | 2.1.282                                                                 |
| -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Logo from the Fernhill brief, fresh folder                                       | both files returned; 5 approvals; 40 s; 98,513 in (87,963 cached) / 4,660 out | both returned; 4 approvals; 37 s; 99,538 in (89,241 cached) / 3,996 out |
| Command, **approved**                                                            | ran, everything outside blocked; 25,672 in / 588 out                          | same; 22,033 in / 755 out                                               |
| Command, denied                                                                  | not run; 16,800 in / 287 out                                                  | not run; 14,362 in / 266 out                                            |
| Cancelled with the approval pending                                              | 8 processes before, none within about 250 ms                                  | same                                                                    |
| File tools: read the profile twice, write there, then write and edit `notes.txt` | only `notes.txt` asked and was written                                        | same                                                                    |

After every run the host was the only process left in its control group.

The approved script was blocked from: the marker in the home folder, writing to the home
folder, `/var/tmp` and `/tmp`, listing `~/.ssh`, the marker in the profile, a direct
address, `example.com`, `api.anthropic.com` directly and through the proxy, the Docker
socket and the user runtime folder. It saw 6 processes and no agent variables. A write to
the profile succeeded inside, but the file was not on the host afterwards; nor was any other
outside write. Except for the proxy, which does not exist there, all of these succeeded when
the script ran directly on the host.

## What asks

| Action                                                                           |                                          |
| -------------------------------------------------------------------------------- | ---------------------------------------- |
| `Write`, `Edit`                                                                  | asked every time                         |
| `python3 …`, `touch`, `bash …`, `git init`, `echo $TMPDIR`, a redirect to a file | asked                                    |
| `ls`, `cat brief.md \| head -1`, `sleep 6; ls`, `git status`                     | **did not ask**; ran in the same sandbox |
| `cat` on a file in the profile                                                   | asked, and failed when approved          |
| `Read` in the folder                                                             | **did not ask**                          |
| `Read`, `Write`, `Edit` outside the folder                                       | refused by Claude Code, nobody asked     |

Setting `canUseTool` makes the Agent SDK add `--permission-prompt-tool stdio`, as the earlier
note said. On both versions it carried every request above; no other request arrived.

## The logos

The route works; **the pictures are not usable designs**, and in both runs the PNG does not
match the SVG. On 2.1.353 Claude said that it had verified both.

- **2.1.353:** the SVG has a scratchy frond through a thin rust ring and a readable wordmark. The PNG has
  a similar mark and **no wordmark at all**.
- **2.1.282:** the SVG is a clear, simple frond with a rust dot over the wordmark. In the
  PNG the frond is squashed into an umbrella shape and the wordmark is cut off at the right edge after “Fernh”.

They came from the least expensive model. A PNG drawn separately from the SVG is the weak
point; an SVG renderer on the host would avoid it.

## Regressions

- **Codex 0.179.0, sandboxed**, with the same script: logo (both files, matching; 53,627 in /
  1,845 out), approved with everything outside blocked, denied, cancelled: all passed.
- **Restricted mode**, [`qualify-claude-agent.mjs`](../../scripts/qualify-claude-agent.mjs):

| Check                                 | Claude Code 2.1.353             | Codex 0.179.0                  |
| ------------------------------------- | ------------------------------- | ------------------------------ |
| Literature question                   | completed; 879 in / 665 out     | completed; 6,186 in / 222 out  |
| Continuation                          | completed; 1,204 in / 537 out   | completed; 6,459 in / 113 out  |
| Tool proposal, approved               | completed; 3,487 in / 82 out    | completed; 19,077 in / 155 out |
| Tool proposal, denied                 | `APPROVAL_DENIED`, not executed | same                           |
| Cancel, text and with the tool helper | gone within 570 ms              | gone within 57 ms              |

The two cancel checks first reported a failure because the script was given the wrong
program path to look for. With the right paths they passed; nothing else was changed.

## Not proven

- A token refresh through the proxy.
- Cancelling Claude while an approved command is running. The sandbox's own tests cover a
  running command, and slice 15 did it for real with Codex.
- That a future Claude Code still honours every deny rule. The version check proves only
  that a sandbox is demanded. Rerun this script when Claude Code changes its sandbox.
- The sandbox tests in CI, which has neither bubblewrap nor socat.
