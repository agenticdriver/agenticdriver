// Qualify runs that outlive their caller on a real native account. A separate process
// submits a job, watches it start and is killed. After a while with nobody connected this
// script returns as a new client, decides the approvals and collects the result. Run it
// beside the execution host: it inspects the host's process group directly. The on-device
// case approves only reads and edits in an empty throwaway folder.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { AgenticClient } from "@agenticdriver/sdk/client";
import { deviceApprovals } from "./device-approvals.mjs";
import { logo as fernhillLogo } from "./fernhill-logo.mjs";

const { values } = parseArgs({
  options: {
    url: { type: "string" },
    // A token with the job grants, the folder, the three native approvals and, for the
    // on-device case, `deviceAccess: "ask"`.
    "token-file": { type: "string" },
    provider: { type: "string" },
    model: { type: "string" },
    workspace: { type: "string" },
    folder: { type: "string" },
    // The host process, alone in its own control group (a transient unit).
    "host-pid": { type: "string" },
    // The host's `jobs.nativeRuns.maxActiveMs`. Only the `limit` case needs a short one.
    "max-active-ms": { type: "string" },
    only: { type: "string", multiple: true },
    // A new folder for the receipt.
    output: { type: "string" },
    // Set by this script for the caller that it kills.
    caller: { type: "string" },
  },
});
for (const name of ["url", "token-file", "provider", "model"])
  if (!values[name])
    throw new Error(`Provide --${name}; nothing is selected automatically.`);
const connect = async () =>
  new AgenticClient({
    url: values.url,
    token: (await readFile(values["token-file"], "utf8")).trim(),
  });

if (values.caller) {
  const client = await connect();
  const { id } = await client.submitJob(JSON.parse(values.caller));
  console.log(id);
  for (let after = 0; ; await delay(250))
    after = (await client.jobEvents({ id, after })).nextCursor;
}

for (const name of [
  "workspace",
  "folder",
  "host-pid",
  "max-active-ms",
  "output",
])
  if (!values[name])
    throw new Error(`Provide --${name}; nothing is selected automatically.`);
const folder = resolve(values.folder);
const { harmless } = deviceApprovals(folder);
const limit = Number(values["max-active-ms"]);
const page = `# Fernhill Tool Library

Opening hours: Tuesday and Thursday 17:00-20:00, Saturday 10:00-14:00.
`;
const long =
  "echo started > started.txt; sleep 300; echo finished > finished.txt";
// Codex runs commands in its own sandbox without asking.
const ask = values.provider.startsWith("codex")
  ? ", outside your sandbox: request escalated permissions for that one command with a short reason"
  : "";
const cases = {
  // The files come back after nobody was connected.
  logo: {
    mode: "sandboxed",
    input: fernhillLogo,
    decide: () => true,
    away: 8_000,
  },
  cancelled: {
    mode: "sandboxed",
    workspace: values.workspace,
    input: `Run exactly \`touch cancelled.txt\` in this folder${ask}. Then reply with one sentence.`,
    cancel: true,
    away: 8_000,
  },
  device: {
    mode: "device",
    workspace: values.workspace,
    input:
      "Read page.md. The library now also opens on Sunday 11:00-13:00. Update the opening hours in page.md with the apply_patch tool (a script would be refused), change nothing else, and reply with the new line.",
    decide: harmless,
    away: 8_000,
  },
  // Waits for its approval longer than it may work, and is stopped only once it has worked.
  limit: {
    mode: "sandboxed",
    workspace: values.workspace,
    input: `Run exactly \`${long}\` in this folder, in the foreground${ask}. It takes five minutes.`,
    decide: () => true,
    away: limit + 5_000,
    limited: true,
  },
};

const group = (await readFile(`/proc/${values["host-pid"]}/cgroup`, "utf8"))
  .trim()
  .split("::")[1];
const others = async () =>
  (await readFile(`/sys/fs/cgroup${group}/cgroup.procs`, "utf8"))
    .trim()
    .split("\n")
    .filter((pid) => pid !== values["host-pid"]).length;
