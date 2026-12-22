import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { PermissionDecision } from "../approval-types.js";
import type { Json, ToolCall } from "../types.js";
import { withinWorkspace } from "../workspace.js";

/**
 * The approval requests Codex 0.157.0 and 0.179.0 send on the v2 `turn/start` path
 * (tags `rust-v0.157.0`, `codex-rs/app-server/src/bespoke_event_handling.rs`). Every
 * other server request, including the legacy `execCommandApproval` and
 * `applyPatchApproval`, is refused by the adapter.
 */
export const codexApprovalMethods = [
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "item/permissions/requestApproval",
] as const;
export type CodexApprovalMethod = (typeof codexApprovalMethods)[number];
export function isCodexApprovalMethod(
  method: string,
): method is CodexApprovalMethod {
  return (codexApprovalMethods as readonly string[]).includes(method);
}

/** Paths Codex reported for a file-change item before asking to apply it. */
export type FileChanges = ReadonlyMap<
  string,
  readonly { path: string; kind: string; movePath?: string }[]
>;

export interface MappedPermission {
  /** Absent when the workspace owner declines without relaying. */
  call?: ToolCall;
  reply(decision: PermissionDecision): Record<string, unknown>;
}

const text = z.string().min(1).max(32_768);
const optionalText = text.nullish();
const pathList = z.array(text).max(256).nullish();
const fileSystem = z
  .object({
    read: pathList,
    write: pathList,
    entries: z
      .array(z.object({ path: z.unknown(), access: z.unknown() }))
      .max(256)
      .nullish(),
  })
  .passthrough()
  .nullish();
const network = z.object({ enabled: z.boolean().nullish() }).nullish();
const commandSchema = z.object({
  itemId: text,
  approvalId: optionalText,
  kind: z.string().optional(),
  command: optionalText,
  cwd: optionalText,
  reason: optionalText,
  networkApprovalContext: z
    .object({ host: text, protocol: z.string() })
    .nullish(),
  additionalPermissions: z
    .object({ network, fileSystem })
    .passthrough()
    .nullish(),
});
const fileChangeSchema = z.object({
  itemId: text,
  reason: optionalText,
  grantRoot: optionalText,
});
const permissionsSchema = z.object({
  itemId: text,
  cwd: text,
  reason: optionalText,
  permissions: z.object({ network, fileSystem }).strict(),
});

/** A host path from a Codex path string; an unsupported URI is unusable (outside). */
function hostPath(value: string): string | undefined {
  if (value.startsWith("file://")) {
    try {
      return fileURLToPath(value);
    } catch {
      return undefined;
    }
  }
  return /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value) ? undefined : value;
}

/** Every path a requested file-system profile names, or undefined when one cannot be checked. */
function profilePaths(
  profile: z.infer<typeof fileSystem>,
): { read: string[]; write: string[] } | undefined {
  const read = [...(profile?.read ?? [])];
  const write = [...(profile?.write ?? [])];
  for (const entry of profile?.entries ?? []) {
    const path = z
      .object({ type: z.literal("path"), path: text })
      .safeParse(entry.path);
    // Globs and special locations cannot be contained by path comparison.
    if (!path.success) return undefined;
    (entry.access === "read" ? read : write).push(path.data.path);
  }
  return { read, write };
}

/** Without a root (an on-device run) no location is outside, but each must be a host path. */
async function inside(root: string | undefined, paths: readonly string[]) {
  const resolved = paths.map(hostPath);
  return (
    resolved.every((path): path is string => path !== undefined) &&
    (root === undefined || withinWorkspace(root, resolved))
  );
}

/** Declined without relaying: the reply can only ever decline. */
const decline = (reply: MappedPermission["reply"]): MappedPermission => ({
  reply: () => reply("deny"),
});
const arguments_ = (values: Record<string, Json | undefined>) =>
  Object.fromEntries(
    Object.entries(values).filter(
      (entry): entry is [string, Json] => entry[1] !== undefined,
    ),
  );

/**
 * Maps one Codex approval request to a reserved-name approval, or declines it when
 * it names a location outside the canonical workspace root, if there is one. Never relays a request
 * whose paths cannot be checked.
 */
