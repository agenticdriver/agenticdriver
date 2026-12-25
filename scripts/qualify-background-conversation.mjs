// Real check: a conversation goes on in background jobs whose callers are gone.
// node qualify-background-conversation.mjs <url> <token file> <provider> <model> <output folder>
// The host needs sessions, jobs and interactive approvals. See docs/jobs.md.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { AgenticClient } from "@agenticdriver/sdk/client";

const [url, tokenFile, provider, model, out, leaving] = process.argv.slice(2);
const client = new AgenticClient({
  url,
  token: (await readFile(tokenFile, "utf8")).trim(),
});
if (leaving) {
  // This process is the phone: it hands the work over and is gone.
  const { id } = await client.submitJob(JSON.parse(leaving));
  process.stdout.write(id, () => process.kill(process.pid, "SIGKILL"));
  await delay(10_000);
}
await mkdir(out, { recursive: true });
const run = (input, session) => ({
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
});
const approve = ({ approvalId, runId, call }) =>
  client.decideApproval({ approvalId, runId, call, decision: "approve" });
async function submitAndLeave(key, request) {
  const child = spawn(process.execPath, [
    fileURLToPath(import.meta.url),
    ...process.argv.slice(2, 7),
    JSON.stringify({ key: `${key}-${Date.now()}`, request }),
  ]);
  let id = "";
  child.stdout.on("data", (data) => (id += data));
  child.stderr.pipe(process.stderr);
  const [, signal] = await once(child, "close");
  assert.equal(signal, "SIGKILL");
  return id;
}
async function follow(id, seen = () => {}) {
  for (let after = 0; ; await delay(300)) {
    const page = await client.jobEvents({ id, after });
    after = page.nextCursor;
    for (const event of page.events) {
      await seen(event);
      if (event.type === "approval.requested") await approve(event.approval);
      if (["run.completed", "run.failed", "run.cancelled"].includes(event.type))
        return { state: page.job.state, event };
    }
  }
}
const completed = ({ event }) => {
  assert.equal(event.type, "run.completed", JSON.stringify(event.error));
  return event.result;
};
async function logo(turn, result) {
  const file = result.artifacts?.find(({ name }) => name === "logo.svg");
  assert.ok(file, `turn ${turn} returned no logo.svg`);
  await writeFile(`${out}/turn-${turn}.svg`, file.content);
  console.log(
    `turn ${turn}: revision ${result.session.revision}, ${JSON.stringify(result.usage)}\n${result.text}\n`,
  );
  return file.content;
}
const shapes = (svg) => [...svg.matchAll(/\sd="([^"]+)"/g)].map(([, d]) => d);

const { session } = await client.createSession({
  provider,
  model,
  mode: "history",
});
const first = completed(
  await follow(
    await submitAndLeave(
      "logo",
      run(
        "Fernhill Tool Library is a volunteer-run lending library for tools in Bristol. Make a simple logo for it by hand-writing logo.svg: a leaf drawn with path elements and the name, in green, on a transparent background. Nothing else, no PNG. End your reply with one short tagline of your own for the library on its own line, starting with 'Tagline:'. Do not put it in the file.",
        session,
      ),
    ),
  ),
);
const green = await logo(1, first);
const tagline = /Tagline:\W*([^\n*"“”]+)/i.exec(first.text)?.[1].trim();
assert.ok(tagline, "turn 1 gave no tagline");

const second = completed(
  await follow(
    await submitAndLeave(
      "blue",
      run(
        "Make it blue, and put the tagline you wrote under the name. Keep everything else exactly the same.",
        first.session,
      ),
    ),
  ),
);
const blue = await logo(2, second);
const words = (text) =>
  text
    .toLowerCase()
    .match(/[a-z]+/g)
    .join(" ");
assert.ok(
  words(blue.replaceAll(/<[^>]+>/g, " ")).includes(words(tagline)),
  `the logo does not have the tagline "${tagline}"`,
);
assert.deepEqual(shapes(blue), shapes(green), "the leaf was drawn again");
assert.notEqual(blue, green);

let third;
for await (const event of client.stream(
  run(
    "Add a thin line in the same blue between the name and the tagline. Keep everything else exactly the same.",
    second.session,
  ),
)) {
  if (event.type === "approval.requested") await approve(event.approval);
  if (event.type === "run.completed") third = event.result;
  if (event.type === "run.failed") console.log(event.error);
}
const lined = await logo(3, third);

// After a cancelled turn the old handle is refused, and the read one goes on.
const long = await client.submitJob({
  key: `cancelled-${Date.now()}`,
  request: run(
    "Write a two-page brand guide for this logo in guide.md.",
    third.session,
  ),
});
await follow(long.id, async (event) => {
  if (event.type === "step.started") {
    await delay(1500);
    await client.cancelJob({ id: long.id });
  }
}).then(({ state }) => assert.equal(state, "cancelled"));
let stopped = await client.readSession({ id: session.id });
for (let i = 0; i < 40 && stopped.session.state === "running"; i++) {
  await delay(250);
  stopped = await client.readSession({ id: session.id });
}
const refused = await follow(
  (
    await client.submitJob({
      key: `refused-${Date.now()}`,
      request: run("Now make it red.", third.session),
    })
  ).id,
);
assert.deepEqual(
  [refused.state, refused.event.error.code],
  ["failed", "SESSION_REVISION_CONFLICT"],
);
assert.equal(stopped.session.state, "interrupted");
assert.equal(stopped.session.revision, third.session.revision + 1);
const last = completed(
  await follow(
    (
      await client.submitJob({
        key: `after-${Date.now()}`,
        request: run(
          "Forget the brand guide. Make the logo dark red instead of blue. Keep everything else exactly the same.",
          stopped.session,
        ),
      })
    ).id,
  ),
);
const red = await logo(4, last);
assert.deepEqual(shapes(red), shapes(lined), "the leaf was drawn again");
// The finished work outlives the conversation.
await client.deleteSession({ id: session.id });
console.log("PASS");
