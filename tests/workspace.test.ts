import assert from "node:assert/strict";
import { watch } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  ApprovalManager,
  nativePermissionRelay,
  type ApprovalAuditRecord,
} from "../src/approvals.js";
import type { ApprovalPolicy, ApprovalRequest } from "../src/approval-types.js";
import {
  AccessPolicySchema,
  ConnectionGrantSchema,
} from "../src/authorization.js";
import { AgenticDriver } from "../src/driver.js";
import { DriverError } from "../src/errors.js";
import { withProgress } from "../src/progress.js";
import { runProcess } from "../src/providers/cli-process.js";
import {
  codexPermission,
  fileChangePaths,
  isCodexApprovalMethod,
} from "../src/providers/codex-approvals.js";
import { codex, geminiCli } from "../src/providers/index.js";
import { serve } from "../src/server.js";
import { validateHostConfig } from "../src/host.js";
import { JobService } from "../src/jobs.js";
import { SqliteJobStore } from "../src/sqlite-job-store.js";
import type {
  EventPayload,
  ExecutionContext,
  RunEvent,
  ToolCall,
} from "../src/types.js";
import { Workspaces, withinWorkspace } from "../src/workspace.js";
import { sandboxMissing } from "./sandbox-host.js";

async function folders() {
  const base = await realpath(
    await mkdtemp(join(tmpdir(), "agenticdriver-workspace-")),
  );
  const root = join(base, "Brand");
  const outside = join(base, "outside");
  await mkdir(join(root, "notes"), { recursive: true });
  await mkdir(outside);
  return {
    base,
    root,
    outside,
    close: () => rm(base, { recursive: true, force: true }),
  };
}

test("containment accepts in-folder paths and rejects .. and symlink escapes", async () => {
  const f = await folders();
  try {
    await symlink(f.outside, join(f.root, "escape"));
    await symlink(join(f.root, "notes"), join(f.root, "inner"));
    await symlink(join(f.outside, "absent.md"), join(f.root, "dangling"));
    const inside = (path: string) => withinWorkspace(f.root, [path]);
    assert.equal(await inside("shortlist.md"), true);
    assert.equal(await inside("notes/new/draft.md"), true);
    assert.equal(await inside(join(f.root, "notes")), true);
    assert.equal(await inside(f.root), true);
    assert.equal(await inside("inner/draft.md"), true);
    assert.equal(await inside("../outside/x.md"), false);
    assert.equal(await inside("notes/../../outside/x.md"), false);
    assert.equal(await inside(join(f.outside, "x.md")), false);
    assert.equal(await inside("escape/x.md"), false);
    // The symlink is followed before `..`, as the OS does: escape/.. is the base folder.
    assert.equal(await inside("escape/../Brand/x.md"), true);
    assert.equal(await inside("escape/../outside/x.md"), false);
    // A dangling link would be followed by a write.
    assert.equal(await inside("dangling"), false);
    // A sibling whose name merely starts with the root's name is outside.
    assert.equal(await inside(`${f.root}-copy/x.md`), false);
    assert.equal(await inside(""), false);
    assert.equal(await withinWorkspace(f.root, ["a.md", "../b.md"]), false);
  } finally {
    await f.close();
  }
});

test("containment compares canonical paths case-sensitively", async () => {
  const f = await folders();
  try {
    assert.equal(await withinWorkspace(f.root, [join(f.root, "x.md")]), true);
    assert.equal(
      await withinWorkspace(f.root, [join(f.base, "brand", "x.md")]),
      false,
    );
    assert.equal(
      await withinWorkspace(f.root, [join(f.base, "BRAND", "x.md")]),
      false,
    );
  } finally {
    await f.close();
  }
});

