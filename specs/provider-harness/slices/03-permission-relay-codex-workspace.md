# 03 — Permission relay and Codex workspace mode

## Contract unlocked
The permission relay and workspace grant contracts (README contracts 1–2), proven end
to end on Codex, the only provider already signed in and pinned.

## Seam
- `src/types.ts`: `ProviderContext.requestPermission(call): Promise<Decision>`;
  `ProviderInfo.capabilities.workspace`.
- `src/approvals.ts` / `src/approval-types.ts`: `ApprovalManager` accepts native
  requests under reserved names `native_command`, `native_file_change`,
  `native_permission`. Application tools may not register a `native_*` name.
- `src/host.ts`, `src/provider-config.ts`, `src/authorization.ts`: host config
  `workspaces: [{ id, path }]`; a caller grant lists workspace ids;
  `RunRequest.workspace` is an id. Remote callers never send a path.
- One containment owner (new `src/workspace.ts`): realpath canonicalization,
  symlink/`..` escape rejection, grant matching.
- `src/driver.ts`: approvals raised while `provider.complete()` is still running are
  emitted and resolved live through the existing progress/event queue.
- `src/providers/codex-app-server.ts`: today threads start with
  `approvalPolicy: "never"`, `sandbox: "read-only"` (~line 465) and refuse every server
  request. Workspace mode instead uses Codex's workspace-write sandbox with
  `writableRoots: [root]`, `cwd: root`, and maps Codex approval requests to
  `requestPermission`, returning accept/decline. Everything else is still refused.
  Restricted mode is unchanged.
- Protocol schemas and the four clients gain only the `workspace` run field.

## Rules
- **Fail closed:** a workspace run needs an interactive approval policy (`stream()`) or
  a host `approve` callback, and the caller's `approveTools` must include the reserved
  names. Otherwise it is rejected before dispatch.
- Out-of-folder requests are denied by the workspace owner without relaying.
- Only what the native agent asks for is relayed; in-folder actions its sandbox already
  allows run without asking. Docs say so, and that this is not an OS boundary.
- Restart mid-run → `outcome: "uncertain"`, no resume.
- This reverses the provider-completion rule that the native process closes before
  approval, **for workspace mode only**. Record it in `specs/provider-completion/choices.md`.
- Workspace mode and application tools are mutually exclusive per run.

## What the human can run or see
`npm run test:real` gains a workspace case on Prometheus (Codex `gpt-6-luna`, medium):
the granted folder holds a concrete brand brief; the prompt asks for `shortlist.md`.
Expected: the file is written, any escalation appears as `approval.requested`, a denied
command has no effect, and a follow-up asking to write outside the folder changes
nothing outside it.

## Verification
- Seam tests: native-request→approval mappers, containment (symlink, `..`, case),
  fail-closed validation, reserved-name rejection, approval while a turn is pending,
  abort/disconnect while waiting, cross-subject decision rejection, process cleanup with
  an approval pending (generic process, no pretend model).
- Codex approval methods: T3 Code (pinned Codex 0.166.0) handles
  `item/commandExecution/requestApproval`, `item/fileChange/requestApproval`,
  `item/permissions/requestApproval` and the older `execCommandApproval` /
  `applyPatchApproval`. Confirm which of these 0.157.0 emits from the pinned
  `rust-v0.157.0` source before coding; handle exactly those and refuse the rest.
- Real check above; record versions, model, account path, prompt, result, usage.

## Stays green
Restricted text and `applicationTools: "mcp"` runs, Codex device sign-in, four-client
contract tests, `test:package`.

## Delegated
Grant field naming; surfacing native activity via existing `run.progress` (recommended)
versus a new event; internal module split.

## Feedback that would change this slice
User wants application tools available inside workspace runs → needs a long-lived
native process for the bridge; becomes its own later slice.
