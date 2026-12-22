import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { chmod, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DriverError } from "../src/errors.js";
import type { ManagementSnapshot } from "../src/management-types.js";
import { providerDefinitions } from "../src/provider-definitions.js";
import { providerSetup, signInMethods } from "../src/provider-setup.js";
import { runProcess } from "../src/providers/cli-process.js";
import { codexDeviceMethod } from "../src/providers/codex-sign-in.js";
import {
  matchesSetupResponse,
  ProviderSetupRequestSchema,
  ProviderSetupSnapshotSchema,
  type ProviderSetupAttempt,
  type ProviderSetupInteraction,
  type SetupMethod,
} from "../src/setup-types.js";

// Seam tests for the host-owned attempt state machine. The sign-in method is a generic
// child process that prints a URL and reads one line; no provider or model is involved.
const child = `
const { createHash } = require("node:crypto");
process.stdout.write(JSON.stringify({ pid: process.pid }) + "\\n");
let buffer = "";
process.stdin.on("data", (data) => {
  buffer += data;
  const end = buffer.indexOf("\\n");
  if (end < 0) return;
  const received = createHash("sha256").update(buffer.slice(0, end)).digest("hex");
  process.stdout.write(JSON.stringify({ received }) + "\\n");
  process.exit(0);
});`;
const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const browser = (url: string): ProviderSetupInteraction => ({
  type: "browser-code",
  url,
});
const device: ProviderSetupInteraction = {
  type: "device-code",
  verificationUrl: "https://auth.openai.com/codex/device",
  userCode: "ABCD-1234",
};

function processMethod(options: {
  id?: string;
  interaction?: SetupMethod["interaction"];
  emit?: ProviderSetupInteraction;
  expected?: string;
  lifetimeMs?: number;
}) {
  const pids: number[] = [];
  const emit = options.emit ?? browser("https://sign-in.example.org/oauth");
  const method: SetupMethod = {
    id: options.id ?? "process-browser",
    kind: "codex",
    interaction: options.interaction ?? "browser-code",
    browserOrigins: ["https://sign-in.example.org"],
    ...(options.lifetimeMs ? { lifetimeMs: options.lifetimeMs } : {}),
    async signIn(context) {
      let verified = false;
      let write: (data: string) => void = () => {};
      await runProcess(process.execPath, ["-e", child], {
        env: { PATH: process.env.PATH },
        cwd: context.accountDirectory,
        signal: context.signal,
        retainOutput: false,
        onStart(writer) {
          write = writer;
        },
        onLine(line) {
          const message = JSON.parse(line) as {
            pid?: number;
            received?: string;
          };
          if (message.pid) {
            pids.push(message.pid);
            context.interaction(emit);
            if (emit.type === "browser-code")
              context.code().then(
                (code) => write(code + "\n"),
                () => {},
              );
          } else if (message.received) {
            if (message.received !== options.expected)
              throw new DriverError("SETUP_SIGN_IN_FAILED", "Wrong code.");
            context.verifying();
            verified = true;
          }
        },
      });
      if (!verified) throw new DriverError("SETUP_PROTOCOL_ERROR", "No code.");
      return { email: null, plan: "plus" };
    },
  };
  return { method, pids };
}

