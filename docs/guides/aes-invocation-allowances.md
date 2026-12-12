# Bound AES-GCM invocations for a new key generation

Magic's production record suite uses a 256-bit AES key, a randomly generated 96-bit IV and a 128-bit authentication tag. Allocate at most 2³² encryption invocations across **all uses of the same key material**. Count fields, records, policy proofs, rotation checkpoints, failed writes and other applications that share the key. Decryption spends no invocations. [NIST SP 800-38D, §§8.2–8.3](https://csrc.nist.gov/pubs/sp/800/38/d/final)

A provider can enforce a device's portion of that global allowance with the optional browser module below. The example assumes the application has already issued a unique allocation to this device and securely arranged to recover the same non-exportable key. Magic keeps only the remaining count and opaque allocation ID in its accounting database.

```js
import {
    initializeAesInvocationGrant,
    bindAesInvocationGrant,
    getUnreservedAesInvocations
} from './_content/Magic.IndexedDb/utilities/aesInvocationBudget.js';

// At enrollment, exactly once for this independently issued allocation.
await initializeAesInvocationGrant(allocation.id, allocation.invocations);

// At unlock, on every cooperating tab or worker.
const key = await applicationKeys.open(allocation.keyId);
const providerHandle = bindAesInvocationGrant(key, allocation.id);
```

Return the handle using the existing browser-key provider API. Each handle reserves up to 256 invocations at a time in a strict read/write IndexedDB transaction. Supply a smaller positive third argument to reduce the number lost on termination. Reservation commits before encryption starts. A crash, failed write or discarded handle can spend allowance without producing a durable record. Duplicating an allocation fails. A missing, malformed or exhausted ledger entry rejects the next reservation. An active handle can still spend its already-paid reservation. Removing this entry is not a revocation mechanism. Use the encryption lifecycle's lock or sign-out operation to revoke the managed session.

Use `await getUnreservedAesInvocations(allocation.id)` for advance warning. Plan key rotation while there is room for the source-key proofs in **both** conversion and verification. For exclusive rotation, estimate the number of batches across each protected store and the retained evidence partition. Include a terminal empty batch per partition per pass, admission and phase changes, any same-suite key challenge, retries and abandoned reservations. The application can reserve a separately issued share for planned retirement. Fence ordinary writers before using that share. The device and global grants together must stay within the lifetime ceiling for the key.

### Recovery and deployment

Use a fresh data key when past usage is unknown. Keep grants disjoint across devices and origins. Every writer sharing the key must participate, including workers and any external key wrapping or backup process that uses that material. A new key ID by itself does not create new key material or a new allowance.

The ledger coordinates cooperating writers. Same-origin code can edit a well-formed count or restore an older individual ledger entry. Either can make previously spent allowance available again. Trusted, rollback-resistant enforcement across that boundary requires a provider-owned authority. A locally restored snapshot can also restore an older allowance. Browser storage alone cannot detect whole-device rollback. Reconcile with a trusted issuance record or provision a fresh key after restoration. Never recreate a missing grant automatically, refund lost reservations, or assume deleting a vault resets its key's lifetime usage. Existing applications can keep using their current provider and own their existing key-usage policy.
