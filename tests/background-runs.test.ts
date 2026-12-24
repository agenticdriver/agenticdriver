import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import { activeTime } from "../src/active-time.js";
import type { DeviceAccess } from "../src/approval-types.js";
import { AgenticClient } from "../src/client.js";
import { hostConnections, withConnections } from "../src/connections.js";
import { AgenticDriver } from "../src/driver.js";
import { validateHostConfig } from "../src/host.js";
import { JobService, type JobPrincipal } from "../src/jobs.js";
import { codex } from "../src/providers/index.js";
import { changedFiles } from "../src/sandbox.js";
import { serve, type ServerOptions } from "../src/server.js";
import { SqliteJobStore } from "../src/sqlite-job-store.js";
import type { RunEvent } from "../src/types.js";

const linux = {
  skip:
    process.platform !== "linux" || process.arch !== "x64"
      ? "Codex on-device mode is qualified on Linux x64 only"
      : false,
};
const reserved = ["native_command", "native_file_change", "native_permission"];
const approvals = {
  mode: "interactive",
  idlePolicy: "pause",
  expiresAfterMs: 86_400_000,
} as const;
const request = {
  provider: "codex",
  model: "gpt-6-luna",
  input: "The contact form drops the phone number. Find out why and fix it.",
  mode: "device" as const,
  workspace: "website",
  approvals,
};
const nativeRuns = { maxActiveMs: 60_000 };
const jobs = ["submit", "read", "cancel"] as ("submit" | "read" | "cancel")[];

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "driver-jobs-")));
  const store = await SqliteJobStore.open(join(root, "jobs.sqlite"), {
    retentionMs: 60_000,
  });
  t.after(async () => {
    await store.close();
    await rm(root, { recursive: true, force: true });
  });
  // No executable exists at this path, so a run that passes every gate stops there.
  const driver = new AgenticDriver({
    providers: [codex({ binary: "/nonexistent/codex" })],
    workspaces: [{ id: "website", path: root }],
    approvals: { interactive: true },
    deviceMode: { enabled: true },
    usage: { hostId: "test-host", accounts: { codex: "test-account" } },
  });
  return { root, store, driver };
}
const code = (promise: Promise<unknown>) =>
  promise.then(
    () => "accepted",
    (error: { code: string }) => error.code,
  );

