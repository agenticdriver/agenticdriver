import assert from "node:assert/strict";
import test from "node:test";
import {
  claudeCode,
  claudeToolHistory,
  createClaudeStream,
} from "../src/providers/claude-agent.js";
import { nativeMcpBridge } from "../src/providers/native-mcp-bridge.js";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const context = {
  runId: "protocol-test",
  subject: "protocol-test",
  signal: new AbortController().signal,
  emitText() {},
  reportProgress() {},
};

test("Claude portable tool history retains arguments, results and IDs without private native state", () => {
  const request = {
    model: "selected",
    tools: [],
    maxOutputTokens: 128,
    messages: [
      {
        role: "assistant" as const,
        content: "Checking notes",
        native: { private: "not application history" },
        toolCalls: [
          {
            id: "call-1",
            name: "read_release",
            arguments: { revision: "rc3" },
          },
        ],
      },
      {
        role: "tool" as const,
        name: "read_release",
        callId: "call-1",
        content: "Release remains a candidate.",
      },
    ],
  };
  const prompt = claudeToolHistory(request);
  assert.ok(!prompt.includes("not application history"));
  const history = JSON.parse(prompt.slice(prompt.lastIndexOf("\n\n") + 2));
  assert.deepEqual(history[0].toolCalls, request.messages[0]!.toolCalls);
  assert.deepEqual(history[1], request.messages[1]);
});

