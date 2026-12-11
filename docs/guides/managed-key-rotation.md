# Rotate a managed database's encryption key

Use key rotation after opening an authenticated managed database. Rotation does
not change the schema revision, move the database, or rewrite its public keys and
indexes. Rewrapping the same data key with a new password, PIN, or wrapping key is
an application operation and does not require this API.

## C# quick start

Implement `IMagicEncryptionRotationKeyProvider` on the application's existing
provider. The same provider should resolve both IDs and attest that it can
reacquire both keys after a browser restart. The library checks the supplied keys
against authenticated vault state. The provider controls user authorization,
wrapped key persistence, backups and permanent retirement.

```csharp
await context.Encryption.EnsureUnlockedAsync(database);
var result = await context.KeyRotation.RotateEncryptionKeyAsync(
    database, new("generation-2", MagicKeyRotationMode.Online, BatchSize: 128));

if (result.RetirementReady)
{
    // Apply the application's backup and retirement policy for result.SourceKeyId.
}
```

Use opaque browser AES-GCM keys when feasible. Raw 32-byte provider values are
accepted through the existing key wrapper. Neither raw keys nor decrypted values
are written to rotation metadata or progress diagnostics.

## Changing the data-encryption suite

Normal managed rotation keeps the vault's suite. The production JavaScript
catalog ships AES-256-GCM (`A256GCM`). Both a provider returning a usable key
and a deployment containing the corresponding implementation are required.
Incoming data cannot load an implementation or cause fallback to a different
suite. Raw 32-byte provider values retain their released AES interpretation.

A deployment qualifying another suite authorizes the exact source and target
when starting the transition. For example, the browser fixture with two
installed implementations uses these options:

```csharp
var options = new MagicKeyRotationOptions(targetKeyId, MagicKeyRotationMode.Exclusive)
{
    SuiteTransition = new MagicEncryptionSuiteTransition(sourceSuite, targetSuite)
    {
        FreshTargetKey = true
    }
};
var status = await context.KeyRotation.RotateEncryptionKeyAsync(database, options);
```

Set `FreshTargetKey` only after the provider has generated an independent
target key. A new label cannot establish that opaque keys for different
algorithms contain independent secret material. Keep the admitting deployment
and both keys available until `RetirementReady`. An interrupted transition
resumes with the durable source and target pair. Reversing direction requires a
new explicit authorization, fresh key and unused key ID.

The public JavaScript options for a suite change are `expectedSourceSuite`,
`expectedTargetSuite`, `freshTargetKey: true` and `mode: "exclusive"`, in
addition to the normal target ID and recoverability attestation. The alternative
XChaCha20-Poly1305 catalog used by qualification tests is excluded from NuGet
packages. Choosing that ID in a stock installation will not enable it.

## Choose availability

- **Exclusive** is the default. Ordinary operations on this vault reject while
  rotation is active. Resume or finish rotation, then retry the operation.
- **ReadOnly** preserves authorized reads while both generations coexist. Record
  mutations, including deletes and public-field patches, reject.
- **Online** preserves authorized reads and mutations during conversion. New
  writes use the target key. Final verification rejects writes in all modes until the target-only scan
  completes. Retry an interrupted write after the vault is available.

Application code that receives a rotation fence or authenticated readiness
change can reauthorize and retry.
A stream invalidated by authorization or a phase change should restart. Unrelated
vaults continue operating. Retire raw or otherwise uncooperative IndexedDB writers
before starting. Use the [legacy writer cutover](legacy-writer-cutover.md) when
deploying to an origin with older application shells.

## Observe, cancel, and resume

`GetKeyRotationStatusAsync` reports the authenticated phase, available operations,
committed conversion and verification totals, and retirement readiness. Counts
are committed work totals. They are not an estimate of remaining records during
online rotation.

`CancelKeyRotationAsync` aborts work in the current browser context. It preserves
committed checkpoints and availability. `PauseKeyRotationAsync` persists the pause.
When ready to continue, unlock with the rotation-capable provider and call
`ResumeKeyRotationAsync`. Set `MagicEncryptionOptions.ResumeKeyRotationOnUnlock`
to schedule background resumption on unlock. An explicit pause still requires
an explicit resume. Existing `ObserveMigrationsAsync` subscriptions receive
`key-rotation` events with metadata in `Details["rotation"]`.

A .NET caller's cancellation token cancels its wait.
Lock the vault to revoke browser authorization and pending work. Missing keys and
invalid authentication leave the vault fenced until correct authorization is available.

Rotation is offline when the existing managed registration and application-owned
key-provider dependencies are available offline. The application owns recovery if
a required key is lost. Do not destroy either key while the rotation is incomplete.

## JavaScript

The browser APIs use the logical route registered by `createDb`. Unlock and
initialize the managed vault before calling `rotateManagedEncryptionKey`.

```js
const stop = api.subscribeKeyRotationEvents(({ phase, converted }) => {
    console.log(phase, converted);
});
try {
    const status = await api.rotateManagedEncryptionKey(route,
        { targetKeyId, mode: "online", batchSize: 128, recoverable: true }, targetKey);
    // status.retirementReady applies to the active managed vault.
} finally {
    stop();
}
```

