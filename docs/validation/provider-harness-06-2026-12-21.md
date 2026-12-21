# Claude Agent SDK cutover on Prometheus — 2026-12-21

Slice 06 of the provider-harness plan: `claudeCode()` now runs through the Claude
Agent SDK instead of `claude -p`. This note records the real-account gate that
ran before the old owner was deleted, and a rerun on the final code after it was
deleted.

**Subscription billing: passed. API-key billing: pending** (deferred by the
user; no key exists, none was looked for).

## What ran

- **Host:** Prometheus (Fedora Linux x64, Node `24.16.0`, npm `11.13.0`), reached
  through the trusted `prometheus` SSH destination.
- **SDK:** this branch, packed with `npm pack` and installed into a new private
  directory, `~/.local/share/agenticdriver/provider-harness-06`, beside
  `@anthropic-ai/claude-agent-sdk@0.3.282` installed with `--omit=optional` (no
  bundled Claude Code binary present).
  - Gate pack: `b09b6b3`, new owner wired in, old owner still in the tree.
    SHA-256 `41002376854979dc6cec82e03b1517a26b873868dffdafde11b5ceeb4ebcb04f`.
  - Deletion pack: `007e6c0`, old owner deleted. SHA-256
    `6889925f7a8db764a5202377cc4a5e846d64c38f08e2dfd8eb1db244c3102d5a`.
  - Final pack: `0dd5d40`, which also declares the optional peer in
    `package.json`. SHA-256
    `b744894c0a4904a7c883d053f0ecad8b2ae65eb653b3997630ad27b4b230c027`. The
    commits after it change only the qualification script and docs.
- **Test host:** a separate transient user unit, `agenticdriver-provider-harness-06`,
  bound only to `127.0.0.1:17466`, with an empty environment apart from `PATH`,
  `HOME`, `USER` and `LANG`. Config: `approvals: { interactive: true }`,
  `applicationTools: { enabled: true }` (tools require approval), two Claude
  instances on the same account (`prometheus-claude` text, and
  `prometheus-claude-tools` with `applicationTools: "mcp"`), a static client token
  granting both and `save_evidence_note` with its approval, and an operator token
  for pairing. It ran beside the Looper pilot without touching it and was stopped
  afterwards; the pilot stayed active.
- **Connection:** the existing `prometheus-claude` account, Prometheus's default
  `~/.claude` profile, passed as `accountDirectory` (`CLAUDE_CONFIG_DIR`). Billing
  mode: native Claude subscription (claude.ai, Max).
- **Runtime:** the qualified Claude Code `2.1.282` from the remote-testing runtime,
  SHA-256 `3afe8535c0cc33f0e24f7b25dab7a1727b8b592196f8496a8bc302ba2161eed3`.
- **Model:** `claude-haiku-4-5-20251001`, one attempt per run.

## Account handling

The account was read only through `claude auth status --json` and the Agent SDK's
initialization. No credential file was read, copied or printed; there was no
sign-in, sign-out or account change.

`claude auth status --json` before, after the gate and at the end (email masked,
organization fields dropped): `loggedIn: true`, `authMethod: "claude.ai"`,
`apiProvider: "firstParty"`, `subscriptionType: "max"`, `email: "h***@gmail.com"`.
All three were byte-identical. The listing of `~/.claude/projects` (14 entries,
depth 2) was identical before and after, so no run persisted a native session.

## Checks

| Check | Kind | Gate pack `b09b6b3` | Deletion pack `007e6c0` | Final pack `0dd5d40` |
|---|---|---|---|---|
| `agenticdriver status --refresh --json` | connection, zero-prompt | `CLI_CATALOG_AVAILABLE`, runtime `2.1.282`, signed in, `max`, 13 models incl. the selected one; 1.2 s | same; usage log 11 → 11 lines | same; usage log 14 → 14 lines |
| Literature question over two public papers | model execution | completed, no tool step | completed | completed |
| Portable continuation (history from the literature run) | model execution | completed | — | — |
| Application-tool proposal, approved | model execution, approval, continuation | passed (twice) | passed | — |
| Application-tool proposal, denied | approval | `APPROVAL_DENIED`, tool not executed (twice) | — | — |
| Cancellation, text mode | cleanup | CLI gone 446 ms after the client aborted; no survivor | 441 ms; no survivor | — |
| Cancellation, tool mode (helper running) | cleanup | — | — | CLI and helper gone 567 ms after the abort; no survivor |
| `npm run test:real` (`--case all`) | model execution | brandstorm, literature, workspace completed | — | — |

