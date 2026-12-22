# Claude sign-in: what was observed before a real sign-in (slice 05)

Date: 2026-12-22. Machine: the developer's Linux x64 workstation, Claude Code 2.1.353.

**No account was signed in or out.** Each login below was started in a new empty private
profile, observed until its prompt, and cancelled. This is a connection check of the
sign-in program, not a sign-in, a model run or application acceptance.

## `claude auth login` as it prints

| Flag | Printed link | Origin given to a local browser |
|---|---|---|
| `--claudeai` | `https://claude.ai/oauth/authorize?…` | `claude.com`, returning to `http://localhost:<port>` |
| `--sso` | the same, with `login_method=sso` | the same |
| `--console` | `https://platform.claude.com/oauth/authorize?…` | `platform.claude.com`, returning to `http://localhost:<port>` |

- All output is on stdout: a line saying a browser is opening, the link on its own line,
  then `Paste code here if prompted > ` without a line end. Versions 2.1.292 and 2.1.318
  put the link on the same line as its introduction.
- The link handed to `$BROWSER` returns to a local port, so it is no use to a remote
  user. The printed link leads to a page that shows a code.
- By the program's own strings, a malformed code prints `Invalid code. …` on stderr and
  the program keeps waiting; a failed login prints `Login failed: …` and exits 1. Neither
  was provoked.

## Through the host's own attempt lifecycle

`providerSetup` with the compiled methods started each of the three logins with the
installed binary, after its version checks. Each attempt reached `waiting` with a link on
the origin above in under a second. Cancelling ended the program and left no profile
and no `auth login` process.

`claude auth status --json` exited 0 before and after, and the modification time of the
machine's own credential file did not change. The file was not opened.

## Pending: needs a person

A complete sign-in, its verified identity, a run on the new profile, and the refused-code
path. The exact steps are in the
[harness README](../../specs/provider-harness/README.md#sign-in-session-for-the-user).
