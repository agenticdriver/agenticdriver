import { createHash, randomUUID } from "node:crypto";
import { constants, existsSync, lstatSync, readlinkSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  realpath,
  rm,
} from "node:fs/promises";
import { connect, createServer, type Socket } from "node:net";
import { homedir, tmpdir } from "node:os";
import { extname, isAbsolute, join, relative, sep } from "node:path";
import {
  MAX_RETURNED_CONTENT,
  MAX_RETURNED_FILES,
  RETURNED_NAME,
  type DraftArtifact,
  type OmittedArtifacts,
} from "./context-types.js";
import { DriverError } from "./errors.js";
import { runProcess } from "./providers/cli-process.js";

/**
 * The one owner of the OS sandbox for a native agent that uses its own tools: mounts,
 * network and the files that come back. See docs/native-tools.md, "Sandboxed mode".
 */

const unavailable = (message: string) =>
  new DriverError("SANDBOX_UNAVAILABLE", message);

// ---- Network: a CONNECT proxy for a few exact hosts. ----

const refusal = "HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n";
const MAX_HEAD = 8192;

/** Serves CONNECT to port 443 of exactly `hosts` on a Unix socket. Returns its close. */
export async function connectProxy(
  path: string,
  hosts: readonly string[],
  dial = (host: string) => connect({ host, port: 443, allowHalfOpen: true }),
): Promise<() => Promise<void>> {
  const sockets = new Set<Socket>();
  const track = (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  };
  const server = createServer({ allowHalfOpen: true }, (client) => {
    track(client);
    client.on("error", () => client.destroy());
    let head = Buffer.alloc(0);
    const read = (chunk: Buffer) => {
      head = Buffer.concat([head, chunk]);
      const end = head.indexOf("\r\n\r\n");
      if (end < 0) {
        if (head.length > MAX_HEAD) client.destroy();
        return;
      }
      client.off("data", read);
      client.pause();
      const host = /^CONNECT ([a-zA-Z0-9.-]+):443 HTTP\/1\.1\r\n/.exec(
        head.toString("latin1"),
      )?.[1];
      if (!host || !hosts.includes(host.toLowerCase())) {
        client.end(refusal);
        client.resume();
        return;
      }
      const upstream = dial(host);
      track(upstream);
      upstream.on("error", () => client.destroy());
      upstream.once("close", () => client.destroy());
      client.once("close", () => upstream.destroy());
      upstream.once("connect", () => {
        client.write("HTTP/1.1 200 Connection established\r\n\r\n");
        upstream.write(head.subarray(end + 4));
        client.pipe(upstream);
        upstream.pipe(client);
      });
    };
    client.on("data", read);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, resolve);
  });
  return async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
}

const PROXY_PORT = 3128;
/**
 * Runs in the private network, outside the agent's sandbox: forwards the loopback proxy
 * port to the host's Unix socket, then starts the sandbox there. A script string, so it
 * runs the same from source, from `dist` and under Electron's Node.
 */
const forwarder = `
const { connect, createServer } = require("node:net");
const [socket, port, command, ...args] = process.argv.slice(1);
createServer({ allowHalfOpen: true }, (client) => {
  const host = connect({ path: socket, allowHalfOpen: true });
  client.pipe(host).pipe(client);
  for (const [a, b] of [[client, host], [host, client]]) {
    a.on("error", () => b.destroy());
    a.once("close", () => b.destroy());
  }
}).listen(Number(port), "127.0.0.1", () => {
  const child = require("node:child_process").spawn(command, args, { stdio: "inherit" });
  child.once("error", () => process.exit(127));
  child.once("exit", (code) => process.exit(code ?? 1));
});`;

// ---- Mounts. ----

/** What programs need from /etc. Nothing here holds a secret or an account. */
const etc = [
  "alternatives",
  "ca-certificates",
  "ca-certificates.conf",
  "claude-code", // An administrator's managed settings must keep applying.
  "codex", // An administrator's Codex requirements must keep applying.
  "crypto-policies",
  "fonts",
  "group",
  "ImageMagick-6",
  "ImageMagick-7",
  "ld.so.cache",
  "ld.so.conf",
  "ld.so.conf.d",
  "localtime",
  "mime.types",
  "nsswitch.conf",
  "passwd",
  "pki",
  "ssl",
];
const certificates = [
  "SSL_CERT_FILE",
  "NODE_EXTRA_CA_CERTS",
  "CODEX_CA_CERTIFICATE",
] as const;

/** Where a run's setup-profile skills are inside the sandbox. */
export const SKILLS_PATH = "/opt/agenticdriver/skills";

export interface SandboxInput {
  /** Canonical folder the agent works in. Writable, at the same path inside. */
  root: string;
  /** The account profile. Writable, because the vendor's CLI refreshes its sign-in there. */
  profile: string;
  /** Vendor program files, read-only at a fixed path inside. */
  programs: readonly { source: string; target: string }[];
  /** Skill folders of a setup profile, read-only at `SKILLS_PATH`. */
  skills?: string;
  /** Files of the profile that the agent must not see, by their paths inside it. */
  hidden?: readonly string[];
  /** From `cliEnvironment()`; the sandbox keeps only what still means something inside. */
  env: NodeJS.ProcessEnv;
}

