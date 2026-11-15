# Approved retrieval destination

An embedding adapter and compatible SQLite descriptor do not prove agreement with
an application's independently approved destination. `prepareApprovedRetrievalDestination`
compares that approval before initializing metadata or returning a service for
exposure. It never embeds, listens, changes token grants or chooses a model.

## Approval and receipt ownership

Use the exported schemas in [retrieval-destination.ts](../../src/retrieval-destination.ts)
as the source of truth. The strict approval binds the full VectorIndexSchema,
corpus, opaque hostBindingId, destination/configuration generation, exact subject, private socket path,
store identity/capacity and configuration/policy digests. Full index identity
includes provider, vendor, account, authentication mode, model, dimensions,
cosine metric and version. The actual adapter's `info` must match; version comes
from the actual composition configuration. The descriptor is checked again before
receipt publication, and RetrievalService continues its normal per-operation
adapter identity checks.

The app/operator creates the approval in trusted private state. The helper reads
an owned 0600 single-link regular file through a no-follow descriptor, bounded to
256 KiB. Its immediate directory must be owned 0700; all ancestors must be
nonlinked directories owned by root/current principal and not group/other writable.
Receipt files use the same provenance rules. This is a same-principal boundary,
not protection from hostile processes running as the owner or a system administrator.

`configSha256` hashes the parsed strict RetrievalDestinationConfigSchema;
`authPolicySha256` hashes normalized SDK `AccessPolicySchema.parse(policy)`, including defaults. The shared
policy schema is exported from the retrieval entry point so apps need not copy
the normalization rules.
The configuration contains deployment labels and paths, not credentials. Policy
contains nonsecret effective grants, not bearer tokens. Use
`retrievalDestinationDigest` for recursively sorted object keys; array order
remains significant. Approval digest is over the parsed strict approval, not raw
file bytes. Whitespace and object-key order do not change that identity.

```ts
const prepared = await prepareApprovedRetrievalDestination({
  approvalPath,
  receiptPath,
  config,
  authPolicy,
  embedding, // Explicit actual composition inputs; no fallback.
  // previousReceiptPath: priorReceiptPath, // Restart of an initially absent store.
});
```

The returned configuration/policy are validated copies. The caller must use them
in the separately authorized host composition and preserve existing providers,
credentials and metering. The helper cannot prove a later caller uses its return
values, or that a listener's dynamic authentication policy matches. The receipt
therefore asserts **pre-listen composition only**, not active endpoint identity,
provider entitlement or live token/source access. No new authentication system or
HTTP readiness endpoint is introduced.

## Two-stage physical identity

Before creation, approval pins the absolute normalized database path and actual
parent `dev:ino:birthtimeNs`. The parent must already exist privately. `expectedIdentity:null`
requires an absent file and reserves it with exclusive creation. After creation,
the receipt records its actual database `dev:ino:birthtimeNs`, plus path/parent/capacity.

Restart under that same approval requires the prior matching private receipt;
the existing file and parent must still have the recorded identities. An approval
that already pins a nonnull database identity instead checks it directly. A format-1
file is never migrated. Descriptor incompatibility refuses initialization. The
store is opened with explicit retirement capacity and `ensureIndex` runs before
receipt publication. It can create metadata; this is not a read-only probe.

Receipt publication uses a new private path with exclusive creation and fsync;
it never replaces a previous receipt. Failure can leave a reserved database or an
invalid partial receipt, or a complete receipt written before a later I/O error.
A thrown error does not establish artifact absence. Preserve these for operator reconciliation; there is no
automatic deletion of potentially valuable work. Partial JSON is not an
acknowledgment. A lost receipt must not silently convert an absent-file approval
into permission to adopt the existing database.

## App verification and state

`verifyConfiguredRetrievalDestination` checks the exact approval digest, full
binding, descriptor, config/policy and store fields. It checks semantics only:
JSON received from a browser or model has no trusted provenance.
`readConfiguredRetrievalDestination` also establishes private file provenance and
current physical database/parent identity without initializing metadata. It does
not reread SQL schema/descriptor or attest the current adapter, authentication
policy or listener. Use this
same-principal reader when consuming a receipt from private native state.

A changed approval, generation, path, pinned inode, descriptor or policy invalidates
an old receipt. Receipts have no expiry or live heartbeat: `issuedAt` records an
initialization time. App freshness means matching its **current** approved binding
and independently trusted current composition, not trusting any historical JSON.
An old database restore retaining an inode, schema removal or later tampering is
outside this point-in-time receipt guarantee; backup lifecycle remains operator-owned.

State progression is approved/unconfigured → configured descriptor verified →
request access unverified → separately authorized accepted operation. The receipt
explicitly says `requestAccess:"unverified"` and `listening:false`. It neither
widens grants nor invokes the app's source authorizer. Namespace, source revisions,
canonical manifests, upload/query decisions and cleanup tombstones remain app-owned.

Current qualification uses disposable private SQLite files and real adapter-info
domain data with embedding execution forbidden. It does not create an approved
LitAgent artifact, activate its cached model, touch its regular store or certify
semantic retrieval. Deployment and genuine application acceptance remain separate.

## Immutable destination commitment

`generation` is a destination/configuration generation. It is independent of an
app's per-project binding/root/namespace generation. The app binds its local
record to the destination receipt explicitly; changing a project binding does
not imply changing a configured host descriptor.

The v1 authorization body carries hostBindingId/subject/corpus, not an approval
hash or generation. Therefore the app's durable approval registry must mint an
unpredictable, non-reused SDK-grammar hostBindingId for each changed approved
destination artifact, and bind it immutably to approvalSha256 and destination
generation. Restart may reuse it only for the exact same approval. Descriptor,
config or policy changes require a new label; a previous running composition must
never receive grants for IDs assigned to a replacement destination. Mint with a
cryptographic random generator (for example `destination-` plus UUID); do not use
predictable generation labels as the production commitment.

This registry/history invariant belongs to the app approval owner. The stateless
SDK helper validates equality within the supplied artifact/config/receipt; it
cannot detect reuse across unrelated prior artifacts or running hosts. A caller
without that durable registry has an unresolved prerequisite, not a safe approval.
The app authorizer must resolve the immutable mapping on every request, alongside
current source/tombstone permissions. An initialization receipt does not attest a
live caller or replace this check.

Physical tuples include birthtimeNs to reduce inode-reuse ambiguity. Filesystems
without a positive birth timestamp are refused. The tuple is not a cryptographic
file identity or protection against same-principal/admin rollback or truncation.
The receipt hashes do not attest SDK executable/package code. The app must
independently verify its pinned source commit and archive checksum before loading
this helper, and bind that package provenance in its own approval record. Tokens
and credentials must never be included in these digests.
