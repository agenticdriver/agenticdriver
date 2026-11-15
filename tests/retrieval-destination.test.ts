import assert from "node:assert/strict";
import test from "node:test";
import {
  chmod,
  lstat,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { accessPolicy } from "../src/authorization.js";
import {
  prepareApprovedRetrievalDestination,
  readConfiguredRetrievalDestination,
  retrievalDestinationDigest,
  verifyConfiguredRetrievalDestination,
  type ApprovedRetrievalDestination,
  type RetrievalDestinationConfig,
} from "../src/retrieval-destination.js";
import type { EmbeddingAdapter } from "../src/embeddings.js";

// Configuration-domain identity only. No embedding/provider substitute executes.
async function fixture() {
  const root = await mkdtemp(join(homedir(), ".destination-config-test-"));
  const parent = await lstat(root, { bigint: true });
  let embeddingCalls = 0;
  const embedding: EmbeddingAdapter = {
    info: Object.freeze({
      providerId: "domain-config",
      vendor: "domain-records",
      accountId: "domain-owner",
      authMode: "none",
      model: "domain-descriptor",
      dimensions: 2,
    }),
    async embed() {
      embeddingCalls++;
      throw new Error("Embedding is forbidden in configuration qualification");
    },
  };
  const config: RetrievalDestinationConfig = {
    hostBindingId: "binding-1",
    generation: 1,
    subject: "domain-owner",
    corpus: "library",
    version: "passages-v1",
    socketPath: join(root, "authorize.sock"),
    databasePath: join(root, "vectors.sqlite"),
    maxRetiredSources: 10,
  };
  const policy = accessPolicy({
    subject: config.subject,
    providers: [],
    retrieval: { search: [config.corpus] },
  });
  const approval: ApprovedRetrievalDestination = {
    version: 1,
    hostBindingId: config.hostBindingId,
    generation: config.generation,
    subject: config.subject,
    corpus: config.corpus,
    index: { ...embedding.info, metric: "cosine", version: config.version },
    store: {
      path: config.databasePath,
      parentIdentity: `${parent.dev}:${parent.ino}:${parent.birthtimeNs}`,
      expectedIdentity: null,
      maxRetiredSources: 10,
    },
    socketPath: config.socketPath,
    configSha256: retrievalDestinationDigest(config),
    authPolicySha256: retrievalDestinationDigest(policy),
  };
  const approvalPath = join(root, "approval.json");
  const receiptPath = join(root, "receipt.json");
  const save = () =>
    writeFile(approvalPath, JSON.stringify(approval), { mode: 0o600 });
  await save();
  const options = {
    approvalPath,
    receiptPath,
    config,
    authPolicy: policy,
    embedding,
  };
  return {
    root,
    config,
    approval,
    policy,
    embedding,
    approvalPath,
    receiptPath,
    save,
    options,
    async close() {
      assert.equal(embeddingCalls, 0);
      await rm(root, { recursive: true, force: true });
    },
  };
}
const exists = (path: string) =>
  lstat(path).then(
    () => true,
    () => false,
  );
const unix = { skip: process.platform === "win32" };

test(
  "private approval creates a metadata-only destination, then receipt pins restart identity",
  unix,
  async () => {
    const s = await fixture();
    try {
      const first = await prepareApprovedRetrievalDestination(s.options);
      try {
        assert.equal(first.receipt.status, "configured-descriptor-verified");
        assert.equal(first.receipt.requestAccess, "unverified");
        assert.equal(first.receipt.listening, false);
        const db = new DatabaseSync(s.config.databasePath, { readOnly: true });
        try {
          assert.equal(
            db.prepare("PRAGMA user_version").get()?.user_version,
            2,
          );
          const row = db
            .prepare("SELECT descriptor FROM ad_vector_indexes WHERE corpus=?")
            .get(s.config.corpus);
          assert(row?.descriptor);
        } finally {
          db.close();
        }
        assert.equal(first.authPolicy.retrieval.index.length, 0);
        assert.deepEqual(
          await readConfiguredRetrievalDestination(
            s.approvalPath,
            s.receiptPath,
          ),
          first.receipt,
        );
        assert.equal((await lstat(s.receiptPath)).mode & 0o777, 0o600);
      } finally {
        await first.store.close();
      }
      const nextPath = join(s.root, "receipt-restart.json");
      const next = await prepareApprovedRetrievalDestination({
        ...s.options,
        receiptPath: nextPath,
        previousReceiptPath: s.receiptPath,
      });
      try {
        assert.equal(next.receipt.store.identity, first.receipt.store.identity);
      } finally {
        await next.store.close();
      }
      s.approval.store.expectedIdentity = first.receipt.store.identity;
      await s.save();
      const pinned = await prepareApprovedRetrievalDestination({
        ...s.options,
        receiptPath: join(s.root, "receipt-pinned.json"),
      });
      await pinned.store.close();
    } finally {
      await s.close();
    }
  },
);

test(
  "fresh null identity approval never adopts a preexisting database",
  unix,
  async () => {
    const s = await fixture();
    try {
      await writeFile(s.config.databasePath, "", { mode: 0o600 });
      await assert.rejects(prepareApprovedRetrievalDestination(s.options), {
        code: "EEXIST",
      });
      assert.equal(await exists(s.receiptPath), false);
      assert.equal((await lstat(s.config.databasePath)).size, 0);
    } finally {
      await s.close();
    }
  },
);

test(
  "descriptor, configuration and policy drift refuse before creating storage",
  unix,
  async () => {
    const s = await fixture();
    try {
      await assert.rejects(
        prepareApprovedRetrievalDestination({
          ...s.options,
          embedding: {
            ...s.embedding,
            info: { ...s.embedding.info, model: "other-descriptor" },
          },
        }),
      );
      await assert.rejects(
        prepareApprovedRetrievalDestination({
          ...s.options,
          config: { ...s.config, generation: 2 },
        }),
      );
      await assert.rejects(
        prepareApprovedRetrievalDestination({
          ...s.options,
          authPolicy: {
            ...s.policy,
            retrieval: { ...s.policy.retrieval, index: ["library"] },
          },
        }),
      );
      assert.equal(await exists(s.config.databasePath), false);
      assert.equal(await exists(s.receiptPath), false);
    } finally {
      await s.close();
    }
  },
);

test(
  "changed approval/generation cannot reuse a prior configured receipt",
  unix,
  async () => {
    const s = await fixture();
    try {
      const first = await prepareApprovedRetrievalDestination(s.options);
      await first.store.close();
      assert.throws(() =>
        verifyConfiguredRetrievalDestination(s.approval, {
          ...first.receipt,
          generation: 2,
        }),
      );
      s.approval.generation = s.config.generation = 2;
      s.approval.configSha256 = retrievalDestinationDigest(s.config);
      await s.save();
      await assert.rejects(
        readConfiguredRetrievalDestination(s.approvalPath, s.receiptPath),
      );
      await assert.rejects(
        prepareApprovedRetrievalDestination({
          ...s.options,
          receiptPath: join(s.root, "new-generation.json"),
          previousReceiptPath: s.receiptPath,
        }),
      );
      assert.equal(await exists(join(s.root, "new-generation.json")), false);
    } finally {
      await s.close();
    }
  },
);

test(
  "receipt provenance rejects replaced physical database and incorrect parent identity",
  unix,
  async () => {
    const s = await fixture();
    try {
      const first = await prepareApprovedRetrievalDestination(s.options);
      await first.store.close();
      const originalReceipt = await readFile(s.receiptPath, "utf8");
      const wrongBirth = JSON.parse(originalReceipt);
      const parts = wrongBirth.store.identity.split(":");
      parts[2] = String(BigInt(parts[2]) + 1n);
      wrongBirth.store.identity = parts.join(":");
      await writeFile(s.receiptPath, JSON.stringify(wrongBirth));
      await assert.rejects(
        readConfiguredRetrievalDestination(s.approvalPath, s.receiptPath),
      );
      await writeFile(s.receiptPath, originalReceipt);
      await rename(s.config.databasePath, join(s.root, "original.sqlite"));
      await writeFile(s.config.databasePath, "", { mode: 0o600 });
      await assert.rejects(
        readConfiguredRetrievalDestination(s.approvalPath, s.receiptPath),
      );
      await assert.rejects(
        prepareApprovedRetrievalDestination({
          ...s.options,
          receiptPath: join(s.root, "replaced.json"),
          previousReceiptPath: s.receiptPath,
        }),
      );
      const parentParts = s.approval.store.parentIdentity.split(":");
      parentParts[2] = String(BigInt(parentParts[2]!) + 1n);
      s.approval.store.parentIdentity = parentParts.join(":");
      await s.save();
      await assert.rejects(
        prepareApprovedRetrievalDestination({
          ...s.options,
          receiptPath: join(s.root, "wrong-parent.json"),
        }),
      );
    } finally {
      await s.close();
    }
  },
);

test(
  "private provenance rejects linked or readable approvals and preserves existing receipts",
  unix,
  async () => {
    const s = await fixture();
    try {
      await chmod(s.approvalPath, 0o644);
      await assert.rejects(prepareApprovedRetrievalDestination(s.options));
      await chmod(s.approvalPath, 0o600);
      const linked = join(s.root, "linked.json");
      await symlink(s.approvalPath, linked);
      await assert.rejects(
        prepareApprovedRetrievalDestination({
          ...s.options,
          approvalPath: linked,
        }),
      );
      assert.equal(await exists(s.config.databasePath), false);
      await writeFile(s.receiptPath, "existing receipt must survive", {
        mode: 0o600,
      });
      await assert.rejects(prepareApprovedRetrievalDestination(s.options));
      assert.equal(
        await readFile(s.receiptPath, "utf8"),
        "existing receipt must survive",
      );
      assert.equal(await exists(s.config.databasePath), false);
    } finally {
      await s.close();
    }
  },
);

test("writable parent refuses metadata initialization", unix, async () => {
  const s = await fixture();
  try {
    await chmod(s.root, 0o770);
    await assert.rejects(prepareApprovedRetrievalDestination(s.options));
    assert.equal(await exists(s.config.databasePath), false);
    assert.equal(await exists(s.receiptPath), false);
  } finally {
    await chmod(s.root, 0o700);
    await s.close();
  }
});