/** Bubblewrap arguments as data. Whatever is not mounted here does not exist inside. */
export function sandboxArguments(input: SandboxInput): string[] {
  const readOnly = (path: string) => ["--ro-bind", path, path];
  return [
    ...["user", "pid", "ipc", "uts"].map((name) => `--unshare-${name}`),
    "--unshare-cgroup-try",
    "--die-with-parent",
    "--new-session",
    ...readOnly("/usr"),
    ...["/bin", "/sbin", "/lib", "/lib32", "/lib64"].flatMap((path) => {
      const info = lstatSync(path, { throwIfNoEntry: false });
      if (!info) return [];
      return info.isSymbolicLink()
        ? ["--symlink", readlinkSync(path), path]
        : readOnly(path);
    }),
    ...etc
      .map((name) => `/etc/${name}`)
      .filter((path) => existsSync(path))
      .flatMap(readOnly),
    ...certificates.flatMap((name) =>
      input.env[name] ? readOnly(input.env[name]) : [],
    ),
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--size",
    String(1024 ** 3),
    "--tmpfs",
    "/tmp",
    ...input.programs.flatMap(({ source, target }) => [
      "--ro-bind",
      source,
      target,
    ]),
    ...(input.skills ? ["--ro-bind", input.skills, SKILLS_PATH] : []),
    "--bind",
    input.profile,
    input.profile,
    ...(input.hidden ?? []).flatMap((path) => [
      "--ro-bind",
      "/dev/null",
      join(input.profile, path),
    ]),
    "--bind",
    input.root,
    input.root,
    // The directories bubblewrap created to hold these mounts.
    "--remount-ro",
    "/",
    "--chdir",
    input.root,
  ];
}

function sandboxEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const proxy = `http://127.0.0.1:${PROXY_PORT}`;
  return {
    ...Object.fromEntries(
      [
        "HOME",
        "USER",
        "LOGNAME",
        "LANG",
        "LC_ALL",
        "CODEX_HOME",
        ...certificates,
      ].flatMap((key) => (env[key] === undefined ? [] : [[key, env[key]]])),
    ),
    PATH: "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
    TMPDIR: "/tmp",
    HTTPS_PROXY: proxy,
    https_proxy: proxy,
  };
}

export const contains = (parent: string, path: string) => {
  const rest = relative(parent, path);
  return (
    rest === "" ||
    (rest !== ".." && !rest.startsWith(".." + sep) && !isAbsolute(rest))
  );
};
/** A folder that holds the home directory or the profile would undo the sandbox. */
async function folderAllowed(root: string, profile: string): Promise<boolean> {
  const real = (path: string) => realpath(path).catch(() => path);
  const [folder, account, home] = await Promise.all(
    [root, profile, homedir()].map(real),
  );
  return (
    !contains(folder!, home!) &&
    !contains(folder!, account!) &&
    !contains(account!, folder!)
  );
}

export interface Sandbox {
  command: string;
  /** Put the program, by its path inside, and its arguments after these. */
  prefix: string[];
  env: NodeJS.ProcessEnv;
  /** Call once the process has exited. */
  close(): Promise<void>;
}