test("workspace ids resolve to a canonical root only when configured and granted", async () => {
  const f = await folders();
  try {
    await symlink(f.root, join(f.base, "brand-link"));
    const workspaces = new Workspaces([
      { id: "brand", path: join(f.base, "brand-link") },
      { id: "missing", path: join(f.base, "absent") },
    ]);
    assert.equal(await workspaces.root("brand"), f.root);
    assert.equal(await workspaces.root("brand", ["brand"]), f.root);
    await assert.rejects(workspaces.root("brand", ["other"]), {
      code: "UNKNOWN_WORKSPACE",
    });
    await assert.rejects(workspaces.root("unknown"), {
      code: "UNKNOWN_WORKSPACE",
    });
    await assert.rejects(workspaces.root("missing"), {
      code: "WORKSPACE_UNAVAILABLE",
    });
    assert.throws(() => new Workspaces([{ id: "rel", path: "brand" }]));
    assert.throws(
      () =>
        new Workspaces([
          { id: "brand", path: f.root },
          { id: "brand", path: f.outside },
        ]),
    );
  } finally {
    await f.close();
  }
});

test("only Codex 0.157.0's three v2 approval methods are relayed", () => {
  assert.equal(
    isCodexApprovalMethod("item/commandExecution/requestApproval"),
    true,
  );
  assert.equal(isCodexApprovalMethod("item/fileChange/requestApproval"), true);
  assert.equal(isCodexApprovalMethod("item/permissions/requestApproval"), true);
  for (const method of [
    "execCommandApproval",
    "applyPatchApproval",
    "item/tool/requestUserInput",
    "mcpServer/elicitation/request",
    "item/tool/call",
    "account/chatgptAuthTokens/refresh",
  ])
    assert.equal(isCodexApprovalMethod(method), false);
});

test("command approvals map to native_command and decline out-of-folder requests unrelayed", async () => {
  const f = await folders();
  try {
    const command = (params: Record<string, unknown>) =>
      codexPermission(
        "item/commandExecution/requestApproval",
        {
          threadId: "t",
          turnId: "u",
          itemId: "call-1",
          startedAtMs: 1,
          ...params,
        },
        f.root,
        new Map(),
      );
    const mapped = await command({
      command: "curl -s https://example.com/brand-guidelines",
      cwd: f.root,
      reason: "Fetch the public brand guidelines",
      availableDecisions: ["accept", "decline"],
    });
    assert.deepEqual(mapped.call, {
      id: "call-1",
      name: "native_command",
      arguments: {
        command: "curl -s https://example.com/brand-guidelines",
        cwd: f.root,
        reason: "Fetch the public brand guidelines",
      },
    });
    assert.deepEqual(mapped.reply("approve"), { decision: "accept" });
    assert.deepEqual(mapped.reply("deny"), { decision: "decline" });
    // A sub-command callback id is the approval identity.
    assert.equal(
      (await command({ command: "ls", cwd: f.root, approvalId: "sub-2" })).call
        ?.id,
      "sub-2",
    );
    for (const params of [
      { command: "touch x", cwd: f.outside },
      { command: "touch x", cwd: join(f.root, "..") },
      { command: "touch x", cwd: pathToFileURL(f.outside).href },
      { command: "touch x", cwd: "ssh://host/srv" },
      {
        command: "cp a b",
        cwd: f.root,
        additionalPermissions: { fileSystem: { write: [f.outside] } },
      },
      {
        command: "cp a b",
        cwd: f.root,
        additionalPermissions: {
          fileSystem: {
            entries: [
              {
                path: { type: "glob_pattern", pattern: "**" },
                access: "write",
              },
            ],
          },
        },
      },
      { cwd: f.root },
      { command: 7 },
    ]) {
      const declined = await command(params);
      assert.equal(declined.call, undefined, JSON.stringify(params));
      assert.deepEqual(declined.reply("approve"), { decision: "decline" });
    }
    const network = await command({
      cwd: f.root,
      networkApprovalContext: { host: "registry.npmjs.org", protocol: "https" },
    });
    assert.equal(network.call?.arguments.networkHost, "registry.npmjs.org");
  } finally {
    await f.close();
  }
});

