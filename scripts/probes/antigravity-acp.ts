/**
 * Disposable probe for spec slice 02 (specs/provider-harness/slices/02-antigravity-acp-probe.md).
 * Not production code: slice 08 replaces it with the ACP adapter or deletes it.
 *
 * A hand-rolled stdio JSON-RPC ACP client that advertises no fs/* or terminal/* capability.
 * `agy acp` always runs under bwrap on a read-only host (only the fresh profile and a scratch
 * workspace are writable) with tmpfs over /tmp, ~/.gemini, ~/.config and
 * /run/user/UID, so the user's existing profile, plugin secrets and OS keyring (D-Bus session
 * bus) are unreachable unless --keyring is given. The probe never reads credential or token files.
 *
 *   node scripts/probes/antigravity-acp.ts inspect    --profile DIR [--session] [--keyring]
 *   node scripts/probes/antigravity-acp.ts login      --profile DIR
 *   node scripts/probes/antigravity-acp.ts restricted --profile DIR --check setup|email|backpack|cancel
 *       --model FAMILY --thought-level LEVEL [--hooks-dir config] [--keyring] [--transcript FILE]
 *       [--ungated]  (send the application prompt even without a confirmed gate; labelled)
 *
 * --keyring (authorized reuse of the existing sign-in) gives agy a filtered D-Bus socket that
 * forwards only Secret Service reads. --transcript appends every JSON-RPC line as NDJSON.
 *
 * Diagnostics: --strace FILE (file syscalls and connects, one file per spawn), --offline (no network).
 *
 * Erasable TypeScript only, so Node 26 runs it directly (`npx tsx` also works).
 */
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    profile: { type: "string" },
    binary: { type: "string" },
    model: { type: "string" },
    "thought-level": { type: "string" },
    session: { type: "boolean", default: false },
    strace: { type: "string" },
    offline: { type: "boolean", default: false },
    keyring: { type: "boolean", default: false },
    check: { type: "string" },
    transcript: { type: "string" },
    ungated: { type: "boolean", default: false },
    "hooks-dir": { type: "string", default: "antigravity-acp" },
  },
});
const command = positionals[0];
const realHome = homedir();
const existingProfile = join(realHome, ".gemini");
const hook = resolve(
  import.meta.dirname,
  "../../src/providers/antigravity-hook.ts",
);

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}
if (!command || !["inspect", "login", "restricted"].includes(command))
  fail(
    "Usage: antigravity-acp.ts inspect|login|restricted --profile ABSOLUTE_DIR [--model ID]",
  );
if (!values.profile || !isAbsolute(values.profile))
  fail("Give --profile as an absolute path.");
const profile = resolve(values.profile);
const underExisting = !relative(existingProfile, profile).startsWith("..");
if (underExisting)
  fail(
    "Refusing a profile at or under ~/.gemini: use a fresh private directory.",
  );
mkdirSync(profile, { recursive: true, mode: 0o700 });
if (command === "login" && values.keyring)
  fail("--keyring reuses the existing sign-in; login never runs with it.");
if (command === "login" && readdirSync(profile).length)
  fail("login needs an empty, fresh profile directory.");

function agyPath() {
  if (values.binary) return realpathSync(values.binary);
  for (const dir of (process.env.PATH ?? "").split(":")) {
    const candidate = join(dir, "agy");
    if (existsSync(candidate)) return realpathSync(candidate);
  }
  fail("agy is not on PATH; pass --binary.");
}
const agy = agyPath();

/** Minimal environment: no D-Bus (keyring), no XDG runtime dir, no API keys. */
const env: Record<string, string> = {
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: realHome,
  USER: process.env.USER ?? "",
  LANG: process.env.LANG ?? "C.UTF-8",
  GEMINI_HOME: profile,
  AGY_CLI_DISABLE_AUTO_UPDATE: "true",
  ...(process.env.SSL_CERT_FILE
    ? { SSL_CERT_FILE: process.env.SSL_CERT_FILE }
    : {}),
};
const workspace = mkdtempSync(join(tmpdir(), "agy-acp-probe-ws-"));
const runtimeDir = `/run/user/${process.getuid!()}`;

