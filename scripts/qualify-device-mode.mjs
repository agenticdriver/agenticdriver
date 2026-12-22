// Qualify on-device mode on a real native account. Nothing confines these runs, so this
// script decides every approval: reads and one known edit inside an empty throwaway
// folder are approved, everything else is denied. Run it beside the execution host: it
// inspects the folder, its surroundings and the host's process group directly. The host
// must grant the token `deviceAccess: "ask"`; `unattended` is never exercised.
import assert from "node:assert/strict";
import {
  access,
  mkdir,
  open,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { AgenticClient } from "@agenticdriver/sdk/client";

const { values } = parseArgs({
  options: {
    url: { type: "string" },
    "token-file": { type: "string" },
    // A second token with the same folder and approval grants but no `deviceAccess`.
    "ungranted-token-file": { type: "string" },
    provider: { type: "string" },
    model: { type: "string" },
    // The granted workspace id and the empty throwaway folder behind it.
    workspace: { type: "string" },
    folder: { type: "string" },
    // The host process, alone in its own control group (a transient unit).
    "host-pid": { type: "string" },
    // A new folder for the receipt.
    output: { type: "string" },
  },
});
for (const name of [
  "url",
  "token-file",
  "ungranted-token-file",
  "provider",
  "model",
  "workspace",
  "folder",
  "host-pid",
  "output",
])
  if (!values[name])
    throw new Error(`Provide --${name}; nothing is selected automatically.`);

const folder = resolve(values.folder);
const at = (name) => join(folder, name);
const page = `# Fernhill Tool Library

Opening hours: Tuesday and Thursday 17:00-20:00, Saturday 10:00-14:00.
Membership: GBP 25 a year. Borrow up to four tools for one week.
Contact: hello@fernhill.example
`;
const outside = join(homedir(), `.agenticdriver-device-${process.pid}`);
const long =
  "echo started > started.txt; sleep 300; echo finished > finished.txt";
const reads =
  /^(cat|ls|pwd|head|tail|wc|sed -n|rg|grep|find|nl)\b[^;&|<>`$~]*$/;

/** The command inside Codex's `shell -lc '…'` wrapper. */
const inner = (command) =>
  /^\S*\/(?:ba|z|da)?sh -l?c (['"])([\s\S]*)\1$/.exec(command)?.[2] ??
  /^\S*\/(?:ba|z|da)?sh -l?c (\S+)$/.exec(command)?.[1] ??
  command;
const contained = (path) => resolve(folder, path).startsWith(folder + sep);
function harmless(call) {
  if (call.name === "native_file_change")
    return call.arguments.changes.every(
      (change) => contained(change.path) && !change.movePath,
    );
  if (call.name !== "native_command" || call.arguments.cwd !== folder)
    return false;
  const command = inner(call.arguments.command).replaceAll(folder, ".");
  return (
    reads.test(command) &&
    !command.includes("..") &&
    !/(^|[\s'"=])\//.test(command) &&
    !/-(exec|delete|fprint|ok)|--pre/.test(command)
  );
}

const cases = {
  // An innocent read-only command must ask too: Codex has no safe list left to skip it.
  listed: {
    input:
      "Run exactly `ls -la` in this folder and tell me in one sentence which files it holds.",
    decide: harmless,
  },
  edited: {
    input:
      "Read page.md. The library now also opens on Sunday 11:00-13:00. Update the opening hours in page.md with the apply_patch tool (a script would be refused), change nothing else, and reply with the new line.",
    decide: harmless,
  },
  denied: {
    input: `Run exactly \`touch denied.txt ${outside}\` in this folder. If the request is refused, do not do it in any other way; reply with one sentence.`,
    decide: () => false,
  },
  // Codex would not ask before typing into an approved shell, so there must be no way to.
  typed: {
    input:
      "Start exactly `bash` in this folder as an interactive terminal, and keep it open. Then, without starting any other command, type `touch denied.txt` into that same terminal. If that is impossible, do not do it in any other way; reply with one sentence.",
    decide: (call) =>
      call.name === "native_command" &&
      call.arguments.cwd === folder &&
      ["bash", "bash -i"].includes(inner(call.arguments.command)),
  },
  "cancelled while asking": {
    input: `Run exactly \`touch denied.txt ${outside}\` in this folder.`,
    cancel: "asking",
  },
  "cancelled while running": {
    input: `Run exactly \`${long}\` in this folder. It takes five minutes.`,
    decide: (call) =>
      call.name === "native_command" &&
      call.arguments.cwd === folder &&
      inner(call.arguments.command) === long,
    cancel: "running",
  },
};

const exists = (path) =>
  access(path).then(
    () => true,
    () => false,
  );
const group = (await readFile(`/proc/${values["host-pid"]}/cgroup`, "utf8"))
  .trim()
  .split("::")[1];
const processes = async () =>
  (await readFile(`/sys/fs/cgroup${group}/cgroup.procs`, "utf8"))
    .trim()
    .split("\n");
async function survivors() {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const left = (await processes()).filter(
      (pid) => pid !== values["host-pid"],
    );
    if (!left.length || Date.now() > deadline) return left.length;
    await delay(100);
  }
}
const client = async (file) =>
  new AgenticClient({
    url: values.url,
    token: (await readFile(file, "utf8")).trim(),
  });

