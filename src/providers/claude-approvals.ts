import { existsSync } from "node:fs";
import { isAbsolute } from "node:path";
import { z } from "zod";
import type { ToolCall } from "../types.js";
import { withinWorkspace } from "../workspace.js";

/** The only tools Claude Code gets in sandboxed mode. */
export const CLAUDE_NATIVE_TOOLS = ["Bash", "Edit", "Read", "Write"];

const text = z.string().min(1);

/**
 * Maps one Claude Code permission request to a reserved-name approval. Undefined declines
 * it without relaying: it cannot be read, or names a file outside the run's folder.
 */
export async function claudePermission(
  tool: string,
  input: unknown,
  id: string,
  root: string,
): Promise<ToolCall | undefined> {
  if (tool === "Bash") {
    const parsed = z
      .object({ command: text, description: text.optional() })
      .safeParse(input);
    if (!parsed.success) return undefined;
    const { command, description } = parsed.data;
    return {
      id,
      name: "native_command",
      arguments: { command, ...(description ? { reason: description } : {}) },
    };
  }
  const parsed = z
    .object({ file_path: text.refine(isAbsolute) })
    .safeParse(input);
  if (
    !["Edit", "Write"].includes(tool) ||
    !parsed.success ||
    !(await withinWorkspace(root, [parsed.data.file_path]))
  )
    return undefined;
  const path = parsed.data.file_path;
  return {
    id,
    name: "native_file_change",
    arguments: {
      changes: [{ path, kind: existsSync(path) ? "update" : "add" }],
    },
  };
}