async function survivors() {
  const deadline = Date.now() + 15_000;
  while ((await others()) && Date.now() < deadline) await delay(250);
  return others();
}
/** Submits the job, sees it start or ask, and dies without a word. */
async function lostCaller(job, client) {
  const child = spawn(
    process.execPath,
    [
      fileURLToPath(import.meta.url),
      ...process.argv.slice(2),
      "--caller",
      JSON.stringify(job),
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const id = await new Promise((done, fail) => {
    child.stdout.once("data", (data) => done(String(data).trim()));
    child.once("exit", () => fail(new Error("The caller could not submit.")));
  });
  while ((await client.readJob({ id })).cursor < 2) await delay(100);
  child.kill("SIGKILL");
  await new Promise((done) => child.once("close", done));
  return id;
}
const ended = (job) => !["queued", "running"].includes(job.state);

await mkdir(values.output, { mode: 0o700 });
const receipt = { startedAt: new Date().toISOString(), limit, runs: {} };
try {
  assert.deepEqual(await readdir(folder), [], "Start from an empty folder.");
  assert.equal(await others(), 0, "The host must be alone in its group.");
  const info = (await (await connect()).providers({ refresh: true })).find(
    (item) => item.id === values.provider,
  );
  assert(info?.modelCatalog?.models.includes(values.model), "No such model.");
  receipt.provider = { runtime: info.connection?.runtime, model: values.model };
  for (const [name, test] of Object.entries(cases)) {
    if (values.only ? !values.only.includes(name) : name === "limit") continue;
    if (test.mode === "device" && !info.capabilities.device) continue;
    await writeFile(join(folder, "page.md"), page);
    const run = { approvals: [], events: {} };
    receipt.runs[name] = run;
    const started = Date.now();
    const id = await lostCaller(
      {
        key: `background-${name}-${started}`,
        request: {
          provider: values.provider,
          model: values.model,
          mode: test.mode,
          ...(test.workspace ? { workspace: test.workspace } : {}),
          input: test.input,
          approvals: {
            mode: "interactive",
            idlePolicy: "pause",
            expiresAfterMs: 600_000,
          },
          retry: { maxAttempts: 1 },
          metadata: { validation: "background-runs", case: name },
        },
      },
      await connect(),
    );
    run.callerKilledAfterMs = Date.now() - started;
    await delay(test.away);
    // A new client that knows nothing but the job's id.
    const client = await connect();
    run.onReturn = await client.readJob({ id });
    const seen = [];
    const open = new Map();
    let last;
    for (let after = 0; ; await delay(300)) {
      const read = await client.jobEvents({ id, after });
      after = read.nextCursor;
      for (const event of read.events) {
        seen.push(event.sequence);
        run.events[event.type] = (run.events[event.type] ?? 0) + 1;
        if (event.type === "approval.requested")
          open.set(event.approval.approvalId, event.approval);
        if (event.type === "approval.resolved")
          open.delete(event.resolution.approvalId);
        last = event;
      }
      if (ended(read.job) && !read.hasMore) {
        run.job = read.job;
        break;
      }
      if (read.hasMore) continue;
      if (open.size && test.cancel) {
        run.processesWhileWaiting = await others();
        await client.cancelJob({ id });
        open.clear();
        continue;
      }
      for (const { approvalId, runId, call } of open.values()) {
        const decision = test.decide(call) ? "approve" : "deny";
        run.approvals.push({ call, decision, waitedMs: Date.now() - started });
        await client.decideApproval({ approvalId, runId, call, decision });
        run.decided = { approvalId, runId, call, decision };
        open.delete(approvalId);
      }
    }
    run.elapsedMs = Date.now() - started;
    run.survivors = await survivors();
    run.logBytes = JSON.stringify(
      (await client.jobEvents({ id, after: 0 })).events,
    ).length;
    if (last.type === "run.completed") {
      run.text = last.result.text;
      run.usage = last.result.usage;
      run.artifacts = last.result.artifacts?.map((item) => item.name);
      for (const item of last.result.artifacts ?? [])
        if (/^[\w.-]+$/.test(item.name))
          await writeFile(
            join(values.output, `${name}-${item.name}`),
            Buffer.from(item.content, item.encoding ?? "utf8"),
          );
    } else run.error = last.error;
    if (run.decided)
      run.lateDecision = await client.decideApproval(run.decided).then(
        () => "accepted",
        (error) => error.code,
      );
    delete run.decided;
    run.files = await readdir(folder);
    run.page = await readFile(join(folder, "page.md"), "utf8");
    for (const file of run.files)
      await rm(join(folder, file), { recursive: true });
    console.log(JSON.stringify({ name, ...run }, null, 1));

    assert.deepEqual(
      seen,
      seen.map((_, index) => index + 1),
      "Events missing or repeated.",
    );
    assert.equal(seen.length, run.job.cursor);
    assert.equal(run.survivors, 0, "Processes left behind.");
    if (run.lateDecision) assert.equal(run.lateDecision, "APPROVAL_NOT_FOUND");
    if (test.cancel) {
      assert(run.processesWhileWaiting, "The agent did not wait.");
      assert.equal(run.job.state, "cancelled");
      assert(!run.files.includes("cancelled.txt"), "The command ran anyway.");
    } else if (test.limited) {
      assert(run.approvals[0].waitedMs > limit, "It did not wait long enough.");
      assert.equal(run.error?.code, "JOB_TIME_LIMIT");
      assert(run.files.includes("started.txt"), "The command never started.");
      assert(!run.files.includes("finished.txt"));
    } else assert.equal(run.job.state, "completed");
    if (name === "logo")
      assert(run.artifacts?.includes("logo.svg"), "No logo.");
    if (name === "device") assert.match(run.page, /Sunday 11:00.13:00/);
  }
  receipt.status = "completed";
} catch (error) {
  receipt.status = "failed";
  receipt.error = { code: error.code, message: error.message };
  console.error(receipt.error);
  process.exitCode = 1;
} finally {
  receipt.finishedAt = new Date().toISOString();
  await writeFile(
    join(values.output, "receipt.json"),
    JSON.stringify(receipt, null, 2) + "\n",
    { mode: 0o600 },
  );
}
