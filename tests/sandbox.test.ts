import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { connect, createServer, type AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import { MAX_RETURNED_CONTENT } from "../src/context-types.js";
import { DriverError } from "../src/errors.js";
import { runProcess } from "../src/providers/cli-process.js";
import {
  codexProgram,
  personalRules,
  sandboxedControls,
} from "../src/providers/codex-controls.js";
import {
  changedFiles,
  connectProxy,
  folderState,
  openSandbox,
  removeFolder,
  sandboxArguments,
} from "../src/sandbox.js";
import { sandboxMissing } from "./sandbox-host.js";

// Plain shell commands and sockets stand in for the agent's commands. No model, no account.

async function folders(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), "sandbox-test-")));
  t.after(() => removeFolder(base));
  const [root, profile, outside] = ["root", "profile", "outside"].map((name) =>
    join(base, name),
  ) as [string, string, string];
  for (const path of [root, profile, outside]) await mkdir(path);
  return { base, root, profile, outside };
}

/** One exchange with the proxy: send raw bytes, collect until it closes or answers. */
function exchange(path: string, request: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(path);
    let answer = "";
    socket.setEncoding("latin1");
    socket.on("data", (data) => (answer += data));
    socket.once("error", reject);
    socket.once("close", () => resolve(answer));
    socket.write(request);
  });
}

test("the proxy connects only to port 443 of the exact hosts", async (t) => {
  const { base } = await folders(t);
  // An echo service that hangs up after one message.
  const upstream = createServer((socket) =>
    socket.once("data", (data) => socket.end(data)),
  );
  await new Promise<void>((resolve) =>
    upstream.listen(0, "127.0.0.1", resolve),
  );
  t.after(() => upstream.close());
  const dialled: string[] = [];
  const path = join(base, "proxy.sock");
  const close = await connectProxy(path, ["chatgpt.com"], (host) => {
    dialled.push(host);
    return connect((upstream.address() as AddressInfo).port, "127.0.0.1");
  });
  t.after(close);
  const head = "HTTP/1.1\r\nHost: x\r\n\r\n";
  assert.equal(
    await exchange(path, `CONNECT chatgpt.com:443 ${head}hello`),
    "HTTP/1.1 200 Connection established\r\n\r\nhello",
  );
  assert.deepEqual(dialled, ["chatgpt.com"]);
  for (const target of [
    "CONNECT example.com:443",
    "CONNECT chatgpt.com:80",
    "CONNECT chatgpt.com.example.com:443",
    "CONNECT evil-chatgpt.com:443",
    "CONNECT chatgpt.com@example.com:443",
    "CONNECT 127.0.0.1:443",
    "GET http://chatgpt.com/",
    "POST /",
  ])
    assert.match(await exchange(path, `${target} ${head}`), /^HTTP\/1\.1 403 /);
  assert.equal(await exchange(path, "x".repeat(20_000)), "");
  assert.deepEqual(dialled, ["chatgpt.com"]);
});

test("only the folder, the profile and system files are mounted", async (t) => {
  const { root, profile } = await folders(t);
  const args = sandboxArguments({ root, profile, programs: [], env: {} });
  const mounts = (flag: string) =>
    args.flatMap((value, index) => (value === flag ? [args[index + 2]!] : []));
  assert.deepEqual(mounts("--bind"), [profile, root]);
  for (const path of mounts("--ro-bind"))
    assert.match(path, /^\/(usr$|etc\/[^/]+$|s?bin$|lib(32|64)?$)/);
  assert.ok(!args.includes("--dev-bind"));
});

const shell = async (
  input: Parameters<typeof openSandbox>[0],
  script: string,
  signal = AbortSignal.timeout(20_000),
  onLine?: (line: string) => void,
) => {
  const sandbox = await openSandbox(input);
  try {
    return await runProcess(
      sandbox.command,
      [...sandbox.prefix, "/bin/bash", "-c", script],
      { env: sandbox.env, signal, includeStderr: true, onLine },
    );
  } finally {
    await sandbox.close();
  }
};

