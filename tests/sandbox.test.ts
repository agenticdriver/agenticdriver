import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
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
  commandArguments,
  connectProxy,
  copyFolder,
  folderState,
  openSandbox,
  removeFolder,
  sandboxArguments,
  type Sandbox,
} from "../src/sandbox.js";
import { sandboxMissing } from "./sandbox-host.js";

// Plain shell commands and sockets stand in for the agent and its commands. No model, no account.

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

const signIn = { file: "sign-in", hosts: [] as string[] };

test("the agent's sandbox has no program but the agent and the stand-in", async (t) => {
  const { root, profile } = await folders(t);
  const own = { tmp: "/own/tmp", commands: "/own/commands", locked: "/own/x" };
  const input = {
    root,
    profile,
    programs: [{ source: "/vendor/agent", target: "/opt/agent" }],
    env: {},
  };
  const mounts = (args: string[], flag: string) =>
    args.flatMap((value, i) =>
      value === flag ? [[args[i + 1]!, args[i + 2]!] as const] : [],
    );
  const agent = sandboxArguments(input, own);
  assert.deepEqual(
    mounts(agent, "--bind").map(([, target]) => target),
    ["/tmp", "/run/agenticdriver/commands", profile, root],
  );
  for (const [source, target] of mounts(agent, "--ro-bind"))
    if (!/^\/(usr\/share|etc)\/[^/]+$/.test(target))
      assert.match(
        source,
        /^\/vendor\/agent$|^\/own\/x$|\/stand-in-linux-x64$/,
      );

  // A command gets the system's programs, and nothing of the agent.
  const command = commandArguments(input, own, {
    name: "bash",
    args: ["-c", "ls"],
    cwd: "/elsewhere",
  });
  assert.deepEqual(
    mounts(command, "--bind").map(([, target]) => target),
    ["/tmp", root],
  );
  for (const [, target] of mounts(command, "--ro-bind"))
    assert.match(target, /^\/(usr$|etc\/[^/]+$|s?bin$|lib(32|64)?$)/);
  assert.ok(command.includes("--unshare-net"));
  assert.equal(command[command.indexOf("--chdir") + 1], root);
  assert.deepEqual(command.slice(-4), ["--", "bash", "-c", "ls"]);
  for (const args of [agent, command])
    assert.ok(!args.includes("--dev-bind") && !args.join().includes("--share"));
});

