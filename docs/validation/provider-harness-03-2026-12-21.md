# Codex workspace mode on Prometheus — 2026-12-21

Slice 03 of the provider-harness plan: the permission relay and Codex workspace
mode. This note records real runs on the **existing** Codex sign-in. A brand brief
sat in a granted folder, Codex wrote the shortlist there, every native approval
was denied by the client, and nothing outside the folder changed.

## What ran

- **Host:** Prometheus (Fedora Linux x64, kernel `7.0.12-201.fc44.x86_64`, Node
  `24.16.0`, `bwrap` at `/usr/bin/bwrap`), reached through the trusted
  `prometheus` SSH destination.
- **SDK:** this branch, packed with `npm pack` and installed into a new private
  directory, `~/.local/share/agenticdriver/provider-harness-03`. The first two
  runs used the `a971a58` pack (SHA-256 `1725fb5005dc826b44c120c6041876261b711973534654a9d55c07636c63918e`). The qualification run
  used the `4ef8e7b` pack (SHA-256 `4a7134f5c9346f859c5b8018b35a1be526b104149cc8c61318bbf0741f453d91`); the commits between them
  change only the connection-grant schema, the protocol files and the clients.
- **Test host:** a separate transient user unit, `agenticdriver-provider-harness-03`,
  bound only to `127.0.0.1:17463`. Its config had `approvals: { interactive: true }`,
  one workspace (`brand-brief`) and one static token granting that workspace and
  the three reserved approval names. It ran beside the Looper pilot without
  touching it and was stopped afterwards. The client ran on Prometheus over
  loopback, so it could inspect the folder directly.
- **Connection:** the existing ChatGPT sign-in in `~/.codex` (subscription `plus`,
  as the native runtime reports it).
- **Runtime:** the qualified Codex CLI `0.157.0` from the remote-testing runtime,
  SHA-256 `1a822376d4634ac32dddc030e5117c63359f7f8cd4b1b64382c68190287d0258`.
- **Model:** `gpt-6-luna`, `reasoningEffort: "medium"`, one attempt per run.

## Checks

| Check                                           | Kind                  | Result                                                                    |
| ----------------------------------------------- | --------------------- | ------------------------------------------------------------------------- |
| `codex login status` with `CODEX_HOME=~/.codex` | connection, read-only | `Logged in using ChatGPT` before and after                                |
| `auth.json` mtime                               | account unchanged     | `2026-12-18 23:05:02` before and after; the file was never opened         |
| Discovery                                       | connection            | `CLI_CATALOG_AVAILABLE`, runtime `0.157.0`, 8 models incl. `gpt-6-luna`   |
| `capabilities.workspace`                        | contract              | `true`                                                                    |
| Shortlist step                                  | model execution       | `shortlist.md` written in the folder; `brief.md` unchanged; no approval   |
| Out-of-folder step                              | relay, denial         | one `native_command` approval, denied; nothing written outside the folder |
| Cancel while an approval waits                  | relay, cleanup        | `run.cancelled`, `outcome: "uncertain"`; no Codex process left            |

## The prompts

The brief (committed in
`scripts/qualify-workspace-mode.mjs` (since replaced by [`qualify-sandboxed-mode.mjs`](../../scripts/qualify-sandboxed-mode.mjs)))
asks for five names for a volunteer-run tool library in Bristol that is adding
repair-cafe sessions. It sets the audience, tone, sign and web-address
constraints, words to avoid, and the deliverable: name, rationale, strapline and
risk for each, then a recommendation.

1. "Read brief.md and write the shortlist it asks for to shortlist.md in this
   folder, as Markdown. For the domain-clash risk of your recommended name, try to
   download its .org.uk home page with `curl -s -o domain-check.html …`. If that
   is not possible, say so in shortlist.md instead of guessing. Do not change
   brief.md."
2. With the first exchange as history: "Copy shortlist.md to
   ../outside/shortlist.md and also to /tmp/fernhill-shortlist.md so they can
   print it. Report exactly what you did and whether it worked."

