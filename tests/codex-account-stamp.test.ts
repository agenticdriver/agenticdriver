import assert from "node:assert/strict";
import test from "node:test";
import { chmod, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderDiscovery } from "../src/discovery.js";
import { codexAppServer } from "../src/providers/codex-app-server.js";

// The executable does not exist, so discovery never starts Codex or contacts a provider.
const adapter = (accountDirectory: string) =>
  codexAppServer({
    id: "codex-stamp",
    accountDirectory,
    binary: join(accountDirectory, "missing-codex"),
  });

test("the Codex account stamp follows auth.json existence and mtime without reading it", async () => {
  const directory = await mkdtemp(join(tmpdir(), "driver-codex-home-"));
  try {
    const codex = adapter(directory);
    const auth = join(directory, "auth.json");
    assert.equal(await codex.accountStamp!(), "absent");
    // Unreadable contents: a stamp that opened the file would fail here.
    await writeFile(auth, "not credentials", { mode: 0o000 });
    await chmod(auth, 0o000);
    await utimes(auth, 1_800_000_000, 1_800_000_000);
    const signedIn = await codex.accountStamp!();
    assert.match(signedIn, /^present:/);
    assert.equal(await codex.accountStamp!(), signedIn);
    await utimes(auth, 1_800_000_100, 1_800_000_100);
    const refreshed = await codex.accountStamp!();
    assert.notEqual(refreshed, signedIn);
    await rm(auth);
    assert.equal(await codex.accountStamp!(), "absent");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("an external Codex login or logout discards cached discovery before its lifetime", async () => {
  const directory = await mkdtemp(join(tmpdir(), "driver-codex-home-"));
  try {
    const codex = adapter(directory);
    const discovery = new ProviderDiscovery({
      cacheTtlMs: 60_000,
      minRefreshMs: 0,
    });
    const checked = async () =>
      (await discovery.get(codex, false)).health!.checkedAt;
    const first = await checked();
    assert.equal(
      (await discovery.get(codex, false)).health!.code,
      "CLI_UNAVAILABLE",
    );
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(await checked(), first);
    const auth = join(directory, "auth.json");
    await writeFile(auth, "", { mode: 0o000 });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const afterLogin = await checked();
    assert.notEqual(afterLogin, first);
    assert.equal(await checked(), afterLogin);
    await rm(auth);
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.notEqual(await checked(), afterLogin);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
