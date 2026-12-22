# 15 — On-device mode

## Contract unlocked
`mode: "device"`: the agent works on the real machine with the host user's permissions,
like a coding agent in a terminal. Needs 14.

## Seam
- Off unless the host owner turns it on in host config **and** grants it to a specific
  token. Paired connections cannot receive it. It is never a default or a fallback from
  `sandboxed`.
- The agent starts in a granted folder. That is a starting point, not a boundary.
- Every command and file change is relayed for approval by default. The host owner may
  allow a token to run without asking; an app cannot turn approvals off for itself.
- Codex runs with `approvalPolicy: "untrusted"`; confirm its exact behaviour against
  the current source. Claude and ACP follow on their own owners.
- The panel labels these grants plainly: "Full access to this computer".
- Runs are recorded with the approvals given. A stopped run reports `uncertain`.

## Verification
Real Codex run on Prometheus in a throwaway folder: an approved edit is written, a denied
command has no effect, and a token without the grant is refused before dispatch.
