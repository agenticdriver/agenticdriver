import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgenticDriver } from "../src/driver.js";
import { DriverError } from "../src/errors.js";
import { MemoryOperationStore } from "../src/operations.js";
import { providerPanel } from "../src/panel.js";
import {
  claudeCliFailure,
  claudeLimitReset,
} from "../src/providers/claude-cli-errors.js";
import {
  codexCliFailure,
  codexLimitReset,
} from "../src/providers/codex-cli-errors.js";
import { acpEntry } from "../src/providers/acp-registry.js";
import { requireProfileAccount } from "../src/providers/acp-sign-in.js";
import { AcpRegistryEntrySchema } from "../src/providers/acp-registry.js";
import { JobService } from "../src/jobs.js";
import { SqliteJobStore } from "../src/sqlite-job-store.js";
import { serve } from "../src/server.js";
import { AgenticClient } from "../src/client.js";
import { anthropic, openai, openaiCompatible } from "../src/providers/index.js";
import { ErrorInfoSchema, type RunEvent } from "../src/types.js";

const resetsAt = "2026-12-22T15:00:00.000Z";
const model = "explicit-model";
/**
 * The real API adapters. Their credential broker reports the limit before any request, so
 * nothing reaches a provider and no model output exists.
 */
function connection(
  id: string,
  options: {
    models?: string[];
    code?: string;
    adapter?: typeof anthropic;
  } = {},
) {
  const calls: string[] = [];
  const adapter = (options.adapter ?? anthropic)({
    id,
    name: id,
    models: options.models,
    apiKey() {
      calls.push(id);
      throw options.code
        ? new DriverError(options.code, "Failed.")
        : new DriverError(
            "RATE_LIMITED",
            "Allowance exhausted.",
            true,
            undefined,
            { resetsAt },
          );
    },
  });
  return { id, calls, adapter };
}
const request = {
  provider: "work",
  model,
  input: "Summarise the thread about the venue change for the team offsite.",
};
async function failure(events: AsyncIterable<RunEvent>) {
  for await (const event of events)
    if (event.type === "run.failed") return event.error;
  throw new Error("The run did not fail.");
}
function several() {
  const connections = [
    connection("work"),
    connection("home"),
    connection("same-account"),
    connection("ungranted"),
    connection("other-vendor", { adapter: openai }),
    connection("disabled", { models: [] }),
    connection("listed-model", { models: [model] }),
  ];
  const driver = new AgenticDriver({
    providers: connections.map((c) => c.adapter),
    operations: new MemoryOperationStore(),
    usage: {
      hostId: "host",
      accounts: { work: "account-1", "same-account": "account-1", home: "2" },
    },
  });
  return { connections, driver };
}
const granted = [
  "work",
  "home",
  "same-account",
  "other-vendor",
  "disabled",
  "listed-model",
];

test("a limit names only the caller's other granted accounts and runs none of them", async () => {
  const { connections, driver } = several();
  const error = await failure(driver.stream(request, { providers: granted }));
  assert.deepEqual(error, {
    code: "RATE_LIMITED",
    message: "Allowance exhausted.",
    retryable: true,
    resetsAt,
    alternatives: ["home", "listed-model"],
  });
  assert.deepEqual(
    connections.flatMap((c) => c.calls),
    ["work"],
  );
  await assert.rejects(driver.run(request), (thrown: unknown) => {
    assert.ok(thrown instanceof DriverError);
    assert.deepEqual(thrown.toJSON().alternatives, [
      "home",
      "ungranted",
      "listed-model",
    ]);
    return true;
  });
});

test("a replayed limit follows the caller's current grants", async () => {
  const { connections, driver } = several();
  const keyed = { ...request, idempotencyKey: "offsite-summary-1" };
  const first = await failure(driver.stream(keyed, { providers: granted }));
  assert.deepEqual(first.alternatives, ["home", "listed-model"]);
  const replayed = await failure(
    driver.stream(keyed, { providers: ["work", "listed-model"] }),
  );
  assert.deepEqual(replayed.alternatives, ["listed-model"]);
  assert.equal(connections[0]!.calls.length, 1);
});

