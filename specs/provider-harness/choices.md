# Provider harness choices

Decisions behind the [plan](README.md), with what was rejected and why. Gathered
2026-12-21.

## Why mirror T3 Code, and which parts

T3 Code (MIT, `github.com/pingdotgg/t3code`, read at upstream commit `e951d0e8`) lets
users run their own Codex, Claude, Antigravity and ACP-agent subscriptions. Its main
paths keep the vendor's own program in charge of sign-in and credentials, which is
what the vendors allow. Files studied: `apps/server/src/provider/{ClaudeAuth.ts,
ClaudeProvider.ts, Drivers/ClaudeHome.ts, CodexCliAuth.ts, CodexProvider.ts,
CodexHomeLayout.ts, AntigravityAuth.ts, antigravityAuthSupport.ts}`,
`apps/server/src/orchestration-v2/Adapters/`, `packages/{effect-acp, provider-acp,
provider-acp-registry, effect-codex-app-server}`.

**Copied:** vendor CLI/SDK run unmodified from the user's install; app identified the
documented way (Claude `CLAUDE_AGENT_SDK_CLIENT_APP`, Codex `clientInfo`; T3 Code's
`CLAUDE_CODE_ENTRYPOINT` is undocumented, per probe 01); login via the vendor's
own command (`claude auth login`, Codex `account/login/start`, `agy acp --login`, ACP
authenticate/terminal) with only the URL, device code or pasted code relayed; state
read only through vendor interfaces (`claude auth status --json`, SDK initialization
account, `account/read`); one config directory per account and `HOME` never changed;
sign-in always on the execution host; one-time codes never logged.

**Not copied, because T3 Code does not stay within vendor terms here** (verified in
source): `claudeResetCredits.ts` reads the Claude OAuth token from
`.credentials.json` and calls undocumented `/api/oauth/usage` and
`reset_rate_limits` with a `claude-cli` user agent (contradicting its own comment in
`ClaudeAuth.ts`); `usage/cliproxyApi.ts` spoofs `claude-code`, `Codex Desktop` and
`grok-cli` identities; "managed Codex" makes T3 the OAuth client, stores ChatGPT tokens
and transfers them between machines; `CODEX_INTERNAL_ORIGINATOR_OVERRIDE`; a fake
`SSH_CONNECTION` and copied token files for Antigravity; the experimental Claude SDK
usage call. Being a large project does not make these permitted.

## Vendor terms (as read 2026-12-21)

Anthropic's legal and compliance page (`code.claude.com/docs/en/legal-and-compliance`,
undated) allows running the unmodified Claude Code binary in products, including hosted
sandboxes, under the Commercial Terms, with "each end user [authenticating] with their
own … Claude subscription plan credentials", and does not prevent "an end user from
signing in to the unmodified Claude Code binary with their own Claude subscription".
It forbids offering Claude.ai login in a third-party app, routing requests through plan
credentials on users' behalf, collecting or intermediating Claude.ai credentials or
session tokens, and paying for or reselling users' usage. It says developers building
on the Agent SDK "should" use API keys. The support article
(`support.claude.com/en/articles/15036540`, dated 2026-10-30) says the May 2026
Agent-SDK credit plan was paused on 2026-06-15 and that Agent SDK, `claude -p` and
third-party app usage still draw from subscription limits.

So the line is not *whose* subscription but *who touches the sign-in*: the vendor
binary signs in, AgenticDriver never sees a token. The user confirmed this was always
the plan. OpenAI explicitly supports embedding Codex. Gemini CLI rejected personal
Google sign-in in September validation.

**Known review point:** a sign-in action in AgenticDriver's panel, and relaying the
claude.ai one-time code from the panel into the binary's stdin (T3 Code does both), sit
close to "offering Claude.ai login". Recommended: the action lives only in the host
owner's management panel/desktop, never in a consumer app's UI; it runs the unmodified
`claude auth login`; the URL and page stay Anthropic's own; code relay only for hosts
the user owns. Revisit if Anthropic's terms change. Open for the user (README question 2).

## Harness depth: restricted default plus opt-in workspace

Asked: keep restricted only, add opt-in workspace, or run full agents like T3. User
chose both. Restricted stays the default because the apps (brand brainstorming,
literature review, email) need only their own typed tools and it is already qualified.
Workspace mode gives apps T3-style agents when they want them.

Containment: chosen = each agent's own sandbox and permission system, every native
request relayed as an SDK approval. Rejected = also requiring an OS sandbox
(bubblewrap): stronger but Linux-first and more to qualify. Consequence: docs must say
it is not an OS boundary; untrusted work needs separate OS users or containers.

## Claude runner: Agent SDK replaces `claude -p`

Chosen for zero-prompt account/plan metadata, per-tool `canUseTool` callbacks
(workspace mode needs them) and parity with T3 Code. Both runners draw on the
subscription the same way. Rejected: keeping `-p` and building approvals on
stream-json. Guarded by probe 01: if the SDK cannot enforce today's restricted controls
before dispatch, the cutover stops.

## ACP: one adapter, Antigravity moves onto it

Chosen over leaving Antigravity on its own adapter (two Gemini paths) or deferring ACP.
Risk recorded by all three drafts: denying `session/request_permission` does not stop
tools an agent runs without asking, so Antigravity's current pre-execution gate must be
reproduced over ACP (probe 02) before deletion. Entries without such a gate are
workspace-only.

## Gemini CLI kept

User chose to keep it (recommendation was to delete it). It remains restricted-only and
untouched; it becomes the sole occupant of `local-cli.ts` after the Claude cutover.

## No compatibility, no migrations

User chose hard cutovers. Each old owner is deleted in the slice whose gate proves its
replacement. Saved connections are re-created through the new sign-in.

## Slice ordering: probes first, but not blocking

Three independent drafts were synthesized (fewest-slices/Claude Fable 5.2,
risk-first/GPT-6.3 Astra, seam-quality/Gemini Neon). Astra front-loaded probes for the
Claude SDK and ACP enforcement; Fable started with the Codex permission relay because
Codex is signed in and pinned; Neon started with the setup contract. Synthesis: run the
two probes and the Codex relay in parallel, since the probes can only kill their own
branches. Rejected: a separate "env policy" module (Neon) — `cliEnvironment()` is
already the allowlist owner. Rejected: a final "wire everything into clients and panel"
slice (Neon S7) — each contract slice updates protocol, clients and panel itself so no
slice ships half a contract.

## Workspace mode limits in this ladder

Workspace mode and application tools are mutually exclusive per run, because the
application-tool bridge closes the native process for each proposal. Workspace runs are
not detached-job eligible and restart mid-run reports `uncertain`. These are named
later-slice candidates, not omissions.

## Usage monitoring

Out of scope: Usagestat owns it. Note for whoever ships Usagestat to other people's
machines: `crates/usagestat-plugins/src/claude_quota.rs` reads Claude's `accessToken`
the same way T3 Code does, which the same Anthropic rule covers.

## Remote reachability (HashConnect)

Separate track. On 2026-12-21 the requirements for using HashConnect as AgenticDriver's
remote route (replacing AD-015) were sent to the HashConnect thread and recorded there
as its slice 4c, after usagestat. Its pushback: HashConnect has no accounts yet, so
keeping a subscription to its owner's use is AgenticDriver's policy, and a multi-user
hosted backend keeps one HashConnect device folder per user.
