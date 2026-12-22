import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  ApprovalManager,
  nativePermissionRelay,
  type ApprovalAuditRecord,
} from "../src/approvals.js";
import type { ApprovalPolicy, DeviceAccess } from "../src/approval-types.js";
import { hostConnections, withConnections } from "../src/connections.js";
import { AgenticDriver } from "../src/driver.js";
import { validateHostConfig } from "../src/host.js";
import { managedHost } from "../src/management.js";
import { ManagementSnapshotSchema } from "../src/management-types.js";
import { codexPermission } from "../src/providers/codex-approvals.js";
import {
  commandRules,
  deviceModeActive,
  untrustedFolder,
} from "../src/providers/codex-controls.js";
import { codex } from "../src/providers/index.js";
import { serve, type ServerOptions } from "../src/server.js";
import type { ToolCall } from "../src/types.js";

async function folder(t: TestContext) {
  const base = await realpath(
    await mkdtemp(join(tmpdir(), "agenticdriver-device-")),
  );
  t.after(() => rm(base, { recursive: true, force: true }));
  return base;
}
const linux = {
  skip:
    process.platform !== "linux" || process.arch !== "x64"
      ? "Codex on-device mode is qualified on Linux x64 only"
      : false,
};
const reserved = ["native_command", "native_file_change", "native_permission"];
const interactive = { mode: "interactive", idlePolicy: "pause" } as const;
const request = {
  provider: "codex",
  model: "gpt-6-luna",
  input: "The contact form drops the phone number. Find out why and fix it.",
  mode: "device" as const,
  workspace: "website",
};
/** No executable exists at this path, so a run that passes every gate stops there. */
function driver(
  root: string,
  options: Partial<ConstructorParameters<typeof AgenticDriver>[0]> = {},
) {
  return new AgenticDriver({
    providers: [codex({ binary: "/nonexistent/codex" })],
    workspaces: [{ id: "website", path: root }],
    approvals: { interactive: true },
    deviceMode: { enabled: true },
    ...options,
  });
}
async function outcome(events: AsyncIterable<{ type: string }>) {
  for await (const event of events)
    if (event.type === "run.failed")
      return (event as unknown as { error: { code: string } }).error.code;
  return "completed";
}

test(
  "on-device runs need the host's switch, a folder and a grant",
  linux,
  async (t) => {
    const root = await folder(t);
    const asking = { ...request, approvals: interactive };
    assert.throws(
      () => driver(root, { deviceMode: undefined }).validate(asking),
      {
        code: "DEVICE_MODE_DISABLED",
      },
    );
    const { workspace: _workspace, ...unplaced } = asking;
    assert.throws(() => driver(root).validate(unplaced), {
      code: "INVALID_REQUEST",
    });
    const run = (
      value: Parameters<AgenticDriver["stream"]>[0],
      deviceAccess?: DeviceAccess,
    ) =>
      outcome(driver(root).stream(value, { deviceAccess })).catch(
        (error: { code: string }) => error.code,
      );
    assert.equal(await run(asking), "FORBIDDEN");
    assert.equal(await run(request, "ask"), "APPROVAL_REQUIRED");
    // Positive controls: past every gate, only the missing executable stops these.
    assert.equal(await run(asking, "ask"), "CLI_UNAVAILABLE");
    assert.equal(await run(request, "unattended"), "CLI_UNAVAILABLE");
  },
);

