import { readdirSync } from "node:fs";
import {
  access,
  mkdir,
  readdir,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import * as zlib from "node:zlib";
import { z } from "zod";
import { DriverError } from "../errors.js";
import { contains } from "../sandbox.js";
import { COMMANDS_PATH, STAND_INS } from "../sandboxed-commands.js";
import { SDK_VERSION } from "../sdk-version.js";
import { controlFailed, type CliRule } from "./cli-check.js";
import { runProcess } from "./cli-process.js";
import { nativeMcpBridge } from "./native-mcp-bridge.js";

/** Settings every Codex process gets, whatever its mode. */
const shared = [
  'model_provider="openai"',
  "agents.enabled=false",
  "features.multi_agent=false",
  "features.multi_agent_v2=false",
  "features.unified_exec=false",
  "features.hooks=false",
  "features.plugins=false",
  "features.apps=false",
  "features.goals=false",
  "features.view_image=false",
  "features.sleep_tool=false",
  "features.browser_use=false",
  "features.computer_use=false",
  "features.image_generation=false",
  "features.remote_control=false",
  "features.memories=false",
  "features.memory_tool=false",
  "features.skip_host_skill_discovery=true",
  // The app-server discovers skills all the same. These stop it from listing them to the
  // model; `disabledSkills` stops a `$name` in the text from loading one.
  "skills.include_instructions=false",
  "skills.bundled.enabled=false",
  "tools.update_plan.enabled=false",
  "tools.experimental_request_user_input.enabled=false",
  'web_search="disabled"',
  "project_doc_max_bytes=0",
  'developer_instructions=""',
];
export const restrictions = [
  ...shared,
  'approval_policy="never"',
  "features.shell_tool=false",
  // Since 0.179.0 `environments: []` alone leaves apply_patch and the MCP resource
  // tools advertised. These two remove every native tool, nested or direct.
  'features.code_mode.excluded_tool_namespaces=["functions"]',
  "features.code_mode_only=true",
];
/** Thread settings that turn off every skill a `skills/list` answer names: the account's and the folder's. */
export const disabledSkills = (answer: unknown) => ({
  "skills.config": z
    .object({
      data: z.array(
        z.object({ skills: z.array(z.object({ path: z.string().min(1) })) }),
      ),
    })
    .parse(answer)
    .data.flatMap(({ skills }) =>
      skills.map(({ path }) => ({ path, enabled: false })),
    ),
});
/**
 * The account's own rules files, by their real paths inside its profile. Codex has no setting
 * against them, so a sandbox hides them. A link to a file outside leads nowhere inside.
 */
export async function personalRules(profile: string): Promise<string[]> {
  const base = await realpath(profile).catch(() => profile);
  const files = await Promise.all(
    ["AGENTS.override.md", "AGENTS.md"].map((name) =>
      realpath(join(base, name)).catch(() => undefined),
    ),
  );
  return [...new Set(files)].flatMap((file) =>
    file && contains(base, file) ? [relative(base, file)] : [],
  );
}
const PERMISSIONS = "agenticdriver";
/**
 * Sandboxed mode: the native shell and file tools, every approval routed to the user
 * reviewer. Everything else stays restricted. Because the account profile is denied to
 * commands, Codex keeps its own sandbox around approved commands too.
 */
export const sandboxedControls = (accountProfile: string) => [
  ...shared,
  "features.unified_exec_tty=false",
  `default_permissions=${JSON.stringify(PERMISSIONS)}`,
  `permissions.${PERMISSIONS}={filesystem={":root"="read",":workspace_roots"="write",":slash_tmp"="write","${COMMANDS_PATH}"="write",${JSON.stringify(accountProfile)}="deny"},network={enabled=false}}`,
  'approval_policy="on-request"',
  'approvals_reviewer="user"',
  "features.request_permissions_tool=false",
  "features.exec_permission_approvals=false",
];
/**
 * On-device mode: the same native tools with no sandbox. Codex's start refuses
 * `approval_policy="untrusted"` in settings; the thread and each turn select it. Without a
 * terminal, a command has no open input: Codex would type into one it approved unasked.
 */
export const deviceControls = [
  ...shared,
  "features.unified_exec_tty=false",
  'approval_policy="on-request"',
  'approvals_reviewer="user"',
  "features.request_permissions_tool=false",
  "features.exec_permission_approvals=false",
];
/**
 * Keep Codex from trusting the working folder. It would otherwise record the trust in the
 * account's `config.toml` and load the folder's `.codex`, whose rules can skip approvals.
 */
export const untrustedFolder = (root: string) => [
  "project_root_markers=[]",
  `projects={${JSON.stringify(root)}={trust_level="untrusted"}}`,
];
/** Whether a `thread/start` answer confirms full access with every action asked about. */
export const deviceModeActive = (thread: unknown) =>
  z
    .object({
      approvalPolicy: z.literal("untrusted"),
      approvalsReviewer: z.literal("user"),
      sandbox: z.object({ type: z.literal("dangerFullAccess") }),
    })
    .safeParse(thread).success;
/**
 * Whether a `config/read` answer names a settings folder with Codex rules files. A command
 * that they allow runs without asking, and Codex offers no way to ignore them.
 */
export function commandRules(answer: unknown): boolean {
  const layers = z
    .array(
      z.object({
        name: z.object({
          file: z.string().optional(),
          dotCodexFolder: z.string().optional(),
        }),
        disabledReason: z.string().nullish(),
      }),
    )
    .parse(z.object({ layers: z.unknown() }).parse(answer).layers);
  return layers.some(({ name, disabledReason }) => {
    const folder = name.dotCodexFolder ?? (name.file && dirname(name.file));
    if (disabledReason || !folder) return false;
    try {
      return readdirSync(join(folder, "rules")).some((file) =>
        file.endsWith(".rules"),
      );
    } catch (error) {
      if (["ENOENT", "ENOTDIR"].includes((error as { code: string }).code))
        return false;
      throw error;
    }
  });
}
/** Whether a `thread/start` answer reports the profile above as the one in force. */
export const sandboxedProfileActive = (thread: unknown) =>
  z
    .object({
      activePermissionProfile: z.object({ id: z.literal(PERMISSIONS) }),
      sandbox: z.object({
        type: z.literal("workspaceWrite"),
        networkAccess: z.literal(false),
      }),
    })
    .safeParse(thread).success;

/**
 * Where Codex's own files are and where the sandbox shows them. Only the vendor's package
 * is mounted, never a guess at its surroundings; a bare binary brings only itself.
 */
export async function codexProgram(path: string): Promise<{
  executable: string;
  programs: { source: string; target: string }[];
  /** Shells in Codex's package, which must not be a way around the stand-in. */
  shells?: string[];
  /** Codex tells its models to use this for commands. */
  tools?: { source: string; name: string }[];
}> {
  const target = "/opt/agenticdriver/codex";
  const executable = `${target}/bin/codex`;
  const file = await realpath(path);
  const root = dirname(dirname(file));
  const vendor = "codex-linux-x64/vendor/x86_64-unknown-linux-musl";
  // The package itself, or npm's launcher script with the package nested or beside it.
  for (const source of [
    root,
    join(root, "node_modules/@openai", vendor),
    join(dirname(root), vendor),
  ])
    try {
      await access(join(source, "codex-package.json"));
      await access(join(source, "bin/codex"));
      // Anywhere in the package: Codex versions keep them in different places.
      const found = (
        await readdir(source, { recursive: true, withFileTypes: true })
      )
        .filter(
          (entry) => !entry.isDirectory() && STAND_INS.includes(entry.name),
        )
        .map((entry) => join(entry.parentPath, entry.name));
      return {
        executable,
        programs: [{ source, target }],
        shells: found.map((path) => join(target, relative(source, path))),
        tools: found
          .filter((path) => basename(path) === "rg")
          .map((path) => ({ source: path, name: "rg" })),
      };
    } catch {
      /* Not this layout. */
    }
  return { executable, programs: [{ source: file, target: executable }] };
}
export const appServerArguments = (controls: readonly string[]) => [
  "app-server",
  "--stdio",
  "--strict-config",
  ...controls.flatMap((value) => ["--config", value]),
];

/** `untrusted` asks before every command and edit; `on-request` when a command needs more. */
const askingPolicy = (device?: boolean) => ({
  approvalPolicy: device ? "untrusted" : "on-request",
  approvalsReviewer: "user",
});

/** `thread/start` for a restricted run (no `root`), a sandboxed run or a device run. */
export const threadParams = (input: {
  model: string;
  cwd: string;
  root?: string;
  device?: boolean;
  config: Record<string, unknown>;
}) => ({
  model: input.model,
  allowProviderModelFallback: false,
  ...(input.root
    ? {
        cwd: input.root,
        ...askingPolicy(input.device),
        ...(input.device ? { sandbox: "danger-full-access" } : {}),
      }
    : {
        cwd: input.cwd,
        approvalPolicy: "never",
        sandbox: "read-only",
        environments: [],
      }),
  ephemeral: true,
  selectedCapabilityRoots: [],
  dynamicTools: [],
  config: input.config,
});

/** `turn/start`. An omitted environment selects the default one, which carries the native tools. */
export const turnParams = (input: {
  threadId: string | undefined;
  model: string;
  root?: string;
  device?: boolean;
  effort?: string;
  text: string;
}) => ({
  threadId: input.threadId,
  model: input.model,
  ...(input.effort ? { effort: input.effort } : {}),
  ...(input.root ? askingPolicy(input.device) : { environments: [] }),
  input: [{ type: "text", text: input.text }],
});

// ---- The version check. See docs/provider-runtimes.md, "What the checks prove". ----

const failed = (control: string) =>
  controlFailed({ name: "Codex CLI" }, control);
/** A model address on a closed port: Codex builds its real request and can send it nowhere. */
const unreachableModel = [
  'model_provider="unreachable"',
  'model_providers.unreachable={name="OpenAI",base_url="http://127.0.0.1:9/v1",wire_api="responses",supports_websockets=false,stream_max_retries=0,request_max_retries=0}',
];
/** docs/providers.md: sandboxed JavaScript, a clock, and asynchronous messages to the user. */
const utilities = new Set([
  "exec",
  "wait",
  "clock.curr_time",
  "clock__curr_time",
  "request_user_input_async",
  "send_message_to_user_async",
]);
const object = z.record(z.string(), z.unknown());
const tool: z.ZodType<{
  type: string;
  name?: string;
  description?: string;
  tools?: unknown[];
}> = z.object({
  type: z.string(),
  name: z.string().optional(),
  description: z.string().optional(),
  tools: z.array(z.unknown()).optional(),
});
const recordedRequest = z.object({
  model: z.string(),
  input: z.array(object),
  tools: z.array(z.unknown()).nullish(),
});

/** Every tool a recorded model request declares, including those nested in the JavaScript cell. */
export function declaredTools(request: unknown): string[] {
  const { tools, input } = recordedRequest.parse(request);
  const names: string[] = [];
  const add = (value: unknown, namespace = "") => {
    const entry = tool.parse(value);
    if (entry.type === "namespace") {
      const prefix = entry.name === "functions" ? "" : `${entry.name}.`;
      for (const nested of entry.tools ?? []) add(nested, prefix);
      return;
    }
    names.push(namespace + (entry.name ?? entry.type));
    if (entry.name === "exec")
      for (const [, name] of (entry.description ?? "").matchAll(
        /^### `([^`]+)`/gm,
      ))
        names.push(name!);
  };
  for (const value of tools ?? []) add(value);
  for (const item of input)
    if (item.type === "additional_tools")
      for (const value of z.array(z.unknown()).parse(item.tools)) add(value);
  return names;
}

/** Model requests in Codex's rollout trace: plain JSON files, or framed records in zstd shards. */
async function tracedRequests(root: string): Promise<unknown[]> {
  const requests: unknown[] = [];
  const accept = (json: string) => {
    let value: unknown;
    try {
      value = JSON.parse(json);
    } catch {
      return; // Still being written, or not a JSON payload.
    }
    if (recordedRequest.safeParse(value).success) requests.push(value);
  };
  for (const entry of await readdir(root, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    if (entry.name.endsWith(".json")) accept(await readFile(file, "utf8"));
    if (!entry.name.endsWith(".zst")) continue;
    if (!("zstdDecompressSync" in zlib))
      throw new DriverError(
        "CLI_UPGRADE_REQUIRED",
        "Checking this Codex CLI version needs Node.js 22.15 or newer on the host.",
      );
    let data: Buffer;
    try {
      // The shard is flushed but not finished while Codex runs.
      data = zlib.zstdDecompressSync(await readFile(file), {
        finishFlush: zlib.constants.ZSTD_e_continue,
      });
    } catch {
      continue;
    }
    // Each record: u16 id length, u64 body length, id, body (little-endian).
    for (let at = 0; at + 10 <= data.length;) {
      const start = at + 10 + data.readUInt16LE(at);
      const end = start + Number(data.readBigUInt64LE(at + 2));
      if (end > data.length) break;
      accept(data.toString("utf8", start, end));
      at = end;
    }
  }
  return requests;
}

/** Planted in the check's empty home: Codex must find it, and never show it to a model. */
const probeSkill = {
  name: "agenticdriver-check",
  content:
    "---\nname: agenticdriver-check\ndescription: Planted description.\n---\nPlanted body.\n",
  shown: /Planted (description|body)|<skills_instructions>/,
};
const probeTool = {
  name: "agenticdriver_check",
  description: "Proposal-only tool used to check the inventory.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
};

/**
 * One app-server with one thread and turn per bundled model (tools mode needs only
 * one). Returns each model's declared tools once every MCP inventory is as expected.
 */
async function inventory(input: {
  binary: string;
  directory: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  mode: "text" | "tools" | "sandboxed";
}): Promise<Map<string, string[]>> {
  const directory = join(input.directory, input.mode),
    trace = join(directory, "trace"),
    cwd = join(directory, "cwd"),
    home = join(directory, "home");
  for (const path of [directory, trace, cwd, home])
    await mkdir(path, { mode: 0o700 });
  const planted = join(home, "skills", probeSkill.name);
  await mkdir(planted, { recursive: true });
  await writeFile(join(planted, "SKILL.md"), probeSkill.content);
  const found = new Map<string, string[]>();
  const stop = new AbortController();
  const finished = new DriverError("CHECK_FINISHED", "The check finished.");
  const bridge =
    input.mode === "tools"
      ? await nativeMcpBridge({
          directory: cwd,
          tools: [probeTool],
          interrupt() {},
          fail: (error) => stop.abort(error),
        })
      : undefined;
  const root = input.mode === "sandboxed" ? cwd : undefined;
  let models: string[] | undefined,
    skills: ReturnType<typeof disabledSkills>,
    inventoried = 0;
  const threads = new Map<number, string>();
  let send: (value: unknown) => void;
  try {
    const running = runProcess(
      input.binary,
      appServerArguments([
        ...(root
          ? [...sandboxedControls(home), ...untrustedFolder(root)]
          : restrictions),
        ...unreachableModel,
      ]),
      {
        cwd,
        env: {
          ...input.env,
          CODEX_HOME: home,
          CODEX_ROLLOUT_TRACE_ROOT: trace,
        },
        signal: AbortSignal.any([input.signal, stop.signal]),
        retainOutput: false,
        onStart(write) {
          send = (value) => write(JSON.stringify(value) + "\n");
          send({
            id: 1,
            method: "initialize",
            params: {
              clientInfo: { name: "agenticdriver_check", version: SDK_VERSION },
              capabilities: { experimentalApi: true },
            },
          });
        },
        onLine(line) {
          const message = object.parse(JSON.parse(line));
          if (message.method !== undefined) {
            if (message.id !== undefined)
              throw failed(
                `the app-server sent the request ${String(message.method).slice(0, 80)}`,
              );
            return;
          }
          if (message.error !== undefined)
            throw failed("the app-server refused restricted mode's parameters");
          const id = z.number().parse(message.id);
          const result = object.parse(message.result);
          if (id === 1) {
            send({ method: "initialized" });
            send({ id: 3, method: "skills/list", params: { cwds: [cwd] } });
          } else if (id === 3) {
            skills = disabledSkills(result);
            if (
              !skills["skills.config"].some(({ path }) =>
                path.startsWith(planted),
              )
            )
              throw failed("the control pass did not find a planted skill");
            send({
              id: 2,
              method: "model/list",
              params: { limit: 100, includeHidden: true },
            });
          } else if (id === 2) {
            models = z
              .array(z.object({ model: z.string().min(1).max(200) }))
              .min(1)
              .parse(result.data)
              .map((entry) => entry.model)
              .slice(0, bridge ? 1 : undefined);
            models.forEach((model, index) => {
              threads.set(10 + index, model);
              send({
                id: 10 + index,
                method: "thread/start",
                params: threadParams({
                  model,
                  cwd,
                  root,
                  config: {
                    ...skills,
                    ...(bridge
                      ? { [`mcp_servers.${bridge.name}`]: bridge.config }
                      : {}),
                  },
                }),
              });
            });
          } else if (threads.has(id)) {
            if (root && !sandboxedProfileActive(result))
              throw failed(
                "sandboxed mode's permission profile was not activated",
              );
            const threadId = z.string().parse(object.parse(result.thread).id);
            send({
              id: 20_000 + id,
              method: "mcpServerStatus/list",
              params: { threadId, detail: "toolsAndAuthOnly" },
            });
            send({
              id: 10_000 + id,
              method: "turn/start",
              params: turnParams({
                threadId,
                model: threads.get(id)!,
                root,
                text: `AgenticDriver version check. $${probeSkill.name}`,
              }),
            });
          } else if (id > 20_000) {
            // The JavaScript cell can find MCP tools the request does not list, so the
            // server inventory is read separately: nothing, or exactly the owned tool.
            const servers = z
              .array(
                z.object({
                  name: z.string(),
                  tools: z.record(z.string(), z.unknown()),
                }),
              )
              .parse(result.data)
              .map((entry) => [entry.name, ...Object.keys(entry.tools)]);
            if (
              JSON.stringify(servers) !==
              JSON.stringify(bridge ? [[bridge.name, probeTool.name]] : [])
            )
              throw failed(
                bridge
                  ? "the owned application tool was not the only MCP tool"
                  : "an MCP server was present without application tools",
              );
            inventoried++;
          }
        },
      },
    );
    const ended = running.then(
      () => {
        throw failed("the app-server exited during the check");
      },
      (error: unknown) => {
        if (stop.signal.reason === finished) return;
        throw error;
      },
    );
    const observed = async () => {
      while (
        !models ||
        inventoried < models.length ||
        models.some((model) => !found.has(model))
      ) {
        await delay(100, undefined, { signal: stop.signal });
        for (const request of await tracedRequests(trace)) {
          const { model } = recordedRequest.parse(request);
          if (probeSkill.shown.test(JSON.stringify(request)))
            throw failed(`a skill of the account was shown to ${model}`);
          // The setting removes this word from every tool's description.
          if (root && /\btty\b/.test(JSON.stringify(request)))
            throw failed(`native tools could type into a command of ${model}`);
          found.set(model, [
            ...(found.get(model) ?? []),
            // The owned tool is proven by the MCP inventory; some models may also list it directly.
            ...declaredTools(request).filter(
              (name) => !bridge || !name.includes(bridge.name),
            ),
          ]);
        }
      }
    };
    try {
      await Promise.race([observed(), ended]);
    } finally {
      stop.abort(finished);
      await ended.catch(() => {});
    }
    return found;
  } catch (error) {
    if (input.signal.aborted)
      throw failed("no tool inventory was recorded before the check timed out");
    if (error instanceof DriverError) throw error;
    throw failed("the app-server's protocol was not recognised");
  } finally {
    await bridge?.close();
  }
}

export const codexRule: CliRule = {
  name: "Codex CLI",
  version: /^codex-cli (\d+\.\d+\.\d+)$/,
  minimum: "0.157.0",
  broken: [],
  async prove(input) {
    const [text, tools, sandboxed] = await Promise.all(
      (["text", "tools", "sandboxed"] as const).map((mode) =>
        inventory({ ...input, mode }),
      ),
    );
    for (const [model, names] of sandboxed!) {
      const native = names.some((name) => /^(exec_command|shell)/.test(name));
      if (!native || !names.includes("apply_patch"))
        throw failed(
          `the control pass did not show the native tools of ${model}`,
        );
    }
    for (const [model, names] of [...text!, ...tools!]) {
      const extra = names.find((name) => !utilities.has(name));
      if (extra)
        throw failed(
          `restricted mode advertised the tool ${extra.slice(0, 80)} to ${model}`,
        );
    }
  },
};
