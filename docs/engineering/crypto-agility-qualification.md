# Cryptographic agility qualification

Working checklist based on master 293a58995c9a24d60ed287df22bc397c68a1b9f7. Items remain open until the associated tests or external evidence are recorded.

| Workstream | Acceptance evidence required | State |
| --- | --- | --- |
| Envelope compatibility | Released v1 bytes authenticated unchanged, unknown or substituted suite rejected, independent AEAD vectors | Implemented, interoperability tests passing locally |
| Algorithm transition | Ordered authorization, fresh independent keys, exclusive admission, both directions, atomic checkpoints, separate source/target verification | Implemented; browser gates cover forward, reverse, later schema revision and retired-module absence |
| Retained state | Convert fields, records, policy, proofs, audit and recovery evidence. Resume after interruptions. Reopen with retired implementation absent | Implemented; native fixture exercises both directions |
| Client compatibility | Historical vault, running old tab and worker rejected; released public ordinary path unaffected | Signed 4.2.0 archive verified; Linux full-trim and AOT fixtures passed all three engines |
| Key lifecycle | Document random generation, non-exportable keys, independent derivation/wrap/provision/authenticate/recover boundaries and backup limits | Provider guide specifies all six responsibilities and backup/restore assumptions |
| AES-GCM usage | Review nonce generation and invocation budget across every writer, shared key and restored copy; specify enforceable scope | Optional strict origin-wide grant implemented; provider owns cross-device accounting |
| Key delivery | Review authenticated ML-KEM-1024 and hybrid protocols; qualify interop or record specific external blockers. Explicit capability failure | Go/OpenSSL hybrid TLS and independent signed Go-to-WASM delivery exercised; see production boundaries below |
| Published application | Chromium, Firefox, Linux/macOS WebKit, trimming and AOT, real package assets, existing public APIs preserved | Six local package smoke cases passed; CI reports all four browser/OS configurations |
| Performance | Separate provisioning, unlock, CRUD, key rotation, cross-suite transition, memory and storage measurements | Measured; timing and Chromium retained-memory methodology in the resource report |
| Independent review | Architecture, cryptography, migration/recovery, platform compatibility, security, regression retest; record dispositions | Independent findings and regression evidence below; latest hosted evidence on the PR |

## AES-GCM invocation accounting

