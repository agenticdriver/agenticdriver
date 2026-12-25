import { mkdtemp, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { DriverError } from "../errors.js";
import { openSandbox, type Sandbox } from "../sandbox.js";
import { SDK_VERSION } from "../sdk-version.js";
import type {
  ProviderAdapter,
  ProviderTurn,
  Usage,
  ProviderConnectionMetadata,
} from "../types.js";
import type { CodexProviderOptions } from "./local-cli.js";
import { checkedCli } from "./cli-check.js";
import { cliEnvironment, runProcess } from "./cli-process.js";
import { codexCliFailure, codexLimitReset } from "./codex-cli-errors.js";
import {
  appServerArguments,
  codexProgram,
  codexRule,
  commandRules,
  deviceControls,
  deviceModeActive,
  disabledSkills,
  personalRules,
  restrictions,
  sandboxedControls,
  sandboxedProfileActive,
  threadParams,
  turnParams,
  untrustedFolder,
} from "./codex-controls.js";
import { nativeMcpBridge } from "./native-mcp-bridge.js";
import { cliVersion, codexAccount } from "./connection-metadata.js";
import { codexHistory } from "./codex-history.js";
import {
  codexPermission,
  fileChangePaths,
  isCodexApprovalMethod,
} from "./codex-approvals.js";

const object = z.record(z.string(), z.unknown());
const failure = (value: unknown, resetsAt?: string) =>
  codexCliFailure(value, resetsAt) ??
  new DriverError("CLI_FAILED", "Codex failed to complete the request.");
const invalid = () =>
  new DriverError(
    "INVALID_CLI_OUTPUT",
    "Codex returned an invalid protocol message.",
  );
const policy = () =>
  new DriverError(
    "CLI_POLICY_VIOLATION",
    "Codex requested an operation outside its application context policy.",
  );
const counts = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative(),
  reasoningOutputTokens: z.number().int().nonnegative().optional(),
});

/** All a ChatGPT sign-in needs: model requests, and Codex refreshing its own token. */
const signInHost = "auth.openai.com";
const codexHosts = ["chatgpt.com", signInHost];

/** Read native catalog metadata in a separate process; never start a thread or turn. */
async function inspectModels(
  binary: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
  signal: AbortSignal,
) {
  const pageSchema = z.object({
    data: z
      .array(
        z.object({
          model: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/\[\]-]{0,199}$/),
        }),
      )
      .max(1000),
    nextCursor: z.string().min(1).max(4096).nullable(),
  });
  const models = new Set<string>();
  const cursors = new Set<string>();
  let requestId = 1,
    pages = 0;
  let account: ProviderConnectionMetadata["account"];
  let result:
    | {
        models: string[];
        complete: boolean;
        account?: ProviderConnectionMetadata["account"];
      }
    | undefined;
  let send: (message: unknown) => void, end: () => void;
  const page = (cursor?: string) =>
    send({
      id: ++requestId,
      method: "model/list",
      params: {
        limit: 100,
        includeHidden: true,
        ...(cursor ? { cursor } : {}),
      },
    });
  await runProcess(binary, appServerArguments(restrictions), {
    env,
    cwd,
    signal,
    retainOutput: false,
    onStart(write, close) {
      send = (value) => write(JSON.stringify(value) + "\n");
      end = close;
      send({
        id: requestId,
        method: "initialize",
        params: {
          clientInfo: { name: "agenticdriver_catalog", version: SDK_VERSION },
        },
      });
    },
    onLine(line) {
      const message = object.parse(JSON.parse(line));
      if (message.method !== undefined) {
        // Initialization may send status notices; it cannot request any authority.
        if (typeof message.method !== "string" || message.id !== undefined)
          throw policy();
        if (message.method === "error")
          throw failure(object.parse(message.params).error);
        return;
      }
      if (result || message.id !== requestId) throw invalid();
      if (requestId === 2) {
        if (message.error === undefined) account = codexAccount(message.result);
        page();
        return;
      }
      if (message.error !== undefined) throw failure(message.error);
      if (requestId === 1) {
        object.parse(message.result);
        send({ method: "initialized" });
        send({
          id: ++requestId,
          method: "account/read",
          params: { refreshToken: false },
        });
        return;
      }
      const current = pageSchema.parse(message.result);
      pages++;
      for (const item of current.data) models.add(item.model);
      if (current.nextCursor && cursors.has(current.nextCursor))
        throw invalid();
      if (!current.nextCursor || models.size >= 1000 || pages >= 20) {
        result = {
          account,
          models: [...models].slice(0, 1000),
          complete: !current.nextCursor && models.size <= 1000,
        };
        end();
      } else {
        cursors.add(current.nextCursor);
        page(current.nextCursor);
      }
    },
  });
  if (!result) throw invalid();
  return result;
}