test("file-change approvals use the paths Codex reported first", async () => {
  const f = await folders();
  try {
    const item = {
      type: "fileChange",
      id: "patch-1",
      status: "inProgress",
      changes: [
        {
          path: join(f.root, "shortlist.md"),
          kind: { type: "add" },
          diff: "+x",
        },
        {
          path: join(f.root, "notes/a.md"),
          kind: { type: "update", move_path: join(f.root, "notes/b.md") },
          diff: "",
        },
      ],
    };
    const paths = fileChangePaths(item)!;
    assert.deepEqual(paths, [
      { path: join(f.root, "shortlist.md"), kind: "add" },
      {
        path: join(f.root, "notes/a.md"),
        kind: "update",
        movePath: join(f.root, "notes/b.md"),
      },
    ]);
    assert.equal(fileChangePaths({ changes: [{ kind: {} }] }), undefined);
    const approve = (changes: typeof paths, extra = {}) =>
      codexPermission(
        "item/fileChange/requestApproval",
        {
          threadId: "t",
          turnId: "u",
          itemId: "patch-1",
          startedAtMs: 1,
          reason: null,
          grantRoot: null,
          ...extra,
        },
        f.root,
        new Map([["patch-1", changes]]),
      );
    const mapped = await approve(paths, { reason: "Write the shortlist" });
    assert.deepEqual(mapped.call, {
      id: "patch-1",
      name: "native_file_change",
      arguments: { changes: paths, reason: "Write the shortlist" },
    });
    assert.deepEqual(mapped.reply("approve"), { decision: "accept" });
    for (const declined of [
      await approve([{ path: join(f.outside, "x.md"), kind: "add" }]),
      await approve([
        {
          path: join(f.root, "a.md"),
          kind: "update",
          movePath: join(f.outside, "a.md"),
        },
      ]),
      await approve(paths, { grantRoot: f.outside }),
      await approve([]),
      await codexPermission(
        "item/fileChange/requestApproval",
        { threadId: "t", turnId: "u", itemId: "unreported", startedAtMs: 1 },
        f.root,
        new Map([["patch-1", paths]]),
      ),
    ]) {
      assert.equal(declined.call, undefined);
      assert.deepEqual(declined.reply("approve"), { decision: "decline" });
    }
  } finally {
    await f.close();
  }
});

test("permission approvals grant the exact request or nothing", async () => {
  const f = await folders();
  try {
    const request = (permissions: Record<string, unknown>, cwd = f.root) =>
      codexPermission(
        "item/permissions/requestApproval",
        {
          threadId: "t",
          turnId: "u",
          itemId: "perm-1",
          startedAtMs: 1,
          cwd,
          reason: "Read the brief",
          permissions,
        },
        f.root,
        new Map(),
      );
    const permissions = {
      network: null,
      fileSystem: { read: [join(f.root, "notes")], write: null },
    };
    const mapped = await request(permissions);
    assert.deepEqual(mapped.call, {
      id: "perm-1",
      name: "native_permission",
      arguments: {
        cwd: f.root,
        reason: "Read the brief",
        readPaths: [join(f.root, "notes")],
      },
    });
    assert.deepEqual(mapped.reply("approve"), { permissions, scope: "turn" });
    assert.deepEqual(mapped.reply("deny"), { permissions: {}, scope: "turn" });
    for (const declined of [
      await request({ fileSystem: { read: ["/etc"] } }),
      await request({ fileSystem: { write: [f.outside] } }),
      await request({}, f.outside),
      await request({
        fileSystem: {
          entries: [
            {
              path: { type: "special", value: { kind: "root" } },
              access: "read",
            },
          ],
        },
      }),
      await request({ unexpected: true }),
    ]) {
      assert.equal(declined.call, undefined);
      assert.deepEqual(declined.reply("approve"), {
        permissions: {},
        scope: "turn",
      });
    }
  } finally {
    await f.close();
  }
});

const sandboxedRequest = {
  provider: "codex",
  model: "gpt-6-luna",
  input: "Read brief.md and write shortlist.md with five name candidates.",
  mode: "sandboxed" as const,
  workspace: "brand",
};
function sandboxedDriver(
  options: Partial<ConstructorParameters<typeof AgenticDriver>[0]> = {},
) {
  return new AgenticDriver({
    providers: [codex({ binary: "/nonexistent/codex" })],
    workspaces: [{ id: "brand", path: "/srv/brand" }],
    approvals: { interactive: true },
    ...options,
  });
}
const interactive = { mode: "interactive", idlePolicy: "pause" } as const;

