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