test(
  "on-device jobs need the same grants as foreground runs",
  linux,
  async (t) => {
    const { root, store, driver } = await fixture(t);
    const token = (name: string) => `${name}-${"x".repeat(40)}`;
    const entry = (name: string, extra: object = {}) => ({
      token: token(name),
      subject: "editor",
      providers: ["codex"],
      workspaces: ["website"],
      approveTools: reserved,
      jobs,
      ...extra,
    });
    const tokens = [
      entry("ungranted"),
      entry("asking", { deviceAccess: "ask" }),
      entry("elsewhere", { deviceAccess: "ask", workspaces: [] }),
      entry("partial", {
        deviceAccess: "ask",
        approveTools: ["native_command"],
      }),
      entry("unattended", { deviceAccess: "unattended", approveTools: [] }),
    ] as NonNullable<ServerOptions["tokens"]>;
    const connections = await hostConnections(join(root, "connections.json"), {
      providers: () => ["codex"],
    });
    const invitation = await connections.create({
      grant: {
        subject: "editor",
        providers: ["codex"],
        approveTools: reserved,
        jobs,
      },
    });
    const paired = await connections.exchange(invitation.code);
    const base = {
      host: "127.0.0.1",
      port: 0,
      tokens,
      jobs: { store, nativeRuns },
    };
    for (const options of [
      base as ServerOptions,
      withConnections(base, connections),
    ]) {
      const host = await serve(driver, options);
      const client = (bearer: string) =>
        new AgenticClient({ url: host.url, token: bearer });
      let count = 0;
      const submit = (bearer: string, value: object = request) =>
        client(bearer).submitJob({
          key: `${options.connections ? "paired" : "static"}-${count++}`,
          request: value as typeof request,
        });
      try {
        for (const name of ["ungranted", "elsewhere", "partial"])
          assert.equal(await code(submit(token(name))), "FORBIDDEN", name);
        if (options.connections)
          assert.equal(await code(submit(paired.token)), "FORBIDDEN");
        const { approvals: _approvals, ...silent } = request;
        assert.equal(await code(submit(token("asking"), silent)), "FORBIDDEN");
        assert.equal(
          await code(
            submit(token("asking"), {
              ...request,
              approvals: { mode: "interactive", idlePolicy: "pause" },
            }),
          ),
          "JOB_REQUEST_UNSUPPORTED",
        );
        for (const [name, value] of [
          ["asking", request],
          ["unattended", silent],
        ] as const) {
          const { id } = await submit(token(name), value);
          const reader = client(token("asking"));
          let page = await reader.jobEvents({ id, after: 0 });
          while (["queued", "running"].includes(page.job.state)) {
            await delay(20);
            page = await reader.jobEvents({ id, after: 0 });
          }
          // Past every gate: only the missing executable stops it.
          const last = page.events.at(-1);
          assert.equal(
            last?.type === "run.failed" && last.error.code,
            "CLI_UNAVAILABLE",
          );
          // The same subject without the grant cannot read what happened on the computer.
          for (const other of ["ungranted", "elsewhere"])
            assert.equal(
              await code(client(token(other)).jobEvents({ id, after: 0 })),
              "FORBIDDEN",
            );
        }
      } finally {
        await host.close();
      }
    }
  },
);

test(
  "native jobs are refused until the host owner sets a limit",
  linux,
  async (t) => {
    const { store, driver } = await fixture(t);
    const principal: JobPrincipal = {
      subject: "editor",
      providers: ["codex"],
      workspaces: ["website"],
      approveTools: reserved,
      deviceAccess: "ask",
      jobs,
    };
    const service = await JobService.open(driver, {
      store,
      resolvePrincipal: () => principal,
    });
    try {
      assert.equal(
        await code(service.submit({ key: "a", request }, "editor")),
        "JOB_REQUEST_UNSUPPORTED",
      );
    } finally {
      await service.close();
    }
    await assert.rejects(
      JobService.open(driver, {
        store,
        resolvePrincipal: () => principal,
        nativeRuns: { maxActiveMs: 0 },
      }),
      { code: "INVALID_JOB_CONFIG" },
    );
    const config = (value: object) => ({
      version: 1,
      providers: [],
      jobs: { path: "jobs.sqlite", retentionMs: 60_000, ...value },
    });
    assert.deepEqual(
      validateHostConfig(config({ nativeRuns })).jobs?.nativeRuns,
      nativeRuns,
    );
    assert.throws(() => validateHostConfig(config({ nativeRuns: {} })));
  },
);

test(
  "a grant withdrawn after submission stops the job before the agent starts",
  linux,
  async (t) => {
    for (const deviceAccess of [undefined, "ask"] as (
      DeviceAccess | undefined
    )[]) {
      const { store, driver } = await fixture(t);
      let asked = 0;
      const service = await JobService.open(driver, {
        store,
        nativeRuns,
        pollIntervalMs: 20,
        resolvePrincipal: () => ({
          subject: "editor",
          providers: ["codex"],
          workspaces: ["website"],
          jobs,
          // Submission sees the first answer, dispatch a later one.
          deviceAccess: asked++ ? deviceAccess : "unattended",
        }),
      });
      try {
        const { approvals: _approvals, ...silent } = request;
        const { id } = await service.submit(
          { key: "a", request: silent },
          "editor",
        );
        let record = await store.read("editor", id);
        while (["queued", "running"].includes(record.info.state)) {
          await delay(20);
          record = await store.read("editor", id);
        }
        const last = record.events.at(-1);
        assert.equal(
          last?.type === "run.failed" && last.error.code,
          "FORBIDDEN",
        );
      } finally {
        await service.close();
      }
    }
  },
);

