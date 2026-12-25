import { constants } from "node:fs";
import { ApplicationToolGrantSchema } from "./tool-types.js";
import {
  SessionOperationSchema,
  SessionOptionsSchema,
} from "./session-types.js";
import { mkdir, open, readFile } from "node:fs/promises";
import { createSecureContext } from "node:tls";
import { homedir } from "node:os";
import { dirname, resolve, join } from "node:path";
import { z } from "zod";
import { AgenticDriver, type DriverOptions } from "./driver.js";
import { AgenticClient } from "./client.js";
import { abortable, DriverError } from "./errors.js";
import {
  ProviderExtensionManifestSchema,
  type ProviderExtension,
} from "./provider-kit.js";
import { FileOperationStore } from "./operations.js";
import { isLoopback, secureBaseUrl } from "./security.js";
import {
  anthropic,
  antigravity,
  claudeCode,
  codex,
  gemini,
  geminiCli,
  openai,
  openaiCompatible,
  xai,
  xaiResponses,
} from "./providers/index.js";
import {
  secretResolver,
  SecretReferenceSchema,
  singleLineSecret,
  type SecretResolver,
} from "./secrets.js";
import { UsageStatClient, jsonlUsageSink } from "./usagestat.js";
import { ContextMediaTypeSchema } from "./context-types.js";
import { RetrievalIdSchema } from "./retrieval-types.js";
import { validateInputMediaTypes } from "./providers/http.js";
import { UsageIdSchema, UsageOptionsSchema } from "./usage.js";
import type { ProviderAdapter } from "./types.js";
import type { HostAuthentication, ServerOptions } from "./server.js";
import { SchedulingOptionsSchema, assertPolicyMaps } from "./scheduling.js";
import { ResourceLimitsSchema } from "./resources.js";
import {
  JobOperationSchema,
  JobStoreOptionsSchema,
  JobWorkerOptionsSchema,
  NativeRunsSchema,
} from "./job-types.js";
import { SqliteJobStore } from "./sqlite-job-store.js";
import type { SessionStore } from "./session-store.js";
import { SqliteSessionStore } from "./sqlite-session-store.js";
import { HostProviderConfigSchema } from "./provider-config.js";
import { DeviceAccessSchema } from "./approval-types.js";
import {
  SetupProfileConfigSchema,
  SetupProfileIdSchema,
} from "./setup-profile-types.js";
import { WorkspaceConfigSchema, WorkspaceIdSchema } from "./workspace.js";
const instance = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/);
export { SecretReferenceSchema, secretResolver } from "./secrets.js";
export type { SecretReference, SecretResolver } from "./secrets.js";

