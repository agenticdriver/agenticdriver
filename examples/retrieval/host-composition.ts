import {
  RetrievalService,
  SqliteVectorStore,
  unixRetrievalAuthorizer,
  type EmbeddingAdapter,
} from "@agenticdriver/sdk/retrieval";

/** Preparation only: caller must supply the explicitly approved real adapter. */
export async function prepareSemanticCorpus(
  binding: {
    corpus: string;
    version: string;
    hostBindingId: string;
    socketPath: string;
    freshDatabasePath: string;
    maxRetiredSources: number;
  },
  embedding: EmbeddingAdapter,
) {
  const store = await SqliteVectorStore.open(binding.freshDatabasePath, {
    retirement: { maxSources: binding.maxRetiredSources },
  });
  try {
    const retrieval = new RetrievalService([
      {
        id: binding.corpus,
        version: binding.version,
        embedding,
        store,
        authorize: unixRetrievalAuthorizer(binding),
      },
    ]);
    return { retrieval, store };
  } catch (error) {
    await store.close();
    throw error;
  }
}
// Compose into configuredDriver(existingConfig, configPath, {retrieval}) only after deployment
// approval. Preserve existing providers, subjects, metering and token permissions.
// Separately approve each token's retrieval.search/index/delete/retire corpus list.