test("sandboxed runs fail closed before dispatch", async (t) => {
  if (process.platform !== "linux" || process.arch !== "x64") {
    t.skip("Codex sandboxed mode is qualified on Linux x64 only");
    return;
  }
  const driver = sandboxedDriver();
  assert.equal(
    driver.validate({ ...sandboxedRequest, approvals: interactive }).workspace,
    "brand",
  );
  assert.throws(() => driver.validate(sandboxedRequest), {
    code: "APPROVAL_REQUIRED",
  });
  // A workspace never selects the mode by itself.
  for (const mode of [undefined, "restricted" as const])
    assert.throws(
      () =>
        driver.validate({ ...sandboxedRequest, approvals: interactive, mode }),
      { code: "INVALID_REQUEST" },
    );
  assert.throws(
    () =>
      driver.validate({
        ...sandboxedRequest,
        approvals: interactive,
        mode: "device",
      }),
    { code: "DEVICE_MODE_DISABLED" },
  );
  const { workspace: _workspace, ...freshRequest } = sandboxedRequest;
  assert.equal(
    driver.validate({ ...freshRequest, approvals: interactive }).workspace,
    undefined,
  );
  assert.throws(() => driver.validate(freshRequest), {
    code: "APPROVAL_REQUIRED",
  });
  assert.equal(
    sandboxedDriver({ approve: () => false }).validate(sandboxedRequest)
      .workspace,
    "brand",
  );
  // A copy is of a named folder, in a sandboxed run.
  assert.equal(
    driver.validate({
      ...sandboxedRequest,
      approvals: interactive,
      workspaceCopy: true,
    }).workspaceCopy,
    true,
  );
  for (const change of [
    { workspace: undefined },
    { mode: "device" as const },
    { mode: undefined, workspace: undefined },
  ])
    assert.throws(
      () =>
        driver.validate({
          ...sandboxedRequest,
          approvals: interactive,
          workspaceCopy: true,
          ...change,
        }),
      { code: "INVALID_REQUEST" },
    );
  assert.throws(
    () =>
      driver.validate({
        ...sandboxedRequest,
        approvals: interactive,
        workspace: "other",
      }),
    { code: "UNKNOWN_WORKSPACE" },
  );
  assert.throws(
    () =>
      driver.validate({
        ...sandboxedRequest,
        approvals: interactive,
        workspace: "/srv/brand",
      }),
    { code: "INVALID_REQUEST" },
  );
  assert.throws(
    () =>
      sandboxedDriver({ approvals: undefined }).validate({
        ...sandboxedRequest,
        approvals: interactive,
      }),
    { code: "APPROVAL_UNAVAILABLE" },
  );
  assert.throws(
    () =>
      new AgenticDriver({
        providers: [geminiCli({ id: "codex" })],
        workspaces: [{ id: "brand", path: "/srv/brand" }],
        approvals: { interactive: true },
      }).validate({ ...sandboxedRequest, approvals: interactive }),
    { code: "UNSUPPORTED_CAPABILITY" },
  );
  const withTools = new AgenticDriver({
    providers: [
      codex({ binary: "/nonexistent/codex", applicationTools: "mcp" }),
    ],
    workspaces: [{ id: "brand", path: "/srv/brand" }],
    approvals: { interactive: true },
    applicationTools: { enabled: true },
  });
  assert.throws(
    () =>
      withTools.validate({
        ...sandboxedRequest,
        approvals: interactive,
        tools: ["save_shortlist"],
        applicationTools: [
          {
            name: "save_shortlist",
            description: "Save names",
            inputSchema: { type: "object" },
          },
        ],
      }),
    { code: "NATIVE_TOOLS_CONFLICT" },
  );
  await assert.rejects(
    driver.run({ ...sandboxedRequest, approvals: interactive }),
    { code: "APPROVAL_STREAM_REQUIRED" },
  );
});

