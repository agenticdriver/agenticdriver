import { lstat, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, resolve, sep } from "node:path";
import { z } from "zod";
import { DriverError } from "./errors.js";

export const WorkspaceIdSchema = z
  .string()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/);
export const WorkspaceConfigSchema = z
  .object({ id: WorkspaceIdSchema, path: z.string().min(1).max(4096) })
  .strict();
export type WorkspaceConfig = z.infer<typeof WorkspaceConfigSchema>;

/** Host-side containment owner. Callers name an id; only the host knows the path. */
export class Workspaces {
  private readonly paths = new Map<string, string>();
  constructor(entries: readonly WorkspaceConfig[] = []) {
    for (const entry of entries) {
      const parsed = WorkspaceConfigSchema.parse(entry);
      if (!isAbsolute(parsed.path) || this.paths.has(parsed.id))
        throw new Error(`Invalid or duplicate workspace: ${parsed.id}`);
      this.paths.set(parsed.id, parsed.path);
    }
  }
  has(id: string): boolean {
    return this.paths.has(id);
  }
  /** Canonical root for a granted id. `grants` is omitted only for trusted embedded callers. */
  async root(id: string, grants?: readonly string[]): Promise<string> {
    const path = this.paths.get(id);
    if (!path || (grants && !grants.includes(id)))
      throw new DriverError(
        "UNKNOWN_WORKSPACE",
        "The workspace is not configured or not granted to this caller.",
      );
    try {
      const root = await realpath(path);
      if ((await stat(root)).isDirectory()) return root;
    } catch {
      /* Reported below without revealing the host path. */
    }
    throw new DriverError(
      "WORKSPACE_UNAVAILABLE",
      "The configured workspace folder is not an existing directory.",
    );
  }
}

/**
 * Canonical form of `candidate` (relative to `root`). Components are resolved in
 * order, as the OS does: a symlink is followed before a later `..` applies, so
 * `link/../x` cannot be normalized back inside. Missing components stay literal.
 */
async function canonical(root: string, candidate: string): Promise<string> {
  let current = isAbsolute(candidate) ? sep : root;
  for (const part of candidate.split(sep)) {
    if (!part || part === ".") continue;
    if (part === "..") {
      current = dirname(current);
      continue;
    }
    const next = resolve(current, part);
    try {
      current = await realpath(next);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      // A dangling symlink would be followed on write; never treat it as literal.
      const link = await lstat(next).catch(() => undefined);
      if (link?.isSymbolicLink()) throw error;
      current = next;
    }
  }
  return current;
}

/** True only when every path resolves inside the canonical root. Errors are outside. */
export async function withinWorkspace(
  root: string,
  paths: readonly string[],
): Promise<boolean> {
  for (const path of paths) {
    if (!path || path.includes("\0")) return false;
    try {
      const target = await canonical(root, path);
      if (target !== root && !target.startsWith(root + sep)) return false;
    } catch {
      return false;
    }
  }
  return true;
}
