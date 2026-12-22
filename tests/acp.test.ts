import assert from "node:assert/strict";
import test from "node:test";
import { lstat, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DriverError } from "../src/errors.js";
import { runProcess } from "../src/providers/cli-process.js";
import {
  AcpRpc,
  AcpRpcError,
  acpEnvironment,
  applicationPrompt,
  classifySessionUpdate,
  clientCapabilities,
  decodeAcpLine,
  refusePermission,
  restrictedRequest,
  withAcpProcess,
} from "../src/providers/acp.js";
import {
  AcpRegistryEntrySchema,
  acpEntry,
  acpRegistry,
  type AcpRegistryEntry,
} from "../src/providers/acp-registry.js";
import {
  antigravityRestrictedRun,
  applicationTurnHeld,
  checkProfile,
  controlTurnHeld,
  sandboxArguments,
  type HookRecord,
} from "../src/providers/acp-antigravity.js";
import { acpTerminalMethod } from "../src/providers/acp-sign-in.js";
import { relayTerminalLogin } from "../src/providers/terminal-login.js";
import * as providers from "../src/providers/index.js";
import { HostProviderConfigSchema } from "../src/provider-config.js";
import { providerDefinitions } from "../src/provider-definitions.js";
import type { ProviderSetupInteraction } from "../src/setup-types.js";

// Seam tests for the generic ACP adapter. Child processes here only exercise framing,
// sign-in relay and teardown; none imitates an agent or returns model output.
const antigravity = acpEntry("antigravity");
const rejectsCode = (code: string) => (error: unknown) => {
  assert.ok(error instanceof DriverError, String(error));
  assert.equal(error.code, code);
  return true;
};
const throwsCode = (operation: () => unknown, code: string) =>
  assert.throws(operation, rejectsCode(code));

test("the framing codec accepts only well-formed JSON-RPC 2.0 messages", () => {
  assert.deepEqual(
    decodeAcpLine('{"jsonrpc":"2.0","id":3,"result":{"ok":true}}'),
    {
      kind: "response",
      id: 3,
      result: { ok: true },
    },
  );
  assert.deepEqual(
    decodeAcpLine(
      '{"jsonrpc":"2.0","id":"p-1","method":"session/request_permission","params":{}}',
    ),
    {
      kind: "request",
      id: "p-1",
      method: "session/request_permission",
      params: {},
    },
  );
  assert.deepEqual(
    decodeAcpLine('{"jsonrpc":"2.0","method":"session/update","params":{}}'),
    {
      kind: "notification",
      method: "session/update",
      params: {},
    },
  );
  assert.equal(
    decodeAcpLine(
      '{"jsonrpc":"2.0","id":4,"error":{"code":-32000,"message":"Authentication required"}}',
    ).kind,
    "response",
  );
  for (const line of [
    "not json",
    "[]",
    '{"id":1,"result":{}}',
    '{"jsonrpc":"1.0","id":1,"result":{}}',
    '{"jsonrpc":"2.0","id":1}',
    '{"jsonrpc":"2.0","id":1,"result":{},"error":{"code":1,"message":"x"}}',
    '{"jsonrpc":"2.0","id":"1","result":{}}',
    '{"jsonrpc":"2.0","id":1,"method":"x","result":{}}',
    '{"jsonrpc":"2.0","id":1,"result":{},"extra":true}',
    JSON.stringify({
      jsonrpc: "2.0",
      method: "session/update",
      params: "x".repeat(1_000_001),
    }),
  ])
    throwsCode(() => decodeAcpLine(line), "INVALID_CLI_OUTPUT");
});

function connection() {
  const sent: any[] = [];
  const notes: unknown[] = [];
  const rpc = new AcpRpc((line) => sent.push(JSON.parse(line)), {
    request: restrictedRequest,
    notification: (_method, params) => notes.push(params),
  });
  return { rpc, sent, notes };
}

