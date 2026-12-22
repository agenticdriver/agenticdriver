# 12 — Managed CLIs that stay up to date

## Contract unlocked
AgenticDriver keeps its own private copy of each vendor CLI, current with the vendor's
latest release, without touching the machine's own install. Needs 03, 06.

## Why
Exact pins (Codex 0.157.0, Claude 2.1.282, agy 1.5.1) refuse the versions vendors ship
today: on 2026-12-22 the workstation and Prometheus both ran Claude 2.1.353 and Codex
0.179.0. The user wants the CLI "up to date at all times", updated when things stop
working, and a manual update button.

## What T3 Code does (MIT, `e951d0e8`), and what we take
| T3 Code | Here |
|---|---|
| Rates versions by range (`providerCompatibility.ts`): supported / graceful / broken / unsupported / unknown; refuses only `broken` | Same idea: known-broken versions are refused; an unlisted version must pass the checks below |
| Checks for new versions by default (`enableProviderUpdateChecks`) | Same |
| `autoUpdateProviders` is off by default | **On by default for managed copies**, because the user asked for always up to date; can be turned off |
| Installs only after a release has been latest for a day, when nothing is running, with one retry (`ProviderAutoUpdate.ts`) | Same |
| Drains running work before replacing a CLI (`ProviderInstallationGate.ts`) | Not needed: versions are installed side by side; a run keeps the version it started with |
| Manual update | Same: "Update now" skips the one-day wait |

## Seam
- `src/provider-runtimes.ts` generalizes from one hard-coded Codex asset to a data entry
  per vendor: `codex`, `claude-code`, `antigravity`. The vendor's official release
  channel supplies version, URL, size and checksum. Callers still cannot supply a URL,
  version or path. Existing integrity, private-directory and lock rules stay.
- Verify the vendor's published checksum over HTTPS from an origin allowlist. Verify
  Claude's `manifest.json.sig` too if its public key is published.
- **Install → check → activate.** A new version goes to its own directory and becomes
  active only after its checks pass. Keep the previous version for rollback; delete older
  ones that no run is using.
- **Checks replace the exact version pins.** They send no prompt and touch no account:
  the version parses, the protocol handshake succeeds, and restricted mode's controls
  still hold (Claude: the empty tool inventory and required flags; Codex: app-server
  handshake with the parameters restricted mode sends; Antigravity: ACP `initialize`).
  The existing per-run gates stay and still fail closed.
  Whatever cannot be proven without a prompt is listed in the docs.
- A failed check leaves the old version active and records why.
- **Repair:** when a run fails because the CLI is too old or its protocol does not match,
  and a newer version exists, install it immediately. Never replay the failed run: it may
  have had effects. Failures from limits, sign-in or network never trigger an update.
- Vendor self-updaters are disabled in managed copies, so only this owner replaces them.
- Machine-installed CLIs are never updated by us. They pass the same checks or are
  refused with a "use the managed copy" action.
- Request actions: `status`, `check`, `install`, `update`, `rollback`, `cancel`. Panel:
  current and latest version, last check, **Update now**, automatic updates on/off.
- The Agent SDK package stays exact-pinned and moves with AgenticDriver releases. If a
  new Claude binary does not work with it, the check fails and the old binary stays.

## Verification
- Real install of the current Codex and Claude releases into a fresh directory, then a
  real restricted run on each on Prometheus with the existing sign-ins.
- Real update from the older qualified version to the current one, and rollback.
- Seam tests: checksum mismatch, failed check keeps the old version, busy version kept,
  one-day wait, retry cap, unsafe redirect, low disk space.
- Re-run the restricted checks from 03 and 06 on the new versions.
- Panel gate as in the README.

## Stays green
Every existing sign-in and restricted run.
