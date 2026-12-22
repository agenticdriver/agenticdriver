import assert from "node:assert/strict";
import test from "node:test";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgenticDriver } from "../src/driver.js";
import { DriverError } from "../src/errors.js";
import {
  checkedCli,
  compareVersions,
  type CliRule,
} from "../src/providers/cli-check.js";
import {
  declaredTools,
  restrictions,
  sandboxedControls,
} from "../src/providers/codex-controls.js";
import { codexAppServer } from "../src/providers/codex-app-server.js";
import { codexCliFailure } from "../src/providers/codex-cli-errors.js";

const posix = { skip: process.platform === "win32" };
const signal = () => AbortSignal.timeout(20_000);
let rules = 0;
/** A generic shell script stands in for "some executable"; no vendor CLI is imitated. */
async function workspace(run: (directory: string) => Promise<void>) {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), "driver-cli-check-")),
  );
  try {
    await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
async function script(directory: string, version: string) {
  await mkdir(directory, { recursive: true });
  const path = join(directory, "tool");
  await writeFile(path, `#!/bin/sh\necho "tool ${version}"\n`);
  await chmod(path, 0o700);
  return path;
}
const rule = (prove: CliRule["prove"] = async () => {}): CliRule => ({
  name: `Tool ${++rules}`,
  version: /^tool (\d+\.\d+\.\d+)$/,
  minimum: "1.9.0",
  broken: ["1.10.1"],
  prove,
});

test("versions compare by number, not by text", () => {
  assert.ok(compareVersions("1.10.0", "1.9.9") > 0);
  assert.ok(compareVersions("2.1.99", "2.1.355") < 0);
  assert.equal(compareVersions("1.6.1", "1.6.1"), 0);
});

test(
  "unreadable, old and known-broken versions are refused before any control runs",
  posix,
  () =>
    workspace(async (directory) => {
      let proofs = 0;
      const checked = rule(async () => {
        proofs++;
      });
      for (const [version, reason] of [
        ["latest", /could not be read/],
        ["1.8.9", /older than 1\.9\.0/],
        ["1.10.1", /known not to work/],
      ] as const)
        await assert.rejects(
          checkedCli(
            checked,
            await script(join(directory, version), version),
            signal(),
          ),
          (error: DriverError) =>
            error.code === "CLI_UPGRADE_REQUIRED" &&
            reason.test(error.message) &&
            /managed copy/.test(error.message),
        );
      assert.equal(proofs, 0);
    }),
);

test(
  "one proof serves every caller until the file changes, and a failure is not remembered",
  posix,
  () =>
    workspace(async (directory) => {
      let proofs = 0,
        broken = true;
      const checked = rule(async () => {
        proofs++;
        if (broken) throw new DriverError("CLI_UPGRADE_REQUIRED", "control");
      });
      const path = await script(directory, "1.10.0");
      await assert.rejects(checkedCli(checked, path, signal()));
      broken = false;
      await Promise.all([
        checkedCli(checked, path, signal()),
        checkedCli(checked, path, signal()),
      ]);
      await checkedCli(checked, path, signal());
      assert.equal(proofs, 2);
      await script(directory, "1.11.0");
      assert.equal(
        (await checkedCli(checked, path, signal())).version,
        "1.11.0",
      );
      assert.equal(proofs, 3);
    }),
);

test(
  "a run keeps the version it resolved when the active link moves",
  posix,
  () =>
    workspace(async (directory) => {
      const checked = rule();
      await script(join(directory, "1.10.0"), "1.10.0");
      await script(join(directory, "1.11.0"), "1.11.0");
      const active = join(directory, "active");
      await symlink("1.10.0", active);
      const before = await checkedCli(checked, join(active, "tool"), signal());
      await symlink("1.11.0", join(directory, "next"));
      await rename(join(directory, "next"), active);
      assert.equal(before.path, join(directory, "1.10.0", "tool"));
      const after = await checkedCli(checked, join(active, "tool"), signal());
      assert.deepEqual(after, {
        path: join(directory, "1.11.0", "tool"),
        version: "1.11.0",
      });
    }),
);

test(
  "checks run without the host's home, session bus or vendor profiles",
  posix,
  () =>
    workspace(async (directory) => {
      const names = [
        "HOME",
        "CODEX_HOME",
        "CLAUDE_CONFIG_DIR",
        "DBUS_SESSION_BUS_ADDRESS",
        "XDG_RUNTIME_DIR",
        "XDG_CONFIG_HOME",
      ];
      const before = Object.fromEntries(names.map((n) => [n, process.env[n]]));
      for (const name of names) process.env[name] = "/host-value";
      try {
        const path = join(directory, "tool"),
          seen = join(directory, "seen");
        await writeFile(
          path,
          `#!/bin/sh\nenv > "${seen}"\necho "tool 1.10.0"\n`,
        );
        await chmod(path, 0o700);
        await checkedCli(rule(), path, signal());
        assert.ok(!(await readFile(seen, "utf8")).includes("/host-value"));
      } finally {
        for (const name of names)
          if (before[name] === undefined) delete process.env[name];
          else process.env[name] = before[name];
      }
    }),
);

test("Codex's declared tools include namespaced, nested and nameless hosted ones", () => {
  // Field shapes from codex-rs 0.157.0 and 0.179.0 request builders.
  const nested = {
    type: "custom",
    name: "exec",
    description:
      "Run code\n\n### `apply_patch`\nPatch\n\n### `clock__curr_time`\nTime",
  };
  assert.deepEqual(
    declaredTools({
      model: "m",
      input: [
        {
          type: "additional_tools",
          tools: [{ type: "namespace", name: "functions", tools: [nested] }],
        },
      ],
      tools: [
        { type: "web_search" },
        {
          type: "namespace",
          name: "codex_settings",
          tools: [{ type: "function", name: "update" }],
        },
      ],
    }).sort(),
    [
      "apply_patch",
      "clock__curr_time",
      "codex_settings.update",
      "exec",
      "web_search",
    ],
  );
  assert.throws(() =>
    declaredTools({ model: "m", input: [{ type: "additional_tools" }] }),
  );
});

test("restricted Codex runs exclude native tools; sandboxed runs keep them", () => {
  const sandboxed = sandboxedControls("/home/user/.codex");
  const exclusion = 'features.code_mode.excluded_tool_namespaces=["functions"]';
  assert.ok(restrictions.includes(exclusion));
  assert.ok(restrictions.includes("features.shell_tool=false"));
  assert.ok(!sandboxed.includes(exclusion));
  assert.ok(!sandboxed.includes("features.shell_tool=false"));
});

test("only Codex's own too-old diagnostic asks for an upgrade", () => {
  assert.equal(
    codexCliFailure(
      '{"detail":"The \'gpt-6.3-astra\' model requires a newer version of Codex. Please upgrade to the latest app or CLI and try again."}',
    )?.code,
    "CLI_UPGRADE_REQUIRED",
  );
  assert.equal(
    codexCliFailure("Notes say one model requires a newer version of Codex."),
    undefined,
  );
});

test("the host learns which connection failed on its CLI version, and when runs settle", async () => {
  const failures: string[][] = [];
  const driver = new AgenticDriver({
    // A generic executable, refused by its version output.
    providers: [codexAppServer({ id: "old-codex", binary: process.execPath })],
    onRunFailed: (...failure) => failures.push(failure),
  });
  const events = [];
  for await (const event of driver.stream({
    provider: "old-codex",
    model: "gpt-6-luna",
    input: "Summarise the release thread in two sentences.",
  })) {
    if (event.type === "run.started") assert.equal(driver.activeRuns, 1);
    events.push(event.type);
  }
  assert.equal(events.at(-1), "run.failed");
  assert.equal(events.filter((type) => type === "run.started").length, 1);
  assert.deepEqual(failures, [["old-codex", "CLI_UPGRADE_REQUIRED"]]);
  assert.equal(driver.activeRuns, 0);
});