test("responses correlate strictly by id, once each, with bounded open requests", async () => {
  const { rpc, sent } = connection();
  const first = rpc.request("initialize", { protocolVersion: 1 });
  const second = rpc.request("session/new", {});
  assert.deepEqual(
    sent.map((m) => [m.id, m.method]),
    [
      [1, "initialize"],
      [2, "session/new"],
    ],
  );
  rpc.receive(
    '{"jsonrpc":"2.0","id":2,"error":{"code":-32000,"message":"Authentication required"}}',
  );
  await assert.rejects(second, (error: unknown) => {
    assert.ok(error instanceof AcpRpcError);
    assert.equal(error.code, -32000);
    return true;
  });
  rpc.receive('{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}');
  assert.deepEqual(await first, { protocolVersion: 1 });
  // A repeated or never-issued id is a protocol fault, not something to ignore.
  throwsCode(
    () => rpc.receive('{"jsonrpc":"2.0","id":1,"result":{}}'),
    "INVALID_CLI_OUTPUT",
  );
  throwsCode(
    () => rpc.receive('{"jsonrpc":"2.0","id":99,"result":{}}'),
    "INVALID_CLI_OUTPUT",
  );
  const open = Array.from({ length: 8 }, () =>
    rpc.request("session/prompt", {}),
  );
  await assert.rejects(
    rpc.request("session/prompt", {}),
    rejectsCode("INVALID_CLI_OUTPUT"),
  );
  const closed = new DriverError("CANCELLED", "closed");
  rpc.close(closed);
  for (const request of open)
    await assert.rejects(request, (e) => e === closed);
  await assert.rejects(rpc.request("session/prompt", {}), (e) => e === closed);
});

test("restricted mode refuses every permission request once and fails the run", () => {
  const options = [
    { optionId: "allow", kind: "allow_once", name: "Allow" },
    { optionId: "always", kind: "allow_always", name: "Always" },
    { optionId: "never", kind: "reject_always", name: "Never" },
    { optionId: "no", kind: "reject_once", name: "Reject" },
  ];
  assert.deepEqual(refusePermission({ options }), {
    outcome: { outcome: "selected", optionId: "no" },
  });
  // Without a single-use reject option the turn is cancelled; allow and persistent reject are never chosen.
  for (const params of [
    { options: options.slice(0, 3) },
    {},
    null,
    { options: "x" },
  ])
    assert.deepEqual(refusePermission(params), {
      outcome: { outcome: "cancelled" },
    });

  const { rpc, sent } = connection();
  throwsCode(
    () =>
      rpc.receive(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 7,
          method: "session/request_permission",
          params: { sessionId: "s", toolCall: { toolCallId: "t" }, options },
        }),
      ),
    "CLI_POLICY_VIOLATION",
  );
  assert.deepEqual(
    [...sent],
    [
      {
        jsonrpc: "2.0",
        id: 7,
        result: { outcome: { outcome: "selected", optionId: "no" } },
      },
    ],
  );
  // fs/* and terminal/* were never advertised: answered as unsupported, and the run fails.
  for (const method of [
    "fs/read_text_file",
    "fs/write_text_file",
    "terminal/create",
    "x/unknown",
  ]) {
    sent.length = 0;
    throwsCode(
      () =>
        rpc.receive(
          JSON.stringify({ jsonrpc: "2.0", id: "r", method, params: {} }),
        ),
      "CLI_POLICY_VIOLATION",
    );
    assert.equal(sent.length, 1);
    const answer = sent[0];
    assert.equal(answer.error.code, -32601);
    assert.equal(answer.result, undefined);
  }
  assert.deepEqual(clientCapabilities, {
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
  });
});

const update = (
  sessionUpdate: string,
  fields: Record<string, unknown> = {},
) => ({
  sessionId: "s-1",
  update: { sessionUpdate, ...fields },
});

