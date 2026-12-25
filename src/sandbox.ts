import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants, existsSync, lstatSync, readlinkSync } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readlink,
  realpath,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { connect, createServer, type Socket } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, extname, isAbsolute, join, relative, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  MAX_RETURNED_CONTENT,
  MAX_RETURNED_FILES,
  MAX_REMOVED_NAMES,
  RETURNED_NAME,
  type DraftArtifact,
  type OmittedArtifacts,
  type RemovedFiles,
} from "./context-types.js";
import { DriverError } from "./errors.js";
import { LoginLock, type Cover } from "./login-lock.js";
import { runProcess } from "./providers/cli-process.js";
import {
  COMMANDS_PATH,
  serveCommands,
  STAND_INS,
  type CommandRequest,
} from "./sandboxed-commands.js";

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
  /** Hosts to ask for before each connection. Returns what to do when it ends. */
  gate?: {
    hosts: readonly string[];
    connecting(close: () => void): (() => void) | undefined;
  },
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
      const name = host?.toLowerCase();
      const ended = !gate?.hosts.includes(name ?? "")
        ? () => {}
        : gate.connecting(() => client.destroy());
      if (!host || !hosts.includes(name!) || !ended) {
        client.end(refusal);
        client.resume();
        return;
      }
      client.once("close", ended);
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
 * port to the host's Unix socket, then starts the sandbox there and covers or uncovers the
 * sign-in inside it when the host says so. A script string, so it runs the same from
 * source, from `dist` and under Electron's Node.
 */
