# 14 — Sandboxed mode

## Contract unlocked
The run mode contract: `restricted` (default) | `sandboxed` | `device`. This slice
replaces 03's workspace mode with `sandboxed`, on Codex. Needs 03, 12.

## What it is for
The agent makes files itself: logos, SVGs and other assets, converted or generated with
real tools. The app then receives those files.

## Seam
- `RunRequest.mode` replaces the bare `workspace` field (hard cutover). `sandboxed` runs
  in either a granted folder (`workspace` id) or a fresh private folder made for the run.
- One sandbox owner, `src/sandbox.ts`: bubblewrap around the **whole** vendor process, so
  every child, including an approved command, stays inside.
  - Writable: the run's folder, the account profile, a private temp directory.
  - Hidden: the home directory, `/run/user/UID` (D-Bus, keyring, agents), Docker and
    other sockets, other accounts' profiles. System programs are read-only.
  - Codex's own `workspace-write` sandbox stays on inside it; nested user namespaces must
    therefore be allowed.
- **Network:** only the vendor's own endpoints, through a CONNECT allowlist proxy.
  Unproven with ChatGPT sign-in (openai/codex#20844), so probe this first. If it cannot
  work, stop and report; do not ship an open network under the name "sandboxed".
- **Known limit to document:** the agent process needs its own sign-in, so a command that
  escapes Codex's inner sandbox but not ours could read that one profile.
- Files the run created or changed are returned through the existing artifact path, with
  size and count limits and no symlink following.
- Approvals: 03's relay is unchanged. Because an approved command is now confined, this
  answers open question 5: keep relaying.
- No bubblewrap on the host → the mode is unavailable, never silently weaker.

## Verification
- Real Codex run on Prometheus: a logo as SVG plus PNG from the Fernhill brief, returned
  to the caller.
- A real approved command that tries to write outside, read `~/.ssh` and reach another
  host: all three fail. This is the approve path 03 never exercised.
- Restricted regression runs. Seam tests for mounts, proxy allowlist and collection.

## Then
07 (Claude) and 09 (ACP) implement `sandboxed` on this owner instead of "workspace mode".
Image generation itself lives on the unmerged `image-output` branch and is not part of
this slice.