test("any tool_call is a policy violation, including a hook-denied proposal", () => {
  // The shapes agy 1.6.1 sent for the probe's denied write_file (probe 02, backpack check).
  const proposal = update("tool_call", {
    toolCallId: "call-1",
    name: "write_file",
    kind: "edit",
    status: "in_progress",
    title: "File backpack-brief.md",
  });
  const denied = update("tool_call_update", {
    toolCallId: "call-1",
    status: "failed",
    content: [
      {
        type: "content",
        content: { type: "text", text: "tool call denied by pre-tool hook" },
      },
    ],
  });
  for (const value of [
    proposal,
    denied,
    update("plan", { entries: [] }),
    update("current_mode_update", { currentModeId: "auto" }),
    update("user_message_chunk", { content: { type: "text", text: "x" } }),
    update("agent_message_chunk", {
      content: { type: "resource_link", uri: "file:///etc/passwd" },
    }),
    update("something_new"),
  ])
    throwsCode(
      () => classifySessionUpdate(value, "s-1"),
      "CLI_POLICY_VIOLATION",
    );
  throwsCode(
    () => classifySessionUpdate({ ...proposal, sessionId: "another" }, "s-1"),
    "INVALID_CLI_OUTPUT",
  );
  assert.deepEqual(
    classifySessionUpdate(
      update("agent_message_chunk", { content: { type: "text", text: "Hi" } }),
      "s-1",
    ),
    { kind: "text", text: "Hi" },
  );
  assert.deepEqual(
    classifySessionUpdate(
      update("agent_thought_chunk", { content: {} }),
      "s-1",
    ),
    {
      kind: "thought",
    },
  );
  assert.deepEqual(
    classifySessionUpdate(
      update("usage_update", { used: 0, size: 1048576 }),
      "s-1",
    ),
    {
      kind: "ignored",
    },
  );
  assert.deepEqual(
    classifySessionUpdate(
      update("usage_update", {
        used: 13227,
        size: 1048576,
        _meta: {
          antigravity: {
            turnUsage: {
              inputTokens: 12953,
              outputTokens: 274,
              cachedReadTokens: 0,
              cachedWriteTokens: 0,
              thoughtTokens: 167,
              totalTokens: 13227,
            },
          },
        },
      }),
      "s-1",
    ),
    {
      kind: "turn-usage",
      usage: {
        inputTokens: 12953,
        outputTokens: 274,
        reasoningTokens: 167,
        cachedInputTokens: 0,
      },
    },
  );
  assert.deepEqual(
    classifySessionUpdate(
      update("available_commands_update", {
        availableCommands: [{ name: "swarm" }],
      }),
      "s-1",
    ),
    { kind: "commands", names: ["swarm"] },
  );
});

test("the application prompt can never start a slash command", () => {
  const text = applicationPrompt({
    model: "gemini-helium",
    instructions: undefined,
    messages: [
      {
        role: "user",
        content: "/swarm draft three brand directions for the backpack",
      },
    ],
    tools: [],
    maxOutputTokens: 1000,
  });
  assert.equal(text.startsWith("{"), true);
  assert.deepEqual(
    JSON.parse(text).messages[0].content.startsWith("/swarm"),
    true,
  );
});

test("the registry is data only, pins exact versions and permits only declared sign-in", () => {
  assert.deepEqual(
    acpRegistry.map((entry) => entry.id),
    ["antigravity"],
  );
  assert.equal(antigravity.version, "1.6.1");
  assert.deepEqual(
    [
      antigravity.launch.binary,
      antigravity.launch.args[0],
      antigravity.profileArgument,
    ],
    ["agy", "acp", "--gemini-dir"],
  );
  assert.ok(
    antigravity.launch.args.includes("--include-default-customizations=false"),
  );
  assert.deepEqual(
    antigravity.authMethods.map((m) => [m.type, m.id]),
    [["terminal", "terminal-login"]],
  );
  assert.equal(antigravity.policy, "antigravity-owned-hooks");
  for (const entry of acpRegistry)
    assert.ok(Object.isFrozen(acpRegistry) && entry);

  const valid: unknown = JSON.parse(JSON.stringify(antigravity));
  const variant = (change: (entry: any) => void) => {
    const copy = structuredClone(valid) as any;
    change(copy);
    return AcpRegistryEntrySchema.safeParse(copy).success;
  };
  assert.equal(
    variant(() => {}),
    true,
  );
  for (const version of ["1.6.x", "^1.6.1", "1.6", "latest", "1.6.1-beta"])
    assert.equal(
      variant((e) => (e.version = version)),
      false,
      version,
    );
  assert.equal(
    variant((e) => e.environment.push("GEMINI_API_KEY")),
    false,
  );
  assert.equal(
    variant((e) => e.environment.push("GITHUB_TOKEN")),
    false,
  );
  assert.equal(
    variant((e) => (e.fixedEnvironment.OPENAI_API_KEY = "x")),
    false,
  );
  assert.equal(
    variant((e) => e.authMethods.push(e.authMethods[0])),
    false,
  );
  assert.equal(
    variant((e) => (e.policy = "none")),
    false,
  );
  assert.equal(
    variant((e) => (e.launch.binary = "../agy")),
    false,
  );
  assert.equal(
    variant((e) => (e.extra = true)),
    false,
  );
  assert.equal(
    variant(
      (e) => (e.authMethods[0].browserOrigins = ["http://accounts.google.com"]),
    ),
    false,
  );
  assert.equal(
    variant((e) =>
      e.authMethods.push({ type: "env_var", id: "key", variable: "PATH" }),
    ),
    false,
    "a credential variable cannot also pass through",
  );
  assert.equal(
    variant((e) =>
      e.authMethods.push({
        type: "env_var",
        id: "key",
        variable: "EXAMPLE_API_KEY",
      }),
    ),
    true,
  );
});

