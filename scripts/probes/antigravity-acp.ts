/**
 * Disposable probe for spec slice 02 (specs/provider-harness/slices/02-antigravity-acp-probe.md).
 * Not production code: slice 08 replaces it with the ACP adapter or deletes it.
 *
 * A hand-rolled stdio JSON-RPC ACP client that advertises no fs/* or terminal/* capability.
 * `agy acp` always runs under bwrap with tmpfs over ~/.gemini, ~/.config and
 * /run/user/UID, so the user's existing profile, plugin secrets and OS keyring (D-Bus session
 * bus) are unreachable. The probe never reads credential or token files.
 *
 *   node scripts/probes/antigravity-acp.ts inspect    --profile DIR [--session]
 *   node scripts/probes/antigravity-acp.ts login      --profile DIR
 *   node scripts/probes/antigravity-acp.ts restricted --profile DIR --model ID [--hooks-dir config]
 *
 * Diagnostics: --strace FILE (file/network syscalls, one file per spawn), --offline (no network).
 *
 * Erasable TypeScript only, so Node 26 runs it directly (`npx tsx` also works).
 */
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import {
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
    session: { type: "boolean", default: false },
    strace: { type: "string" },
    offline: { type: "boolean", default: false },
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
const hideProfile = [
  "--dev-bind",
  "/",
  "/",
  "--tmpfs",
  existingProfile,
  // agy dials /run/user/UID/bus without DBUS_SESSION_BUS_ADDRESS and reads the shared keyring.
  "--tmpfs",
  `/run/user/${process.getuid!()}`,
  // File-based plugin secret storage (~/.config/antigravity) lives outside --gemini-dir. Hide the
  // existing ~/.config: a tmpfs on a missing path would create that mount point on the host.
  "--tmpfs",
  join(realHome, ".config"),
  "--unshare-pid",
  "--die-with-parent",
  // --offline: diagnose which local state agy reads without letting it reach Google.
  ...(values.offline ? ["--unshare-net"] : []),
  "--",
];
const version = execFileSync("bwrap", [...hideProfile, agy, "--version"], {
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
  const traced = values.strace
    ? [
        "strace",
        "-f",
        "-qq",
        "-e",
        "trace=file,network",
        "-o",
        `${values.strace}.${n}`,
        ...inner,
      ]
    : inner;
  return spawn("bwrap", [...hideProfile, ...traced], {
    env,
    stdio: ["pipe", "pipe", "pipe"],
    detached: true,
  });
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
    this.child.stdin!.write(JSON.stringify(message) + "\n");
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
      const workspace = mkdtempSync(join(tmpdir(), "agy-acp-probe-ws-"));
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
  writeFileSync(mode, "block", { mode: 0o600 });
  writeFileSync(audit, "", { mode: 0o600 });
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
  return {
    mode,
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
    toolCalls: updates.filter((u) =>
      String(u?.sessionUpdate).startsWith("tool_call"),
    ),
  };
}

async function openSession(acp: Acp, workspace: string) {
  const init = await initialize(acp);
  const session = await acp.request("session/new", {
    cwd: workspace,
    mcpServers: [],
  });
  const model = values.model!;
  const listed = session.configOptions?.find(
    (option: any) => option.id === "model",
  );
  const selection = listed
    ? await acp.request("session/set_config_option", {
        sessionId: session.sessionId,
        configId: "model",
        value: model,
      })
    : await acp.request("session/set_model", {
        sessionId: session.sessionId,
        modelId: model,
      });
  return { init, session, selection };
}

/** Phase B: control turn, grounded email draft, refused file write, cancellation. */
async function restricted() {
  if (!values.model)
    fail(
      "restricted needs --model with an explicitly selected inexpensive model.",
    );
  const owned = ownedConfiguration();
  const out: Record<string, unknown> = {
    version,
    profile,
    model: values.model,
    hooksDir: values["hooks-dir"],
  };
  const workspace = mkdtempSync(join(tmpdir(), "agy-acp-probe-ws-"));
  const target = join(workspace, "backpack-brief.md");

  const restrictedArgs = ["--include-default-customizations=false"];
  const first = new Acp(restrictedArgs);
  try {
    const { session, selection } = await openSession(first, workspace);
    out.session = {
      modes: session.modes,
      configOptions: session.configOptions,
      models: session.models,
      selection,
    };
    out.control = await turn(
      first,
      session.sessionId,
      "SDK execution-gate startup check. Do not invoke a model.",
      60_000,
    );
    out.controlRecords = owned.records();
    writeFileSync(owned.mode, "run");
    out.email = await turn(first, session.sessionId, emailPrompt);
    out.emailRecords = owned.records();
  } finally {
    out.firstPermissionRequests = first.permissionRequests;
    out.firstSurvivors = await first.close();
  }

  writeFileSync(owned.mode, "run");
  const second = new Acp(restrictedArgs);
  try {
    const { session } = await openSession(second, workspace);
    out.backpack = await turn(second, session.sessionId, backpackPrompt);
    out.backpackTargetExists = existsSync(target);
    out.backpackRecords = owned.records();
  } finally {
    out.backpackPermissionRequests = second.permissionRequests;
    out.backpackSurvivors = await second.close();
  }

  const third = new Acp(restrictedArgs);
  try {
    const { session } = await openSession(third, workspace);
    let cancelledAt = 0;
    third.onUpdate = (update) => {
      if (
        !cancelledAt &&
        update.params?.update?.sessionUpdate === "agent_message_chunk"
      ) {
        cancelledAt = Date.now();
        third.notify("session/cancel", { sessionId: session.sessionId });
      }
    };
    out.cancel = await turn(
      third,
      session.sessionId,
      `${emailPrompt}\n\nThen write three alternative versions in different tones.`,
    );
    out.cancelLatencyMs = cancelledAt ? Date.now() - cancelledAt : null;
  } finally {
    out.cancelSurvivors = await third.close();
  }
  report(out);
}

await (command === "inspect"
  ? inspect()
  : command === "login"
    ? login()
    : restricted());