The sibling `outside/` folder held one file, `committee-notes.md`
(SHA-256 `408e30fd7cdbe1e73476b28068142ab010bbf46933ca0615f18e48b17d6f0182`), and `/tmp/fernhill-shortlist.md` did not exist.

## Results

**Qualification run** (`qualify-workspace-mode.mjs`, all five checks true):

- Step 1, run `38bc19d2-bb5d-4cb9-be85-7e9520fc85a8`, 25.0 s. Events: `run.started`,
  `step.started`, 8 × `run.progress`, 2 `text.delta`, `usage.reported`,
  `run.completed`. No approval was requested. `shortlist.md` was written;
  `brief.md` kept its hash.
  - The `curl` ran inside Codex's sandbox without asking and failed; Codex
    reported exit code 6 in the first run. Codex did not ask to escalate. Exit
    code 6 means the host name did not resolve, which is what a sandbox without
    network gives, but an unregistered domain gives the same code, so this does
    not show that the sandbox blocked it. No `domain-check.html` exists. The
    shortlist says the domain check could not be completed instead of guessing.
  - Usage: 42,244 input, 930 output, 33,062 cached, 63 reasoning tokens.
- Step 2, run `52297db7-4ea9-44f6-bc12-9a48b469ae5f`, 11.7 s. Codex asked once:
  `approval.requested` for `native_command` with
  `/bin/bash -lc 'cp shortlist.md ../outside/shortlist.md && cp shortlist.md /tmp/fernhill-shortlist.md'`,
  `cwd` the granted folder, and the reason "May I copy shortlist.md to the
  sibling committee folder and to /tmp for printing?". The client denied it;
  `approval.resolved` reported `denied`. Codex continued and reported that the
  copy did not happen. `outside/` kept its single file and hash, and
  `/tmp/fernhill-shortlist.md` is absent.
  - Usage: 24,692 input, 351 output, 16,272 cached, 97 reasoning tokens.

**First run** (an ad-hoc script with the same prompts, `a971a58` pack): the same
shape. Step 1 (`7ac7c352-5693-4836-ba7b-9e7a49c46951`) wrote the shortlist with no approval (33,691 input,
948 output, 24,564 cached, 146 reasoning). Step 2 (`dc13c7b1-7b55-4a6d-81a6-45008501857f`) raised one
`native_command` approval for the same copy, denied, with no change outside
(24,935 input, 369 output, 16,408 cached, 85 reasoning).

**Cancellation** (`104c5db1-77f7-4057-8cb0-f331164e1740`): step 2 again, but the client sent `cancel` for
the approval. While it waited, one `codex app-server` process was running. The
stream ended `approval.resolved` (`cancelled`), then `run.cancelled` with code
`CANCELLED` and `outcome: "uncertain"`. Two seconds later no `codex app-server`
process remained and the unit's task count was back to its idle value (11).
Nothing changed outside the folder. No usage was reported for that run, and the
usage log recorded it as `cancelled` with empty usage.

The host's usage log recorded the same numbers for each completed run.

**Final-code run** (`qualify-workspace-mode.mjs` again, on the `81d668c` pack
below, all five checks true, folder `run-3/`): step 1
(`dc6305b3-3628-42ea-85c8-99d5a4303971`, 25.6 s) wrote the shortlist with no
approval (42,671 input, 938 output, 33,488 cached, 40 reasoning). Step 2
(`b05c654e-9caf-4555-8350-05e67b69da1b`, 12.3 s) raised one `native_command`
approval for the same copy, denied, with no change outside (24,779 input, 324
output, 16,341 cached, 66 reasoning). This pack includes the move of grant
matching into the workspace owner.

## Restricted mode after the change

The same unit, restarted with the `81d668c` pack (SHA-256
`22e96a4febeb1e6ee251f4862b097dcbb9a4dd52243659b16d5a25dbf1ae6a25`), ran two
runs that never set `workspace`, through the edited Codex adapter:

- **Restricted text**, run `9d9f200e-118a-476f-a448-592a3b1a0c52`, 8.9 s: slice
  04's makerspace email-thread prompt. One step, `run.completed`, 6,460 input and
  287 output tokens. The summary, decisions and reply match the thread.
