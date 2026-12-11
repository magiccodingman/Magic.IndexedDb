# Cryptographic agility qualification

Working checklist based on master 293a58995c9a24d60ed287df22bc397c68a1b9f7. Items remain open until the associated tests or external evidence are recorded.

| Workstream | Acceptance evidence required | State |
| --- | --- | --- |
| Envelope compatibility | Released v1 bytes authenticated unchanged, unknown or substituted suite rejected, independent AEAD vectors | In development |
| Algorithm transition | Ordered authorization, fresh independent keys, exclusive admission, both directions, atomic checkpoints, separate source/target verification | In development |
| Retained state | Convert fields, records, policy, proofs, audit and recovery evidence. Resume after interruptions. Reopen with retired implementation absent | Open |
| Client compatibility | Historical vault, running old tab and worker rejected; released public ordinary path unaffected | Open |
| Key lifecycle | Document random generation, non-exportable keys, independent derivation/wrap/provision/authenticate/recover boundaries and backup limits | Open |
| AES-GCM usage | Review nonce generation and invocation budget across every writer, shared key and restored copy; specify enforceable scope | Open |
| Key delivery | Review authenticated ML-KEM-1024 and hybrid protocols; qualify interop or record specific external blockers. Explicit capability failure | In research |
| Published application | Chromium, Firefox, Linux/macOS WebKit, trimming and AOT, real package assets, unchanged public API | Open |
| Performance | Separate provisioning, unlock, CRUD, key rotation, cross-suite transition, memory and storage measurements | Open |
| Independent review | Architecture, cryptography, migration/recovery, platform compatibility, security, regression retest; record dispositions | Open |

## AES-GCM invocation accounting

The released format uses random 96-bit IVs. Fresh randomness provides a probabilistic uniqueness bound. NIST SP 800-38D §8.3 limits total authenticated-encryption invocations for a key using this construction to 2³² across **all** writers and uses, including metadata, failed commits, backup copies, and other applications sharing the key. A row count cannot determine remaining allowance. [NIST SP 800-38D](https://csrc.nist.gov/pubs/sp/800/38/d/final)

For new key generations the provider can allocate a bounded share to each device. Use an independently generated, non-exportable AES key and an opaque grant ID unique to that generation and device. Initialize the grant only at provisioning. On every unlock bind the recovered key to the same grant and return that opaque handle. The ledger pre-debits batches in strict IndexedDB transactions. A process crash burns its unused reservation. Keep enough headroom for source-key proofs when scheduling rotation.

The provider owns the global allocation. It must prevent reuse of the underlying key with a fresh allowance, raw key aliases, old unmetered writers and multiple allocation authorities. Restoring or losing accounting state requires a new independently issued share or fresh key. Database snapshots and malicious same-origin execution can roll back a local counter. Existing keys with unknown historical usage cannot acquire a fresh global allowance merely by upgrading.

For planned retirement, stop all writers and read the unreserved allowance using `getUnreservedAesInvocations`. Source-key encryptions are still required while sealing durable progress. For an exclusive complete conversion followed by verification, budget two source proofs per nonempty batch across all protected stores and retained audit batches, two per store/pass boundary including the retained evidence partition, plus admission, entry to verification and the same-suite distinct-key challenge. Add margin for failed attempts, explicit pause/resume and abandoned local reservations. Use reservation size 1 when approaching a hard ceiling. Reads remain possible with an exhausted ordinary grant. A provider may hold a separately issued, previously unspent share for controlled retirement, within the same global 2³² ceiling. Reauthorize using this share with ordinary writers fenced. Unbounded retries have no finite worst-case budget. When there is no demonstrable allowance left, preserve the data and keys and report the condition. Never reinitialize the ledger under the same previously exhausted allocation.
