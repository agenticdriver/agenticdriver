import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, chmod, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { unixRetrievalAuthorizer } from "../src/retrieval-bridge.js";
import { homedir } from "node:os";
import { join } from "node:path";

test(
  "real Unix authorization validates exact selection, does not cache and refuses unsafe sockets",
  { skip: process.platform === "win32" },
  async () => {
    const root = await mkdtemp(join(homedir(), ".retrieval-bridge-"));
    const socketPath = join(root, "authorize.sock");
    let calls = 0;
    let extra = false;
    const server = createServer(async (req, res) => {
      let body = "";
      for await (const part of req) body += part;
      const value = JSON.parse(body);
      calls++;
      assert.equal(value.hostBindingId, "binding-1");
      assert.equal(value.subject, "litagent-local");
      assert.equal(value.operation, "retire");
      res.end(
        JSON.stringify({
          namespace: "project-1",
          sources: {
            "immutable-1": "revision-1",
            ...(extra ? { other: "revision-1" } : {}),
          },
        }),
      );
    });
    await new Promise<void>((r) => server.listen(socketPath, r));
    await chmod(socketPath, 0o600);
    const authorize = unixRetrievalAuthorizer({
      socketPath,
      hostBindingId: "binding-1",
    });
    const request = {
      corpus: "library",
      operation: "retire" as const,
      sourceIds: ["immutable-1"],
    };
    const context = {
      runId: "bridge-check",
      subject: "litagent-local",
      signal: new AbortController().signal,
      reportProgress() {},
    };
    try {
      for (let i = 0; i < 2; i++)
        assert.deepEqual(await authorize(request, context), {
          namespace: "project-1",
          sources: { "immutable-1": "revision-1" },
        });
      assert.equal(calls, 2);
      assert.equal(
        await authorize(request, { ...context, subject: "x".repeat(257) }),
        null,
      );
      extra = true;
      assert.equal(await authorize(request, context), null);
      assert.equal(
        await authorize({ ...request, sourceIds: [] }, context),
        null,
      );
      await chmod(socketPath, 0o666);
      assert.equal(await authorize(request, context), null);
      assert.equal(calls, 3);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      await rm(root, { recursive: true, force: true });
    }
  },
);

test(
  "Unix IPC abort closes an actual pending request and fails closed on timeout",
  { skip: process.platform === "win32" },
  async () => {
    const root = await mkdtemp(join(homedir(), ".retrieval-bridge-"));
    const socketPath = join(root, "authorize.sock");
    let arrived!: () => void;
    const arrival = new Promise<void>((r) => (arrived = r));
    const server = createServer((_req, _res) => arrived());
    await new Promise<void>((r) => server.listen(socketPath, r));
    await chmod(socketPath, 0o600);
    const controller = new AbortController();
    const authorize = unixRetrievalAuthorizer({
      socketPath,
      hostBindingId: "binding-1",
      timeoutMs: 100,
    });
    const req = {
      corpus: "library",
      operation: "search" as const,
      sourceIds: ["source-1"],
    };
    const ctx = {
      runId: "bridge-abort",
      subject: "litagent-local",
      signal: controller.signal,
      reportProgress() {},
    };
    try {
      const pending = Promise.resolve(authorize(req, ctx));
      await arrival;
      controller.abort();
      await assert.rejects(Promise.resolve(pending));
      assert.equal(
        await authorize(req, { ...ctx, signal: new AbortController().signal }),
        null,
      );
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      await rm(root, { recursive: true, force: true });
    }
  },
);