The released format uses random 96-bit IVs. Fresh randomness provides a probabilistic uniqueness bound. NIST SP 800-38D §8.3 limits total authenticated-encryption invocations for a key using this construction to 2³² across **all** writers and uses, including metadata, failed commits, backup copies, and other applications sharing the key. A row count cannot determine remaining allowance. [NIST SP 800-38D](https://csrc.nist.gov/pubs/sp/800/38/d/final)

For new key generations the provider can allocate a bounded share to each device. Use an independently generated, non-exportable AES key and an opaque grant ID unique to that generation and device. Initialize the grant only at provisioning. On every unlock bind the recovered key to the same grant and return that opaque handle. The ledger pre-debits batches in strict IndexedDB transactions. A process crash burns its unused reservation. Keep enough headroom for source-key proofs when scheduling rotation.

The provider owns the global allocation. It must prevent reuse of the underlying key with a fresh allowance, raw key aliases, old unmetered writers and multiple allocation authorities. Restoring or losing accounting state requires a new independently issued share or fresh key. Database snapshots and malicious same-origin execution can roll back a local counter. Existing keys with unknown historical usage cannot acquire a fresh global allowance merely by upgrading.

For planned retirement, stop all writers and read the unreserved allowance using `getUnreservedAesInvocations`. Source-key encryptions are still required while sealing durable progress. For an exclusive complete conversion followed by verification, budget two source proofs per nonempty batch across all protected stores and retained audit batches, two per store/pass boundary including the retained evidence partition, plus admission, entry to verification and the same-suite distinct-key challenge. Add margin for failed attempts, explicit pause/resume and abandoned local reservations. Use reservation size 1 when approaching a hard ceiling. Reads remain possible with an exhausted ordinary grant. A provider may hold a separately issued, previously unspent share for controlled retirement, within the same global 2³² ceiling. Reauthorize using this share with ordinary writers fenced. Unbounded retries have no finite worst-case budget. When there is no demonstrable allowance left, preserve the data and keys and report the condition. Never reinitialize the ledger under the same previously exhausted allocation.

## Local engineering checkpoints

The C# baseline retains its existing positional constructors and interfaces. Suite transitions use additive properties. At checkpoint bce124c the unit/API/documentation run passed 186 tests with zero failures and skips. The portable suite at the earlier implementation checkpoint passed 80 tests. These are separate runs; use the pull request checks for exact-revision results.

The released vault fixture downloads the official 4.2.0 archive from the public NuGet feed, verifies SHA-256 `e9656caa4274e3a5a3b671574edd8955a79c94626965d4bf3b783db68667db5b`, and uses its static modules to initialize the managed database. Both its tab and its dedicated worker read an encrypted row before the transition. After the candidate's public typed C# API converts the vault and reopens with the target key, each old client attempts a write. The fixture checks rejection and unchanged keys and indexes. Separate native scenarios exercise interruptions, retained authenticated recovery evidence and reopening without the source-suite module.

Both the Linux full-trim and AOT tests on checkpoint b19472a passed Chromium 151.0.7922.34, Firefox 153.0 and WebKit 26.5. The isolated build used .NET SDK 11.0.100 and the published 4.2.0 archive for the writer. The qualification server replaced only the candidate's static suite catalog for the two-cipher test; ordinary package tests load its production catalog.

### Review dispositions to date

- Exact-envelope comparisons reject unknown labeled fields, invalid shapes and suite substitution. Rotation journal validation also rejects an unrecognized top-level field.
- A Firefox fixture initially propagated its intentionally rejected duplicate grant across the Playwright boundary. The fixture now catches that error in the originating page and checks the precise diagnostic while the suite still treats unrelated page errors as failures.
- Offline local authentication detects changes to the current policy, evidence and transition state. Detecting wholesale replay of an earlier authentic backup needs an external freshness record or an explicit recovery policy.
- Independent review identified the need to budget source proofs during retirement. The provider guide now covers both passes, retries and outstanding reservations and exposes a conservative unreserved-invocations getter.

- Two missing documentation-index links initially failed hosted core validation. The index now links both pages, and the full local documentation/API suite passed again.
- Independent provisioning review required issuer trust to come from separate enrollment state. The fixture now verifies this with a same-strength substitute signer, plus offline reauthentication of a stored encrypted receipt.
- Fresh and legacy enrollment now reject a non-AES origin before creating authenticated state. Suite-aware histories retain an AES origin even when reopening with a catalog that omits the retired AES implementation.

- A separate reviewer issued 200 concurrent requests against a 31-invocation grant in two tabs. All three local engines admitted exactly 31 encryptions. Deleting a grant left previously paid local reservations usable; editing a spent entry to a valid positive integer allowed a further reservation. The guide now distinguishes ledger integrity and revocation from concurrency enforcement.

## Evidence and production boundaries

The [resource report](crypto-agility-resources.md) records timings, retained-memory methodology and independent checks. The [provider guide](../guides/post-quantum-provisioning.md) distinguishes hybrid TLS with classical certificate authentication from signed hybrid OpenPGP delivery, covers versioning of KDF and wrapping policies, and identifies the independent-audit and device-custody prerequisites for production. Suite conversion, ordinary key rotation, unlock and CRUD measurements are also present in the native browser JSON artifacts. Every released-upgrade report identifies package, source, build mode, engine and platform.

[Review and live checks for PR 166](https://github.com/magiccodingman/Magic.IndexedDb/pull/166/checks)

### Final review regressions

The grant exhaustion scenario spends the source share after one committed conversion batch. Repeating the attempt must leave the application stores, policy and progress records byte-for-byte unchanged with retirement unavailable. Reauthorization using a separately preissued source grant resumes the same rotation ID and reaches target-only verification.

The typed status regression compares a value constructed using the released positional constructor with an explicitly labeled ordinary AES status. They must compare equal and have equal hash codes. Alternative-suite status remains distinguishable. These checks run alongside the original API baseline and published application.
