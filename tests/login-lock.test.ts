import assert from "node:assert/strict";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { connect, createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import { LoginLock } from "../src/login-lock.js";
import { connectProxy } from "../src/sandbox.js";

// The order of covering and connecting. That the cover holds is tested in sandbox.test.ts.

async function setup(t: TestContext) {
  const profile = await mkdtemp(join(tmpdir(), "login-lock-"));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const file = join(profile, "sign-in");
  await writeFile(file, "first");
  const log: string[] = [];
  const states: string[] = [];
  let works = true;
  const lock = new LoginLock({
    profile,
    file: "sign-in",
    async cover(state) {
      await delay(20);
      if (!works) throw new Error("no cover");
      states.push(state);
      log.push(state === "off" ? "uncovered" : "covered");
    },
    failed: () => log.push("failed"),
  });
  t.after(() => lock.close());
  const service = createServer((socket) => {
    log.push("sign-in service reached");
    socket.on("error", () => {});
    socket.on("close", () => log.push("connection ended"));
  });
  await new Promise<void>((resolve) => service.listen(0, "127.0.0.1", resolve));
  t.after(() => service.close());
  const path = join(profile, "proxy.sock");
  const dial = () => connect((service.address() as AddressInfo).port);
  t.after(
    await connectProxy(path, ["model", "sign-in-host"], dial, {
      hosts: ["sign-in-host"],
      connecting: (close) => lock.connecting(close),
    }),
  );
  const open = (host: string) => {
    const socket = connect(path);
    socket.on("error", () => {});
    socket.write(`CONNECT ${host}:443 HTTP/1.1\r\n\r\n`);
    t.after(() => socket.destroy());
    return socket;
  };
  /** As a program saves a file: a new one takes its place. */
  const save = async () => {
    await writeFile(`${file}.new`, "second");
    await rename(`${file}.new`, file);
  };
  const until = async (entry: string, count = 1) => {
    for (let i = 0; i < 300; i++, await delay(20))
      if (log.filter((value) => value === entry).length >= count) return;
    assert.fail(`${entry} is missing: ${log.join(", ")}`);
  };
  return { lock, log, states, open, save, until, fail: () => (works = false) };
}

test("the sign-in service is reached only while the file is uncovered", async (t) => {
  const { lock, log, open, until } = await setup(t);
  open("sign-in-host");
  await until("sign-in service reached");
  await lock.lock();
  await until("connection ended"); // It does not outlive the uncovered file.
  open("sign-in-host");
  await delay(200);
  assert.equal(log.filter((e) => e === "sign-in service reached").length, 1);
  await lock.unlock();
  open("sign-in-host");
  await until("sign-in service reached", 2);
  await lock.lock();
  await until("connection ended", 2);
  assert.deepEqual(
    log.filter((e) => e.endsWith("covered")),
    ["covered", "uncovered", "covered"],
  );
});

test("the cover shows the file's own time unless the agent may have renewed it", async (t) => {
  const { lock, states, open, until } = await setup(t);
  await lock.lock();
  await lock.unlock();
  await lock.lock();
  await lock.unlock();
  open("sign-in-host");
  await until("sign-in service reached");
  await lock.lock();
  await lock.unlock();
  await lock.lock();
  assert.deepEqual(
    states.filter((state) => state !== "off"),
    ["on", "on", "same", "on"],
  );
});

test("a file replaced by another program is covered again", async (t) => {
  const { lock, save, until } = await setup(t);
  await lock.lock();
  await save();
  await until("covered", 2);
});

test("a file replaced while it is being uncovered stays uncovered", async (t) => {
  const { lock, log, save } = await setup(t);
  await lock.lock();
  const unlocked = lock.unlock();
  await save();
  await unlocked;
  await delay(200);
  assert.equal(log.at(-1), "uncovered");
});

test("a caller that finds the file locked waits for the cover", async (t) => {
  const { lock, log } = await setup(t);
  void lock.lock();
  await lock.lock();
  assert.deepEqual(log, ["covered"]);
});

test("other hosts stay reachable while the file is covered", async (t) => {
  const { lock, open, until } = await setup(t);
  await lock.lock();
  open("model");
  await until("sign-in service reached"); // One listener stands in for every host.
});

test("a cover that fails ends the run and closes the sign-in service", async (t) => {
  const { lock, log, open, save, until, fail } = await setup(t);
  await lock.lock();
  fail();
  await save();
  await until("failed");
  open("sign-in-host");
  await delay(200);
  assert.ok(!log.includes("sign-in service reached"));
});