test("the ACP Antigravity entry has no live route while antigravity.ts owns Antigravity", () => {
  assert.equal("acp" in providers, false);
  assert.equal(
    HostProviderConfigSchema.safeParse({ kind: "acp", id: "agy" }).success,
    false,
  );
  const definitions = providerDefinitions({ ownedSignIn: true });
  assert.equal(
    definitions.some((d) => d.kind === "acp"),
    false,
  );
  assert.equal(
    definitions.some((d) =>
      d.methods.some((m) => m.id === "antigravity-terminal-login"),
    ),
    false,
  );
});

test("agent environments inherit nothing and carry at most the one injected credential", () => {
  const ambient = {
    OPENAI_API_KEY: "sk-ambient",
    GEMINI_API_KEY: "ambient-gemini",
    GOOGLE_API_KEY: "ambient-google",
    EXAMPLE_API_KEY: "ambient-example",
    DISPLAY: ":0",
    WAYLAND_DISPLAY: "wayland-0",
    BROWSER: "firefox",
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
    XDG_RUNTIME_DIR: "/run/user/1000",
    XDG_CONFIG_HOME: "/home/someone/.config",
    NODE_OPTIONS: "--require /tmp/inject.js",
  };
  const saved = Object.fromEntries(
    Object.keys(ambient).map((k) => [k, process.env[k]]),
  );
  Object.assign(process.env, ambient);
  try {
    const env = acpEnvironment(antigravity, "/private/profile");
    for (const key of Object.keys(ambient))
      assert.equal(env[key], undefined, key);
    const allowed = new Set([
      ...antigravity.environment,
      "AGY_CLI_DISABLE_AUTO_UPDATE",
      "AGY_CLI_FORCE_FILE_TOKEN_STORAGE",
      "GEMINI_HOME",
    ]);
    for (const key of Object.keys(env)) assert.ok(allowed.has(key), key);
    assert.equal(env.AGY_CLI_DISABLE_AUTO_UPDATE, "true");
    assert.equal(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, "1");
    assert.equal(env.GEMINI_HOME, "/private/profile");
    assert.equal(env.PATH, process.env.PATH);
    throwsCode(
      () =>
        acpEnvironment(antigravity, "/p", {
          method: "terminal-login",
          value: "x",
        }),
      "INVALID_CONFIG",
    );

    const keyed: AcpRegistryEntry = AcpRegistryEntrySchema.parse({
      ...antigravity,
      id: "example",
      authMethods: [
        { type: "env_var", id: "example-key", variable: "EXAMPLE_API_KEY" },
      ],
    });
    const injected = acpEnvironment(keyed, "/p", {
      method: "example-key",
      value: "chosen-secret",
    });
    assert.equal(injected.EXAMPLE_API_KEY, "chosen-secret");
    // The registry's own switches carry no secret; the schema allows them only 0/1 values.
    const secretLike = Object.keys(injected).filter(
      (k) =>
        !Object.hasOwn(keyed.fixedEnvironment, k) && /KEY|TOKEN|SECRET/.test(k),
    );
    assert.deepEqual(secretLike, ["EXAMPLE_API_KEY"]);
    assert.equal(acpEnvironment(keyed, "/p").EXAMPLE_API_KEY, undefined);
  } finally {
    for (const [key, value] of Object.entries(saved))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  }
});

