import assert from "node:assert/strict";
import test from "node:test";
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { managedHost } from "../src/management.js";
import { configuredServer } from "../src/host.js";
import { serve } from "../src/server.js";
import { AgenticClient } from "../src/client.js";
import {
  ProviderRuntimeRequestSchema,
  ProviderRuntimeSnapshotSchema,
  matchesRuntimeResponse,
  type ProviderRuntimeRequest,
} from "../src/runtime-types.js";
import { providerRuntimes } from "../src/provider-runtimes.js";

test("runtime requests reject caller-selected downloads, paths and versions", () => {
  const accepts = (value: unknown) =>
    ProviderRuntimeRequestSchema.safeParse(value).success;
  for (const action of ["status", "check", "install", "update", "rollback"])
    for (const kind of ["codex", "claude-code", "antigravity"]) {
      assert.ok(accepts({ action, kind }));
      for (const extra of [
        { url: "https://example.com/archive" },
        { binary: "/tmp/file" },
        { version: "latest" },
        { directory: "/tmp" },
        { accountDirectory: "/tmp" },
        { token: "secret" },
      ])
        assert.equal(accepts({ action, kind, ...extra }), false);
    }
  assert.equal(accepts({ action: "install", kind: "gemini-cli" }), false);
  assert.equal(accepts({ action: "configure", kind: "codex" }), false);
  assert.equal(accepts({ action: "cancel", kind: "codex" }), false);
});

test("runtime response contracts reject impossible progress and mismatched requests", () => {
  const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const attempt = {
    id,
    phase: "downloading",
    version: "0.179.0",
    downloadBytes: 10,
    totalBytes: 100,
    canCancel: true,
    updatedAt: "2026-12-22T00:00:00.000Z",
  };
  const matches = (
    change: object = {},
    request: ProviderRuntimeRequest = { action: "status", kind: "codex" },
  ) =>
    matchesRuntimeResponse(
      {
        version: 2,
        runtimes: [
          {
            kind: "codex",
            platform: "linux-x64",
            automaticUpdates: true,
            attempt,
            ...change,
          },
        ],
      },
      request,
    );
  assert.ok(matches());
  assert.ok(matches({}, { action: "cancel", kind: "codex", id }));
  for (const change of [
    { kind: "claude-code" },
    { active: { version: "0.179.0" } },
    { active: { version: "latest", binary: "/x" } },
    { previous: "" },
    { attempt: { ...attempt, downloadBytes: 101 } },
    { attempt: { ...attempt, totalBytes: undefined } },
    { attempt: { ...attempt, phase: "installed" } },
    { attempt: { ...attempt, phase: "failed", canCancel: false } },
  ])
    assert.equal(matches(change), false, JSON.stringify(change));
  assert.equal(
    matches(
      {},
      { action: "configure", kind: "codex", automaticUpdates: false },
    ),
    false,
  );
  assert.equal(
    matches(
      {},
      {
        action: "cancel",
        kind: "codex",
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      },
    ),
    false,
  );
});

test(
  "actual empty host advertises runtime management only to administrators; status downloads nothing",
  { skip: process.platform !== "linux" || process.arch !== "x64" },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "driver-runtime-empty-"));
    let server: Awaited<ReturnType<typeof serve>> | undefined;
    try {
      const path = join(directory, "config.json"),
        operator = randomBytes(32).toString("hex"),
        reader = randomBytes(32).toString("hex");
      await writeFile(join(directory, "operator.token"), operator, {
        mode: 0o600,
      });
      await writeFile(join(directory, "reader.token"), reader, { mode: 0o600 });
      await writeFile(
        path,
        JSON.stringify({
          version: 1,
          listen: { port: 0 },
          providers: [],
          tokens: [
            {
              id: "operator",
              subject: "runtime-operator",
              providers: [],
              manageProviders: true,
              tokenRef: { file: join(directory, "operator.token") },
            },
            {
              id: "reader",
              subject: "runtime-reader",
              providers: [],
              tokenRef: { file: join(directory, "reader.token") },
            },
          ],
        }),
        { mode: 0o600 },
      );
      const host = await managedHost(path);
      server = await serve(host.driver, {
        ...(await configuredServer(host.config(), path)),
        management: host.management,
        connections: host.connections,
      });
      const admin = new AgenticClient({ url: server.url, token: operator }),
        app = new AgenticClient({ url: server.url, token: reader });
      assert.ok(
        (await admin.protocol()).features.includes("provider-runtimes"),
      );
      assert.equal(
        (await app.protocol()).features.includes("provider-runtimes"),
        false,
      );
      const result = await admin.providerRuntime({
        action: "status",
        kind: "codex",
      });
      assert.equal(result.runtimes[0]!.active, undefined);
      assert.equal(result.runtimes[0]!.attempt, undefined);
      assert.equal(result.runtimes[0]!.automaticUpdates, true);
      assert.deepEqual(await readdir(join(directory, "provider-runtimes")), []);
      assert.deepEqual((await admin.management()).providers, []);
      await assert.rejects(
        app.providerRuntime({ action: "install", kind: "codex" }),
        { code: "FORBIDDEN" },
      );
      assert.deepEqual(await readdir(join(directory, "provider-runtimes")), []);
    } finally {
      await server?.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
);

test(
  "runtime initialization rejects a symlink store without touching its destination",
  { skip: process.platform !== "linux" || process.arch !== "x64" },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "driver-runtime-unsafe-")),
      destination = await mkdtemp(
        join(tmpdir(), "driver-runtime-destination-"),
      );
    try {
      await symlink(destination, join(directory, "provider-runtimes"));
      await assert.rejects(providerRuntimes({ directory }), {
        code: "RUNTIME_STORE_UNSAFE",
      });
      assert.deepEqual(await readdir(destination), []);
    } finally {
      await rm(directory, { recursive: true, force: true });
      await rm(destination, { recursive: true, force: true });
    }
  },
);

test("TypeScript client conformance: runtime requests and snapshots", async () => {
  const fixture = JSON.parse(
    await readFile(
      new URL("../protocol/fixtures/provider-runtimes.json", import.meta.url),
      "utf8",
    ),
  );
  const accepts = (value: unknown) =>
    ProviderRuntimeRequestSchema.safeParse(value).success;
  for (const value of fixture.validRequests)
    assert.ok(accepts(value), JSON.stringify(value));
  for (const value of fixture.invalidRequests)
    assert.equal(accepts(value), false, JSON.stringify(value));
  const status = { action: "status", kind: "codex" } as const;
  const one = (runtime: unknown) => ({ version: 2, runtimes: [runtime] });
  const { snapshot } = fixture;
  assert.deepEqual(ProviderRuntimeSnapshotSchema.parse(snapshot), snapshot);
  for (const value of [snapshot, ...fixture.validRuntimes.map(one)])
    assert.ok(matchesRuntimeResponse(value, status), JSON.stringify(value));
  for (const value of [
    { ...snapshot, version: 1 },
    ...fixture.invalidRuntimes.map(one),
  ])
    assert.equal(
      matchesRuntimeResponse(value, status),
      false,
      JSON.stringify(value),
    );
});