const forwarder = `
const { connect, createServer } = require("node:net");
const { spawn } = require("node:child_process");
const [socket, port, control, helper, locked, file, command, ...args] = process.argv.slice(1);
createServer({ allowHalfOpen: true }, (client) => {
  const host = connect({ path: socket, allowHalfOpen: true });
  client.pipe(host).pipe(client);
  for (const [a, b] of [[client, host], [host, client]]) {
    a.on("error", () => b.destroy());
    a.once("close", () => b.destroy());
  }
}).listen(Number(port), "127.0.0.1", () => {
  const child = spawn(command, ["--info-fd", "3", ...args], { stdio: ["inherit", "inherit", "inherit", "pipe"] });
  child.once("error", () => process.exit(127));
  child.once("exit", (code) => process.exit(code ?? 1));
  let info = "";
  child.stdio[3].on("data", (data) => (info += data));
  child.stdio[3].once("end", () => {
    if (!info) return;
    const pid = String(JSON.parse(info)["child-pid"]);
    const host = connect(control);
    host.on("error", () => process.exit(1));
    let pending = "";
    host.on("data", (data) => {
      const lines = (pending += data).split("\\n");
      pending = lines.pop();
      for (const state of lines)
        spawn(helper, [state, pid, locked, "/run/agenticdriver/locked", file],
          { argv0: "agenticdriver-lock", stdio: "ignore" })
          .on("error", () => host.destroy())
          .on("exit", (code) => host.write(code ? "failed\\n" : "done\\n"));
    });
  });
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
/** Programs an agent brings for its commands, such as Codex's `rg`. */
const TOOLS_PATH = "/opt/agenticdriver/tools";
const LOCKED_PATH = "/run/agenticdriver/locked";
/** See native/stand-in. */
const standIn = fileURLToPath(
  new URL("../native/stand-in-linux-x64", import.meta.url),
);

interface Mount {
  source: string;
  target: string;
}
export interface SandboxInput {
  /** Canonical folder the agent works in. Writable, at the same path inside. */
  root: string;
  /** The account profile. Writable, because the vendor's CLI refreshes its sign-in there. */
  profile: string;
  /** Vendor program files, read-only at a fixed path inside. */
  programs: readonly Mount[];
  /** Programs in the vendor's files that could run a command. The stand-in covers them. */
  shells?: readonly string[];
  /** Vendor programs for the agent's commands, by the name the commands use. */
  tools?: readonly { source: string; name: string }[];
  /** Skill folders of a setup profile, read-only at `SKILLS_PATH`. */
  skills?: string;
  /** Files of the profile that the agent must not see, by their paths inside it. */
  hidden?: readonly string[];
  /** From `cliEnvironment()`; the sandbox keeps only what still means something inside. */
  env: NodeJS.ProcessEnv;
}
/** The host's own files for one run. */
interface Private {
  tmp: string;
  commands: string;
  locked: string;
}

const readOnly = (path: string) => ["--ro-bind", path, path];
const isolated = [
  ...["user", "pid", "ipc", "uts"].map((name) => `--unshare-${name}`),
  "--unshare-cgroup-try",
  "--die-with-parent",
  "--new-session",
];
const kernel = ["--proc", "/proc", "--dev", "/dev"];
const system = () =>
  etc
    .map((name) => `/etc/${name}`)
    .filter((path) => existsSync(path))
    .flatMap(readOnly);
const skillsMount = ({ skills }: SandboxInput) =>
  skills ? ["--ro-bind", skills, SKILLS_PATH] : [];

/** The shared libraries of a program, as its loader finds them. None for a static one. */
async function libraries(program: string): Promise<Mount[]> {
  const listed = await promisify(execFile)("ldd", [program]).then(
    ({ stdout }) => stdout,
    () => "", // Not a dynamic program, or not a file. It then fails to start inside.
  );
  return Promise.all(
    [...listed.matchAll(/(?:=> |^\s*)(\/\S+) \(0x/gm)].map(
      async ([, path]) => ({
        source: await realpath(path!),
        target: path!,
      }),
    ),
  );
}

/**
 * The agent's own sandbox, as data. Whatever is not mounted here does not exist inside:
 * besides the agent there is only the stand-in, so nothing here can run a command.
 */
export function sandboxArguments(
  input: SandboxInput,
  own: Private,
  linked: readonly Mount[] = [],
): string[] {
  return [
    ...isolated,
    ...["--symlink", "usr/bin", "/bin"],
    ...STAND_INS.flatMap((name) => ["--ro-bind", standIn, `/usr/bin/${name}`]),
    ...new Map(
      [...linked, ...input.programs].map(({ source, target }) => [
        target,
        ["--ro-bind", source, target],
      ]),
    ).values(),
    ...(input.shells ?? []).flatMap((path) => ["--ro-bind", standIn, path]),
    // Links in /etc lead here on Debian. Certificates and time zones, no programs.
    ...["/usr/share/ca-certificates", "/usr/share/zoneinfo"]
      .filter((path) => existsSync(path))
      .flatMap(readOnly),
    ...system(),
    ...certificates.flatMap((name) =>
      input.env[name] ? readOnly(input.env[name]) : [],
    ),
    ...kernel,
    ...["--bind", own.tmp, "/tmp"],
    ...["--bind", own.commands, COMMANDS_PATH],
    ...["--ro-bind", own.locked, LOCKED_PATH],
    ...skillsMount(input),
    ...["--bind", input.profile, input.profile],
    ...(input.hidden ?? []).flatMap((path) => [
      "--ro-bind",
      "/dev/null",
      join(input.profile, path),
    ]),
    ...["--bind", input.root, input.root],
    // The directories bubblewrap created to hold these mounts.
    ...["--remount-ro", "/"],
    ...["--chdir", input.root],
  ].flat();
}

/** The sandbox of one command: the system's programs and the run's folder. No sign-in, no network. */
export function commandArguments(
  input: SandboxInput,
  own: Pick<Private, "tmp">,
  request: CommandRequest,
): string[] {
  const tools = input.tools ?? [];
  const environment = {
    HOME: input.env.HOME,
    USER: input.env.USER,
    LOGNAME: input.env.LOGNAME,
    LANG: input.env.LANG,
    LC_ALL: input.env.LC_ALL,
    PATH: `/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin${tools.length ? `:${TOOLS_PATH}` : ""}`,
    TMPDIR: "/tmp",
    PAGER: "cat",
    GIT_PAGER: "cat",
  };
  return [
    ...isolated,
    "--unshare-net",
    ...readOnly("/usr"),
    ...["/bin", "/sbin", "/lib", "/lib32", "/lib64"].flatMap((path) => {
      const info = lstatSync(path, { throwIfNoEntry: false });
      if (!info) return [];
      return info.isSymbolicLink()
        ? ["--symlink", readlinkSync(path), path]
        : readOnly(path);
    }),
    ...system(),
    ...kernel,
    ...["--bind", own.tmp, "/tmp"],
    ...tools.flatMap(({ source, name }) => [
      "--ro-bind",
      source,
      `${TOOLS_PATH}/${name}`,
    ]),
    ...skillsMount(input),
    ...["--bind", input.root, input.root],
    ...["--remount-ro", "/"],
    ...[
      "--chdir",
      contains(input.root, request.cwd) ? request.cwd : input.root,
    ],
    "--clearenv",
    ...Object.entries(environment).flatMap(([name, value]) =>
      value === undefined ? [] : ["--setenv", name, value],
    ),
    "--",
    request.name,
    ...request.args,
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
    PATH: "/usr/bin:/bin",
    SHELL: "/bin/bash",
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
/** A folder that holds the home directory or touches the profile would undo the sandbox. */
export async function checkFolder(
  root: string,
  profile: string,
): Promise<void> {
  const real = (path: string) => realpath(path).catch(() => path);
  const [folder, account, home] = await Promise.all(
    [root, profile, homedir()].map(real),
  );
  if (
    contains(folder!, home!) ||
    contains(folder!, account!) ||
    contains(account!, folder!)
  )
    throw new DriverError(
      "WORKSPACE_UNAVAILABLE",
      "The workspace folder may not contain the home directory or the account profile, or be inside the profile.",
    );
}

export interface Sandbox {
  command: string;
  /** Put the program, by its path inside, and its arguments after these. */
  prefix: string[];
  env: NodeJS.ProcessEnv;
  /**
   * The cover over the agent's sign-in. Lock it once the agent has started and read it,
   * before it gets any text; the agent goes on with what it holds in memory. An agent that
   * must renew its sign-in then fails, and is asked to go on with the file unlocked until
   * the model answers.
   */
  signIn: Pick<LoginLock, "active" | "lock" | "unlock">;
  /** Call once the process has exited. */
  close(): Promise<void>;
}

/** Sends the state of the cover to the process beside the sandbox. */
async function coverControl(path: string) {
  let beside: Socket | undefined;
  let answered: ((line: string) => void) | undefined;
  let arrived!: () => void;
  const connected = new Promise<void>((resolve) => (arrived = resolve));
  const server = createServer((socket) => {
    beside = socket;
    socket.on("error", () => {});
    socket.on("data", (data) => answered?.(data.toString()));
    socket.once("close", () => answered?.("closed"));
    arrived();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, resolve);
  });
  return {
    async cover(state: Cover) {
      await Promise.race([
        connected,
        delay(10_000, undefined, { ref: false }).then(() => {
          throw unavailable("The sandbox did not start.");
        }),
      ]);
      const answer = await new Promise<string>((resolve) => {
        answered = resolve;
        if (beside!.destroyed) resolve("closed");
        else beside!.write(state + "\n");
      });
      if (answer !== "done\n")
        throw unavailable("The sign-in could not be hidden from the agent.");
    },
    close() {
      beside?.destroy();
      server.close();
    },
  };
}

/** Build the sandbox for one process. */
export async function openSandbox(
  input: SandboxInput & {
    /** All of the network it gets. */
    hosts: readonly string[];
    signIn: {
      /** The file in the profile that holds the sign-in. */
      file: string;
      /** Those of `hosts` that renew it. */
      hosts: readonly string[];
    };
  },
): Promise<Sandbox> {
  await checkFolder(input.root, input.profile);
  // A Unix socket path is limited to about 100 bytes.
  const base = tmpdir().length > 60 ? "/tmp" : tmpdir();
  const directory = await mkdtemp(join(base, "agenticdriver-box-"));
  const closing: (() => unknown)[] = [
    () => removeFolder(directory).catch(() => {}),
  ];
  const close = async () => {
    for (const step of closing.splice(0).reverse()) await step();
  };
  try {
    const own = {
      tmp: join(directory, "tmp"),
      commands: join(directory, "commands"),
      locked: join(directory, "locked"),
    };
    await mkdir(own.tmp, { mode: 0o700 });
    await writeFile(own.locked, "", { mode: 0 });
    // The time an agent sees that renews its sign-in while it starts. See login-lock.ts.
    // `touch`, because Node cannot copy a time exactly. Without a file it fails, and the
    // agent will say that it is not signed in.
    await promisify(execFile)("touch", [
      ...["-r", join(input.profile, input.signIn.file), own.locked],
    ]).catch(() => {});
    closing.push(
      await serveCommands(own.commands, (request) => ({
        command: "bwrap",
        args: commandArguments(input, own, request),
      })),
    );
    const control = await coverControl(join(directory, "control.sock"));
    closing.push(control.close);
    let network: (() => Promise<void>) | undefined;
    const login = new LoginLock({
      profile: input.profile,
      file: input.signIn.file,
      cover: control.cover,
      // Without the network the agent can only fail.
      failed: () => void network?.(),
    });
    closing.push(() => login.close());
    const socket = join(directory, "proxy.sock");
    network = await connectProxy(socket, input.hosts, undefined, {
      hosts: input.signIn.hosts,
      connecting: (end) => login.connecting(end),
    });
    closing.push(network);
    const linked = await Promise.all(
      input.programs.map(({ source }) => libraries(source)),
    );
    return {
      command: "bwrap",
      prefix: [
        ...["--dev-bind", "/", "/", "--proc", "/proc", "--die-with-parent"],
        ...["--unshare-user", "--unshare-net", "--unshare-pid"],
        ...[process.execPath, "-e", forwarder, "--", socket],
        ...[String(PROXY_PORT), join(directory, "control.sock"), standIn],
        ...[own.locked, join(input.profile, input.signIn.file)],
        ...["bwrap", ...sandboxArguments(input, own, linked.flat())],
      ],
      env: {
        ...sandboxEnvironment(input.env),
        ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}),
      },
      signIn: login,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

let ready = false;
/**
 * Build everything once without an agent: a command through the stand-in, and the cover
 * over a file. A failure is never remembered, and nothing weaker is tried.
 */
export async function checkSandbox(signal: AbortSignal): Promise<void> {
  if (ready) return;
  if (process.platform !== "linux" || process.arch !== "x64")
    throw unavailable("Sandboxed runs need a Linux x64 host.");
  const folder = await freshFolder();
  let sandbox: Sandbox | undefined;
  try {
    const [root, profile] = [join(folder, "root"), join(folder, "profile")];
    await mkdir(root);
    await mkdir(profile);
    await writeFile(join(profile, "sign-in"), "");
    const box = (sandbox = await openSandbox({
      root,
      profile,
      programs: [],
      env: {},
      hosts: [],
      signIn: { file: "sign-in", hosts: [] },
    }));
    let send!: (data: string) => void;
    let stop!: () => void;
    const output = await runProcess(
      box.command,
      [
        ...box.prefix,
        "/bin/sh",
        "-c",
        "echo started; read -r line; echo $line",
      ],
      {
        env: box.env,
        signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
        onStart(write, end) {
          send = write;
          stop = end;
        },
        onLine(line) {
          if (line === "started")
            void box.signIn.lock().then(() => send("covered\n"), stop);
        },
      },
    );
    if (output !== "started\ncovered\n") throw new Error("No cover.");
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
const MAX_COPIED = 1024 ** 3;
/**
 * A private copy of the folder `root`, which is canonical. Links stay links, and what is not a
 * file, folder or link is left out. Another run may be changing the folder, so a file counts
 * only if it is still at the path that was listed: nothing outside can be copied.
 */
export async function copyFolder(
  root: string,
  signal: AbortSignal,
  limit = MAX_COPIED,
): Promise<string> {
  const failed = (message: string) =>
    new DriverError("WORKSPACE_UNAVAILABLE", message);
  const copy = await freshFolder();
  let files = 0;
  let bytes = 0;
  try {
    if (contains(root, copy))
      throw failed(
        "The folder holds the host's temporary directory, so it cannot be copied.",
      );
    const pending = [""];
    for (let at = pending.pop(); at !== undefined; at = pending.pop())
      for (const entry of await readdir(join(root, at), {
        withFileTypes: true,
      })) {
        signal.throwIfAborted();
        const path = join(at, entry.name);
        const [from, to] = [join(root, path), join(copy, path)];
        if (++files > MAX_TRACKED)
          throw failed("The folder holds too many files to copy.");
        if (entry.isDirectory()) {
          await mkdir(to);
          pending.push(path);
        } else if (entry.isSymbolicLink())
          await symlink(await readlink(from), to);
        else if (entry.isFile()) {
          const file = await open(
            from,
            constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
          );
          try {
            const opened = `/proc/self/fd/${file.fd}`;
            const info = await file.stat();
            if (!info.isFile() || (await readlink(opened)) !== from)
              throw failed("The folder changed while it was copied.");
            if ((bytes += info.size) > limit)
              throw failed("The folder is too large to copy.");
            // Shares the data until one side changes it, where the file system can.
            await copyFile(opened, to, constants.COPYFILE_FICLONE);
            await utimes(to, info.atime, info.mtime); // Build tools compare times.
          } finally {
            await file.close();
          }
        }
      }
    return copy;
  } catch (error) {
    await removeFolder(copy);
    signal.throwIfAborted();
    throw error instanceof DriverError
      ? error
      : failed(
          "The folder could not be copied. A file may be unreadable, or the temporary directory full.",
        );
  }
}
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

/** Puts returned files back, in an empty folder. */
export async function restoreFiles(
  root: string,
  files: readonly Pick<DraftArtifact, "name" | "content" | "encoding">[],
): Promise<void> {
  for (const { name, content, encoding } of files) {
    const path = join(root, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, {
      encoding: encoding ?? "utf8",
      flag: "wx",
    });
  }
}

/** The files created, changed or deleted since `before`, within the documented limits. */
export async function changedFiles(
  root: string,
  before: ReadonlyMap<string, string>,
  /** Bytes the rest of the result needs, as sent. */
  used = 0,
): Promise<{
  artifacts: DraftArtifact[];
  omitted?: OmittedArtifacts;
  removed?: RemovedFiles;
}> {
  const after = await folderState(root);
  const removed = [...before.keys()].filter((name) => !after.has(name)).sort();
  const named = (names: string[], limit: number) => ({
    count: names.length,
    names: names.filter((name) => RETURNED_NAME.test(name)).slice(0, limit),
  });
  const artifacts: DraftArtifact[] = [];
  const omitted: string[] = [];
  const removedFiles = removed.length
    ? named(removed, MAX_REMOVED_NAMES)
    : undefined;
  let budget = Math.max(
    0,
    MAX_RETURNED_CONTENT -
      used -
      Buffer.byteLength(JSON.stringify(removedFiles ?? "")),
  );
  const changed = [...after.keys()]
    .filter((name) => after.get(name) !== before.get(name))
    .sort();
  // Edits take their place first: what a build made must not push them out.
  for (const name of [
    ...changed.filter((name) => before.has(name)),
    ...changed.filter((name) => !before.has(name)),
  ]) {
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
  const order = new Map(changed.map((name, index) => [name, index]));
  artifacts.sort((a, b) => order.get(a.name)! - order.get(b.name)!);
  return {
    artifacts,
    ...(omitted.length ? { omitted: named(omitted, 20) } : {}),
    ...(removedFiles ? { removed: removedFiles } : {}),
  };
}
