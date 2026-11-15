# Disposable public-text embedding acceptance — 2026-11-15

The user authorized the cached MiniLM model locally with downloads disabled for a
small public-text embedding/search test only. This evidence does not authorize
private-library indexing or replacement of LitAgent's regular host.

The installed checksum-pinned SDK archive from source
`4572db8b1fdd4beacc73d1df4adac118191b57ed` ran the real LocalEmbeddingAdapter with
transformers 4.3.0, provider `litagent-local-embeddings-g1`, account
`litagent-local-cpu-g1`, vendor `huggingface`, authentication `none`. Model identity:
`Xenova/all-MiniLM-L6-v2:751bff37182d3f1213fa05d7196b954e230abad9:q8:mean`.
The descriptor used 384 dimensions, cosine metric and `public-passages-v1`.
`maxTokens` was 256 and `allowDownload` false. The existing runtime was linked into
the disposable consumer; no runtime or model installation/download occurred.
Weights were rechecked against SHA256
`afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1`.

An actual SDK loopback HTTP host with no generation providers indexed two authored
public example paragraphs through the installed TypeScript client. They discussed
sleep strengthening learned memories, and photovoltaic panels producing electricity.
The paraphrase query was:

> How does getting a good night of rest help us retain what we studied?

Sleep ranked first at **0.6983199740484246**, solar second at
**0.08298605854289526**. After closing/restarting the host and reopening the same
fresh format-2 SQLite store, the sleep passage still ranked first. This is a
small English relevance check, not corpus-wide or multilingual quality evidence.

Four actual embedding calls completed: two document indexes and two searches.
The adapter reported tokenizer usage through four SDK usage-v2 records, attributed
to the disposable host. No API credential, paid provider, generation request,
model fallback or existing application metering configuration was used.

The first retirement acknowledgment was deliberately discarded; repeating the
exact tuple returned `retired:true, deleted:false`. With two permanent markers
installed, a third new retirement failed `RETIREMENT_FULL`. This confirms explicit
receipt reconciliation and capacity refusal alongside real embeddings. Independent
late-writer/revision/grant tests remain documented in the
[source-retirement qualification](source-retirement-2026-11-06.md).

Private receipt: `/home/hashim/.litagent-public-acceptance-eu9uTe/receipt.json`

Receipt SHA256:
`f702850cea49b0326b5af30e5e7ca27b4ac8d58cda9fac14c3f2461045575641`.

The temporary host was closed. Its private database retains only fenced public
example source identities for evidence. LitAgent's saved port-7433 host, subjects,
grants, provider selections and private library were unchanged. The disposable
authorizer did not exercise a persisted LitAgent canonical authority adapter.
Production namespace/root binding, application authority integration and explicit
deployment approval remain separate prerequisites.