/** Native sign-in stays entirely inside Codex. No credential file is read by the SDK. */
export function codexAppServer(options: CodexProviderOptions): ProviderAdapter {
  if (options.accountDirectory && !isAbsolute(options.accountDirectory))
    throw new Error("The CLI account directory must be absolute.");
  const binary = options.binary ?? "codex";
  const toolsEnabled = options.applicationTools === "mcp";
  const qualifiedPlatform =
    process.platform === "linux" && process.arch === "x64";
  if (toolsEnabled && !qualifiedPlatform)
    throw new DriverError(
      "UNSUPPORTED_TOOLS",
      "Native MCP application tools currently require qualified Linux x64 Codex.",
    );
  const env = cliEnvironment();
  if (options.accountDirectory) env.CODEX_HOME = options.accountDirectory;
  const accountProfile = env.CODEX_HOME ?? join(homedir(), ".codex");
  const authFile = join(accountProfile, "auth.json");
  return {
    usageSource: "cli-report",
    accountProfile,
    info: {
      id: options.id ?? "codex",
      name: options.name ?? "Codex CLI",
      vendor: "codex",
      authMode: "cli-session",
      capabilities: {
        tools: toolsEnabled,
        textStreaming: false,
        historyContinuation: true,
        nativeContinuation: false,
        sandboxed: qualifiedPlatform,
        device: qualifiedPlatform,
      },
      models: options.models,
      usageStatId: "codex",
    },
    // Existence and mtime only: `codex login`/`logout` rewrite or remove this file.
    async accountStamp() {
      try {
        return `present:${(await stat(authFile)).mtimeMs}`;
      } catch {
        return "absent";
      }
    },
    async inspect({ signal }) {
      const connection: ProviderConnectionMetadata = {
        source: "native-runtime",
      };
      const cwd = await mkdtemp(join(tmpdir(), "agenticdriver-inspect-"));
      try {
        connection.runtime = cliVersion(
          "codex",
          await runProcess(binary, ["--version"], { env, cwd, signal }),
        );
        const { path } = await checkedCli(codexRule, binary, signal);
        let code: number | null = null;
        await runProcess(path, ["login", "status"], {
          env,
          cwd,
          signal,
          acceptedExitCodes: [0, 1],
          onExit: (value) => {
            code = value;
          },
        });
        connection.account = {
          status: code === 0 ? "signed-in" : "signed-out",
        };
        if (code !== 0) return { code: "CLI_AUTH_REQUIRED", connection };
        try {
          const catalog = await inspectModels(path, env, cwd, signal);
          if (catalog.account) connection.account = catalog.account;
          if (connection.account.status === "signed-out")
            return { code: "CLI_AUTH_REQUIRED", connection };
          return {
            code: "CLI_CATALOG_AVAILABLE",
            models: catalog.models,
            complete: catalog.complete,
            connection,
          };
        } catch {
          signal.throwIfAborted();
          // A saved login still does not prove fresh account access. Keep configured
          // aliases distinct from an inventory when the native catalog is unavailable.
          return { code: "CLI_SESSION_PRESENT", connection };
        }
      } catch (error) {
        signal.throwIfAborted();
        if (
          error instanceof DriverError &&
          (error.code === "CLI_UNAVAILABLE" ||
            error.code === "CLI_UPGRADE_REQUIRED")
        )
          return { code: error.code, connection };
        return { code: "CLI_STATUS_UNKNOWN", connection };
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    },
    async complete(request, context) {
      if (request.tools.length && !toolsEnabled)
        throw new DriverError(
          "UNSUPPORTED_TOOLS",
          "The Codex text adapter does not expose application tools.",
        );
      const device = request.device !== undefined;
      const root = (request.device ?? request.sandbox)?.root;
      const requestPermission = context.requestPermission;
      if (
        root &&
        (!qualifiedPlatform || request.tools.length || !requestPermission)
      )
        throw new DriverError(
          "SANDBOX_UNAVAILABLE",
          "A sandboxed or on-device Codex run needs qualified Linux x64 Codex, no tools and an approval relay.",
        );
      // Paths Codex reported for each file-change item, checked when it asks to apply them.
      const fileChanges = new Map<
        string,
        NonNullable<ReturnType<typeof fileChangePaths>>
      >();
      context.signal.throwIfAborted();
      // Resolved once: this run keeps the version it starts with.
      const { path: executable } = await checkedCli(
        codexRule,
        binary,
        context.signal,
      );
      context.signal.throwIfAborted();
      const cwd = await mkdtemp(join(tmpdir(), "agenticdriver-"));
      let result: ProviderTurn | undefined;
      let usage: Usage | undefined;
      let limitResetsAt: string | undefined;
      let threadId: string | undefined;
      let turnId: string | undefined;
      let phase = 0;
      let text = "";
      const completedItems = new Set<string>();
      const asked = new Set<unknown>();
      let send: (value: unknown) => void;
      let end: () => void;
      const protocol = new AbortController();
      const signal = AbortSignal.any([context.signal, protocol.signal]);
      let bridge: Awaited<ReturnType<typeof nativeMcpBridge>> | undefined;
      let interruptAcknowledged = false;
      let historyPending = false;
      let threadConfig: Record<string, unknown> | undefined;
      const rpc = (id: number, method: string, params: unknown) =>
        send({ id, method, params });
      const prompt = [
        request.instructions ?? "",
        ...request.messages.map(
          (message) => `${message.role}: ${message.content}`,
        ),
      ].join("\n\n");
      const startTurn = () => {
        // Codex has started and read its sign-in. Nothing it reads later may come from there.
        if (!sandbox) return sendTurn();
        void sandbox.signIn
          .lock()
          .then(sendTurn, (error: Error) => protocol.abort(error));
      };
      const sendTurn = () =>
        rpc(
          4,
          "turn/start",
          turnParams({
            threadId,
            model: request.model,
            root,
            device,
            effort: options.reasoningEffort,
            text: toolsEnabled
              ? codexHistory(request, bridge?.name).input
              : prompt,
          }),
        );
      let bootstrapRetry = false;
      let sandbox: Sandbox | undefined;
      let launch = {
        command: executable,
        arguments: appServerArguments(
          root
            ? [
                ...(device
                  ? deviceControls
                  : sandboxedControls(accountProfile)),
                ...untrustedFolder(root),
              ]
            : restrictions,
        ),
      };
      try {
        if (root && !device) {
          const program = await codexProgram(executable);
          sandbox = await openSandbox({
            root,
            profile: accountProfile,
            ...program,
            skills: request.sandbox?.skills,
            hidden: await personalRules(accountProfile),
            env,
            hosts: codexHosts,
            signIn: { file: "auth.json", hosts: [signInHost] },
          });
          launch = {
            command: sandbox.command,
            arguments: [
              ...sandbox.prefix,
              program.executable,
              ...launch.arguments,
            ],
          };
        }
        if (request.tools.length)
          bridge = await nativeMcpBridge({
            directory: cwd,
            tools: request.tools,
            fail: (error) => protocol.abort(error),
            interrupt() {
              if (!threadId || !turnId || phase !== 4) throw invalid();
              rpc(5, "turn/interrupt", { threadId, turnId });
            },
          });
        for (;;) {
          try {
            await runProcess(launch.command, launch.arguments, {
              cwd,
              env: sandbox?.env ?? env,
              signal,
              retainOutput: false,
              classifyExit: (_code, stderr) => {
                const diagnostic =
                  stderr
                    .trim()
                    .split(/\r?\n/)
                    .at(-1)
                    ?.replace(/^Error: /, "") ?? "";
                if (diagnostic === "application network permission was revoked")
                  return new DriverError(
                    "CLI_POLICY_CHANGED",
                    "Codex revoked its application network permission. Its current account policy must allow the operation before retrying.",
                  );
                return codexCliFailure(diagnostic);
              },
              onStart(write, close) {
                send = (value) => write(JSON.stringify(value) + "\n");
                end = close;
                rpc(1, "initialize", {
                  clientInfo: { name: "agenticdriver", version: SDK_VERSION },
                  capabilities: { experimentalApi: true },
                });
              },
              onLine(line) {
                let message: Record<string, unknown>;
                try {
                  message = object.parse(JSON.parse(line));
                } catch {
                  throw invalid();
                }
                // Runs with native tools relay exactly Codex's three approval requests.
                if (
                  root &&
                  typeof message.method === "string" &&
                  message.id !== undefined &&
                  isCodexApprovalMethod(message.method)
                ) {
                  const params = object.parse(message.params ?? {});
                  if (
                    phase !== 4 ||
                    params.threadId !== threadId ||
                    (turnId !== undefined && params.turnId !== turnId)
                  )
                    throw invalid();
                  const id = message.id;
                  asked.add(params.itemId);
                  void codexPermission(
                    message.method,
                    params,
                    device ? undefined : root,
                    fileChanges,
                  )
                    .then(async (mapped) => {
                      const decision = mapped.call
                        ? await requestPermission!(mapped.call)
                        : "deny";
                      signal.throwIfAborted();
                      send({ id, result: mapped.reply(decision) });
                    })
                    .catch((error: unknown) =>
                      protocol.abort(
                        error instanceof DriverError ? error : invalid(),
                      ),
                    );
                  return;
                }
                // Otherwise this adapter never grants requests for tools, approvals, questions or credentials.
                if (
                  typeof message.method === "string" &&
                  message.id !== undefined
                ) {
                  send({
                    id: message.id,
                    error: {
                      code: -32601,
                      message: "This client does not support that operation.",
                    },
                  });
                  throw policy();
                }
                if (message.id !== undefined) {
                  if (message.id === 7 && phase === 2 && threadConfig) {
                    if (message.error !== undefined)
                      throw failure(message.error);
                    const config = {
                      ...threadConfig,
                      ...disabledSkills(message.result),
                    };
                    threadConfig = undefined;
                    rpc(
                      3,
                      "thread/start",
                      threadParams({
                        model: request.model,
                        cwd,
                        root,
                        device,
                        config,
                      }),
                    );
                    return;
                  }
                  if (message.id === 6 && phase === 3 && historyPending) {
                    if (message.error !== undefined)
                      throw failure(message.error);
                    object.parse(message.result);
                    historyPending = false;
                    startTurn();
                    return;
                  }
                  if (message.id === 5 && bridge?.interrupted) {
                    if (interruptAcknowledged) throw invalid();
                    interruptAcknowledged = true;
                    if (message.error !== undefined)
                      throw failure(message.error);
                    object.parse(message.result);
                    return;
                  }
                  if (message.id !== phase + 1) throw invalid();
                  if (message.error !== undefined) throw failure(message.error);
                  const value = object.parse(message.result);
                  phase++;
                  if (phase === 1) {
                    send({ method: "initialized" });
                    rpc(2, "config/read", {
                      includeLayers: device,
                      ...(device ? { cwd: root } : {}),
                    });
                  } else if (phase === 2) {
                    if (device && commandRules(value))
                      throw new DriverError(
                        "CLI_POLICY_VIOLATION",
                        "Codex rules files on this host let commands run without asking. The host owner must move them out of the connection's Codex profile and /etc/codex, or use a separate account for on-device runs.",
                      );
                    const config = object.parse(value.config);
                    const servers =
                      config.mcp_servers === undefined
                        ? {}
                        : object.parse(config.mcp_servers);
                    // An empty table does not remove inherited servers. Disable each exact name.
                    if (
                      Object.keys(servers).some(
                        (name) => !/^[A-Za-z0-9_-]+$/.test(name),
                      )
                    )
                      throw new DriverError(
                        "CLI_POLICY_VIOLATION",
                        "The account has an MCP server name this adapter cannot safely disable.",
                      );
                    const overrides: Record<string, unknown> =
                      Object.fromEntries(
                        Object.keys(servers).map((name) => [
                          `mcp_servers.${name}.enabled`,
                          false,
                        ]),
                      );
                    if (bridge) {
                      if (Object.hasOwn(servers, bridge.name)) throw policy();
                      overrides[`mcp_servers.${bridge.name}`] = bridge.config;
                    }
                    threadConfig = overrides;
                    rpc(7, "skills/list", { cwds: [root ?? cwd] });
                  } else if (phase === 3) {
                    // Without this profile, sandboxed commands could read the sign-in.
                    // Without these settings, a device run would not ask first.
                    if (
                      root &&
                      !(device ? deviceModeActive : sandboxedProfileActive)(
                        value,
                      )
                    )
                      throw policy();
                    if (
                      root &&
                      !device &&
                      z.array(z.unknown()).parse(value.instructionSources)
                        .length
                    )
                      throw new DriverError(
                        "CLI_POLICY_VIOLATION",
                        "The account's own AGENTS.md would reach a sandboxed run. The host owner must replace the link in the connection's Codex profile with a regular file.",
                      );
                    threadId = z
                      .string()
                      .min(1)
                      .parse(object.parse(value.thread).id);
                    const history = toolsEnabled
                      ? codexHistory(request, bridge?.name).items
                      : [];
                    if (history.length) {
                      historyPending = true;
                      rpc(6, "thread/inject_items", {
                        threadId,
                        items: history,
                      });
                    } else startTurn();
                  } else if (phase === 4) {
                    turnId = z
                      .string()
                      .min(1)
                      .parse(object.parse(value.turn).id);
                  } else throw invalid();
                  return;
                }
                if (typeof message.method !== "string") throw invalid();
                const params = object.parse(message.params ?? {});
                if (
                  threadId &&
                  params.threadId !== undefined &&
                  params.threadId !== threadId
                )
                  throw invalid();
                if (
                  turnId &&
                  params.turnId !== undefined &&
                  params.turnId !== turnId
                )
                  throw invalid();
                if (message.method === "thread/tokenUsage/updated") {
                  if (phase !== 4) throw invalid();
                  const reported = counts.parse(
                    object.parse(params.tokenUsage).total,
                  );
                  usage = {
                    inputTokens: reported.inputTokens,
                    outputTokens: reported.outputTokens,
                    cachedInputTokens: reported.cachedInputTokens,
                    ...(reported.reasoningOutputTokens === undefined
                      ? {}
                      : { reasoningTokens: reported.reasoningOutputTokens }),
                  };
                } else if (message.method === "error") {
                  if (params.willRetry !== true)
                    throw failure(params.error, limitResetsAt);
                } else if (message.method === "account/rateLimits/updated") {
                  limitResetsAt = codexLimitReset(params);
                } else if (
                  ["item/started", "item/completed"].includes(message.method)
                ) {
                  const item = object.parse(params.item);
                  const type = z.string().parse(item.type);
                  if (type === "mcpToolCall" && bridge) {
                    if (phase !== 4 || result) throw invalid();
                    if (message.method === "item/started") bridge.started(item);
                    else bridge.completed(item);
                    context.reportProgress();
                    return;
                  }
                  if (
                    root &&
                    ["commandExecution", "fileChange"].includes(type)
                  ) {
                    if (phase !== 4 || result) throw invalid();
                    if (type === "fileChange") {
                      const paths = fileChangePaths(item);
                      if (!paths) throw invalid();
                      fileChanges.set(z.string().parse(item.id), paths);
                    }
                    // Too late to prevent, but the run must not go on unasked.
                    if (
                      device &&
                      message.method === "item/completed" &&
                      !asked.has(item.id) &&
                      (type === "fileChange"
                        ? item.status === "completed"
                        : typeof item.exitCode === "number")
                    )
                      throw policy();
                    context.reportProgress();
                    return;
                  }
                  if (
                    !["userMessage", "agentMessage", "reasoning"].includes(type)
                  )
                    throw policy();
                  if (
                    message.method === "item/completed" &&
                    type === "agentMessage"
                  ) {
                    if (phase !== 4) throw invalid();
                    if (
                      item.questions !== undefined &&
                      item.questions !== null &&
                      (!Array.isArray(item.questions) || item.questions.length)
                    )
                      throw policy();
                    const id = z.string().parse(item.id);
                    if (!completedItems.has(id)) {
                      const part = z.string().parse(item.text);
                      completedItems.add(id);
                      text += part;
                      context.emitText(part);
                    }
                  }
                } else if (message.method === "turn/completed") {
                  const turn = object.parse(params.turn);
                  if (phase !== 4 || turn.id !== turnId) throw invalid();
                  if (bridge?.interrupted) {
                    if (result || turn.status !== "interrupted")
                      throw invalid();
                    result = {
                      text,
                      toolCalls: bridge.finish(),
                      ...(usage ? { usage } : {}),
                    };
                    end();
                    return;
                  }
                  if (turn.status !== "completed") {
                    if (turn.status === "interrupted")
                      throw new DriverError(
                        "CANCELLED",
                        "Codex was interrupted.",
                      );
                    throw failure(turn.error, limitResetsAt);
                  }
                  if (result) throw invalid();
                  result = { text, ...(usage ? { usage } : {}) };
                  end();
                } else if (
                  (message.method.startsWith("item/agentMessage/") ||
                    message.method.startsWith("item/reasoning/")) &&
                  typeof params.delta === "string" &&
                  params.delta.length
                ) {
                  context.reportProgress();
                }
              },
            });
            break;
          } catch (error) {
            // A native token refresh can invalidate its startup policy generation.
            // Re-open the native protocol once, under freshly loaded native policy,
            // only before initialize replies and before any thread/prompt is sent.
            if (
              !bootstrapRetry &&
              phase === 0 &&
              error instanceof DriverError &&
              error.code === "CLI_POLICY_CHANGED"
            ) {
              bootstrapRetry = true;
              context.signal.throwIfAborted();
              continue;
            }
            throw error;
          }
        }
        signal.throwIfAborted();
        if (!result)
          throw new DriverError(
            "INCOMPLETE_STREAM",
            "Codex exited without a completed turn.",
          );
        return result;
      } catch (error) {
        if (error instanceof z.ZodError) throw invalid();
        throw error;
      } finally {
        await bridge?.close();
        await sandbox?.close();
        await rm(cwd, { recursive: true, force: true });
      }
    },
  };
}
