# Approved retrieval destination preparation

Bind an explicitly approved full descriptor to a pre-listen host composition,
without adding a discovery endpoint or claiming live source access. The SDK owns
configuration comparison, private-file receipt provenance and SQLite metadata;
the app owns approval, generation, namespace and canonical source authority.

The contract lives in [the preparation guide](../../docs/operations/approved-retrieval-destination.md)
and [its schemas](../../src/retrieval-destination.ts). Initial approval pins the
private parent and either an existing database inode or an absent path. Creation
reserves a new inode exclusively; a receipt supplies the physical tuple required
for restart under an unchanged absent-path approval. No migration or adoption of
an arbitrary file is allowed. Failure may leave a reserved database or a receipt written before a later I/O error;
operator reconciliation must inspect them rather than assume absence.

Verify with real private SQLite metadata and domain adapter identity whose embed
method refuses execution. Cover full descriptor and config/policy mismatch,
generation/receipt staleness, creation/restart, replacement and private-file rules.
These are configuration checks, never semantic retrieval acceptance. No app
approval artifact, live host, grant change or model call is in this scope.

One storage owner, one schema/digest owner and one receipt publisher are retained.
A receipt is a point-in-time initialization record: approved/unconfigured becomes
configured descriptor verified, while request access remains unverified until a
separately authorized actual operation. No receipt certifies a future listener or
that a caller used the returned configuration in another host composition.

Destination generation is separate from app project binding generation. The app registry owns unpredictable immutable hostBindingId-to-approval mapping because v1 IPC carries no generation/hash. Physical pins include positive birthtimeNs. Package/source provenance is independently verified by the app; receipts attest no code identity.