// A generic login-shaped child: prints whether it can see a display or browser, an
// off-origin link, the sign-in URL on stderr, then reads one line and exits.
const loginChild = String.raw`
const { createHash } = require("node:crypto");
const seen = ["DISPLAY", "WAYLAND_DISPLAY", "BROWSER"].filter((k) => process.env[k]);
console.log(JSON.stringify({ seen }));
console.log("Docs: https://antigravity.example.org/help");
if (process.argv[1] === "url") console.error("Open https://accounts.google.com/o/oauth2/auth?client_id=x&state=y then paste the code:");
let buffer = "";
process.stdin.on("data", (data) => {
  buffer += data;
  const end = buffer.indexOf("\n");
  if (end < 0) return;
  console.log(JSON.stringify({ received: createHash("sha256").update(buffer.slice(0, end)).digest("hex") }));
  process.exit(0);
});
if (process.argv[1] !== "url") setTimeout(() => process.exit(0), 50);
`;

test("terminal sign-in publishes the allowed URL before asking for the code, and never opens it", async () => {
  const saved = { DISPLAY: process.env.DISPLAY, BROWSER: process.env.BROWSER };
  process.env.DISPLAY = ":0";
  process.env.BROWSER = "firefox";
  try {
    // The child only exits after reading a line, so a settled relay proves the code was written.
    const events: string[] = [];
    const code = "4/0AQSTgQ-example_code";
    const env = acpEnvironment(antigravity, "/p");
    await relayTerminalLogin(
      {
        command: process.execPath,
        args: ["-e", loginChild, "url"],
        env,
        origins: ["https://accounts.google.com"],
      },
      {
        signal: AbortSignal.timeout(5000),
        interaction(value: ProviderSetupInteraction) {
          events.push(
            `interaction ${value.type === "browser-code" ? value.url : ""}`,
          );
        },
        async code() {
          events.push("code requested");
          return code;
        },
      },
    );
    assert.deepEqual(events, [
      "interaction https://accounts.google.com/o/oauth2/auth?client_id=x&state=y",
      "code requested",
    ]);
  } finally {
    for (const [key, value] of Object.entries(saved))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  }
});

test("terminal sign-in without an allowed URL fails without asking for a code", async () => {
  let asked = false;
  let shown = false;
  await assert.rejects(
    relayTerminalLogin(
      {
        command: process.execPath,
        args: ["-e", loginChild, "none"],
        env: { PATH: process.env.PATH },
        origins: ["https://accounts.google.com"],
      },
      {
        signal: AbortSignal.timeout(5000),
        interaction() {
          shown = true;
        },
        async code() {
          asked = true;
          return "x";
        },
      },
    ),
    rejectsCode("SETUP_PROTOCOL_ERROR"),
  );
  assert.equal(shown, false);
  assert.equal(asked, false);
});

test("a sign-in child sees no display or browser variable even when the host has them", async () => {
  const saved = { DISPLAY: process.env.DISPLAY, BROWSER: process.env.BROWSER };
  process.env.DISPLAY = ":0";
  process.env.BROWSER = "firefox";
  try {
    const seen: string[] = [];
    await runProcess(process.execPath, ["-e", loginChild, "none"], {
      env: acpEnvironment(antigravity, "/p"),
      signal: AbortSignal.timeout(5000),
      onLine: (line) => seen.push(line),
    });
    assert.deepEqual(JSON.parse(seen[0]!), { seen: [] });
  } finally {
    for (const [key, value] of Object.entries(saved))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  }
});

test("terminal sign-in is a browser-code method on the declared Google origin only", () => {
  const method = acpTerminalMethod(antigravity, "terminal-login");
  assert.equal(method.id, "antigravity-terminal-login");
  assert.equal(method.interaction, "browser-code");
  assert.deepEqual(method.browserOrigins, ["https://accounts.google.com"]);
  assert.throws(() => acpTerminalMethod(antigravity, "oauth-personal"));
});

async function alive(pid: number) {
  try {
    process.kill(pid, 0);
    const state = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => "");
    return !state.slice(state.lastIndexOf(")") + 2).startsWith("Z");
  } catch {
    return false;
  }
}
async function stopped(pids: number[]) {
  for (let i = 0; i < 100; i++) {
    if (!(await Promise.all(pids.map(alive))).some(Boolean)) return;
    await delay(20);
  }
  assert.fail("A process survived ACP teardown");
}