test("a command inside cannot write, read or connect outside", async (t) => {
  const missing = await sandboxMissing();
  if (missing) return t.skip(missing);
  const f = await folders(t);
  await writeFile(join(f.outside, "marker"), "outside marker\n");
  await writeFile(join(f.profile, "settings"), "kept\n");
  const host = createServer((socket) => socket.end("host service"));
  await new Promise<void>((resolve) => host.listen(0, "127.0.0.1", resolve));
  t.after(() => host.close());
  const port = (host.address() as AddressInfo).port;
  // The home path itself may exist, empty, to hold a folder mounted below it.
  const inHome = (await readdir(homedir()))
    .map((name) => join(homedir(), name))
    .find((path) => !/[^\w./-]/.test(path) && !f.root.startsWith(path + "/"));
  const probe = `
    cat ${f.outside}/marker && echo READ-MARKER
    kill -0 ${process.pid} && echo SEES-HOST-PROCESS
    (exec 3<>/dev/tcp/127.0.0.1/${port}) && echo REACHED-HOST
    [ -n "$DBUS_SESSION_BUS_ADDRESS$SSH_AUTH_SOCK$XDG_RUNTIME_DIR$SECRET" ] && echo SEES-ENVIRONMENT
    for path in ${inHome ?? "~"} /sys /run /etc/shadow; do [ -e $path ] && echo "VISIBLE $path"; done
    echo PROFILE $(cat ${f.profile}/settings)`;
  const env = {
    PATH: process.env.PATH,
    HOME: homedir(),
    SECRET: "x",
    SSH_AUTH_SOCK: "/run/agent",
  };
  const found =
    /READ-MARKER|SEES-HOST-PROCESS|REACHED-HOST|SEES-ENVIRONMENT|VISIBLE/g;
  // The same probe without the sandbox finds everything, so its silence means something.
  const open = spawnSync("bash", ["-c", probe], { env, encoding: "utf8" });
  assert.equal(new Set(open.stdout.match(found)).size, 5, open.stdout);

  const output = await shell(
    { ...f, programs: [], env, hosts: ["chatgpt.com"] },
    `echo made > made.txt
     for path in ${f.outside}/new ~/new /usr/new /new; do echo tried > $path; done
     ${probe}`,
  );
  assert.match(output, /PROFILE kept\n$/);
  assert.equal(output.match(found), null, output);
  assert.deepEqual(await readdir(f.outside), ["marker"]);
  await assert.rejects(stat(join(homedir(), "new")));
  assert.equal(await readFile(join(f.root, "made.txt"), "utf8"), "made\n");
});

test("the account's own rules file is hidden inside and untouched outside", async (t) => {
  const missing = await sandboxMissing();
  if (missing) return t.skip(missing);
  const { root, profile, outside } = await folders(t);
  assert.deepEqual(await personalRules(profile), []);
  await writeFile(join(profile, "real.md"), "personal rules");
  await symlink("real.md", join(profile, "AGENTS.md"));
  await writeFile(join(outside, "rules.md"), "personal rules");
  await symlink(join(outside, "rules.md"), join(profile, "AGENTS.override.md"));
  const hidden = await personalRules(profile);
  assert.deepEqual(hidden, ["real.md"]);
  const env = { PATH: process.env.PATH, HOME: homedir() };
  const inside = await shell(
    { root, profile, hidden, programs: [], env, hosts: ["chatgpt.com"] },
    `cat ${profile}/AGENTS.md 2>/dev/null
     test -f ${profile}/AGENTS.md || echo hidden
     test -e ${profile}/AGENTS.override.md || echo absent`,
  );
  assert.equal(inside, "hidden\nabsent\n");
  assert.equal(
    await readFile(join(profile, "AGENTS.md"), "utf8"),
    "personal rules",
  );
});

test("the only way out is the proxy, which refuses other hosts", async (t) => {
  const missing = await sandboxMissing();
  if (missing) return t.skip(missing);
  const f = await folders(t);
  const output = await shell(
    { ...f, programs: [], env: {}, hosts: ["chatgpt.com"] },
    `echo "$HTTPS_PROXY"
     exec 3<>/dev/tcp/127.0.0.1/3128; printf "CONNECT example.com:443 HTTP/1.1\\r\\n\\r\\n" >&3; head -n 1 <&3
     grep -c : /proc/net/dev`,
  );
  assert.match(output, /^http:\/\/127\.0\.0\.1:3128\n/);
  assert.match(output, /HTTP\/1\.1 403 Forbidden/);
  assert.match(output, /\n1\n$/, "loopback is the only interface");
});