After reload, get routing hints with `getManagedEncryptionKeyHints`, independently
authorize the requested keys, then supply them with `authorizeManagedKeyRotation`.
Hints are untrusted until the browser authenticates the journal and policy fence.
Call `resumeManagedEncryptionKeyRotation` to continue. Use
`pauseManagedEncryptionKeyRotation` or `cancelManagedEncryptionKeyRotation` to stop
the current attempt. Progress events report metadata only, after commit.

## Retirement and tuning

Retirement readiness follows a verified target-only scan and atomic finalization.
It applies to the active vault. Retain old keys required by backups and exports.
The browser cannot prove physical erasure or detect replay of a complete consistent
storage snapshot without an external trusted freshness anchor.

Rotation includes retained encrypted audit evidence from authenticated migration
recovery. Missing or invalid audit evidence blocks retirement. If an older
runtime enrolled a previously recovered plaintext managed database and left its
audit evidence unsealed, rotation cannot establish that evidence's authenticity
and rejects admission. Existing access remains available under the original
policy. New authenticated enrollments seal retained plaintext evidence during
enrollment.

Rotation compares portable stored records, including native dates and byte arrays.
Unsupported values written by external IndexedDB clients, such as cyclic
structures or maps, stop conversion without committing the affected batch. Keep
both keys and address the incompatible data with the application’s recovery policy.

Start with 128 records per batch. Reduce the batch size for large records or
foreground contention, and enable yielding if the application needs more
responsiveness. Larger batches can reduce transaction overhead but increase
preparation memory and retry work. Rotation and schema migration serialize on the
physical vault. Complete rotation from the admitting deployment before applying a newer manifest or managed schema.
See the [architecture contract](../architecture/adr-managed-key-rotation.md).


## Conditional protected writes

Use `ReplaceProtectedIfCurrentAsync`, `DeleteProtectedIfCurrentAsync`, or
`InsertProtectedIfCurrentAsync` on an unlocked managed table. Select a direct
persisted revision or commit token and a workspace generation token. Both
tables must belong to the same managed database context. Tokens may be
encrypted and must serialize as strings or safe integers.

Magic authenticates the relevant records, then compares the exact stored
snapshots in the same transaction that applies the mutation. It returns
`Conflict` for a missing fence, a token mismatch, a concurrent change, or a
guarded insert with an occupied key. Replacements preserve the primary key.
The workspace row can guard its own replacement. Applications can write a
fresh generation token through that guarded replacement to retire the previous
generation.

Full trimming still requires the app to preserve persisted model members used
through reflection. Root the relevant model types in the application linker
descriptor and mark infrastructure-only properties with `[MagicNotMapped]` so
the exporter and runtime agree on the persisted schema.

### Conditional batches across protected stores

Starting with Magic IndexedDB 4.1, use `MagicProtectedBatch` for coordinated changes inside one unlocked, managed
database. Each entry addresses an exact primary key. Query filters and ordering do
not participate. Guard-only entries use `ExpectAbsent` or `ExpectToken`. Insert
implies an absence guard. Replace and delete require a token guard on the target.

```csharp
var result = await new MagicProtectedBatch()
    .ExpectToken(documents, expectedDocument, row => row.Revision)
    .ExpectToken(epochs, expectedEpoch, row => row.Generation)
    .Insert(references, newReference)
    .Replace(referenceStates, expectedState, row => row.Revision, updatedState)
    .CommitAsync(cancellationToken);
```

The example assumes that every writer updates the authoritative reference state
with its reference mutation. An eviction can guard the epoch and delete both
the document and its zero-reference state in one batch. Build the new batch from
fresh state after a conflict. Change tokens on every logical replacement and each new incarnation of a reused
key. Existing writers that bypass the reference state must be fenced
before relying on it for eviction.

One batch accepts up to 32 distinct rows and 2 MiB of serialized arguments.
Specify each store and primary key once, including rows used only as guards.
Use direct encrypted members as tokens. Their values must encode as strings
or JavaScript safe integers. Magic authenticates those values and compares the
stored snapshots again inside a single read-write transaction. If a guard fails,
the result is `Conflict`. Storage, authorization, and format errors are failures,
and the browser rolls back an aborted transaction.

The batch snapshots its arguments as entries are added. Use a new builder for
each attempt. Protected data is processed in browser memory before opening the
write transaction. Larger batches hold more snapshots and ciphertext in memory
and lock more stores for longer. Keep each batch scoped to one logical change.
Cancellation of the .NET wait does not establish that a previously dispatched
browser transaction aborted. Re-read the affected rows and reconcile whether that exact operation committed
before retrying.

Starting with Magic IndexedDB 4.2, the two-guard overload of `InsertProtectedIfCurrentAsync` handles a single
large insert guarded by two distinct rows in the same unlocked managed
database. Both token members must be encrypted. The transaction checks both
snapshots and target-key absence together. The overload uses the ordinary
single-record interop path and its limits. The 2 MiB batch argument limit
still applies to `MagicProtectedBatch.CommitAsync`.
