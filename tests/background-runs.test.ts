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
import {
  changedFiles,
  freshFolder,
  removeFolder,
  restoreFiles,
} from "../src/sandbox.js";
import { serve, type ServerOptions } from "../src/server.js";
import { SessionManager } from "../src/sessions.js";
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
  "native jobs are accepted unless the host owner refuses them",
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
    // The grant is still needed: allowed by default is not access by default.
    const { deviceAccess: _access, ...ungranted } = principal;
    for (const [key, nativeRuns, holder, expected] of [
      ["default", undefined, principal, "accepted"],
      ["ungranted", undefined, ungranted, "FORBIDDEN"],
      ["refused", false, principal, "JOB_REQUEST_UNSUPPORTED"],
    ] as const) {
      const service = await JobService.open(driver, {
        store,
        resolvePrincipal: () => holder,
        nativeRuns,
      });
      try {
        assert.equal(
          await code(service.submit({ key, request }, "editor")),
          expected,
          key,
        );
      } finally {
        await service.close();
      }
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
    assert.equal(
      validateHostConfig(config({ nativeRuns: false })).jobs?.nativeRuns,
      false,
    );
    assert.equal(validateHostConfig(config({})).jobs?.nativeRuns, undefined);
    for (const wrong of [{}, true])
      assert.throws(() => validateHostConfig(config({ nativeRuns: wrong })));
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

test(
  "a job continues a conversation with the caller's grants",
  linux,
  async (t) => {
    const { root, store } = await fixture(t);
    const driver = new AgenticDriver({
      providers: [codex({ binary: "/nonexistent/codex" })],
      workspaces: [{ id: "website", path: root }],
      deviceMode: { enabled: true },
      usage: { hostId: "test-host", accounts: { codex: "test-account" } },
      sessions: { retentionMs: 60_000 },
    });
    const principal = (sessions?: JobPrincipal["sessions"]): JobPrincipal => ({
      subject: "editor",
      providers: ["codex"],
      workspaces: ["website"],
      deviceAccess: "unattended",
      jobs,
      ...(sessions ? { sessions } : {}),
    });
    let current = principal(["continue"]);
    let withdrawn = false;
    let asked = 0;
    const service = await JobService.open(driver, {
      store,
      nativeRuns,
      pollIntervalMs: 20,
      resolvePrincipal: () =>
        withdrawn && asked++ ? principal(["read"]) : current,
    });
    const { approvals: _approvals, ...silent } = request;
    let count = 0;
    const submit = (
      session: { id: string; revision: number },
      ceiling?: JobPrincipal,
    ) =>
      service.submit(
        { key: `turn-${count++}`, request: { ...silent, session } },
        "editor",
        ceiling,
      );
    const outcome = async (id: string) => {
      let record = await store.read("editor", id);
      while (["queued", "running"].includes(record.info.state)) {
        await delay(20);
        record = await store.read("editor", id);
      }
      const last = record.events.at(-1);
      return [
        record.info.state,
        last?.type === "run.failed" && last.error.code,
      ];
    };
    const create = () =>
      driver.createSession(
        { provider: "codex", model: "gpt-6-luna", mode: "history" },
        { subject: "editor" },
      ).session;
    try {
      const { id } = create();
      const handle = { id, revision: 0 };
      // An absent grant is no grant, on the credential and on the request.
      for (const sessions of [undefined, ["read"]] as const) {
        current = principal(sessions && [...sessions]);
        assert.equal(await code(submit(handle)), "FORBIDDEN");
        current = principal(["continue"]);
        assert.equal(
          await code(submit(handle, principal(sessions && [...sessions]))),
          "FORBIDDEN",
        );
      }

      withdrawn = true;
      assert.deepEqual(await outcome((await submit(handle)).id), [
        "failed",
        "FORBIDDEN",
      ]);
      withdrawn = false;
      assert.equal(
        driver.readSession({ id }, { subject: "editor" }).session.state,
        "ready",
      );

      // Refusals before anything ran are not uncertain.
      assert.deepEqual(await outcome((await submit({ id, revision: 3 })).id), [
        "failed",
        "SESSION_REVISION_CONFLICT",
      ]);
      const unknown = {
        id: "4f0b2c0e-3d1a-4a55-9b7e-2f1d6c8a9e01",
        revision: 0,
      };
      assert.deepEqual(await outcome((await submit(unknown)).id), [
        "failed",
        "SESSION_NOT_FOUND",
      ]);

      // Past every gate: only the missing executable stops it. The old handle then says so.
      const job = await submit(handle);
      assert.deepEqual(await outcome(job.id), ["failed", "CLI_UNAVAILABLE"]);
      assert.deepEqual(await outcome((await submit(handle)).id), [
        "failed",
        "SESSION_REVISION_CONFLICT",
      ]);
      const stopped = driver.readSession({ id }, { subject: "editor" });
      assert.equal(stopped.session.state, "interrupted");
      assert.equal(stopped.session.revision, 1);
      const again = await submit({ id, revision: 1 });
      assert.deepEqual(await outcome(again.id), ["failed", "CLI_UNAVAILABLE"]);

      // A finished job is readable without its conversation, but not without a grant.
      driver.deleteSession({ id }, { subject: "editor" });
      current = principal(["read"]);
      const page = await service.events({ id: job.id, after: 0 }, "editor");
      assert.equal(page.events.at(-1)?.type, "run.failed");
      current = principal();
      assert.equal(
        await code(service.events({ id: job.id, after: 0 }, "editor")),
        "FORBIDDEN",
      );
    } finally {
      await service.close();
    }
  },
);

test("a conversation keeps the files of its last private folder", async () => {
  const manager = new SessionManager(
    { retentionMs: 60_000 },
    () => ({ hostId: "test-host", accountId: "test-account" }),
    () => ({ capabilities: { historyContinuation: true } }) as never,
  );
  const { session } = manager.create({
    provider: "codex",
    model: "gpt-6-luna",
    mode: "history",
  });
  const turn = (revision: number) =>
    manager.begin(
      {
        provider: "codex",
        model: "gpt-6-luna",
        input: "Make it blue.",
        session: { id: session.id, revision },
      },
      {},
    )!;
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255]);
  const folders = [await freshFolder(), await freshFolder()] as const;
  try {
    await mkdir(join(folders[0], "icons"));
    await writeFile(join(folders[0], "logo.svg"), "\ufeff<svg/>");
    await writeFile(join(folders[0], "icons/small.png"), png);
    turn(0).commit(
      [],
      "Make a logo.",
      "Done.",
      await changedFiles(folders[0], new Map()),
    );
    // A turn elsewhere, such as in a granted folder, keeps them.
    turn(1).commit([], "What is a good tagline?", "Borrow, build, bring back.");
    const lease = turn(2);
    await restoreFiles(folders[1], lease.files()!.artifacts);
    assert.equal(
      await readFile(join(folders[1], "logo.svg"), "utf8"),
      "\ufeff<svg/>",
    );
    assert.deepEqual(await readFile(join(folders[1], "icons/small.png")), png);
    // An agent that removes a file has removed it from the conversation.
    await rm(join(folders[1], "icons"), { recursive: true });
    lease.commit(
      [],
      "Drop the icon.",
      "Done.",
      await changedFiles(folders[1], new Map()),
    );
    const next = turn(3);
    assert.deepEqual(
      next.files()!.artifacts.map(({ name }) => name),
      ["logo.svg"],
    );
    next.release();
    manager.delete({ id: session.id });
  } finally {
    for (const folder of folders) await removeFolder(folder);
  }
});

test("the client reads a conversation from a job's result", async (t) => {
  const { request: input, page } = JSON.parse(
    await readFile("protocol/fixtures/job-session.json", "utf8"),
  );
  t.mock.method(globalThis, "fetch", async () => Response.json(page));
  const client = new AgenticClient({
    url: "http://127.0.0.1:1",
    token: "x".repeat(40),
  });
  const last = (await client.jobEvents(input)).events.at(-1);
  assert.equal(
    last?.type === "run.completed" && last.result.session?.revision,
    2,
  );
  page.events[0].result.session.state = "running";
  assert.equal(await code(client.jobEvents(input)), "INVALID_RESPONSE");
});