/** Build the sandbox for one process. `hosts` is all of the network it gets. */
export async function openSandbox(
  input: SandboxInput & { hosts: readonly string[] },
): Promise<Sandbox> {
  if (!(await folderAllowed(input.root, input.profile)))
    throw new DriverError(
      "WORKSPACE_UNAVAILABLE",
      "The workspace folder may not contain the home directory or the account profile, or be inside the profile.",
    );
  // A Unix socket path is limited to about 100 bytes.
  const base = tmpdir().length > 60 ? "/tmp" : tmpdir();
  const directory = await mkdtemp(join(base, "agenticdriver-proxy-"));
  try {
    const socket = join(directory, "proxy.sock");
    const close = await connectProxy(socket, input.hosts);
    return {
      command: "bwrap",
      prefix: [
        ...["--dev-bind", "/", "/", "--proc", "/proc", "--die-with-parent"],
        ...["--unshare-user", "--unshare-net", "--unshare-pid"],
        ...[process.execPath, "-e", forwarder, "--", socket],
        ...[String(PROXY_PORT), "bwrap", ...sandboxArguments(input)],
      ],
      env: {
        ...sandboxEnvironment(input.env),
        ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
      },
      async close() {
        await close();
        await rm(directory, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

let ready = false;
/**
 * Build the whole sandbox once, with a second one nested in it as the vendor's own
 * sandbox will be. A failure is never remembered, and nothing weaker is tried.
 */
export async function checkSandbox(signal: AbortSignal): Promise<void> {
  if (ready) return;
  if (process.platform !== "linux")
    throw unavailable("Sandboxed runs need a Linux host.");
  const folder = await freshFolder();
  let sandbox: Sandbox | undefined;
  try {
    const [root, profile] = [join(folder, "root"), join(folder, "profile")];
    await mkdir(root);
    await mkdir(profile);
    sandbox = await openSandbox({
      root,
      profile,
      programs: [],
      env: {},
      hosts: [],
    });
    await runProcess(
      sandbox.command,
      [
        ...sandbox.prefix,
        ...["bwrap", "--unshare-user", "--unshare-pid", "--unshare-net"],
        ...["--ro-bind", "/", "/", "--proc", "/proc", "--dev", "/dev", "true"],
      ],
      {
        env: sandbox.env,
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      },
    );
    ready = true;
  } catch (error) {
    signal.throwIfAborted();
    throw unavailable(
      error instanceof DriverError && error.code === "CLI_UNAVAILABLE"
        ? "Sandboxed runs need bubblewrap. Install the bubblewrap package on the host."
        : "The host could not build the sandbox. Ordinary users must be allowed to create nested user namespaces.",
    );
  } finally {
    await sandbox?.close();
    await removeFolder(folder);
  }
}

// ---- The run's folder and the files that come back. ----

/** A private folder for one run. End it with `removeFolder`. */
export const freshFolder = async () =>
  realpath(await mkdtemp(join(tmpdir(), "agenticdriver-run-")));
/** The agent may have left directories without permissions, which `rm` cannot enter. */
export async function removeFolder(path: string): Promise<void> {
  const unlock = async (directory: string): Promise<void> => {
    await chmod(directory, 0o700);
    for (const entry of await readdir(directory, { withFileTypes: true }))
      if (entry.isDirectory()) await unlock(join(directory, entry.name));
  };
  const remove = () => rm(path, { recursive: true, force: true });
  await remove().catch(async () => {
    await unlock(path);
    await remove();
  });
}

const MAX_TRACKED = 100_000;
/** Regular files under `root` with a stamp that any write changes. Links are not followed. */
export async function folderState(root: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const pending = [""];
  for (let at = pending.pop(); at !== undefined; at = pending.pop())
    // A directory the agent made unreadable holds nothing that can be returned.
    for (const entry of await readdir(join(root, at), {
      withFileTypes: true,
    }).catch(() => [])) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== ".git") pending.push(path);
        continue;
      }
      if (!entry.isFile()) continue;
      if (files.size >= MAX_TRACKED)
        throw new DriverError(
          "WORKSPACE_UNAVAILABLE",
          "The folder holds too many files for a sandboxed run.",
        );
      const info = await lstat(join(root, path), { bigint: true }).catch(
        () => undefined,
      );
      // A program can set mtime back, but not ctime.
      if (info) files.set(path, [info.ino, info.size, info.ctimeNs].join(":"));
    }
  return files;
}

const mediaTypes: Record<string, string> = {
  ".css": "text/css",
  ".csv": "text/csv",
  ".gif": "image/gif",
  ".html": "text/html",
  ".ico": "image/x-icon",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript",
  ".json": "application/json",
  ".md": "text/markdown",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain",
  ".webp": "image/webp",
};

/** Text exactly when decoding and encoding again gives the same bytes. */
function encoded(data: Buffer): Pick<DraftArtifact, "content" | "encoding"> {
  try {
    const content = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(data);
    if (!content.includes("\0")) return { content };
  } catch {
    /* Not text. */
  }
  return { content: data.toString("base64"), encoding: "base64" };
}

/** Undefined when the file is larger than `limit`, unreadable, or no longer a regular file. */
async function regularFile(path: string, limit: number) {
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch(() => undefined);
  try {
    const info = await file?.stat();
    return info?.isFile() && info.size <= limit
      ? await file!.readFile()
      : undefined;
  } finally {
    await file?.close();
  }
}

/** The files created or changed since `before`, within the documented limits. */
export async function changedFiles(
  root: string,
  before: ReadonlyMap<string, string>,
): Promise<{ artifacts: DraftArtifact[]; omitted?: OmittedArtifacts }> {
  const after = await folderState(root);
  const artifacts: DraftArtifact[] = [];
  const omitted: string[] = [];
  let budget = MAX_RETURNED_CONTENT;
  for (const name of [...after.keys()].sort()) {
    if (after.get(name) === before.get(name)) continue;
    const data =
      artifacts.length < MAX_RETURNED_FILES && RETURNED_NAME.test(name)
        ? await regularFile(join(root, name), budget)
        : undefined;
    const content = data && encoded(data);
    // Measured as sent, so that the final event fits the frame every client accepts.
    const size = content && Buffer.byteLength(JSON.stringify(content.content));
    if (!content || size! > budget) {
      omitted.push(name);
      continue;
    }
    budget -= size!;
    artifacts.push({
      id: randomUUID(),
      name,
      mediaType:
        mediaTypes[extname(name).toLowerCase()] ?? "application/octet-stream",
      status: "draft",
      ...content,
      sha256: createHash("sha256").update(data).digest("hex"),
      sourceIds: [],
    });
  }
  return {
    artifacts,
    ...(omitted.length
      ? {
          omitted: {
            count: omitted.length,
            names: omitted
              .filter((name) => RETURNED_NAME.test(name))
              .slice(0, 20),
          },
        }
      : {}),
  };
}