test("the time limit does not count waiting for approvals", async () => {
  const event = (type: string, approvalId: string) =>
    ({
      type,
      approval: { approvalId },
      resolution: { approvalId },
    }) as unknown as RunEvent;
  let ended = false;
  const clock = activeTime(150, () => (ended = true));
  try {
    clock.observe(event("approval.requested", "a"));
    clock.observe(event("approval.requested", "b"));
    await delay(300);
    clock.observe(event("approval.resolved", "a"));
    await delay(200);
    assert.equal(ended, false, "one approval is still open");
    clock.observe(event("approval.resolved", "b"));
    clock.observe(event("approval.resolved", "b"));
    await delay(300);
    assert.equal(ended, true);
  } finally {
    clock.stop();
  }
});

test("errors that will not change tell a reader to stop", async (t) => {
  const { store, driver } = await fixture(t);
  const token = "reader-".padEnd(40, "x");
  const host = await serve(driver, {
    host: "127.0.0.1",
    port: 0,
    tokens: [
      {
        token,
        subject: "editor",
        providers: ["codex"],
        jobs,
        retrieval: { search: ["papers"] },
      },
    ],
    jobs: { store },
  });
  try {
    const { info } = await store.submit({
      subject: "editor",
      principal: "gone",
      keyHash: "key",
      fingerprint: "fingerprint",
      account: { hostId: "test-host", accountId: "test-account" },
      request: {
        provider: "codex",
        model: "gpt-6-luna",
        input: "What do these papers say about sleep and memory?",
        retrieval: {
          corpus: "papers",
          query: "sleep and memory",
          limit: 4,
          maxContextBytes: 10_000,
        },
      } as never,
    });
    const status = async (path: string, body: object) => {
      const response = await fetch(`${host.url}/v1/jobs/${path}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
      const value = (await response.json()) as { error: { code: string } };
      return [response.status, value.error.code];
    };
    assert.deepEqual(await status("read", { id: "x" }), [400, "INVALID_JOB"]);
    assert.deepEqual(await status("events", { id: info.id, after: 99 }), [
      400,
      "INVALID_JOB_CURSOR",
    ]);
    assert.deepEqual(await status("events", { id: info.id, after: 0 }), [
      409,
      "CONTEXT_REPLAY_UNAVAILABLE",
    ]);
    assert.deepEqual(
      await status("submit", {
        key: "a",
        request: {
          provider: "codex",
          model: "gpt-6-luna",
          input: "x",
          idempotencyKey: "a",
        },
      }),
      [400, "JOB_REQUEST_UNSUPPORTED"],
    );
  } finally {
    await host.close();
  }
});

test("returned files leave room for a long answer", async (t) => {
  const { root } = await fixture(t);
  const folder = join(root, "made");
  await mkdir(folder);
  await writeFile(join(folder, "logo.svg"), "x".repeat(1_000_000));
  assert.equal((await changedFiles(folder, new Map())).artifacts.length, 1);
  const tight = await changedFiles(folder, new Map(), 500_000);
  assert.deepEqual(tight.omitted, { count: 1, names: ["logo.svg"] });
});

test("the client reads approvals from a job's event page", async (t) => {
  const { request: input, page } = JSON.parse(
    await readFile("protocol/fixtures/job-approvals.json", "utf8"),
  );
  t.mock.method(globalThis, "fetch", async () => Response.json(page));
  const client = new AgenticClient({
    url: "http://127.0.0.1:1",
    token: "x".repeat(40),
  });
  const { events } = await client.jobEvents(input);
  assert.deepEqual(
    events.map((event) => event.type),
    ["approval.requested", "approval.resolved"],
  );
});
