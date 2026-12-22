import { z } from "zod";

export const ProviderRuntimeKindSchema = z.enum([
  "codex",
  "claude-code",
  "antigravity",
]);
export type ProviderRuntimeKind = z.infer<typeof ProviderRuntimeKindSchema>;

const kind = ProviderRuntimeKindSchema;
/** Callers cannot supply a download URL, version, executable or installation path. */
export const ProviderRuntimeRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status"), kind }).strict(),
  z.object({ action: z.literal("check"), kind }).strict(),
  z.object({ action: z.literal("install"), kind }).strict(),
  z.object({ action: z.literal("update"), kind }).strict(),
  z.object({ action: z.literal("rollback"), kind }).strict(),
  z
    .object({
      action: z.literal("configure"),
      kind,
      automaticUpdates: z.boolean(),
    })
    .strict(),
  z.object({ action: z.literal("cancel"), kind, id: z.uuid() }).strict(),
]);
export type ProviderRuntimeRequest = z.infer<
  typeof ProviderRuntimeRequestSchema
>;

const version = z.string().regex(/^\d{1,9}\.\d{1,9}\.\d{1,9}$/);
const error = z.object({
  code: z.string().min(1).max(80),
  message: z.string().min(1).max(512),
});
export const ProviderRuntimeAttemptSchema = z.object({
  id: z.uuid(),
  phase: z.enum([
    "downloading",
    "verifying",
    "checking",
    "installed",
    "failed",
    "cancelled",
  ]),
  /** Absent until the vendor's channel has named the release. */
  version: version.optional(),
  downloadBytes: z.number().int().nonnegative(),
  totalBytes: z.number().int().positive().optional(),
  canCancel: z.boolean(),
  updatedAt: z.iso.datetime(),
  error: error.optional(),
});
export type ProviderRuntimeAttempt = z.infer<
  typeof ProviderRuntimeAttemptSchema
>;
export const ProviderRuntimeInfoSchema = z.object({
  kind,
  platform: z.literal("linux-x64"),
  /** Present only after integrity checks. The path belongs to the execution host. */
  active: z.object({ version, binary: z.string().min(1).max(4096) }).optional(),
  /** The version `rollback` returns to. */
  previous: version.optional(),
  /** The vendor's latest release, and when this host first saw it. */
  latest: z.object({ version, since: z.iso.datetime() }).optional(),
  checkedAt: z.iso.datetime().optional(),
  automaticUpdates: z.boolean(),
  attempt: ProviderRuntimeAttemptSchema.optional(),
  /** A problem with the store itself, not with an attempt. */
  error: error.optional(),
});
export type ProviderRuntimeInfo = z.infer<typeof ProviderRuntimeInfoSchema>;
export const ProviderRuntimeSnapshotSchema = z.object({
  version: z.literal(2),
  runtimes: z.array(ProviderRuntimeInfoSchema).length(1),
});
export type ProviderRuntimeSnapshot = z.infer<
  typeof ProviderRuntimeSnapshotSchema
>;
export { matchesRuntimeResponse } from "./runtime-validation.js";
export interface ProviderRuntimes {
  request(input: unknown, caller: string): Promise<ProviderRuntimeSnapshot>;
  close(): Promise<void>;
}
