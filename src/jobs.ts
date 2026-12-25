import { randomUUID } from "node:crypto";
import { z } from "zod";
import { AgenticDriver } from "./driver.js";
import { abortable, DriverError, publicError } from "./errors.js";
import { FairScheduler, type AdmissionTicket } from "./scheduling.js";
import { newOperation, operationKey } from "./operations.js";
import {
  JobEventsRequestSchema,
  JobHandoffSchema,
  type JobHandoff,
  JobIdentitySchema,
  JobOperationSchema,
  JobSubmitSchema,
  JobWorkerOptionsSchema,
  DEFAULT_NATIVE_RUNS,
  NativeRunsSchema,
  type JobEventPage,
  type JobEventsRequest,
  type JobIdentity,
  type JobInfo,
  type JobOperation,
  type JobSubmit,
  type JobWorkerOptions,
  type NativeRunLimits,
  type NativeRuns,
} from "./job-types.js";
import { activeTime } from "./active-time.js";
import { grantsMode } from "./authorization.js";
import { DeviceAccessSchema } from "./approval-types.js";
import type { JobStore, JobRecord } from "./job-store.js";
import { SessionOperationSchema } from "./session-types.js";
import type { RunRequest } from "./types.js";
export * from "./job-types.js";
export type * from "./job-store.js";
export { SqliteJobStore } from "./sqlite-job-store.js";

const principalSchema = z.object({
  subject: z.string().min(1).max(128),
  providers: z.array(z.string()),
  tools: z.array(z.string()).default([]),
  jobs: z.array(JobOperationSchema),
  retrieval: z.array(z.string()).default([]),
  approveTools: z.array(z.string()).default([]),
  workspaces: z.array(z.string()).default([]),
  profiles: z.array(z.string()).default([]),
  deviceAccess: DeviceAccessSchema.optional(),
  sessions: z.array(SessionOperationSchema).default([]),
});
export type JobPrincipal = z.input<typeof principalSchema>;
export interface JobServiceOptions extends JobWorkerOptions {
  store: JobStore;
  /** Explicit conditional adoption; unsupported stores refuse instead of falling back. */
  handoff?: JobHandoff;
  /** Resolve current authority at every API call, before dispatch and while work is active. */
  resolvePrincipal(
    id: string,
  ): JobPrincipal | undefined | Promise<JobPrincipal | undefined>;
  /** The limit for sandboxed and on-device runs, two hours by default. False refuses them. */
  nativeRuns?: NativeRuns;
  /** Share host admission with foreground runs. Defaults to the driver's scheduler or standard caps. */
  scheduler?: FairScheduler;
  onError?(error: unknown): void;
}

const nativeRun = (request: RunRequest) =>
  request.mode !== undefined && request.mode !== "restricted";

