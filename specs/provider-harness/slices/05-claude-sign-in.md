# 05 — Claude sign-in

## Contract unlocked
A user signs in to their own Claude account through the unmodified Claude Code binary,
on the execution host, from the panel or desktop. Needs 04.

## Seam
New `src/providers/claude-sign-in.ts`, a method implementation on contract 3:
- Spawns `claude auth login --claudeai | --console | --sso` with a fresh private
  `CLAUDE_CONFIG_DIR` per attempt. `HOME` is not changed (that would hide macOS
  Keychain logins).
- The host relays the link the CLI prints; the interaction is `browser-code { url }`,
  allowlisted to `https://` Claude/Anthropic origins. (The first plan was a `BROWSER`
  helper that captures the link. That link returns to a local port, so it only works in a
  browser on the host; see [choices.md](../choices.md#claude-sign-in-slice-05).)
- `submit` writes the pasted one-time code to the CLI's stdin. Never logged.
- Verified by `claude auth status --json`; the reviewed identity is confirmed before
  the account becomes a provider instance.
- Ambient `ANTHROPIC_API_KEY` is absent (already true via `cliEnvironment()`); the
  separate API-key method and its private environment
  (`claude-api-environment.ts`) are unchanged.

## Compliance rules
- AgenticDriver never draws a Claude.ai login form and never reads, stores or forwards
  Claude credentials. The panel shows the binary's own URL and relays only the one-time
  code into the binary.
- Remote code relay: allowed for hosts the user owns (README open question 2). Record
  it as a compliance review point in docs.

## What the human can run or see
The host owner's management panel/desktop (never a consumer app's UI): **Add provider
→ Claude → Run Claude Code sign-in** (shipped wording: **Sign in with Claude**) shows the binary's own link, accepts the code, then
shows the verified account (email masked) to confirm. Boundary pending README open
question 2.

## Verification
- **Human gate:** the user signs in on Prometheus through the panel (this step cannot
  be automated). This also unblocks the signed-out Prometheus subscription profile.
- Seam tests: URL allowlist, code single-submit and log absence, cancellation kills
  the CLI and removes the unpublished directory, existing accounts untouched.
- Four-client conformance for the Claude method definition.
- Panel change: compare-screenshots against the 04 panel, then unprimed
  screenshot-critique.

## Stays green
Codex sign-in, Claude API-key setup, all restricted runs.

## Delegated
Whether `--console` and `--sso` sit behind an advanced toggle; status wording.

## Non-blocking checkpoint
Open the sign-in screenshots for the user, wait about five minutes; if no reply, decide
on the evidence, record it here, and continue.
