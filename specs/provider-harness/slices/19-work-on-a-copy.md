# 19 — Work on a copy

## Contract unlocked
A sandboxed run can work on a private copy of a granted folder: `workspaceCopy: true`. The
folder itself is never changed. What the agent made comes back with the result, and the
caller decides what to keep. Needs 14, 18.

## Why
A tricked agent can plant something in a real project that runs later, when its owner opens or
builds it. The sandbox does not help there, because the project is the one place the agent may
write (user, 2026-12-24: agreed as a step before phone access).

## Seam
- One request field, valid only with `mode: "sandboxed"` and a `workspace`. It needs no grant of
  its own: it allows less than the same request without it.
- **The driver makes the copy** where it otherwise makes a fresh folder, and deletes it the same
  way. The state to compare with is taken from the copy.
- The copy holds regular files, folders and links as links. It never shares a file with the
  original (no hard links), and leaves out sockets, pipes and devices. Files are opened without
  following links and must still be at the path that was listed.
- At most 100,000 files and 1 GB, checked while copying, because the temporary directory may be
  memory.
- **The folder rules apply to the original**: a folder that holds the home directory or touches
  the account profile is refused before anything is copied.
- Files come back as they do from any sandboxed run. New for all sandboxed runs: `removedFiles`
  counts and names what the agent deleted.
- A run that fails or is cancelled leaves nothing uncertain.

## Not here
Keeping the copy and applying chosen changes on the host. That needs retention, a new route and
a remote write into a host folder; it belongs to phone access, if an app cannot write the files
itself. On-device runs: nothing confines them to a copy.

## Verification
- Seam tests: the copy, its limits, what it refuses, the request rules, all four clients.
- Real runs on Prometheus with Codex and Claude: a realistic edit, addition and deletion; the
  original is byte-identical afterwards, also after a cancel; the same as a job.
