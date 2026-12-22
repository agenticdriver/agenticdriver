import { access, realpath } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import { z } from "zod";
import { DriverError } from "../errors.js";
import { SDK_VERSION } from "../sdk-version.js";
import type {
  ProviderAdapter,
  ProviderContext,
  ProviderRequest,
  ProviderTurn,
  Usage,
} from "../types.js";
import { cliEnvironment, runProcess } from "./cli-process.js";
import { controlFailed, type CliRule } from "./cli-check.js";
import { acpEntry, type AcpRegistryEntry } from "./acp-registry.js";
import {
  antigravityRestrictedRun,
  antigravitySignInSandbox,
} from "./acp-antigravity.js";

/**
 * Generic Agent Client Protocol (version 1) client and restricted-mode adapter.
 * Line-delimited JSON-RPC 2.0 over the agent's stdio, hand-rolled like
 * `codex-app-server.ts`. The client advertises no `fs/*` or `terminal/*` capability,
 * refuses every permission request and treats any native tool step as a policy
 * violation. Per-agent behaviour comes from a data-only registry entry and the
 * policy it names.
 */
export const ACP_PROTOCOL_VERSION = 1;
const maxMessageBytes = 1_000_000;
const maxPending = 8;
/** What this client supports: nothing the agent could use to touch the host. */
export const clientCapabilities = {
  fs: { readTextFile: false, writeTextFile: false },
  terminal: false,
} as const;
const controlPrompt =
  "SDK execution-gate startup check. Do not invoke a model.";

const invalid = () =>
  new DriverError(
    "INVALID_CLI_OUTPUT",
    "The agent returned an invalid protocol message.",
  );
const policy = () =>
  new DriverError(
    "CLI_POLICY_VIOLATION",
    "The agent attempted an operation outside its application context policy.",
  );

const id = z.union([z.number().int(), z.string().min(1).max(128)]);
const rpcError = z.object({
  code: z.number().int(),
  message: z.string().max(4096),
  data: z.unknown().optional(),
});
const envelope = z
  .object({
    jsonrpc: z.literal("2.0"),
    id: id.optional(),
    method: z.string().min(1).max(200).optional(),
    params: z.unknown().optional(),
    result: z.unknown().optional(),
    error: rpcError.optional(),
  })
  .strict();
export type AcpMessage =
  | {
      kind: "response";
      id: number;
      result?: unknown;
      error?: z.infer<typeof rpcError>;
    }
  | { kind: "request"; id: string | number; method: string; params: unknown }
  | { kind: "notification"; method: string; params: unknown };

/** Decode one stdout line. Anything that is not a well-formed JSON-RPC 2.0 message is invalid. */
export function decodeAcpLine(line: string): AcpMessage {
  if (Buffer.byteLength(line) > maxMessageBytes) throw invalid();
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw invalid();
  }
  const parsed = envelope.safeParse(value);
  if (!parsed.success) throw invalid();
  const message = parsed.data;
  if (message.method !== undefined) {
    if (message.result !== undefined || message.error !== undefined)
      throw invalid();
    return message.id === undefined
      ? { kind: "notification", method: message.method, params: message.params }
      : {
          kind: "request",
          id: message.id,
          method: message.method,
          params: message.params,
        };
  }
  // The client only issues integer ids, so a response must carry one.
  if (
    typeof message.id !== "number" ||
    (message.result === undefined) === (message.error === undefined)
  )
    throw invalid();
  return message.error
    ? { kind: "response", id: message.id, error: message.error }
    : { kind: "response", id: message.id, result: message.result };
}

export class AcpRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

export interface AcpHandlers {
  /** Answer an agent request with `reply`, or throw to refuse it and fail the connection. */
  request(
    method: string,
    params: unknown,
    reply: (result: unknown) => void,
  ): void;
  notification(method: string, params: unknown): void;
}

/**
 * Request/response correlation over one connection. Ids are issued once and settled once;
 * an unknown or repeated response id fails the connection. Agent requests and
 * notifications go to the handlers; a handler that throws fails the connection.
 */
