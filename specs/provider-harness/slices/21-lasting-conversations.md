# 21 — Conversations that last, and background runs by default

## Contract unlocked
1. A conversation survives a host restart when the host owner gives `sessions.path`.
2. A conversation can go on after a turn that was cancelled, failed, timed out or cut off.
3. A host with `jobs` accepts sandboxed and on-device jobs without `nativeRuns`. Needs 18, 20.

## Why
The user (2026-12-25) said yes to all of these, 1 and 2 before phone access. On 3 they had asked
why the host decides what the application should. The HashConnect thread reviewed what a returning
device needs: the same id, a revision it can read, a clear sign that the last turn was cut off,
never an automatic second run, and `subject` as the owner across devices.

## Seam
- **Same handle, same API.** `{ id, revision }` and the four session calls do not change.
- **A stopped turn moves the revision on.** The state is `interrupted`, the next turn is accepted
  with the new revision, and the old one gives `SESSION_REVISION_CONFLICT`. So an application must
  read the conversation, and sees what happened, before it can go on. A blind repeat of the lost
  request still never runs. 
- **The history says what happened.** It gets the turn's input, and as the answer
  "[This turn was stopped before it finished. Its answer is missing, and what it changed may be
  incomplete or gone.]", so the user and the next agent both know. Kept files stay those of the last
  finished turn.
- **Busy until the agent has ended.** A run reports its cancel at once, while its process may
  still be ending. The conversation is `running` until the provider's call has settled, so two
  agents never share a folder.
- **`native` conversations stay closed** after a stopped turn, with `SESSION_INTERRUPTED`: their
  provider state may end in an open tool call, and we cannot run one for real yet.
- **All kept files together have a limit**, and with a file they are read only when a run needs
  them.
- **The store is written through, in this order:** `running` with the input before the provider is
  called; the finished turn before `run.completed` is sent. A refused write before the provider
  is called means that nothing ran. What is `running` when the host starts was cut off.
- **Job and conversation are separate files.** A crash between them leaves the conversation ahead
  of a job that says `interrupted`; reading the conversation then shows the finished answer. The
  other way around cannot happen: no job names a revision that was not saved.
- **SQLite, one private file, one owner.** The host holds SQLite's exclusive lock while it runs;
  a second host gets `SESSION_STORE_BUSY`. A crash frees it. Retention goes on by the clock while
  the host is off. Only `serve` and the desktop app
  open it, not `doctor` or the panel command.
- **Without `path`, conversations stay in memory** as before. With `path` but no opened store
  (an embedder that forgot it), sessions are unavailable, never silently in memory.
- **`jobs.nativeRuns`** is `{ maxActiveMs }`, two hours of work when absent, `false` to refuse.
  Grants do not change: on-device runs still need `deviceAccess`, and a token still needs `jobs`.

## Not here
- `if_gone`, live events, HashConnect sign-in, the limit on the job itself. Phone access; not started.
- Encryption of the file. It is private like the job file, which already holds the same prompts.

## Verification
- Seam tests: restart from the same file, a turn cut off by a killed process, revision after each
  kind of stop, refused writes, second owner, expiry while off, deletion from the file.
- Real runs on Codex and Claude: a logo job; the host killed with `SIGKILL` during the next turn;
  restart; the old handle refused; "make it blue" on the same file; then a cancel and a new turn.