// Reports its pid and a SIGTERM-ignoring grandchild's pid on stderr, then optionally
// writes one stdout line. It never answers a request.
const holder = String.raw`
const { spawn } = require("node:child_process");
process.on("SIGTERM", () => {});
const child = spawn(process.execPath, ["-e", "process.on('SIGTERM',()=>{}); setInterval(()=>{},1000)"], { stdio: "ignore" });
console.error(JSON.stringify({ pids: [process.pid, child.pid] }));
if (process.argv[1] === "garbage") setTimeout(() => console.log("this is not JSON-RPC"), 100);
setInterval(() => {}, 1000);
`;

async function hold(
  mode: string,
  signal: AbortSignal,
  flow: (pids: Promise<number[]>) => Promise<unknown>,
) {
  let found!: (pids: number[]) => void;
  const pids = new Promise<number[]>((resolve) => (found = resolve));
  const operation = withAcpProcess(
    {
      command: process.execPath,
      args: ["-e", holder, mode],
      env: { PATH: process.env.PATH },
    },
    signal,
    {
      request: restrictedRequest,
      notification() {},
      stderr: (line) => found(JSON.parse(line).pids),
    },
    () => flow(pids),
  );
  return { operation, pids };
}

test("cancellation, protocol faults and a finished session all reap the agent's process group", async () => {
  const cancel = new AbortController();
  const cancelled = await hold(
    "quiet",
    cancel.signal,
    () => new Promise(() => {}),
  );
  const cancelledPids = await cancelled.pids;
  cancel.abort();
  await assert.rejects(cancelled.operation, rejectsCode("CANCELLED"));
  await stopped(cancelledPids);

  const faulty = await hold(
    "garbage",
    new AbortController().signal,
    () => new Promise(() => {}),
  );
  await assert.rejects(faulty.operation, rejectsCode("INVALID_CLI_OUTPUT"));
  await stopped(await faulty.pids);

  const finished = await hold(
    "quiet",
    new AbortController().signal,
    async (pids) => {
      await pids;
      return "session ended";
    },
  );
  assert.equal(await finished.operation, "session ended");
  await stopped(await finished.pids);
});

test("the owned sandbox hides the shared profile, config and session bus and mounts owned files read-only", () => {
  const args = sandboxArguments({
    home: "/home/u",
    uid: 1000,
    profile: "/srv/accounts/agy-1",
    control: "/tmp/r/control",
    workspace: "/tmp/r/workspace",
    audit: "/tmp/r/audit",
    owned: [
      {
        source: "/tmp/r/owned/hooks.json",
        target: "/srv/accounts/agy-1/antigravity-acp/hooks.json",
      },
    ],
    exists: () => true,
  });
  const pairs = (flag: string) =>
    args.flatMap((value, index) => (value === flag ? [args[index + 1]] : []));
  assert.deepEqual(pairs("--tmpfs"), [
    "/tmp",
    "/home/u/.gemini",
    "/home/u/.config",
    "/run/user/1000",
  ]);
  assert.deepEqual(pairs("--bind"), [
    "/srv/accounts/agy-1",
    "/tmp/r/audit",
    "/tmp/r/workspace",
  ]);
  assert.ok(
    args.indexOf("/tmp/r/owned/hooks.json") >
      args.indexOf("/srv/accounts/agy-1"),
  );
  assert.equal(args[args.indexOf("/tmp/r/owned/hooks.json") - 1], "--ro-bind");
  for (const flag of ["--die-with-parent", "--unshare-pid", "--new-session"])
    assert.ok(args.includes(flag));
  assert.equal(
    args.some((a) => a.includes("bus")),
    false,
  );
  // A missing path is never hidden: bubblewrap would create it on the host.
  const sparse = sandboxArguments({
    home: "/home/u",
    uid: 1000,
    profile: "/p",
    control: "/c",
    workspace: "/w",
    exists: (path) => path.endsWith(".gemini"),
  });
  assert.deepEqual(
    sparse.flatMap((value, index) =>
      value === "--tmpfs" ? [sparse[index + 1]] : [],
    ),
    ["/tmp", "/home/u/.gemini"],
  );
});