export const HostConfigSchema = z
  .object({
    version: z.literal(1),
    usage: UsageOptionsSchema.omit({ accounts: true })
      .extend({ hostId: UsageIdSchema })
      .optional(),
    listen: z
      .object({
        host: z.string().min(1).default("127.0.0.1"),
        port: z.number().int().min(0).max(65_535).default(7433),
      })
      .strict()
      .default({ host: "127.0.0.1", port: 7433 }),
    clientUrl: z.string().url().optional(),
    tls: z
      .object({ certFile: z.string().min(1), keyRef: SecretReferenceSchema })
      .strict()
      .optional(),
    providers: z.array(HostProviderConfigSchema).max(32),
    tokens: z
      .array(
        z
          .object({
            id: instance,
            subject: z.string().min(1).max(128),
            manageProviders: z.boolean().optional(),
            tokenRef: SecretReferenceSchema,
            retrieval: z
              .object({
                search: z
                  .array(
                    z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/),
                  )
                  .max(1000)
                  .optional(),
                index: z
                  .array(
                    z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/),
                  )
                  .max(1000)
                  .optional(),
                delete: z
                  .array(
                    z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/),
                  )
                  .max(1000)
                  .optional(),
                retire: RetrievalIdSchema.array().max(256).optional(),
              })
              .strict()
              .optional(),
            providers: z.array(instance).max(32),
            sessions: z.array(SessionOperationSchema).max(4).optional(),
            jobs: z.array(JobOperationSchema).max(3).optional(),
            applicationTools: z
              .array(ApplicationToolGrantSchema)
              .max(32)
              .optional(),
            approveTools: z
              .array(z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/))
              .max(32)
              .optional(),
            /** Workspace ids from the host's `workspaces` list. */
            workspaces: z.array(WorkspaceIdSchema).max(32).optional(),
            /** Setup profile ids from the host's `profiles` list. */
            profiles: z.array(SetupProfileIdSchema).max(32).optional(),
            /** Full access to this computer. Needs `deviceMode` and at least one workspace. */
            deviceAccess: DeviceAccessSchema.optional(),
            tools: z
              .array(z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/))
              .max(32)
              .default([]),
          })
          .strict(),
      )
      .max(100)
      .default([]),
    applicationTools: z
      .object({
        enabled: z.literal(true),
        requireApproval: z.boolean().optional(),
        maxPending: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
    sessions: SessionOptionsSchema.extend({
      /** SQLite file that keeps conversations across restarts. Without it they stay in memory. */
      path: z.string().min(1).optional(),
    }).optional(),
    jobs: JobStoreOptionsSchema.extend({
      path: z.string().min(1),
      worker: JobWorkerOptionsSchema.optional(),
      nativeRuns: NativeRunsSchema.optional(),
    }).optional(),
    /** Host folders for sandboxed and device runs. A relative path is resolved from the config directory. */
    workspaces: z.array(WorkspaceConfigSchema).max(32).optional(),
    /** Folders of skills and rules for sandboxed runs. A relative path is resolved from the config directory. */
    profiles: z.array(SetupProfileConfigSchema).max(32).optional(),
    /** Allow tokens with `deviceAccess` to run agents with this user's full access. */
    deviceMode: z
      .object({ enabled: z.literal(true) })
      .strict()
      .optional(),
    approvals: z
      .object({
        interactive: z.literal(true),
        allowIdlePause: z.boolean().optional(),
        maxPending: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
    allowedOrigins: z.array(z.string().url()).max(100).optional(),
    operations: z
      .object({
        directory: z.string().min(1),
        maxRecordBytes: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
    context: z
      .object({
        maxBytes: z.number().int().min(1).max(33_554_432).optional(),
        maxTextBytes: z.number().int().min(1).max(1_000_000).optional(),
      })
      .strict()
      .optional(),
    usageLog: z.string().min(1).optional(),
    usagestat: z
      .object({
        url: z.string().url(),
        tokenRef: SecretReferenceSchema,
        ingestionTimeoutMs: z.number().int().min(100).max(1500).optional(),
      })
      .strict()
      .optional(),
    limits: z
      .object({
        maxSteps: z.number().int().min(1).max(64).optional(),
        maxOutputTokens: z.number().int().min(1).max(65_536).optional(),
        idleTimeoutMs: z.number().int().min(0).max(2_147_483_647).optional(),
        maxAttempts: z.number().int().min(1).max(5).optional(),
      })
      .strict()
      .optional(),
    concurrency: SchedulingOptionsSchema.optional(),
    resources: ResourceLimitsSchema.optional(),
  })
  .strict();
export type HostConfig = z.infer<typeof HostConfigSchema>;
export function defaultConfigPath(): string {
  if (process.env.AGENTICDRIVER_CONFIG)
    return resolve(process.env.AGENTICDRIVER_CONFIG);
  const base =
    process.platform === "win32"
      ? (process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"))
      : process.platform === "darwin"
        ? join(homedir(), "Library", "Application Support")
        : (process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"));
  return join(base, "agenticdriver", "config.json");
}
export function validateHostConfig(input: unknown): HostConfig {
  if (input && typeof input === "object") {
    assertPolicyMaps(
      (input as Record<string, unknown>).concurrency,
      "INVALID_CONFIG",
    );
    assertPolicyMaps(
      (input as Record<string, unknown>).resources,
      "INVALID_CONFIG",
    );
  }
  if (
    input &&
    typeof input === "object" &&
    "providers" in input &&
    Array.isArray(input.providers) &&
    input.providers.some(
      (provider: unknown) =>
        provider &&
        typeof provider === "object" &&
        "kind" in provider &&
        provider.kind === "mock",
    )
  )
    throw new DriverError(
      "MOCK_PROVIDER_REMOVED",
      "Mock providers are no longer supported. Remove entries with kind 'mock' from this configuration, then connect a real provider in the desktop or with agenticdriver init --provider.",
    );
  const parsed = HostConfigSchema.safeParse(input);
  if (!parsed.success)
    throw new DriverError(
      "INVALID_CONFIG",
      "The host configuration does not match the version 1 schema. Check provider types, model IDs and secret references.",
    );
  const config = parsed.data;
  for (const provider of config.providers) {
    if ("apiKeyRef" in provider)
      validateInputMediaTypes(
        provider,
        !["xai", "xai-responses", "openai-compatible"].includes(provider.kind),
      );
  }
  if (config.usagestat) {
    secureBaseUrl(config.usagestat.url);
    if (
      !config.usage?.hostId ||
      config.providers.some((provider) => !provider.accountId)
    )
      throw new DriverError(
        "USAGE_IDENTITY_REQUIRED",
        "Usagestat ingestion requires a persistent usage.hostId and an accountId on every provider instance.",
      );
  }
  if (config.providers.some((p) => p.accountId) && !config.usage?.hostId)
    throw new DriverError(
      "USAGE_IDENTITY_REQUIRED",
      "Account bindings require a persistent usage.hostId in the host configuration.",
    );
  const accountPolicy =
    config.concurrency?.perAccount !== undefined ||
    Object.keys(config.concurrency?.accounts ?? {}).length > 0 ||
    Object.keys(config.resources?.accounts ?? {}).length > 0;
  if (
    accountPolicy &&
    (!config.usage?.hostId ||
      config.providers.some((provider) => !provider.accountId))
  )
    throw new DriverError(
      "ADMISSION_IDENTITY_REQUIRED",
      "Account admission policies require a persistent usage.hostId and account bindings on all provider instances.",
    );
  for (const id of [
    ...Object.keys(config.concurrency?.accounts ?? {}),
    ...Object.keys(config.resources?.accounts ?? {}),
  ])
    if (!config.providers.some((provider) => provider.accountId === id))
      throw new DriverError(
        "INVALID_CONFIG",
        "An account policy references an account that is not configured.",
      );
  if (
    new Set(config.providers.map((p) => p.id)).size !==
      config.providers.length ||
    new Set(config.tokens.map((t) => t.id)).size !== config.tokens.length
  )
    throw new DriverError(
      "INVALID_CONFIG",
      "Provider and token instance IDs must be unique.",
    );
  if (
    config.tokens.some((t) =>
      t.providers.some((id) => !config.providers.some((p) => p.id === id)),
    )
  )
    throw new DriverError(
      "INVALID_CONFIG",
      "A token references a provider instance that is not configured.",
    );
  if (
    new Set(config.workspaces?.map((w) => w.id)).size !==
      (config.workspaces?.length ?? 0) ||
    config.tokens.some((t) =>
      t.workspaces?.some(
        (id) => !config.workspaces?.some((workspace) => workspace.id === id),
      ),
    )
  )
    throw new DriverError(
      "INVALID_CONFIG",
      "Workspace ids must be unique, and a token may grant only a configured workspace.",
    );
  const profiles = new Set(config.profiles?.map((profile) => profile.id));
  if (
    profiles.size !== (config.profiles?.length ?? 0) ||
    config.tokens.some((t) => t.profiles?.some((id) => !profiles.has(id)))
  )
    throw new DriverError(
      "INVALID_CONFIG",
      "Setup profile ids must be unique, and a token may grant only a configured profile.",
    );
  if (config.tokens.some((t) => t.deviceAccess && !t.workspaces?.length))
    throw new DriverError(
      "INVALID_CONFIG",
      "A token with deviceAccess needs at least one workspace to start in.",
    );
  if (!isLoopback(config.listen.host) && !config.tls)
    throw new DriverError(
      "TLS_REQUIRED",
      "A non-loopback listener requires a TLS certificate and private-key reference.",
    );
  if (config.clientUrl) secureBaseUrl(config.clientUrl);
  for (const provider of config.providers) {
    if (provider.kind === "openai-compatible" && !provider.baseUrl)
      throw new DriverError(
        "INVALID_CONFIG",
        "An OpenAI-compatible provider requires an explicit base URL.",
      );
    if ("baseUrl" in provider && provider.baseUrl)
      secureBaseUrl(provider.baseUrl);
  }
  return config;
}
export async function readHostConfig(path: string): Promise<HostConfig> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    if (!(await handle.stat()).isFile()) throw new Error("not a regular file");
    const buffer = Buffer.alloc(1_000_001);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        size,
        buffer.length - size,
        null,
      );
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size > 1_000_000)
      throw new DriverError(
        "INVALID_CONFIG",
        "Host configuration must not exceed 1 MB.",
      );
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      buffer.subarray(0, size),
    );
    return validateHostConfig(JSON.parse(text));
  } catch (error) {
    if (error instanceof DriverError) throw error;
    throw new DriverError(
      "INVALID_CONFIG",
      "The host configuration could not be read. Run init for a new configuration, or check the selected file.",
    );
  } finally {
    await handle?.close();
  }
}

export type ConfiguredDriverOptions = {
  diagnostics?: DriverOptions["diagnostics"];
  /** Statically imported, operator-approved implementations. No dynamic module/path loading. */
  extensions?: ReadonlyMap<string, ProviderExtension>;
  secrets?: SecretResolver;
  tools?: DriverOptions["tools"];
  approve?: DriverOptions["approve"];
  onApprovalAudit?: NonNullable<DriverOptions["approvals"]>["onAudit"];
  onTelemetryError?: DriverOptions["onTelemetryError"];
  onRunFailed?: DriverOptions["onRunFailed"];
  resourceAdmission?: DriverOptions["resourceAdmission"];
  context?: DriverOptions["context"];
  retrieval?: DriverOptions["retrieval"];
  ingestion?: DriverOptions["ingestion"];
  /** From `configuredSessionStore`. Without it, a host with `sessions.path` has no conversations. */
  sessionStore?: DriverOptions["sessionStore"];
};

export function configuredProviders(
  config: HostConfig,
  configPath: string,
  options: Pick<ConfiguredDriverOptions, "extensions" | "secrets"> = {},
): ProviderAdapter[] {
  const directory = dirname(resolve(configPath)),
    secrets = options.secrets ?? secretResolver(directory);
  return config.providers.map((p): ProviderAdapter => {
    const shared = {
      id: p.id,
      name: p.name,
      models: p.enabled === false ? [] : p.models ? [...p.models] : undefined,
    };
    if (p.kind === "extension") {
      const extension = options.extensions?.get(p.extensionId);
      const manifest = ProviderExtensionManifestSchema.safeParse(
        extension?.manifest,
      );
      if (
        !extension ||
        !manifest.success ||
        manifest.data.id !== p.extensionId ||
        manifest.data.version !== p.extensionVersion
      )
        throw new DriverError(
          "PROVIDER_EXTENSION_UNAVAILABLE",
          "The host has not registered the exact configured provider extension and adapter contract version.",
        );
      const adapter = extension.create({
        ...shared,
        models: [...p.models],
        settings: p.settings,
        getSecret: async (alias, signal) => {
          signal.throwIfAborted();
          if (!Object.hasOwn(p.secretRefs, alias))
            throw new DriverError(
              "AUTH_REQUIRED",
              "The extension credential alias is not configured on this host.",
            );
          return abortable(
            singleLineSecret(secrets, p.secretRefs[alias]!),
            signal,
          );
        },
      });
      return p.enabled === false
        ? { ...adapter, info: { ...adapter.info, models: [] } }
        : adapter;
    }
    if (p.kind === "claude-code" && "apiKeyRef" in p) {
      return claudeCode({
        ...shared,
        binary: p.binary,
        applicationTools: p.applicationTools,
        apiKey: () => singleLineSecret(secrets, p.apiKeyRef),
      });
    }
    if ("apiKeyRef" in p) {
      const values = {
        ...shared,
        baseUrl: p.baseUrl,
        inputMediaTypes: p.inputMediaTypes,
        apiKey: async () => {
          const value = await secrets(p.apiKeyRef);
          return value.trim()
            ? singleLineSecret(async () => value, p.apiKeyRef)
            : "";
        },
      };
      if (p.kind === "openai-compatible")
        return openaiCompatible({ ...values, baseUrl: p.baseUrl! });
      return { openai, anthropic, gemini, xai, "xai-responses": xaiResponses }[
        p.kind
      ](values);
    }
    return {
      codex,
      "claude-code": claudeCode,
      "gemini-cli": geminiCli,
      antigravity,
    }[p.kind]({
      ...shared,
      binary: p.binary,
      ...(p.kind === "codex" || p.kind === "claude-code"
        ? {
            ...(p.kind === "codex"
              ? { reasoningEffort: p.reasoningEffort }
              : {}),
            applicationTools: p.applicationTools,
          }
        : {}),
      accountDirectory: p.accountDirectory
        ? resolve(directory, p.accountDirectory)
        : undefined,
    });
  });
}

function sessionOptions(config: HostConfig) {
  if (!config.sessions) return undefined;
  const { path: _path, ...options } = config.sessions;
  return options;
}
/**
 * Opens the conversation file of a host that is about to serve. Pass it to `configuredDriver` or
 * `managedHost` as `sessionStore` and close it after the server. One host at a time can hold it.
 */
export async function configuredSessionStore(
  config: HostConfig,
  configPath: string,
): Promise<SessionStore | undefined> {
  return config.sessions?.path
    ? SqliteSessionStore.open(
        resolve(dirname(configPath), config.sessions.path),
      )
    : undefined;
}

export function configuredDriver(
  config: HostConfig,
  configPath: string,
  options: ConfiguredDriverOptions = {},
): AgenticDriver {
  config = validateHostConfig(config);
  const directory = dirname(resolve(configPath)),
    secrets = options.secrets ?? secretResolver(directory);
  const providers = configuredProviders(config, configPath, options);
  const usagePath = config.usageLog
    ? resolve(directory, config.usageLog)
    : undefined;
  const sink = usagePath ? jsonlUsageSink(usagePath) : undefined;
  const backend = config.usagestat
    ? new UsageStatClient({
        url: config.usagestat.url,
        token: () => singleLineSecret(secrets, config.usagestat!.tokenRef, 32),
        ingestionTimeoutMs: config.usagestat.ingestionTimeoutMs,
      }).usageSink()
    : undefined;
  return new AgenticDriver({
    diagnostics: options.diagnostics,
    providers,
    resources: config.resources,
    resourceAdmission: options.resourceAdmission,
    usage: {
      ...config.usage,
      accounts: Object.fromEntries(
        config.providers.flatMap((p) =>
          p.accountId ? [[p.id, p.accountId]] : [],
        ),
      ),
    },
    context: { ...options.context, ...config.context },
    retrieval: options.retrieval,
    ingestion: options.ingestion,
    tools: options.tools,
    approve: options.approve,
    workspaces: config.workspaces?.map((workspace) => ({
      id: workspace.id,
      path: resolve(directory, workspace.path),
    })),
    profiles: config.profiles?.map((profile) => ({
      id: profile.id,
      path: resolve(directory, profile.path),
    })),
    deviceMode: config.deviceMode,
    applicationTools: config.applicationTools,
    sessions:
      config.sessions?.path && !options.sessionStore
        ? undefined // Never in memory only when the owner asked for more.
        : sessionOptions(config),
    sessionStore: options.sessionStore,
    approvals: config.approvals
      ? { ...config.approvals, onAudit: options.onApprovalAudit }
      : undefined,
    limits: config.limits,
    operations: config.operations
      ? new FileOperationStore(
          resolve(directory, config.operations.directory),
          config.operations,
        )
      : undefined,
    onUsage:
      sink || backend
        ? async (record) => {
            const writes = await Promise.allSettled([
              ...(backend ? [backend(record)] : []),
              ...(sink && usagePath
                ? [
                    (async () => {
                      await mkdir(dirname(usagePath), {
                        recursive: true,
                        mode: 0o700,
                      });
                      await sink(record);
                    })(),
                  ]
                : []),
            ]);
            if (writes.some((result) => result.status === "rejected"))
              throw new DriverError(
                "USAGE_CAPTURE_FAILED",
                "A configured usage sink did not acknowledge capture. Reconcile the existing run; do not repeat it.",
              );
          }
        : undefined,
    onRunFailed: options.onRunFailed,
    onTelemetryError:
      options.onTelemetryError ??
      (() => {
        process.stderr.write(
          "agenticdriver: usage capture was not acknowledged; reconcile the existing run in Usagestat.\n",
        );
      }),
  });
}

export async function configuredServer(
  config: HostConfig,
  configPath: string,
  secrets: SecretResolver = secretResolver(dirname(resolve(configPath))),
  authentication?: HostAuthentication,
): Promise<ServerOptions & { tokens: NonNullable<ServerOptions["tokens"]> }> {
  config = validateHostConfig(config);
  if (Boolean(config.tokens.length) === Boolean(authentication))
    throw new DriverError(
      "AUTH_REQUIRED",
      "Configure static token references or supply application authentication, never both.",
    );
  const tokens = await Promise.all(
    config.tokens.map(async (entry) => ({
      token: await singleLineSecret(secrets, entry.tokenRef, 32),
      subject: entry.subject,
      manageProviders: entry.manageProviders,
      providers: entry.providers,
      tools: entry.tools,
      approveTools: entry.approveTools,
      workspaces: entry.workspaces,
      profiles: entry.profiles,
      deviceAccess: entry.deviceAccess,
      applicationTools: entry.applicationTools,
      sessions: entry.sessions,
      jobs: entry.jobs,
      retrieval: entry.retrieval,
    })),
  );
  if (new Set(tokens.map((entry) => entry.token)).size !== tokens.length)
    throw new DriverError(
      "INVALID_CONFIG",
      "Driver token references must resolve to distinct credentials.",
    );
  let tls: ServerOptions["tls"];
  if (config.tls) {
    try {
      tls = {
        cert: await readFile(resolve(dirname(configPath), config.tls.certFile)),
        key: await secrets(config.tls.keyRef),
      };
    } catch (error) {
      if (error instanceof DriverError) throw error;
      throw new DriverError(
        "INVALID_TLS",
        "The configured TLS certificate or private key could not be loaded.",
      );
    }
    if (!tls.key.length)
      throw new DriverError(
        "INVALID_TLS",
        "Supply the TLS private key through its configured reference.",
      );
    try {
      createSecureContext({ ...tls, minVersion: "TLSv1.2" });
    } catch {
      throw new DriverError(
        "INVALID_TLS",
        "The configured TLS certificate and key do not form a usable server identity.",
      );
    }
  }
  return {
    ...config.listen,
    tokens,
    authentication,
    tls,
    allowedOrigins: config.allowedOrigins,
    scheduling: config.concurrency,
    jobs: config.jobs
      ? {
          ...config.jobs.worker,
          nativeRuns: config.jobs.nativeRuns,
          store: (handoff) => {
            const open = handoff
              ? SqliteJobStore.openExisting
              : SqliteJobStore.open;
            return open(resolve(dirname(configPath), config.jobs!.path), {
              retentionMs: config.jobs!.retentionMs,
              maxJobs: config.jobs!.maxJobs,
              maxJobsPerSubject: config.jobs!.maxJobsPerSubject,
              maxBytes: config.jobs!.maxBytes,
              maxJobBytes: config.jobs!.maxJobBytes,
            });
          },
        }
      : undefined,
  };
}
export async function configuredClient(
  config: HostConfig,
  configPath: string,
  options: { url?: string; tokenId?: string; secrets?: SecretResolver } = {},
): Promise<AgenticClient> {
  config = validateHostConfig(config);
  const entry = options.tokenId
    ? config.tokens.find((t) => t.id === options.tokenId)
    : config.tokens[0];
  if (!entry)
    throw new DriverError(
      "UNKNOWN_TOKEN",
      "The selected driver token reference is not configured.",
    );
  const host = ["0.0.0.0", "::"].includes(config.listen.host)
    ? "127.0.0.1"
    : config.listen.host;
  const url =
    options.url ??
    config.clientUrl ??
    `${config.tls ? "https" : "http"}://${host.includes(":") ? `[${host}]` : host}:${config.listen.port}`;
  const token = await singleLineSecret(
    options.secrets ?? secretResolver(dirname(resolve(configPath))),
    entry.tokenRef,
    32,
  );
  return new AgenticClient({ url, token });
}