export async function codexPermission(
  method: CodexApprovalMethod,
  params: unknown,
  root: string | undefined,
  fileChanges: FileChanges,
): Promise<MappedPermission> {
  if (method === "item/commandExecution/requestApproval") {
    const reply = (decision: PermissionDecision) => ({
      decision: decision === "approve" ? "accept" : "decline",
    });
    const parsed = commandSchema.safeParse(params);
    if (!parsed.success) return decline(reply);
    const value = parsed.data;
    const extra = profilePaths(value.additionalPermissions?.fileSystem);
    if (
      (!value.command && !value.networkApprovalContext) ||
      !extra ||
      !(await inside(root, [
        ...(value.cwd ? [value.cwd] : []),
        ...extra.read,
        ...extra.write,
      ]))
    )
      return decline(reply);
    return {
      reply,
      call: {
        id: value.approvalId ?? value.itemId,
        name: "native_command",
        arguments: arguments_({
          command: value.command ?? undefined,
          cwd: value.cwd ?? undefined,
          kind: value.kind && value.kind !== "command" ? value.kind : undefined,
          reason: value.reason ?? undefined,
          networkHost: value.networkApprovalContext?.host,
          network:
            value.additionalPermissions?.network?.enabled === true
              ? true
              : undefined,
          readPaths: extra.read.length ? extra.read : undefined,
          writePaths: extra.write.length ? extra.write : undefined,
        }),
      },
    };
  }
  if (method === "item/fileChange/requestApproval") {
    const reply = (decision: PermissionDecision) => ({
      decision: decision === "approve" ? "accept" : "decline",
    });
    const parsed = fileChangeSchema.safeParse(params);
    if (!parsed.success) return decline(reply);
    const value = parsed.data;
    const changes = fileChanges.get(value.itemId);
    if (
      !changes?.length ||
      !(await inside(root, [
        ...changes.flatMap((change) =>
          change.movePath ? [change.path, change.movePath] : [change.path],
        ),
        ...(value.grantRoot ? [value.grantRoot] : []),
      ]))
    )
      return decline(reply);
    return {
      reply,
      call: {
        id: value.itemId,
        name: "native_file_change",
        arguments: arguments_({
          changes: changes.map((change) =>
            arguments_({
              path: change.path,
              kind: change.kind,
              movePath: change.movePath,
            }),
          ),
          reason: value.reason ?? undefined,
          grantRoot: value.grantRoot ?? undefined,
        }),
      },
    };
  }
  const parsed = permissionsSchema.safeParse(params);
  // Granting nothing is the permission request's decline.
  const denied = { permissions: {}, scope: "turn" };
  if (!parsed.success) return decline(() => denied);
  const value = parsed.data;
  const paths = profilePaths(value.permissions.fileSystem);
  if (
    !paths ||
    !(await inside(root, [value.cwd, ...paths.read, ...paths.write]))
  )
    return decline(() => denied);
  return {
    reply: (decision) =>
      decision === "approve"
        ? { permissions: value.permissions, scope: "turn" }
        : denied,
    call: {
      id: value.itemId,
      name: "native_permission",
      arguments: arguments_({
        cwd: value.cwd,
        reason: value.reason ?? undefined,
        network: value.permissions.network?.enabled === true ? true : undefined,
        readPaths: paths.read.length ? paths.read : undefined,
        writePaths: paths.write.length ? paths.write : undefined,
      }),
    },
  };
}

const changeSchema = z.object({
  path: text,
  kind: z
    .object({
      type: z.string(),
      move_path: optionalText,
      movePath: optionalText,
    })
    .passthrough(),
});
/** Paths from a `fileChange` item; undefined when Codex sent a shape that cannot be checked. */
export function fileChangePaths(item: Record<string, unknown>) {
  const parsed = z.array(changeSchema).max(1000).safeParse(item.changes);
  if (!parsed.success) return undefined;
  return parsed.data.map((change) => {
    const movePath = change.kind.move_path ?? change.kind.movePath ?? undefined;
    return {
      path: change.path,
      kind: change.kind.type,
      ...(movePath ? { movePath } : {}),
    };
  });
}