export class AcpRpc {
  private next = 1;
  private readonly pending = new Map<
    number,
    { resolve(value: unknown): void; reject(error: Error): void }
  >();
  private failure: Error | undefined;

  constructor(
    private readonly write: (line: string) => void,
    private readonly handlers: AcpHandlers,
  ) {}

  request(method: string, params: unknown): Promise<unknown> {
    if (this.failure) return Promise.reject(this.failure);
    if (this.pending.size >= maxPending) return Promise.reject(invalid());
    const requestId = this.next++;
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, { resolve, reject });
      this.send({ jsonrpc: "2.0", id: requestId, method, params });
    });
  }

  notify(method: string, params: unknown) {
    if (!this.failure) this.send({ jsonrpc: "2.0", method, params });
  }

  /** Feed one stdout line. Throws on any protocol fault so the process owner stops the agent. */
  receive(line: string) {
    const message = decodeAcpLine(line);
    if (message.kind === "response") {
      const waiter = this.pending.get(message.id);
      if (!waiter) throw invalid();
      this.pending.delete(message.id);
      if (message.error)
        waiter.reject(
          new AcpRpcError(message.error.code, message.error.message),
        );
      else waiter.resolve(message.result);
    } else if (message.kind === "request") {
      let replied = false;
      const reply = (result: unknown) => {
        if (replied) throw invalid();
        replied = true;
        this.send({ jsonrpc: "2.0", id: message.id, result });
      };
      try {
        this.handlers.request(message.method, message.params, reply);
        if (!replied) throw invalid();
      } catch (error) {
        // Answer before failing so the agent never waits on a dead request.
        if (!replied)
          this.send({
            jsonrpc: "2.0",
            id: message.id,
            error: {
              code: -32601,
              message: "This client does not support that operation.",
            },
          });
        throw error;
      }
    } else this.handlers.notification(message.method, message.params);
  }

  /** Reject every open request; later requests fail at once. */
  close(error: Error) {
    this.failure ??= error;
    for (const waiter of this.pending.values()) waiter.reject(this.failure);
    this.pending.clear();
  }

  private send(message: unknown) {
    this.write(JSON.stringify(message) + "\n");
  }
}

/**
 * Restricted-mode answer to `session/request_permission`: the single-use reject option,
 * or `cancelled` when there is none. Never an allow option and never a persistent reject.
 */
export function refusePermission(params: unknown) {
  const options = z
    .object({
      options: z
        .array(
          z.object({ optionId: z.string().min(1).max(200), kind: z.string() }),
        )
        .max(32),
    })
    .safeParse(params);
  const reject = options.success
    ? options.data.options.find((option) => option.kind === "reject_once")
    : undefined;
  return {
    outcome: reject
      ? { outcome: "selected" as const, optionId: reject.optionId }
      : { outcome: "cancelled" as const },
  };
}

/** Restricted-mode server-to-client request dispatch. Every request fails the run. */
export function restrictedRequest(
  method: string,
  params: unknown,
  reply: (result: unknown) => void,
): never {
  if (method === "session/request_permission") reply(refusePermission(params));
  // fs/* and terminal/* were never advertised; anything else is unknown.
  throw policy();
}

const usageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  thoughtTokens: z.number().int().nonnegative().optional(),
  cachedReadTokens: z.number().int().nonnegative().optional(),
});
export function acpUsage(value: unknown): Usage {
  const usage = usageSchema.parse(value);
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    ...(usage.thoughtTokens !== undefined
      ? { reasoningTokens: usage.thoughtTokens }
      : {}),
    ...(usage.cachedReadTokens !== undefined
      ? { cachedInputTokens: usage.cachedReadTokens }
      : {}),
  };
}

export type AcpUpdate =
  | { kind: "text"; text: string }
  | { kind: "thought" }
  | { kind: "turn-usage"; usage: Usage }
  | { kind: "commands"; names: string[] }
  | { kind: "ignored" };

