// Qualify a native CLI's restricted mode (written for spec slice 06, reused for Codex and
// Claude in slice 12) through a real host and account:
// a literature question, an application-tool proposal approved and denied, portable
// continuation, and cancellation with a native process survey. Run beside an installed
// @agenticdriver/sdk pack and the @anthropic-ai/claude-agent-sdk@0.3.282 peer.
//
//   node qualify-claude-agent.mjs --url http://127.0.0.1:PORT/ --token-file PATH \
//     --provider ID --tools-provider ID --model MODEL --binary ABS_PATH --receipt PATH \
//     [--cancel-on EVENT] [--cases literature,continuation,approve,deny,cancel,cancel-tools]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { open, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { AgenticClient } from "@agenticdriver/sdk/client";

const { values } = parseArgs({
  options: {
    url: { type: "string" },
    "token-file": { type: "string" },
    provider: { type: "string" },
    "tools-provider": { type: "string" },
    model: { type: "string" },
    binary: { type: "string" },
    receipt: { type: "string" },
    // Codex sends its text only when the turn is over; cancel it on "run.progress".
    "cancel-on": { type: "string", default: "text.delta" },
    cases: {
      type: "string",
      default: "literature,continuation,approve,deny,cancel",
    },
  },
});
for (const name of [
  "url",
  "token-file",
  "provider",
  "tools-provider",
  "model",
  "binary",
  "receipt",
])
  if (!values[name]) throw new Error(`Provide --${name}.`);
const cases = new Set(values.cases.split(","));
const sdkRoot = dirname(
  fileURLToPath(import.meta.resolve("@agenticdriver/sdk")),
);
const { applicationPrompts } = await import(
  join(sdkRoot, "../examples/javascript/real-application-prompts.mjs")
);
const literature = applicationPrompts.literature;
const file = await open(values.receipt, "wx", 0o600);
const client = new AgenticClient({
  url: values.url,
  token: (await readFile(values["token-file"], "utf8")).trim(),
});
/** Live processes whose command line matches, excluding this script (its argv names the binary). */
const processes = (pattern) => {
  try {
    return execFileSync(
      "pgrep",
      ["-u", String(process.getuid()), "-f", pattern],
      { encoding: "utf8" },
    )
      .trim()
      .split("\n")
      .filter((pid) => pid && pid !== String(process.pid));
  } catch {
    return [];
  }
};
/** The native CLI: its command line starts with the pinned binary's path. */
const nativeProcesses = () =>
  processes(`^${values.binary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( |$)`);
/** The owned MCP proposal helper. */
const helperProcesses = () => processes("native-mcp-helper.js");
const evidenceTool = {
  name: "save_evidence_note",
  description:
    "Save one evidence note for the user's literature review: the paper's arXiv ID, the claim it supports, and the supporting finding in your own words.",
  inputSchema: {
    type: "object",
    properties: {
      arxivId: { type: "string" },
      claim: { type: "string" },
      finding: { type: "string" },
    },
    required: ["arxivId", "claim", "finding"],
    additionalProperties: false,
  },
};
const notes = literature.input.split("Question:")[0];
const receipt = {
  startedAt: new Date().toISOString(),
  model: values.model,
  runs: [],
  checks: {},
};

async function run(name, request, onEvent = async () => {}, options = {}) {
  const record = { name, prompt: request.input, events: {}, order: [] };
  receipt.runs.push(record);
  const started = Date.now();
  try {
    for await (const event of client.stream(request, options)) {
      record.events[event.type] = (record.events[event.type] ?? 0) + 1;
      if (event.type !== "text.delta" && event.type !== "run.progress")
        record.order.push(event.type);
      await onEvent(event, record);
      if (event.type === "run.completed") record.result = event.result;
      if (event.type === "run.failed" || event.type === "run.cancelled")
        record.error = event.error;
    }
  } catch (error) {
    record.thrown = { name: error.name, code: error.code };
  }
  record.elapsedMs = Date.now() - started;
  console.log(
    JSON.stringify({
      name,
      events: record.events,
      error: record.error,
      thrown: record.thrown,
      usage: record.result?.usage,
      steps: record.result?.steps?.length,
    }),
  );
  return record;
}

