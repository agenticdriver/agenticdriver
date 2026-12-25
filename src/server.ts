import type { HostConnections } from "./connections.js";
import type { ProviderManagement } from "./management-types.js";
import { createHash, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import {
  createServer as httpServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { createServer as httpsServer } from "node:https";
import { AgenticDriver } from "./driver.js";
import {
  JobService,
  JobHandoffSchema,
  type JobStore,
  type JobHandoff,
  type JobWorkerOptions,
  type NativeRuns,
  type JobOperation,
  type JobSubmit,
  type JobIdentity,
  type JobEventsRequest,
} from "./jobs.js";
import {
  type SessionOperation,
  type SessionCreate,
  type SessionIdentity,
} from "./session-types.js";
import { type ApprovalDecision, type DeviceAccess } from "./approval-types.js";
import {
  type ApplicationToolGrant,
  type ToolExecutionIdentity,
  type ToolExecutionResult,
} from "./tool-types.js";
import { abortable, DriverError, publicError } from "./errors.js";
import { isLoopback } from "./security.js";
import {
  negotiateProtocolVersion,
  OPTIONAL_EVENTS_HEADER,
  protocolInfo,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
} from "./protocol.js";
import type { RunRequest } from "./types.js";
import {
  RetrievalSearchSchema,
  RetrievalIndexRequestSchema,
  RetrievalDeleteSchema,
  RetrievalRetireSchema,
} from "./retrieval-types.js";
import { IngestRequestSchema } from "./ingestion-types.js";
import type { RetrievalOperation } from "./retrieval.js";
import { FairScheduler, type SchedulingOptions } from "./scheduling.js";
import { performance } from "node:perf_hooks";
import { diagnosticCorrelation, type HostDiagnostic } from "./diagnostics.js";
import {
  accessPolicy,
  authenticatedPrincipal,
  grantsMode,
  type HostAuthentication,
} from "./authorization.js";
export type {
  AccessPolicy,
  AuthenticatedPrincipal,
  HostAuthentication,
} from "./authorization.js";

export interface AccessToken {
  /** Host administration. Never inferred from ordinary provider/run access. */
  manageProviders?: boolean;
  jobs?: JobOperation[];
  sessions?: SessionOperation[];
  /** Use at least 32 random characters. Authentication compares SHA-256 token digests. */
  token: string;
  subject: string;
  providers: string[];
  tools?: string[];
  /** Separate permission to decide approvals; invoking tools does not grant it. */
  approveTools?: string[];
  /** Host workspace ids this token may name in a sandboxed or device run. */
  workspaces?: string[];
  /** Setup profile ids this token may name in a sandboxed run. */
  profiles?: string[];
  /** Full access to this computer through on-device runs. Only a static token can hold it. */
  deviceAccess?: DeviceAccess;
  applicationTools?: ApplicationToolGrant[];
  /** Explicit corpus allowlists for each operation. Omitted permissions deny retrieval access. */
  retrieval?: Partial<Record<RetrievalOperation, string[]>>;
}
export interface ServerOptions {
  management?: ProviderManagement;
  connections?: HostConnections;
  /** Opt-in to opaque AgenticDriver-Request-Id UUID and W3C traceparent headers. No baggage. */
  diagnosticHeaders?: boolean;
  /** Explicit store and current token policy; accepted work survives HTTP disconnects. */
  jobs?: JobWorkerOptions & {
    /** Accept sandboxed and on-device runs as jobs, within this limit. */
    nativeRuns?: NativeRuns;
    store: JobStore | ((handoff?: JobHandoff) => Promise<JobStore>);
    handoff?: JobHandoff;
    onError?(error: unknown): void;
  };
  /** Static service credentials, or authentication, never both. */
  tokens?: AccessToken[];
  /** Application-owned authentication and current resource policy. */
  authentication?: HostAuthentication;
  /**
   * Static tokens with `deviceAccess`, set by `withConnections`, which turns `tokens` into
   * `authentication`. An authentication result itself can never carry that grant.
   */
  deviceTokens?: Pick<AccessToken, "token" | "deviceAccess">[];
  host?: string;
  port?: number;
  tls?: { key: string | Buffer; cert: string | Buffer };
  allowedOrigins?: string[];
  maxConcurrentRuns?: number;
  maxConcurrentRunsPerSubject?: number;
  /** Configure here or on the driver, never both. */
  scheduling?: SchedulingOptions;
}

const diagnosticOperations = new Map<string, HostDiagnostic["operation"]>([
  ["/v1/runs", "run"],
  ["/v1/providers", "discovery"],
  ["/v1/protocol", "protocol"],
  ...["ingest", "index", "search", "delete", "retire"].map(
    (part): [string, HostDiagnostic["operation"]] => [
      `/v1/retrieval/${part}`,
      "retrieval",
    ],
  ),
  ...["submit", "read", "cancel", "events"].map(
    (part): [string, HostDiagnostic["operation"]] => [
      `/v1/jobs/${part}`,
      "job",
    ],
  ),
  ...["create", "read", "delete"].map(
    (part): [string, HostDiagnostic["operation"]] => [
      `/v1/sessions/${part}`,
      "session",
    ],
  ),
  ["/v1/tool-executions/progress", "tool"],
  ["/v1/tool-executions/results", "tool"],
  ["/v1/approvals/decisions", "approval"],
]);
const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const diagnosticOperation = (path: string | undefined) =>
  diagnosticOperations.get(path ?? "") ?? "other";

/** An authenticated, scoped execution host. Bind loopback, or provide TLS for remote listening. */
export async function serve(driver: AgenticDriver, options: ServerOptions) {
  if (
    options.jobs?.handoff !== undefined &&
    !JobHandoffSchema.safeParse(options.jobs.handoff).success
  )
    throw new DriverError(
      "INVALID_JOB_HANDOFF",
      "Supply a valid job-store inspection snapshot.",
    );
  const host = options.host ?? "127.0.0.1";
  if (!isLoopback(host) && !options.tls)
    throw new DriverError(
      "TLS_REQUIRED",
      "A non-loopback listener requires TLS key and certificate.",
    );
  if (Boolean(options.tokens?.length) === Boolean(options.authentication))
    throw new Error(
      "Configure access tokens or application authentication, never both.",
    );
  if (
    options.jobs &&
    options.authentication &&
    !options.authentication.resolveJobPrincipal
  )
    throw new Error(
      "Application authentication requires a durable principal resolver for detached jobs.",
    );
  const hashes = new Set<string>();
  const tokens = (options.tokens ?? []).map((entry) => {
    if (entry.token.length < 32 || !entry.subject || entry.subject.length > 128)
      throw new Error(
        "Tokens require at least 32 characters and a subject of 1 to 128 characters.",
      );
    const digest = createHash("sha256").update(entry.token).digest();
    if (hashes.has(digest.toString("hex")))
      throw new Error("Duplicate access token.");
    hashes.add(digest.toString("hex"));
    return {
      ...accessPolicy(entry),
      digest,
      id: digest.toString("hex"),
    };
  });
  const deviceGrants = new Map(
    [...(options.tokens ?? []), ...(options.deviceTokens ?? [])].map(
      (entry) => [sha256(entry.token), entry.deviceAccess],
    ),
  );
  const active = new Set<AbortController>();
  const requests = new Set<Promise<void>>();
  let closing = false;
  let starting = true;
  let closed: Promise<void> | undefined;
  const hasLegacyLimits =
    options.maxConcurrentRuns !== undefined ||
    options.maxConcurrentRunsPerSubject !== undefined;
  if (
    (driver.scheduler && (options.scheduling || hasLegacyLimits)) ||
    (options.scheduling && hasLegacyLimits)
  )
    throw new DriverError(
      "INVALID_SCHEDULING",
      "Configure scheduling once: on the driver, on the server, or through legacy server concurrency limits.",
    );
  const scheduler =
    driver.scheduler ??
    new FairScheduler(
      options.scheduling ?? {
        total: options.maxConcurrentRuns,
        perSubject: options.maxConcurrentRunsPerSubject,
      },
    );
  const ownsJobStore = typeof options.jobs?.store === "function";
  let jobStore: JobStore | undefined;
  let jobs: JobService | undefined;
  const hostClosing = new AbortController();
  const authenticate = async (bearer: string, signal: AbortSignal) => {
    if (options.authentication) {
      const value = await abortable(
        options.authentication.authenticate(bearer, signal),
        signal,
      );
      return value ? authenticatedPrincipal(value) : undefined;
    }
    const digest = createHash("sha256").update(bearer).digest();
    return tokens.find((entry) => timingSafeEqual(entry.digest, digest));
  };
  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    const observedAt = Date.now(),
      observedStart = performance.now();
    let correlation = options.diagnosticHeaders
      ? diagnosticCorrelation({
          requestId:
            typeof req.headers["agenticdriver-request-id"] === "string"
              ? req.headers["agenticdriver-request-id"]
              : undefined,
          traceParent:
            typeof req.headers.traceparent === "string"
              ? req.headers.traceparent
              : undefined,
        })
      : {};
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(PROTOCOL_VERSION_HEADER, PROTOCOL_VERSION);
    if (options.tls)
      res.setHeader("Strict-Transport-Security", "max-age=31536000");
    let release: (() => void) | undefined;
    let releaseConnection: (() => void) | undefined;
    const disconnected = new AbortController();
    const stopAuthentication = () => disconnected.abort();
    res.once("close", stopAuthentication);
    const authSignal = AbortSignal.any([
      disconnected.signal,
      hostClosing.signal,
    ]);
    try {
      if (starting)
        throw new DriverError(
          "HOST_STARTING",
          "The execution host is initializing its configured services.",
          true,
        );
      if (closing)
        throw new DriverError(
          "HOST_SHUTTING_DOWN",
          "The execution host is shutting down.",
          true,
        );
      const origin = req.headers.origin;
      if (origin) {
        if (!options.allowedOrigins?.includes(origin))
          throw new DriverError(
            "ORIGIN_DENIED",
            "This browser origin is not allowed.",
          );
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Expose-Headers", PROTOCOL_VERSION_HEADER);
        if (req.method === "OPTIONS") {
          res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
          res.setHeader(
            "Access-Control-Allow-Headers",
            `Authorization, Content-Type, Accept, ${PROTOCOL_VERSION_HEADER}, ${OPTIONAL_EVENTS_HEADER}${options.diagnosticHeaders ? ", AgenticDriver-Request-Id, traceparent" : ""}`,
          );
          res.writeHead(204);
          res.end();
          return;
        }
      }
      if (req.url === "/health" && req.method === "GET") {
        json(res, 200, { status: "ok", protocol: "agenticdriver.v1" });
        return;
      }
      const auth = req.headers.authorization;
      const bearer = auth?.startsWith("Bearer ") ? auth.slice(7) : "";
      if (
        req.url === "/v1/connections/exchange" &&
        req.method === "POST" &&
        options.connections
      ) {
        negotiateProtocolVersion(
          req.headers[PROTOCOL_VERSION_HEADER.toLowerCase()],
        );
        const input = await readRequest(req);
        if (
          !input ||
          typeof input !== "object" ||
          Array.isArray(input) ||
          Object.keys(input).length
        )
          throw new DriverError(
            "INVALID_INVITATION",
            "Connection exchange accepts only the invitation bearer code.",
          );
        json(res, 200, await options.connections.exchange(bearer));
        return;
      }
      const principal =
        bearer.length > 0 && bearer.length <= 4096 && !/[\s\0]/.test(bearer)
          ? await authenticate(bearer, authSignal)
          : undefined;
      if (!principal)
        throw new DriverError(
          "UNAUTHORIZED",
          "A valid driver bearer token is required.",
        );
      const deviceAccess = deviceGrants.get(sha256(bearer));
      releaseConnection = options.connections?.observeRequest?.(principal.id);
      negotiateProtocolVersion(
        req.headers[PROTOCOL_VERSION_HEADER.toLowerCase()],
      );
      if (req.url === "/v1/protocol" && req.method === "GET") {
        json(
          res,
          200,
          protocolInfo({
            clientPairing: options.connections !== undefined,
            providerManagement:
              options.management !== undefined &&
              principal.manageProviders === true,
            providerSetup:
              options.management?.setup !== undefined &&
              principal.manageProviders === true,
            providerRuntimes:
              options.management?.runtimes !== undefined &&
              principal.manageProviders === true,
            jobs: jobs !== undefined,
            sessions: driver.supportsSessions,
            applicationTools: driver.supportsApplicationTools,
            interactiveApprovals: driver.supportsInteractiveApprovals,
            idempotency: driver.supportsIdempotency,
            contextReferences: driver.supportsContextReferences,
            retrieval: driver.supportsRetrieval,
            retrievalRetirement: driver.supportsRetirement,
            pdfIngestion: driver.supportsPdfIngestion,
          }),
        );
        return;
      }
      if (
        req.url === "/v1/management/invitations" ||
        req.url === "/v1/management/connections" ||
        req.url === "/v1/management/connections/revoke"
      ) {
        if (!options.connections || principal.manageProviders !== true)
          throw new DriverError(
            "FORBIDDEN",
            "This credential cannot manage host connections.",
          );
        if (req.url === "/v1/management/invitations" && req.method === "POST")
          json(
            res,
            200,
            await options.connections.create(await readRequest(req)),
          );
        else if (
          req.url === "/v1/management/connections" &&
          req.method === "GET"
        )
          json(res, 200, await options.connections.list());
        else if (
          req.url === "/v1/management/connections/revoke" &&
          req.method === "POST"
        )
          json(
            res,
            200,
            await options.connections.revoke(await readRequest(req)),
          );
        else
          throw new DriverError(
            "INVALID_REQUEST",
            "Unsupported connection operation.",
          );
        return;
      }
      if (
        req.url === "/v1/management" ||
        req.url === "/v1/management/setup" ||
        req.url === "/v1/management/runtimes" ||
        req.url === "/v1/management/providers"
      ) {
        if (!options.management || principal.manageProviders !== true)
          throw new DriverError(
            "FORBIDDEN",
            "This credential cannot manage provider settings.",
          );
        if (req.url === "/v1/management/runtimes" && req.method === "POST") {
          if (!options.management.runtimes)
            throw new DriverError(
              "RUNTIME_UNAVAILABLE",
              "This host does not offer managed runtime installation.",
            );
          const caller = JSON.stringify([
            principal.id,
            principal.subject,
            createHash("sha256").update(bearer).digest("hex"),
          ]);
          json(
            res,
            200,
            await options.management.runtimes.request(
              await readRequest(req),
              caller,
            ),
          );
        } else if (
          req.url === "/v1/management/setup" &&
          req.method === "POST"
        ) {
          if (!options.management.setup)
            throw new DriverError(
              "SETUP_UNAVAILABLE",
              "This host does not offer owned provider sign-in.",
            );
          // Bind to the authenticated principal AND credential. Another administrator,
          // even with the same subject or a rotated token, cannot claim this interaction.
          const caller = JSON.stringify([
            principal.id,
            principal.subject,
            createHash("sha256").update(bearer).digest("hex"),
          ]);
          json(
            res,
            200,
            await options.management.setup.request(
              await readRequest(req),
              caller,
            ),
          );
        } else if (req.url === "/v1/management" && req.method === "GET")
          json(res, 200, {
            ...(await options.management.snapshot()),
            setupProfiles: await driver.inspectSetupProfiles(),
            executionProviders: principal.providers,
          });
        else if (
          req.url === "/v1/management/providers" &&
          req.method === "POST"
        )
          json(res, 200, {
            ...(await options.management.configure(await readRequest(req))),
            setupProfiles: await driver.inspectSetupProfiles(),
            executionProviders: principal.providers,
          });
        else
          throw new DriverError(
            "INVALID_REQUEST",
            "Unsupported management operation.",
          );
        return;
      }
      if (
        (req.url === "/v1/providers" ||
          req.url === "/v1/providers?refresh=true") &&
        req.method === "GET"
      ) {
        json(res, 200, {
          providers: await driver.discoverProviders({
            providers:
              principal.manageProviders === true
                ? undefined
                : principal.providers,
            refresh: req.url.endsWith("?refresh=true"),
          }),
        });
        return;
      }
      const approvalDecision = req.url === "/v1/approvals/decisions";
      const jobOperation = (
        {
          "/v1/jobs/submit": "submit",
          "/v1/jobs/read": "read",
          "/v1/jobs/cancel": "cancel",
          "/v1/jobs/events": "events",
        } as Record<string, "submit" | "read" | "cancel" | "events">
      )[req.url ?? ""];
      const sessionOperation =
        req.url === "/v1/sessions/create"
          ? "create"
          : req.url === "/v1/sessions/read"
            ? "read"
            : req.url === "/v1/sessions/delete"
              ? "delete"
              : undefined;
      const toolOperation =
        req.url === "/v1/tool-executions/progress"
          ? "progress"
          : req.url === "/v1/tool-executions/results"
            ? "results"
            : undefined;
      const retrievalOperation = (
        {
          "/v1/retrieval/search": "search",
          "/v1/retrieval/index": "index",
          "/v1/retrieval/delete": "delete",
          "/v1/retrieval/retire": "retire",
          "/v1/retrieval/ingest": "ingest",
        } as Record<string, RetrievalOperation | "ingest">
      )[req.url ?? ""];
      if (
        (req.url !== "/v1/runs" &&
          !retrievalOperation &&
          !approvalDecision &&
          !jobOperation &&
          !sessionOperation &&
          !toolOperation) ||
        req.method !== "POST"
      ) {
        json(res, 404, {
          error: new DriverError("NOT_FOUND", "Endpoint not found.").toJSON(),
        });
        return;
      }
      if (
        !/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")
      )
        throw new DriverError(
          "INVALID_REQUEST",
          "Use application/json for run requests.",
        );
      if (
        req.headers["content-encoding"] &&
        req.headers["content-encoding"] !== "identity"
      )
        throw new DriverError(
          "INVALID_REQUEST",
          "Compressed requests are not supported.",
        );
      const body = await readRequest(req);
      if (jobOperation) {
        if (!jobs)
          throw new DriverError(
            "JOBS_UNAVAILABLE",
            "This host has not enabled durable jobs.",
          );
        const identity = principal.id;
        const ceiling = {
          ...principal,
          retrieval: principal.retrieval.search,
          deviceAccess,
        };
        // Cancel observation/resolver work when its reader disconnects. The
        // persisted job has its own lifecycle and never receives this signal.
        const observation = new AbortController();
        const disconnect = () => {
          if (!res.writableEnded) observation.abort();
        };
        active.add(observation);
        res.once("close", disconnect);
        release = () => {
          active.delete(observation);
          res.off("close", disconnect);
        };
        const result =
          jobOperation === "submit"
            ? await jobs.submit(body as JobSubmit, identity, ceiling)
            : jobOperation === "read"
              ? await jobs.read(body as JobIdentity, identity, ceiling)
              : jobOperation === "cancel"
                ? await jobs.cancel(body as JobIdentity, identity, ceiling)
                : await jobs.events(
                    body as JobEventsRequest,
                    identity,
                    observation.signal,
                    ceiling,
                  );
        json(res, 200, result);
        return;
      }
      if (sessionOperation) {
        const identity = {
          subject: principal.subject,
          providers: principal.providers,
          sessions: principal.sessions,
        };
        const result =
          sessionOperation === "create"
            ? driver.createSession(body as SessionCreate, identity)
            : sessionOperation === "read"
              ? driver.readSession(body as SessionIdentity, identity)
              : driver.deleteSession(body as SessionIdentity, identity);
        json(res, 200, result);
        return;
      }
      if (toolOperation) {
        const executor = {
          subject: principal.subject,
          providers: principal.providers,
          applicationTools: principal.applicationTools.map(
            (grant) => grant.name,
          ),
        };
        const receipt =
          toolOperation === "progress"
            ? driver.reportToolProgress(body as ToolExecutionIdentity, executor)
            : driver.completeTool(body as ToolExecutionResult, executor);
        json(res, 200, receipt);
        return;
      }
      if (approvalDecision) {
        // A waiting run occupies a slot. Its decision must not compete for that slot.
        // Validate the original body inside the driver, including exact argument preservation.
        const result = driver.decideApproval(body as ApprovalDecision, {
          subject: principal.subject,
          providers: principal.providers,
          approveTools: principal.approveTools,
          device: deviceAccess !== undefined,
        });
        json(res, 200, result);
        return;
      }
      const retrievalSchema =
        retrievalOperation === "ingest"
          ? IngestRequestSchema
          : retrievalOperation === "search"
            ? RetrievalSearchSchema
            : retrievalOperation === "index"
              ? RetrievalIndexRequestSchema
              : retrievalOperation === "retire"
                ? RetrievalRetireSchema
                : RetrievalDeleteSchema;
      const parsedRetrieval = retrievalOperation
        ? retrievalSchema.safeParse(body)
        : undefined;
      if (parsedRetrieval && !parsedRetrieval.success)
        throw new DriverError(
          "INVALID_RETRIEVAL",
          "The retrieval request does not match the schema.",
        );
      const retrievalRequest = parsedRetrieval?.data;
      const request = retrievalOperation
        ? undefined
        : driver.validate(body as RunRequest);

      if (closing)
        throw new DriverError(
          "HOST_SHUTTING_DOWN",
          "The execution host is shutting down.",
          true,
        );
      if (
        (request &&
          (!principal.providers.includes(request.provider) ||
            request.tools?.some((name) =>
              request.applicationTools?.some(
                (definition) => definition.name === name,
              )
                ? !principal.applicationTools.some(
                    (grant) => grant.name === name,
                  )
                : !principal.tools.includes(name),
            ) ||
            (request.retrieval &&
              !principal.retrieval.search.includes(request.retrieval.corpus)) ||
            !grantsMode(request.mode, { ...principal, deviceAccess }))) ||
        (retrievalOperation &&
          !principal.retrieval[
            retrievalOperation === "ingest" ? "index" : retrievalOperation
          ].includes(retrievalRequest!.corpus))
      )
        throw new DriverError(
          "FORBIDDEN",
          "This token cannot access the requested provider, tools, run mode or retrieval operation.",
        );
      const controller = new AbortController();
      active.add(controller);
      const disconnect = () => {
        if (!res.writableEnded) controller.abort();
      };
      res.once("close", disconnect);
      release = () => {
        active.delete(controller);
        res.off("close", disconnect);
      };
      const ticket = scheduler.submit(
        request
          ? driver.usageIdentity(request.provider, principal.subject)
          : { subject: principal.subject },
        controller.signal,
      );
      const cleanup = release;
      release = () => {
        ticket.release();
        cleanup();
      };
      const runOptions = {
        diagnostics: (correlation =
          driver.diagnostics?.correlation(request?.metadata, correlation) ??
          correlation),
        admission: async () => {
          await ticket.wait();
          if (options.authentication) {
            const current = await authenticate(bearer, authSignal);
            if (
              !current ||
              current.id !== principal.id ||
              JSON.stringify(accessPolicy(current)) !==
                JSON.stringify(accessPolicy(principal))
            )
              throw new DriverError(
                "FORBIDDEN",
                "The application's authorization changed before execution.",
              );
          }
        },
        sessionOperations: principal.sessions,
        subject: principal.subject,
        signal: controller.signal,
        applicationToolApprovals: principal.applicationTools
          .filter((grant) => grant.requiresApproval !== false)
          .map((grant) => grant.name),
        workspaces: principal.workspaces,
        profiles: principal.profiles,
        deviceAccess,
        providers: principal.providers,
      };
      if (retrievalOperation) {
        await runOptions.admission();
        const result =
          retrievalOperation === "ingest"
            ? await driver.ingestContext(
                IngestRequestSchema.parse(retrievalRequest),
                runOptions,
              )
            : retrievalOperation === "search"
              ? await driver.searchContext(
                  RetrievalSearchSchema.parse(retrievalRequest),
                  runOptions,
                )
              : retrievalOperation === "index"
                ? await driver.indexContext(
                    RetrievalIndexRequestSchema.parse(retrievalRequest),
                    runOptions,
                  )
                : retrievalOperation === "retire"
                  ? await driver.retireContext(
                      RetrievalRetireSchema.parse(retrievalRequest),
                      runOptions,
                    )
                  : await driver.deleteContext(
                      RetrievalDeleteSchema.parse(retrievalRequest),
                      runOptions,
                    );
        json(res, 200, result);
        return;
      }
      if (req.headers.accept?.includes("text/event-stream")) {
        const events = driver.stream(request!, runOptions);
        // Claims and conflicts must be resolved before a successful stream response is committed.
        let next = await events.next();
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "X-Accel-Buffering": "no",
        });
        res.flushHeaders();
        const heartbeat = setInterval(() => {
          if (!res.destroyed && !res.writableNeedDrain)
            res.write(": heartbeat\n\n");
        }, 15_000);
        try {
          while (!next.done) {
            const event = next.value;
            if (res.destroyed) break;
            if (
              !res.write(
                `id: ${event.sequence}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
              )
            )
              await once(res, "drain", { signal: controller.signal });
            next = await events.next();
          }
        } finally {
          clearInterval(heartbeat);
          await events.return(undefined);
        }
        res.end();
      } else json(res, 200, await driver.run(request!, runOptions));
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const failure = publicError(error);
      json(res, statusFor(failure.code), { error: failure.toJSON() });
    } finally {
      res.off("close", stopAuthentication);
      disconnected.abort();
      release?.();
      releaseConnection?.();
      driver.diagnostics?.host(
        diagnosticOperation(req.url),
        observedAt,
        Math.max(0, performance.now() - observedStart),
        !res.writableEnded
          ? "cancelled"
          : res.statusCode >= 500
            ? "failed"
            : res.statusCode >= 400
              ? "rejected"
              : "completed",
        correlation,
      );
    }
  };
  const handle = (req: IncomingMessage, res: ServerResponse) => {
    const pending = handler(req, res);
    requests.add(pending);
    void pending.finally(() => requests.delete(pending)).catch(() => {});
  };
  const server = options.tls
    ? httpsServer({ ...options.tls, minVersion: "TLSv1.2" }, handle)
    : httpServer(handle);
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 7433, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  try {
    // Do not claim queued work until TLS and the listener have started successfully.
    jobStore =
      typeof options.jobs?.store === "function"
        ? await options.jobs.store(options.jobs.handoff)
        : options.jobs?.store;
    if (options.jobs && jobStore)
      jobs = await JobService.open(driver, {
        ...options.jobs,
        store: jobStore,
        scheduler,
        resolvePrincipal: async (id) => {
          const resolved = options.authentication
            ? await abortable(
                options.authentication.resolveJobPrincipal!(
                  id,
                  hostClosing.signal,
                ),
                hostClosing.signal,
              )
            : tokens.find((entry) => entry.id === id);
          const token = resolved ? authenticatedPrincipal(resolved) : undefined;
          if (token && token.id !== id) return undefined;
          return token
            ? {
                ...token,
                retrieval: token.retrieval.search,
                deviceAccess: deviceGrants.get(id),
              }
            : undefined;
        },
      });
    starting = false;
  } catch (error) {
    await jobs?.close();
    if (ownsJobStore) await jobStore?.close?.();
    const stopped = new Promise<void>((resolve) =>
      server.close(() => resolve()),
    );
    server.closeAllConnections();
    await stopped;
    throw error;
  }
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Could not determine server address.");
  return {
    url: `${options.tls ? "https" : "http"}://${host.includes(":") ? `[${host}]` : host}:${address.port}`,
    close(): Promise<void> {
      return (closed ??= (async () => {
        closing = true;
        hostClosing.abort();
        const stopped = new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
        for (const controller of active) controller.abort();
        const stoppedJobs = jobs?.close();
        server.closeAllConnections();
        await stopped;
        // Let cancellation persist terminal records and release per-run resources.
        await Promise.allSettled([...requests]);
        try {
          await stoppedJobs;
        } finally {
          try {
            await options.management?.setup?.close();
          } finally {
            try {
              await options.management?.runtimes?.close();
            } finally {
              if (ownsJobStore) await jobStore?.close?.();
            }
          }
        }
      })());
    },
  };
}

function json(res: ServerResponse, status: number, value: unknown) {
  if (res.destroyed) return;
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}
function statusFor(code: string) {
  if (code === "RUNTIME_NOT_FOUND") return 404;
  if (code === "RUNTIME_BUSY") return 409;
  if (code === "INVALID_RUNTIME_REQUEST") return 400;
  if (code.startsWith("RUNTIME_")) return 503;
  if (code === "SETUP_NOT_FOUND") return 404;
  if (code === "SETUP_CAPACITY") return 429;
  if (code === "SETUP_UNAVAILABLE") return 503;
  if (code === "INVALID_SETUP_REQUEST") return 400;
  if (
    [
      "SETUP_NEW_INSTANCE_REQUIRED",
      "SETUP_FINISHED",
      "SETUP_NOT_READY",
    ].includes(code)
  )
    return 409;
  if (code === "INVITATION_REJECTED") return 401;
  if (code === "INVALID_INVITATION") return 400;
  if (code === "CONNECTION_CAPACITY") return 429;
  if (["CONNECTION_STORE_BUSY", "CONNECTION_STORE_UNAVAILABLE"].includes(code))
    return 503;
  if (
    ["CONFIG_CONFLICT", "CONFIG_BUSY", "PROVIDER_IDENTITY_CHANGED"].includes(
      code,
    )
  )
    return 409;
  if (["INVALID_CONFIG", "UNSUPPORTED_CONFIGURATION"].includes(code))
    return 400;
  if (code === "CONFIG_WRITE_FAILED") return 503;
  // A reader of stored events tries again after 502, 503 and 504. None of these will change.
  if (
    ["INVALID_JOB", "INVALID_JOB_CURSOR", "JOB_REQUEST_UNSUPPORTED"].includes(
      code,
    )
  )
    return 400;
  if (["CONTEXT_REPLAY_UNAVAILABLE", "CONTEXT_CHANGED"].includes(code))
    return 409;
  if (code === "CONTEXT_NOT_FOUND") return 404;
  if (code === "CONTEXT_EXPIRED") return 410;
  if (code === "JOB_NOT_FOUND") return 404;
  if (code === "JOB_EXPIRED") return 410;
  if (["JOB_STORE_FULL", "JOB_WORKER_BUSY"].includes(code)) return 429;
  if (["JOB_EVENT_CONFLICT", "JOB_ACCOUNT_CHANGED"].includes(code)) return 409;
  if (
    [
      "JOBS_UNAVAILABLE",
      "JOB_STORE_ERROR",
      "JOB_STORE_CLOSED",
      "JOB_LEASE_LOST",
    ].includes(code)
  )
    return 503;
  if (code === "SESSION_NOT_FOUND") return 404;
  if (
    [
      "SESSION_REVISION_CONFLICT",
      "SESSION_BUSY",
      "SESSION_INTERRUPTED",
      "SESSION_PROVIDER_MISMATCH",
      "SESSION_ACCOUNT_CHANGED",
    ].includes(code)
  )
    return 409;
  if (code === "SESSION_CAPACITY") return 429;
  if (code === "SESSION_STORE_ERROR") return 503;
  if (
    [
      "SESSIONS_UNAVAILABLE",
      "INVALID_SESSION",
      "UNSUPPORTED_CONTINUATION",
      "SESSION_ACCOUNT_REQUIRED",
      "SESSION_HISTORY_CONFLICT",
      "SESSION_CONTEXT_UNSUPPORTED",
      "SESSION_CONTEXT_LIMIT",
      "INVALID_SESSION_STATE",
    ].includes(code)
  )
    return 400;
  if (code === "UNAUTHORIZED") return 401;
  if (["AUTH_UNAVAILABLE", "INVALID_AUTH_POLICY"].includes(code)) return 503;
  if (["APPROVAL_NOT_FOUND", "TOOL_EXECUTION_NOT_FOUND"].includes(code))
    return 404;
  if (
    [
      "APPROVAL_MISMATCH",
      "TOOL_EXECUTION_MISMATCH",
      "TOOL_DEFINITION_CONFLICT",
    ].includes(code)
  )
    return 409;
  if (
    [
      "FORBIDDEN",
      "ORIGIN_DENIED",
      "APPROVAL_REQUIRED",
      "APPROVAL_DENIED",
    ].includes(code)
  )
    return 403;
  if (code === "BODY_TOO_LARGE") return 413;
  if (
    [
      "IDEMPOTENCY_CONFLICT",
      "OPERATION_IN_PROGRESS",
      "OPERATION_UNCERTAIN",
      "TOOL_OUTCOME_UNCERTAIN",
      "SOURCE_CONFLICT",
      "SOURCE_RETIRED",
      "RETIREMENT_FULL",
      "CHUNK_CONFLICT",
      "INDEX_INCOMPATIBLE",
    ].includes(code)
  )
    return 409;
  if (
    [
      "APPROVAL_AUDIT_FAILED",
      "OPERATION_STORE_ERROR",
      "OPERATION_STORE_FULL",
      "OPERATION_RECORD_LIMIT",
      "HOST_SHUTTING_DOWN",
      "HOST_STARTING",
      "WORKSPACE_UNAVAILABLE",
      "SANDBOX_UNAVAILABLE",
      "RESOURCE_POLICY_UNAVAILABLE",
    ].includes(code)
  )
    return 503;
  if (
    [
      "BUSY",
      "QUEUE_FULL",
      "RATE_LIMITED",
      "APPROVAL_CAPACITY",
      "TOOL_EXECUTOR_CAPACITY",
    ].includes(code)
  )
    return 429;
  if (code === "IDLE_TIMEOUT" || code === "TIMEOUT") return 504;
  if (
    [
      "RESOURCE_LIMIT",
      "RESOURCE_USAGE_UNKNOWN",
      "RESOURCE_ADMISSION_DENIED",
    ].includes(code)
  )
    return 403;
  if (code === "ADMISSION_IDENTITY_REQUIRED") return 503;
  if (
    [
      "INVALID_TOOL_EXECUTION",
      "INVALID_TOOL_OUTPUT",
      "TOOL_OUTPUT_LIMIT",
      "TOOL_DEFINITION_LIMIT",
      "APPLICATION_TOOLS_UNAVAILABLE",
      "TOOL_STREAM_REQUIRED",
      "INVALID_APPROVAL",
      "APPROVAL_UNAVAILABLE",
      "APPROVAL_POLICY",
      "APPROVAL_STREAM_REQUIRED",
      "INVALID_REQUEST",
      "IDEMPOTENCY_UNAVAILABLE",
      "INVALID_SCHEMA",
      "UNKNOWN_PROVIDER",
      "UNKNOWN_TOOL",
      "UNSUPPORTED_MODEL",
      "UNSUPPORTED_TOOLS",
      "UNSUPPORTED_CAPABILITY",
      "UNKNOWN_WORKSPACE",
      "UNKNOWN_PROFILE",
      "NATIVE_TOOLS_CONFLICT",
      "RESERVED_TOOL_NAME",
      "UNSUPPORTED_PROTOCOL_VERSION",
      "INVALID_RETRIEVAL",
      "INVALID_INGESTION",
      "INVALID_DOCUMENT",
      "DOCUMENT_LIMIT",
      "EMPTY_DOCUMENT",
      "EMPTY_EXTRACTION",
      "OCR_REQUIRED",
      "PDF_EXTRACTOR_REQUIRED",
      "PDF_ENCRYPTED",
      "PDF_PERMISSIONS",
      "RETRIEVAL_UNAVAILABLE",
      "RETIREMENT_UNAVAILABLE",
      "NO_RETRIEVAL_EVIDENCE",
    ].includes(code)
  )
    return 400;
  if (code === "INTERNAL_ERROR") return 500;
  return 502;
}
async function readRequest(req: IncomingMessage): Promise<unknown> {
  if (Number(req.headers["content-length"] ?? 0) > 1_000_000)
    throw new DriverError("BODY_TOO_LARGE", "Requests must not exceed 1 MB.");
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    const buffer = Buffer.from(chunk as Uint8Array);
    bytes += buffer.length;
    if (bytes > 1_000_000)
      throw new DriverError("BODY_TOO_LARGE", "Requests must not exceed 1 MB.");
    chunks.push(buffer);
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.concat(chunks),
    );
    return JSON.parse(text) as RunRequest;
  } catch {
    throw new DriverError(
      "INVALID_REQUEST",
      "The request must contain valid UTF-8 JSON.",
    );
  }
}
