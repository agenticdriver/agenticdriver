# 18 — Sandboxed and on-device runs that outlive the connection

## Contract unlocked
A sandboxed or on-device run can be submitted as a [detached job](../../../docs/jobs.md). It
goes on when the caller disconnects, waits for approvals, and keeps its events and files for a
caller that returns. Needs 03, 14, 15.

## Why
Work already paid for in tokens should finish and be delivered after a reconnect, not stop
because a phone lost signal (user, 2026-12-24). Until now jobs refused these modes.

## Seam
- `run`/`stream` are unchanged: they stop when the caller disconnects. A job goes on. That is
  the caller's choice, made when it starts the work.
- A host with `jobs` accepts it, and `jobs.nativeRuns: { maxActiveMs }` changes the limit of two
  hours, so that an unwatched agent cannot spend without end. `false` refuses it. (First the host
  owner had to turn it on; changed on 2026-12-25, see [choices](../choices.md).) Time spent waiting for an approval does not
  count. A run that reaches it is cancelled with `JOB_TIME_LIMIT`.
- Interactive approvals in such a job need `expiresAfterMs`: a waiting run holds a worker and
  one of its account's places, so the caller must say for how long.
- **The same grants as a foreground run**, from one owner: `deviceAccess`, the reserved
  approval names, workspaces and setup profiles. They are checked at submission, before
  dispatch and while the job runs. `deviceAccess` is looked up each time and never stored.
  Paired connections and application authentication still cannot start or read on-device runs.
- Approval events are part of the job's log. An approval is open while the job is running and
  no `approval.resolved` for it follows. The decision goes to `/v1/approvals/decisions` as
  before; a late one is refused with `APPROVAL_NOT_FOUND`.
- The files a run returns, its text included, fit in one stored event, so a finished result is
  not lost for its size.
- A host restart still ends the run as `interrupted`. Nothing is started again.

## Not here
The live event route, HashConnect sign-in, `if_gone` with a waiting time ("gone" needs a watched
stream), approvals from paired devices, sessions and application tools in jobs.

## Verification
- Seam tests for every grant and refusal, the time limit, and the job event log in all four
  clients. No pretend agent.
- Real runs on Prometheus: Codex and Claude sandboxed, Codex on-device with `ask`. Submit, end
  the client process, return with a new one, approve, receive the files. Cancel one while it
  waits; the agent process is gone.
