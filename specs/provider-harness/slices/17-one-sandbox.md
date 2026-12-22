# 17 — One sandbox for every agent

## Contract unlocked
A sandboxed run protects the account's sign-in in the same way whatever the agent is, without
relying on that agent's own sandbox. Needs 07, 14. Unblocks 09.

## Why
Until now each vendor's own command sandbox kept commands from the sign-in. That had to be
proven for every agent and every version. The user asked for one way that works for all
(2026-12-22).

## Seam
- The agent's sandbox has no `/usr`: only the agent, its libraries, its profile, the run's
  folder and stand-ins for the shells. A stand-in passes a command over named pipes, because
  agents block sockets in their own command sandboxes.
- The SDK runs each command in a second sandbox: the host's programs and the run's folder, no
  profile, no agent environment, no network.
- The agent's sign-in file is covered once it has started and before it gets a prompt.
- **While it is covered, the sign-in service is unreachable.** This rule protects the account:
  vendors replace the old sign-in when they renew it, so an unsaved one is lost.

## Verification
- Tests of both sandboxes, the cover and its order with sign-in connections.
- `scripts/qualify-sandboxed-mode.mjs` for each vendor on its oldest and newest supported
  version; setup profiles and restricted mode unchanged.
- A real renewal during a run, one at the start, and one by another session.