test("Claude tool proposals need matched owned MCP confirmation and reject native tools", async () => {
  const directory = await mkdtemp(join(tmpdir(), "claude-tools-test-"));
  let interrupted = false;
  const bridge = await nativeMcpBridge({
    directory,
    tools: [
      {
        name: "read_release",
        description: "Read selected release notes",
        inputSchema: { type: "object" },
      },
    ],
    interrupt() {
      interrupted = true;
    },
    fail() {},
  });
  try {
    const stream = createClaudeStream(context, bridge);
    stream.accept({
      type: "system",
      subtype: "init",
      tools: [`mcp__${bridge.name}__read_release`],
      mcp_servers: [{ name: bridge.name, status: "connected" }],
    });
    assert.throws(
      () =>
        stream.accept({
          type: "assistant",
          message: {
            content: [
              {
                type: "tool_use",
                id: "bad",
                name: "Bash",
                input: { command: "ls" },
              },
            ],
          },
        }),
      { code: "CLI_POLICY_VIOLATION" },
    );
    stream.accept({
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            id: "native-call",
            name: `mcp__${bridge.name}__read_release`,
            input: { revision: "rc3" },
          },
        ],
        usage: {
          input_tokens: 10,
          output_tokens: 4,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
        },
      },
    });
    assert.equal(interrupted, false);
    assert.throws(() => bridge.finish(), { code: "CLI_POLICY_VIOLATION" });
    const manifest = JSON.parse(await readFile(bridge.config.args[1]!, "utf8"));
    await fetch(manifest.endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${manifest.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        requestId: 1,
        name: "read_release",
        arguments: { revision: "rc3" },
      }),
    });
    assert.equal(interrupted, true);
    const turn = stream.proposed(bridge.finish());
    assert.deepEqual(
      turn.toolCalls?.map((c) => ({ name: c.name, args: c.arguments })),
      [{ name: "read_release", args: { revision: "rc3" } }],
    );
    assert.deepEqual(turn.usage, {
      inputTokens: 10,
      outputTokens: 4,
      cachedInputTokens: 0,
    });
    await fetch(manifest.endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${manifest.token}`,
        "content-type": "application/json",
      },
      body: "{}",
    });
    assert.throws(() => bridge.finish(), { code: "CLI_POLICY_VIOLATION" });
  } finally {
    await bridge.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("Claude refuses missing or widened native initialization inventory", async () => {
  const directory = await mkdtemp(join(tmpdir(), "claude-tools-inventory-"));
  const bridge = await nativeMcpBridge({
    directory,
    tools: [
      {
        name: "selected",
        description: "Selected application operation",
        inputSchema: { type: "object" },
      },
    ],
    interrupt() {},
    fail() {},
  });
  try {
    const expected = `mcp__${bridge.name}__selected`;
    for (const tools of [[], [expected, "Bash"], [expected, expected]]) {
      const stream = createClaudeStream(context, bridge);
      assert.throws(
        () =>
          stream.accept({
            type: "system",
            subtype: "init",
            tools,
            mcp_servers: [{ name: bridge.name, status: "connected" }],
          }),
        { code: "CLI_POLICY_VIOLATION" },
      );
    }
    const missing = createClaudeStream(context, bridge);
    assert.throws(
      () => missing.accept({ type: "assistant", message: { content: [] } }),
      { code: "CLI_POLICY_VIOLATION" },
    );
    const permission = createClaudeStream(context, bridge);
    assert.throws(
      () =>
        permission.accept({
          type: "control_request",
          request: { subtype: "can_use_tool", tool_name: "Bash" },
        }),
      { code: "CLI_POLICY_VIOLATION" },
    );
  } finally {
    await bridge.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("a parser failure after a requested proposal interrupt remains the actual process failure", async () => {
  const { runProcess } = await import("../src/providers/cli-process.js");
  const { DriverError } = await import("../src/errors.js");
  const interrupt = new AbortController();
  const expected = new DriverError(
    "NATIVE_TOOL_PROPOSED",
    "Proposal confirmed",
  );
  const policy = new DriverError(
    "CLI_POLICY_VIOLATION",
    "Unexpected native operation",
  );
  // A generic process writes two records atomically. It is not a model/CLI substitute.
  const operation = runProcess(
    process.execPath,
    [
      "-e",
      "process.stdout.write('confirmed\\ninvalid\\n');setInterval(()=>{},1000)",
    ],
    {
      env: {},
      signal: interrupt.signal,
      onLine(line) {
        if (line === "confirmed") interrupt.abort(expected);
        else throw policy;
      },
    },
  );
  await assert.rejects(
    operation,
    (error) => error === policy && error !== interrupt.signal.reason,
  );
});

test("a requested interruption after a parser failure cannot replace that failure", async () => {
  const { runProcess } = await import("../src/providers/cli-process.js");
  const { DriverError } = await import("../src/errors.js");
  const interrupt = new AbortController();
  const expected = new DriverError(
    "NATIVE_TOOL_PROPOSED",
    "Proposal confirmed",
  );
  const policy = new DriverError(
    "CLI_POLICY_VIOLATION",
    "Unexpected operation",
  );
  const operation = runProcess(
    process.execPath,
    [
      "-e",
      "process.on('SIGTERM',()=>{});process.stdout.write('invalid\\n');setInterval(()=>{},1000)",
    ],
    {
      env: {},
      signal: interrupt.signal,
      onLine() {
        setImmediate(() => interrupt.abort(expected));
        throw policy;
      },
    },
  );
  await assert.rejects(operation, (error) => error === policy);
  assert.equal(interrupt.signal.reason, expected);
});

test("Claude text mode requires an empty native inventory before any output", () => {
  for (const init of [
    { tools: ["Bash"], mcp_servers: [] },
    { tools: [], mcp_servers: [{ name: "inherited", status: "connected" }] },
  ]) {
    const stream = createClaudeStream(context);
    assert.throws(
      () => stream.accept({ type: "system", subtype: "init", ...init }),
      { code: "CLI_POLICY_VIOLATION" },
    );
  }
  const early = createClaudeStream(context);
  assert.throws(
    () => early.accept({ type: "assistant", message: { content: [] } }),
    { code: "CLI_POLICY_VIOLATION" },
  );
  let emitted = "";
  const stream = createClaudeStream({
    ...context,
    emitText: (t) => (emitted += t),
  });
  stream.accept({
    type: "system",
    subtype: "init",
    tools: [],
    mcp_servers: [],
  });
  stream.accept({
    type: "assistant",
    message: { content: [{ type: "text", text: "Two findings." }] },
  });
  stream.accept({
    type: "result",
    is_error: false,
    result: "Two findings.",
    total_cost_usd: 0.001,
    usage: {
      input_tokens: 5,
      output_tokens: 3,
      cache_read_input_tokens: 2,
      cache_creation_input_tokens: 0,
    },
  });
  assert.equal(emitted, "Two findings.");
  assert.deepEqual(stream.finish(), {
    text: "Two findings.",
    usage: {
      inputTokens: 7,
      outputTokens: 3,
      cachedInputTokens: 2,
      apiEquivalentCostUsd: 0.001,
    },
  });
});

test("a tool result reaching the parser before the proposal interrupt is a policy violation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "claude-tools-result-"));
  const bridge = await nativeMcpBridge({
    directory,
    tools: [
      {
        name: "selected",
        description: "Selected application operation",
        inputSchema: { type: "object" },
      },
    ],
    interrupt() {},
    fail() {},
  });
  try {
    const stream = createClaudeStream(context, bridge);
    stream.accept({
      type: "system",
      subtype: "init",
      tools: [`mcp__${bridge.name}__selected`],
      mcp_servers: [{ name: bridge.name, status: "connected" }],
    });
    assert.throws(
      () =>
        stream.accept({
          type: "user",
          message: {
            content: [
              {
                type: "tool_result",
                tool_use_id: "native-call",
                content: "ok",
              },
            ],
          },
        }),
      { code: "CLI_POLICY_VIOLATION" },
    );
  } finally {
    await bridge.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("every Claude mode refuses a runtime other than the qualified 2.1.282 binary", async () => {
  // A generic executable that reports its own version; no model or CLI is substituted.
  const provider = claudeCode({ binary: process.execPath });
  const inspected = await provider.inspect!({
    signal: new AbortController().signal,
  });
  assert.equal(inspected.code, "CLI_UPGRADE_REQUIRED");
  await assert.rejects(
    provider.complete(
      {
        model: "claude-haiku-4-5-20251001",
        messages: [{ role: "user", content: "Summarise the selected notes." }],
        tools: [],
        maxOutputTokens: 128,
      },
      context,
    ),
    { code: "CLI_UPGRADE_REQUIRED" },
  );
});
