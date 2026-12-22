# 13 — Several accounts per provider, with one-click switching

## Contract unlocked
A user keeps several of their own accounts signed in per provider and chooses which one
the next run uses. Needs 12; sign-in methods come from 04, 05 and 08.

## Seam
- **Add account** offers two choices: use this computer's existing sign-in, or add a
  separate account. A separate account gets its own private profile (`CODEX_HOME`,
  `CLAUDE_CONFIG_DIR`, `agy --gemini-dir`) and never changes the machine's sign-in.
- One managed binary serves every profile.
- Antigravity profiles set `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`. It is undocumented, so
  sign-in must confirm the profile itself holds the account (file existence only, never
  contents), and fail if it does not.
- **At a limit:** the run fails with `RATE_LIMITED`, now carrying the reset time when the
  vendor reports one and the ids of the caller's other granted connections for the same
  provider. The panel or app shows each one's remaining usage from Usagestat and offers
  **Switch**. Unknown usage is shown as unknown.
- Switching changes the connection for the next run. It is always a person's action.
  A continued conversation uses the existing portable history.

## Never
No automatic switching, rotation, pooling or load balancing, and no "always switch"
setting. No token extraction or proxying. Accounts are the user's own.
Terms basis: [choices.md](../choices.md).

## Verification
- Two profiles on one binary; signing out of one leaves the other and the machine's own
  sign-in unchanged. Needs the user for the second sign-in.
- Seam tests: the suggestion lists only granted connections, no code path starts a run on
  another connection by itself, unknown usage display.
- A real limit event is not forced. Record it when one occurs.
- Panel gate as in the README.

## Landed (2026-12-22)
Everything above is built. The real switching check ran on Prometheus with two connections
on **one** account, so it proves switching and not account separation:
[note](../../../docs/validation/provider-harness-13-2026-12-22.md). Two real accounts wait
for the user: [sign-in session](../README.md#sign-in-session-for-the-user). Choices are in
[choices.md](../choices.md#several-accounts-and-switching-slice-13).