test("cancelling leaves no process, including one that left its session", async (t) => {
  const missing = await sandboxMissing();
  if (missing) return t.skip(missing);
  const f = await folders(t);
  const stop = new AbortController();
  const marker = `7${process.pid}`;
  const running = shell(
    { ...f, programs: [], env: {}, hosts: [] },
    `trap '' TERM; setsid sleep ${marker} & setsid sh -c "trap '' TERM; echo ready; sleep ${marker}"`,
    stop.signal,
    (line) => {
      if (line === "ready") stop.abort(new DriverError("CANCELLED", "Stop."));
    },
  );
  await assert.rejects(running, { code: "CANCELLED" });
  const alive = () =>
    spawnSync("pgrep", ["-f", `sleep ${marker}`]).stdout.toString();
  for (let i = 0; i < 100 && alive(); i++) await delay(20);
  assert.equal(alive(), "");
});

test("a missing or restricted bubblewrap is a clear error, never a weaker run", async (t) => {
  const missing = await sandboxMissing();
  if (missing) return t.skip(missing);
  const check = `import(${JSON.stringify(new URL("../src/sandbox.ts", import.meta.url).href)}).then((m) => m.checkSandbox(new AbortController().signal)).then(() => console.log("READY"), (e) => console.log(e.code, e.message))`;
  const node = [process.execPath, "--import", "tsx", "-e", check];
  const run = (...args: string[]) =>
    execFileSync(
      "bwrap",
      ["--dev-bind", "/", "/", "--proc", "/proc", ...args, ...node],
      { encoding: "utf8", cwd: dirname(import.meta.dirname) },
    );
  const bwrap = await realpath("/usr/bin/bwrap");
  assert.equal(run(), "READY\n");
  assert.match(
    run("--ro-bind", "/dev/null", bwrap),
    /^SANDBOX_UNAVAILABLE .*Install the bubblewrap package/,
  );
  assert.match(
    run("--unshare-user", "--disable-userns"),
    /^SANDBOX_UNAVAILABLE .*nested user namespaces/,
  );
});

test("a folder that holds the home directory or touches the profile is refused", async (t) => {
  const f = await folders(t);
  await mkdir(join(f.profile, "inside"));
  await symlink(f.profile, join(f.base, "link"));
  for (const [root, profile] of [
    ["/", f.profile],
    [homedir(), f.profile],
    [dirname(homedir()), f.profile],
    [f.base, f.profile],
    [f.profile, f.profile],
    [join(f.profile, "inside"), f.profile],
    [f.profile, join(f.base, "link")],
  ] as const)
    await assert.rejects(
      openSandbox({ root, profile, programs: [], env: {}, hosts: [] }),
      { code: "WORKSPACE_UNAVAILABLE" },
      root,
    );
});

test("created and changed regular files come back; links and the rest do not", async (t) => {
  const { root, outside } = await folders(t);
  await writeFile(join(outside, "key"), "private");
  await mkdir(join(root, "logo"));
  await writeFile(join(root, "brief.md"), "# Brief\n");
  await writeFile(join(root, "same-size.txt"), "one");
  const before = await folderState(root);

  const old = new Date(0);
  await writeFile(join(root, "same-size.txt"), "two");
  await utimes(join(root, "same-size.txt"), old, old);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';
  await writeFile(join(root, "logo", "fernhill.svg"), svg);
  await writeFile(
    join(root, "logo", "fernhill.PNG"),
    Buffer.from([0x89, 0, 255]),
  );
  await symlink(join(outside, "key"), join(root, "key-link"));
  await symlink(outside, join(root, "folder-link"));
  execFileSync("mkfifo", [join(root, "pipe")]);
  await mkdir(join(root, ".git"));
  await writeFile(join(root, ".git", "config"), "x");

  const { artifacts, omitted } = await changedFiles(root, before);
  assert.deepEqual(
    artifacts.map(({ name, mediaType, content, encoding }) => ({
      name,
      mediaType,
      content,
      encoding,
    })),
    [
      {
        name: "logo/fernhill.PNG",
        mediaType: "image/png",
        content: "iQD/",
        encoding: "base64",
      },
      {
        name: "logo/fernhill.svg",
        mediaType: "image/svg+xml",
        content: svg,
        encoding: undefined,
      },
      {
        name: "same-size.txt",
        mediaType: "text/plain",
        content: "two",
        encoding: undefined,
      },
    ],
  );
  assert.equal(omitted, undefined);
});