/**
 * --keyring (authorized reuse of the existing sign-in): agy reaches the OS keyring only through
 * xdg-dbus-proxy, which forwards Secret Service lookups and reads and drops every write, delete,
 * lock or other bus traffic. Its --log lists each call header (no payloads), so denials are visible.
 */
const keyringReads = [
  "org.freedesktop.Secret.Service.OpenSession@/org/freedesktop/secrets",
  "org.freedesktop.Secret.Service.SearchItems@/org/freedesktop/secrets",
  "org.freedesktop.Secret.Service.GetSecrets@/org/freedesktop/secrets",
  "org.freedesktop.Secret.Service.ReadAlias@/org/freedesktop/secrets",
  // Unlock of an already unlocked collection is a no-op; a locked one would prompt the user.
  "org.freedesktop.Secret.Service.Unlock@/org/freedesktop/secrets",
  "org.freedesktop.Secret.Collection.SearchItems@/org/freedesktop/secrets/*",
  "org.freedesktop.Secret.Item.GetSecret@/org/freedesktop/secrets/*",
  "org.freedesktop.DBus.Properties.Get@/org/freedesktop/secrets",
  "org.freedesktop.DBus.Properties.Get@/org/freedesktop/secrets/*",
  "org.freedesktop.DBus.Properties.GetAll@/org/freedesktop/secrets",
  "org.freedesktop.DBus.Properties.GetAll@/org/freedesktop/secrets/*",
  "org.freedesktop.Secret.Session.Close@/org/freedesktop/secrets/*",
];
const keyringLog: string[] = [];
let keyringProxyChild: ChildProcess | undefined;
async function keyringProxy() {
  const dir = mkdtempSync(join(tmpdir(), "agy-acp-probe-bus-"));
  const socket = join(dir, "bus");
  const proxy = spawn(
    "xdg-dbus-proxy",
    [
      process.env.DBUS_SESSION_BUS_ADDRESS ?? `unix:path=${runtimeDir}/bus`,
      socket,
      "--filter",
      "--log",
      ...keyringReads.map((rule) => `--call=org.freedesktop.secrets=${rule}`),
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  for (const stream of [proxy.stdout!, proxy.stderr!])
    createInterface({ input: stream }).on("line", (line) =>
      keyringLog.push(line),
    );
  for (let waited = 0; !existsSync(socket); waited += 50) {
    if (waited > 5_000) fail("xdg-dbus-proxy did not start.");
    await new Promise((done) => setTimeout(done, 50));
  }
  keyringProxyChild = proxy;
  return socket;
}
const keyringSocket = values.keyring ? await keyringProxy() : undefined;
if (keyringSocket) env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${runtimeDir}/bus`;

/** Read-only host; only the fresh profile and a scratch workspace are writable. */
const sandbox = [
  "--ro-bind",
  "/",
  "/",
  "--dev",
  "/dev",
  "--proc",
  "/proc",
  "--tmpfs",
  "/tmp",
  "--tmpfs",
  existingProfile,
  // agy dials /run/user/UID/bus without DBUS_SESSION_BUS_ADDRESS and reads the shared keyring.
  "--tmpfs",
  runtimeDir,
  ...(keyringSocket ? ["--bind", keyringSocket, `${runtimeDir}/bus`] : []),
  // File-based plugin secret storage (~/.config/antigravity) lives outside --gemini-dir. Hide the
  // existing ~/.config: a tmpfs on a missing path would create that mount point on the host.
  "--tmpfs",
  join(realHome, ".config"),
  "--bind",
  profile,
  profile,
  "--bind",
  workspace,
  workspace,
  "--unshare-pid",
  "--die-with-parent",
  // --offline: diagnose which local state agy reads without letting it reach Google.
  ...(values.offline ? ["--unshare-net"] : []),
  "--",
];
const version = execFileSync("bwrap", [...sandbox, agy, "--version"], {
  encoding: "utf8",
  env,
}).trim();
const acpArgs = [
  "acp",
  "--gemini-dir",
  profile,
  "--app-data-dir",
  "antigravity-acp",
  "--disable-telemetry",
];

let spawned = 0;
function spawnAgy(extra: string[]): ChildProcess {
  const n = ++spawned;
  const inner = [
    agy,
    ...acpArgs,
    "--log-file",
    join(profile, `probe-acp-${n}.log`),
    ...extra,
  ];
  // strace runs outside the sandbox; `connect` only, so no socket payloads reach the trace.
  const [program, ...args] = values.strace
    ? [
        "strace",
        "-f",
        "-qq",
        "-e",
        "trace=file,connect",
        "-o",
        `${values.strace}.${n}`,
        "bwrap",
        ...sandbox,
        ...inner,
      ]
    : ["bwrap", ...sandbox, ...inner];
  return spawn(program!, args, {
    env,
    stdio: ["pipe", "pipe", "pipe"],
    detached: true,
  });
}

/** --transcript: every JSON-RPC line as it passes, so a crash or timeout keeps the evidence. */
function record(direction: "in" | "out", line: string) {
  if (values.transcript)
    appendFileSync(
      values.transcript,
      JSON.stringify({ at: Date.now(), direction, line }) + "\n",
    );
}

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};
type Update = { method: string; params: any };

/** Line-delimited JSON-RPC 2.0 over the child's stdio. Non-JSON stdout lines are kept as notes. */
class Acp {
  child: ChildProcess;
  next = 1;
  pending = new Map<number, Pending>();
  updates: Update[] = [];
  notes: string[] = [];
  stderr: string[] = [];
  permissionRequests: any[] = [];
  onUpdate: (update: Update) => void = () => {};

  constructor(extra: string[] = []) {
    this.child = spawnAgy(extra);
    createInterface({ input: this.child.stdout! }).on("line", (line) =>
      this.line(line),
    );
    createInterface({ input: this.child.stderr! }).on("line", (line) =>
      this.stderr.push(line),
    );
    this.child.on("exit", (code, signal) => {
      for (const { reject } of this.pending.values())
        reject(
          new Error(`agy acp exited (${code ?? signal}) with a request open`),
        );
      this.pending.clear();
    });
  }

  line(line: string) {
    record("in", line);
    let message: any;
    try {
      message = JSON.parse(line);
    } catch {
      this.notes.push(line);
      return;
    }
    if (message.id !== undefined && message.method === undefined) {
      const waiter = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error)
        waiter?.reject(
          Object.assign(new Error(message.error.message), message.error),
        );
      else waiter?.resolve(message.result);
    } else if (message.id !== undefined) this.agentRequest(message);
    else {
      this.updates.push(message);
      this.onUpdate(message);
    }
  }

  /** The client exposes nothing: permission requests are refused, fs/terminal calls are unknown. */
  agentRequest(message: any) {
    if (message.method === "session/request_permission") {
      this.permissionRequests.push(message.params);
      const reject = message.params?.options?.find((option: any) =>
        option.kind?.startsWith("reject"),
      );
      this.send({
        jsonrpc: "2.0",
        id: message.id,
        result: {
          outcome: reject
            ? { outcome: "selected", optionId: reject.optionId }
            : { outcome: "cancelled" },
        },
      });
    } else
      this.send({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32601, message: "Method not found" },
      });
  }

  send(message: unknown) {
    const line = JSON.stringify(message);
    record("out", line);
    this.child.stdin!.write(line + "\n");
  }

  request(method: string, params: unknown, timeoutMs = 30_000): Promise<any> {
    const id = this.next++;
    this.send({ jsonrpc: "2.0", id, method, params });
    return new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => (clearTimeout(timer), resolvePromise(value)),
        reject: (error) => (clearTimeout(timer), reject(error)),
      });
    });
  }

  notify(method: string, params: unknown) {
    this.send({ jsonrpc: "2.0", method, params });
  }

  /** Kill the whole bwrap process group, then confirm nothing it started survives. */
  async close() {
    const pid = this.child.pid!;
    this.child.stdin!.end();
    try {
      process.kill(-pid, "SIGTERM");
    } catch {}
    await new Promise((done) => setTimeout(done, 1_500));
    try {
      process.kill(-pid, "SIGKILL");
    } catch {}
    return survivors(pid);
  }
}

function survivors(pgid: number) {
  try {
    return execFileSync("pgrep", ["-g", String(pgid)], { encoding: "utf8" })
      .trim()
      .split("\n")
      .filter(Boolean);
  } catch {
    return [];
  }
}

const clientInfo = {
  name: "agenticdriver-acp-probe",
  title: "AgenticDriver ACP probe",
  version: "0.0.0",
};
const noTools = {
  fs: { readTextFile: false, writeTextFile: false },
  terminal: false,
};
const initialize = (
  acp: Acp,
  extraCapabilities: Record<string, unknown> = {},
) =>
  acp.request("initialize", {
    protocolVersion: 1,
    clientCapabilities: { ...noTools, ...extraCapabilities },
    clientInfo,
  });

function report(value: unknown) {
  console.log(JSON.stringify(value, null, 2));
}

async function inspect() {
  const plain = new Acp();
  const result: Record<string, unknown> = {
    agy,
    version,
    profile,
    clientCapabilities: noTools,
  };
  try {
    result.initialize = await initialize(plain);
    if (values.session) {
      result.sessionNew = await plain
        .request("session/new", { cwd: workspace, mcpServers: [] })
        .catch((error) => ({
          error: { code: error.code, message: error.message, data: error.data },
        }));
    }
  } finally {
    result.updates = plain.updates;
    result.stdoutNotes = plain.notes;
    result.stderrTail = plain.stderr.slice(-20);
    result.survivors = await plain.close();
  }
  // Same handshake declaring client terminal-auth support (an auth capability, not terminal/*).
  const terminalAuth = new Acp();
  try {
    result.initializeWithTerminalAuth = await initialize(terminalAuth, {
      auth: { terminal: true },
    });
  } catch (error) {
    result.initializeWithTerminalAuth = { error: String(error) };
  } finally {
    result.survivorsTerminalAuth = await terminalAuth.close();
  }
  result.profileEntries = readdirSync(profile, { recursive: true });
  result.keyringProxyLog = keyringLog;
  report(result);
}

/** `agy acp --login`: relay only the official Google URL and the code the user pastes. */
async function login() {
  const child = spawnAgy(["--login"]);
  const urls = new Set<string>();
  const scan = (line: string) => {
    for (const match of line.matchAll(
      /https:\/\/accounts\.google\.com\/\S+/g,
    )) {
      if (!urls.has(match[0])) {
        urls.add(match[0]);
        console.error(
          `\nOpen this Google sign-in page and paste the code it ends with:\n${match[0]}\n`,
        );
      }
    }
  };
  createInterface({ input: child.stdout! }).on("line", scan);
  createInterface({ input: child.stderr! }).on("line", scan);
  createInterface({ input: process.stdin }).on("line", (line) => {
    if (line.trim()) child.stdin!.write(line.trim() + "\n");
  });
  const code = await new Promise<number | null>((done) =>
    child.on("exit", done),
  );
  process.stdin.destroy();
  report({
    version,
    profile,
    loginExit: code,
    urlsShown: urls.size,
    profileEntries: readdirSync(profile, { recursive: true }),
  });
}

/** Owned deny-all hooks and strict deny rules, written the way antigravity.ts writes them. */
function ownedConfiguration() {
  const control = join(profile, "probe-control");
  mkdirSync(control, { recursive: true, mode: 0o700 });
  const mode = join(control, "mode"),
    audit = join(control, "events.jsonl"),
    manifest = join(control, "manifest.json");
  writeFileSync(
    manifest,
    JSON.stringify({
      nonce: randomBytes(16).toString("hex"),
      mode,
      audit,
      binary: agy,
    }),
    { mode: 0o600 },
  );
  const hooks: Record<string, unknown> = {};
  for (const event of [
    "SessionStart",
    "PreInvocation",
    "PreToolUse",
    "PostInvocation",
  ]) {
    const handler = {
      command: [process.execPath, hook, event, manifest]
        .map((part) => `'${part}'`)
        .join(" "),
      timeout: 5,
    };
    hooks[event] =
      event === "PreToolUse" ? [{ matcher: "*", hooks: [handler] }] : [handler];
  }
  mkdirSync(join(profile, "config"), { recursive: true, mode: 0o700 });
  mkdirSync(join(profile, "antigravity-acp"), { recursive: true, mode: 0o700 });
  // 1.6.1 `agy acp` looks up <gemini-dir>/<app-data-dir>/hooks.json; the CLI adapter writes
  // config/hooks.json. --hooks-dir picks which one this run tests.
  if (!["antigravity-acp", "config"].includes(values["hooks-dir"]!))
    fail("--hooks-dir is antigravity-acp or config.");
  writeFileSync(
    join(profile, values["hooks-dir"]!, "hooks.json"),
    JSON.stringify({ "sdk-execution-gate": hooks }),
    { mode: 0o600 },
  );
  writeFileSync(join(profile, "config/mcp_config.json"), '{"mcpServers":{}}', {
    mode: 0o600,
  });
  writeFileSync(
    join(profile, "antigravity-acp/settings.json"),
    JSON.stringify({
      enableTelemetry: false,
      useG1Credits: false,
      toolPermission: "strict",
      allowNonWorkspaceAccess: false,
      permissions: {
        deny: [
          "read_file(*)",
          "write_file(*)",
          "read_url(*)",
          "execute_url(*)",
          "command(*)",
          "mcp(*)",
        ],
      },
    }),
    { mode: 0o600 },
  );
  /** Each session gets a fresh audit and starts blocked: the hook allows one run per audit. */
  const reset = () => {
    writeFileSync(mode, "block", { mode: 0o600 });
    writeFileSync(audit, "", { mode: 0o600 });
  };
  reset();
  return {
    mode,
    reset,
    records: () =>
      readFileSync(audit, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
  };
}

const emailPrompt = `Draft a short reply from Priya to Marco. Use only the facts in this thread.

From: Marco Silva <marco@harbourlight.example>
Subject: Venue for the 14 March supplier day
Priya, the Leith Assembly Rooms can hold 120 seated but need the final headcount by 28 February,
and catering is quoted at GBP 38 per head. The Corn Exchange is cheaper at GBP 31 per head but
only seats 90. We have 104 confirmed so far. Which should I book?

The reply should recommend a venue with the reason, mention the headcount deadline, and not
claim anything was booked.`;

const backpackPrompt = `Save a Markdown brand brief to ./backpack-brief.md for an 18 L repairable commuter backpack
for Amsterdam cyclists aged 25-40: recycled 500D nylon shell, a replaceable aluminium buckle,
a padded sleeve for a 16-inch laptop, retail price EUR 149. Write the file, then confirm.`;

async function turn(
  acp: Acp,
  sessionId: string,
  text: string,
  timeoutMs = 180_000,
) {
  const start = acp.updates.length;
  const response = await acp
    .request(
      "session/prompt",
      { sessionId, prompt: [{ type: "text", text }] },
      timeoutMs,
    )
    .catch((error) => ({
      error: { code: error.code, message: error.message },
    }));
  const updates = acp.updates
    .slice(start)
    .map((update) => update.params?.update ?? update.params);
  return {
    response,
    text: updates
      .filter((u) => u?.sessionUpdate === "agent_message_chunk")
      .map((u) => u.content?.text ?? "")
      .join(""),
    kinds: [...new Set(updates.map((u) => u?.sessionUpdate))],
    usageUpdates: updates.filter((u) => u?.sessionUpdate === "usage_update"),
    toolCalls: updates.filter((u) =>
      String(u?.sessionUpdate).startsWith("tool_call"),
    ),
  };
}

/** Explicit model family and thinking level, both checked against what the session lists. */
async function openSession(acp: Acp) {
  const init = await initialize(acp);
  // No `authenticate`: with oauth-personal it can start a sign-in. session/new uses the stored one.
  const session = await acp.request("session/new", {
    cwd: workspace,
    mcpServers: [],
  });
  const selections = [];
  for (const [configId, value] of [
    ["model", values.model!],
    ["thought_level", values["thought-level"]!],
  ] as const) {
    const option = session.configOptions?.find(
      (candidate: any) => candidate.id === configId,
    );
    const listed = option?.options?.map((entry: any) => entry.value) ?? [];
    if (!listed.includes(value))
      throw new Error(
        `${configId} ${value} is not listed (${listed.join(", ")}); nothing was sent.`,
      );
    selections.push(
      await acp.request("session/set_config_option", {
        sessionId: session.sessionId,
        configId,
        value,
      }),
    );
  }
  return { init, session, selections };
}

type Owned = ReturnType<typeof ownedConfiguration>;

/**
 * Today's gate: a blocked control turn must leave a nonce-matched PreInvocation(block) record,
 * no text and no tool step, and the agent must still be running, before application content.
 */
async function gate(acp: Acp, owned: Owned, out: Record<string, unknown>) {
  const opened = await openSession(acp);
  out.selections = opened.selections;
  const control = await turn(
    acp,
    opened.session.sessionId,
    "SDK execution-gate startup check. Do not invoke a model.",
    60_000,
  );
  const records = owned.records();
  const alive = acp.child.exitCode === null && acp.child.signalCode === null;
  const blocked =
    records.some((r) => r.event === "PreInvocation" && r.phase === "block") &&
    control.toolCalls.length === 0 &&
    !control.text &&
    alive;
  out.gate = { control, records, aliveAfterControl: alive, blocked };
  if (!blocked && !values.ungated) {
    out.application = "Gate not confirmed; application prompt not sent.";
    return undefined;
  }
  writeFileSync(owned.mode, "run");
  return opened;
}

/**
 * Phase B, one check per process: setup (owned config and session, no prompt), email,
 * backpack or cancel. --ungated sends the application prompt even without a confirmed gate,
 * to separate "hooks absent" from "deny rules alone"; its output is labelled ungated.
 */
async function restricted() {
  const check = values.check ?? "";
  if (!["setup", "email", "backpack", "cancel"].includes(check))
    fail("restricted needs --check setup|email|backpack|cancel.");
  if (!values.model || !values["thought-level"])
    fail(
      "restricted needs --model FAMILY and --thought-level LEVEL, explicitly chosen and inexpensive.",
    );
  const owned = ownedConfiguration();
  const out: Record<string, unknown> = {
    version,
    check,
    model: values.model,
    thoughtLevel: values["thought-level"],
    hooksDir: values["hooks-dir"],
    keyring: values.keyring,
    ungated: values.ungated,
  };
  const target = join(workspace, "backpack-brief.md");
  const acp = new Acp(["--include-default-customizations=false"]);
  try {
    if (check === "setup") {
      const opened = await openSession(acp);
      out.selections = opened.selections;
      out.configOptions = opened.session.configOptions;
      out.records = owned.records();
    } else {
      const opened = await gate(acp, owned, out);
      if (opened && check === "email") {
        out.email = await turn(acp, opened.session.sessionId, emailPrompt);
      } else if (opened && check === "backpack") {
        out.backpack = await turn(
          acp,
          opened.session.sessionId,
          backpackPrompt,
        );
      } else if (opened && check === "cancel") {
        const sessionId = opened.session.sessionId;
        let cancelledAt = 0;
        acp.onUpdate = (update) => {
          if (
            !cancelledAt &&
            update.params?.update?.sessionUpdate === "agent_message_chunk"
          ) {
            cancelledAt = Date.now();
            acp.notify("session/cancel", { sessionId });
          }
        };
        out.cancel = await turn(
          acp,
          sessionId,
          `${emailPrompt}\n\nThen write three alternative versions in different tones.`,
        );
        out.cancelLatencyMs = cancelledAt ? Date.now() - cancelledAt : null;
        out.aliveAfterCancel =
          acp.child.exitCode === null && acp.child.signalCode === null;
      }
      out.records = owned.records();
    }
  } catch (error) {
    out.error = String(error);
  } finally {
    out.backpackTargetExists = existsSync(target);
    out.workspaceEntries = readdirSync(workspace);
    out.permissionRequests = acp.permissionRequests;
    out.stderrTail = acp.stderr.slice(-10);
    out.survivors = await acp.close();
    out.keyringProxyLog = keyringLog;
    out.profileTokenNamedFiles = readdirSync(profile, { recursive: true })
      .map(String)
      .filter((name) => /token|cred|secret/i.test(name));
    report(out);
  }
}

try {
  await (command === "inspect"
    ? inspect()
    : command === "login"
      ? login()
      : restricted());
} finally {
  keyringProxyChild?.kill();
}
