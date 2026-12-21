import { cliEnvironment, runProcess } from "./cli-process.js";
export { runProcess } from "./cli-process.js";
import { codexAppServer } from "./codex-app-server.js";
import { cliVersion } from "./connection-metadata.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { DriverError } from "../errors.js";
import { geminiCliFailure } from "./gemini-cli-errors.js";
import type {
  ProviderAdapter,
  ProviderConnectionMetadata,
  ProviderContext,
  ProviderTurn,
} from "../types.js";

export interface CliProviderOptions {
  id?: string;
  name?: string;
  /** Trusted host configuration. Never accepted in a remote run request. */
  binary?: string;
  accountDirectory?: string;
  models?: string[];
}
export interface CodexProviderOptions extends CliProviderOptions {
  /** Native model_reasoning_effort. Available values depend on the selected model. */
  reasoningEffort?: string;
  /** Opt in to the qualified proposal-only native MCP bridge. Default: text only. */
  applicationTools?: "mcp";
}
import { CodexReasoningEffortSchema } from "../provider-config.js";
export { CodexReasoningEffortSchema } from "../provider-config.js";

export function codex(options: CodexProviderOptions = {}) {
  if (options.applicationTools !== undefined)
    z.literal("mcp").parse(options.applicationTools);
  if (options.reasoningEffort !== undefined)
    CodexReasoningEffortSchema.parse(options.reasoningEffort);
  return codexAppServer(options);
}
export function geminiCli(options: CliProviderOptions = {}): ProviderAdapter {
  if (options.accountDirectory && !isAbsolute(options.accountDirectory))
    throw new Error("The CLI account directory must be absolute.");
  const binary = options.binary ?? "gemini";
  const env = cliEnvironment();
  if (options.accountDirectory) env.GEMINI_CLI_HOME = options.accountDirectory;
  let checked: Promise<void> | undefined;
  const checkFeatures = async (signal: AbortSignal, cwd?: string) => {
    const help = await runProcess(binary, ["--help"], {
      env,
      cwd,
      signal,
      includeStderr: true,
    });
    if (
      !["--admin-policy", "--output-format", "--extensions"].every((flag) =>
        help.includes(flag),
      )
    )
      throw new DriverError(
        "CLI_UPGRADE_REQUIRED",
        "Upgrade the CLI to a version with the required restricted execution features.",
      );
  };
  const preflight = () =>
    (checked ??= checkFeatures(AbortSignal.timeout(10_000)).catch((error) => {
      checked = undefined;
      throw error;
    }));
  return {
    usageSource: "cli-report",
    info: {
      id: options.id ?? "gemini-cli",
      name: options.name ?? "Gemini CLI",
      vendor: "gemini-cli",
      authMode: "cli-session",
      capabilities: {
        tools: false,
        textStreaming: true,
        historyContinuation: true,
        nativeContinuation: false,
      },
      models: options.models,
      usageStatId: "gemini",
    },
    async inspect({ signal }) {
      const connection: ProviderConnectionMetadata = {
        source: "native-runtime",
      };
      const cwd = await mkdtemp(join(tmpdir(), "agenticdriver-inspect-"));
      try {
        const version = await runProcess(binary, ["--version"], {
          env,
          cwd,
          signal,
        });
        connection.runtime = cliVersion("gemini-cli", version);
        await checkFeatures(signal, cwd);
        return { code: "CLI_STATUS_UNKNOWN", connection };
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof DriverError && error.code === "AUTH_REQUIRED")
          return { code: "AUTH_REQUIRED", connection };
        if (
          error instanceof DriverError &&
          (error.code === "CLI_UNAVAILABLE" ||
            error.code === "CLI_UPGRADE_REQUIRED" ||
            error.code === "INVALID_DISCOVERY_RESPONSE")
        )
          return { code: error.code, connection };
        return { code: "CLI_STATUS_UNKNOWN", connection };
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    },
    async complete(request, context) {
      if (request.tools.length)
        throw new DriverError(
          "UNSUPPORTED_TOOLS",
          "CLI text adapters do not expose application tools.",
        );
      context.signal.throwIfAborted();
      await preflight();
      context.signal.throwIfAborted();
      const cwd = await mkdtemp(join(tmpdir(), "agenticdriver-"));
      try {
        const operation = await geminiOperation(request.model, cwd);
        context.signal.throwIfAborted();
        const prompt = [
          request.instructions ?? "",
          ...request.messages.map(
            (message) => `${message.role}: ${message.content}`,
          ),
        ].join("\n\n");
        const stream = createGeminiStream(context);
        await runProcess(binary, operation.args, {
          cwd,
          env: { ...env, ...operation.env },
          signal: context.signal,
          input: prompt,
          onLine: stream.accept,
          classifyExit: (code: number | null, stderr: string) =>
            geminiCliFailure(stderr, code),
        });
        return stream.finish();
      } finally {
        await rm(cwd, { recursive: true, force: true });
      }
    },
  };
}