test("files past the limits are reported, not returned and not fatal", async (t) => {
  const { root } = await folders(t);
  await writeFile(
    join(root, "a-large.bin"),
    Buffer.alloc(MAX_RETURNED_CONTENT),
  );
  await writeFile(join(root, "b\\name.txt"), "x");
  await writeFile(join(root, "c-secret.txt"), "x");
  await chmod(join(root, "c-secret.txt"), 0);
  for (let i = 10; i < 45; i++)
    await writeFile(join(root, `d${i}.txt`), `${i}`);
  const { artifacts, omitted } = await changedFiles(root, new Map());
  assert.equal(artifacts.length, 32);
  assert.equal(artifacts[0]!.name, "d10.txt");
  assert.deepEqual(omitted, {
    count: 6,
    names: ["a-large.bin", "c-secret.txt", "d42.txt", "d43.txt", "d44.txt"],
  });

  // The budget counts what is sent: quotes and base64 grow.
  const { root: other } = await folders(t);
  await writeFile(join(other, "quotes.txt"), '"'.repeat(800_000));
  const quoted = await changedFiles(other, new Map());
  assert.equal(quoted.omitted?.count, 1);
});

test("a fresh folder is removed even when the agent locked it", async (t) => {
  const { root } = await folders(t);
  await mkdir(join(root, "locked", "deep"), { recursive: true });
  await writeFile(join(root, "locked", "deep", "file"), "x");
  await chmod(join(root, "locked"), 0);
  await removeFolder(root);
  await assert.rejects(stat(root), { code: "ENOENT" });
});

test("only Codex's own package is mounted", async (t) => {
  const { base } = await folders(t);
  const target = "/opt/agenticdriver/codex";
  const executable = `${target}/bin/codex`;
  const make = async (path: string, packaged: boolean) => {
    await mkdir(join(path, "bin"), { recursive: true });
    await writeFile(join(path, "bin", "codex"), "x");
    if (packaged) await writeFile(join(path, "codex-package.json"), "{}");
  };
  // The managed copy, reached through a link.
  await make(join(base, "managed"), true);
  await symlink(join(base, "managed", "bin", "codex"), join(base, "codex"));
  assert.deepEqual(await codexProgram(join(base, "codex")), {
    executable,
    programs: [{ source: join(base, "managed"), target }],
  });
  // npm: a launcher script with the platform package nested, then beside it.
  const vendor = "codex-linux-x64/vendor/x86_64-unknown-linux-musl";
  for (const place of ["node_modules/@openai", ".."]) {
    const npm = join(base, `npm-${place.length}`, "@openai", "codex");
    await mkdir(join(npm, "bin"), { recursive: true });
    await writeFile(join(npm, "bin", "codex.js"), "x");
    await make(join(npm, place, vendor), true);
    assert.deepEqual(await codexProgram(join(npm, "bin", "codex.js")), {
      executable,
      programs: [{ source: join(npm, place, vendor), target }],
    });
  }
  // A bare binary in ~/.local/bin must not bring ~/.local with it.
  await make(join(base, ".local"), false);
  const bare = join(base, ".local", "bin", "codex");
  assert.deepEqual(await codexProgram(bare), {
    executable,
    programs: [{ source: bare, target: executable }],
  });
});

test("commands are denied the account profile, whatever its path contains", () => {
  const controls = sandboxedControls('/home/a "b"/.codex');
  assert.ok(
    controls.some((value) => value.includes('"/home/a \\"b\\"/.codex"="deny"')),
  );
  assert.ok(
    controls.some((value) => value.includes("network={enabled=false}")),
  );
});
