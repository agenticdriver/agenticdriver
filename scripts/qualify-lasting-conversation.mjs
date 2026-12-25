// Real check: a conversation goes on after its host was stopped, killed, or told to cancel.
// node qualify-lasting-conversation.mjs <host config> <token file> <provider> <model> <workspace id> <its folder> <output folder>
// Starts and kills the host itself. The config needs sessions.path, jobs, interactive approvals
// and an empty granted folder. See docs/sessions.md.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdir,
  readFile,
  readdir,
  readlink,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { AgenticClient } from "@agenticdriver/sdk/client";

const [config, tokenFile, provider, model, workspace, folder, out] =
  process.argv.slice(2);
await mkdir(out, { recursive: true });
const token = (await readFile(tokenFile, "utf8")).trim();
const { listen } = JSON.parse(await readFile(config, "utf8"));
const client = new AgenticClient({
  url: `http://127.0.0.1:${listen.port}`,
  token,
});
const cli = fileURLToPath(
  new URL("cli.js", import.meta.resolve("@agenticdriver/sdk/host")),
);
let host;
async function start() {
  // A killed host's job lease has to run out first.
  for (let i = 0; i < 60; i++, await delay(1000)) {
    host = spawn(process.execPath, [cli, "serve", "--config", config]);
    let error = "";
    host.stderr.on("data", (data) => (error += data));
    const up = await Promise.race([
      once(host.stdout, "data").then(() => true),
      once(host, "exit").then(() => false),
    ]);
    if (up) return;
    if (!error.includes("JOB_WORKER_BUSY")) throw new Error(error);
  }
  throw new Error("The host did not start.");
}
async function end(signal) {
  const exited = once(host, "exit");
  host.kill(signal);
  await exited;
}
/** Processes that work in, or name, a private folder of a run. */
async function agents() {
  const runs = (await readdir(tmpdir())).filter((name) =>
    name.startsWith("agenticdriver-run-"),
  );
  const found = [];
  for (const pid of (await readdir("/proc")).filter((name) =>
    /^\d+$/.test(name),
  )) {
    const about = await Promise.all([
      readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => ""),
      readlink(`/proc/${pid}/cwd`).catch(() => ""),
    ]);
    if (runs.some((run) => about.join().includes(run))) found.push(pid);
  }
  return found;
}
let session;
let count = 0;
const submit = async (input, extra = {}) =>
  (
    await client.submitJob({
      key: `turn-${Date.now()}-${count++}`,
      request: {
        provider,
        model,
        mode: "sandboxed",
        input,
        session: { id: session.id, revision: session.revision },
        approvals: {
          mode: "interactive",
          idlePolicy: "pause",
          expiresAfterMs: 600_000,
        },
        ...extra,
      },
    })
  ).id;
/** Until `stop` says so, or the job has ended. */
async function follow(id, stop = () => false) {
  for (let after = 0; ; await delay(200)) {
    const page = await client.jobEvents({ id, after });
    after = page.nextCursor;
    for (const event of page.events) {
      if (event.type === "approval.requested") {
        const { approvalId, runId, call } = event.approval;
        await client.decideApproval({
          approvalId,
          runId,
          call,
          decision: "approve",
        });
      }
      if (["run.completed", "run.failed", "run.cancelled"].includes(event.type))
        return { state: page.job.state, event };
    }
    if (await stop(page.events)) return;
  }
}
const begun = (events) => events.some(({ type }) => type === "step.started");
const completed = async (input) => {
  const { event } = await follow(await submit(input));
  assert.equal(event.type, "run.completed", JSON.stringify(event.error));
  session = event.result.session;
  const svg = event.result.artifacts.find(
    ({ name }) => name === "logo.svg",
  ).content;
  await writeFile(`${out}/revision-${session.revision}.svg`, svg);
  console.log(session.revision, JSON.stringify(event.result.usage));
  return svg;
};
const shapes = (svg) => [...svg.matchAll(/\sd="([^"]+)"/g)].map(([, d]) => d);
async function stopped(before) {
  let read = await client.readSession({ id: session.id });
  while (read.session.state === "running") {
    await delay(50);
    read = await client.readSession({ id: session.id });
  }
  assert.equal(read.session.state, "interrupted");
  assert.equal(read.session.revision, before + 1);
  assert.match(read.history.at(-1).content, /^\[This turn was stopped/);
  session = read.session;
}

try {
  await start();
  ({ session } = await client.createSession({
    provider,
    model,
    mode: "history",
  }));
  const green = await completed(
    "Fernhill Tool Library is a volunteer-run lending library for tools in Bristol. Make a simple logo for it by hand-writing logo.svg: a leaf drawn with path elements and the name, in green, on a transparent background. Nothing else, no PNG.",
  );

  await end("SIGTERM");
  await start();
  const read = await client.readSession({ id: session.id });
  assert.deepEqual(
    [read.session.state, read.session.revision],
    ["ready", session.revision],
  );
  console.log("stopped between turns: ready");

  const input =
    "Make the logo blue. Keep everything else exactly the same, also the leaf's paths.";
  for (const signal of ["SIGKILL", "SIGTERM"]) {
    const { revision } = session;
    const id = await submit(input);
    await follow(id, begun);
    for (let i = 0; !(await agents()).length; i++) {
      assert(i < 100, "no agent was running");
      await delay(100);
    }
    await delay(1500);
    const { length } = await agents();
    assert(length, "the agent ended before its host");
    await end(signal);
    await delay(1000);
    assert.deepEqual(await agents(), [], "the agent outlived its host");
    await start();
    assert.equal((await client.readJob({ id })).state, "interrupted");
    const lost = await follow(await submit(input)); // The same request, sent again.
    assert.deepEqual(
      [lost.state, lost.event.error.code],
      ["failed", "SESSION_REVISION_CONFLICT"],
    );
    await stopped(revision);
    console.log(
      `${signal} during a turn: ${length} processes gone, cut off, not repeated`,
    );
  }
  const blue = await completed(input);
  assert.deepEqual(shapes(blue), shapes(green), "the leaf was drawn again");
  assert.notEqual(blue, green);

  // Two agents never share the granted folder.
  const { revision } = session;
  const log = join(folder, "count.txt");
  const size = () =>
    stat(log).then(
      ({ size }) => size,
      () => 0,
    );
  const id = await submit(
    "Run exactly this one command: for i in $(seq 1 100); do echo $i >> count.txt; sleep 0.2; done",
    { workspace },
  );
  const ended = await follow(id, async () => (await size()) > 10);
  assert.equal(ended, undefined, JSON.stringify(ended?.event));
  await client.cancelJob({ id });
  const { state } = (await client.readSession({ id: session.id })).session;
  console.log(`right after the cancel: ${state}`);
  await stopped(revision);
  const free = await size();
  await delay(2000);
  assert.equal(await size(), free, "the stopped agent was still writing");
  const next = await follow(
    await submit("Count the lines of count.txt and reply with the number.", {
      workspace,
    }),
  );
  assert.equal(next.event.type, "run.completed");
  const lines = (await readFile(log, "utf8")).trim().split("\n").length;
  assert.match(next.event.result.text, new RegExp(`\\b${lines}\\b`));
  console.log(`cancelled at ${lines} lines: nothing written after that`);
  console.log("PASS");
} finally {
  if (host?.exitCode === null) await end("SIGTERM");
}
