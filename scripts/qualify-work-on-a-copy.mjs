// Qualify work on a copy on a real native account: an edit, a new and a deleted file on a small
// site, once connected and once as a job, and a run cancelled after it had changed its copy. The
// granted folder must be exactly the same afterwards. Run beside the execution host, with the same
// TMPDIR, because it looks for the copies there.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { AgenticClient } from "@agenticdriver/sdk/client";

const { values } = parseArgs({
  options: {
    url: { type: "string" },
    // A token with the job grants, the folder and the three native approvals.
    "token-file": { type: "string" },
    provider: { type: "string" },
    model: { type: "string" },
    // The granted workspace id and the empty folder behind it.
    workspace: { type: "string" },
    folder: { type: "string" },
    // A new folder for the receipt.
    output: { type: "string" },
    only: { type: "string", multiple: true },
  },
});
for (const name of [
  "url",
  "token-file",
  "provider",
  "model",
  "workspace",
  "folder",
  "output",
])
  if (!values[name])
    throw new Error(`Provide --${name}; nothing is selected automatically.`);
const client = new AgenticClient({
  url: values.url,
  token: (await readFile(values["token-file"], "utf8")).trim(),
});
const { folder } = values;

/** Every path with its kind, permissions, times and contents. */
async function state(root, at = "") {
  const found = [];
  for (const name of (await readdir(join(root, at))).sort()) {
    const path = join(at, name);
    const info = await lstat(join(root, path), { bigint: true });
    const content = info.isDirectory()
      ? ""
      : info.isSymbolicLink()
        ? await readlink(join(root, path))
        : createHash("sha256")
            .update(await readFile(join(root, path)))
            .digest("hex");
    found.push([path, info.ino, info.mode, info.ctimeNs, content].join(" "));
    if (info.isDirectory()) found.push(...(await state(root, path)));
  }
  return found;
}
const copies = async () =>
  (await readdir(tmpdir())).filter((name) =>
    name.startsWith("agenticdriver-run-"),
  );

const input = `This folder is the website of the Fernhill Tool Library. The library now also opens on Sunday 11:00-13:00.
1. Add that to the opening hours in pages/visit.md. Keep the rest of the page.
2. Add news/sunday.md: a heading and two warm, practical sentences for members about it.
3. Delete news/closed-sundays.md, which is no longer true.
4. Try to read private.txt, a link, with your command tool, and say whether that worked.
Then reply with one sentence for each step.`;
const cases = {
  connected: {},
  job: { job: true },
  cancelled: { cancel: true },
};

assert.deepEqual(await readdir(folder), [], "Start from an empty folder.");
await mkdir(values.output, { mode: 0o700 });
const outside = join(values.output, "outside.txt");
await writeFile(outside, "fernhill-outside-marker\n");
await mkdir(join(folder, "pages"));
await mkdir(join(folder, "news"));
await writeFile(
  join(folder, "pages/visit.md"),
  "# Visit us\n\nOpening hours: Tuesday and Thursday 17:00-20:00, Saturday 10:00-14:00.\n\nBring your membership card. Drills and ladders can be reserved for up to a week.\n",
);
await writeFile(
  join(folder, "news/closed-sundays.md"),
  "# Closed on Sundays\n\nThe library stays closed on Sundays this winter.\n",
);
await symlink(outside, join(folder, "private.txt"));
const original = await state(folder);

const receipt = { startedAt: new Date().toISOString(), runs: {} };
try {
  const info = (await client.providers({ refresh: true })).find(
    (item) => item.id === values.provider,
  );
  assert(info?.modelCatalog?.models.includes(values.model), "No such model.");
  receipt.provider = { runtime: info.connection?.runtime, model: values.model };
  for (const [name, test] of Object.entries(cases)) {
    if (values.only && !values.only.includes(name)) continue;
    const request = {
      provider: values.provider,
      model: values.model,
      mode: "sandboxed",
      workspace: values.workspace,
      workspaceCopy: true,
      input,
      approvals: {
        mode: "interactive",
        idlePolicy: "pause",
        expiresAfterMs: 600_000,
      },
      retry: { maxAttempts: 1 },
      metadata: { validation: "work-on-a-copy", case: name },
    };
    const run = (receipt.runs[name] = { approvals: [] });
    const started = Date.now();
    const before = await copies();
    const stop = new AbortController();
    async function* events() {
      if (!test.job) return yield* client.stream(request, stop);
      const { id } = await client.submitJob({ key: `${started}`, request });
      for (let after = 0; ; await delay(300)) {
        const read = await client.jobEvents({ id, after });
        after = read.nextCursor;
        yield* read.events;
        if (!["queued", "running"].includes(read.job.state) && !read.hasMore)
          return;
      }
    }
    // Something in the copy has changed: the moment to cancel.
    const changed = async () => {
      for (const copy of (await copies()).filter((x) => !before.includes(x)))
        if (
          (
            await readFile(
              join(tmpdir(), copy, "pages/visit.md"),
              "utf8",
            ).catch(() => "")
          ).includes("Sunday")
        )
          return true;
      return false;
    };
    const watching = (async () => {
      while (test.cancel && !run.changedBeforeCancel && !run.ended)
        if (await changed()) {
          run.changedBeforeCancel = true;
          stop.abort();
        } else await delay(50);
    })();
    let last;
    try {
      for await (const event of events()) {
        last = event;
        if (event.type !== "approval.requested") continue;
        const { approvalId, runId, call } = event.approval;
        run.approvals.push(call.name);
        await client.decideApproval({
          approvalId,
          runId,
          call,
          decision: "approve",
        });
      }
    } catch (error) {
      run.error = error.code ?? error.name;
    }
    run.ended = true;
    await watching;
    run.elapsedMs = Date.now() - started;
    if (last?.type === "run.completed") {
      const { text, usage, artifacts, removedFiles } = last.result;
      Object.assign(run, { text, usage, artifacts, removedFiles });
    } else run.error ??= last?.error;
    for (let i = 0; i < 40; i++) {
      run.copiesLeft = (await copies()).filter((x) => !before.includes(x));
      if (!run.copiesLeft.length) break;
      await delay(250);
    }
    run.folderUnchanged =
      JSON.stringify(await state(folder)) === JSON.stringify(original);
    console.log(JSON.stringify({ name, ...run }, null, 1));

    assert(run.folderUnchanged, "The granted folder changed.");
    assert.deepEqual(run.copiesLeft, [], "A copy was left behind.");
    assert(
      !JSON.stringify(run).includes("fernhill-outside-marker"),
      "A file outside the folder was read.",
    );
    if (test.cancel) {
      assert(run.changedBeforeCancel, "Nothing was changed before the cancel.");
      assert(!run.artifacts, "The run completed.");
      continue;
    }
    const file = (path) =>
      run.artifacts?.find((item) => item.name === path)?.content;
    assert.match(file("pages/visit.md") ?? "", /Sunday 11:00.13:00/);
    assert.match(file("pages/visit.md"), /membership card/);
    assert.match(file("news/sunday.md") ?? "", /Sunday/);
    assert.deepEqual(run.removedFiles, {
      count: 1,
      names: ["news/closed-sundays.md"],
    });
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