/** Explicit detached execution. This service owns no application checkpoints or canonical domain state. */
export class JobService {
  private readonly owner = randomUUID();
  private store: JobStore;
  private ownsStore = false;
  private readonly controller = new AbortController();
  private readonly active = new Map<
    string,
    { record: JobRecord; controller: AbortController; pending: Promise<void> }
  >();
  private readonly worker: ReturnType<typeof JobWorkerOptionsSchema.parse>;
  private readonly scheduler: FairScheduler;
  private readonly nativeRuns?: NativeRunLimits;
  private timer?: ReturnType<typeof setInterval>;
  private heartbeat?: ReturnType<typeof setInterval>;
  private pumping?: Promise<void>;
  private lastCandidate?: string;
  private renewing?: Promise<void>;
  private closing?: Promise<void>;
  private constructor(
    private readonly driver: AgenticDriver,
    private readonly options: JobServiceOptions,
  ) {
    this.store = options.store;
    const parsed = JobWorkerOptionsSchema.safeParse({
      leaseMs: options.leaseMs,
      pollIntervalMs: options.pollIntervalMs,
      maxWorkers: options.maxWorkers,
    });
    if (
      !parsed.success ||
      typeof options.resolvePrincipal !== "function" ||
      (options.nativeRuns !== undefined &&
        !NativeRunsSchema.safeParse(options.nativeRuns).success)
    )
      throw new DriverError(
        "INVALID_JOB_CONFIG",
        "Configure a current principal resolver and bounded worker settings.",
      );
    this.worker = parsed.data;
    this.nativeRuns =
      options.nativeRuns === false
        ? undefined
        : (options.nativeRuns ?? DEFAULT_NATIVE_RUNS);
    this.scheduler =
      options.scheduler ?? driver.scheduler ?? new FairScheduler();
  }
  static async open(
    driver: AgenticDriver,
    options: JobServiceOptions,
  ): Promise<JobService> {
    const service = new JobService(driver, options);
    if (options.handoff !== undefined) {
      const request = JobHandoffSchema.safeParse(options.handoff);
      if (!request.success)
        throw new DriverError(
          "INVALID_JOB_HANDOFF",
          "Supply a valid job-store inspection snapshot.",
        );
      if (!options.store.acquireQuiet)
        throw new DriverError(
          "JOB_HANDOFF_UNSUPPORTED",
          "This store does not support conditional acquisition. No ordinary worker was started.",
        );
      service.store = await options.store.acquireQuiet(
        service.owner,
        service.worker.leaseMs,
        request.data.snapshot,
      );
      service.ownsStore = service.store !== options.store;
    } else await service.store.acquire(service.owner, service.worker.leaseMs);
    service.timer = setInterval(
      () => service.kick(),
      service.worker.pollIntervalMs,
    );
    service.heartbeat = setInterval(
      () => service.renew(),
      Math.floor(service.worker.leaseMs / 3),
    );
    service.timer.unref();
    service.heartbeat.unref();
    service.kick();
    return service;
  }
  private assertOpen() {
    if (this.controller.signal.aborted)
      throw new DriverError(
        "JOBS_UNAVAILABLE",
        "The durable job worker is stopped. Reconnect to its replacement host to inspect accepted work.",
      );
  }
  private async principal(
    id: string,
    operation: JobOperation,
    expectedSubject?: string,
    ceiling?: JobPrincipal,
  ) {
    const parsed = principalSchema.safeParse(
      await abortable(
        Promise.resolve(this.options.resolvePrincipal(id)),
        this.controller.signal,
      ),
    );
    if (
      !parsed.success ||
      !parsed.data.jobs.includes(operation) ||
      (expectedSubject && parsed.data.subject !== expectedSubject)
    )
      throw new DriverError(
        "FORBIDDEN",
        "Current host credentials do not grant this job operation.",
      );
    if (ceiling) {
      const limit = principalSchema.safeParse(ceiling);
      if (
        !limit.success ||
        limit.data.subject !== parsed.data.subject ||
        !limit.data.jobs.includes(operation)
      )
        throw new DriverError(
          "FORBIDDEN",
          "The request credential does not grant this job operation.",
        );
      const both = (
        key:
          | "providers"
          | "tools"
          | "retrieval"
          | "approveTools"
          | "workspaces"
          | "profiles",
      ) => parsed.data[key].filter((value) => limit.data[key].includes(value));
      const access = [parsed.data.deviceAccess, limit.data.deviceAccess];
      return {
        ...parsed.data,
        providers: both("providers"),
        tools: both("tools"),
        jobs: parsed.data.jobs.filter((value) =>
          limit.data.jobs.includes(value),
        ),
        retrieval: both("retrieval"),
        approveTools: both("approveTools"),
        workspaces: both("workspaces"),
        profiles: both("profiles"),
        sessions: parsed.data.sessions.filter((value) =>
          limit.data.sessions.includes(value),
        ),
        deviceAccess: access.includes(undefined)
          ? undefined
          : access.includes("ask")
            ? ("ask" as const)
            : ("unattended" as const),
      };
    }
    return parsed.data;
  }
  /** Reading or cancelling needs the run's resources, not the right to decide for it. */
  private scope(
    request: RunRequest,
    principal: z.infer<typeof principalSchema>,
    executes = true,
  ) {
    if (
      !principal.providers.includes(request.provider) ||
      request.tools?.some((name) => !principal.tools.includes(name)) ||
      (request.retrieval &&
        !principal.retrieval.includes(request.retrieval.corpus)) ||
      (request.workspace &&
        !principal.workspaces.includes(request.workspace)) ||
      (request.profile && !principal.profiles.includes(request.profile)) ||
      (request.session &&
        !principal.sessions.includes("continue") &&
        (executes || !principal.sessions.includes("read"))) ||
      (executes
        ? !grantsMode(request.mode, principal) ||
          // The grant may have changed since the job was accepted.
          (request.mode === "device" &&
            principal.deviceAccess === "ask" &&
            !request.approvals)
        : request.mode === "device" && !principal.deviceAccess)
    )
      throw new DriverError(
        "FORBIDDEN",
        "Current job credentials do not grant the requested provider, tools, corpus, folder, conversation or run mode.",
      );
  }
  private validate(request: RunRequest) {
    // Application tool tickets belong to a foreground host process. Persisting a dispatch
    // event would invite an application to repeat side effects after reconnect.
    const native = nativeRun(request);
    if (
      request.applicationTools ||
      (request.approvals && !native) ||
      request.idempotencyKey
    )
      throw new DriverError(
        "JOB_REQUEST_UNSUPPORTED",
        "Detached jobs use their own deduplication key and registered host tools. Application executors and interactive approvals of host tools require foreground runs.",
      );
    if (native && !this.nativeRuns)
      throw new DriverError(
        "JOB_REQUEST_UNSUPPORTED",
        "The host owner has turned off sandboxed and on-device jobs. Use a foreground run.",
      );
    if (native && request.approvals && !request.approvals.expiresAfterMs)
      throw new DriverError(
        "JOB_REQUEST_UNSUPPORTED",
        "A detached run holds a place on its account while it waits. Set approvals.expiresAfterMs to say for how long.",
      );
    return this.driver.validate(request);
  }
  private account(request: RunRequest, subject: string) {
    const identity = this.driver.usageIdentity(request.provider, subject);
    if (!identity.accountId)
      throw new DriverError(
        "JOB_ACCOUNT_REQUIRED",
        "Bind an explicit host and account identity before accepting durable jobs.",
      );
    return { hostId: identity.hostId, accountId: identity.accountId };
  }
  async submit(
    input: JobSubmit,
    principalId: string,
    ceiling?: JobPrincipal,
  ): Promise<JobInfo> {
    this.assertOpen();
    const parsed = JobSubmitSchema.safeParse(input);
    if (!parsed.success)
      throw new DriverError(
        "INVALID_JOB",
        "The job submission does not match the schema.",
      );
    const principal = await this.principal(
      principalId,
      "submit",
      undefined,
      ceiling,
    );
    const request = this.validate(parsed.data.request);
    this.scope(request, principal);
    const account = this.account(request, principal.subject);
    const record = await this.store.submit({
      request,
      subject: principal.subject,
      principal: principalId,
      account,
      keyHash: operationKey(principal.subject, parsed.data.key),
      fingerprint: newOperation(request, "fingerprint").fingerprint,
    });
    this.kick();
    return structuredClone(record.info);
  }
  private async lookup(
    input: JobIdentity,
    principalId: string,
    operation: "read" | "cancel",
    ceiling?: JobPrincipal,
  ) {
    this.assertOpen();
    const parsed = JobIdentitySchema.safeParse(input);
    if (!parsed.success)
      throw new DriverError("INVALID_JOB", "Supply a valid job identity.");
    const principal = await this.principal(
      principalId,
      operation,
      undefined,
      ceiling,
    );
    const record = await this.store.read(principal.subject, parsed.data.id);
    this.scope(record.request, principal, false);
    return { record, principal };
  }
  async read(
    input: JobIdentity,
    principalId: string,
    ceiling?: JobPrincipal,
  ): Promise<JobInfo> {
    return structuredClone(
      (await this.lookup(input, principalId, "read", ceiling)).record.info,
    );
  }
  async cancel(
    input: JobIdentity,
    principalId: string,
    ceiling?: JobPrincipal,
  ): Promise<JobInfo> {
    const { record } = await this.lookup(input, principalId, "cancel", ceiling);
    const cancelled = await this.store.cancel(record.subject, record.info.id);
    this.active
      .get(record.info.id)
      ?.controller.abort(
        new DriverError(
          "CANCELLED",
          "The application cancelled this detached job.",
        ),
      );
    return structuredClone(cancelled.info);
  }
  async events(
    input: JobEventsRequest,
    principalId: string,
    signal?: AbortSignal,
    ceiling?: JobPrincipal,
  ): Promise<JobEventPage> {
    const parsed = JobEventsRequestSchema.safeParse(input);
    if (!parsed.success)
      throw new DriverError(
        "INVALID_JOB_CURSOR",
        "Supply a nonnegative cursor and a page size from 1 to 100.",
      );
    const { record, principal } = await this.lookup(
      { id: parsed.data.id },
      principalId,
      "read",
      ceiling,
    );
    if (parsed.data.after > record.info.cursor)
      throw new DriverError(
        "INVALID_JOB_CURSOR",
        "The cursor is ahead of this job's committed event log.",
      );
    const references = record.request.attachments?.some(
      (input) => input.type === "reference",
    );
    if (
      (references || record.request.retrieval) &&
      record.info.state !== "completed"
    )
      throw new DriverError(
        "CONTEXT_REPLAY_UNAVAILABLE",
        "Evidence-backed job events require a complete snapshot to reauthorize. Inspect job status and reconcile interrupted evidence in the application.",
        false,
        "uncertain",
      );
    await this.driver.authorizeReplay(
      record.request,
      record.info.runId,
      record.events,
      { subject: record.subject, signal },
    );
    const events = [] as JobRecord["events"];
    let bytes = 0;
    for (const stored of record.events.slice(
      parsed.data.after,
      parsed.data.after + (parsed.data.limit ?? 100),
    )) {
      // Grants may have changed since the job ran.
      const event =
        stored.type === "run.failed" && stored.error.alternatives
          ? {
              ...stored,
              error: {
                ...stored.error,
                alternatives: stored.error.alternatives.filter((id) =>
                  principal.providers.includes(id),
                ),
              },
            }
          : stored;
      const size = Buffer.byteLength(JSON.stringify(event));
      if (events.length && bytes + size > 1_500_000) break;
      events.push(event);
      bytes += size;
    }
    const nextCursor = events.at(-1)?.sequence ?? parsed.data.after;
    return {
      job: structuredClone(record.info),
      events: structuredClone(events),
      nextCursor,
      hasMore: nextCursor < record.info.cursor,
    };
  }
  private kick() {
    if (this.pumping || this.controller.signal.aborted) return;
    this.pumping = this.pump()
      .catch((error) => this.fatal(error))
      .finally(() => {
        this.pumping = undefined;
      });
  }
  private renew() {
    if (this.renewing || this.controller.signal.aborted) return;
    this.renewing = this.store
      .renew(this.owner, this.worker.leaseMs)
      .catch((error) => this.fatal(error))
      .finally(() => {
        this.renewing = undefined;
      });
  }
  private fatal(error: unknown) {
    try {
      this.options.onError?.(error);
    } catch {
      /* Diagnostics never affect fencing. */
    }
    this.controller.abort(
      new DriverError(
        "JOB_LEASE_LOST",
        "The job worker lost storage ownership.",
        false,
        "uncertain",
      ),
    );
    clearInterval(this.timer);
    clearInterval(this.heartbeat);
    for (const entry of this.active.values())
      entry.controller.abort(this.controller.signal.reason);
  }
  private async pump() {
    const records = await this.store.queued(this.owner);
    for (const entry of this.active.values()) {
      if (!entry.controller.signal.aborted) {
        try {
          this.scope(
            entry.record.request,
            await this.principal(
              entry.record.principal,
              "submit",
              entry.record.subject,
            ),
          );
        } catch (error) {
          entry.controller.abort(publicError(error));
        }
      }
      const current = await this.store
        .read(entry.record.subject, entry.record.info.id)
        .catch((error: unknown) => {
          if (error instanceof DriverError && error.code === "JOB_EXPIRED")
            return undefined;
          throw error;
        });
      if (current?.info.cancelRequested)
        entry.controller.abort(
          new DriverError(
            "CANCELLED",
            "The application cancelled this detached job.",
          ),
        );
    }
    // One candidate per subject per round. The shared scheduler still enforces host/account caps.
    const groups = new Map<string, JobRecord[]>();
    for (const record of records)
      if (!this.active.has(record.info.id)) {
        const group = groups.get(record.subject) ?? [];
        group.push(record);
        groups.set(record.subject, group);
      }
    const candidates: JobRecord[] = [];
    while (groups.size) {
      for (const [subject, group] of groups) {
        candidates.push(group.shift()!);
        if (!group.length) groups.delete(subject);
      }
    }
    // Rotate even when admission rejects a candidate. A blocked account must not
    // monopolize the dispatch window when maxWorkers is smaller than the backlog.
    const offset =
      candidates.findIndex((record) => record.info.id === this.lastCandidate) +
      1;
    for (const record of [
      ...candidates.slice(offset),
      ...candidates.slice(0, offset),
    ]) {
      if (
        this.active.size >= this.worker.maxWorkers ||
        this.controller.signal.aborted
      )
        break;
      this.lastCandidate = record.info.id;
      const controller = new AbortController();
      const pending = this.execute(record, controller)
        .catch((error) => this.fatal(error))
        .finally(() => this.active.delete(record.info.id));
      this.active.set(record.info.id, { record, controller, pending });
    }
  }
  private async execute(record: JobRecord, controller: AbortController) {
    let ticket: AdmissionTicket | undefined;
    let clock: ReturnType<typeof activeTime> | undefined;
    // The driver has the request and has not reported anything yet.
    let handed = false;
    try {
      const principal = await this.principal(
        record.principal,
        "submit",
        record.subject,
      );
      this.scope(record.request, principal);
      const request = this.validate(record.request);
      const account = this.account(request, record.subject);
      if (
        account.hostId !== record.account.hostId ||
        account.accountId !== record.account.accountId
      )
        throw new DriverError(
          "JOB_ACCOUNT_CHANGED",
          "The accepted job's account binding has changed.",
        );
      ticket = this.scheduler.trySubmit(
        this.driver.usageIdentity(request.provider, record.subject),
        controller.signal,
      );
      if (!ticket) return;
      await ticket.wait();
      // A queued ticket can outlive a permission change. Recheck immediately before claiming execution.
      const current = await this.principal(
        record.principal,
        "submit",
        record.subject,
      );
      this.scope(request, current);
      controller.signal.throwIfAborted();
      if (!(await this.store.start(this.owner, record.info.id))) return;
      if (nativeRun(request))
        clock = activeTime(this.nativeRuns!.maxActiveMs, () =>
          controller.abort(
            new DriverError(
              "JOB_TIME_LIMIT",
              "The detached run reached the host's time limit.",
            ),
          ),
        );
      handed = true;
      for await (const event of this.driver.stream(request, {
        runId: record.info.runId,
        diagnosticQueuedAt: Date.parse(record.info.createdAt),
        subject: record.subject,
        providers: current.providers,
        workspaces: current.workspaces,
        profiles: current.profiles,
        deviceAccess: current.deviceAccess,
        sessionOperations: current.sessions,
        signal: controller.signal,
        admission: async () => {},
      })) {
        handed = false;
        // The generator is suspended here. Commit a tool.called event before requesting
        // the next item, which is what permits the underlying tool implementation to run.
        await this.store.append(this.owner, record.info.id, event);
        clock?.observe(event);
      }
    } catch (error) {
      if (this.controller.signal.aborted) return;
      if (
        error instanceof DriverError &&
        ["BUSY", "QUEUE_FULL"].includes(error.code)
      )
        return;
      // The conversation refused the turn, so nothing ran and the outcome is not uncertain.
      if (
        handed &&
        !controller.signal.aborted &&
        error instanceof DriverError &&
        error.code.startsWith("SESSION_")
      ) {
        const event = (sequence: number) => ({
          runId: record.info.runId,
          sequence,
          timestamp: new Date().toISOString(),
        });
        await this.store.append(this.owner, record.info.id, {
          ...event(1),
          type: "run.started",
          provider: record.request.provider,
          model: record.request.model,
        });
        await this.store.append(this.owner, record.info.id, {
          ...event(2),
          type: "run.failed",
          error: error.toJSON(),
        });
        return;
      }
      await this.store.fail(
        this.owner,
        record.info.id,
        publicError(error, controller.signal).toJSON(),
      );
    } finally {
      clock?.stop();
      controller.abort();
      ticket?.release();
    }
  }
  /** Queued jobs remain queued; started jobs receive a durable interruption barrier. */
  close(): Promise<void> {
    return (this.closing ??= (async () => {
      clearInterval(this.timer);
      clearInterval(this.heartbeat);
      this.controller.abort();
      await Promise.allSettled([this.pumping, this.renewing]);
      // Fence before waiting for arbitrary provider/tool teardown. No job is re-queued.
      const failures: unknown[] = [];
      try {
        await this.store.release(this.owner);
      } catch (error) {
        if (!(error instanceof DriverError && error.code === "JOB_LEASE_LOST"))
          failures.push(error);
      }
      for (const entry of this.active.values()) entry.controller.abort();
      await Promise.allSettled(
        [...this.active.values()].map((entry) => entry.pending),
      );
      if (this.ownsStore) {
        try {
          await this.store.close?.();
        } catch (error) {
          failures.push(error);
        }
      }
      if (failures.length) throw failures[0];
    })());
  }
}