const run = async (
  input: Omit<Parameters<typeof openSandbox>[0], "signIn"> & {
    signIn?: Parameters<typeof openSandbox>[0]["signIn"];
  },
  command: string[],
  signal = AbortSignal.timeout(20_000),
  options: Partial<Parameters<typeof runProcess>[2]> = {},
  use: (sandbox: Sandbox) => void = () => {},
) => {
  const sandbox = await openSandbox({ signIn, ...input });
  use(sandbox);
  try {
    return await runProcess(sandbox.command, [...sandbox.prefix, ...command], {
      env: sandbox.env,
      signal,
      includeStderr: true,
      ...options,
    });
  } finally {
    await sandbox.close();
  }
};
/** As the agent's shell tool would: through the stand-in. */
const shell = (
  input: Parameters<typeof run>[0],
  script: string,
  signal?: AbortSignal,
  onLine?: (line: string) => void,
) => run(input, ["/bin/bash", "-c", script], signal, { onLine });
/** A real shell in the agent's place, with only its built-in commands. */
const agent = {
  programs: [{ source: "/usr/bin/bash", target: "/opt/agent" }],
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
    [ -e ${f.profile} ] && echo SEES-PROFILE
    grep -qz AGENT_ONLY /proc/[0-9]*/environ && echo SEES-AGENT
    grep -c : /proc/net/dev`;
  const env = {
    PATH: process.env.PATH,
    HOME: homedir(),
    SECRET: "x",
    AGENT_ONLY: "x",
    SSH_AUTH_SOCK: "/run/agent",
  };
  const found =
    /READ-MARKER|SEES-HOST-PROCESS|REACHED-HOST|SEES-ENVIRONMENT|VISIBLE|SEES-PROFILE|SEES-AGENT/g;
  // The same probe without the sandbox finds everything, so its silence means something.
  const open = spawnSync("bash", ["-c", probe], { env, encoding: "utf8" });
  assert.equal(new Set(open.stdout.match(found)).size, 7, open.stdout);

  const output = await shell(
    { ...f, programs: [], env, hosts: ["chatgpt.com"] },
    `echo made > made.txt
     for path in ${f.outside}/new ~/new /usr/new /new; do echo tried > $path; done
     ${probe}`,
  );
  assert.match(output, /\n1\n$/, "loopback is the only interface");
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
  const inside = await run(
    { root, profile, hidden, ...agent, env: {}, hosts: [] },
    [
      ...["/opt/agent", "-c"],
      `test -f ${profile}/AGENTS.md || echo hidden
       test -e ${profile}/AGENTS.override.md || echo absent`,
    ],
  );
  assert.equal(inside, "hidden\nabsent\n");
  assert.equal(
    await readFile(join(profile, "AGENTS.md"), "utf8"),
    "personal rules",
  );
});

test("the agent's only way out is the proxy, which refuses other hosts", async (t) => {
  const missing = await sandboxMissing();
  if (missing) return t.skip(missing);
  const f = await folders(t);
  const output = await run(
    { ...f, ...agent, env: {}, hosts: ["chatgpt.com"] },
    [
      ...["/opt/agent", "-c"],
      `echo "$HTTPS_PROXY"
     exec 3<>/dev/tcp/127.0.0.1/3128; printf "CONNECT example.com:443 HTTP/1.1\\r\\n\\r\\n" >&3; read -r line <&3; echo "$line"
     while read -r line; do case $line in *:*) echo "$line";; esac; done </proc/net/dev`,
    ],
  );
  assert.match(output, /^http:\/\/127\.0\.0\.1:3128\n/);
  assert.match(output, /HTTP\/1\.1 403 Forbidden/);
  assert.equal(output.match(/^\w+: /gm)?.join(), "lo: ", output);
});

test("commands carry input, output, errors, exit codes, folders and temporary files", async (t) => {
  const missing = await sandboxMissing();
  if (missing) return t.skip(missing);
  const f = await folders(t);
  await mkdir(join(f.root, "sub folder"));
  const script = `
    cd "${f.root}/sub folder" && bash -c 'pwd; echo "it is"' && cd ..
    bash -c 'exit 7'; echo "code $?"
    bash -c 'kill -9 $$'; echo "killed $?"
    echo typed | sh -c 'read -r x; echo "got $x"'
    bash -c 'echo kept > /tmp/kept'; bash -c 'cat /tmp/kept'
    bash -c 'echo wrong >&2' 2>/dev/null
    bash -c 'head -c 3000000 /dev/zero | tr "\\0" x' | bash -c 'wc -c'
    git --version >/dev/null && echo git
    for i in 1 2 3 4 5 6 7 8; do bash -c "sleep 0.2; echo $i >> parallel" & done; wait
    bash -c 'wc -l < parallel'
    /usr/bin/python3 -c 1 2>/dev/null || echo "no direct program"`;
  assert.equal(
    await run({ ...f, ...agent, env: {}, hosts: [] }, [
      ...["/opt/agent", "-c", script],
    ]),
    [
      `${f.root}/sub folder`,
      ...["it is", "code 7", "killed 137", "got typed", "kept", "3000000"],
      ...["git", "8", "no direct program", ""],
    ].join("\n"),
  );
});

test("the sign-in is readable at the start, then covered, and covered again when replaced", async (t) => {
  const missing = await sandboxMissing();
  if (missing) return t.skip(missing);
  const f = await folders(t);
  const file = join(f.profile, "sign-in");
  const replace = async (text: string) => {
    await writeFile(`${file}.new`, text);
    await rename(`${file}.new`, file);
  };
  await replace("first");
  let box!: Sandbox;
  let write!: (data: string) => void;
  let end!: () => void;
  const seen: string[] = [];
  const steps = [
    () => box.signIn.lock(),
    () => replace("second").then(() => delay(300)),
  ];
  await run(
    { ...f, ...agent, env: {}, hosts: [] },
    [
      ...["/opt/agent", "-c"],
      `while :; do
         if { value=$(<${file}); } 2>/dev/null; then echo "read $value"
         elif (echo changed > ${file}) 2>/dev/null; then echo wrote
         else echo refused; fi
         read -r next || exit 0
       done`,
    ],
    undefined,
    {
      onStart: (send, close) => {
        write = send;
        end = close;
      },
      onLine(line) {
        seen.push(line);
        const step = steps.shift();
        if (step) void step().then(() => write("next\n"));
        else end();
      },
    },
    (sandbox) => (box = sandbox),
  );
  assert.deepEqual(seen, ["read first", "refused", "refused"]);
  assert.equal(await readFile(file, "utf8"), "second");
});

test("the cover has the file's time, or the one from before a renewal", async (t) => {
  const missing = await sandboxMissing();
  if (missing) return t.skip(missing);
  const f = await folders(t);
  const file = join(f.profile, "sign-in");
  await writeFile(file, "first");
  const time = async () => (await stat(file, { bigint: true })).mtimeNs;
  const times = [await time()];
  let box!: Sandbox;
  let write!: (data: string) => void;
  let close: (() => void) | undefined;
  const steps = [
    async () => {}, // Uncovered.
    async () => {
      // The agent asks to renew it, and saves a new one.
      await exchange(
        box.prefix.find((argument) => argument.endsWith("/proxy.sock"))!,
        "CONNECT sign-in.invalid:443 HTTP/1.1\r\n\r\n",
      );
      await writeFile(file, "second");
      times.push(await time());
      await box.signIn.lock();
    },
    async () => {
      await box.signIn.unlock();
      await box.signIn.lock();
    },
  ];
  const output = await run(
    {
      ...f,
      ...{ env: {}, hosts: ["sign-in.invalid"] },
      signIn: { file: "sign-in", hosts: ["sign-in.invalid"] },
      programs: [
        ...agent.programs,
        { source: await realpath("/usr/bin/stat"), target: "/opt/stat" },
      ],
    },
    [
      ...["/opt/agent", "-c"],
      `while read -r _; do /opt/stat -c %.9Y ${file}; done`,
    ],
    undefined,
    {
      onStart(send, end) {
        write = send;
        close = end;
        void steps.shift()!().then(() => write("go\n"));
      },
      onLine() {
        const step = steps.shift();
        if (step) void step().then(() => write("go\n"));
        else close!();
      },
    },
    (sandbox) => (box = sandbox),
  );
  assert.deepEqual(
    output
      .trim()
      .split("\n")
      .map((line) => BigInt(line.replace(".", ""))),
    [times[0], times[0], times[1]],
  );
});

test("an agent can save a renewed sign-in only while the file is uncovered", async (t) => {
  const missing = await sandboxMissing();
  if (missing) return t.skip(missing);
  const f = await folders(t);
  const file = join(f.profile, "sign-in");
  await writeFile(file, "first");
  let box!: Sandbox;
  let write!: (data: string) => void;
  const steps = [
    () => box.signIn.lock(),
    () => box.signIn.unlock(),
    () => box.signIn.lock(),
  ];
  const output = await run(
    {
      ...f,
      programs: [
        ...agent.programs,
        { source: await realpath("/usr/bin/mv"), target: "/opt/mv" },
      ],
      env: {},
      hosts: [],
    },
    [
      ...["/opt/agent", "-c"],
      `for n in early renewed late; do
         echo ready; read -r _
         if (echo $n > ${file}.new && /opt/mv -f ${file}.new ${file}) 2>/dev/null
         then echo "saved $n"; else echo "refused $n"; fi
       done`,
    ],
    undefined,
    {
      onStart: (send) => (write = send),
      onLine(line) {
        if (line === "ready") void steps.shift()!().then(() => write("go\n"));
      },
    },
    (sandbox) => (box = sandbox),
  );
  assert.equal(
    output,
    "ready\nrefused early\nready\nsaved renewed\nready\nrefused late\n",
  );
  assert.equal(await readFile(file, "utf8"), "renewed\n");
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
      openSandbox({
        ...{ root, profile, programs: [], env: {}, hosts: [], signIn },
      }),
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

const linux = { skip: process.platform !== "linux" && "Linux only" };
test(
  "a copy holds the folder's files and nothing from outside",
  linux,
  async (t) => {
    const { root, outside } = await folders(t);
    await writeFile(join(outside, "key"), "private");
    await mkdir(join(root, "site/empty"), { recursive: true });
    await writeFile(join(root, "site/page.md"), "Open Tuesday");
    const saved = new Date("2026-01-02");
    await utimes(join(root, "site/page.md"), saved, saved);
    await writeFile(join(root, "build.sh"), "#!/bin/sh\n", { mode: 0o755 });
    await symlink(join(outside, "key"), join(root, "key"));
    await symlink("site", join(root, "docs"));
    execFileSync("mkfifo", [join(root, "pipe")]);
    const { signal } = new AbortController();
    const copy = await copyFolder(root, signal);
    t.after(() => removeFolder(copy));

    assert.deepEqual((await readdir(copy)).sort(), [
      "build.sh",
      "docs",
      "key",
      "site",
    ]);
    assert.deepEqual((await readdir(join(copy, "site"))).sort(), [
      "empty",
      "page.md",
    ]);
    assert.equal(await readlink(join(copy, "key")), join(outside, "key"));
    assert.equal(await readlink(join(copy, "docs")), "site");
    assert.equal(
      (await stat(join(copy, "site/page.md"))).mtime.getTime(),
      new Date("2026-01-02").getTime(),
    );
    assert.equal((await stat(join(copy, "build.sh"))).mode & 0o700, 0o700);

    const before = await folderState(copy);
    await writeFile(join(copy, "site/page.md"), "Open Sunday");
    await rm(join(copy, "build.sh"));
    const { artifacts, removed } = await changedFiles(copy, before);
    assert.deepEqual(
      artifacts.map(({ name, content }) => [name, content]),
      [["site/page.md", "Open Sunday"]],
    );
    assert.deepEqual(removed, { count: 1, names: ["build.sh"] });
    assert.equal(
      await readFile(join(root, "site/page.md"), "utf8"),
      "Open Tuesday",
    );
    await access(join(root, "build.sh"));
  },
);

test("build output does not push out an edit", async (t) => {
  const { root } = await folders(t);
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src/page.md"), "Open Tuesday");
  const before = await folderState(root);
  await mkdir(join(root, "build"));
  for (let i = 0; i < 40; i++)
    await writeFile(join(root, `build/${i}.js`), "built");
  await writeFile(join(root, "src/page.md"), "Open Sunday");
  const { artifacts, omitted } = await changedFiles(root, before);
  assert.equal(artifacts.at(-1)?.name, "src/page.md");
  assert.equal(artifacts.length, 32);
  assert.equal(omitted?.count, 9);
});

test("a copy that cannot be made leaves nothing behind", linux, async (t) => {
  const { base, root } = await folders(t);
  await writeFile(join(root, "page.md"), "Open Tuesday");
  const parent = join(base, "temporary");
  await mkdir(parent);
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = parent;
  t.after(() => {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
  });
  const { signal } = new AbortController();
  await assert.rejects(copyFolder(root, signal, 5), {
    code: "WORKSPACE_UNAVAILABLE",
    message: "The folder is too large to copy.",
  });
  await assert.rejects(copyFolder(root, AbortSignal.abort()), {
    name: "AbortError",
  });
  // The copy would be inside the folder.
  await assert.rejects(copyFolder(await realpath(base), signal), {
    code: "WORKSPACE_UNAVAILABLE",
    message: /temporary directory/,
  });
  await chmod(join(root, "page.md"), 0);
  await assert.rejects(copyFolder(root, signal), {
    code: "WORKSPACE_UNAVAILABLE",
  });
  assert.deepEqual(await readdir(parent), []);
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
    shells: [],
    tools: [],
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
      shells: [],
      tools: [],
    });
  }
  // Shells it brings, wherever they are. A folder may have the name of one.
  const package_ = join(base, "managed");
  for (const path of ["codex-path/rg", "codex-resources/zsh/bin/zsh"]) {
    await mkdir(dirname(join(package_, path)), { recursive: true });
    await writeFile(join(package_, path), "x");
  }
  const { shells, tools } = await codexProgram(join(base, "codex"));
  assert.deepEqual(shells!.sort(), [
    `${target}/codex-path/rg`,
    `${target}/codex-resources/zsh/bin/zsh`,
  ]);
  assert.deepEqual(tools, [
    { source: join(package_, "codex-path/rg"), name: "rg" },
  ]);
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
