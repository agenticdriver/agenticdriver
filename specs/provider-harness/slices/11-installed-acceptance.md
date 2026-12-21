# 11 — Installed acceptance and docs closeout

## Contract unlocked
The ladder holds as an installed package and in the desktop app, and the docs describe
it as designed today.

## Work
- `npm run check`, `npm run test:clients`, `npm run test:package`, desktop tests, and
  independently installed consumer checks; CI is the arbiter.
- Desktop end to end on real hosts: Codex, Claude and Antigravity sign-in, a workspace
  grant and a native approval. Compare against the earlier slice screenshots, then an
  unprimed screenshot-critique.
- Docs: `providers.md`, `provider-sign-in.md`, `native-tools.md`, `security.md` state
  the subscription rule (vendor binary signs in; AgenticDriver never touches
  credentials), the compliance review point for remote code relay, and that workspace
  mode is agent-enforced, not an OS boundary.
- Remove orphans the ladder left (probe scripts folded into checks, superseded docs).
- Run close-spec to archive this spec once everything has shipped.

## Delegated
Docs structure.

## Stays green
Everything listed in the README verification standard.

## Feedback that would change this slice
User wants a registry release (npm/crates/Go/PyPI) as part of this ladder → add a
release slice with its own approval; publishing is outward-facing.