try {
  let first;
  if (cases.has("literature")) {
    first = await run("literature", {
      provider: values.provider,
      model: values.model,
      input: literature.input,
      retry: { maxAttempts: 1 },
      maxSteps: 1,
      metadata: { validation: "provider-harness-06", step: "literature" },
    });
    receipt.checks.literature =
      Boolean(first.result?.text) && !first.events["tool.called"];
  }
  if (cases.has("continuation") && first?.result) {
    const follow =
      "Based only on your previous answer and the notes, which single follow-up experiment would best separate retrieval quality from the position of evidence in a long context? Answer in at most three sentences and name the paper each part relies on.";
    const record = await run("continuation", {
      provider: values.provider,
      model: values.model,
      input: follow,
      history: [
        { role: "user", content: literature.input },
        { role: "assistant", content: first.result.text },
      ],
      retry: { maxAttempts: 1 },
      maxSteps: 1,
      metadata: { validation: "provider-harness-06", step: "continuation" },
    });
    receipt.checks.continuation = Boolean(record.result?.text);
  }
  const proposal = (decision) => async (event, record) => {
    if (event.type === "approval.requested") {
      const { approvalId, runId, call } = event.approval;
      record.proposed = call;
      record.nativeWhileWaiting = {
        cli: nativeProcesses().length,
        helper: helperProcesses().length,
      };
      record.decision = await client.decideApproval({
        approvalId,
        runId,
        call,
        decision,
      });
    }
    if (event.type === "tool.execution.requested") {
      const { executionId, runId, call } = event.execution;
      record.executed = call;
      await client.completeTool({
        executionId,
        runId,
        callId: call.id,
        output: { saved: true, noteId: "evidence-note-1" },
      });
    }
  };
  const proposalPrompt = `${notes}For my review, file one evidence note with save_evidence_note: paper 2307.03172, the claim "The order of retrieved evidence affects answer quality in long contexts", and the supporting finding from these notes in your own words. Call the tool once; do not answer in prose first. After the tool result arrives, reply with one sentence naming the note ID it returned.`;
  for (const decision of ["approve", "deny"]) {
    if (!cases.has(decision)) continue;
    const record = await run(
      decision,
      {
        provider: values["tools-provider"],
        model: values.model,
        input: proposalPrompt,
        tools: ["save_evidence_note"],
        applicationTools: [evidenceTool],
        approvals: { mode: "interactive", idlePolicy: "pause" },
        retry: { maxAttempts: 1 },
        maxSteps: 3,
        metadata: { validation: "provider-harness-06", step: decision },
      },
      proposal(decision),
    );
    receipt.checks[decision] =
      decision === "approve"
        ? record.proposed?.name === "save_evidence_note" &&
          record.nativeWhileWaiting?.cli === 0 &&
          record.executed !== undefined &&
          Boolean(record.result?.text)
        : record.proposed?.name === "save_evidence_note" &&
          record.nativeWhileWaiting?.cli === 0 &&
          record.executed === undefined &&
          !record.result;
  }
  // "cancel-tools" keeps the owned MCP helper alive during the cancelled turn.
  for (const name of ["cancel", "cancel-tools"]) {
    if (!cases.has(name)) continue;
    const tools = name === "cancel-tools";
    const controller = new AbortController();
    const before = {
      cli: nativeProcesses().length,
      helper: helperProcesses().length,
    };
    let during;
    const record = await run(
      name,
      {
        provider: tools ? values["tools-provider"] : values.provider,
        ...(tools
          ? { tools: ["save_evidence_note"], applicationTools: [evidenceTool] }
          : {}),
        model: values.model,
        input: literature.input.replace(
          "Use at most 160 words.",
          tools
            ? "Write a thorough 1,200-word review in prose. Do not call any tool."
            : "Write a thorough 1,200-word review in prose.",
        ),
        retry: { maxAttempts: 1 },
        maxSteps: 1,
        metadata: { validation: "provider-harness-06", step: name },
      },
      async (event, rec) => {
        if (event.type === values["cancel-on"] && !during) {
          during = {
            cli: nativeProcesses().length,
            helper: helperProcesses().length,
          };
          rec.cancelledAt = Date.now();
          controller.abort();
        }
      },
      { signal: controller.signal },
    );
    let goneAfterMs;
    for (let waited = 0; waited <= 10_000; waited += 100) {
      if (!nativeProcesses().length && !helperProcesses().length) {
        goneAfterMs = Date.now() - record.cancelledAt;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    record.processes = {
      before,
      during,
      goneAfterMs,
      after: { cli: nativeProcesses(), helper: helperProcesses() },
    };
    receipt.checks[name] =
      during?.cli > 0 &&
      (!tools || during?.helper > 0) &&
      goneAfterMs !== undefined &&
      !record.result;
  }
  receipt.status = Object.values(receipt.checks).every(Boolean)
    ? "passed"
    : "failed";
} catch (error) {
  receipt.status = "failed";
  receipt.error = { code: error.code, message: error.message };
  console.error(receipt.error);
} finally {
  receipt.finishedAt = new Date().toISOString();
  await file.writeFile(JSON.stringify(receipt, null, 2) + "\n");
  await file.close();
  console.log(
    JSON.stringify({ status: receipt.status, checks: receipt.checks }),
  );
}
assert.equal(receipt.status, "passed");
