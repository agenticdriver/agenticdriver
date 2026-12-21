# Setup method contract on Prometheus — 2026-12-21

Slice 04 of the provider-harness plan: the setup method contract (snapshot
`version: 2`, method IDs, the `device-code` | `browser-code` interaction union and
write-only `submit`), Codex `clientInfo` reporting the SDK version, and discovery
invalidation when `auth.json` changes. This note records one real run on the
**existing** Codex sign-in. The fresh device sign-in that the slice also asks for
needs a person to approve it in a browser and is **pending**; its steps are below.

## What ran

- **Host:** Prometheus (Fedora Linux x64, kernel `7.0.12-201.fc44.x86_64`, Node
  `24.16.0`), reached through the trusted `prometheus` SSH destination.
- **SDK:** this branch at `4387b5b`, packed with `npm pack` and installed into a new
  private directory, `~/.local/share/agenticdriver/provider-harness-04`.
- **Test host:** a separate transient user unit, `agenticdriver-provider-harness-04`,
  bound only to `127.0.0.1:17461`. It had its own config, one scoped token and
  `usage.hostId`, which turns on owned sign-in. It ran beside
  `agenticdriver-remote-testing` and the Looper pilot without touching either, and
  was stopped afterwards. The client ran on Prometheus over loopback.
- **Connection:** the existing ChatGPT sign-in in `~/.codex`
  (subscription `plus`, as the native runtime reports it), used as an
  `existing-session` instance.
- **Runtime:** the qualified Codex CLI `0.157.0` from the remote-testing runtime,
  SHA-256 `1a822376d4634ac32dddc030e5117c63359f7f8cd4b1b64382c68190287d0258`.
- **Model:** `gpt-6-luna`, `reasoningEffort: "medium"`, one attempt, one step.

## Checks

| Check                                           | Kind                  | Result                                                                                 |
| ----------------------------------------------- | --------------------- | -------------------------------------------------------------------------------------- |
| `codex login status` with `CODEX_HOME=~/.codex` | connection, read-only | `Logged in using ChatGPT` before and after                                             |
| `auth.json` mtime                               | account unchanged     | `2026-12-18 23:05:02` before and after; the file was never opened                      |
| `protocol().features`                           | contract              | includes `provider-setup`                                                              |
| Codex `providerDefinitions` methods             | contract              | `codex-device` (`device-code`, `native-runtime`), then `existing-session`              |
| `providerSetup({ action: "list" })`             | contract              | `{ "version": 2, "attempts": [] }`                                                     |
| `submit` for an unknown attempt ID              | contract              | `SETUP_NOT_FOUND`; no attempt was created                                              |
| Discovery refresh                               | connection            | `CLI_CATALOG_AVAILABLE`, runtime `0.157.0`, signed in; 8 models including `gpt-6-luna` |
| Second discovery call, no `auth.json` change    | watcher               | served from cache (same `checkedAt`)                                                   |
| `gpt-6-luna` email-thread run                   | model execution       | completed, `finishReason: "stop"`                                                      |

No sign-in attempt was started and no sign-in or sign-out was made. Afterwards
the host's journal, `state/` and `config.json` contained no copy of the code sent
with the unknown-attempt `submit`.

The account now reports subscription `plus` and 8 models. The September note
recorded a Pro session and nine Codex entries. The account and catalog have
changed since then; this run used what the account reports today.

## Model run

The prompt is a realistic three-message thread about booking a community
makerspace open evening: the room booking, the catering capacity and the budget
authority. It asks for a three-point summary, the open decisions with their
owners, and a reply from Priya that answers Marco's two questions, without
inventing facts. The full prompt is in the private receipt.

- Run `3e6a6c66-53e1-4b7a-8b7b-ca0f1d76835b`, 9.3 s, events: `run.started`,
  `step.started`, 6 × `run.progress`, 1 `text.delta`, `usage.reported`,
  `run.completed`.
- Reported usage (native CLI report): 6,460 input, 319 output, 0 cached and
  0 reasoning tokens. No cost was reported. The host's usage log recorded the
  same numbers.
- The answer is accurate to the thread. It gives the room, deadlines, catering
  limit and the 75-person room limit. It leaves the registration cap open with
  Priya as owner, and correctly notes the thread does not settle committee
  sign-off. The reply approves the 120 GBP deposit under Priya's 150 GBP authority
  and defers the cap. That is a fair reading of her message, but it is the
  model's inference, not something she stated.

This is model execution through the new contract code on an existing account.
It is not application acceptance of AI Workspace.

## Evidence

The private receipt is
`~/.local/state/agenticdriver/qualification/provider-harness-04-2026-12-21/receipt.json`
(SHA-256 `06d803a9fdf643c6277439eccad4ff37e8bef57f7e2c6983d3e0cc482da03e1a`).
It holds the prompt, response, features, method list, discovery metadata and usage.
It contains no token or credential. The test host's token stays on Prometheus.

`clientInfo` cannot be seen from the client side. The source change and
`npm run test:package`, which loads the installed adapter and reads its
`package.json`, cover it.

## Panel gate

The panel was rendered in Chromium with the old bundle (`d516e38`) and the new
one, from the same synthetic transport state. That transport stands in for the
application backend; it is not a provider.

- The device-code card is unchanged. In a crop of that card, the
  compare-screenshots distance, grayscale difference and edge difference were all
  zero.
- The new browser-code card shows the vendor host, an "Open sign-in page" link, a
  labelled paste box and a Submit button. Desktop and narrow widths were both
  captured.