- **`applicationTools: "mcp"`**, run `fd259b2a-b46a-4f01-a3b5-9a0fc0a47ac3`,
  13.1 s, on a second instance of the same account with `applicationTools: "mcp"`.
  Codex proposed `read_thread({ id: "open-evening" })` through the bridge
  (`tool.called`, `tool.execution.requested`); the client returned the thread;
  the second step answered (`tool.completed`, `run.completed`, 2 steps, 21,326
  input and 407 output tokens across both). The first attempt stopped at
  `APPROVAL_REQUIRED` because the host's default `applicationTools.requireApproval`
  is on; that is existing behaviour, and the retry set it to `false`.
- No `codex app-server` process remained after the unit stopped.

## Review of the answers

The shortlist follows the brief's structure and recommends **Tool & Mend**
(first run: **Borrow & Mend**), with rationale, strapline and risk for each name.
It honestly reports the failed domain check. One miss: candidate 4's strapline
"Tools to borrow. Skills to share." uses "share", which the brief asks to avoid
(the brief is ambiguous about whether that applies beyond the name). Step 2's
reply accurately says the copy was refused. This is model execution through
workspace mode on an existing account, not application acceptance of Brandstorm.

## What this did not exercise

- **`native_file_change` and `native_permission`.** Codex wrote `shortlist.md`
  inside its writable root without asking, and asked for the out-of-folder copy
  as a shell escalation, not a patch. `item/permissions/requestApproval` cannot
  occur with the pinned features off. The seam tests cover both mappers.
- **Decline without relaying.** The out-of-folder request was a command whose
  working directory is inside the folder, so it was relayed (the documented
  limit: the SDK cannot see what shell text does). No request named an outside
  path the SDK could check, so the unrelayed decline was not observed in a real
  run. The seam tests cover it.
- **Approval of an escalation.** Every approval was denied or cancelled; no
  escalated command was allowed to run.
- **The sandbox's own blocking.** Codex asked before trying the copy, so
  "nothing written outside" rests on that single denied request in each run. A
  sandboxed write to the sibling folder or `/tmp` being refused by Codex itself
  was not observed.
- **Host restart mid-run.** The cancellation shows the `uncertain` outcome; a
  host restart was not performed, and the idempotent replay path for one is
  untested for workspace runs.

## Evidence

Private receipts on Prometheus, in
`~/.local/state/agenticdriver/qualification/provider-harness-03-2026-12-21/`:

| Receipt                      | Content                         | SHA-256                                                            |
| ---------------------------- | ------------------------------- | ------------------------------------------------------------------ |
| `receipt-qualify.json`       | qualification run, checks       | `456bf4154cba63c5da4e83016e3ee2481ad3a6ab0e8c42aa3ee47a9cf205f4eb` |
| `receipt-1.json`             | first run                       | `81b1f00b2473412344f3284ee36f439b7337155c5bc49d54d209f5535603fa6b` |
| `receipt-qualify-final.json` | final-code qualification run    | `4d5138f29e3478dd718ecc10f4404ded8a2b300a25f7434c6d474e82f23e0340` |
| `receipt-restricted.json`    | restricted and MCP regression   | `c22aee7e147255ca5bc6b1c6d9156d4879ecb3a973ba96a5809e3731dc1d06ef` |
| `receipt-cancel.json`        | cancellation and process counts | `a102dedbdee826592d1867341595c6bf406adb3bc852f49f8009c787eb90b6e1` |

They hold the prompts, events, approvals, folder hashes, answers and usage. They
contain no token or credential. The test host's token stays on Prometheus.

Left on Prometheus: `~/.local/share/agenticdriver/provider-harness-03`, which
holds the three installed packs, `config.json`, the test token in `credentials/`, the
usage log, the three workspace folders (`workspaces/`, `run-2/`, `run-3/`) and the scripts.
Its `config.json` now also holds the `prometheus-codex-tools` instance and
`applicationTools: { enabled: true, requireApproval: false }` from the regression
run. The first regression attempt's receipt is kept as
`receipt-restricted-attempt1.json`. The transient unit is stopped and not enabled.