test("a detached job's limit follows the reader's current grants", async () => {
  const { connections, driver } = several();
  const directory = await mkdtemp(join(tmpdir(), "driver-switching-jobs-"));
  let providers = granted;
  const jobs = await JobService.open(driver, {
    store: await SqliteJobStore.open(join(directory, "jobs.sqlite"), {
      retentionMs: 60_000,
      maxJobs: 10,
      maxJobsPerSubject: 10,
    }),
    resolvePrincipal: () => ({
      subject: "owner",
      providers,
      jobs: ["submit", "read", "cancel"],
    }),
  });
  try {
    const { id } = await jobs.submit(
      { key: "offsite-summary", request },
      "owner",
    );
    for (let i = 0; i < 250; i++) {
      if ((await jobs.read({ id }, "owner")).state === "failed") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const alternatives = async () => {
      const last = (await jobs.events({ id, after: 0 }, "owner")).events.at(-1);
      assert.equal(last?.type, "run.failed");
      return last.type === "run.failed" ? last.error.alternatives : undefined;
    };
    assert.deepEqual(await alternatives(), ["home", "listed-model"]);
    providers = ["work", "listed-model"];
    assert.deepEqual(await alternatives(), ["listed-model"]);
    assert.deepEqual(
      connections.flatMap((c) => c.calls),
      ["work"],
    );
  } finally {
    await jobs.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("other failures and unnamed gateways suggest nothing", async () => {
  const gateway = (id: string) =>
    connection(id, {
      adapter: (options) =>
        openaiCompatible({ ...options, baseUrl: "https://gateway.invalid" }),
    });
  for (const [connections, expected] of [
    [[gateway("work"), gateway("home")], []],
    [[connection("work")], []],
    [
      [connection("work", { code: "CLI_FAILED" }), connection("home")],
      undefined,
    ],
  ] as const) {
    const driver = new AgenticDriver({
      providers: connections.map((c) => c.adapter),
    });
    assert.deepEqual(
      (await failure(driver.stream(request))).alternatives,
      expected,
    );
  }
});

test("a remote caller sees its own grants, and a person's switch is a new run", async () => {
  const { connections, driver } = several();
  const token = "switching-test-token-0123456789abcdef";
  const server = await serve(driver, {
    port: 0,
    tokens: [{ token, subject: "owner", providers: ["work", "home"] }],
  });
  try {
    const client = new AgenticClient({ url: server.url, token });
    const thrown = await client.run(request).catch((error: unknown) => error);
    assert.ok(thrown instanceof DriverError);
    assert.deepEqual(thrown.limit, { resetsAt, alternatives: ["home"] });
    assert.equal(connections[1]!.calls.length, 0);
    await client.run({ ...request, provider: "home" }).catch(() => {});
    assert.equal(connections[1]!.calls.length, 1);
  } finally {
    await server.close();
  }
});

test("reset times come only from the vendors' structured limit reports", () => {
  const seconds = Date.parse(resetsAt) / 1000;
  const rejected = {
    type: "rate_limit_event",
    rate_limit_info: { status: "rejected", resetsAt: seconds },
  };
  assert.equal(claudeLimitReset(rejected), resetsAt);
  assert.equal(
    claudeLimitReset({
      ...rejected,
      rate_limit_info: { status: "allowed_warning", resetsAt: seconds },
    }),
    undefined,
  );
  const said = { type: "assistant", error: "rate_limit" };
  assert.deepEqual(claudeCliFailure(said, resetsAt)?.limit, { resetsAt });
  assert.equal(claudeCliFailure(said)?.limit, undefined);

  const window = (usedPercent: number, resetsAt: number | null = seconds) => ({
    usedPercent,
    windowDurationMins: 300,
    resetsAt,
  });
  const reset = (primary: unknown, secondary: unknown = null) =>
    codexLimitReset({ rateLimits: { primary, secondary } });
  assert.equal(reset(window(100), window(40, seconds + 9)), resetsAt);
  assert.equal(reset(window(100, seconds - 60), window(100)), resetsAt);
  assert.equal(reset(window(100), window(100, null)), undefined);
  assert.equal(reset(window(99)), undefined);
  assert.equal(codexLimitReset({}), undefined);
  const turnError = {
    message: "You’ve hit your usage limit. Try again later.",
    codexErrorInfo: "usageLimitExceeded",
  };
  const limited = codexCliFailure(turnError, resetsAt);
  assert.equal(limited?.code, "RATE_LIMITED");
  assert.deepEqual(limited?.limit, { resetsAt });
  assert.equal(limited?.message.includes("15:00"), false);
  assert.equal(
    codexCliFailure({ ...turnError, codexErrorInfo: "other" }),
    undefined,
  );
});

test("TypeScript client conformance: limit details", async () => {
  const fixture = JSON.parse(
    await readFile(
      new URL("../protocol/fixtures/error-info.json", import.meta.url),
      "utf8",
    ),
  );
  for (const value of fixture.valid)
    assert.deepEqual(
      DriverError.from(ErrorInfoSchema.parse(value)).toJSON(),
      value,
    );
  for (const value of fixture.invalid)
    assert.equal(ErrorInfoSchema.safeParse(value).success, false);
});

test("a failed usage source leaves the panel usable, with usage unknown", async () => {
  const { driver } = several();
  const token = "switching-panel-token-0123456789abcdef";
  const server = await serve(driver, {
    port: 0,
    tokens: [{ token, subject: "owner", providers: ["work", "home"] }],
  });
  try {
    const client = new AgenticClient({ url: server.url, token });
    const panel = providerPanel({
      client: () => client,
      async usage() {
        throw new Error("Usagestat is not running");
      },
    });
    const state = (await panel({ action: "snapshot" })) as {
      connected: boolean;
      usage: unknown;
    };
    assert.equal(state.connected, true);
    assert.deepEqual(state.usage, {});
  } finally {
    await server.close();
  }
});

test("an Antigravity sign-in must leave its account in the profile itself", async () => {
  const entry = acpEntry("antigravity");
  assert.equal(entry.fixedEnvironment.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, "1");
  const profile = await mkdtemp(join(tmpdir(), "driver-agy-profile-"));
  try {
    const missing = (error: unknown) =>
      error instanceof DriverError && error.code === "SETUP_SIGN_IN_FAILED";
    await assert.rejects(requireProfileAccount(entry, profile), missing);
    const file = join(profile, entry.accountFiles![0]!);
    await mkdir(file, { recursive: true });
    await assert.rejects(requireProfileAccount(entry, profile), missing);
    await rm(file, { recursive: true });
    // Mode 0: only existence is checked, so an unreadable file still counts.
    await writeFile(file, "x", { mode: 0o000 });
    await requireProfileAccount(entry, profile);
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
  assert.equal(
    AcpRegistryEntrySchema.safeParse({
      ...entry,
      fixedEnvironment: { EXAMPLE_TOKEN: "a-real-looking-value" },
    }).success,
    false,
  );
});
