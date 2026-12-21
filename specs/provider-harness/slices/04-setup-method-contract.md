# 04 — Setup method contract and app identification

## Contract unlocked
The setup method contract (README contract 3), with Codex device code re-expressed on
it, plus truthful app identification to vendors.

## Seam
- `src/setup-types.ts`, `src/provider-setup.ts`, `src/provider-definitions.ts`:
  - `ProviderSetupAttempt.method` becomes a method id advertised in
    `providerDefinitions` (replaces the `codex-device` literal).
  - Interaction union: `device-code` (existing) | `browser-code { url }`, with the URL
    origin allowlisted per method.
  - One new write-only action `submit { id, code }`. The code never appears in
    snapshots, receipts, audit or logs.
  - Snapshot `version: 2`; no compatibility shim.
  - ACP auth mapping (used in 08): `env_var` → existing `api-key` / `secret-reference`
    methods; `agent` → ACP `authenticate` driven through this contract; `terminal`
    methods → host-local only (no remote PTY).
- `src/providers/codex-sign-in.ts` becomes the first method implementation on the new
  contract; `provider-setup.ts` keeps sole ownership of attempt state, caller binding,
  expiry, revision checks, cancellation and private per-attempt directories.
- Codex `clientInfo.version` reports the real SDK version instead of the hard-coded
  `"0.1.0"` (`codex-app-server.ts`).
- External Codex login/logout (`auth.json` changing in the account's `CODEX_HOME`)
  invalidates cached discovery metadata. Watch the file's existence and mtime only,
  never its contents.
- Protocol schemas regenerated; TS, Python, Go and Rust clients gain `submit` and the
  interaction union; the shared panel renders `browser-code` (link + paste box).

## What the human can run or see
Desktop and panel: **Codex → Sign in with ChatGPT** works exactly as before.
`providerSetup({ action: "list" })` returns discriminated interactions with no secrets.
`codex logout` run in a terminal shows up in `agenticdriver status` without a restart.

## Verification
- Real Codex device sign-in on Prometheus into a fresh private account directory,
  then a `gpt-6-luna` medium run over a realistic email thread.
- Seam tests: state machine (stale revision, wrong owner, duplicate submit, expiry,
  cancellation, directory cleanup), code redaction across snapshots/logs/audit, URL
  allowlist, watcher reads no contents.
- Four-client conformance cases for `submit` and the union.
- Panel change: compare against current panel screenshots with compare-screenshots,
  then an unprimed screenshot-critique as the last check.

## Stays green
All existing setup flows, managed Codex installation, restricted runs.

## Delegated
Method handler internals, timeout and attempt-cap defaults within today's bounds,
panel copy and layout.
