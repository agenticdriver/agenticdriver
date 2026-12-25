# 20 — Continue a conversation in the background

## Contract unlocked
A [detached job](../../../docs/jobs.md) can continue a [conversation](../../../docs/sessions.md):
`request.session` is accepted in `submitJob`. A sandboxed run in a conversation finds the files of
the run before it. Needs 18.

## Why
The user has a logo made, closes the phone, comes back and says "make it blue" (user, 2026-12-25,
through the HashConnect thread: "tell it to do it"). Jobs refused conversations. And a conversation
kept only text while a run's private folder was deleted with the run: in a real check on
2026-12-25, both agents then drew a different logo instead of changing the first.

## Seam
- **One conversation, whoever runs the turn.** A job and a foreground run use the same handle,
  `{ id, revision }`, in any order. The result of either carries the next revision.
- **The session stays in the host's memory.** Nothing of it goes to the job store but the handle
  in the request. After a host restart it is `SESSION_NOT_FOUND`, for a queued job too.
- **A job claims the session when it starts, not when it is submitted.** A client that repeats a
  submission whose answer was lost must get its job back, also when that job has already moved
  the conversation on.
- **A conversation's refusal is a failed job, not an uncertain one.** The session is claimed before
  the driver's first event, so nothing ran. Only `SESSION_*` codes before the first event count.
- **Grants:** submitting needs `continue` in `sessions`, checked at submission, before dispatch
  and while it works. Reading or cancelling needs `continue` or `read`, from the principal: a
  finished job stays readable when its session is gone. An absent grant is no grant.
- **The files stay with the conversation, not the folder.** The next run without a granted folder
  gets the last one's files in its own new folder, within the limits for returned files. So
  memory has a bound, and there is no folder to clean up. The agent is told what did not fit.

## Not here
- **Surviving a host restart.** It needs a durable session store, retention across restarts and a
  rule for a turn that was cut off. Ask the user first.
- Continuing after an interrupted or cancelled turn, and queueing a follow-up behind a running one.
- HashConnect sign-in, the live event route, `if_gone`, application tools in jobs.

## Verification
- Seam tests: grants, each refusal and its job state, reading without the session, the files.
  All four clients read a job's result with a session.
- `scripts/qualify-background-conversation.mjs` on Prometheus with Codex and Claude: a logo as a
  job, its caller killed; "make it blue" as a second job, its caller killed, which must keep the
  leaf's exact paths and use a tagline found only in the first reply; a foreground run on that
  result; a cancelled turn and the refusal after it.