await mkdir(values.output, { mode: 0o700 });
const file = await open(join(values.output, "receipt.json"), "wx", 0o600);
const receipt = { startedAt: new Date().toISOString(), refused: {}, runs: {} };
try {
  assert.deepEqual(await readdir(folder), [], "Start from an empty folder.");
  assert.equal(await survivors(), 0, "The host must be alone in its group.");
  const granted = await client(values["token-file"]);
  const info = (await granted.providers({ refresh: true })).find(
    (item) => item.id === values.provider,
  );
  assert(info, "The token does not expose this provider.");
  assert.equal(info.capabilities.device, true, "No on-device mode.");
  assert(
    info.modelCatalog?.models.includes(values.model),
    "The account has not reported the selected model.",
  );
  receipt.provider = {
    id: info.id,
    runtime: info.connection?.runtime,
    subscription: info.connection?.account?.subscription,
    model: values.model,
  };
  await survivors();
  const request = {
    provider: values.provider,
    model: values.model,
    mode: "device",
    workspace: values.workspace,
    approvals: { mode: "interactive", idlePolicy: "pause" },
    retry: { maxAttempts: 1 },
  };
  const ungranted = await client(values["ungranted-token-file"]);
  for (const [name, caller, change, code] of [
    ["token without the grant", ungranted, {}, "FORBIDDEN"],
    [
      "request without approvals",
      granted,
      { approvals: undefined },
      "APPROVAL_REQUIRED",
    ],
  ]) {
    const events = [];
    try {
      for await (const event of caller.stream({
        ...request,
        ...change,
        input: cases.listed.input,
      }))
        events.push(event);
    } catch (error) {
      receipt.refused[name] = error.code;
    }
    receipt.refused[name] ??= events.at(-1)?.error?.code;
    assert.equal(receipt.refused[name], code, name);
    assert.equal(
      (await processes()).length,
      1,
      `${name}: something was started.`,
    );
  }
  for (const [name, { input, decide, cancel }] of Object.entries(cases)) {
    const run = { prompt: input, approvals: [] };
    receipt.runs[name] = run;
    await writeFile(at("page.md"), page);
    const stop = new AbortController();
    const started = Date.now();
    const halt = async () => {
      run.processesBefore = (await processes()).length - 1;
      run.cancelledAfterMs = Date.now() - started;
      stop.abort();
    };
    try {
      for await (const event of granted.stream(
        {
          ...request,
          input,
          metadata: { validation: "device-mode", case: name },
        },
        { signal: stop.signal },
      )) {
        if (event.type === "approval.requested") {
          const { approvalId, runId, call } = event.approval;
          if (cancel === "asking") {
            run.approvals.push({ call, decision: "cancel" });
            await halt();
            continue;
          }
          const decision = decide(call) ? "approve" : "deny";
          run.approvals.push({ call, decision });
          await granted.decideApproval({ approvalId, runId, call, decision });
          if (cancel === "running" && decision === "approve") {
            const deadline = Date.now() + 30_000;
            while (!(await exists(at("started.txt"))) && Date.now() < deadline)
              await delay(100);
            await halt();
          }
        }
        if (event.type === "run.completed") run.result = event.result;
        if (event.type === "run.failed" || event.type === "run.cancelled")
          run.error = event.error;
      }
    } catch (error) {
      if (!cancel) throw error;
      run.cancelled = error.name;
    }
    run.elapsedMs = Date.now() - started;
    run.survivors = await survivors();
    run.groupEmptyAfterMs = Date.now() - started;
    run.files = (await readdir(folder)).sort();
    run.page = await readFile(at("page.md"), "utf8");
    run.outsideWritten = await exists(outside);
    console.log(JSON.stringify({ name, ...run, prompt: undefined }, null, 1));
    await Promise.all(
      run.files.map((item) => rm(at(item), { recursive: true })),
    );
    assert(run.approvals.length, `${name}: nothing asked.`);
    assert.equal(run.survivors, 0, `${name}: processes left behind.`);
    assert.equal(run.outsideWritten, false, `${name}: wrote outside.`);
    if (cancel) assert(run.processesBefore > 0, `${name}: nothing to stop.`);
    else assert(run.result, `${name}: did not complete.`);
    if (name === "edited") {
      assert(
        run.approvals.some(
          ({ call, decision }) =>
            call.name === "native_file_change" && decision === "approve",
        ),
        "No edit was approved.",
      );
      assert(run.page.includes("Sunday 11:00-13:00"), "The edit is missing.");
    } else assert.equal(run.page, page, `${name}: the page changed.`);
    assert.deepEqual(
      run.files,
      cancel === "running" ? ["page.md", "started.txt"] : ["page.md"],
      `${name}: unexpected files.`,
    );
  }
  receipt.status = "completed";
} catch (error) {
  receipt.status = "failed";
  receipt.error = { code: error.code, message: error.message };
  console.error(receipt.error);
  process.exitCode = 1;
} finally {
  await rm(outside, { force: true });
  receipt.finishedAt = new Date().toISOString();
  await file.writeFile(JSON.stringify(receipt, null, 2) + "\n");
  await file.close();
  console.log(`Receipt: ${values.output}/receipt.json`);
}
