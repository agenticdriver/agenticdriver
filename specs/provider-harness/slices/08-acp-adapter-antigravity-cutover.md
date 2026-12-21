# 08 — Generic ACP adapter and Antigravity cutover

## Contract unlocked
One `kind: "acp"` adapter driven by data-only registry entries, with Antigravity as the
first entry, in restricted mode, plus ACP sign-in. Needs 02 (pre-execution denial "yes")
and 04.

## Seam
- `src/providers/acp.ts`: stdio JSON-RPC client and `ProviderAdapter`. Bounded buffers,
  strict id correlation, server→client request dispatch, process-group teardown via
  `cli-process.ts`. No client `fs/*`/`terminal/*` capabilities. In restricted mode every
  `session/request_permission` is refused and the run fails as a policy violation.
- `src/providers/acp-registry.ts`: data only. Entry: id, exact version, launch
  (binary path), per-account profile argument, permitted auth methods, credentials to
  inject. Antigravity: `agy acp --gemini-dir <private profile>`.
- ACP sign-in on contract 3: `agent` → ACP `authenticate`; Antigravity login
  (`agy acp --login`) → `browser-code` with explicit consent before opening the URL and
  paste-back code; `env_var` → existing secret methods (exactly one named credential
  injected).
- Whatever pre-execution gate 02 proved necessary (owned hooks/rules) is kept and
  owned by the ACP Antigravity entry's policy, not by a second adapter.

## Deletion (same slice, after the gate passes)
`src/providers/antigravity.ts`, `antigravity-hook.ts`, the old bubblewrap stream-json
assumptions in `scripts/check-antigravity.ts`, `kind: "antigravity"` config, their
tests' old-owner bindings (re-pointed, not dropped). Saved connections re-created.

## What the human can run or see
`npm run check:antigravity` re-pointed at the ACP owner; panel sign-in for Antigravity.

## Verification
Same evidence bar as today's qualification: blocked zero-usage control turn, a real
email task, a rejected native write, cancellation cleanup. Seam tests: framing codec,
permission mapper, registry schema, env construction, consent before URL. Panel change:
compare-screenshots, then unprimed screenshot-critique. Needs the authorized host and
account from README open question 1.

## Stays green
Codex, Claude, Gemini CLI, four clients.

## Delegated
Hand-rolled client (recommended, matching `codex-app-server.ts`) or an ACP library;
whether the config kind name stays `antigravity` with `acp` underneath.