test("a folder that holds the account profile is never copied", async (t) => {
  const missing = await sandboxMissing();
  if (missing) return t.skip(missing);
  const f = await folders();
  const temporary = join(f.outside, "temporary");
  await mkdir(temporary);
  await mkdir(join(f.root, "profile"));
  const previous = process.env.TMPDIR;
  t.after(async () => {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
    await f.close();
  });
  const seen: string[] = [];
  const watcher = watch(temporary, (_event, name) => seen.push(String(name)));
  t.after(() => watcher.close());
  const driver = new AgenticDriver({
    providers: [
      codex({
        binary: "/nonexistent/codex",
        accountDirectory: join(f.root, "profile"),
      }),
    ],
    workspaces: [{ id: "brand", path: f.root }],
    approvals: { interactive: true },
  });
  process.env.TMPDIR = temporary;
  let last: RunEvent | undefined;
  for await (const event of driver.stream({
    ...sandboxedRequest,
    approvals: interactive,
    workspaceCopy: true,
  }))
    last = event;
  await delay(50);
  assert(last?.type === "run.failed");
  assert.equal(last.error.code, "WORKSPACE_UNAVAILABLE");
  assert.match(last.error.message, /account profile/);
  assert.equal(last.error.outcome, undefined);
  assert.deepEqual(seen, [], "Something was copied.");
});

test("native_ names are reserved for native permission requests", () => {
  assert.throws(
    () =>
      new AgenticDriver({
        providers: [],
        tools: [
          {
            name: "native_command",
            description: "Run a command",
            inputSchema: { type: "object" },
            execute: () => null,
          },
        ],
      }),
    /reserved/,
  );
  const driver = new AgenticDriver({
    providers: [
      codex({ binary: "/nonexistent/codex", applicationTools: "mcp" }),
    ],
    applicationTools: { enabled: true },
  });
  for (const name of ["native_command", "native_anything"])
    assert.throws(
      () =>
        driver.validate({
          provider: "codex",
          model: "gpt-6-luna",
          input: "Propose a shortlist entry.",
          tools: [name],
          applicationTools: [
            { name, description: "Reserved", inputSchema: { type: "object" } },
          ],
        }),
      { code: "RESERVED_TOOL_NAME" },
    );
});