async function geminiOperation(model: string, cwd: string) {
  const settings = join(cwd, "settings.json"),
    policy = join(cwd, "deny-tools.toml");
  await writeFile(
    settings,
    JSON.stringify({
      tools: {
        core: ["__agenticdriver_no_tools__"],
        discoveryCommand: "",
        callCommand: "",
      },
      hooksConfig: { enabled: false },
      experimental: {
        enableAgents: false,
        autoMemory: false,
        modelSteering: false,
      },
      skills: { enabled: false },
      mcp: { allowed: [], serverCommand: "" },
      admin: {
        extensions: { enabled: false },
        mcp: { enabled: false },
        skills: { enabled: false },
      },
      context: {
        fileName: ".agenticdriver-no-context",
        includeDirectories: [],
        includeDirectoryTree: false,
        loadMemoryFromIncludeDirectories: false,
        memoryBoundaryMarkers: [],
      },
    }),
    { mode: 0o600 },
  );
  await writeFile(
    policy,
    '[[rule]]\ntoolName = "*"\ndecision = "deny"\npriority = 999\n',
    { mode: 0o600 },
  );
  return {
    args: [
      "--prompt",
      "Answer the request provided on stdin using text only.",
      "--output-format",
      "stream-json",
      "--extensions",
      "none",
      "--admin-policy",
      policy,
      "--approval-mode",
      "default",
      "--model",
      model,
    ],
    env: { GEMINI_CLI_SYSTEM_SETTINGS_PATH: settings },
  };
}

/** Gemini CLI JSONL progress is parsed as it arrives. Stderr and startup notices never refresh idle timeouts. */
function createGeminiStream(context: ProviderContext) {
  let finalResult: Record<string, unknown> | undefined,
    text = "";
  const object = (value: unknown): Record<string, unknown> => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new DriverError(
        "INVALID_CLI_OUTPUT",
        "The CLI returned an invalid stream event.",
      );
    return value as Record<string, unknown>;
  };
  const policyViolation = () => {
    throw new DriverError(
      "CLI_POLICY_VIOLATION",
      "The CLI reported an operation outside its text-only policy.",
    );
  };
  return {
    accept(line: string) {
      let event: Record<string, unknown>;
      try {
        event = object(JSON.parse(line));
      } catch {
        throw new DriverError(
          "INVALID_CLI_OUTPUT",
          "The CLI returned invalid JSON.",
        );
      }
      if (["error", "turn.failed"].includes(String(event.type)))
        throw (
          geminiCliFailure(event.error ?? event) ??
          new DriverError(
            "CLI_FAILED",
            "The CLI failed to complete the request.",
          )
        );
      if (
        event.type === "result" &&
        (event.status !== "success" || event.error)
      )
        throw (
          geminiCliFailure(event.error) ??
          new DriverError(
            "CLI_FAILED",
            "Gemini CLI failed to complete the request.",
          )
        );
      if (["tool_use", "tool_result"].includes(String(event.type)))
        policyViolation();
      if (
        event.type === "message" &&
        event.role === "assistant" &&
        typeof event.content === "string"
      ) {
        text += event.content;
        context.emitText(event.content);
      }
      if (event.type === "result") finalResult = event;
    },
    finish(): ProviderTurn {
      if (!finalResult)
        throw new DriverError(
          "INCOMPLETE_STREAM",
          "The CLI exited without a completed result.",
        );
      if (finalResult.status !== "success" || finalResult.error)
        throw new DriverError(
          "CLI_FAILED",
          "Gemini CLI failed to complete the request.",
        );
      const stats = finalResult.stats ? object(finalResult.stats) : {};
      if (typeof stats.tool_calls === "number" && stats.tool_calls > 0)
        policyViolation();
      const count = (key: string) =>
        typeof stats[key] === "number" &&
        Number.isFinite(stats[key]) &&
        stats[key] >= 0
          ? (stats[key] as number)
          : undefined;
      return {
        text,
        usage: {
          inputTokens: count("input_tokens"),
          outputTokens: count("output_tokens"),
          cachedInputTokens: count("cached"),
        },
      };
    },
  };
}