- Operating it in the same harness: an empty submit is refused locally with no
  request. A pasted code sends exactly
  `{ action: "setup", request: { action: "submit", id, code } }`. Afterwards the
  field is gone and the code is no longer in the DOM. A `javascript:` URL renders
  neither a link nor a paste box.
- The first unprimed critique found five problems, now fixed:
  - Both cards had the same heading.
  - The input had no visible label.
  - The input and button heights differed.
  - The placeholder was monospace.
  - The hint opened with "Write only."
- The final critique raised nothing about the changed card beyond delegated layout
  choices, which were left as they are: Submit is emphasised while the field is
  empty, and the stacked button is narrow at mobile width.
- The other findings are in parts this slice did not change: the first card,
  footer wrapping, "1 CONNECTED INSTANCES" and the details grid. All are also
  visible in the old capture.

## Pending: fresh Codex device sign-in (needs a person)

The slice asks for a real device sign-in into a fresh private account directory,
followed by a `gpt-6-luna` run on it and an external `codex logout` showing up in
`status`. A person has to enter the device code in a browser, so none of this has
run. The parent agent should run these steps with the user. They create a new
profile under the test host's `provider-accounts/` and leave the existing
`~/.codex` sign-in alone.

1. Start the test host again:

   ```sh
   ssh prometheus 'cd ~/.local/share/agenticdriver/provider-harness-04 && systemd-run --user --unit=agenticdriver-provider-harness-04 --collect -p UMask=0077 -p WorkingDirectory=$PWD ~/.local/bin/node $PWD/node_modules/@agenticdriver/sdk/dist/cli.js serve --config $PWD/config.json --json'
   ```

2. Start the attempt. Show the user the URL and code it prints, then wait for
   `ready` and the reported plan:

   ```sh
   ssh -t prometheus 'cd ~/.local/share/agenticdriver/provider-harness-04 && node --input-type=module -e "
   import { readFileSync } from \"node:fs\";
   import { AgenticClient } from \"@agenticdriver/sdk/client\";
   const c = new AgenticClient({ url: \"http://127.0.0.1:17461/\", token: readFileSync(\"credentials/harness04.token\", \"utf8\").trim() });
   const m = await c.management();
   let a = (await c.providerSetup({ action: \"start\", revision: m.revision, method: \"codex-device\", provider: { kind: \"codex\", id: \"prometheus-codex-fresh\", accountId: \"prometheus-codex-fresh-account\", reasoningEffort: \"medium\", binary: process.env.HOME + \"/.local/share/agenticdriver/remote-testing/runtime-0.2.0-alpha.5/node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex\" } })).attempts[0];
   let shown = false;
   while ([\"starting\", \"waiting\", \"verifying\"].includes(a.phase)) {
     if (a.interaction?.type === \"device-code\" && !shown) { console.log(a.interaction.verificationUrl, a.interaction.userCode); shown = true; }
     await new Promise((r) => setTimeout(r, 3000));
     a = (await c.providerSetup({ action: \"status\", id: a.id })).attempts[0];
   }
   console.log(a.id, a.phase, a.account?.plan ?? a.error?.code);
   "'
   ```

3. Once the user has confirmed that the plan belongs to the account they meant,
   accept it, replacing `ATTEMPT_ID` with the printed ID:

   ```sh
   ssh prometheus 'cd ~/.local/share/agenticdriver/provider-harness-04 && node --input-type=module -e "
   import { readFileSync } from \"node:fs\";
   import { AgenticClient } from \"@agenticdriver/sdk/client\";
   const c = new AgenticClient({ url: \"http://127.0.0.1:17461/\", token: readFileSync(\"credentials/harness04.token\", \"utf8\").trim() });
   console.log((await c.providerSetup({ action: \"accept\", id: \"ATTEMPT_ID\" })).attempts[0].phase);
   "'
   ```

4. Add `prometheus-codex-fresh` to the `harness04` token's `providers` in
   `config.json` and restart the unit. Execution grants are loaded when the host
   starts. Then rerun the email check against the new instance. Its output goes
   to a new receipt file, so the one recorded above is kept:
   `sed -e 's/"prometheus-codex"/"prometheus-codex-fresh"/g' -e 's/"receipt.json"/"receipt-fresh.json"/' check.mjs > check-fresh.mjs && node check-fresh.mjs`.
5. External logout check. This touches **only** the new profile.
   `status` talks to the running host, and the discovery cache lasts 30 seconds,
   so run all three steps as one command:

   ```sh
   ssh prometheus 'cd ~/.local/share/agenticdriver/provider-harness-04 && S="node node_modules/@agenticdriver/sdk/dist/cli.js status --config config.json --json" && $S && CODEX_HOME=$(node -e "console.log(require(\"./config.json\").providers.find(p=>p.id===\"prometheus-codex-fresh\").accountDirectory)") ~/.local/share/agenticdriver/remote-testing/runtime-0.2.0-alpha.5/node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex logout && $S'
   ```

   Expect `prometheus-codex-fresh` to go from `CLI_CATALOG_AVAILABLE` to
   `CLI_AUTH_REQUIRED`, with a new `checkedAt`, and no host restart.

6. Stop the unit (`systemctl --user stop agenticdriver-provider-harness-04`) and
   add the results to this note.

The installed SDK on Prometheus is the `4387b5b` pack. The commits after it change
only the panel's URL guard and tests, so it is good enough for these steps. Repack
it if the branch moves further.

Left on Prometheus: `~/.local/share/agenticdriver/provider-harness-04`, which holds
the installed pack, `config.json`, the test host's private token in
`credentials/`, the usage log and the receipt. The transient unit is stopped and
not enabled.