Status sent no prompt: no usage-log entry appeared, and the catalog came from the
SDK initialization in a separate restricted process. The account (email, plan,
method) comes from `claude auth status --json`; the SDK initialization supplies
only the model catalog. The saved `status --json` output carries the email
unmasked, exactly as `auth status` reports it and as Codex's does; the shared
panel shows it masked until the operator reveals it. This note masks it.

## The prompts

All literature prompts use the repository's
[literature notes](../../examples/javascript/real-application-prompts.mjs) on
Lewis et al. 2005.11401 and Liu et al. 2307.03172. The qualification script is
[`scripts/qualify-claude-agent.mjs`](../../scripts/qualify-claude-agent.mjs).

1. **Literature:** the notes' question (two experiments, reported findings versus
   proposals, why correctness is not established, at most 160 words).
2. **Continuation:** with the literature exchange as history, "Based only on your
   previous answer and the notes, which single follow-up experiment would best
   separate retrieval quality from the position of evidence in a long context?
   Answer in at most three sentences and name the paper each part relies on."
3. **Proposal:** the notes, then "file one evidence note with save_evidence_note:
   paper 2307.03172, the claim 'The order of retrieved evidence affects answer
   quality in long contexts', and the supporting finding from these notes in your
   own words. Call the tool once … After the tool result arrives, reply with one
   sentence naming the note ID it returned." The client approved or denied the
   approval; an approved call returned `{ saved: true, noteId: "evidence-note-1" }`.
4. **Cancellation:** the literature question rewritten as a 1,200-word review; the
   client aborted the stream at the first text delta.
5. **`test:real`:** the runner's brand brief, literature and release-email cases
   through a paired connection profile (`real-06`, provider `prometheus-claude`).

## Results

**Gate pack (`b09b6b3`):**

| Run | Elapsed | Events | Usage (in / out) | API-equivalent estimate |
|---|---|---|---|---|
| literature | 14.3 s | 57 text deltas, `run.completed` | 632 / 1,512 | $0.009441 |
| continuation | 5.3 s | 15 text deltas, `run.completed` | 904 / 462 | $0.004734 |
| approve | 7.6 s | `tool.called`, `approval.requested`, `approval.resolved` (approved), `tool.execution.requested`, `tool.completed`, 2 steps, `run.completed` | 3,169 / 158 | not reported |
| deny | 5.4 s | `tool.called`, `approval.requested`, `approval.resolved` (denied), `run.failed` `APPROVAL_DENIED` | 1,483 / 6 | not reported |
| cancel | 5.2 s | 1 text delta, then client abort | none (cancelled) | — |
| approve (rerun) | — | same shape, 2 steps | 3,157 / 72 | not reported |
| deny (rerun) | — | same shape | 1,485 / 6 | not reported |
| cancel (rerun) | — | 1 text delta, abort; CLI gone after 446 ms | none | — |
| `test:real` brandstorm | — | 78 text deltas, `run.completed` | 543 / 2,461 | $0.013973 |
| `test:real` literature | — | 94 text deltas, `run.completed` | 633 / 705 | $0.005402 |
| `test:real` workspace | — | 40 text deltas, `run.completed` | 635 / 782 | $0.005821 |

The first gate run's approve, deny and cancel checks were marked failed by the
script, not by the SDK: its process survey matched the SSH shell whose command
line contained the binary path. The script now anchors the match to the
command's first word, and the rerun passed all three. The first run's events,
approvals and decisions were otherwise identical to the rerun.

**Deletion pack (`007e6c0`):** literature (9.5 s, 69 deltas, 633 / 1,031,
$0.007022), approve (6.9 s, 2 steps, 3,156 / 194) and cancel (CLI gone after
441 ms) all passed.

**Final pack (`0dd5d40`):** literature (6.8 s, 107 deltas, 632 / 596,
$0.004836) passed. The tool-mode cancellation selected `save_evidence_note` on
`prometheus-claude-tools` and asked for a prose review without tool calls; at
the first text delta one CLI and the helper (two matching processes) were
running, and all were gone 567 ms after the client aborted, with no result.

The host usage log recorded 16 runs with the same numbers. The interrupted
proposal turns report only the native assistant event's usage (1,483 / 6), which
is a snapshot from the start of that message, not the whole turn; Claude Code
reports full usage only on completed turns. Cost figures are the CLI's
API-equivalent estimates, not a subscription charge.