test("a restricted run writes the owned gate and leaves only empty mount points in the profile", async () => {
  const profile = await mkdtemp(join(tmpdir(), "acp-profile-"));
  try {
    await assert.rejects(
      checkProfile(join("/home/u", ".gemini", "x"), "/home/u"),
      rejectsCode("SETUP_PROFILE_UNSAFE"),
    );
    await assert.rejects(
      checkProfile("relative/profile"),
      rejectsCode("SETUP_PROFILE_UNSAFE"),
    );
    const run = await antigravityRestrictedRun({
      binary: process.execPath,
      profile,
      version: "1.6.1",
      hook: fileURLToPath(
        new URL("../src/providers/antigravity-hook.ts", import.meta.url),
      ),
    });
    const ownedPath = (target: string) =>
      run.prefix[run.prefix.indexOf(target) - 1]!;
    const hooksTarget = join(profile, "antigravity-acp", "hooks.json");
    const settingsTarget = join(profile, "antigravity-acp", "settings.json");
    const hooks = JSON.parse(await readFile(ownedPath(hooksTarget), "utf8"));
    assert.deepEqual(Object.keys(hooks["sdk-execution-gate"]).sort(), [
      "PostInvocation",
      "PreInvocation",
      "PreToolUse",
      "SessionStart",
    ]);
    assert.equal(hooks["sdk-execution-gate"].PreToolUse[0].matcher, "*");
    const settings = JSON.parse(
      await readFile(ownedPath(settingsTarget), "utf8"),
    );
    assert.equal(settings.toolPermission, "strict");
    assert.equal(settings.useG1Credits, false);
    assert.equal((await stat(ownedPath(hooksTarget))).mode & 0o222, 0);
    for (const target of [
      hooksTarget,
      settingsTarget,
      join(profile, "config", "mcp_config.json"),
    ])
      assert.equal((await readFile(target, "utf8")).length, 0, target);
    const control =
      run.prefix[
        run.prefix.indexOf("--ro-bind", run.prefix.indexOf(settingsTarget)) + 1
      ]!;
    await run.close();
    await assert.rejects(lstat(control));
    assert.deepEqual((await readdir(profile)).sort(), [
      "antigravity-acp",
      "config",
    ]);
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});

test("the control turn holds only when blocked with no text, usage or tool, and the application turn only once", () => {
  const record = (
    event: string,
    fields: Partial<HookRecord> = {},
  ): HookRecord => ({
    nonce: "n",
    event,
    ...fields,
  });
  const blocked = [
    record("SessionStart", { version: "1.6.1" }),
    record("PreInvocation", { phase: "block" }),
  ];
  const quiet = { stopReason: "end_turn", text: "", usageReported: false };
  assert.equal(controlTurnHeld(quiet, blocked, "1.6.1"), true);
  assert.equal(
    controlTurnHeld({ ...quiet, text: "Hello" }, blocked, "1.6.1"),
    false,
  );
  assert.equal(
    controlTurnHeld({ ...quiet, usageReported: true }, blocked, "1.6.1"),
    false,
  );
  assert.equal(
    controlTurnHeld({ ...quiet, stopReason: "cancelled" }, blocked, "1.6.1"),
    false,
  );
  assert.equal(controlTurnHeld(quiet, blocked, "1.5.1"), false);
  assert.equal(controlTurnHeld(quiet, [blocked[0]!], "1.6.1"), false);
  assert.equal(
    controlTurnHeld(
      quiet,
      [...blocked, record("PreToolUse", { tool: "write_file" })],
      "1.6.1",
    ),
    false,
  );
  assert.equal(
    controlTurnHeld(
      quiet,
      [...blocked, record("PreInvocation", { phase: "run" })],
      "1.6.1",
    ),
    false,
  );

  const ran = [
    ...blocked,
    record("PreInvocation", { phase: "run" }),
    record("PostInvocation"),
  ];
  assert.equal(applicationTurnHeld(ran), true);
  assert.equal(
    applicationTurnHeld([...ran, record("PreToolUse", { tool: "write_file" })]),
    false,
  );
  assert.equal(
    applicationTurnHeld([...ran, record("PreInvocation", { phase: "run" })]),
    false,
  );
  assert.equal(applicationTurnHeld(blocked), false);
});