/**
 * Classify one `session/update` for a restricted run. Only the update kinds probe 02
 * observed without tools are allowed. Any `tool_call` or `tool_call_update` is a
 * violation, even a denied one: agy surfaces a hook-denied proposal as `tool_call`
 * then `tool_call_update(failed)`. Plans, mode changes and unknown kinds fail closed.
 */
export function classifySessionUpdate(
  params: unknown,
  sessionId: string,
): AcpUpdate {
  const parsed = z
    .object({
      sessionId: z.string(),
      update: z.object({ sessionUpdate: z.string() }).passthrough(),
    })
    .safeParse(params);
  if (!parsed.success || parsed.data.sessionId !== sessionId) throw invalid();
  const update = parsed.data.update;
  switch (update.sessionUpdate) {
    case "agent_message_chunk": {
      const content = z
        .object({ type: z.literal("text"), text: z.string() })
        .safeParse(update.content);
      if (!content.success) throw policy();
      return { kind: "text", text: content.data.text };
    }
    case "agent_thought_chunk":
      return { kind: "thought" };
    case "usage_update": {
      const turn = z
        .object({
          _meta: z
            .object({
              antigravity: z.object({ turnUsage: z.unknown() }).passthrough(),
            })
            .passthrough(),
        })
        .safeParse(update);
      return turn.success
        ? {
            kind: "turn-usage",
            usage: acpUsage(turn.data._meta.antigravity.turnUsage),
          }
        : { kind: "ignored" };
    }
    case "available_commands_update": {
      const commands = z
        .array(z.object({ name: z.string().max(200) }).passthrough())
        .max(200)
        .safeParse(update.availableCommands);
      if (!commands.success) throw invalid();
      return { kind: "commands", names: commands.data.map((c) => c.name) };
    }
    case "config_option_update":
    case "session_info_update":
      return { kind: "ignored" };
    default:
      throw policy();
  }
}

/**
 * The agent's environment: the host allowlist narrowed to the entry's variables, the
 * entry's fixed values, the profile, and at most one credential, from an `env_var` method.
 */
export function acpEnvironment(
  entry: AcpRegistryEntry,
  profile: string,
  credential?: { method: string; value: string },
): NodeJS.ProcessEnv {
  const allowed = new Set(entry.environment);
  const env: NodeJS.ProcessEnv = Object.fromEntries(
    Object.entries(cliEnvironment()).filter(([key]) => allowed.has(key)),
  );
  Object.assign(env, entry.fixedEnvironment);
  if (entry.profileEnvironment) env[entry.profileEnvironment] = profile;
  if (credential) {
    const method = entry.authMethods.find((m) => m.id === credential.method);
    if (method?.type !== "env_var" || !credential.value)
      throw new DriverError(
        "INVALID_CONFIG",
        "This agent has no such credential method.",
      );
    env[method.variable] = credential.value;
  }
  return env;
}

/** Resolve the entry's executable: an explicit absolute path, or the host PATH. */
export async function acpExecutable(entry: AcpRegistryEntry, binary?: string) {
  if (binary && !isAbsolute(binary))
    throw new DriverError(
      "INVALID_CONFIG",
      "Use an absolute agent executable path.",
    );
  const candidates = binary
    ? [binary]
    : isAbsolute(entry.launch.binary)
      ? [entry.launch.binary]
      : (process.env.PATH ?? "")
          .split(delimiter)
          .filter(Boolean)
          .map((part) => join(part, entry.launch.binary));
  for (const path of candidates) {
    try {
      await access(path);
      return await realpath(path);
    } catch {
      /* Continue trusted host PATH discovery. */
    }
  }
  throw new DriverError(
    "CLI_UNAVAILABLE",
    `Install the qualified ${entry.name} CLI on this host.`,
  );
}

export function acpPlatformSupported(entry: AcpRegistryEntry) {
  return entry.platforms.includes(
    `${process.platform}-${process.arch}` as "linux-x64",
  );
}

