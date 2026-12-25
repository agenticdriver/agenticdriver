import { z } from "zod";

const sourceId = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/);
const position = z.number().int().min(1).max(1_000_000);
export const ContextMediaTypeSchema = z.enum([
  "text/plain",
  "text/markdown",
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/pdf",
]);
export type ContextMediaType = z.infer<typeof ContextMediaTypeSchema>;
export const ContextSourceSchema = z
  .object({
    id: sourceId,
    revision: sourceId,
    title: z.string().max(256).optional(),
    /** Display metadata only. The SDK never fetches this URI. */
    uri: z
      .string()
      .max(2048)
      .regex(/^(https|app):\/\/[^\s]+$/)
      .optional(),
    location: z
      .object({
        documentId: sourceId.optional(),
        page: position.optional(),
        pageEnd: position.optional(),
        startLine: position.optional(),
        endLine: position.optional(),
        section: z.string().max(256).optional(),
        threadId: sourceId.optional(),
        messageId: sourceId.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type ContextSource = z.infer<typeof ContextSourceSchema>;

/** Resolver payloads have a larger bound than inline wire payloads; decoded budgets are checked separately. */
export const ContextAttachmentSchema = z.discriminatedUnion("type", [
  z
    .object({
      type: z.literal("text"),
      source: ContextSourceSchema,
      mediaType: z.enum(["text/plain", "text/markdown"]),
      text: z.string().min(1).max(1_000_000),
    })
    .strict(),
  z
    .object({
      type: z.literal("image"),
      source: ContextSourceSchema,
      mediaType: z.enum(["image/png", "image/jpeg", "image/webp"]),
      data: z.string().min(1).max(44_739_244),
    })
    .strict(),
  z
    .object({
      type: z.literal("pdf"),
      source: ContextSourceSchema,
      mediaType: z.literal("application/pdf"),
      data: z.string().min(1).max(44_739_244),
    })
    .strict(),
]);
export type ContextAttachment = z.infer<typeof ContextAttachmentSchema>;
export const ContextReferenceSchema = z
  .object({
    type: z.literal("reference"),
    id: sourceId,
    revision: sourceId,
    mediaType: ContextMediaTypeSchema,
  })
  .strict();
export type ContextReference = z.infer<typeof ContextReferenceSchema>;
export const ContextInputSchema = z.union([
  ContextAttachmentSchema,
  ContextReferenceSchema,
]);
export type ContextInput = z.infer<typeof ContextInputSchema>;
export const ContextManifestSchema = ContextSourceSchema.extend({
  mediaType: ContextMediaTypeSchema,
  bytes: z.number().int().positive().max(33_554_432),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  origin: z.enum(["inline", "reference", "retrieval"]),
  expiresAt: z.iso.datetime({ offset: true }).optional(),
}).strict();
export type ContextManifest = z.infer<typeof ContextManifestSchema>;

export const ArtifactRequestSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[^/\\\u0000-\u001f]+$/),
    mediaType: z.enum(["text/plain", "text/markdown", "application/json"]),
  })
  .strict();
export type ArtifactRequest = z.infer<typeof ArtifactRequestSchema>;
/**
 * Limits for the files a sandboxed run returns. The content budget is measured as sent
 * and keeps the final event inside the 2 MB frame every client accepts.
 */
export const MAX_RETURNED_FILES = 32;
export const MAX_RETURNED_CONTENT = 1_400_000;
/** A relative path with "/" separators: no empty, "." or ".." part, backslash or control character. */
export const RETURNED_NAME =
  /^(?!.{513})(?!\.{1,2}(?:\/|$))[^/\\\u0000-\u001f]+(?:\/(?!\.{1,2}(?:\/|$))[^/\\\u0000-\u001f]+)*$/;
export const DraftArtifactSchema = z
  .object({
    id: z.uuid(),
    /** Display metadata. A file from a sandboxed run is named by its path in the run's folder. */
    name: z.string().min(1).max(512).regex(RETURNED_NAME),
    mediaType: z
      .string()
      .max(127)
      .regex(/^[a-z]+\/[a-z0-9.+-]+$/),
    status: z.literal("draft"),
    content: z.string().max(MAX_RETURNED_CONTENT),
    /** Set when `content` is not the text itself. */
    encoding: z.literal("base64").optional(),
    /** Of the decoded bytes. */
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    /** IDs of supplied context, not an assertion that every generated claim is supported. */
    sourceIds: z.array(sourceId).max(16),
  })
  .strict();
export type DraftArtifact = z.infer<typeof DraftArtifactSchema>;
/** Files a sandboxed run made that did not fit the limits. `names` may be shorter than `count`. */
export const OmittedArtifactsSchema = z
  .object({
    count: z.number().int().positive(),
    names: z.array(z.string().min(1).max(512).regex(RETURNED_NAME)).max(20),
  })
  .strict();
export type OmittedArtifacts = z.infer<typeof OmittedArtifactsSchema>;
export const MAX_REMOVED_NAMES = 200;
/** Files a sandboxed run deleted from its folder. `names` may be shorter than `count`. */
export const RemovedFilesSchema = OmittedArtifactsSchema.extend({
  names: z
    .array(z.string().min(1).max(512).regex(RETURNED_NAME))
    .max(MAX_REMOVED_NAMES),
}).strict();
export type RemovedFiles = z.infer<typeof RemovedFilesSchema>;

/** Validate relationships which JSON shape schemas alone cannot express. */
export function validContextResult(value: {
  sources?: ContextManifest[];
  artifacts?: DraftArtifact[];
}): boolean {
  const ids = new Set((value.sources ?? []).map((source) => source.id));
  if (ids.size !== (value.sources?.length ?? 0)) return false;
  for (const source of value.sources ?? []) {
    const location = source.location;
    if (
      (location?.pageEnd !== undefined &&
        (location.page === undefined || location.pageEnd < location.page)) ||
      (location?.endLine !== undefined &&
        (location.startLine === undefined ||
          location.endLine < location.startLine))
    )
      return false;
    if (source.uri)
      try {
        const uri = new URL(source.uri);
        if (uri.username || uri.password) return false;
      } catch {
        return false;
      }
  }
  return (value.artifacts ?? []).every(
    (artifact) =>
      new Set(artifact.sourceIds).size === artifact.sourceIds.length &&
      artifact.sourceIds.every((id) => ids.has(id)),
  );
}
