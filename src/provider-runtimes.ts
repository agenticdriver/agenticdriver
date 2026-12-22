import { constants, type Stats } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  statfs,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join, relative } from "node:path";
import { z } from "zod";
import { DriverError } from "./errors.js";
import {
  checkedCli,
  compareVersions,
  refusedVersion,
} from "./providers/cli-check.js";
import { runProcess } from "./providers/cli-process.js";
import {
  runtimeVendors,
  type Release,
  type RuntimeVendor,
} from "./runtime-releases.js";
import {
  ProviderRuntimeKindSchema,
  ProviderRuntimeRequestSchema,
  type ProviderRuntimeAttempt,
  type ProviderRuntimeInfo,
  type ProviderRuntimeKind,
  type ProviderRuntimes,
  type ProviderRuntimeSnapshot,
} from "./runtime-types.js";

const day = 24 * 60 * 60_000;
const mebibyte = 1024 * 1024;
/** Attempts the host started itself. No caller's identity can equal it. */
const host = "host:automatic";
const messages: Record<string, string> = {
  RUNTIME_DOWNLOAD_FAILED:
    "The vendor's release channel or download failed. Check this host's network and try again.",
  RUNTIME_INTEGRITY_FAILED:
    "The download did not match the vendor's published checksum or size. Nothing was installed.",
  RUNTIME_STORE_UNSAFE:
    "The private runtime directory is unavailable or unsafe. Ask the host operator to check it.",
  RUNTIME_DAMAGED:
    "The managed copy changed after it was installed. Update it now or roll back to replace it.",
  RUNTIME_INSTALL_FAILED:
    "The host could not install the runtime. Check its filesystem and tar command before retrying.",
  RUNTIME_CLEANUP_FAILED:
    "The host could not remove installation staging or its lock. Ask the host operator to inspect the private runtime directory before retrying.",
};
function fail(code: string): never {
  throw new DriverError(code, messages[code]!);
}

const semver = z.string().regex(/^\d{1,9}\.\d{1,9}\.\d{1,9}$/);
const kindState = z.object({
  automaticUpdates: z.boolean().default(true),
  /** What `rollback` returns to. */
  previous: semver.optional(),
  latest: z.object({ version: semver, since: z.iso.datetime() }).optional(),
  checkedAt: z.iso.datetime().optional(),
  /** Rolled back from: not installed again automatically. */
  held: semver.optional(),
  /** Automatic attempts that did not succeed. */
  failures: z
    .object({
      version: semver,
      count: z.number().int().positive(),
      at: z.iso.datetime(),
    })
    .optional(),
});
type KindState = z.infer<typeof kindState>;
const stateFile = z.object({
  version: z.literal(1),
  runtimes: z.partialRecord(ProviderRuntimeKindSchema, kindState),
});
/** Written at installation; describes every file of one version. */
const installFile = z.object({
  version: z.literal(1),
  runtimeVersion: semver,
  files: z
    .array(
      z.object({
        path: z.string().min(1).max(1024),
        bytes: z.number().int().nonnegative(),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
      }),
    )
    .min(1)
    .max(10_000),
});

const privateFile = (info: Stats) =>
  info.isFile() &&
  info.uid === process.getuid!() &&
  info.nlink === 1 &&
  !(info.mode & 0o077);
const stampOf = (info: Stats) =>
  [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs, info.mode].join(
    ":",
  );
async function privateDirectory(directory: string) {
  const info = await lstat(directory);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    info.uid !== process.getuid!() ||
    info.mode & 0o077
  )
    fail("RUNTIME_STORE_UNSAFE");
}
const missing = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === "ENOENT";