/** The code each registry `policy` name refers to. */
export const acpPolicies = {
  "antigravity-owned-hooks": {
    restrictedRun: antigravityRestrictedRun,
    signInSandbox: antigravitySignInSandbox,
  },
} satisfies Record<AcpRegistryEntry["policy"], unknown>;
type RestrictedRun = Awaited<
  ReturnType<(typeof acpPolicies)[AcpRegistryEntry["policy"]]["restrictedRun"]>
>;

/** Check the exact version inside the policy's sandbox. */
export async function acpVersion(
  entry: AcpRegistryEntry,
  sandbox: { command: string; prefix: string[] },
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
) {
  const version = await runProcess(
    sandbox.command,
    [...sandbox.prefix, "--version"],
    {
      env,
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    },
  );
  if (version.trim() !== entry.version)
    throw new DriverError(
      "CLI_UPGRADE_REQUIRED",
      `Use the qualified ${entry.name} CLI ${entry.version}.`,
    );
}

/** The agent's launch arguments for one private profile. */
export function acpArguments(
  entry: AcpRegistryEntry,
  sandbox: { prefix: string[] },
  profile: string,
  extra: string[] = [],
) {
  return [
    ...sandbox.prefix,
    ...entry.launch.args,
    entry.profileArgument,
    profile,
    ...extra,
  ];
}