**Process lifetime.** While each approval waited, no Claude Code process and no
proposal helper was running: the group was reaped when the proposal was
confirmed, before the approval was requested. After every cancellation the CLI
was gone in under half a second, with no helper and no survivor. After the unit
stopped no Claude Code or helper process remained and no `agenticdriver-*`
temporary directory was left in `/tmp`.

## Review of the answers

- **Literature:** both runs separated reported findings from proposed experiments,
  cited both arXiv IDs and said neither paper establishes correctness. The
  `test:real` literature answer says RAG retrieved "fixed passages throughout
  generation", which overstates the notes: they say the paper compared shared and
  per-token passages.
- **Continuation:** proposed fixing the retrieved set and varying only position,
  attributing each part to the right paper. It used the earlier answer as context.
- **Approve:** the proposed arguments were the requested paper and claim with a
  faithful paraphrase of the Liu et al. note; after the result the model replied
  "The evidence note was saved with ID evidence-note-1." That sentence repeats the
  application's tool result; it is not evidence of an effect, and the SDK never
  treats prose as one.
- **`test:real`:** the brand directions follow the brief's structure; the release
  email lists the four language packages and the actions from the handoff.

This is model execution and approval flow on an existing account through the new
owner. It is not application acceptance of LitAgent, Brandstorm or AI Workspace.

## What this did not exercise

- **API-key billing.** Deferred by the user; no key exists. The new owner's API
  mode reuses the old route's isolated home, `--bare` and API-key check, but no
  API-key run has happened on it. To finish: configure a `claude-code` provider
  with `apiKeyRef` on a separate unit and run `qualify-claude-agent.mjs` against it.
- **Fresh sign-in.** Slice 05 owns Claude sign-in; this used the existing profile.
- **Rate-limit mapping on the SDK path.** The parser test covers the recorded
  native messages; no allowance was exhausted.
- **Hosts without the peer, on Prometheus.** Locally, `complete()` against the
  pinned 2.1.282 binary with no peer installed returned `CLI_UPGRADE_REQUIRED`
  and left its fresh config directory empty, so no Agent SDK session started. The
  installed-package test shows the peer is not installed by default and that
  `providers` still loads. Discovery's missing-peer code is covered by review.
- **The Claude account container.** `deploy/account/Dockerfile.claude` now links
  the peer into the image. It was built locally and, with no network and an empty
  config directory, `complete()` reached the binary's "not logged in" result
  through the Agent SDK. No account ran in it.

## Evidence

Private receipts on Prometheus, in
`~/.local/state/agenticdriver/qualification/provider-harness-06-2026-12-21/`:

| Receipt | Content | SHA-256 |
|---|---|---|
| `receipt-qualify.json` | gate run, all five cases | `d7c933ab65f80045bf3f26835b786b82782add3cde21f893d455d4c85e1a2ef8` |
| `receipt-qualify-2.json` | gate rerun: approve, deny, cancel | `903ce45cc84148fd50c9d60f778e9cbf2f0915a4c488fed4acf574fc9fdb2603` |
| `receipt-test-real.json` | `test:real`, three cases | `945ee166b98e5859f0505f4fc1347231ee6ec53fd6ab7eb610478143fd6ffb6c` |
| `receipt-qualify-final.json` | deletion pack: literature, approve, cancel | `e041601a2f9290f3daa2e19b2443dacc7edff67288a080ef8c00280ecd2b6e3d` |
| `receipt-qualify-0dd5d40.json` | final pack: literature, tool-mode cancel | `327a39ad30e67cb17ea7868c6f6cf4c71fd0c174deb697138d33fae99c3ccace` |
| `status-refresh.json` | gate status | `68c048542f8f38fa689b2ee78b023d2fcac1ce493819b89be8edf8f689d2f22e` |
| `status-refresh-final.json` | deletion-pack status | `46d8aff98758334e5ebf9c1b52ebc36f7831c0a96e9fd50cd6e2fdac63840e09` |
| `status-refresh-0dd5d40.json` | final-pack status | `aa45e63aabd31435f9d562348b55ffd669dd070315dfc6b7755080c201c9ecf9` |
| `usage.jsonl` | host usage log, 16 runs | `8c887d555b78eafa36e3df7be1410bb70d21416211b2027c0f544e38da23a0d7` |

The status files contain the account email as reported; keep them private. The
receipts contain no credential. The masked `auth status` snapshots and project
listings sit beside them.

Left on Prometheus: `~/.local/share/agenticdriver/provider-harness-06` (the
three packs, the peer, `config.json`, the two test tokens and the paired `real-06`
profile in `credentials/`, the usage log and the scripts). The unit is stopped and
not enabled.