test("a remote sandboxed run needs every native approval grant, and a workspace its own", async (t) => {
  if (process.platform !== "linux" || process.arch !== "x64") {
    t.skip("Codex sandboxed mode is qualified on Linux x64 only");
    return;
  }
  const f = await folders();
  const reserved = [
    "native_command",
    "native_file_change",
    "native_permission",
  ];
  const token = (name: string) => `${name}-${"x".repeat(40)}`;
  const host = await serve(
    sandboxedDriver({ workspaces: [{ id: "brand", path: f.root }] }),
    {
      host: "127.0.0.1",
      port: 0,
      tokens: [
        {
          token: token("nogrant"),
          subject: "brand-app",
          providers: ["codex"],
          approveTools: reserved,
        },
        {
          token: token("partial"),
          subject: "brand-app",
          providers: ["codex"],
          workspaces: ["brand"],
          approveTools: ["native_command", "native_file_change"],
        },
        {
          token: token("full"),
          subject: "brand-app",
          providers: ["codex"],
          workspaces: ["brand"],
          approveTools: reserved,
        },
      ],
    },
  );
  const post = (name: string, workspace: string | undefined = "brand") =>
    fetch(host.url + "/v1/runs", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token(name)}`,
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify({
        ...sandboxedRequest,
        workspace: workspace || undefined,
        approvals: interactive,
      }),
    });
  const failure = async (response: Response) => {
    assert.equal(response.status, 200);
    const body = await response.text();
    const failed = body
      .split("\n\n")
      .find((frame) => frame.includes("event: run.failed"));
    assert(failed, body);
    return JSON.parse(failed.slice(failed.indexOf("data: ") + 6)).error;
  };
  try {
    const missing = await sandboxMissing();
    if (missing) {
      const refused = await post("full");
      assert.equal(refused.status, 503);
      assert.equal((await refused.json()).error.code, "SANDBOX_UNAVAILABLE");
      t.skip(missing);
      return;
    }
    // The workspace owner matches the grant without revealing whether the id exists.
    const ungranted = await post("nogrant");
    assert.equal(ungranted.status, 400);
    assert.equal((await ungranted.json()).error.code, "UNKNOWN_WORKSPACE");
    const partial = await post("partial");
    assert.equal(partial.status, 403);
    assert.equal((await partial.json()).error.code, "FORBIDDEN");
    // Without a workspace, the reserved names alone are the grant for the mode.
    assert.equal((await post("partial", "")).status, 403);
    // Positive controls: these pass authorization and reach the adapter, which finds no
    // executable. Only a run in a host folder leaves an uncertain outcome behind.
    const granted = await failure(await post("full"));
    assert.equal(granted.code, "CLI_UNAVAILABLE");
    assert.equal(granted.outcome, "uncertain");
    const fresh = await failure(await post("nogrant", ""));
    assert.equal(fresh.code, "CLI_UNAVAILABLE");
    assert.equal(fresh.outcome, undefined);
  } finally {
    await host.close();
    await f.close();
  }
});

/** The relay and live event path, around a plain async operation: no provider or model. */
function relayHarness(
  options: {
    approve?: (call: ToolCall) => boolean;
    policy?: ApprovalPolicy;
  } = {},
) {
  const audit: ApprovalAuditRecord[] = [];
  const approvals = new ApprovalManager({
    interactive: true,
    onAudit: (record) => audit.push(record),
  });
  const controller = new AbortController();
  const idle: boolean[] = [];
  const context: ExecutionContext = {
    runId: "6f1e0c2a-6b1f-4f39-9d0a-2a1b3c4d5e6f",
    subject: "brand-app",
    signal: controller.signal,
    reportProgress() {},
  };
  const relay = nativePermissionRelay({
    approvals,
    approve: options.approve,
    policy: "policy" in options ? options.policy : interactive,
    provider: "codex",
    context,
    cancel: (error) => controller.abort(error),
    idle: (paused) => idle.push(paused),
  });
  return { approvals, audit, controller, context, idle, relay };
}
const shortlistCommand: ToolCall = {
  id: "call-7",
  name: "native_command",
  arguments: {
    command: "curl -s https://example.com/naming-guide",
    cwd: "/srv/brand",
  },
};
function decide(
  approval: ApprovalRequest,
  decision: "approve" | "deny" | "cancel",
) {
  return {
    approvalId: approval.approvalId,
    runId: approval.runId,
    call: approval.call,
    decision,
  };
}

test("an approval raised while the turn is pending is emitted and resolved live", async () => {
  const h = relayHarness();
  let settled = false;
  const events = withProgress(
    async (provider) => {
      const decision = await provider.requestPermission!(shortlistCommand);
      settled = true;
      return decision;
    },
    h.context,
    "model",
    (error) => h.controller.abort(error),
    (payload: EventPayload) => payload,
    undefined,
    h.relay,
  );
  const first = await events.next();
  assert.equal((first.value as EventPayload).type, "approval.requested");
  assert.equal(settled, false, "the operation is still running");
  const approval = (
    first.value as Extract<EventPayload, { type: "approval.requested" }>
  ).approval;
  assert.deepEqual(approval.call, shortlistCommand);
  assert.deepEqual(h.idle, [true]);
  // A different subject cannot see or decide it.
  assert.throws(
    () =>
      h.approvals.decide(decide(approval, "approve"), { subject: "other-app" }),
    { code: "APPROVAL_NOT_FOUND" },
  );
  // A grant without the reserved name cannot decide it either.
  assert.throws(
    () =>
      h.approvals.decide(decide(approval, "approve"), {
        subject: "brand-app",
        approveTools: ["save_shortlist"],
      }),
    { code: "FORBIDDEN" },
  );
  h.approvals.decide(decide(approval, "deny"), {
    subject: "brand-app",
    approveTools: ["native_command"],
  });
  const resolved = await events.next();
  assert.equal((resolved.value as EventPayload).type, "approval.resolved");
  const done = await events.next();
  assert.equal(done.done, true);
  assert.deepEqual(done.value, { value: "deny", streamed: false });
  assert.equal(
    h.controller.signal.aborted,
    false,
    "a denial does not end the run",
  );
  assert.deepEqual(h.idle, [true, false]);
  assert.deepEqual(
    h.audit.map((record) => record.type),
    [
      "approval.requested",
      "approval.rejected",
      "approval.rejected",
      "approval.resolved",
    ],
  );
});

test("approve, expiry, host refusal and oversize calls map to native decisions", async () => {
  const approved = relayHarness();
  const pending = approved.relay(shortlistCommand, (payload) => {
    if (payload.type === "approval.requested")
      approved.approvals.decide(decide(payload.approval, "approve"), {
        subject: "brand-app",
      });
  });
  assert.equal(await pending, "approve");

  const expiring = relayHarness({
    policy: { mode: "interactive", idlePolicy: "continue", expiresAfterMs: 20 },
  });
  const emitted: string[] = [];
  assert.equal(
    await expiring.relay(shortlistCommand, (p) => emitted.push(p.type)),
    "deny",
  );
  assert.deepEqual(emitted, ["approval.requested", "approval.resolved"]);
  assert.deepEqual(
    expiring.idle,
    [],
    "continue keeps the inactivity clock running",
  );

  const refused = relayHarness({ approve: () => false });
  const none: string[] = [];
  assert.equal(
    await refused.relay(shortlistCommand, (p) => none.push(p.type)),
    "deny",
  );
  assert.deepEqual(none, [], "a host refusal is never relayed");

  const hostOnly = relayHarness({ approve: () => true, policy: undefined });
  assert.equal(
    await hostOnly.relay(shortlistCommand, () => assert.fail()),
    "approve",
  );

  const oversize = relayHarness();
  assert.equal(
    await oversize.relay(
      { ...shortlistCommand, arguments: { command: "x".repeat(130_000) } },
      () => assert.fail("an unreviewable call is not relayed"),
    ),
    "deny",
  );
  await assert.rejects(
    oversize.relay({ ...shortlistCommand, name: "save_shortlist" }, () => {}),
    { code: "INVALID_TOOL_CALL" },
  );
});

test("cancelling or aborting while an approval waits ends the run and invalidates it", async () => {
  const cancelled = relayHarness();
  const wait = cancelled.relay(shortlistCommand, (payload) => {
    if (payload.type === "approval.requested")
      queueMicrotask(() =>
        cancelled.approvals.decide(decide(payload.approval, "cancel"), {
          subject: "brand-app",
        }),
      );
  });
  await assert.rejects(wait, { code: "CANCELLED" });
  assert.equal(cancelled.controller.signal.aborted, true);

  const disconnected = relayHarness();
  let approval: ApprovalRequest | undefined;
  const waiting = disconnected.relay(shortlistCommand, (payload) => {
    if (payload.type === "approval.requested") approval = payload.approval;
  });
  await delay(5);
  disconnected.controller.abort(
    new DriverError("CANCELLED", "The client disconnected."),
  );
  await assert.rejects(waiting, { code: "CANCELLED" });
  assert.throws(
    () =>
      disconnected.approvals.decide(decide(approval!, "approve"), {
        subject: "brand-app",
      }),
    { code: "APPROVAL_NOT_FOUND" },
  );
  const resolution = disconnected.audit.find(
    (r) => r.type === "approval.resolved",
  );
  assert.equal(
    resolution?.type === "approval.resolved" && resolution.resolution.outcome,
    "cancelled",
  );
  assert.deepEqual(disconnected.idle, [true, false]);
});

async function alive(pid: number): Promise<boolean> {
  try {
    process.kill(pid, 0);
    const stat = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => "");
    return !stat.slice(stat.lastIndexOf(")") + 2).startsWith("Z");
  } catch {
    return false;
  }
}

test("aborting with an approval pending reaps the native process group", async (t) => {
  if (process.platform === "win32") {
    t.skip("POSIX process groups");
    return;
  }
  const h = relayHarness();
  const pids: number[] = [];
  let approval: ApprovalRequest | undefined;
  // A generic parent and child that ignore SIGTERM, standing in for a native CLI's process tree.
  const tree = String.raw`
const {spawn} = require('node:child_process');
process.on('SIGTERM', () => {});
const child = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{}); setInterval(()=>{},1000);"], {stdio: 'ignore'});
process.stdout.write(JSON.stringify({parent: process.pid, child: child.pid}) + '\n');
setInterval(() => {}, 1000);`;
  const events = withProgress(
    (provider) =>
      runProcess(process.execPath, ["-e", tree], {
        env: {},
        signal: provider.signal,
        onLine(line) {
          const ready = JSON.parse(line) as { parent: number; child: number };
          pids.push(ready.parent, ready.child);
          void provider.requestPermission!(shortlistCommand).catch(() => {});
        },
      }),
    h.context,
    "model",
    (error) => h.controller.abort(error),
    (payload: EventPayload) => payload,
    undefined,
    h.relay,
  );
  const first = await events.next();
  assert.equal((first.value as EventPayload).type, "approval.requested");
  approval = (
    first.value as Extract<EventPayload, { type: "approval.requested" }>
  ).approval;
  assert.equal(pids.length, 2);
  assert.equal(await alive(pids[0]!), true);
  h.controller.abort(new DriverError("CANCELLED", "The run was cancelled."));
  await assert.rejects(events.next());
  for (let attempt = 0; attempt < 150; attempt++) {
    if (!(await Promise.all(pids.map(alive))).some(Boolean)) break;
    await delay(20);
  }
  assert.deepEqual(await Promise.all(pids.map(alive)), [false, false]);
  assert.throws(
    () =>
      h.approvals.decide(decide(approval!, "approve"), {
        subject: "brand-app",
      }),
    { code: "APPROVAL_NOT_FOUND" },
  );
});

test("workspace grants come from host configuration, not paired connection grants", () => {
  const grant = {
    subject: "brand-app",
    providers: ["codex"],
    workspaces: ["brand"],
  };
  assert.deepEqual(AccessPolicySchema.parse(grant).workspaces, ["brand"]);
  assert.equal("workspaces" in ConnectionGrantSchema.parse(grant), false);
});

test("host configuration validates workspace ids and token grants", () => {
  const base = {
    version: 1,
    providers: [{ kind: "codex", id: "codex" }],
    workspaces: [{ id: "brand", path: "workspaces/brand" }],
    tokens: [
      {
        id: "brand-app",
        subject: "brand-app",
        tokenRef: { file: "credentials/brand-app.token" },
        providers: ["codex"],
        workspaces: ["brand"],
        approveTools: [
          "native_command",
          "native_file_change",
          "native_permission",
        ],
      },
    ],
  };
  assert.equal(validateHostConfig(base).workspaces?.[0]?.id, "brand");
  for (const invalid of [
    {
      ...base,
      workspaces: [...base.workspaces, { id: "brand", path: "other" }],
    },
    { ...base, tokens: [{ ...base.tokens[0], workspaces: ["other"] }] },
    { ...base, workspaces: [{ id: "../brand", path: "x" }] },
  ])
    assert.throws(() => validateHostConfig(invalid), {
      code: "INVALID_CONFIG",
    });
});

test("a host owner can refuse sandboxed jobs", async (t) => {
  if (process.platform !== "linux" || process.arch !== "x64") {
    t.skip("Codex sandboxed mode is qualified on Linux x64 only");
    return;
  }
  const f = await folders();
  const store = await SqliteJobStore.open(join(f.base, "jobs.sqlite"), {
    retentionMs: 60_000,
    maxJobs: 10,
    maxJobsPerSubject: 10,
  });
  const principal = {
    subject: "brand-app",
    providers: ["codex"],
    jobs: ["submit" as const],
  };
  const service = await JobService.open(
    sandboxedDriver({
      approve: () => false,
      workspaces: [{ id: "brand", path: f.root }],
    }),
    { store, resolvePrincipal: () => principal, nativeRuns: false },
  );
  try {
    await assert.rejects(
      service.submit(
        { key: "shortlist-1", request: sandboxedRequest },
        "brand-app",
      ),
      { code: "JOB_REQUEST_UNSUPPORTED" },
    );
  } finally {
    await service.close();
    await store.close().catch(() => {});
    await f.close();
  }
});
