# Switching between two connections — 2026-12-22

Slice 13 of the provider-harness plan. [How it works](../provider-sign-in.md#existing-sign-in-or-a-separate-account).

**Both connections used the same account.** This proves that a person can switch
connections and carry a conversation over. It does **not** prove that two accounts stay
separate. That needs a second sign-in, which waits for the user.

## What ran on Prometheus

- **Host:** Prometheus (Linux x64, Node 24.16.0), private directory
  `~/.local/share/agenticdriver/provider-harness-13`, transient unit
  `agenticdriver-provider-harness-13` on `127.0.0.1:17473`. An interruption the same day
  left nothing there: the directory did not exist before this run.
- **SDK:** this branch with slice 13, packed with `npm pack` (SHA-256
  `c5dd63774024f74800f7a0bb7b98e0d183eae6f14e651d9427b18e215c521b13`), with
  `@anthropic-ai/claude-agent-sdk@0.3.282`.
- **Connections:** `claude-work` and `claude-home`, both the machine's `claude` 2.1.353 and
  its existing claude.ai sign-in (`max`). Model `claude-haiku-4-5-20251001`, listed by both.

| Step | Connection | Result |
|---|---|---|
| Summarise a three-email thread about a room booking, with open decisions and owners | `claude-work` | completed; 832 in / 1,121 out |
| Read the session's visible history (2 messages), open a session with it on the other connection | – | created |
| "Draft Priya's reply to Marco. Answer both of his questions using the amounts and limits above" | `claude-home` | completed; 1,070 in / 656 out |
| Use the first session on the second connection | `claude-home` | refused, `SESSION_PROVIDER_MISMATCH` |

The reply could only come from the carried history: it used the 75-person room limit, the
70-person catering limit, the 400 GBP budget and the 150 GBP approval limit, none of which
the second prompt repeats. One slip in the first answer: it named Marco as the owner of the
registration cap, which the thread leaves to Priya.

The host's usage log holds exactly two runs, one per connection. The first session stayed
at revision 1 after the switch.

A third run, "three short subject lines for an email asking volunteers to confirm",
completed on a separate host started with `agenticdriver setup`. It rehearsed the
[sign-in session](../../specs/provider-harness/README.md#sign-in-session-for-the-user)
commands up to the point where a person signs in. No sign-in was started.

The Claude credential file's modification time and size, `claude auth status`, the `claude`
binary's hash, `~/.claude/projects` and the running user services were the same before and
after. The unit is stopped and the directory deleted.

## Not a real limit

No account was run to its limit. The suggestion, its grant filter and the reset times are
covered by `tests/account-switching.test.ts`. Record a real `RATE_LIMITED` here when one
happens.

## Panel

Captured at desktop and phone width: the limit card with fresh, out-of-date and unknown
usage, an API-key alternative, no permitted alternative, and after a switch. The home, failed sign-in
and existing states did not change against the panel before slice 05; only the wording and order of
connection methods did. Two unprimed reviews led to these fixes: the confirmation now
appears where the button was, usage is one line per window, a card without choices says why,
and the billing note on an API key is as prominent as the usage.

Left as they were, because they predate these slices: on a phone, **Add provider** and the
selected account can sit beyond the edge of the sideways list; "ready" describes the
catalogue, not the allowance; the icon settings of the selected provider show while adding
another.

## Pending: needs a person

Two real accounts on one CLI, and signing out of one of them. Steps:
[sign-in session](../../specs/provider-harness/README.md#sign-in-session-for-the-user).
