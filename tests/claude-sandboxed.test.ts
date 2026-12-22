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
import test from "node:test";
import {
  claudeCode,
  createClaudeStream,
} from "../src/providers/claude-agent.js";
import { claudePermission } from "../src/providers/claude-approvals.js";

test("Claude permission requests map to the reserved names or are declined unrelayed", async (t) => {
  const base = await realpath(
    await mkdtemp(join(tmpdir(), "agenticdriver-claude-")),
  );
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, "brand");
  await mkdir(root);
  await writeFile(join(root, "brief.md"), "Fernhill");
  await symlink(base, join(root, "outside"));
  const map = (tool: string, input: unknown) =>
    claudePermission(tool, input, "toolu_1", root);
  assert.deepEqual(
    await map("Bash", {
      command: "python3 render.py",
      description: "Draw the PNG",
      timeout: 5000,
    }),
    {
      id: "toolu_1",
      name: "native_command",
      arguments: { command: "python3 render.py", reason: "Draw the PNG" },
    },
  );
  for (const [tool, file, kind] of [
    ["Write", "logo.svg", "add"],
    ["Write", "brief.md", "update"],
    ["Edit", "brief.md", "update"],
  ] as const)
    assert.deepEqual(
      await map(tool, { file_path: join(root, file), content: "x" }),
      {
        id: "toolu_1",
        name: "native_file_change",
        arguments: { changes: [{ path: join(root, file), kind }] },
      },
    );
  for (const [tool, input] of [
    ["Bash", { command: "" }],
    ["Bash", {}],
    ["Write", { file_path: join(base, "x.md") }],
    ["Write", { file_path: join(root, "outside", "x.md") }],
    ["Write", { file_path: "x.md" }],
    ["Edit", {}],
    ["Read", { file_path: join(root, "brief.md") }],
    ["WebFetch", { url: "https://example.com" }],
  ] as const)
    assert.equal(
      await map(tool, input),
      undefined,
      `${tool} ${JSON.stringify(input)}`,
    );
});

const init = (tools: string[]) => ({
  type: "system",
  subtype: "init",
  tools,
  mcp_servers: [],
});
const own = ["Bash", "Edit", "Read", "Write"];

test("a sandboxed Claude run accepts exactly its four native tools", () => {
  const stream = (emitted: string[] = []) =>
    createClaudeStream(
      { emitText: (text) => emitted.push(text), reportProgress() {} },
      undefined,
      true,
    );
  const use = (name: string, type = "tool_use") => ({
    type: "assistant",
    message: { content: [{ type, id: "1", name, input: {} }] },
  });
  for (const tools of [[], ["Bash"], [...own, "WebFetch"]])
    assert.throws(() => stream().accept(init(tools)), {
      code: "CLI_POLICY_VIOLATION",
    });
  for (const block of [use("Agent"), use("web_search", "server_tool_use")]) {
    const run = stream();
    run.accept(init(own));
    assert.throws(() => run.accept(block), { code: "CLI_POLICY_VIOLATION" });
  }
  // Restricted mode still refuses all of them.
  const restricted = createClaudeStream({ emitText() {}, reportProgress() {} });
  assert.throws(() => restricted.accept(init(own)), {
    code: "CLI_POLICY_VIOLATION",
  });

  const emitted: string[] = [];
  const run = stream(emitted);
  run.accept(init(own));
  for (const text of ["I will draw it.", "Done."]) {
    for (const event of [
      { type: "message_start" },
      { type: "content_block_start", content_block: { type: "text" } },
      { type: "content_block_delta", delta: { type: "text_delta", text } },
    ])
      run.accept({ type: "stream_event", event });
    run.accept({
      type: "assistant",
      message: { content: [{ type: "text", text }] },
    });
    run.accept(use("Bash"));
    run.accept({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: "1" }] },
    });
  }
  run.accept({
    type: "result",
    is_error: false,
    result: "Done.",
    usage: { input_tokens: 3, output_tokens: 2 },
  });
  assert.equal(run.finish().text, "I will draw it.\n\nDone.");
  assert.equal(emitted.join(""), "I will draw it.\n\nDone.");
});

test("only a native Claude sign-in is offered sandboxed mode", () => {
  const linux = process.platform === "linux" && process.arch === "x64";
  assert.equal(claudeCode().info.capabilities.sandboxed, linux);
  assert.equal(
    claudeCode({ apiKey: "sk-not-a-key" }).info.capabilities.sandboxed,
    false,
  );
  assert.equal(claudeCode().info.capabilities.device, undefined);
});