/** Hash one private file without following links; a change while reading is a failure. */
async function hashFile(file: string) {
  const handle = await open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const before = await handle.stat();
    if (!privateFile(before)) fail("RUNTIME_INTEGRITY_FAILED");
    const hash = createHash("sha256");
    for await (const chunk of handle.createReadStream({ autoClose: false }))
      hash.update(chunk);
    const after = await handle.stat();
    if (stampOf(before) !== stampOf(after)) fail("RUNTIME_INTEGRITY_FAILED");
    return {
      bytes: after.size,
      sha256: hash.digest("hex"),
      stamp: stampOf(after),
    };
  } finally {
    await handle.close();
  }
}
/** Regular files below a directory, by relative path. Links and devices are refused. */
async function regularFiles(directory: string) {
  const files: string[] = [];
  for (const entry of await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (entry.isDirectory()) continue;
    if (!entry.isFile()) fail("RUNTIME_INTEGRITY_FAILED");
    files.push(relative(directory, join(entry.parentPath, entry.name)));
  }
  return files.sort();
}

/** GET with redirects confined to the vendor's own origins. */
async function get(
  vendor: RuntimeVendor,
  start: string,
  signal: AbortSignal,
): Promise<Response> {
  let url = new URL(start);
  for (let redirects = 0; redirects <= 5; redirects++) {
    if (url.username || url.password || !vendor.origins.includes(url.origin))
      fail("RUNTIME_DOWNLOAD_FAILED");
    const response = await fetch(url, {
      redirect: "manual",
      signal,
      headers: {
        Accept: "application/octet-stream, application/json;q=0.9, */*;q=0.1",
        "Accept-Encoding": "identity",
        "User-Agent": "agenticdriver",
      },
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) {
      if (response.ok && response.body) return response;
      await response.body?.cancel();
      fail("RUNTIME_DOWNLOAD_FAILED");
    }
    const location = response.headers.get("location");
    await response.body?.cancel();
    if (!location) fail("RUNTIME_DOWNLOAD_FAILED");
    url = new URL(location, url);
  }
  return fail("RUNTIME_DOWNLOAD_FAILED");
}
async function readMetadata(vendor: RuntimeVendor, signal: AbortSignal) {
  try {
    return await vendor.release(async (url) => {
      const response = await get(vendor, url, signal);
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        bytes += chunk.byteLength;
        if (bytes > 4 * mebibyte) fail("RUNTIME_DOWNLOAD_FAILED");
        chunks.push(chunk);
      }
      return Buffer.concat(chunks);
    });
  } catch (error) {
    if (error instanceof DriverError) throw error;
    return fail("RUNTIME_DOWNLOAD_FAILED");
  }
}
async function download(
  vendor: RuntimeVendor,
  release: Release,
  file: string,
  signal: AbortSignal,
  progress: (bytes: number, total: number) => void,
  freeSpace: () => Promise<number>,
) {
  const response = await get(vendor, release.url, signal);
  const reader = response.body!.getReader();
  try {
    const total = Number(response.headers.get("content-length"));
    if (
      !Number.isSafeInteger(total) ||
      total <= 0 ||
      total > 1024 * mebibyte ||
      (release.bytes !== undefined && total !== release.bytes)
    )
      fail("RUNTIME_INTEGRITY_FAILED");
    // The archive and its extracted files exist side by side for a moment.
    const needed = total * (vendor.archive ? 4 : 1) + 64 * mebibyte;
    if ((await freeSpace()) < needed)
      throw new DriverError(
        "RUNTIME_STORAGE_REQUIRED",
        `This host needs at least ${Math.ceil(needed / mebibyte)} MiB free to install this release.`,
      );
    progress(0, total);
    const handle = await open(file, "wx", 0o600),
      hash = createHash(release.algorithm);
    try {
      let bytes = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        signal.throwIfAborted();
        bytes += value.byteLength;
        if (bytes > total) fail("RUNTIME_INTEGRITY_FAILED");
        hash.update(value);
        await handle.writeFile(value);
        progress(bytes, total);
      }
      if (bytes !== total || hash.digest("hex") !== release.digest)
        fail("RUNTIME_INTEGRITY_FAILED");
      await handle.sync();
    } finally {
      await handle.close();
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Executables the host user is running now, so an old version in use is not deleted. */
async function runningExecutables() {
  const running: string[] = [];
  for (const entry of await readdir("/proc"))
    if (/^\d+$/.test(entry))
      try {
        running.push(await readlink(`/proc/${entry}/exe`));
      } catch {
        /* Gone, or another user's process. */
      }
  return running;
}

export interface ManagedRuntimes extends ProviderRuntimes {
  /** One automatic pass: look for releases and install those that are due. */
  maintain(): Promise<void>;
  /**
   * A run on `binary` failed because the CLI is too old or its protocol does not match.
   * Installs a newer release at once when that is a managed copy. Never replays a run.
   */
  repair(binary: string): Promise<void>;
}

/** The sole owner of the private vendor CLI copies. See docs/provider-runtimes.md. */
export async function providerRuntimes(options: {
  directory: string;
  /** Whether a run is in progress. Automatic updates wait until none is. */
  busy?: () => boolean;
  vendors?: Record<ProviderRuntimeKind, RuntimeVendor>;
  freeSpace?: () => Promise<number>;
}): Promise<ManagedRuntimes> {
  if (process.platform !== "linux" || process.arch !== "x64")
    throw new DriverError(
      "RUNTIME_UNAVAILABLE",
      "Managed runtime installation currently supports Linux x64 hosts.",
    );
  const vendors = options.vendors ?? runtimeVendors;
  const root = join(options.directory, "provider-runtimes"),
    statePath = join(root, "state.json"),
    lockPath = join(root, ".install-lock");
  await mkdir(root, { recursive: true, mode: 0o700 });
  await privateDirectory(root);

  const freeSpace =
    options.freeSpace ??
    (async () => {
      const space = await statfs(root);
      return space.bavail * space.bsize;
    });
  interface Attempt {
    kind: ProviderRuntimeKind;
    owner: string;
    abort: AbortController;
    done: Promise<void>;
    public: ProviderRuntimeAttempt;
  }
  let closed = false,
    current: Attempt | undefined,
    queue: Promise<unknown> = Promise.resolve(),
    writes: Promise<unknown> = Promise.resolve();
  const attempts = new Map<ProviderRuntimeKind, Attempt>();
  const stamps = new Map<string, string>();
  const repairing = new Set<ProviderRuntimeKind>();
  const closing = new AbortController();
  const running = (attempt: Attempt | undefined) =>
    attempt !== undefined &&
    ["downloading", "verifying", "checking"].includes(attempt.public.phase);

  async function readState(kind: ProviderRuntimeKind): Promise<KindState> {
    let text: string;
    try {
      text = await readFile(statePath, "utf8");
    } catch (error) {
      if (missing(error)) return kindState.parse({});
      return fail("RUNTIME_STORE_UNSAFE");
    }
    try {
      return (
        stateFile.parse(JSON.parse(text)).runtimes[kind] ?? kindState.parse({})
      );
    } catch {
      return fail("RUNTIME_STORE_UNSAFE");
    }
  }
  function updateState(
    kind: ProviderRuntimeKind,
    change: (state: KindState) => void,
  ): Promise<void> {
    const write = writes.then(async () => {
      const runtimes: Partial<Record<ProviderRuntimeKind, KindState>> = {};
      for (const each of ProviderRuntimeKindSchema.options)
        runtimes[each] = await readState(each);
      change(runtimes[kind]!);
      const temporary = join(root, `.state-${randomUUID()}`);
      await writeFile(
        temporary,
        JSON.stringify({ version: 1, runtimes }, null, 2) + "\n",
        { mode: 0o600, flag: "wx" },
      );
      await rename(temporary, statePath);
    });
    writes = write.catch(() => {});
    return write;
  }

  const versionDirectory = (kind: ProviderRuntimeKind, version: string) =>
    join(root, kind, version);
  const activeLink = (kind: ProviderRuntimeKind) => join(root, kind, "active");
  async function activeVersion(kind: ProviderRuntimeKind) {
    await privateDirectory(root);
    try {
      return semver.parse(await readlink(activeLink(kind)));
    } catch (error) {
      if (missing(error)) return undefined;
      return fail("RUNTIME_DAMAGED");
    }
  }
  /** Every recorded file is present, private and unchanged, and nothing else is there. */
  async function verify(kind: ProviderRuntimeKind, version: string) {
    try {
      const directory = versionDirectory(kind, version);
      await privateDirectory(join(root, kind));
      await privateDirectory(directory);
      const recorded = installFile.parse(
        JSON.parse(await readFile(join(directory, "install.json"), "utf8")),
      );
      const names = (await regularFiles(directory)).filter(
        (name) => name !== "install.json",
      );
      if (
        recorded.runtimeVersion !== version ||
        JSON.stringify(recorded.files.map((file) => file.path)) !==
          JSON.stringify(names)
      )
        fail("RUNTIME_DAMAGED");
      for (const file of recorded.files) {
        const path = join(directory, file.path);
        const info = await lstat(path);
        if (!privateFile(info)) fail("RUNTIME_DAMAGED");
        if (stamps.get(path) === stampOf(info)) continue;
        const actual = await hashFile(path);
        if (actual.sha256 !== file.sha256 || actual.bytes !== file.bytes)
          fail("RUNTIME_DAMAGED");
        stamps.set(path, actual.stamp);
      }
    } catch {
      fail("RUNTIME_DAMAGED");
    }
  }

  async function view(
    kind: ProviderRuntimeKind,
    caller: string,
  ): Promise<ProviderRuntimeSnapshot> {
    const info: ProviderRuntimeInfo = {
      kind,
      platform: "linux-x64",
      automaticUpdates: true,
    };
    // Read before the store: a finished attempt must never appear beside older state.
    const recorded = attempts.get(kind),
      attempt = recorded && {
        ...structuredClone(recorded.public),
        canCancel: running(recorded) && recorded.owner === caller,
      };
    try {
      const { previous, latest, checkedAt, automaticUpdates } =
        await readState(kind);
      const version = await activeVersion(kind);
      Object.assign(info, {
        automaticUpdates,
        ...(latest ? { latest } : {}),
        ...(checkedAt ? { checkedAt } : {}),
        ...(previous && previous !== version ? { previous } : {}),
      });
      if (version) {
        await verify(kind, version);
        info.active = {
          version,
          binary: join(activeLink(kind), vendors[kind].executable),
        };
      }
    } catch (error) {
      const code =
        error instanceof DriverError && messages[error.code]
          ? error.code
          : "RUNTIME_STORE_UNSAFE";
      info.error = { code, message: messages[code]! };
    }
    if (attempt) info.attempt = attempt;
    return { version: 2, runtimes: [info] };
  }

  /** Ask the vendor for its latest release and record when this host first saw it. */
  async function findRelease(kind: ProviderRuntimeKind, signal: AbortSignal) {
    const release = await readMetadata(
      vendors[kind],
      AbortSignal.any([signal, closing.signal, AbortSignal.timeout(30_000)]),
    );
    const now = new Date().toISOString();
    await updateState(kind, (state) => {
      state.checkedAt = now;
      if (state.latest?.version !== release.version)
        state.latest = { version: release.version, since: now };
    });
    return release;
  }

  async function fetchVersion(
    kind: ProviderRuntimeKind,
    release: Release,
    stage: string,
    attempt: Attempt,
    touch: () => void,
  ) {
    const vendor = vendors[kind],
      signal = attempt.abort.signal;
    const files = join(stage, "files");
    await mkdir(files, { mode: 0o700 });
    const target = vendor.archive
      ? join(stage, "archive.tar.gz")
      : join(files, vendor.executable);
    await download(
      vendor,
      release,
      target,
      signal,
      (bytes, total) => {
        attempt.public.downloadBytes = bytes;
        attempt.public.totalBytes = total;
        touch();
      },
      freeSpace,
    );
    attempt.public.phase = "verifying";
    touch();
    if (vendor.archive) {
      await runProcess(
        "tar",
        [
          "--extract",
          "--gzip",
          "--file",
          target,
          "--directory",
          files,
          "--no-same-owner",
          "--no-same-permissions",
        ],
        { env: { PATH: process.env.PATH }, cwd: stage, signal },
      );
      await rm(target);
    }
    const names = await regularFiles(files);
    if (!names.includes(vendor.executable) || names.includes("install.json"))
      fail("RUNTIME_INTEGRITY_FAILED");
    for (const entry of await readdir(files, {
      recursive: true,
      withFileTypes: true,
    }))
      if (entry.isDirectory())
        await chmod(join(entry.parentPath, entry.name), 0o700);
    const recorded: z.infer<typeof installFile>["files"] = [];
    for (const path of names) {
      const file = join(files, path);
      const runnable =
        path === vendor.executable || (await lstat(file)).mode & 0o100;
      await chmod(file, runnable ? 0o700 : 0o600);
      const { bytes, sha256 } = await hashFile(file);
      recorded.push({ path, bytes, sha256 });
    }
    await writeFile(
      join(files, "install.json"),
      JSON.stringify({
        version: 1,
        runtimeVersion: release.version,
        source: { url: release.url, [release.algorithm]: release.digest },
        installedAt: new Date().toISOString(),
        files: recorded,
      }) + "\n",
      { mode: 0o600, flag: "wx" },
    );
    signal.throwIfAborted();
    // Same-filesystem publication. A damaged copy of this version is moved aside first.
    const directory = versionDirectory(kind, release.version);
    try {
      await rename(directory, join(stage, "replaced"));
    } catch (error) {
      if (!missing(error)) throw error;
    }
    await rename(files, directory);
  }

  /** Delete versions that are neither active nor kept for rollback nor running. */
  async function prune(kind: ProviderRuntimeKind) {
    const keep = [await activeVersion(kind), (await readState(kind)).previous];
    const old = (await readdir(join(root, kind))).filter(
      (name) => semver.safeParse(name).success && !keep.includes(name),
    );
    if (!old.length) return;
    const inUse = await runningExecutables();
    for (const version of old) {
      const directory = versionDirectory(kind, version);
      if (!inUse.some((path) => path.startsWith(directory + "/")))
        await rm(directory, { recursive: true, force: true });
    }
  }

  async function perform(
    attempt: Attempt,
    rollback: boolean,
    stage: string,
    touch: () => void,
  ) {
    const { kind } = attempt,
      vendor = vendors[kind],
      signal = attempt.abort.signal;
    // A broken link counts as nothing active: the attempt replaces it.
    const active = await activeVersion(kind).catch(() => undefined);
    const usable = async (version: string) =>
      verify(kind, version).then(
        () => true,
        () => false,
      );
    let version: string,
      fetched = false;
    if (rollback) {
      const { previous } = await readState(kind);
      if (!previous || previous === active || !(await usable(previous)))
        throw new DriverError(
          "RUNTIME_NOT_FOUND",
          "No earlier version is kept on this host.",
        );
      version = attempt.public.version = previous;
    } else {
      const release = await findRelease(kind, signal);
      version = attempt.public.version = release.version;
      touch();
      if (
        active &&
        compareVersions(version, active) <= 0 &&
        (await usable(active))
      ) {
        attempt.public.version = active;
        return;
      }
      const refused = refusedVersion(vendor.rule, version);
      if (refused)
        throw new DriverError("RUNTIME_CHECK_FAILED", refused.message);
      if (!(await usable(version))) {
        await fetchVersion(kind, release, stage, attempt, touch);
        fetched = true;
      }
    }
    attempt.public.phase = "checking";
    touch();
    try {
      await checkedCli(
        vendor.rule,
        join(versionDirectory(kind, version), vendor.executable),
        signal,
      );
    } catch (error) {
      if (fetched && version !== active)
        await rm(versionDirectory(kind, version), {
          recursive: true,
          force: true,
        });
      signal.throwIfAborted();
      throw new DriverError(
        "RUNTIME_CHECK_FAILED",
        error instanceof DriverError
          ? error.message.slice(0, 512)
          : "The new version's checks could not be completed.",
      );
    }
    signal.throwIfAborted();
    if (version === active) return;
    await updateState(kind, (state) => {
      if (active) state.previous = active;
      if (rollback) state.held = active;
      else delete state.held;
      delete state.failures;
    });
    const link = join(root, kind, `.active-${randomUUID()}`);
    await symlink(version, link);
    await rename(link, activeLink(kind));
    await prune(kind).catch(() => {});
  }

  async function start(
    kind: ProviderRuntimeKind,
    owner: string,
    rollback = false,
  ): Promise<Attempt> {
    if (closed)
      throw new DriverError(
        "RUNTIME_UNAVAILABLE",
        "The host is shutting down.",
      );
    if (running(current))
      throw new DriverError(
        "RUNTIME_BUSY",
        "An installation is already running. Check its status before retrying.",
      );
    // A terminal phase can be visible while its staging/lock cleanup finishes.
    await current?.done;
    await privateDirectory(root);
    let lock;
    try {
      lock = await open(lockPath, "wx", 0o600);
    } catch {
      throw new DriverError(
        "RUNTIME_BUSY",
        "Another host process holds the runtime installation lock. Ask its operator to check it.",
      );
    }
    let stage: string;
    try {
      await mkdir(join(root, kind), { recursive: true, mode: 0o700 });
      await privateDirectory(join(root, kind));
      stage = await mkdtemp(join(root, ".install-"));
    } catch (error) {
      await lock.close();
      await rm(lockPath, { force: true });
      throw error;
    }
    const attempt: Attempt = {
      kind,
      owner,
      abort: new AbortController(),
      done: Promise.resolve(),
      public: {
        id: randomUUID(),
        phase: "downloading",
        downloadBytes: 0,
        canCancel: false,
        updatedAt: new Date().toISOString(),
      },
    };
    const touch = () => {
      attempt.public.updatedAt = new Date().toISOString();
    };
    const failed = (code: string, message = messages[code]!) => {
      attempt.public.phase = "failed";
      attempt.public.error = { code, message };
      touch();
    };
    current = attempt;
    attempts.set(kind, attempt);
    attempt.done = Promise.resolve().then(async () => {
      try {
        await perform(attempt, rollback, stage, touch);
        attempt.public.phase = "installed";
        touch();
      } catch (error) {
        if (attempt.abort.signal.aborted) {
          attempt.public.phase = "cancelled";
          touch();
        } else if (
          error instanceof DriverError &&
          error.code.startsWith("RUNTIME_")
        )
          failed(error.code, error.message);
        else
          failed(
            error instanceof TypeError
              ? "RUNTIME_DOWNLOAD_FAILED"
              : "RUNTIME_INSTALL_FAILED",
          );
        const { version } = attempt.public;
        if (attempt.owner === host && version && attempt.public.error)
          await updateState(kind, (state) => {
            state.failures = {
              version,
              count:
                (state.failures?.version === version
                  ? state.failures.count
                  : 0) + 1,
              at: attempt.public.updatedAt,
            };
          }).catch(() => {});
      } finally {
        const cleanup = await Promise.allSettled([
          rm(stage, { recursive: true, force: true }),
          lock.close(),
          rm(lockPath, { force: true }),
        ]);
        if (
          attempt.public.phase !== "installed" &&
          cleanup.some((result) => result.status === "rejected")
        )
          failed("RUNTIME_CLEANUP_FAILED");
      }
    });
    return attempt;
  }

  /** Serialize decisions, never downloads. */
  const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
    const next = queue.then(operation);
    queue = next.catch(() => {});
    return next;
  };
  /** The newer release an automatic step may install now, if any. */
  async function candidate(kind: ProviderRuntimeKind, urgent: boolean) {
    const active = await activeVersion(kind);
    if (!active) return false;
    await findRelease(kind, closing.signal);
    const state = await readState(kind),
      latest = state.latest!;
    const failures =
      state.failures?.version === latest.version ? state.failures : undefined;
    return (
      state.automaticUpdates &&
      compareVersions(latest.version, active) > 0 &&
      state.held !== latest.version &&
      (failures?.count ?? 0) < 2 &&
      (urgent ||
        (Date.now() - Date.parse(latest.since) >= day &&
          (!failures || Date.now() - Date.parse(failures.at) >= day) &&
          !options.busy?.()))
    );
  }
  async function automatic(kind: ProviderRuntimeKind, urgent: boolean) {
    try {
      if (closed || running(current) || !(await candidate(kind, urgent)))
        return;
      const attempt = await serialize(() => start(kind, host));
      await attempt.done;
    } catch {
      /* The next pass tries again. A failed attempt is recorded in its status. */
    }
  }
  async function maintain() {
    for (const kind of ProviderRuntimeKindSchema.options) {
      await automatic(kind, false);
      if (!running(current)) await prune(kind).catch(() => {});
    }
  }
  // The first look waits until the host has settled. Then every half hour.
  let timer: ReturnType<typeof setTimeout>;
  const schedule = (delay: number) => {
    timer = setTimeout(() => {
      void maintain().finally(() => {
        if (!closed) schedule(30 * 60_000);
      });
    }, delay);
    timer.unref();
  };
  schedule(5 * 60_000);

  return {
    async request(input, caller) {
      const parsed = ProviderRuntimeRequestSchema.safeParse(input);
      if (!parsed.success || !caller || caller === host)
        throw new DriverError(
          "INVALID_RUNTIME_REQUEST",
          "Choose a supported runtime operation.",
        );
      if (closed)
        throw new DriverError(
          "RUNTIME_UNAVAILABLE",
          "The host is shutting down.",
        );
      const request = parsed.data,
        { kind } = request;
      if (request.action === "check") await findRelease(kind, closing.signal);
      else if (request.action !== "status")
        await serialize(async () => {
          if (request.action === "configure")
            return updateState(kind, (state) => {
              state.automaticUpdates = request.automaticUpdates;
            });
          if (request.action === "cancel") {
            const attempt = attempts.get(kind);
            if (attempt?.public.id !== request.id || attempt.owner !== caller)
              throw new DriverError(
                "RUNTIME_NOT_FOUND",
                "This installation attempt belongs to another connection or is no longer available.",
              );
            if (running(attempt)) attempt.abort.abort();
            return attempt.done;
          }
          if (request.action === "install") {
            const [info] = (await view(kind, caller)).runtimes;
            if (info!.active) return;
          }
          await start(kind, caller, request.action === "rollback");
        });
      // HTTP acknowledges scheduling. An explicit cancel or host shutdown owns termination.
      return view(kind, caller);
    },
    maintain,
    async repair(binary) {
      // Several runs can fail together; one look at the vendor's channel is enough.
      const kind = ProviderRuntimeKindSchema.options.find((each) =>
        binary.startsWith(activeLink(each) + "/"),
      );
      if (!kind || repairing.has(kind)) return;
      repairing.add(kind);
      await automatic(kind, true);
      repairing.delete(kind);
    },
    async close() {
      closed = true;
      clearTimeout(timer);
      closing.abort();
      await queue;
      if (running(current)) current!.abort.abort();
      await current?.done;
      await writes;
    },
  };
}
