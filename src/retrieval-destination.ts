import { constants } from "node:fs";
import { open, lstat } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
import { accessPolicy, type AccessPolicy } from "./authorization.js";
import { RetrievalIdSchema, VectorIndexSchema } from "./retrieval-types.js";
import { SqliteVectorStore } from "./sqlite-vector-store.js";
import { RetrievalService } from "./retrieval.js";
import { unixRetrievalAuthorizer } from "./retrieval-bridge.js";
import type { EmbeddingAdapter } from "./embeddings.js";

const pathSchema = z.string().refine((p) => isAbsolute(p) && resolve(p) === p);
const identity = z.string().regex(/^\d+:\d+:[1-9]\d*$/);
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const subject = z
  .string()
  .min(1)
  .refine((s) => Buffer.byteLength(s) <= 256);
const storeSchema = z
  .object({
    path: pathSchema,
    parentIdentity: identity,
    expectedIdentity: identity.nullable(),
    maxRetiredSources: z.number().int().min(1).max(1_000_000),
  })
  .strict();
export const ApprovedRetrievalDestinationSchema = z
  .object({
    version: z.literal(1),
    hostBindingId: RetrievalIdSchema,
    generation: z.number().int().positive().safe(),
    subject,
    corpus: RetrievalIdSchema,
    index: VectorIndexSchema,
    store: storeSchema,
    socketPath: pathSchema,
    configSha256: sha,
    authPolicySha256: sha,
  })
  .strict();
export type ApprovedRetrievalDestination = z.infer<
  typeof ApprovedRetrievalDestinationSchema
>;
export const ConfiguredRetrievalDestinationSchema =
  ApprovedRetrievalDestinationSchema.omit({ store: true })
    .extend({
      status: z.literal("configured-descriptor-verified"),
      approvalSha256: sha,
      store: storeSchema.omit({ expectedIdentity: true }).extend({ identity }),
      issuedAt: z.iso.datetime(),
      requestAccess: z.literal("unverified"),
      listening: z.literal(false),
    })
    .strict();
export type ConfiguredRetrievalDestination = z.infer<
  typeof ConfiguredRetrievalDestinationSchema
>;
export const RetrievalDestinationConfigSchema = z
  .object({
    hostBindingId: RetrievalIdSchema,
    generation: z.number().int().positive().safe(),
    subject,
    corpus: RetrievalIdSchema,
    version: RetrievalIdSchema,
    socketPath: pathSchema,
    databasePath: pathSchema,
    maxRetiredSources: z.number().int().min(1).max(1_000_000),
  })
  .strict();
export type RetrievalDestinationConfig = z.infer<
  typeof RetrievalDestinationConfigSchema
>;

/** Canonical JSON object keys are sorted recursively; array order remains significant. */
export function retrievalDestinationDigest(value: unknown): string {
  const canonical = (v: any): any =>
    Array.isArray(v)
      ? v.map(canonical)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, canonical(v[k])]),
          )
        : v;
  return createHash("sha256")
    .update(JSON.stringify(canonical(value)))
    .digest("hex");
}
const fail = (): never => {
  throw new Error(
    "Retrieval destination does not match its private approval or physical store",
  );
};
const tuple = (s: { dev: bigint; ino: bigint; birthtimeNs: bigint }) => {
  if (s.birthtimeNs <= 0n) fail();
  return `${s.dev}:${s.ino}:${s.birthtimeNs}`;
};
async function trustedParent(path: string) {
  pathSchema.parse(path);
  if (!process.getuid) fail();
  let parent = dirname(path);
  const immediate = await lstat(parent, { bigint: true });
  if (
    immediate.uid !== BigInt(process.getuid!()) ||
    (immediate.mode & 0o777n) !== 0o700n
  )
    fail();
  while (true) {
    const s = await lstat(parent, { bigint: true });
    if (
      !s.isDirectory() ||
      s.isSymbolicLink() ||
      (s.uid !== 0n && s.uid !== BigInt(process.getuid!())) ||
      s.mode & 0o022n
    )
      fail();
    const next = dirname(parent);
    if (next === parent) break;
    parent = next;
  }
  return tuple(immediate);
}
async function privateJson(path: string): Promise<unknown> {
  await trustedParent(path);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const s = await file.stat({ bigint: true });
    if (
      !s.isFile() ||
      s.nlink !== 1n ||
      s.uid !== BigInt(process.getuid!()) ||
      (s.mode & 0o777n) !== 0o600n ||
      s.size > 262144n
    )
      fail();
    return JSON.parse(await file.readFile("utf8"));
  } finally {
    await file.close();
  }
}
async function databaseIdentity(path: string) {
  const s = await lstat(path, { bigint: true });
  if (
    !s.isFile() ||
    s.isSymbolicLink() ||
    s.nlink !== 1n ||
    s.uid !== BigInt(process.getuid!()) ||
    (s.mode & 0o777n) !== 0o600n
  )
    fail();
  return tuple(s);
}
/** Semantic comparison only; callers must establish private-file provenance separately. */
export function verifyConfiguredRetrievalDestination(
  approval: unknown,
  receipt: unknown,
): ConfiguredRetrievalDestination {
  const a = ApprovedRetrievalDestinationSchema.parse(approval),
    r = ConfiguredRetrievalDestinationSchema.parse(receipt);
  const expected = {
    ...a,
    approvalSha256: retrievalDestinationDigest(a),
    status: "configured-descriptor-verified",
    store: {
      path: a.store.path,
      parentIdentity: a.store.parentIdentity,
      identity: r.store.identity,
      maxRetiredSources: a.store.maxRetiredSources,
    },
    issuedAt: r.issuedAt,
    requestAccess: "unverified",
    listening: false,
  };
  if (
    retrievalDestinationDigest(expected) !== retrievalDestinationDigest(r) ||
    (a.store.expectedIdentity !== null &&
      a.store.expectedIdentity !== r.store.identity)
  )
    fail();
  return r;
}
/** Verify provenance, approval and current physical store; this does not probe access or initialize metadata. */
export async function readConfiguredRetrievalDestination(
  approvalPath: string,
  receiptPath: string,
) {
  const a = ApprovedRetrievalDestinationSchema.parse(
    await privateJson(approvalPath),
  );
  const r = verifyConfiguredRetrievalDestination(
    a,
    await privateJson(receiptPath),
  );
  if (
    (await trustedParent(r.store.path)) !== r.store.parentIdentity ||
    (await databaseIdentity(r.store.path)) !== r.store.identity
  )
    fail();
  return r;
}

