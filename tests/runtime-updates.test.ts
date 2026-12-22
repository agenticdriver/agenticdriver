import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { DriverError } from "../src/errors.js";
import { providerRuntimes } from "../src/provider-runtimes.js";
import { cliEnvironment, runProcess } from "../src/providers/cli-process.js";
import { runtimeVendors, type RuntimeVendor } from "../src/runtime-releases.js";
import { signedByClaudeRelease } from "../src/release-signature.js";

/**
 * Plain file serving and generic shell scripts: these tests exercise the installer, not
 * a vendor. Real vendor releases are recorded in docs/validation.
 */
const linux = { skip: process.platform !== "linux" || process.arch !== "x64" };
const dayMs = 24 * 60 * 60_000;
let names = 0;

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

async function setup() {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), "driver-runtimes-")),
  );
  const archives = new Map<string, Buffer>();
  const channel = {
    latest: "1.0.0",
    /** Versions whose checks fail. */
    failing: new Set<string>(),
    corrupt: false,
    redirect: undefined as string | undefined,
    /** Downloads wait for this. */
    gate: Promise.resolve(),
    downloads: 0,
  };
  async function archive(version: string) {
    if (archives.has(version)) return archives.get(version)!;
    const source = join(directory, "source", version);
    await mkdir(join(source, "bin"), { recursive: true });
    await writeFile(
      join(source, "bin", "tool"),
      `#!/bin/sh\necho "tool ${version}"\n`,
    );
    await chmod(join(source, "bin", "tool"), 0o755);
    await copyFile(await which("sleep"), join(source, "bin", "sleep"));
    await runProcess("tar", ["-czf", `${source}.tar.gz`, "-C", source, "bin"], {
      env: cliEnvironment(),
      signal: AbortSignal.timeout(20_000),
    });
    const data = await readFile(`${source}.tar.gz`);
    archives.set(version, data);
    return data;
  }
  const server = createServer((request, response) => {
    void (async () => {
      const version = /^\/(\d+\.\d+\.\d+)\.tar\.gz$/.exec(request.url!)?.[1];
      if (request.url === "/latest") return response.end(channel.latest);
      if (!version) return response.writeHead(404).end();
      if (channel.redirect)
        return response.writeHead(302, { location: channel.redirect }).end();
      channel.downloads++;
      const data = await archive(version);
      response.writeHead(200, { "content-length": data.length });
      response.write(data.subarray(0, 10));
      await channel.gate;
      const rest = Buffer.from(data.subarray(10));
      if (channel.corrupt) rest[rest.length - 1]! ^= 1;
      response.end(rest);
    })();
  });
  const origin = await listen(server);
  const vendor: RuntimeVendor = {
    rule: {
      name: `Test tool ${++names}`,
      version: /^tool (\d+\.\d+\.\d+)$/,
      minimum: "1.0.0",
      broken: ["6.6.6"],
      async prove({ version }) {
        if (channel.failing.has(version))
          throw new DriverError("CLI_UPGRADE_REQUIRED", "control X failed");
      },
    },
    origins: [origin],
    archive: true,
    executable: "bin/tool",
    async release(read) {
      const version = (await read(`${origin}/latest`)).toString();
      const data = await archive(version);
      return {
        version,
        url: `${origin}/${version}.tar.gz`,
        algorithm: "sha256",
        digest: createHash("sha256").update(data).digest("hex"),
        bytes: data.length,
      };
    },
  };
  let busy = false,
    free = Number.MAX_SAFE_INTEGER;
  const runtimes = await providerRuntimes({
    directory,
    busy: () => busy,
    freeSpace: async () => free,
    vendors: {
      codex: vendor,
      "claude-code": vendor,
      antigravity: vendor,
    },
  });
  const store = join(directory, "provider-runtimes");
  const request = async (
    action: "status" | "check" | "install" | "update" | "rollback",
    caller = "operator",
  ) => (await runtimes.request({ action, kind: "codex" }, caller)).runtimes[0]!;
  const settled = async () => {
    for (let i = 0; i < 500; i++) {
      const info = await request("status");
      if (
        !info.attempt ||
        ["installed", "failed", "cancelled"].includes(info.attempt.phase)
      )
        return info;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("The attempt did not settle.");
  };
  return {
    channel,
    runtimes,
    store,
    request,
    settled,
    setBusy: (value: boolean) => (busy = value),
    setFree: (value: number) => (free = value),
    async run(action: "install" | "update" | "rollback") {
      await request(action);
      return settled();
    },
    versions: async () =>
      (await readdir(join(store, "codex")))
        .filter((name) => /^\d/.test(name))
        .sort(),
    /** Move recorded times into the past, as waiting would. */
    async age(field: "latest" | "failures", ms = dayMs + 1000) {
      const path = join(store, "state.json");
      const state = JSON.parse(await readFile(path, "utf8"));
      const entry = state.runtimes.codex[field],
        key = field === "latest" ? "since" : "at";
      entry[key] = new Date(Date.parse(entry[key]) - ms).toISOString();
      await writeFile(path, JSON.stringify(state));
    },
    async close() {
      await runtimes.close();
      server.closeAllConnections();
      server.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
type Setup = Awaited<ReturnType<typeof setup>>;
const scenario = (name: string, run: (context: Setup) => Promise<void>) =>
  test(name, linux, async () => {
    const context = await setup();
    try {
      await run(context);
    } finally {
      await context.close();
    }
  });
async function which(name: string) {
  for (const directory of process.env.PATH!.split(":")) {
    const path = join(directory, name);
    if (existsSync(path)) return realpath(path);
  }
  throw new Error(`${name} is not installed.`);
}

scenario(
  "a release is installed privately and becomes active after its checks",
  async (t) => {
    const info = await t.run("install");
    assert.equal(info.attempt!.phase, "installed");
    assert.equal(info.active!.version, "1.0.0");
    assert.equal(
      await runProcess(info.active!.binary, ["--version"], {
        env: cliEnvironment(),
        signal: AbortSignal.timeout(10_000),
      }),
      "tool 1.0.0\n",
    );
    const real = await realpath(info.active!.binary);
    for (const path of [real, dirname(real), join(t.store, "state.json")])
      assert.equal((await stat(path)).mode & 0o077, 0, path);
    t.channel.latest = "2.0.0";
    assert.equal((await t.run("install")).active!.version, "1.0.0");
    assert.equal(t.channel.downloads, 1);
    assert.deepEqual(
      (await readdir(t.store)).sort(),
      ["codex", "state.json"],
      "no staging or lock remains",
    );
  },
);

scenario(
  "a checksum mismatch installs nothing and keeps the active version",
  async (t) => {
    await t.run("install");
    t.channel.latest = "2.0.0";
    t.channel.corrupt = true;
    const info = await t.run("update");
    assert.equal(info.attempt!.error!.code, "RUNTIME_INTEGRITY_FAILED");
    assert.equal(info.active!.version, "1.0.0");
    assert.deepEqual(await t.versions(), ["1.0.0"]);
  },
);

scenario(
  "a failed check keeps the old version active and records the control",
  async (t) => {
    await t.run("install");
    t.channel.latest = "2.0.0";
    t.channel.failing.add("2.0.0");
    const info = await t.run("update");
    assert.deepEqual(info.attempt!.error, {
      code: "RUNTIME_CHECK_FAILED",
      message: "control X failed",
    });
    assert.equal(info.attempt!.version, "2.0.0");
    assert.equal(info.active!.version, "1.0.0");
    assert.deepEqual(await t.versions(), ["1.0.0"]);
    t.channel.latest = "6.6.6";
    const downloads = t.channel.downloads;
    assert.match(
      (await t.run("update")).attempt!.error!.message,
      /known not to/,
    );
    assert.equal(t.channel.downloads, downloads, "refused before downloading");
  },
);

scenario(
  "a redirect outside the vendor's origins is not followed",
  async (t) => {
    let hits = 0;
    const elsewhere = createServer((_request, response) => {
      hits++;
      response.end("x");
    });
    try {
      t.channel.redirect = `${await listen(elsewhere)}/1.0.0.tar.gz`;
      const info = await t.run("install");
      assert.equal(info.attempt!.error!.code, "RUNTIME_DOWNLOAD_FAILED");
      assert.equal(info.active, undefined);
      assert.equal(hits, 0);
    } finally {
      elsewhere.close();
    }
  },
);

scenario(
  "too little disk space stops before the download is written",
  async (t) => {
    t.setFree(1024 * 1024);
    const info = await t.run("install");
    assert.equal(info.attempt!.error!.code, "RUNTIME_STORAGE_REQUIRED");
    assert.match(info.attempt!.error!.message, /\d+ MiB/);
    assert.equal(info.attempt!.downloadBytes, 0);
  },
);

scenario(
  "a version in use survives later updates until its process exits",
  async (t) => {
    const first = await t.run("install");
    const child = spawn(
      join(dirname(await realpath(first.active!.binary)), "sleep"),
      ["60"],
      { stdio: "ignore" },
    );
    try {
      await once(child, "spawn");
      for (const version of ["2.0.0", "3.0.0", "4.0.0"]) {
        t.channel.latest = version;
        const info = await t.run("update");
        assert.equal(info.active!.version, version);
      }
      assert.deepEqual(await t.versions(), ["1.0.0", "3.0.0", "4.0.0"]);
    } finally {
      child.kill("SIGKILL");
      await once(child, "exit");
    }
    await t.runtimes.maintain();
    assert.deepEqual(await t.versions(), ["3.0.0", "4.0.0"]);
  },
);

scenario(
  "automatic updates wait a day, for idle, and for the setting",
  async (t) => {
    await t.run("install");
    t.channel.latest = "2.0.0";
    const active = async () => (await t.request("status")).active!.version;
    await t.runtimes.maintain();
    assert.equal((await t.request("status")).latest!.version, "2.0.0");
    assert.equal(await active(), "1.0.0", "seen for less than a day");
    await t.age("latest");
    t.setBusy(true);
    await t.runtimes.maintain();
    assert.equal(await active(), "1.0.0", "a run is in progress");
    t.setBusy(false);
    const configure = (automaticUpdates: boolean) =>
      t.runtimes.request(
        { action: "configure", kind: "codex", automaticUpdates },
        "operator",
      );
    await configure(false);
    await t.runtimes.maintain();
    assert.equal(await active(), "1.0.0", "turned off");
    await configure(true);
    await t.runtimes.maintain();
    assert.equal(await active(), "2.0.0");
    t.channel.latest = "3.0.0";
    await t.runtimes.maintain();
    assert.equal(await active(), "2.0.0", "a newer release restarts the wait");
  },
);

scenario(
  "a failed automatic update is tried once more, a day later",
  async (t) => {
    await t.run("install");
    t.channel.latest = "2.0.0";
    t.channel.failing.add("2.0.0");
    await t.runtimes.maintain();
    await t.age("latest");
    const attempts = async () => {
      const before = t.channel.downloads;
      await t.runtimes.maintain();
      return t.channel.downloads - before;
    };
    assert.equal(await attempts(), 1);
    assert.equal(await attempts(), 0, "not again on the same day");
    await t.age("failures");
    assert.equal(await attempts(), 1);
    await t.age("failures");
    assert.equal(await attempts(), 0, "capped");
    t.channel.latest = "3.0.0";
    await t.runtimes.maintain();
    await t.age("latest");
    assert.equal(await attempts(), 1, "a newer release starts again");
    assert.equal((await t.request("status")).active!.version, "3.0.0");
  },
);

scenario(
  "repair installs at once, only for the managed copy, and respects the switch",
  async (t) => {
    const { binary } = (await t.run("install")).active!;
    t.channel.latest = "2.0.0";
    const active = async () => (await t.request("status")).active!.version;
    await t.runtimes.repair("/usr/bin/tool");
    assert.equal(await active(), "1.0.0");
    await t.runtimes.request(
      { action: "configure", kind: "codex", automaticUpdates: false },
      "operator",
    );
    await t.runtimes.repair(binary);
    assert.equal(await active(), "1.0.0");
    await t.runtimes.request(
      { action: "configure", kind: "codex", automaticUpdates: true },
      "operator",
    );
    t.setBusy(true);
    await t.runtimes.repair(binary);
    assert.equal(await active(), "2.0.0");
  },
);

scenario(
  "rollback returns to the previous version and holds the one it left",
  async (t) => {
    assert.equal(
      (await t.run("rollback")).attempt!.error!.code,
      "RUNTIME_NOT_FOUND",
    );
    await t.run("install");
    t.channel.latest = "2.0.0";
    assert.equal((await t.run("update")).previous, "1.0.0");
    const back = await t.run("rollback");
    assert.equal(back.active!.version, "1.0.0");
    assert.equal(back.previous, "2.0.0");
    await t.age("latest");
    await t.runtimes.maintain();
    await t.runtimes.repair(back.active!.binary);
    assert.equal((await t.request("status")).active!.version, "1.0.0");
    const downloads = t.channel.downloads;
    assert.equal((await t.run("update")).active!.version, "2.0.0");
    assert.equal(t.channel.downloads, downloads, "the kept copy is reused");
  },
);

scenario(
  "a changed file is reported and an update replaces the copy",
  async (t) => {
    const { binary } = (await t.run("install")).active!;
    await writeFile(await realpath(binary), "#!/bin/sh\necho changed\n");
    const damaged = await t.request("status");
    assert.equal(damaged.error!.code, "RUNTIME_DAMAGED");
    assert.equal(damaged.active, undefined);
    const repaired = await t.run("update");
    assert.equal(repaired.error, undefined);
    assert.equal(repaired.active!.version, "1.0.0");
  },
);

scenario(
  "only the initiating connection can cancel, and nothing is left behind",
  async (t) => {
    let open!: () => void;
    t.channel.gate = new Promise((resolve) => (open = resolve));
    await t.request("install");
    let info = await t.request("status");
    while (!info.attempt!.totalBytes) info = await t.request("status");
    assert.equal(info.attempt!.canCancel, true);
    assert.equal(
      (await t.request("status", "other")).attempt!.canCancel,
      false,
    );
    const cancel = (caller: string) =>
      t.runtimes.request(
        { action: "cancel", kind: "codex", id: info.attempt!.id },
        caller,
      );
    await assert.rejects(cancel("other"), { code: "RUNTIME_NOT_FOUND" });
    await assert.rejects(
      t.runtimes.request({ action: "install", kind: "claude-code" }, "other"),
      { code: "RUNTIME_BUSY" },
    );
    const [after] = (await cancel("operator")).runtimes;
    open();
    assert.equal(after!.attempt!.phase, "cancelled");
    assert.deepEqual(await t.versions(), []);
    assert.equal(existsSync(join(t.store, ".install-lock")), false);
  },
);

test("Claude's manifest is accepted only with Anthropic's signature over those bytes", async () => {
  // The published manifest and signature of Claude Code 2.1.355.
  const fixture = (suffix = "") =>
    readFile(
      new URL(
        `./fixtures/claude-code-2.1.355-manifest.json${suffix}`,
        import.meta.url,
      ),
    );
  const manifest = await fixture(),
    signature = await fixture(".sig");
  assert.ok(signedByClaudeRelease(manifest, signature.toString()));
  const channel = (document: Buffer, latest = "2.1.355") =>
    runtimeVendors["claude-code"].release(async (url) =>
      url.endsWith("/latest")
        ? Buffer.from(`${latest}\n`)
        : url.endsWith(".sig")
          ? signature
          : document,
    );
  const release = await channel(manifest);
  assert.equal(release.version, "2.1.355");
  assert.equal(
    release.digest,
    "74c5538dddbdbacc701f55ada9b49f5b28790929678fcefe7e2e0c0331e48eb2",
  );
  const altered = Buffer.from(
    manifest.toString().replace(release.digest, "0".repeat(64)),
  );
  await assert.rejects(channel(altered), { code: "RUNTIME_INTEGRITY_FAILED" });
  // A genuine but older signed manifest cannot stand in for the named version.
  await assert.rejects(channel(manifest, "2.1.356"));
  assert.equal(signedByClaudeRelease(manifest, "not a signature"), false);
});
