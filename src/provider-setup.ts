import { randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { DriverError, abortable } from "./errors.js";
import type {
  ManagementSnapshot,
  ProviderManagement,
} from "./management-types.js";
import { claudeSignInMethods } from "./providers/claude-sign-in.js";
import { codexDeviceMethod } from "./providers/codex-sign-in.js";
import {
  ProviderSetupInteractionSchema,
  ProviderSetupRequestSchema,
  type ProviderSetup,
  type ProviderSetupAttempt,
  type ProviderSetupConfig,
  type ProviderSetupInteraction,
  type SetupMethod,
} from "./setup-types.js";

const messages: Record<string, string> = {
  SETUP_FAILED:
    "The host could not complete this sign-in. Start a new attempt when it is ready.",
  SETUP_PROTOCOL_ERROR:
    "The native runtime returned an unsupported sign-in response.",
  SETUP_SIGN_IN_FAILED:
    "The native runtime did not complete sign-in. Check the pasted code and the account's requirements, then start again.",
  SETUP_PROFILE_UNSAFE:
    "A new private account profile is required. Existing sign-ins are preserved.",
  CLI_UNAVAILABLE:
    "The selected native executable could not be started on this host.",
  CLI_UPGRADE_REQUIRED:
    "The selected CLI did not pass this host's version checks. Install or update the managed copy and select it.",
  CONFIG_CONFLICT:
    "Host settings changed during sign-in. Refresh and start a new attempt.",
  CONFIG_BUSY:
    "Another settings writer holds the host configuration lock. Refresh and retry.",
  CONFIG_WRITE_FAILED:
    "The provider could not be saved. Refresh host settings before retrying.",
  SETUP_EXPIRED: "This sign-in attempt expired. Start a new attempt.",
};
/** Every sign-in method a host offers. Each is advertised in `providerDefinitions`. */
export const signInMethods: readonly SetupMethod[] = [
  codexDeviceMethod,
  ...claudeSignInMethods,
];
const lifetimeLimit = 15 * 60_000;
const terminal = (entry: Entry) =>
  ["succeeded", "failed", "cancelled", "expired"].includes(entry.public.phase);
interface Entry {
  public: ProviderSetupAttempt;
  method: SetupMethod;
  owner: string;
  provider: ProviderSetupConfig;
  directory: string;
  abort: AbortController;
  nativeDone: Promise<unknown>;
  queue: Promise<unknown>;
  published: boolean;
  /** One-shot hand-off of the submitted code to the method; the code is never stored. */
  deliver?: (code: string) => void;
  /** Set when the method emitted an interaction the contract does not allow. */
  violation?: boolean;
  timer?: ReturnType<typeof setTimeout>;
}
function allowed(method: SetupMethod, value: ProviderSetupInteraction) {
  if (value.type !== method.interaction) return false;
  return (
    value.type !== "browser-code" ||
    (method.browserOrigins ?? []).includes(new URL(value.url).origin)
  );
}
/** Host-owned setup state. Native processes never read or replace a shared account profile. */
export async function providerSetup(options: {
  directory: string;
  snapshot(): ManagementSnapshot;
  configure: ProviderManagement["configure"];
  /** Pure configuration checks run before any native credential interaction. */
  preflight?(provider: ProviderSetupConfig, revision: string): Promise<void>;
  /** Replaces `signInMethods`, for tests of the attempt lifecycle. */
  methods?: readonly SetupMethod[];
}): Promise<ProviderSetup> {
  const methods = options.methods ?? signInMethods;
  const root = join(options.directory, "provider-accounts");
  await mkdir(root, { recursive: true, mode: 0o700 });
  const info = await lstat(root);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    (process.platform !== "win32" &&
      (info.mode & 0o077 || info.uid !== process.getuid!()))
  )
    throw new DriverError(
      "SETUP_PROFILE_UNSAFE",
      messages.SETUP_PROFILE_UNSAFE!,
    );
  const entries = new Map<string, Entry>();
  let closed = false;
  let starts = Promise.resolve();
  const serialize = <T>(
    entry: Entry,
    operation: () => Promise<T>,
  ): Promise<T> => {
    const next = entry.queue.then(operation);
    entry.queue = next.catch(() => {});
    return next;
  };
  const view = (selected: Entry[]) => ({
    version: 2 as const,
    attempts: selected.map((e) => structuredClone(e.public)),
  });
  const touch = (entry: Entry) => {
    entry.public.updatedAt = new Date().toISOString();
  };
  async function finish(
    entry: Entry,
    phase: "failed" | "cancelled" | "expired",
    code?: string,
  ) {
    if (terminal(entry)) return;
    entry.public.phase = phase;
    delete entry.deliver;
    delete entry.public.interaction;
    delete entry.public.account;
    if (code)
      entry.public.error = {
        code,
        message: messages[code] ?? messages.SETUP_FAILED!,
      };
    touch(entry);
    clearTimeout(entry.timer);
    entry.abort.abort();
    await entry.nativeDone.catch(() => {});
    if (!entry.published)
      await rm(entry.directory, { recursive: true, force: true });
  }
  const stale = (entry: Entry) =>
    entry.public.revision !== options.snapshot().revision;
  async function current(entry: Entry) {
    if (terminal(entry)) return;
    if (Date.now() >= Date.parse(entry.public.expiresAt))
      await finish(entry, "expired", "SETUP_EXPIRED");
    else if (stale(entry)) await finish(entry, "failed", "CONFIG_CONFLICT");
  }
  async function start(
    input: Extract<
      ReturnType<typeof ProviderSetupRequestSchema.parse>,
      { action: "start" }
    >,
    caller: string,
  ) {
    if (closed)
      throw new DriverError("SETUP_UNAVAILABLE", "The host is shutting down.");
    const method = methods.find(
      (m) => m.id === input.method && m.kind === input.provider.kind,
    );
    if (!method)
      throw new DriverError(
        "SETUP_METHOD_UNSUPPORTED",
        "This host does not offer that sign-in method for this provider.",
      );
    const lifetime = Math.min(
      method.lifetimeMs ?? lifetimeLimit,
      lifetimeLimit,
    );
    const config = options.snapshot();
    if (input.revision !== config.revision)
      throw new DriverError("CONFIG_CONFLICT", messages.CONFIG_CONFLICT!);
    if (
      config.providers.some((p) => p.id === input.provider.id) ||
      [...entries.values()].some(
        (e) => !terminal(e) && e.provider.id === input.provider.id,
      )
    )
      throw new DriverError(
        "SETUP_NEW_INSTANCE_REQUIRED",
        "Use a new provider instance ID. Existing accounts cannot be replaced by sign-in.",
      );
    if (config.providers.length >= 32)
      throw new DriverError(
        "SETUP_CAPACITY",
        "The host's provider instance capacity has been reached.",
      );
    const active = [...entries.values()].filter((e) => !terminal(e));
    if (
      active.length >= 4 ||
      active.filter((e) => e.owner === caller).length >= 2
    )
      throw new DriverError(
        "SETUP_CAPACITY",
        "Finish or cancel a pending sign-in before starting another.",
      );
    for (const [key, e] of entries)
      if (entries.size >= 32 && terminal(e)) entries.delete(key);
    await options.preflight?.(input.provider, input.revision);
    if (closed)
      throw new DriverError("SETUP_UNAVAILABLE", "The host is shutting down.");
    const directory = await mkdtemp(join(root, `${method.kind}-`));
    const now = Date.now();
    const entry: Entry = {
      public: {
        id: randomUUID(),
        providerId: input.provider.id,
        accountId: input.provider.accountId,
        name: input.provider.name ?? input.provider.id,
        revision: input.revision,
        method: input.method,
        phase: "starting",
        createdAt: new Date(now).toISOString(),
        updatedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + lifetime).toISOString(),
      },
      method,
      owner: caller,
      provider: structuredClone(input.provider),
      directory,
      abort: new AbortController(),
      nativeDone: Promise.resolve(),
      queue: Promise.resolve(),
      published: false,
    };
    entries.set(entry.public.id, entry);
    // This is the native credential-flow lifetime, never a model/run timeout.
    entry.timer = setTimeout(() => {
      void serialize(entry, () =>
        finish(entry, "expired", "SETUP_EXPIRED"),
      ).catch(() => {});
    }, lifetime);
    entry.timer.unref();
    const submitted = new Promise<string>((resolve) => {
      entry.deliver = resolve;
    });
    const native = Promise.resolve().then(() =>
      method.signIn({
        binary: input.provider.binary,
        accountDirectory: directory,
        signal: entry.abort.signal,
        interaction(value) {
          if (terminal(entry)) return;
          const parsed = ProviderSetupInteractionSchema.safeParse(value);
          if (!parsed.success || !allowed(method, parsed.data)) {
            entry.violation = true;
            entry.abort.abort();
            throw new DriverError(
              "SETUP_PROTOCOL_ERROR",
              messages.SETUP_PROTOCOL_ERROR!,
            );
          }
          entry.public.phase = "waiting";
          entry.public.interaction = parsed.data;
          touch(entry);
        },
        code: () => abortable(submitted, entry.abort.signal),
        verifying() {
          if (!terminal(entry)) {
            entry.public.phase = "verifying";
            delete entry.public.interaction;
            touch(entry);
          }
        },
      }),
    );
    entry.nativeDone = native;
    void native
      .then(
        (account) =>
          serialize(entry, async () => {
            await current(entry);
            if (!terminal(entry)) {
              entry.public.phase = "ready";
              entry.public.account = account;
              delete entry.public.interaction;
              touch(entry);
            }
          }),
        (error) =>
          serialize(entry, async () => {
            const code = entry.violation
              ? "SETUP_PROTOCOL_ERROR"
              : error instanceof DriverError && messages[error.code]
                ? error.code
                : "SETUP_FAILED";
            await finish(entry, "failed", code);
          }),
      )
      .catch(() => {});
    return view([entry]);
  }
  return {
    async request(input, caller) {
      if (closed)
        throw new DriverError(
          "SETUP_UNAVAILABLE",
          "The host is shutting down.",
        );
      const parsed = ProviderSetupRequestSchema.safeParse(input);
      if (!parsed.success || !caller)
        throw new DriverError(
          "INVALID_SETUP_REQUEST",
          "Choose a supported provider setup operation.",
        );
      const request = parsed.data;
      if (request.action === "start") {
        const next = starts.then(() => start(request, caller));
        starts = next.then(
          () => {},
          () => {},
        );
        return next;
      }
      if (request.action === "list") {
        const owned = [...entries.values()].filter((e) => e.owner === caller);
        await Promise.all(owned.map((e) => serialize(e, () => current(e))));
        return view(owned);
      }
      const entry = entries.get(request.id);
      if (!entry || entry.owner !== caller)
        throw new DriverError(
          "SETUP_NOT_FOUND",
          "This sign-in attempt is unavailable to this connection.",
        );
      return serialize(entry, async () => {
        await current(entry);
        if (request.action === "status") return view([entry]);
        if (terminal(entry))
          throw new DriverError(
            "SETUP_FINISHED",
            "This sign-in attempt has finished. Refresh its status.",
          );
        if (request.action === "cancel") {
          await finish(entry, "cancelled");
          return view([entry]);
        }
        if (request.action === "submit") {
          const deliver = entry.deliver;
          if (
            entry.public.phase !== "waiting" ||
            entry.public.interaction?.type !== "browser-code" ||
            !deliver
          )
            throw new DriverError(
              "SETUP_NOT_AWAITING_CODE",
              "This sign-in attempt is not waiting for a code. Refresh its status.",
            );
          delete entry.deliver;
          entry.public.phase = "verifying";
          delete entry.public.interaction;
          touch(entry);
          deliver(request.code);
          return view([entry]);
        }
        if (entry.public.phase !== "ready")
          throw new DriverError(
            "SETUP_NOT_READY",
            "Wait for native account verification before connecting this account.",
          );
        entry.public.phase = "verifying";
        touch(entry);
        try {
          await options.configure({
            revision: entry.public.revision,
            provider: { ...entry.provider, accountDirectory: entry.directory },
          });
          entry.published = true;
          entry.public.phase = "succeeded";
          touch(entry);
          clearTimeout(entry.timer);
        } catch (error) {
          const code =
            error instanceof DriverError && messages[error.code]
              ? error.code
              : "SETUP_FAILED";
          await finish(entry, "failed", code);
        }
        return view([entry]);
      });
    },
    async close() {
      if (closed) return;
      closed = true;
      await starts;
      await Promise.all(
        [...entries.values()].map((e) =>
          serialize(e, async () => {
            clearTimeout(e.timer);
            if (!terminal(e)) await finish(e, "cancelled");
          }),
        ),
      );
    },
  };
}