/** Pre-listen composition. Opens/initializes metadata only in the explicitly approved store. Never embeds. */
export async function prepareApprovedRetrievalDestination(options: {
  approvalPath: string;
  receiptPath: string;
  previousReceiptPath?: string;
  config: RetrievalDestinationConfig;
  authPolicy: AccessPolicy;
  embedding: EmbeddingAdapter;
}) {
  const a = ApprovedRetrievalDestinationSchema.parse(
    await privateJson(options.approvalPath),
  );
  const config = RetrievalDestinationConfigSchema.parse(options.config),
    policy = accessPolicy(options.authPolicy);
  const actual = VectorIndexSchema.parse({
    ...options.embedding.info,
    metric: "cosine",
    version: config.version,
  });
  if (
    a.hostBindingId !== config.hostBindingId ||
    a.generation !== config.generation ||
    a.subject !== config.subject ||
    policy.subject !== a.subject ||
    a.corpus !== config.corpus ||
    a.socketPath !== config.socketPath ||
    a.store.path !== config.databasePath ||
    a.store.maxRetiredSources !== config.maxRetiredSources ||
    retrievalDestinationDigest(a.index) !==
      retrievalDestinationDigest(actual) ||
    a.configSha256 !== retrievalDestinationDigest(config) ||
    a.authPolicySha256 !== retrievalDestinationDigest(policy)
  )
    fail();
  const parent = await trustedParent(a.store.path);
  if (parent !== a.store.parentIdentity) fail();
  await trustedParent(options.receiptPath);
  await lstat(options.receiptPath).then(
    () => fail(),
    (e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") throw e;
    },
  );
  let expected = a.store.expectedIdentity;
  if (options.previousReceiptPath) {
    const previous = await readConfiguredRetrievalDestination(
      options.approvalPath,
      options.previousReceiptPath,
    );
    if (expected !== null && expected !== previous.store.identity) fail();
    expected = previous.store.identity;
  }
  if (expected === null) {
    // Reserve the inode exclusively: a racing opener must not cause silent adoption.
    const reserved = await open(
      a.store.path,
      constants.O_CREAT | constants.O_EXCL | constants.O_RDWR,
      0o600,
    );
    try {
      expected = tuple(await reserved.stat({ bigint: true }));
    } finally {
      await reserved.close();
    }
  } else if ((await databaseIdentity(a.store.path)) !== expected) fail();
  const store = await SqliteVectorStore.open(a.store.path, {
    retirement: { maxSources: a.store.maxRetiredSources },
  });
  try {
    if (
      (await trustedParent(a.store.path)) !== parent ||
      (await databaseIdentity(a.store.path)) !== expected
    )
      fail();
    // Constructor freezes descriptor and rejects malformed corpus configuration.
    const authorize = unixRetrievalAuthorizer({
      socketPath: a.socketPath,
      hostBindingId: a.hostBindingId,
    });
    const retrieval = new RetrievalService([
      {
        id: a.corpus,
        version: a.index.version,
        embedding: options.embedding,
        store,
        authorize: (request, ctx) =>
          ctx.subject === a.subject ? authorize(request, ctx) : null,
      },
    ]);
    await store.ensureIndex(a.corpus, actual, {
      runId: "destination-initialization",
      subject: a.subject,
      signal: new AbortController().signal,
      reportProgress() {},
    });
    if (
      (await trustedParent(a.store.path)) !== parent ||
      (await databaseIdentity(a.store.path)) !== expected
    )
      fail();
    if (
      retrievalDestinationDigest(
        VectorIndexSchema.parse({
          ...options.embedding.info,
          metric: "cosine",
          version: config.version,
        }),
      ) !== retrievalDestinationDigest(actual)
    )
      fail();
    const receipt = ConfiguredRetrievalDestinationSchema.parse({
      ...a,
      status: "configured-descriptor-verified",
      approvalSha256: retrievalDestinationDigest(a),
      store: {
        path: a.store.path,
        parentIdentity: parent,
        identity: expected,
        maxRetiredSources: a.store.maxRetiredSources,
      },
      issuedAt: new Date().toISOString(),
      requestAccess: "unverified",
      listening: false,
    });
    // Exclusive publication. Incomplete JSON cannot validate; an error after a
    // complete write does not prove that no valid receipt was published.
    const output = await open(
      options.receiptPath,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
      0o600,
    );
    try {
      await output.writeFile(JSON.stringify(receipt, null, 2) + "\n");
      await output.sync();
    } finally {
      await output.close();
    }
    return { retrieval, store, receipt, config, authPolicy: policy };
  } catch (error) {
    await store.close();
    throw error;
  }
}