async function host(methods: SetupMethod[]) {
  const directory = await mkdtemp(join(tmpdir(), "driver-setup-"));
  await chmod(directory, 0o700);
  let revision = "a".repeat(64);
  const configured: unknown[] = [];
  const snapshot = (): ManagementSnapshot => ({
    version: 1,
    revision,
    providers: [],
    supportedKinds: ["codex"],
  });
  const setup = await providerSetup({
    directory,
    snapshot,
    async configure(input) {
      configured.push(input);
      return snapshot();
    },
    methods,
  });
  const accounts = join(directory, "provider-accounts");
  return {
    directory,
    accounts,
    setup,
    configured,
    revise() {
      revision = "b".repeat(64);
    },
    start(method: string, caller = "owner", id = "codex-work") {
      return setup.request(
        {
          action: "start",
          revision: "a".repeat(64),
          method,
          provider: { kind: "codex", id, accountId: `${id}-account` },
        },
        caller,
      );
    },
    async until(
      id: string,
      done: (attempt: ProviderSetupAttempt) => boolean,
    ): Promise<ProviderSetupAttempt> {
      for (let i = 0; i < 250; i++) {
        const attempt = (await setup.request({ action: "status", id }, "owner"))
          .attempts[0]!;
        if (done(attempt)) return attempt;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error("The attempt did not reach the expected phase.");
    },
    async close() {
      await setup.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
const rejectsWith = (operation: Promise<unknown>, code: string) =>
  assert.rejects(operation, (error: unknown) => {
    assert.ok(error instanceof DriverError);
    assert.equal(error.code, code);
    return true;
  });
const gone = (pid: number) => {
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
};

test("advertised sign-in methods are exactly the registered method handlers", async () => {
  const advertised = providerDefinitions({ ownedSignIn: true }).flatMap((d) =>
    d.methods
      .filter((m) => ["device-code", "browser-code"].includes(m.interaction))
      .map((m) => ({ id: m.id, kind: d.kind, interaction: m.interaction })),
  );
  assert.deepEqual(
    advertised,
    signInMethods.map(({ id, kind, interaction }) => ({
      id,
      kind,
      interaction,
    })),
  );
  assert.deepEqual(
    [...new Set(advertised.map((m) => m.kind))],
    ["codex", "claude-code"],
  );
  assert.equal(
    providerDefinitions().some((d) =>
      d.methods.some((m) =>
        ["device-code", "browser-code"].includes(m.interaction),
      ),
    ),
    false,
  );
  const h = await host([codexDeviceMethod]);
  try {
    await rejectsWith(h.start("process-browser"), "SETUP_METHOD_UNSUPPORTED");
    assert.deepEqual(await readdir(h.accounts), []);
  } finally {
    await h.close();
  }
});

test("browser-code submit is bound to the caller, delivered once and then accepted", async () => {
  const code = "one-time#Code_8842";
  const { method } = processMethod({ expected: sha256(code) });
  const h = await host([method]);
  try {
    const started = await h.start(method.id);
    assert.equal(started.version, 2);
    const id = started.attempts[0]!.id;
    const waiting = await h.until(id, (a) => a.phase === "waiting");
    assert.deepEqual(
      waiting.interaction,
      browser("https://sign-in.example.org/oauth"),
    );
    assert.equal(waiting.method, "process-browser");
    for (const action of ["status", "cancel"] as const)
      await rejectsWith(
        h.setup.request({ action, id }, "another-admin"),
        "SETUP_NOT_FOUND",
      );
    await rejectsWith(
      h.setup.request({ action: "submit", id, code }, "another-admin"),
      "SETUP_NOT_FOUND",
    );
    assert.deepEqual(
      (await h.setup.request({ action: "list" }, "another-admin")).attempts,
      [],
    );
    const submitted = await h.setup.request(
      { action: "submit", id, code },
      "owner",
    );
    assert.equal(submitted.attempts[0]!.phase, "verifying");
    assert.equal(submitted.attempts[0]!.interaction, undefined);
    await rejectsWith(
      h.setup.request({ action: "submit", id, code }, "owner"),
      "SETUP_NOT_AWAITING_CODE",
    );
    const ready = await h.until(id, (a) => a.phase === "ready");
    assert.deepEqual(ready.account, { email: null, plan: "plus" });
    const accepted = await h.setup.request({ action: "accept", id }, "owner");
    assert.equal(accepted.attempts[0]!.phase, "succeeded");
    assert.equal(h.configured.length, 1);
    const [profile] = await readdir(h.accounts);
    assert.match(profile!, /^codex-/);
    assert.deepEqual(
      (h.configured[0] as { provider: { accountDirectory: string } }).provider
        .accountDirectory,
      join(h.accounts, profile!),
    );
  } finally {
    await h.close();
  }
});

test("a submitted code never appears in snapshots, errors, console output or host files", async () => {
  const code = "SENTINEL-c0de-7f3a91-never-echo";
  const { method } = processMethod({ expected: sha256(code) });
  const h = await host([method]);
  const seen: string[] = [];
  const consoleMethods = ["log", "info", "warn", "error", "debug"] as const;
  const originals = consoleMethods.map((name) => console[name]);
  const stdout = process.stdout.write.bind(process.stdout);
  const stderr = process.stderr.write.bind(process.stderr);
  for (const name of consoleMethods)
    console[name] = (...values: unknown[]) => {
      seen.push(values.map(String).join(" "));
    };
  process.stdout.write = ((chunk: unknown, ...rest: never[]) => {
    seen.push(String(chunk));
    return stdout(chunk as string, ...rest);
  }) as typeof process.stdout.write;
  process.stderr.write = ((chunk: unknown, ...rest: never[]) => {
    seen.push(String(chunk));
    return stderr(chunk as string, ...rest);
  }) as typeof process.stderr.write;
  const capture = (error: unknown) => {
    seen.push(JSON.stringify(error), String(error));
    if (error instanceof Error) seen.push(error.message, error.stack ?? "");
  };
  try {
    const id = (await h.start(method.id)).attempts[0]!.id;
    await h.until(id, (a) => a.phase === "waiting");
    await h.setup
      .request({ action: "submit", id, code: `${code} with space` }, "owner")
      .catch(capture);
    await h.setup
      .request({ action: "submit", id, code }, "another-admin")
      .catch(capture);
    seen.push(
      JSON.stringify(
        await h.setup.request({ action: "submit", id, code }, "owner"),
      ),
    );
    await h.setup
      .request({ action: "submit", id, code }, "owner")
      .catch(capture);
    await h.until(id, (a) => a.phase === "ready");
    seen.push(
      JSON.stringify(await h.setup.request({ action: "list" }, "owner")),
      JSON.stringify(await h.setup.request({ action: "status", id }, "owner")),
      JSON.stringify(await h.setup.request({ action: "accept", id }, "owner")),
      JSON.stringify(h.configured),
    );
    const files = async (path: string): Promise<string[]> =>
      (
        await Promise.all(
          (await readdir(path, { withFileTypes: true })).map((entry) =>
            entry.isDirectory()
              ? files(join(path, entry.name))
              : readFile(join(path, entry.name), "utf8").then((t) => [t]),
          ),
        )
      ).flat();
    seen.push(...(await files(h.directory)));
  } finally {
    consoleMethods.forEach((name, i) => (console[name] = originals[i]!));
    process.stdout.write = stdout as typeof process.stdout.write;
    process.stderr.write = stderr as typeof process.stderr.write;
    await h.close();
  }
  assert.ok(seen.length >= 8);
  for (const text of seen) assert.equal(text.includes(code), false, text);
});

test("a stale configuration revision fails the attempt and removes its profile", async () => {
  const { method, pids } = processMethod({});
  const h = await host([method]);
  try {
    const id = (await h.start(method.id)).attempts[0]!.id;
    await h.until(id, (a) => a.phase === "waiting");
    h.revise();
    const failed = (await h.setup.request({ action: "status", id }, "owner"))
      .attempts[0]!;
    assert.equal(failed.phase, "failed");
    assert.equal(failed.error?.code, "CONFIG_CONFLICT");
    assert.equal(failed.interaction, undefined);
    assert.deepEqual(await readdir(h.accounts), []);
    assert.ok(gone(pids[0]!));
    await rejectsWith(
      h.setup.request({ action: "submit", id, code: "late-code" }, "owner"),
      "SETUP_FINISHED",
    );
    await rejectsWith(h.start(method.id, "owner", "other"), "CONFIG_CONFLICT");
  } finally {
    await h.close();
  }
});

test("expiry ends the attempt, stops the method and rejects a late submit", async () => {
  const { method, pids } = processMethod({ lifetimeMs: 300 });
  const h = await host([method]);
  try {
    const started = (await h.start(method.id)).attempts[0]!;
    assert.equal(
      Date.parse(started.expiresAt) - Date.parse(started.createdAt),
      300,
    );
    const expired = await h.until(started.id, (a) => a.phase === "expired");
    assert.equal(expired.error?.code, "SETUP_EXPIRED");
    assert.deepEqual(await readdir(h.accounts), []);
    assert.ok(gone(pids[0]!));
    await rejectsWith(
      h.setup.request(
        { action: "submit", id: started.id, code: "late-code" },
        "owner",
      ),
      "SETUP_FINISHED",
    );
  } finally {
    await h.close();
  }
});

test("a method lifetime cannot exceed fifteen minutes", async () => {
  const { method } = processMethod({ lifetimeMs: 60 * 60_000 });
  const h = await host([method]);
  try {
    const started = (await h.start(method.id)).attempts[0]!;
    assert.equal(
      Date.parse(started.expiresAt) - Date.parse(started.createdAt),
      15 * 60_000,
    );
  } finally {
    await h.close();
  }
});

test("cancellation stops the method process and removes the private directory", async () => {
  const { method, pids } = processMethod({});
  const h = await host([method]);
  try {
    const id = (await h.start(method.id)).attempts[0]!.id;
    await h.until(id, (a) => a.phase === "waiting");
    assert.equal((await readdir(h.accounts)).length, 1);
    const cancelled = await h.setup.request({ action: "cancel", id }, "owner");
    assert.equal(cancelled.attempts[0]!.phase, "cancelled");
    assert.deepEqual(await readdir(h.accounts), []);
    assert.ok(gone(pids[0]!));
    await rejectsWith(
      h.setup.request({ action: "cancel", id }, "owner"),
      "SETUP_FINISHED",
    );
  } finally {
    await h.close();
  }
});

test("browser-code URLs outside the method's allowlist are never published", async () => {
  for (const url of [
    "https://attacker.example.net/oauth",
    "https://sign-in.example.org.attacker.example.net/",
    "http://sign-in.example.org/oauth",
    "https://user:pass@sign-in.example.org/oauth",
    "javascript:alert(1)",
  ]) {
    const { method, pids } = processMethod({ emit: browser(url) });
    const h = await host([method]);
    try {
      const id = (await h.start(method.id)).attempts[0]!.id;
      const failed = await h.until(id, (a) => a.phase === "failed");
      assert.equal(failed.error?.code, "SETUP_PROTOCOL_ERROR", url);
      assert.equal(failed.interaction, undefined);
      assert.deepEqual(await readdir(h.accounts), []);
      assert.ok(gone(pids[0]!));
    } finally {
      await h.close();
    }
  }
});

test("a method can only show its own interaction type, and device-code rejects submit", async () => {
  const mismatched = processMethod({ interaction: "device-code" });
  const devices = processMethod({
    id: "process-device",
    interaction: "device-code",
    emit: device,
  });
  const h = await host([mismatched.method, devices.method]);
  try {
    const bad = (await h.start(mismatched.method.id)).attempts[0]!.id;
    assert.equal(
      (await h.until(bad, (a) => a.phase === "failed")).error?.code,
      "SETUP_PROTOCOL_ERROR",
    );
    const id = (await h.start(devices.method.id, "owner", "device"))
      .attempts[0]!.id;
    assert.deepEqual(
      (await h.until(id, (a) => a.phase === "waiting")).interaction,
      device,
    );
    await rejectsWith(
      h.setup.request({ action: "submit", id, code: "ABCD-1234" }, "owner"),
      "SETUP_NOT_AWAITING_CODE",
    );
    assert.equal(
      (await h.setup.request({ action: "status", id }, "owner")).attempts[0]!
        .phase,
      "waiting",
    );
  } finally {
    await h.close();
  }
});

test("the version 2 wire rejects version 1 snapshots and codes in interactions", () => {
  const attempt = {
    id: "8f5e3c2a-1b4d-4e6f-9a7b-0c1d2e3f4a5b",
    providerId: "codex-work",
    accountId: "codex-work-account",
    name: "codex-work",
    revision: "a".repeat(64),
    method: "process-browser",
    phase: "waiting",
    createdAt: "2026-12-21T10:00:00.000Z",
    updatedAt: "2026-12-21T10:00:00.000Z",
    expiresAt: "2026-12-21T10:15:00.000Z",
    interaction: browser("https://sign-in.example.org/oauth"),
  };
  assert.ok(
    ProviderSetupSnapshotSchema.safeParse({ version: 2, attempts: [attempt] })
      .success,
  );
  assert.equal(
    ProviderSetupSnapshotSchema.safeParse({ version: 1, attempts: [attempt] })
      .success,
    false,
  );
  const parsed = ProviderSetupSnapshotSchema.parse({
    version: 2,
    attempts: [
      { ...attempt, interaction: { ...attempt.interaction, code: "leak" } },
    ],
  });
  assert.equal(JSON.stringify(parsed).includes("leak"), false);
});

test("TypeScript client conformance: submit and the interaction union", async () => {
  const fixture = JSON.parse(
    await readFile(
      new URL("../protocol/fixtures/provider-setup.json", import.meta.url),
      "utf8",
    ),
  );
  for (const request of fixture.validRequests)
    assert.ok(ProviderSetupRequestSchema.safeParse(request).success, request);
  for (const request of fixture.invalidRequests)
    assert.equal(
      ProviderSetupRequestSchema.safeParse(request).success,
      false,
      JSON.stringify(request),
    );
  const snapshot = ProviderSetupSnapshotSchema.parse(fixture.snapshot);
  assert.deepEqual(snapshot, fixture.snapshot);
  assert.ok(matchesSetupResponse(snapshot, { action: "list" }));
  const [first] = fixture.snapshot.attempts;
  const one = { version: 2, attempts: [first] };
  for (const invalid of [
    { ...one, version: 1 },
    { ...one, attempts: [{ ...first, method: "Codex_Device" }] },
    ...fixture.invalidInteractions.map((interaction: unknown) => ({
      ...one,
      attempts: [{ ...first, interaction }],
    })),
  ])
    assert.equal(
      ProviderSetupSnapshotSchema.safeParse(invalid).success,
      false,
      JSON.stringify(invalid),
    );
  assert.ok(
    matchesSetupResponse(ProviderSetupSnapshotSchema.parse(one), {
      action: "submit",
      id: first.id,
      code: "one-time#Code_8842",
    }),
  );
});
