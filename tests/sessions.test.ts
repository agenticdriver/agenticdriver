import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import { configuredDriver, validateHostConfig } from "../src/host.js";
import type { SessionStore } from "../src/session-store.js";
import type { SessionOptions } from "../src/session-types.js";
import { SessionManager } from "../src/sessions.js";
import { SqliteSessionStore } from "../src/sqlite-session-store.js";

const manager = (
  store?: SessionStore,
  options: SessionOptions = { retentionMs: 60_000 },
) =>
  new SessionManager(
    options,
    () => ({ hostId: "host", accountId: "account" }),
    () =>
      ({
        capabilities: { historyContinuation: true, nativeContinuation: true },
      }) as never,
    store,
  );
const create = (host: SessionManager, mode: "history" | "native" = "history") =>
  host.create({ provider: "codex", model: "gpt-6-luna", mode }).session.id;
const begin = (
  host: SessionManager,
  id: string,
  revision: number,
  input = "Make it blue.",
) =>
  host.begin(
    {
      provider: "codex",
      model: "gpt-6-luna",
      input,
      session: { id, revision },
    },
    {},
  )!;
const file = (name: string, content: string) => ({
  id: "4f0b2c0e-3d1a-4a55-9b7e-2f1d6c8a9e01",
  name,
  mediaType: "image/svg+xml",
  status: "draft" as const,
  content,
  sha256: "0".repeat(64),
  sourceIds: [],
});
const path = async (t: TestContext) => {
  const root = await mkdtemp(join(tmpdir(), "driver-sessions-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return join(root, "sessions.sqlite");
};

test("a conversation and its files survive a restart until deleted", async (t) => {
  const at = await path(t);
  let store = await SqliteSessionStore.open(at);
  let host = manager(store);
  const id = create(host);
  const turn = begin(host, id, 0, "Make a logo for the lighthouse cafe.");
  turn.started();
  turn.commit([], "Make a logo for the lighthouse cafe.", "Done.", {
    artifacts: [file("logo.svg", "<svg>lighthouse</svg>")],
  });
  store.close();

  store = await SqliteSessionStore.open(at);
  host = manager(store);
  const read = host.read({ id });
  assert.equal(read.session.state, "ready");
  assert.equal(read.session.revision, 1);
  assert.deepEqual(
    read.history.map(({ content }) => content),
    ["Make a logo for the lighthouse cafe.", "Done."],
  );
  const next = begin(host, id, 1);
  assert.equal(next.files()!.artifacts[0]!.content, "<svg>lighthouse</svg>");
  next.stop();
  next.release();
  host.delete({ id });
  store.close();
  // Nothing of it stays in the file or beside it.
  const folder = join(at, "..");
  for (const name of await readdir(folder))
    assert.doesNotMatch(
      (await readFile(join(folder, name))).toString("latin1"),
      /lighthouse/,
      name,
    );
  store = await SqliteSessionStore.open(at);
  assert.deepEqual(store.load(), []);
  store.close();
});

test("a killed host leaves a turn that is known to be cut off", async (t) => {
  const at = await path(t);
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "tests/session-child.ts", at],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  t.after(() => child.kill("SIGKILL"));
  const id = String((await once(child.stdout, "data"))[0]).trim();
  await assert.rejects(SqliteSessionStore.open(at), {
    code: "SESSION_STORE_BUSY",
  });
  child.kill("SIGKILL");
  await once(child, "exit");

  // Starting twice does not count the stopped turn twice.
  for (let start = 0; start < 2; start++) {
    const store = await SqliteSessionStore.open(at);
    const host = manager(store);
    const { session, history } = host.read({ id });
    assert.equal(session.state, "interrupted");
    assert.equal(session.revision, 1);
    assert.equal(history[0]!.content, "Write the brand guide.");
    assert.match(history[1]!.content, /^\[This turn was stopped/);
    assert.throws(() => begin(host, id, 0), {
      code: "SESSION_REVISION_CONFLICT",
    });
    store.close();
  }
});

test("the next turn waits for the agent of a stopped one", () => {
  const host = manager();
  const id = create(host);
  const turn = begin(host, id, 0);
  turn.started();
  turn.stop();
  assert.equal(host.read({ id }).session.state, "running");
  assert.throws(() => begin(host, id, 0), { code: "SESSION_BUSY" });
  turn.release();
  turn.release();
  const { session, history } = host.read({ id });
  assert.equal(session.state, "interrupted");
  assert.equal(session.revision, 1);
  assert.equal(history.length, 2);
  const next = begin(host, id, 1);
  assert.equal(next.messages.length, 2);
  // One that never started leaves no trace.
  next.stop();
  next.release();
  assert.deepEqual(host.read({ id }).history, history);
  assert.equal(host.read({ id }).session.revision, 1);

  // A provider's own state cannot go on after an open tool call.
  const native = create(host, "native");
  const cut = begin(host, native, 0);
  cut.started();
  cut.stop();
  cut.release();
  assert.throws(() => begin(host, native, 0), { code: "SESSION_INTERRUPTED" });

  // Deleted while it runs: stopping it does not bring it back.
  const gone = begin(host, id, 1);
  gone.started();
  host.delete({ id });
  assert.equal(gone.signal.aborted, true);
  gone.stop();
  gone.release();
  assert.throws(() => host.read({ id }), { code: "SESSION_NOT_FOUND" });
});

test("nothing starts or finishes that the store did not record", async (t) => {
  const at = await path(t);
  const real = await SqliteSessionStore.open(at);
  let broken = false;
  const store: SessionStore = {
    load: () => real.load(),
    files: (id) => real.files(id),
    delete: (id) => real.delete(id),
    close: () => real.close(),
    save(session, files) {
      if (broken) throw new Error("disk full");
      real.save(session, files);
    },
  };
  const host = manager(store);
  const id = create(host);
  const refused = begin(host, id, 0);
  broken = true;
  assert.throws(() => refused.started());
  refused.stop();
  refused.release();
  assert.equal(host.read({ id }).session.state, "ready");

  broken = false;
  const turn = begin(host, id, 0);
  turn.started();
  broken = true;
  assert.throws(() => turn.commit([], "Make it blue.", "Done."));
  turn.stop();
  turn.release();
  const stopped = host.read({ id });
  assert.equal(stopped.session.state, "interrupted");
  // The file still says that it was running, so the next start agrees.
  const after = manager(real).read({ id });
  assert.equal(after.session.state, "interrupted");
  assert.equal(after.session.revision, stopped.session.revision);
  assert.deepEqual(after.history, stopped.history);
  real.close();
});

test("retention goes on while the host is off, and kept files have a limit", async (t) => {
  const at = await path(t);
  let store = await SqliteSessionStore.open(at);
  let host = manager(store, { retentionMs: 60 });
  const id = create(host);
  store.close();
  await delay(100);
  store = await SqliteSessionStore.open(at);
  host = manager(store, { retentionMs: 60_000, maxFileBytes: 600 });
  assert.throws(() => host.read({ id }), { code: "SESSION_NOT_FOUND" });

  const keep = (content: string) => {
    const id = create(host);
    const turn = begin(host, id, 0);
    turn.started();
    turn.commit([], "Make a logo.", "Done.", {
      artifacts: [file("logo.svg", content)],
    });
    return begin(host, id, 1).files()!;
  };
  assert.equal(keep("small").artifacts.length, 1);
  assert.deepEqual(keep("x".repeat(400)), {
    artifacts: [],
    omitted: { count: 1, names: ["logo.svg"] },
  });
  store.close();
});

test("a host that should keep conversations never has them in memory only", () => {
  const config = validateHostConfig({
    version: 1,
    providers: [],
    sessions: { retentionMs: 60_000, path: "sessions.sqlite" },
  });
  assert.equal(
    configuredDriver(config, "/tmp/config.json").supportsSessions,
    false,
  );
  const { path: _path, ...sessions } = config.sessions!;
  assert.equal(
    configuredDriver({ ...config, sessions }, "/tmp/config.json")
      .supportsSessions,
    true,
  );
});