test(
  "only a granted static token reaches an on-device run",
  linux,
  async (t) => {
    const base = await folder(t);
    const token = (name: string) => `${name}-${"x".repeat(40)}`;
    const entry = (name: string, extra: object = {}) => ({
      token: token(name),
      subject: name,
      providers: ["codex"],
      workspaces: ["website"],
      approveTools: reserved,
      ...extra,
    });
    const tokens = [
      entry("ungranted"),
      entry("asking", { deviceAccess: "ask" }),
      entry("partial", {
        deviceAccess: "ask",
        approveTools: ["native_command"],
      }),
      entry("unattended", { deviceAccess: "unattended", approveTools: [] }),
    ] as NonNullable<ServerOptions["tokens"]>;
    const connections = await hostConnections(join(base, "connections.json"), {
      providers: () => ["codex"],
    });
    // Everything a grant could smuggle in is ignored.
    const invitation = await connections.create({
      grant: {
        subject: "paired",
        providers: ["codex"],
        workspaces: ["website"],
        approveTools: reserved,
        deviceAccess: "unattended",
      },
    });
    const paired = await connections.exchange(invitation.code);
    const post = async (
      url: string,
      bearer: string,
      body: object = { ...request, approvals: interactive },
    ) => {
      const response = await fetch(url + "/v1/runs", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${bearer}`,
          "Content-Type": "application/json",
          Accept: "text/event-stream",
        },
        body: JSON.stringify(body),
      });
      const text = await response.text();
      if (response.status !== 200) return JSON.parse(text).error.code as string;
      const failed = text
        .split("\n\n")
        .find((frame) => frame.includes("event: run.failed"))!;
      return JSON.parse(failed.slice(failed.indexOf("data: ") + 6)).error
        .code as string;
    };
    const listen = { host: "127.0.0.1", port: 0 };
    for (const options of [
      { ...listen, tokens },
      withConnections({ ...listen, tokens }, connections),
    ]) {
      const host = await serve(driver(base), options);
      try {
        assert.equal(await post(host.url, token("ungranted")), "FORBIDDEN");
        assert.equal(await post(host.url, token("partial")), "FORBIDDEN");
        assert.equal(
          await post(host.url, token("asking"), request),
          "APPROVAL_REQUIRED",
        );
        assert.equal(
          await post(host.url, token("asking"), {
            ...request,
            approvals: interactive,
            deviceAccess: "unattended",
          }),
          "INVALID_REQUEST",
        );
        assert.equal(await post(host.url, token("asking")), "CLI_UNAVAILABLE");
        assert.equal(
          await post(host.url, token("unattended"), request),
          "CLI_UNAVAILABLE",
        );
        if (options.connections)
          assert.notEqual(
            await post(host.url, paired.token),
            "CLI_UNAVAILABLE",
          );
      } finally {
        await host.close();
      }
    }
    // An application's own authentication cannot assert the grant either.
    const host = await serve(driver(base), {
      ...listen,
      authentication: {
        authenticate: async () => ({
          id: "app-user",
          subject: "app-user",
          providers: ["codex"],
          workspaces: ["website"],
          approveTools: reserved,
          deviceAccess: "unattended",
        }),
      },
    });
    try {
      assert.equal(await post(host.url, token("asking")), "FORBIDDEN");
    } finally {
      await host.close();
    }
  },
);

const command: ToolCall = {
  id: "call-1",
  name: "native_command",
  arguments: { command: "npm test", cwd: "/srv/website" },
};
function relay(device: DeviceAccess | undefined, policy?: ApprovalPolicy) {
  const audit: ApprovalAuditRecord[] = [];
  const approvals = new ApprovalManager({
    interactive: true,
    onAudit: (record) => audit.push(record),
  });
  const ask = nativePermissionRelay({
    approvals,
    policy,
    device,
    provider: "codex",
    context: {
      runId: "6f1e0c2a-6b1f-4f39-9d0a-2a1b3c4d5e6f",
      subject: "editor",
      signal: new AbortController().signal,
      reportProgress() {},
    },
    cancel() {},
    idle() {},
  });
  return { approvals, audit, ask };
}

test("unattended access is audited, and a request can still ask", async () => {
  const automatic = relay("unattended");
  assert.equal(
    await automatic.ask(command, () => assert.fail("nobody is asked")),
    "approve",
  );
  assert.deepEqual(automatic.audit, [
    {
      type: "approval.automatic",
      subject: "editor",
      provider: "codex",
      runId: "6f1e0c2a-6b1f-4f39-9d0a-2a1b3c4d5e6f",
      call: command,
    },
  ]);
  for (const device of ["ask", undefined] as const)
    await assert.rejects(
      relay(device).ask(command, () => {}),
      { code: "APPROVAL_REQUIRED" },
    );
  const strict = relay("unattended", interactive);
  const answer = await strict.ask(command, (payload) => {
    if (payload.type === "approval.requested")
      strict.approvals.decide(
        {
          approvalId: payload.approval.approvalId,
          runId: payload.approval.runId,
          call: payload.approval.call,
          decision: "deny",
        },
        { subject: "editor", device: true },
      );
  });
  assert.equal(answer, "deny");
});

test("a caller without the grant cannot decide for an on-device run", async () => {
  for (const [device, allowed] of [
    ["ask", false],
    [undefined, true],
  ] as const) {
    const h = relay(device, interactive);
    const answer = await h.ask(command, (payload) => {
      if (payload.type !== "approval.requested") return;
      const input = {
        approvalId: payload.approval.approvalId,
        runId: payload.approval.runId,
        call: payload.approval.call,
        decision: "approve" as const,
      };
      const decide = () =>
        h.approvals.decide(input, {
          subject: "editor",
          approveTools: reserved,
          device: false,
        });
      if (allowed) decide();
      else {
        assert.throws(decide, { code: "FORBIDDEN" });
        h.approvals.decide(input, {
          subject: "editor",
          approveTools: reserved,
          device: true,
        });
      }
    });
    assert.equal(answer, "approve");
  }
});

test("an on-device approval relays any host path, but not a foreign one", async (t) => {
  const base = await folder(t);
  const map = (cwd: string) =>
    codexPermission(
      "item/commandExecution/requestApproval",
      {
        threadId: "t",
        turnId: "u",
        itemId: "call-1",
        startedAtMs: 1,
        command: "ls",
        cwd,
      },
      undefined,
      new Map(),
    );
  assert.equal((await map(base)).call?.arguments.cwd, base);
  assert.equal((await map("ssh://host/srv")).call, undefined);
});

test("rules files that skip approvals are found in every active settings folder", async (t) => {
  const base = await folder(t);
  const layer = (name: object, disabledReason?: string) => ({
    layers: [{ name, version: "1", config: {}, disabledReason }],
  });
  const profile = join(base, "profile");
  await mkdir(join(profile, "rules"), { recursive: true });
  const user = layer({ type: "user", file: join(profile, "config.toml") });
  assert.equal(commandRules(user), false);
  await writeFile(join(profile, "rules", "notes.txt"), "");
  assert.equal(commandRules(user), false);
  await writeFile(join(profile, "rules", "default.rules"), "");
  assert.equal(commandRules(user), true);
  const project = { type: "project", dotCodexFolder: profile };
  assert.equal(commandRules(layer(project)), true);
  assert.equal(commandRules(layer(project, "untrusted")), false);
  assert.equal(
    commandRules(
      layer({ type: "system", file: join(base, "absent", "config.toml") }),
    ),
    false,
  );
  assert.equal(commandRules(layer({ type: "sessionFlags" })), false);
  // An unreadable folder or an answer without layers fails closed.
  await symlink("loop", join(base, "loop"));
  assert.throws(() => commandRules(layer({ file: join(base, "loop", "x") })));
  assert.throws(() => commandRules({}));
});

test("Codex must confirm full access with every action asked about", () => {
  const answer = {
    approvalPolicy: "untrusted",
    approvalsReviewer: "user",
    sandbox: { type: "dangerFullAccess" },
  };
  assert.equal(deviceModeActive(answer), true);
  for (const change of [
    { approvalPolicy: "on-request" },
    { approvalPolicy: "never" },
    { approvalsReviewer: "auto_review" },
    { sandbox: { type: "workspaceWrite" } },
  ])
    assert.equal(deviceModeActive({ ...answer, ...change }), false);
  assert.deepEqual(untrustedFolder('/srv/a "b"'), [
    "project_root_markers=[]",
    'projects={"/srv/a \\"b\\""={trust_level="untrusted"}}',
  ]);
});

test("host configuration places every on-device token and lists it for the owner", async (t) => {
  const base = await folder(t);
  const config = {
    version: 1,
    providers: [{ kind: "codex", id: "codex" }],
    workspaces: [{ id: "website", path: "website" }],
    deviceMode: { enabled: true },
    tokens: [
      {
        id: "editor",
        subject: "My editor",
        tokenRef: { file: "editor.token" },
        providers: ["codex"],
        workspaces: ["website"],
        approveTools: reserved,
        deviceAccess: "ask",
      },
      {
        id: "chat",
        subject: "Chat",
        tokenRef: { file: "chat.token" },
        providers: ["codex"],
      },
    ],
  };
  const { workspaces: _workspaces, ...unplaced } = config.tokens[0]!;
  for (const invalid of [
    { ...config, tokens: [unplaced] },
    { ...config, deviceMode: { enabled: false } },
    { ...config, tokens: [{ ...config.tokens[0], deviceAccess: "always" }] },
  ])
    assert.throws(() => validateHostConfig(invalid), {
      code: "INVALID_CONFIG",
    });
  const file = join(base, "host.json");
  const grants = async (value: object) => {
    await writeFile(file, JSON.stringify(value), { mode: 0o600 });
    const host = await managedHost(file);
    return ManagementSnapshotSchema.parse(host.management.snapshot())
      .deviceGrants;
  };
  assert.deepEqual(await grants(config), [
    {
      id: "editor",
      subject: "My editor",
      providers: ["codex"],
      workspaces: ["website"],
      access: "ask",
    },
  ]);
  const { deviceMode: _deviceMode, ...off } = config;
  assert.equal(await grants(off), undefined);
});
