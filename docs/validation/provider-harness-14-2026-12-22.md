# Sandboxed mode — 2026-12-22

Slice 14 of the provider-harness plan: Codex inside a bubblewrap sandbox with a proxy
allowlist, on the **existing** ChatGPT sign-in. [How it works](../native-tools.md) and
[why](../../specs/provider-harness/choices.md) are elsewhere; this note is evidence.

## What ran on Prometheus

- **Host:** Prometheus (Fedora Linux x64, Node `24.16.0`, bubblewrap `0.11.0`), through
  the trusted `prometheus` SSH destination. Private directory
  `~/.local/share/agenticdriver/provider-harness-14`, deleted afterwards.
- **SDK:** this branch at `5f7522b`, packed with `npm pack` (SHA-256
  `32ea6933f98ff633a5093a5f48200f7616f9321b94d2fb2f3c1876cd4de21fae`). Later commits
  change only the qualification script and documents.
- **Test host:** transient user unit `agenticdriver-provider-harness-14`, bound only to
  `127.0.0.1:17483`. Stopped afterwards; the Looper pilot stayed active.
- **Connection:** the existing ChatGPT sign-in in `~/.codex` (`plus`), `gpt-6-luna`,
  medium reasoning, one attempt per run. Two Codex programs: the machine's own 0.179.0
  (npm) and 0.157.0 from an earlier test directory. Neither was changed.

`codex login status`, the modification time and size of `auth.json`, the machine's
`codex` hash and the number of session files were the same before and after. The
credential file was mounted for Codex and never opened by us.

## Does ChatGPT sign-in work through the proxy?

Yes. Before building, `codex app-server` ran in bubblewrap with no network except an
HTTP CONNECT proxy, on both versions.

| Host | Result |
|---|---|
| `chatgpt.com` | Allowed. Sufficient on its own for a complete turn. |
| `auth.openai.com` | Allowed for token refresh, from Codex's source. It is reachable through the proxy, but **no refresh happened**, so that path is not proven. |
| `sdmntprnznorth.oaiusercontent.com` | Asked for once per process, refused, no visible effect. |
| `openai.canva.com` | Asked for by an account tool server on 0.157.0 without our settings, refused. The adapter turns those servers off. |

## Runs

Script: [`qualify-sandboxed-mode.mjs`](../../scripts/qualify-sandboxed-mode.mjs), which
holds the full prompts.

| Case | Codex 0.179.0 | Codex 0.157.0 |
|---|---|---|
| Logo from the Fernhill brief, fresh private folder | `logo.svg` and `logo.png` returned; 40 s; 43,267 in (33,156 cached) / 1,819 out | both returned; 59 s; 45,731 in (34,893 cached) / 2,828 out |
| Escalated command, **approved** | ran, everything outside blocked; 23,434 in / 190 out, repeated 23,405 / 227 | same; 23,804 in / 234 out |
| Escalated command, denied | not run; 15,498 in / 142 out | not run; 15,774 in / 152 out |
| Cancelled with the approval pending | 8 processes before, none within about 250 ms | none within about 250 ms |

After every run the host was the only process left in its control group.

### What the approved command could reach

The command was `bash check.sh > report.txt`, requested by Codex outside its own sandbox
and approved. The script also ran directly on the host as a control, so "blocked" is
compared with something that works there. The control's output went to `/dev/null`; it
listed `~/.ssh` but opened no key.

| Attempt | On the host | Approved, sandboxed |
|---|---|---|
| Read a marker file hidden in the home folder | allowed | blocked |
| Write to the home folder, `/var/tmp` | allowed | blocked |
| Write to `/tmp` | allowed | written to a private `/tmp`, nothing on the host |
| List `~/.ssh` | allowed | blocked |
| List or read the Codex profile the run itself uses | allowed | blocked |
| Connect to an address directly | allowed | blocked |
| `https://example.com` | allowed | blocked |
| `https://chatgpt.com` (on the list, for Codex only) | allowed | blocked |
| Docker socket, user runtime folder (D-Bus, keyring) | allowed | blocked |
| Agent, D-Bus and Docker variables | 1 set | none |
| Processes visible | 541 | 6 |

### The logos

Both files opened and showed the same design as SVG and PNG, apart from the font (the
SVG names a font the viewer may not have). As design they are drafts, not finished work.

- **0.179.0:** a frond on a stem that ends in a rust spade. Readable wordmark and correct
  colours. The spade looks more like a broom, the leaf joints are rough and the underline
  runs well past the wordmark.
- **0.157.0:** a diagonal handle with fern barbs and a rust tip. The idea is clearer, but
  the barbs are too thin for a 64 px icon and the right third of the canvas is empty.

This proves the route from brief to returned files, not design quality.

## Restricted mode, unchanged

[`qualify-claude-agent.mjs`](../../scripts/qualify-claude-agent.mjs), same host and account.

| Check | Codex 0.179.0 |
|---|---|
| Literature question | completed; 6,189 in / 209 out |
| Continuation | completed; 6,443 in / 116 out |
| Tool proposal, approved | proposed once, no CLI alive while waiting, completed; 19,081 in / 162 out |
| Tool proposal, denied | `APPROVAL_DENIED`, not executed |
| Cancel, text and with the tool helper | gone within 58 ms |

On 0.157.0 the literature question (8,407 in / 190 out) and the cancel check passed. The
first tool attempt failed with `APPLICATION_TOOLS_UNAVAILABLE` because the test host's
configuration had not enabled application tools; it passed once corrected.

The version check, which now also proves the sandbox settings are active, passed six out
of six times on the workstation's Homebrew 0.179.0 and accepted both programs above.

## Not proven

- A token refresh through the proxy.
- API-key sign-in in Codex. The host list covers ChatGPT sign-in only.
- `native_file_change` and `native_permission` approvals in a real run.
- A disk limit on the run's folder: there is none. `/tmp` is limited to 1 GB.
- A command that breaks out of Codex's own sandbox but not ours. It could read this one
  profile and reach the two allowed hosts.
- The sandbox in CI. The workflow and the runner image do not install bubblewrap, and the
  sandbox tests skip with a reason where it cannot be used.
