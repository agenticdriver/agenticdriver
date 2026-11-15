# LitAgent semantic host preparation

Status: preparation only. No corpus, model activation, grants or replacement host
is deployed. The app owns canonical chunks, disclosure decisions, immutable
manifest mapping, tombstones and search-hit revalidation.

## Binding to approve

Proposed deployment labels (not existing authenticated identities):

```json
{
  "hostBindingId": "APP_MINTED_IMMUTABLE_DESTINATION_ID_PENDING",
  "generation": 1,
  "subject": "litagent-local",
  "corpus": "litagent-knowledge-g1",
  "version": "litagent-passages-v1",
  "namespace": "APP_GENERATED_OPAQUE_NAMESPACE_PENDING",
  "maxRetiredSources": 100000,
  "embedding": null,
  "indexDescriptor": null,
  "activation": "unapproved"
}
```

The destination generation above is independent of per-project binding generation.
The app must mint a new unpredictable, immutable hostBindingId per approved
destination, following the [approved composition contract](approved-retrieval-destination.md).
The namespace and physical-root identity must come from the application's durable
binding. Saved connection IDs and usage host IDs are not authenticated binding
identities. The proposed corpus/version are fixed deployment inputs; a descriptor
or artifact-root change requires a new app binding generation.

The [approved composition helper](approved-retrieval-destination.md) requires an
explicitly approved real `EmbeddingAdapter`; it selects no model or credentials.
It creates retirement-enabled format-2 SQLite storage and the SDK RetrievalService.
Use a new private state file, never migrate a live format-1 file implicitly.
Compose with existing configuredDriver/configuredServer owners only after
activation approval, preserving providers, subjects, credentials and metering.
Separately approve search/index/delete/retire token corpus lists; omission denies.
Do not broaden every subject or replace the running host during preparation.

## Authorization IPC

The [SDK bridge](../../src/retrieval-bridge.ts) calls the app's explicitly started
Unix HTTP server. Parent directory must be owned by the current principal and
0700; socket must be owned by that principal and 0600. All ancestor components
must be directories, not links, owned by root/current principal and not writable
by group/others. Use the native private state directory; a socket beneath a
world-writable temporary ancestor is rejected. Same-user hostile processes are
outside this trust boundary. There is no remote transport fallback.

POST `/v1/retrieval/authorize` has strict version 1, hostBindingId, subject, corpus,
operation (`index`, `search`, `delete`, `retire`) and mandatory unique sourceIds.
Host binding/corpus/source/namespace/revision labels use SDK RetrievalIdSchema.
Subject is the exact authenticated SDK subject, nonempty and at most 256 UTF-8
bytes; do not normalize it. Source selection is bounded to 1000 IDs. The response
is literal null or strict `{namespace,sources}` with exactly the selected keys;
all values are exact revisions. Response size is bounded to 256 KiB. No cached
decisions, redirects or cookies. IPC timeout denies; caller abort closes the
request and propagates cancellation. Validate binding/subject/corpus against
trusted app state on every request. The SDK callback cannot validate chunk payload
identity: the app bridge must build index requests from its canonical manifest.

Cleanup retains old namespace/revision authority separately from read/index
revocation. The [retirement contract](../source-retirement.md) owns lost-response
reconciliation and the permanent late-writer fence. `location.documentId` equals
the immutable remote source ID; metadata/title/locations/ingestion participate in
manifest identity. New payloads receive new source IDs.

## Readiness evidence and remaining acceptance

Read-only authenticated inspection on 2026-11-15 confirmed the saved port-7433
host advertises no scoped-retrieval/indexing/retirement. Its static subjects have
no retrieval grants. Published npm RC.3 also lacks retirement; RC.2 and that
registry RC.3 must not be used for this deployment. Use the checksum-pinned built
archive supplied alongside the handoff, containing the fence and bridge code.

The historical optional runtime is transformers 4.3.0. The cached candidate is
Xenova/all-MiniLM-L6-v2 revision751bff37182d3f1213fa05d7196b954e230abad9,
q8/mean, 384 dimensions, maxTokens256, allowDownload:false, vendor huggingface,
authMode none. Inventory recheck found 22972370-byte weights with SHA256
`afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1`.
This is not a model selection. If approved, use explicit provider/account labels
`litagent-local-embeddings-g1` / `litagent-local-cpu-g1`, full model identity
`Xenova/all-MiniLM-L6-v2:751bff37182d3f1213fa05d7196b954e230abad9:q8:mean`,
cosine metric and the corpus version above. Until then descriptor remains pending.

The app must implement/start its bridge, persist the trusted binding and namespace,
wire canonical source/tombstone authority and approvals, and adopt the exact SDK
archive. SDK tests establish real Unix IPC and SQLite/protocol behavior, not
semantic quality. After the user selects a model and authorizes disposable public
text embedding, perform genuine paraphrase-retrieval acceptance plus actual
protocol/grant checks before claiming deployment. Private-library indexing,
downloads and paid calls remain outside the current scope.

The [disposable public-text acceptance](../validation/litagent-public-embedding-2026-11-15.md) passed after the user selected the cached local candidate for that test only. This does not activate the proposed production binding or authorize private indexing.