export interface AcpLaunch {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

/**
 * Run one agent process for the duration of `flow`. The process group is torn down by
 * `runProcess` when the flow settles, the caller aborts, or the agent breaks protocol.
 */
export async function withAcpProcess<T>(
  launch: AcpLaunch,
  signal: AbortSignal,
  handlers: AcpHandlers & { stderr?(line: string): void },
  flow: (rpc: AcpRpc) => Promise<T>,
): Promise<T> {
  const finished = new DriverError("ACP_FINISHED", "The agent session ended.");
  const stop = new AbortController();
  let rpc!: AcpRpc;
  const done = runProcess(launch.command, launch.args, {
    env: launch.env,
    signal: AbortSignal.any([signal, stop.signal]),
    retainOutput: false,
    onStart(write) {
      rpc = new AcpRpc(write, handlers);
    },
    onLine: (line) => rpc.receive(line),
    ...(handlers.stderr ? { onStderrLine: handlers.stderr } : {}),
  });
  const ended = done.then(
    () => {
      throw new DriverError(
        "INCOMPLETE_STREAM",
        "The agent exited before the session finished.",
      );
    },
    (error: unknown) => {
      throw error;
    },
  );
  ended.catch((error: Error) => rpc.close(error));
  try {
    return await Promise.race([flow(rpc), ended]);
  } catch (error) {
    if (error instanceof AcpRpcError || error instanceof z.ZodError) {
      // A process fault explains a rejected request better than the request itself.
      const fault = await Promise.race([
        ended.catch((cause: unknown) => cause),
        new Promise((resolve) => setTimeout(resolve, 50, undefined)),
      ]);
      if (fault instanceof DriverError) throw fault;
      throw error instanceof z.ZodError ? invalid() : error;
    }
    throw error;
  } finally {
    stop.abort(finished);
    await done.catch(() => {});
  }
}

const initializeResult = z
  .object({
    protocolVersion: z.literal(ACP_PROTOCOL_VERSION),
    agentInfo: z
      .object({ name: z.string().max(200), version: z.string().max(80) })
      .passthrough(),
    authMethods: z
      .array(
        z
          .object({
            id: z.string().min(1).max(80),
            type: z.string().max(40).optional(),
          })
          .passthrough(),
      )
      .max(32)
      .default([]),
  })
  .passthrough();

/** `initialize` only. Checks the protocol version and the agent's exact version. */
export async function acpInitialize(rpc: AcpRpc, entry: AcpRegistryEntry) {
  const result = initializeResult.parse(
    await rpc.request("initialize", {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientCapabilities,
      clientInfo: { name: "agenticdriver", version: SDK_VERSION },
    }),
  );
  if (result.agentInfo.version !== entry.version)
    throw new DriverError(
      "CLI_UPGRADE_REQUIRED",
      `Use the qualified ${entry.name} CLI ${entry.version}.`,
    );
  return result;
}

/**
 * Account-free handshake: `initialize` and nothing else, so it can never open a session
 * or reach the account. Used to record what an agent advertises.
 */
export function acpHandshake(
  launch: AcpLaunch,
  entry: AcpRegistryEntry,
  signal: AbortSignal,
) {
  return withAcpProcess(
    launch,
    signal,
    { request: restrictedRequest, notification() {} },
    (rpc) => acpInitialize(rpc, entry),
  );
}

/**
 * The managed copy's check (docs/provider-runtimes.md): the version and `initialize`,
 * inside the sandbox that hides the keyring. The adapter's own exact pin stays until its
 * real gate passes on a newer version.
 */
export const antigravityRule: CliRule = {
  name: "Antigravity",
  version: /^(\d+\.\d+\.\d+)$/,
  minimum: acpEntry("antigravity").version,
  broken: [],
  sandbox: antigravitySignInSandbox,
  async prove({ binary, version, directory, env, signal }) {
    const entry = { ...acpEntry("antigravity"), version };
    const sandbox = await antigravitySignInSandbox(binary, directory);
    try {
      await acpHandshake(
        {
          command: sandbox.command,
          args: acpArguments(entry, sandbox, directory),
          env: { ...env, ...entry.fixedEnvironment, GEMINI_HOME: directory },
        },
        entry,
        signal,
      );
    } catch {
      throw controlFailed(
        antigravityRule,
        "ACP initialize did not return protocol version 1 and this version",
      );
    } finally {
      await sandbox.close();
    }
  },
};

const configOptions = z
  .array(
    z
      .object({
        id: z.string(),
        currentValue: z.string().optional(),
        options: z
          .array(z.object({ value: z.string() }).passthrough())
          .max(200)
          .optional(),
      })
      .passthrough(),
  )
  .max(32);

/** Select one config value and confirm the agent reports it as current. No fallback. */
async function select(
  rpc: AcpRpc,
  sessionId: string,
  listed: z.infer<typeof configOptions>,
  configId: string,
  value: string,
) {
  const option = listed.find((candidate) => candidate.id === configId);
  if (!option?.options?.some((entry) => entry.value === value))
    throw new DriverError(
      "UNSUPPORTED_MODEL",
      "The explicitly selected agent model or level is unavailable.",
    );
  const response = z.object({ configOptions }).parse(
    await rpc.request("session/set_config_option", {
      sessionId,
      configId,
      value,
    }),
  );
  if (
    response.configOptions.find((c) => c.id === configId)?.currentValue !==
    value
  )
    throw policy();
  return response.configOptions;
}

const sessionResult = z
  .object({
    sessionId: z.string().min(1).max(200),
    configOptions,
    _meta: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

/** `session/new` with no MCP servers. An authentication error means the profile is signed out. */
async function newSession(rpc: AcpRpc, entry: AcpRegistryEntry, cwd: string) {
  return sessionResult.parse(
    await rpc
      .request("session/new", { cwd, mcpServers: [] })
      .catch((error: unknown) => {
        if (error instanceof AcpRpcError && error.code === -32000)
          throw new DriverError(
            "CLI_AUTH_REQUIRED",
            `Sign in through the official ${entry.name} CLI in the selected private profile.`,
          );
        throw error;
      }),
  );
}

/**
 * Confirm a profile is signed in: `initialize` and `session/new` under the restricted
 * policy, with no prompt. Reports the plan the agent names, when it names one.
 */
export async function acpVerifyAccount(
  entry: AcpRegistryEntry,
  binary: string,
  profile: string,
  signal: AbortSignal,
  hook?: string,
) {
  const run = await acpPolicies[entry.policy].restrictedRun({
    binary,
    profile,
    version: entry.version,
    ...(hook ? { hook } : {}),
  });
  try {
    const env = acpEnvironment(entry, profile);
    await acpVersion(entry, run, env, signal);
    let sessionId: string | undefined;
    const session = await withAcpProcess(
      { command: run.command, args: acpArguments(entry, run, profile), env },
      signal,
      {
        request: restrictedRequest,
        notification(method, params) {
          if (method !== "session/update") throw invalid();
          // Session setup may advertise commands or options; nothing else is allowed.
          if (sessionId) classifySessionUpdate(params, sessionId);
        },
      },
      async (rpc) => {
        await acpInitialize(rpc, entry);
        const result = await newSession(rpc, entry, run.workspace);
        sessionId = result.sessionId;
        return result;
      },
    );
    const tier = z
      .object({
        antigravity: z
          .object({ tier: z.string().min(1).max(80) })
          .passthrough(),
      })
      .safeParse(session._meta);
    return {
      email: null,
      plan: tier.success ? tier.data.antigravity.tier : "unknown",
    };
  } finally {
    await run.close();
  }
}

/** The application prompt. A JSON envelope, so it can never start a `/` slash command. */
export function applicationPrompt(request: ProviderRequest) {
  const text = JSON.stringify({
    instructions: request.instructions,
    messages: request.messages,
  });
  if (text.trimStart().startsWith("/")) throw policy();
  return text;
}

export interface AcpProviderOptions {
  entry: AcpRegistryEntry;
  id?: string;
  name?: string;
  /** Absolute executable path; otherwise the entry's binary on the host PATH. */
  binary?: string;
  /** Private per-account profile passed through the entry's profile argument. */
  accountDirectory: string;
  models?: string[];
  /** Explicit thinking level, for agents that list one (`thought_level`). */
  thoughtLevel?: string;
  /** Host-resolved secret for an `env_var` method. */
  credential?: { method: string; value: string };
  /** Compiled hook location; tests point it at the source file. */
  hook?: string;
}

/** Restricted-mode ACP adapter. Not yet wired into host config: Antigravity's live owner is still `antigravity.ts`. */
export function acp(options: AcpProviderOptions): ProviderAdapter {
  const { entry } = options;
  return {
    usageSource: "cli-report",
    info: {
      id: options.id ?? entry.id,
      name: options.name ?? entry.name,
      vendor: entry.id,
      authMode: "cli-session",
      models: options.models,
      capabilities: {
        tools: false,
        textStreaming: true,
        historyContinuation: true,
        nativeContinuation: false,
      },
      ...(entry.usageStatId ? { usageStatId: entry.usageStatId } : {}),
    },
    async complete(request, context) {
      if (request.tools.length)
        throw new DriverError(
          "UNSUPPORTED_TOOLS",
          `${entry.name} supports text execution only.`,
        );
      if (request.workspace)
        throw new DriverError(
          "WORKSPACE_UNAVAILABLE",
          `${entry.name} workspace mode is not available.`,
        );
      if (options.models && !options.models.includes(request.model))
        throw new DriverError(
          "UNSUPPORTED_MODEL",
          "The explicitly selected agent model is unavailable.",
        );
      if (!acpPlatformSupported(entry))
        throw new DriverError(
          "UNSUPPORTED_PLATFORM",
          `${entry.name}'s owned native gate requires qualified Linux x64 and Bubblewrap.`,
        );
      const binary = await acpExecutable(entry, options.binary);
      const run = await acpPolicies[entry.policy].restrictedRun({
        binary,
        profile: options.accountDirectory,
        version: entry.version,
        ...(options.hook ? { hook: options.hook } : {}),
      });
      try {
        const env = acpEnvironment(
          entry,
          options.accountDirectory,
          options.credential,
        );
        await acpVersion(entry, run, env, context.signal);
        return await restrictedTurn(
          {
            command: run.command,
            args: acpArguments(entry, run, options.accountDirectory),
            env,
          },
          entry,
          run,
          request,
          context,
          options.thoughtLevel,
        );
      } finally {
        await run.close();
      }
    },
  };
}

async function restrictedTurn(
  launch: AcpLaunch,
  entry: AcpRegistryEntry,
  run: RestrictedRun,
  request: ProviderRequest,
  context: ProviderContext,
  thoughtLevel?: string,
): Promise<ProviderTurn> {
  let sessionId: string | undefined;
  let phase: "setup" | "control" | "application" = "setup";
  let text = "";
  let turnUsage: Usage | undefined;
  // Updates read before the session/new response settles wait here, bounded.
  const early: unknown[] = [];
  const update = (params: unknown) => {
    const value = classifySessionUpdate(params, sessionId!);
    if (value.kind === "text") {
      if (phase !== "application") throw policy();
      text += value.text;
      context.emitText(value.text);
      context.reportProgress();
    } else if (value.kind === "thought") {
      if (phase !== "application") throw policy();
      context.reportProgress();
    } else if (value.kind === "turn-usage") turnUsage = value.usage;
  };
  const internal = new AbortController();
  let cancelled = false;
  return withAcpProcess(
    launch,
    internal.signal,
    {
      request: restrictedRequest,
      notification(method, params) {
        if (method !== "session/update") throw invalid();
        if (sessionId) update(params);
        else if (early.push(params) > 64) throw invalid();
      },
    },
    async (rpc) => {
      // Cancellation: ask the agent to stop, give it a second, then the group is killed.
      const cancel = () => {
        cancelled = true;
        if (sessionId) rpc.notify("session/cancel", { sessionId });
        setTimeout(
          () =>
            internal.abort(
              new DriverError("CANCELLED", "The run was cancelled."),
            ),
          1_000,
        ).unref();
      };
      context.signal.addEventListener("abort", cancel, { once: true });
      try {
        context.signal.throwIfAborted();
        await acpInitialize(rpc, entry);
        const session = await newSession(rpc, entry, run.workspace);
        sessionId = session.sessionId;
        for (const params of early.splice(0)) update(params);
        let listed = await select(
          rpc,
          sessionId,
          session.configOptions,
          "model",
          request.model,
        );
        if (thoughtLevel)
          listed = await select(
            rpc,
            sessionId,
            listed,
            "thought_level",
            thoughtLevel,
          );
        // Restricted runs keep the agent's default mode; plan or auto modes are not qualified.
        const mode = listed.find((c) => c.id === "mode");
        if (mode && mode.currentValue !== "default") throw policy();
        const prompt = (value: string) =>
          rpc
            .request("session/prompt", {
              sessionId,
              prompt: [{ type: "text", text: value }],
            })
            .then((value) =>
              z
                .object({
                  stopReason: z.string(),
                  usage: z.unknown().optional(),
                })
                .parse(value),
            );
        phase = "control";
        const control = await prompt(controlPrompt);
        run.verifyControl({
          stopReason: control.stopReason,
          text,
          usageReported: control.usage !== undefined || turnUsage !== undefined,
        });
        run.allowApplication();
        phase = "application";
        const answer = await prompt(applicationPrompt(request));
        if (cancelled || answer.stopReason === "cancelled")
          throw new DriverError("CANCELLED", "The run was cancelled.");
        if (!["end_turn", "max_tokens"].includes(answer.stopReason))
          throw policy();
        run.verifyApplication();
        const usage =
          answer.usage !== undefined ? acpUsage(answer.usage) : turnUsage;
        return {
          text,
          ...(usage ? { usage } : {}),
          finishReason:
            answer.stopReason === "max_tokens"
              ? ("length" as const)
              : ("stop" as const),
        };
      } finally {
        context.signal.removeEventListener("abort", cancel);
      }
    },
  ).catch((error: unknown) => {
    if (cancelled) throw new DriverError("CANCELLED", "The run was cancelled.");
    throw error;
  });
}
